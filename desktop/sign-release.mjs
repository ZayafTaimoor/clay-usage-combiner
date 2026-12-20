// Signs a Clay release for the in-app updater.
// Usage: node desktop/sign-release.mjs release/ClaySetup-0.3.0-x64.exe "Release notes"
// The private key stays outside the repository: %LOCALAPPDATA%\Clay\release-key\clay-release.pem
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, VERSION, parseManifest } from './assets/updater.mjs';

const [installer, notes = ''] = process.argv.slice(2);
const name = path.basename(installer || '');
const version = /^ClaySetup-(\d+\.\d+\.\d+)-x64\.exe$/.exec(name)?.[1];
if (!version) throw Error('Pass the path to ClaySetup-<version>-x64.exe');
if (version !== VERSION) throw Error(`Installer is ${version} but updater.mjs VERSION is ${VERSION}`);
const keyFile = process.env.CLAY_RELEASE_KEY || path.join(process.env.LOCALAPPDATA, 'Clay/release-key/clay-release.pem');
const key = crypto.createPrivateKey(fs.readFileSync(keyFile));
const manifest = JSON.stringify({
  version,
  url:`https://github.com/${REPO}/releases/download/v${version}/${name}`,
  sha256:crypto.createHash('sha256').update(fs.readFileSync(installer)).digest('hex'),
  notes,
  published:new Date().toISOString(),
}, null, 2);
const signature = crypto.sign(null, Buffer.from(manifest), key).toString('base64');
parseManifest(manifest, signature); // fails unless the embedded public key matches
const dir = path.dirname(installer);
fs.writeFileSync(path.join(dir, 'latest.json'), manifest);
fs.writeFileSync(path.join(dir, 'latest.json.sig'), signature + '\n');
console.log('Signed', name, JSON.parse(manifest).sha256);
