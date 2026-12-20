import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LATEST, REPO, VERSION, compare, createUpdater, parseManifest } from './assets/updater.mjs';

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const pub = publicKey.export({ type: 'spki', format: 'pem' });
const installer = Buffer.from('MZ fake installer');
const digest = crypto.createHash('sha256').update(installer).digest('hex');
const manifest = (version = '0.3.1', extra = {}) => JSON.stringify({ version, url: `https://github.com/${REPO}/releases/download/v${version}/ClaySetup-${version}-x64.exe`, sha256: digest, notes: 'Fixes', ...extra });
const sign = text => crypto.sign(null, Buffer.from(text), privateKey).toString('base64');

function fakeGitHub(files) {
  const seen = [];
  const fetch = async (url, init) => {
    seen.push(url);
    assert.equal(init.redirect, 'manual');
    const file = files[url];
    if (file?.redirect) return new Response(null, { status: 302, headers: { location: file.redirect } });
    if (file === undefined) return new Response('missing', { status: 404 });
    return new Response(file);
  };
  return { fetch, seen };
}

test('version compare and installer.iss agree with updater VERSION', async () => {
  assert.equal(compare('0.3.1', '0.3.0'), 1);
  assert.equal(compare('0.10.0', '0.9.9'), 1);
  assert.equal(compare('0.3.0', '0.3.0'), 0);
  const iss = await fs.readFile(new URL('./installer.iss', import.meta.url), 'utf8');
  assert.match(iss, new RegExp(`#define ClayVersion "${VERSION.replace(/\./g, '\\.')}"`));
  const cargo = await fs.readFile(new URL('./Cargo.toml', import.meta.url), 'utf8');
  assert.match(cargo, new RegExp(`version = "${VERSION.replace(/\./g, '\\.')}"`));
});

test('manifest must be signed by the release key and point at this repository', () => {
  const text = manifest();
  assert.equal(parseManifest(text, sign(text), pub).version, '0.3.1');
  assert.throws(() => parseManifest(text, sign(text + ' '), pub), /signature/);
  assert.throws(() => parseManifest(text, sign(text)), /signature/, 'the embedded production key rejects test signatures');
  const other = manifest('0.3.1', { url: 'https://github.com/evil/repo/releases/download/v0.3.1/ClaySetup-0.3.1-x64.exe' });
  assert.throws(() => parseManifest(other, sign(other), pub), /manifest/);
  const mismatch = manifest('0.3.2', { url: `https://github.com/${REPO}/releases/download/v0.3.2/ClaySetup-0.3.1-x64.exe` });
  assert.throws(() => parseManifest(mismatch, sign(mismatch), pub), /manifest/);
});

test('check, download, verify and stage an update for Clay.exe', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-update-'));
  const text = manifest();
  const asset = JSON.parse(text).url;
  const cdn = 'https://release-assets.githubusercontent.com/x/ClaySetup';
  const { fetch, seen } = fakeGitHub({ [LATEST]: text, [LATEST + '.sig']: sign(text), [asset]: { redirect: cdn }, [cdn]: installer });
  const updater = createUpdater({ home, version: '0.3.0', fetch, key: pub });
  await assert.rejects(updater.install(), /Download the update first/);
  const state = await updater.check();
  assert.equal(state.available, true);
  assert.equal(state.latest, '0.3.1');
  assert.equal((await updater.download()).ready, true);
  assert.ok(seen.includes(cdn), 'followed the GitHub CDN redirect');
  const staged = await updater.install();
  assert.equal(staged.installing, true);
  assert.equal(await fs.readFile(path.join(home, 'Updates/apply'), 'utf8'), 'ClaySetup-0.3.1-x64.exe');
  assert.deepEqual(await fs.readFile(path.join(home, 'Updates/ClaySetup-0.3.1-x64.exe')), installer);
  await fs.rm(home, { recursive: true, force: true });
});

test('tampered downloads, foreign redirects and old versions are refused', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-update-'));
  const text = manifest();
  const asset = JSON.parse(text).url;
  let updater = createUpdater({ home, version: '0.3.0', key: pub, fetch: fakeGitHub({ [LATEST]: text, [LATEST + '.sig']: sign(text), [asset]: 'tampered' }).fetch });
  await updater.check();
  await assert.rejects(updater.download(), /does not match/);
  updater = createUpdater({ home, version: '0.3.0', key: pub, fetch: fakeGitHub({ [LATEST]: text, [LATEST + '.sig']: sign(text), [asset]: { redirect: 'https://evil.example/x.exe' } }).fetch });
  await updater.check();
  await assert.rejects(updater.download(), /only downloaded from GitHub/);
  const old = manifest('0.2.9');
  updater = createUpdater({ home, version: '0.3.0', key: pub, fetch: fakeGitHub({ [LATEST]: old, [LATEST + '.sig']: sign(old) }).fetch });
  assert.equal((await updater.check()).available, false);
  await assert.rejects(updater.download(), /up to date/);
  updater = createUpdater({ home, version: '0.3.0', key: pub, fetch: fakeGitHub({}).fetch });
  await assert.rejects(updater.check(), /No Clay release/);
  await fs.rm(home, { recursive: true, force: true });
});
