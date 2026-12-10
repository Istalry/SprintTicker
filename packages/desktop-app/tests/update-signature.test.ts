import { describe, it, expect, vi } from 'vitest';
import { createHash, generateKeyPairSync, sign } from 'crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import {
  UPDATE_PUBLIC_KEY,
  UpdateSignatureError,
  fileSha512,
  readSignedRelease,
  verifySignedRelease
} from '../src/main/updater/update-signature';

const KEYS = generateKeyPairSync('ed25519');
const PUBLIC_KEY = KEYS.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const MANIFEST = Buffer.from("version: 2.1.0\nfiles:\n  - url: a.exe\n    sha512: aW5uZXI=\npath: a.exe\nsha512: b3V0ZXI=\n");
const signatureOf = (data: Buffer) => sign(null, data, KEYS.privateKey).toString('base64');

/** Signed updates: the app installs only what the release key signed. */
describe('update signature', () => {
  it('VerifySignedRelease_Signed_AnswersTheTopLevelVersionAndHash', () => {
    expect(verifySignedRelease(MANIFEST, signatureOf(MANIFEST), PUBLIC_KEY)).toEqual({ version: '2.1.0', sha512: 'b3V0ZXI=' });
  });

  it('VerifySignedRelease_OneByteChanged_Throws', () => {
    const changed = Buffer.from(MANIFEST.toString().replace('2.1.0', '2.1.1'));
    expect(() => verifySignedRelease(changed, signatureOf(MANIFEST), PUBLIC_KEY)).toThrow(UpdateSignatureError);
  });

  it('VerifySignedRelease_EmptyOrGarbageSignature_Throws', () => {
    expect(() => verifySignedRelease(MANIFEST, '', PUBLIC_KEY)).toThrow(UpdateSignatureError);
    expect(() => verifySignedRelease(MANIFEST, 'bm90IGEgc2lnbmF0dXJl', PUBLIC_KEY)).toThrow(UpdateSignatureError);
  });

  it('VerifySignedRelease_SignedButNoHash_Throws', () => {
    const bare = Buffer.from('version: 2.1.0\n');
    expect(() => verifySignedRelease(bare, signatureOf(bare), PUBLIC_KEY)).toThrow(/no version or no installer hash/);
  });

  it('VerifySignedRelease_DefaultKey_IsTheAppsAndRefusesAnotherKeysSignature', () => {
    expect(Buffer.from(UPDATE_PUBLIC_KEY, 'base64')).toHaveLength(44);
    expect(() => verifySignedRelease(MANIFEST, signatureOf(MANIFEST))).toThrow(UpdateSignatureError);
  });

  it('SignScript_ReadsTheSamePublicKey', () => {
    // scripts/sign-update.js finds the key by this exact line; a reformat would break the release build.
    const source = readFileSync(path.resolve(__dirname, '../src/main/updater/update-signature.ts'), 'utf8');
    expect(source).toContain(`export const UPDATE_PUBLIC_KEY = '${UPDATE_PUBLIC_KEY}';`);
  });

  it('ReadSignedRelease_ReadsBothFilesFromTheFolder_AsBytes', async () => {
    const fetchFn = vi.fn(async (url: string) => new Response(url.endsWith('.sig') ? 'c2ln\n' : MANIFEST));

    const read = await readSignedRelease('https://example.test/releases/download/v2.1.0/', fetchFn as unknown as typeof fetch);

    expect(fetchFn.mock.calls.map(c => c[0])).toEqual([
      'https://example.test/releases/download/v2.1.0/latest.yml',
      'https://example.test/releases/download/v2.1.0/latest.yml.sig'
    ]);
    expect(read.manifest.equals(MANIFEST)).toBe(true);
    expect(read.signature).toBe('c2ln\n');
  });

  it('ReadSignedRelease_NoSignature_SaysSo', async () => {
    const fetchFn = vi.fn(async (url: string) => new Response('', { status: url.endsWith('.sig') ? 404 : 200 }));

    await expect(readSignedRelease('https://example.test/v', fetchFn as unknown as typeof fetch))
      .rejects.toThrow('The release has no signature, so it was not installed.');
  });

  it('FileSha512_AnswersBase64_AsLatestYmlWritesIt', async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'sha-')), 'setup.exe');
    writeFileSync(file, 'installer bytes');

    expect(await fileSha512(file)).toBe(createHash('sha512').update('installer bytes').digest('base64'));
  });
});
