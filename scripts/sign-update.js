#!/usr/bin/env node
'use strict';

/**
 * Signs a release's latest.yml, so the app installs only what this key signed.
 *
 *   node scripts/sign-update.js keygen <private-key-file>
 *   node scripts/sign-update.js sign <latest.yml> [--optional]
 *   node scripts/sign-update.js verify <latest.yml>
 *
 * The signature is Ed25519 over the file's exact bytes, written base64 to
 * `<latest.yml>.sig`. latest.yml names the installer and its SHA-512, so
 * signing it signs the installer too; the app checks both before it installs
 * (`update-signature.ts`).
 *
 * The private key comes from UPDATE_SIGNING_KEY (the PEM itself, as CI's
 * secret), else UPDATE_SIGNING_KEY_FILE, else the default file below. The
 * public key is read from the app's source, never kept here a second time:
 * `sign` checks its own signature against it, so a wrong key fails the build
 * instead of every user's update.
 *
 * `--optional` (package:win) builds without a key with a warning: a local
 * build is not a release. CI's sign step has no such flag.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_KEY_FILE = path.join(os.homedir(), '.sprintticker-keys', 'update-signing.pem');
const SIGNATURE_SOURCE = path.resolve(__dirname, '../packages/desktop-app/src/main/updater/update-signature.ts');

function fail(message) {
  console.error(`[sign-update] ${message}`);
  process.exit(1);
}

function embeddedPublicKey() {
  const source = fs.readFileSync(SIGNATURE_SOURCE, 'utf8');
  const match = source.match(/export const UPDATE_PUBLIC_KEY = '([A-Za-z0-9+/=]+)';/);
  if (!match) fail(`No UPDATE_PUBLIC_KEY in ${SIGNATURE_SOURCE}.`);
  return crypto.createPublicKey({ key: Buffer.from(match[1], 'base64'), format: 'der', type: 'spki' });
}

function privateKey() {
  if (process.env.UPDATE_SIGNING_KEY) return crypto.createPrivateKey(process.env.UPDATE_SIGNING_KEY);
  const file = process.env.UPDATE_SIGNING_KEY_FILE || DEFAULT_KEY_FILE;
  if (!fs.existsSync(file)) return null;
  return crypto.createPrivateKey(fs.readFileSync(file, 'utf8'));
}

function verifyFile(manifestPath) {
  const sigPath = `${manifestPath}.sig`;
  if (!fs.existsSync(sigPath)) return `${sigPath} is missing`;
  const signature = Buffer.from(fs.readFileSync(sigPath, 'utf8').trim(), 'base64');
  const ok = crypto.verify(null, fs.readFileSync(manifestPath), embeddedPublicKey(), signature);
  return ok ? null : `${sigPath} does not match the app's public key`;
}

function keygen(file) {
  if (!file) fail('keygen needs the file to write the private key to.');
  if (fs.existsSync(file)) fail(`${file} exists; refusing to replace a key releases may already be signed with.`);
  const { publicKey, privateKey: secret } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, secret.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.log(`Private key written to ${file}. Back it up; never commit it.`);
  console.log('Public key, for UPDATE_PUBLIC_KEY in update-signature.ts:');
  console.log(publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
}

function sign(manifestPath, optional) {
  if (!manifestPath || !fs.existsSync(manifestPath)) fail(`No latest.yml at ${manifestPath}.`);
  const key = privateKey();
  if (!key) {
    if (optional) {
      // A signature left by an earlier build would not match this latest.yml.
      fs.rmSync(`${manifestPath}.sig`, { force: true });
      console.warn('[sign-update] WARNING: no signing key, so latest.yml is NOT signed.');
      console.warn('[sign-update] The app refuses to install an unsigned update: do not release this build.');
      return;
    }
    fail(`No signing key: set UPDATE_SIGNING_KEY or UPDATE_SIGNING_KEY_FILE, or put it at ${DEFAULT_KEY_FILE}.`);
  }
  const signature = crypto.sign(null, fs.readFileSync(manifestPath), key);
  fs.writeFileSync(`${manifestPath}.sig`, `${signature.toString('base64')}\n`);
  const problem = verifyFile(manifestPath);
  if (problem) fail(`Signed with a key that is not the app's: ${problem}.`);
  console.log(`[sign-update] Signed ${manifestPath}.`);
}

function verify(manifestPath) {
  if (!manifestPath || !fs.existsSync(manifestPath)) fail(`No latest.yml at ${manifestPath}.`);
  const problem = verifyFile(manifestPath);
  if (problem) fail(problem);
  console.log(`[sign-update] ${manifestPath} is signed with the app's key.`);
}

module.exports = { verifyFile };

if (require.main === module) {
  const [command, target, flag] = process.argv.slice(2);
  if (command === 'keygen') keygen(target);
  else if (command === 'sign') sign(target, flag === '--optional');
  else if (command === 'verify') verify(target);
  else fail('Usage: sign-update.js keygen <file> | sign <latest.yml> [--optional] | verify <latest.yml>');
}
