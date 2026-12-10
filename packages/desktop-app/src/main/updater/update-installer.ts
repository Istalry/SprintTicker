import { ArgumentNullException, UpdateStatusDTO } from '../../shared/dtos';
import { drainQueue } from '../services/queue-drain';
import { verifySignedRelease } from './update-signature';

/**
 * The part of electron-updater this uses, behind an interface so tests never
 * download or start anything (`electron-updater-backend.ts` is the real one).
 */
export interface UpdateBackend {
  /** Points the updater at one release's files: the folder holding its `latest.yml`. */
  setFeedURL(url: string): void;
  /** Reads that `latest.yml`. Answers the version it offers, or null when it offers nothing newer. */
  checkForUpdates(): Promise<string | null>;
  /**
   * Downloads the installer and checks it against the SHA-512 in `latest.yml`;
   * rejects on a mismatch. Answers the downloaded file's own base64 SHA-512,
   * which the caller holds to the signed release.
   */
  downloadUpdate(onProgress: (percent: number) => void): Promise<string>;
  /**
   * Starts the helper that installs once this process has exited, shows
   * that it is installing, and starts the app again (`update-relaunch.ts`).
   * The caller exits right after.
   */
  startInstallerAfterExit(version: string): void;
}

export interface UpdateInstallerDeps {
  backend: UpdateBackend;
  currentVersion: string;
  /** An installed build. The portable one cannot replace itself, nor `pnpm dev`. */
  canInstall: boolean;
  /** Where a version's files live: its GitHub release, or the test feed (`update-feed.ts`). */
  feedUrlFor: (version: string) => string;
  /** Reads a release's latest.yml and its signature (`readSignedRelease`). */
  readSigned: (feedUrl: string) => Promise<{ manifest: Buffer; signature: string }>;
  /** The key releases are signed with; tests pass their own. */
  publicKey?: string;
  /** Tells every window. */
  publish: (status: UpdateStatusDTO) => void;
  /** One pass over the provider queue, as End my day's (`queue-drain.ts`). */
  drainOnce: () => Promise<boolean>;
  /**
   * Quits the app the ordinary way -- the bar handed back, the decks closed,
   * the database closed -- and runs `then` once that is done, just before
   * exiting.
   */
  quitThen: (then: () => void) => void;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

/** The longest reason the banner shows; the whole error goes to the log. */
export const UPDATE_REASON_MAX_CHARS = 160;

/**
 * An error as one short line. electron-updater's carry the whole HTTP
 * answer -- status, headers, body -- after the first line.
 */
function shortReason(err: unknown): string {
  const text = (err instanceof Error ? err.message : String(err)).split(/\r?\n/)[0].trim();
  return text.length > UPDATE_REASON_MAX_CHARS ? `${text.slice(0, UPDATE_REASON_MAX_CHARS - 1)}…` : text || 'Unknown error.';
}

/** The release the check found, as the banner shows it. */
export interface FoundUpdate {
  latestVersion: string;
  releaseUrl: string;
}

/**
 * Update and restart (U1, U2): download, check, send the day's time, quit
 * the normal way, install, start again.
 *
 * Nothing is downloaded before the click (the user's choice, 2026-12-10).
 * The order after it is the point of this class:
 *  - the version installed is the one the banner named: the updater is
 *    pointed at that release's own folder, never at "the latest", which may
 *    have moved since;
 *  - nothing is installed that the release key did not sign: latest.yml's
 *    signature is checked before the download, and the file downloaded is
 *    held to the hash it signed (`update-signature.ts`);
 *  - the day's time leaves before the app does -- every send waits ten
 *    seconds for Undo, and a quit took them down with it (End my day had
 *    the same bug, P10a);
 *  - the installer starts only after the app has gone: it kills a
 *    process still running about two seconds after it starts, and a bar
 *    being cleared then is left showing the last frame;
 *  - the app is started again by our helper, not by the installer, whose
 *    relaunch never fired (`update-relaunch.ts`).
 * A failure says so and offers the release page; it never reads as "up to
 * date" (audit F-18).
 */
export class UpdateInstaller {
  private readonly _deps: UpdateInstallerDeps;
  private _busy = false;

  constructor(deps: UpdateInstallerDeps) {
    if (!deps) throw new ArgumentNullException('deps');
    if (!deps.backend) throw new ArgumentNullException('deps.backend');
    if (!deps.currentVersion) throw new ArgumentNullException('deps.currentVersion');
    this._deps = deps;
  }

  public get canInstall(): boolean {
    return this._deps.canInstall;
  }

  /** Downloading or restarting: a check's answer must not replace that on the screen. */
  public isBusy(): boolean {
    return this._busy;
  }

  /** Runs the whole update. Answers the last status it published. */
  public async install(found: FoundUpdate): Promise<UpdateStatusDTO> {
    if (!found?.latestVersion) throw new ArgumentNullException('found.latestVersion');
    const { currentVersion } = this._deps;
    const { latestVersion, releaseUrl } = found;
    const fail = (reason: string): UpdateStatusDTO => {
      const status: UpdateStatusDTO = { status: 'install-failed', currentVersion, latestVersion, releaseUrl, reason };
      this._deps.publish(status);
      return status;
    };

    if (!this._deps.canInstall) return fail('This copy cannot update itself. Download the new version from the release page.');
    if (this._busy) return { status: 'downloading', currentVersion, latestVersion, percent: 0 };
    this._busy = true;

    try {
      this._deps.publish({ status: 'downloading', currentVersion, latestVersion, percent: 0 });
      const feedUrl = this._deps.feedUrlFor(latestVersion);
      // Before a byte of the installer: a release this key did not sign is
      // not downloaded at all.
      const { manifest, signature } = await this._deps.readSigned(feedUrl);
      const signed = verifySignedRelease(manifest, signature, this._deps.publicKey);
      if (signed.version !== latestVersion) {
        this._busy = false;
        return fail(`The signed release is ${signed.version}, not ${latestVersion}. Check again.`);
      }
      this._deps.backend.setFeedURL(feedUrl);
      const offered = await this._deps.backend.checkForUpdates();
      if (offered !== latestVersion) {
        this._busy = false;
        return fail(offered
          ? `The release offers ${offered}, not ${latestVersion}. Check again.`
          : `The release for ${latestVersion} offers nothing to install.`);
      }

      let shown = 0;
      const downloaded = await this._deps.backend.downloadUpdate(percent => {
        // Whole percents only: each one is a message to every window.
        const whole = Math.min(100, Math.max(0, Math.floor(percent)));
        if (whole === shown) return;
        shown = whole;
        this._deps.publish({ status: 'downloading', currentVersion, latestVersion, percent: whole });
      });
      // electron-updater read latest.yml on its own; what counts is that the
      // file on disk is the one the signature vouches for.
      if (downloaded !== signed.sha512) {
        this._busy = false;
        return fail('The download is not the signed release, so it was not installed.');
      }
    } catch (err) {
      this._busy = false;
      console.warn('[Updates] Update and restart failed:', err);
      return fail(shortReason(err));
    }

    const restarting: UpdateStatusDTO = { status: 'restarting', currentVersion, latestVersion };
    this._deps.publish(restarting);
    // Gives up after the drain's 30 s: what is not sent stays queued and goes
    // from the new version.
    await drainQueue({
      drainOnce: this._deps.drainOnce,
      stillWanted: () => true,
      now: this._deps.now,
      wait: this._deps.wait
    });
    this._deps.quitThen(() => this._deps.backend.startInstallerAfterExit(latestVersion));
    return restarting;
  }
}
