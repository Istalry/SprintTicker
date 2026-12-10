import { describe, it, expect, vi } from 'vitest';
import { generateKeyPairSync, sign } from 'crypto';
import { UPDATE_REASON_MAX_CHARS, UpdateBackend, UpdateInstaller, UpdateInstallerDeps } from '../src/main/updater/update-installer';
import { releaseFeedUrl, updateFeedFrom } from '../src/main/updater/update-feed';
import { QUEUE_DRAIN_POLL_MS, QUEUE_DRAIN_TIMEOUT_MS } from '../src/main/services/queue-drain';
import type { UpdateStatusDTO } from '../src/shared/dtos';

const FOUND = { latestVersion: '2.1.0', releaseUrl: 'https://github.com/Istalry/SprintTicker/releases/tag/v2.1.0' };

/** A release key of the tests' own; the app's private key is nowhere near them. */
const KEYS = generateKeyPairSync('ed25519');
const PUBLIC_KEY = KEYS.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const INSTALLER_SHA = 'c2lnbmVkLWluc3RhbGxlcg==';

/** A latest.yml as electron-builder writes it, and its signature by the tests' key. */
function signedRelease(version = '2.1.0', sha512 = INSTALLER_SHA, key = KEYS.privateKey) {
  const manifest = Buffer.from(
    `version: ${version}\nfiles:\n  - url: SprintTicker-${version}-win-x64-setup.exe\n    sha512: ${sha512}\n    size: 1\n` +
    `path: SprintTicker-${version}-win-x64-setup.exe\nsha512: ${sha512}\nreleaseDate: '2026-12-10T00:00:00.000Z'\n`
  );
  return { manifest, signature: sign(null, manifest, key).toString('base64') };
}

/** An updater that downloads nothing and starts nothing; each step is recorded. */
function harness(overrides: Partial<UpdateBackend> = {}, deps: Partial<UpdateInstallerDeps> = {}) {
  const steps: string[] = [];
  const published: UpdateStatusDTO[] = [];
  let clock = 0;
  const backend: UpdateBackend = {
    setFeedURL: vi.fn(url => { steps.push(`feed ${url}`); }),
    checkForUpdates: vi.fn(async () => { steps.push('check'); return '2.1.0'; }),
    downloadUpdate: vi.fn(async onProgress => {
      steps.push('download');
      onProgress(10.4);
      onProgress(10.9);
      onProgress(55);
      onProgress(100);
      return INSTALLER_SHA;
    }),
    startInstallerAfterExit: vi.fn(version => { steps.push(`install ${version}`); }),
    ...overrides
  };
  const installer = new UpdateInstaller({
    backend,
    currentVersion: '2.0.2',
    canInstall: true,
    feedUrlFor: releaseFeedUrl,
    readSigned: vi.fn(async () => { steps.push('signature'); return signedRelease(); }),
    publicKey: PUBLIC_KEY,
    publish: status => {
      published.push(status);
      steps.push(`publish ${status.status}`);
    },
    drainOnce: vi.fn(async () => { steps.push('drain'); return false; }),
    quitThen: then => {
      steps.push('quit');
      then();
    },
    now: () => clock,
    wait: async ms => { clock += ms; },
    ...deps
  });
  return { installer, backend, steps, published, elapsed: () => clock };
}

