// In-app updates from the public GitHub releases of ZayafTaimoor/clay-usage-combiner.
// A release is trusted only if latest.json carries a valid Ed25519 signature from Clay's release key
// and the downloaded installer matches the SHA-256 inside it. Clay.exe runs the installer after exit.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const VERSION = '0.3.0';
export const REPO = 'ZayafTaimoor/clay-usage-combiner';
export const LATEST = `https://github.com/${REPO}/releases/latest/download/latest.json`;
export const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAi3ol4ZGFHjjxy8vbvtP4iRYlYbcRBzLHsCwvHALFmX8=
-----END PUBLIC KEY-----
`;
const HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const MAX_INSTALLER = 400 * 1024 * 1024;

export function compare(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

export function parseManifest(text, signature, key = PUBLIC_KEY) {
  let valid = false;
  try { valid = crypto.verify(null, Buffer.from(text), key, Buffer.from(String(signature).trim(), 'base64')); } catch {}
  if (!valid) throw Error('The update signature is not valid. Clay will not install it.');
  const m = JSON.parse(text);
  const version = m?.version;
  if (typeof version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) || typeof m.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(m.sha256) ||
      typeof m.url !== 'string' || !m.url.startsWith(`https://github.com/${REPO}/releases/download/`) || !m.url.endsWith(`/ClaySetup-${version}-x64.exe`))
    throw Error('The update manifest is not valid.');
  return {version, url:m.url, sha256:m.sha256, notes:typeof m.notes === 'string' ? m.notes.slice(0, 4000) : '', published:typeof m.published === 'string' ? m.published : ''};
}

// HTTPS GET that only follows redirects between GitHub release hosts.
async function get(fetch, url, timeout) {
  for (let hops = 0; hops < 6; hops++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !HOSTS.has(target.hostname)) throw Error('Updates are only downloaded from GitHub releases.');
    const response = await fetch(target.href, {redirect:'manual', signal:AbortSignal.timeout(timeout), headers:{'user-agent':'Clay-Desktop-Updater'}});
    if ([301, 302, 303, 307, 308].includes(response.status)) { url = new URL(response.headers.get('location'), target).href; continue; }
    if (response.status === 404) throw Error('No Clay release is published yet.');
    if (!response.ok) throw Error(`GitHub answered ${response.status}. Try again later.`);
    return response;
  }
  throw Error('Too many redirects while checking for updates.');
}

async function body(response, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Error('The download is larger than expected.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

export function createUpdater({home, version = VERSION, fetch = globalThis.fetch, key = PUBLIC_KEY, latest: source = LATEST}) {
  const dir = path.join(home, 'Updates');
  let latest = null, ready = null, checked = 0, busy = null;
  const status = () => ({current:version, latest:latest?.version || null, available:!!latest && compare(latest.version, version) > 0,
    notes:latest?.notes || '', published:latest?.published || '', ready:!!ready, checked});
  const once = fn => busy ||= fn().finally(() => { busy = null; });

  const check = () => once(async () => {
    const text = (await body(await get(fetch, source, 15000), 64 * 1024)).toString('utf8');
    const signature = (await body(await get(fetch, source + '.sig', 15000), 4096)).toString('utf8');
    latest = parseManifest(text, signature, key);
    checked = Date.now();
    if (ready && ready.version !== latest.version) ready = null;
    return status();
  });

  const download = () => once(async () => {
    if (!latest || compare(latest.version, version) <= 0) throw Error('Clay is up to date.');
    const data = await body(await get(fetch, latest.url, 30 * 60 * 1000), MAX_INSTALLER);
    if (sha256(data) !== latest.sha256) throw Error('The downloaded installer does not match the signed release. It was discarded.');
    await fs.mkdir(dir, {recursive:true});
    for (const name of await fs.readdir(dir)) if (/^ClaySetup-.*\.exe(\.part)?$/.test(name)) await fs.rm(path.join(dir, name), {force:true});
    const file = path.join(dir, `ClaySetup-${latest.version}-x64.exe`);
    await fs.writeFile(file + '.part', data);
    await fs.rename(file + '.part', file);
    ready = {version:latest.version, file, sha256:latest.sha256};
    return status();
  });

  // Clay.exe watches for Updates/apply, closes, runs the installer silently and reopens.
  const install = () => once(async () => {
    if (!ready) throw Error('Download the update first.');
    if (sha256(await fs.readFile(ready.file)) !== ready.sha256) { ready = null; throw Error('The downloaded installer changed. Download it again.'); }
    await fs.writeFile(path.join(dir, 'apply'), path.basename(ready.file));
    return {...status(), installing:true};
  });

  return {status, check, download, install};
}
