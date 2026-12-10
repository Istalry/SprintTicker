import { createHash, createPublicKey, verify } from 'crypto';
import { createReadStream } from 'fs';

/**
 * The key every release's latest.yml is signed with (`scripts/sign-update.js`),
 * Ed25519, base64 SPKI DER. The private half is the user's alone: a file on
 * their machine and the `UPDATE_SIGNING_KEY` secret of the repository.
 *
 * Changing it strands every installed copy: they would refuse each update
 * signed with the new key. A new key ships in a release signed with the old.
 * The signing script reads this line; keep it one line.
 */
export const UPDATE_PUBLIC_KEY = 'MCowBQYDK2VwAyEAE2p9Al6iwbRGjfLARoOGLOXNWEx0l1tRLJqrJAbVKD8=';

/** Beside latest.yml in every release: the base64 signature of its bytes. */
export const UPDATE_SIGNATURE_FILE = 'latest.yml.sig';

/** What a signed latest.yml vouches for. */
export interface SignedRelease {
  version: string;
  /** Base64 SHA-512 of the installer, as latest.yml writes it. */
  sha512: string;
}

/** A release this key did not sign, or one that says nothing usable. */
export class UpdateSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpdateSignatureError';
  }
}

/**
 * Checks latest.yml against its signature and reads what it vouches for.
 *
 * Why it exists (2026-12-10): electron-updater checks the installer only
 * against the SHA-512 in latest.yml, which sits in the same release. Whoever
 * can replace the installer can replace that file too, and the app would
 * install their file silently. The signature needs a key that never leaves
 * the user's hands. electron-updater's own check is Authenticode, which needs
 * a code-signing certificate this project does not buy (ROADMAP §2).
 *
 * @throws {UpdateSignatureError} when the signature does not match or the
 * file names no version or no hash.
 */
export function verifySignedRelease(manifest: Buffer, signatureBase64: string, publicKey: string = UPDATE_PUBLIC_KEY): SignedRelease {
  const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  const signature = Buffer.from(signatureBase64.trim(), 'base64');
  if (signature.length === 0 || !verify(null, manifest, key, signature)) {
    throw new UpdateSignatureError('The release is not signed with SprintTicker\'s key, so it was not installed.');
  }
  const text = manifest.toString('utf8');
  // Top-level keys only: the same names repeat, indented, under `files`.
  const version = text.match(/^version:\s*['"]?([^\s'"]+)/m)?.[1];
  const sha512 = text.match(/^sha512:\s*(\S+)/m)?.[1];
  if (!version || !sha512) throw new UpdateSignatureError('The signed release names no version or no installer hash.');
  return { version, sha512 };
}

/**
 * Reads a release's latest.yml and its signature from its folder. The bytes
 * are kept as they came: the signature is over them, not over text.
 */
export async function readSignedRelease(
  feedUrl: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
): Promise<{ manifest: Buffer; signature: string }> {
  const base = feedUrl.replace(/\/+$/, '');
  const read = async (name: string): Promise<Buffer> => {
    const response = await fetchFn(`${base}/${name}`, { redirect: 'follow' });
    if (!response.ok) {
      throw new UpdateSignatureError(name === UPDATE_SIGNATURE_FILE
        ? 'The release has no signature, so it was not installed.'
        : `Could not read the release (HTTP ${response.status}).`);
    }
    return Buffer.from(await response.arrayBuffer());
  };
  const [manifest, signature] = await Promise.all([read('latest.yml'), read(UPDATE_SIGNATURE_FILE)]);
  return { manifest, signature: signature.toString('utf8') };
}

/** The base64 SHA-512 of a file, as latest.yml writes it. */
export function fileSha512(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512');
    createReadStream(file)
      .on('data', chunk => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('base64')));
  });
}