/** Update and restart (U1, U2): what happens between the click and the new version. */
describe('UpdateInstaller', () => {
  it('Install_DownloadsTheNamedRelease_SendsTheTime_QuitsThenInstalls', async () => {
    const h = harness();

    const result = await h.installer.install(FOUND);

    expect(result).toEqual({ status: 'restarting', currentVersion: '2.0.2', latestVersion: '2.1.0' });
    // That release's own folder, never "the latest"; the time leaves before
    // the app; the installer starts only once the quit's teardown is done.
    expect(h.steps).toEqual([
      'publish downloading',
      'signature',
      'feed https://github.com/Istalry/SprintTicker/releases/download/v2.1.0',
      'check',
      'download',
      'publish downloading',
      'publish downloading',
      'publish downloading',
      'publish restarting',
      'drain',
      'quit',
      'install 2.1.0'
    ]);
    // Whole percents, each once.
    expect(h.published.filter(s => s.status === 'downloading').map(s => (s as { percent: number }).percent)).toEqual([0, 10, 55, 100]);
  });

  it('Install_UndoStillHolding_WaitsForTheSends_ThenRestarts', async () => {
    let passes = 0;
    const h = harness({}, { drainOnce: vi.fn(async () => ++passes < 3) });

    await h.installer.install(FOUND);

    expect(passes).toBe(3);
    expect(h.elapsed()).toBe(2 * QUEUE_DRAIN_POLL_MS);
    expect(h.backend.startInstallerAfterExit).toHaveBeenCalledTimes(1);
  });

  it('Install_ProviderNeverAnswers_RestartsAfterTheDrainsTimeout_EntriesKept', async () => {
    const h = harness({}, { drainOnce: vi.fn(async () => true) });

    await h.installer.install(FOUND);

    expect(h.elapsed()).toBe(QUEUE_DRAIN_TIMEOUT_MS);
    expect(h.backend.startInstallerAfterExit).toHaveBeenCalledTimes(1);
  });

  it('Install_NotSignedWithTheKey_DownloadsNothing_InstallsNothing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const other = generateKeyPairSync('ed25519').privateKey;
    const h = harness({}, { readSigned: vi.fn(async () => signedRelease('2.1.0', INSTALLER_SHA, other)) });

    const result = await h.installer.install(FOUND);

    expect(result).toMatchObject({ status: 'install-failed', reason: expect.stringMatching(/not signed with SprintTicker's key/) });
    expect(h.backend.downloadUpdate).not.toHaveBeenCalled();
    expect(h.backend.startInstallerAfterExit).not.toHaveBeenCalled();
    expect(h.installer.isBusy()).toBe(false);
  });

  it('Install_ManifestChangedAfterSigning_Refused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { manifest, signature } = signedRelease();
    const tampered = Buffer.from(manifest.toString('utf8').replace(INSTALLER_SHA, 'ZXZpbC1pbnN0YWxsZXI='));
    const h = harness({}, { readSigned: vi.fn(async () => ({ manifest: tampered, signature })) });

    const result = await h.installer.install(FOUND);

    expect(result.status).toBe('install-failed');
    expect(h.backend.downloadUpdate).not.toHaveBeenCalled();
  });

  it('Install_NoSignatureInTheRelease_Refused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const h = harness({}, { readSigned: vi.fn(async () => { throw new Error('The release has no signature, so it was not installed.'); }) });

    const result = await h.installer.install(FOUND);

    expect(result).toMatchObject({ status: 'install-failed', reason: 'The release has no signature, so it was not installed.' });
    expect(h.backend.downloadUpdate).not.toHaveBeenCalled();
  });

  it('Install_SignedReleaseIsAnotherVersion_Refused', async () => {
    const h = harness({}, { readSigned: vi.fn(async () => signedRelease('2.0.9')) });

    const result = await h.installer.install(FOUND);

    expect(result).toMatchObject({ status: 'install-failed', reason: 'The signed release is 2.0.9, not 2.1.0. Check again.' });
    expect(h.backend.downloadUpdate).not.toHaveBeenCalled();
  });

  it('Install_DownloadIsNotTheSignedFile_InstallsNothing', async () => {
    const h = harness({ downloadUpdate: vi.fn(async () => 'c29tZXRoaW5nLWVsc2U=') });

    const result = await h.installer.install(FOUND);

    expect(result).toMatchObject({ status: 'install-failed', reason: 'The download is not the signed release, so it was not installed.' });
    expect(h.backend.startInstallerAfterExit).not.toHaveBeenCalled();
    expect(h.installer.isBusy()).toBe(false);
  });

  it('Install_HashMismatch_SaysSo_InstallsNothing_AndCanTryAgain', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const h = harness({ downloadUpdate: vi.fn(async () => { throw new Error('sha512 checksum mismatch'); }) });

    const result = await h.installer.install(FOUND);

    expect(result).toEqual({
      status: 'install-failed',
      currentVersion: '2.0.2',
      latestVersion: '2.1.0',
      releaseUrl: FOUND.releaseUrl,
      reason: 'sha512 checksum mismatch'
    });
    expect(h.steps).not.toContain('quit');
    expect(h.backend.startInstallerAfterExit).not.toHaveBeenCalled();
    // Never "up to date" (audit F-18), and not stuck busy.
    expect(h.published.map(s => s.status)).not.toContain('up-to-date');
    expect(h.installer.isBusy()).toBe(false);
  });

  it('Install_LongHttpError_OneShortLine_ForTheBanner', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const h = harness({ downloadUpdate: vi.fn(async () => { throw new Error(`Cannot download "x", status 404: ${'y'.repeat(300)}
Headers: {...}`); }) });

    const result = await h.installer.install(FOUND);

    const reason = (result as { reason: string }).reason;
    expect(reason.length).toBe(UPDATE_REASON_MAX_CHARS);
    expect(reason).not.toContain('Headers');
    expect(reason.endsWith('…')).toBe(true);
    warn.mockRestore();
  });

  it('Install_ReleaseOffersAnotherVersion_RefusesIt', async () => {
    const h = harness({ checkForUpdates: vi.fn(async () => '2.2.0') });

    const result = await h.installer.install(FOUND);

    expect(result).toMatchObject({ status: 'install-failed', reason: 'The release offers 2.2.0, not 2.1.0. Check again.' });
    expect(h.backend.downloadUpdate).not.toHaveBeenCalled();
  });

  it('Install_ReleaseOffersNothing_Fails', async () => {
    const h = harness({ checkForUpdates: vi.fn(async () => null) });

    await expect(h.installer.install(FOUND)).resolves.toMatchObject({ status: 'install-failed' });
    expect(h.backend.downloadUpdate).not.toHaveBeenCalled();
  });

  it('Install_UnreachableFeed_ReportsTheReason', async () => {
    const h = harness({ checkForUpdates: vi.fn(async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); }) });

    await expect(h.installer.install(FOUND)).resolves.toMatchObject({ status: 'install-failed', reason: 'net::ERR_INTERNET_DISCONNECTED' });
  });

  it('Install_PortableOrDev_CannotReplaceItself_TouchesNothing', async () => {
    const h = harness({}, { canInstall: false });

    const result = await h.installer.install(FOUND);

    expect(result.status).toBe('install-failed');
    expect(h.backend.setFeedURL).not.toHaveBeenCalled();
    expect(h.backend.downloadUpdate).not.toHaveBeenCalled();
  });

  it('Install_SecondClickWhileDownloading_StartsNoSecondDownload', async () => {
    let finish: () => void = () => undefined;
    const h = harness({ downloadUpdate: vi.fn(() => new Promise<string>(resolve => { finish = () => resolve(INSTALLER_SHA); })) });

    const first = h.installer.install(FOUND);
    await vi.waitFor(() => expect(h.backend.downloadUpdate).toHaveBeenCalled());
    expect(h.installer.isBusy()).toBe(true);
    await expect(h.installer.install(FOUND)).resolves.toMatchObject({ status: 'downloading' });
    finish();
    await first;

    expect(h.backend.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(h.backend.startInstallerAfterExit).toHaveBeenCalledTimes(1);
  });

  it('Constructor_NoBackend_Throws', () => {
    expect(() => new UpdateInstaller({ ...({} as UpdateInstallerDeps), currentVersion: '1.0.0' })).toThrow(/backend/);
  });
});

/** The test feed can only ever be a local folder (U5). */
describe('updateFeedFrom', () => {
  it.each([
    ['--update-feed=http://127.0.0.1:8099/', 'http://127.0.0.1:8099'],
    ['--update-feed=http://localhost:8099/feed', 'http://localhost:8099/feed']
  ])('Loopback_%s_IsUsed', (arg, expected) => {
    expect(updateFeedFrom(['app.exe', arg])).toBe(expected);
  });

  it.each([
    '--update-feed=https://example.com/feed',
    '--update-feed=http://10.0.0.5:8099',
    '--update-feed=http://127.0.0.1.example.com/',
    '--update-feed=file:///C:/feed',
    '--update-feed=not a url'
  ])('Elsewhere_%s_Ignored', arg => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(updateFeedFrom(['app.exe', arg])).toBeNull();
    warn.mockRestore();
  });

  it('NoSwitch_GitHubReleaseFolder', () => {
    expect(updateFeedFrom(['app.exe'])).toBeNull();
    expect(releaseFeedUrl('v2.1.0')).toBe('https://github.com/Istalry/SprintTicker/releases/download/v2.1.0');
  });
});
