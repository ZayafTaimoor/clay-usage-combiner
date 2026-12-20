"""python -I stage-release.py <new absolute stage dir> (Windows x64, Python 3.13+).

Use public, digest-pinned inputs only. No npm install, lifecycle hooks, user
configuration, running servers, developer trees or locally patched assets.
"""
import base64
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
import zipfile


REGISTRY = 'https://registry.npmjs.org/'
UI = '@siteboon/claude-code-ui'
VERSION = '1.27.1'
# npm gitHead is the parent (package.json still says 1.27.0). Dereferenced
# v1.27.1 matches the published package, including all server/shared sources.
COMMIT = '051a6b1e74893e6bbb77f7e7b7516a910a0bd546'
SDK = '@anthropic-ai/claude-agent-sdk'
SERVER = set('''@anthropic-ai/claude-agent-sdk @iarna/toml @octokit/rest @openai/codex-sdk
bcrypt better-sqlite3 chokidar cors cross-spawn express gray-matter jsonwebtoken
mime-types multer node-fetch node-pty sqlite sqlite3 web-push ws'''.split())
# The backend also imports these without listing them as production dependencies.
EXTRA = {'shell-quote', 'form-data', 'openai'}
# refresh-frontend.py separately audits and rebuilds the browser tree.
PINS = sorted('''ws@8.23.4 multer@2.5.0 proxy-addr@2.0.8 cross-spawn@7.1.2
body-parser@1.20.9 js-yaml@3.15.3 path-to-regexp@0.1.13 qs@6.16.3 jws@3.2.3
zod@4.6.7 express@4.22.3 semver@7.8.6 shell-quote@1.12.0 form-data@4.0.7
openai@6.49.0 hasown@2.0.4 asynckit@0.4.0 combined-stream@1.0.8 delayed-stream@1.0.0
http-errors@2.0.1 statuses@2.0.2 raw-body@2.5.3 send@0.19.2 serve-static@1.16.3
side-channel@1.1.1 side-channel-list@1.0.1 finalhandler@1.3.2'''.split())
PINS_SHA256 = '6ee44a35d96f8ee9ce5d5c078234252ca227f4c83c4ebb8fedebf5fc8e33d608'
SQLITE = {
    'sqlite3': ('TryGhost/node-sqlite3', '5.1.7', 'napi-v6', 'node_sqlite3',
                '7a55f7adb5fc3126156c56253511ec5ac38110531281ecbafbe71244555e93ce'),
    'better-sqlite3': ('WiseLibs/better-sqlite3', '12.6.2', 'node-v137', 'better_sqlite3',
                       '697a0e0cf5068742b6ef01c6c91b6dd7e3a838822ab037e6d6f5cd7508f3ac3e'),
}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def fetch(url, digest=None):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=90) as response:
                data = response.read()
            break
        except urllib.error.HTTPError as exc:
            if exc.code < 500 or attempt == 2:
                raise
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == 2:
                raise
    if digest:
        check(hashlib.sha256(data).hexdigest() == digest, f'SHA256 mismatch: {url}')
    return data


def npm_archive(spec, integrity=None):
    name, version = spec.rsplit('@', 1)
    url = f'{REGISTRY}{name}/-/{name.split("/")[-1]}-{version}.tgz'
    data = fetch(url)
    if integrity:
        actual = base64.b64encode(hashlib.sha512(data).digest()).decode()
        check('sha512-' + actual == integrity, f'npm integrity mismatch: {spec}')
    return data


def tar(data):
    return tarfile.open(fileobj=io.BytesIO(data), mode='r:gz')


def put(root, relative, data):
    # Never extract archive paths, links or file metadata directly on Windows.
    for part in relative.split('/'):
        check(part and not part.startswith('.') and not os.path.isreserved(part)
              and '\\' not in part and ':' not in part, f'Invalid asset: {relative}')
    out = root / relative
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open('xb') as f:
        f.write(data)


def programs(root):
    node = 'node-v24.24.0-win-x64'
    data = fetch(f'https://nodejs.org/dist/v24.24.0/{node}.zip',
                 '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc')
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        put(root, 'runtime/node.exe', z.read(node + '/node.exe'))
        put(root, 'licenses/node-v24.24.0-LICENSE.txt', z.read(node + '/LICENSE'))
    data = fetch('https://github.com/router-for-me/CLIProxyAPI/releases/download/v8.1.31/'
                 'CLIProxyAPI_8.1.31_windows_amd64.zip',
                 '08425d64d599b34d6e2ad15dff17372aa5e95189bd20758205dc6fea7e317650')
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        proxy = z.read('cli-proxy-api.exe')
        put(root, 'runtime/cli-proxy-api.exe', proxy)
        put(root, 'licenses/CLIProxyAPI-8.1.31-LICENSE.txt', z.read('LICENSE'))
    return sorted(set(re.findall(rb'\ndep\t([^\t\n]+)\t([^\t\n]+)\th1:([^\n]+)', proxy)))


def ui_files(root):
    source = fetch(f'https://codeload.github.com/siteboon/claudecodeui/tar.gz/{COMMIT}',
                   '035730c4e00db6b832bc4c53908997f0b9f1781ea085228e10e894054a4b2b03')
    put(root, f'source/claudecodeui-{VERSION}-{COMMIT}.tar.gz', source)
    package = npm_archive(f'{UI}@{VERSION}',
        'sha512-jyMIquTFyokODwmAkOVyeR/+KbKodiviFrr4WdH9Yy6U+yyMtP2JDSaxcMMQhHuGpvL3bkUIS2Y5TbQtGCAA6g==')
    with tar(source) as src, tar(package) as pkg:
        def original(name):
            return src.extractfile(f'claudecodeui-{COMMIT}/{name}').read()

        lock = json.loads(original('package-lock.json'))['packages']
        meta = json.loads(original('package.json'))
        check((meta['name'], meta['version']) == (UI, VERSION) and
              meta['dependencies'] == lock['']['dependencies'], 'Source/lock mismatch')
        put(root, 'runtime/ui/NOTICE', original('NOTICE'))
        for member in pkg:
            path = member.name.removeprefix('package/')
            if not member.isfile() or not member.name.startswith('package/'):
                continue
            if path in ('package.json', 'LICENSE', 'server/database/init.sql') or (
                    path.startswith(('server/', 'shared/')) and path.endswith('.js')):
                data = pkg.extractfile(member).read()
                check(data == original(path), f'Upstream mismatch: {path}')
            elif (path in {'dist/index.html', 'dist/sw.js', 'dist/manifest.json',
                           'dist/api-docs.html', 'dist/clear-cache.html'} or
                  re.fullmatch(r'dist/assets/[\w.-]+\.(js|css|woff2?|ttf)', path) or
                  re.fullmatch(r'dist/(icons/)?[\w-]+\.(png|svg)', path)):
                data = pkg.extractfile(member).read()
            else:
                continue
            put(root, 'runtime/ui/' + path, data)
    return lock


def name_of(path):
    return path.split('node_modules/')[-1]


def resolve(lock, parent, dep):
    while True:
        path = (parent + '/' if parent else '') + 'node_modules/' + dep
        if path in lock:
            return path
        check(parent, f'Missing lock entry: {dep}')
        parent = parent.rpartition('node_modules/')[0].rstrip('/')


def closure(lock, roots):
    pending = [resolve(lock, '', name) for name in roots]
    selected = {}
    while pending:
        path = pending.pop()
        if path in selected:
            continue
        entry = selected[path] = lock[path]
        deps = set(entry.get('dependencies', {}))
        deps.update(name for name in entry.get('peerDependencies', {}) if not
                    entry.get('peerDependenciesMeta', {}).get(name, {}).get('optional'))
        # Only prebuilt native runtime code; no compilers, installers or CLI payloads.
        deps -= {'@openai/codex', 'node-addon-api', 'prebuild-install', 'node-gyp'}
        if name_of(path) == 'sqlite3':
            deps.discard('tar')
        pending.extend(resolve(lock, path, dep) for dep in deps)
    return selected


def server_lock(lock, pool):
    blobs = dict(zip(PINS, pool.map(npm_archive, PINS)))
    # SHA256 of concatenated 32-byte archive digests in sorted name@version order.
    digest = hashlib.sha256(b''.join(hashlib.sha256(b).digest() for b in blobs.values()))
    check(digest.hexdigest() == PINS_SHA256, 'Server override digest mismatch')
    updated = lock.copy()
    for spec, data in blobs.items():
        with tar(data) as pkg:
            meta = json.loads(pkg.extractfile('package/package.json').read())
        name = meta['name']
        check(name + '@' + meta['version'] == spec, f'Incorrect pin: {spec}')
        path = 'node_modules/' + name
        if name == 'semver':
            path = 'node_modules/jsonwebtoken/' + path
        updated[path] = meta
    for name in ('mime-types', 'mime-db'):
        updated['node_modules/form-data/node_modules/' + name] = lock['node_modules/accepts/node_modules/' + name]
    return closure(updated, SERVER | EXTRA), blobs


LEGAL = re.compile(r'(licen[cs]es?|notice|copyright|copying|patents|third[-_ ]party[-_ ]notices?)([._ -].*)?', re.I)
NATIVE = {
    'node-pty': {'prebuilds/win32-x64/conpty.node', 'prebuilds/win32-x64/conpty_console_list.node'},
    'bcrypt': {'prebuilds/win32-x64/bcrypt.node'},
}
JSON_ASSETS = {'mime-db': {'db.json'}, 'mime': {'types.json'}, 'statuses': {'codes.json'},
               'tr46': {'lib/mappingTable.json'}, 'iconv-lite': {'encodings/tables/big5-added.json',
               'encodings/tables/cp936.json', 'encodings/tables/cp949.json', 'encodings/tables/cp950.json',
               'encodings/tables/eucjp.json', 'encodings/tables/gb18030-ranges.json',
               'encodings/tables/gbk-added.json', 'encodings/tables/shiftjis.json'}}
NONPROGRAM = set('''test tests __tests__ __mocks__ mocks fixture fixtures examples example bench benchmark
benchmarks coverage demo docs doc tools scripts bin node_modules vendor typings typescript'''.split())


def program_asset(name, path):
    if path == 'package.json' or path in NATIVE.get(name, ()) or path in JSON_ASSETS.get(name, ()):
        return True
    if name == SDK:
        return path == 'sdk.mjs'
    if name == '@openai/codex-sdk':
        return path == 'dist/index.js'
    if name == 'node-gyp-build':
        return path in {'index.js', 'node-gyp-build.js'}
    if name == 'mime':
        return path == 'mime.js'
    parts = path.lower().split('/')
    if any(p in NONPROGRAM or p.startswith('.') for p in parts):
        return False
    if re.search(r'(^|[.\-/])(tests?|spec|bench|bin|cli|config|webpack|rollup|gulpfile|gruntfile)([.-]|$)', parts[-1]):
        return False
    return parts[-1] == 'package.json' or path.endswith(('.js', '.mjs', '.cjs'))


def package_files(ui, spec, record, destinations, blobs):
    name, version = spec.rsplit('@', 1)
    data = blobs.get(spec) or npm_archive(spec, record['integrity'])
    notices = []
    with tar(data) as pkg:
        # Older npm tarballs use a commit-specific directory instead of package/.
        manifests = [m for m in pkg if m.isfile() and m.name.partition('/')[2] == 'package.json']
        check(len(manifests) == 1, f'Invalid package root: {spec}')
        meta = json.loads(pkg.extractfile(manifests[0]).read())
        check((meta['name'], meta['version']) == (name, version), f'Mismatched package: {spec}')
        for member in pkg:
            if not member.isfile():
                continue
            path = member.name.partition('/')[2]
            if LEGAL.fullmatch(PurePosixPath(path).name) and not path.endswith(('.js', '.ts')):
                notices.append((path, pkg.extractfile(member).read()))
            elif name == SDK and path == 'README.md':
                notices.append((path, pkg.extractfile(member).read()))
            if destinations and program_asset(name, path):
                content = pkg.extractfile(member).read()
                for dest in destinations:
                    put(ui, dest + '/' + path, content)
        if not notices:
            for member in pkg.getmembers():
                if member.isfile() and member.name.lower().endswith('/readme.md'):
                    text = pkg.extractfile(member).read()
                    m = re.search(rb'(?im)^#{1,4}\s*licen[sc]e\b', text)
                    if m:
                        notices.append(('README license section', text[m.start():]))
                    break
    return format_notice(spec, meta.get('license', record.get('license', 'unspecified')), notices)


# Upstream notices not included in the particular release tarballs/zips.
SUPPLEMENT = {
    'github.com/mattn/go-localereader@v0.0.1': (
        'mattn/go-localereader/6bae6c923850ab5e0da9f36f69811ffe17064228/LICENSE',
        'dceede03550621e65ec7b79fcba87cf6dbb9d31132a8ae71a8fe8ceec0af7da3'),
    'http_ece@1.2.0': (
        'martinthomson/encrypted-content-encoding/0562510a30819f52424724a6fd5504becacd98a1/LICENSE',
        '717363ac0c7f0883042868db171cfed1f4b423119249eac9bce5131291017ea8'),
    'eastasianwidth@0.2.0': (
        'komagata/eastasianwidth/f42b1e7b2a403d2050dda1141211b4e198e50e70/MIT-LICENSE.txt',
        '543f72322f0ec407fc96f9d2ea9c9af98db9b8448fdd99483be94d65a1011b16'),
    'tr46@0.0.3': ('jsdom/tr46/feff5a1db5fbae23242c15efa4e64f71c9750af0/LICENSE.md',
                   '499d6d466d064e0460427967a344e2a32fcb86ea8c6cd1a285ec4f1fa03fba67'),
}
MIT_ATTRIBUTION = {
    'format@0.2.2': b'Copyright 2010 - 2013 Sami Samhuri <sami@samhuri.net>',
    '@replit/codemirror-minimap@0.5.2': b'Author: Brady Madden (Replit); MIT per package.json',
}


def format_notice(spec, license_id, notices):
    if spec in SUPPLEMENT:
        path, digest = SUPPLEMENT[spec]
        notices.append((path, fetch('https://raw.githubusercontent.com/' + path, digest)))
    if spec in MIT_ATTRIBUTION:
        license_id = 'MIT'
        path, digest = SUPPLEMENT['tr46@0.0.3']
        text = fetch('https://raw.githubusercontent.com/' + path, digest)
        notices.append(('MIT terms with package attribution', MIT_ATTRIBUTION[spec] + b'\n\n' +
                        text[text.index(b'Permission is hereby granted'):]))
    check(notices, f'License text missing: {spec} ({license_id})')
    header = f'\n\n===== {spec} | {license_id} =====\n'
    return header + ''.join(f'\n--- {path} ---\n' + text.decode('utf-8', 'replace')
                            for path, text in notices)


def dependencies(root, lock, pool):
    runtime, blobs = server_lock(lock, pool)
    audit('Server', runtime)
    records, destinations = {}, defaultdict(list)
    for path, record in runtime.items():
        spec = record.get('name', name_of(path)) + '@' + record['version']
        records[spec] = record
        destinations[spec].append(path)
    print(f'Fetching {len(destinations)} server packages', flush=True)
    ui = root / 'runtime/ui'

    def process(spec):
        return package_files(ui, spec, records[spec], destinations.get(spec, []), blobs)

    notices = ''.join(pool.map(process, sorted(records)))
    put(root, 'licenses/npm-dependencies.txt', notices.encode())
    for name, (repo, version, abi, module, digest) in SQLITE.items():
        check(runtime['node_modules/' + name]['version'] == version, name + ' version mismatch')
        data = fetch(f'https://github.com/{repo}/releases/download/v{version}/'
                     f'{name}-v{version}-{abi}-win32-x64.tar.gz', digest)
        with tar(data) as pkg:
            path = f'build/Release/{module}.node'
            put(ui, f'node_modules/{name}/{path}', pkg.extractfile(path).read())


def go_notice(dep):
    # Go module zip h1 sums embedded in the pinned proxy authenticate the notices.
    name, version, expected = (part.decode() for part in dep)
    escaped = re.sub('[A-Z]', lambda m: '!' + m[0].lower(), name)
    data = fetch(f'https://proxy.golang.org/{escaped}/@v/{version}.zip')
    notices = []
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        digest = hashlib.sha256()
        for path in sorted(z.namelist()):
            content = z.read(path)
            digest.update(f'{hashlib.sha256(content).hexdigest()}  {path}\n'.encode())
            if LEGAL.fullmatch(PurePosixPath(path).name) and not path.endswith('.go'):
                notices.append((path, content))
        check(base64.b64encode(digest.digest()).decode() == expected, f'Go module mismatch: {name}')
    return format_notice(name + '@' + version, 'Go module', notices)


def proxy_licenses(root, deps, pool):
    check(len(deps) == 101, 'Unexpected proxy dependency count')
    go = fetch('https://raw.githubusercontent.com/golang/go/go1.26.10/LICENSE',
               '911f8f5782931320f5b8d1160a76365b83aea6447ee6c04fa6d5591467db9dad')
    put(root, 'licenses/go-1.26.10-LICENSE.txt', go)
    notices = ''.join(pool.map(go_notice, deps))
    put(root, 'licenses/proxy-dependencies.txt', notices.encode())


SMOKE = r'''
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';
const require = createRequire(import.meta.url);
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.equal(process.versions.modules, '137');
(async () => {
  for (const name of process.argv.slice(1)) {
    const url = fileURLToPath(import.meta.resolve(name));
    assert(url.startsWith(path.join(process.cwd(), 'node_modules') + path.sep), url);
    await import(name);
  }
  const db = require('better-sqlite3')(':memory:');
  assert.equal(db.prepare('SELECT 1').pluck().get(), 1);
  db.close();
  const sqlite = require('sqlite3');
  await new Promise((ok, fail) => {
    const db = new sqlite.Database(':memory:', err => err ? fail(err) : db.close(e => e ? fail(e) : ok()));
  });
  const bcrypt = require('bcrypt');
  assert(bcrypt.compareSync('test', bcrypt.hashSync('test', 4)));
  require('./node_modules/node-pty/prebuilds/win32-x64/conpty_console_list.node');
  await new Promise((ok, fail) => {
    const term = require('node-pty').spawn(process.execPath, ['--version'], {env: process.env});
    const timer = setTimeout(() => fail(Error('ConPTY timed out')), 10000);
    term.onExit(({exitCode}) => { clearTimeout(timer); exitCode === 0 ? ok() : fail(Error('ConPTY failed')); });
  });
  // Imported SDKs may retain background handles after all checks finish.
  process.stdout.write('Windows x64: server imports, node-pty, sqlite3, better-sqlite3, bcrypt passed\n',
                       () => process.exit(0));
})().catch(e => { console.error(e); process.exit(1); });
'''


def verify(root):
    ui = root / 'runtime/ui'
    for path in ('dist/assets/index-gUIvfPFf.js', 'dist/index.html', 'server/index.js',
                 'server/database/init.sql', 'shared/modelConstants.js', 'LICENSE',
                 'node_modules/' + SDK + '/sdk.mjs'):
        check((ui / path).is_file(), 'Missing ' + path)
    before = set(root.rglob('*'))
    env = {'SystemRoot': os.environ['SystemRoot'], 'USERPROFILE': str(root), 'HOME': str(root),
           'TEMP': str(root), 'TMP': str(root), 'NODE_ENV': 'production'}
    subprocess.run([ui.parent / 'node.exe', '--no-global-search-paths', '--input-type=module', '-e', SMOKE, '--',
                    *sorted(SERVER | EXTRA)], cwd=ui, env=env, check=True, timeout=60)
    check(set(root.rglob('*')) == before, 'Smoke test changed staging inventory')
    for path in before:
        check(not path.is_symlink() and not path.is_junction(), 'Unexpected link: ' + str(path))
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        if path.suffix.lower() == '.exe':
            check(rel in {'runtime/node.exe', 'runtime/cli-proxy-api.exe'}, rel)
        check(not path.name.startswith('.') and path.suffix.lower() not in
              {'.env', '.db', '.sqlite', '.sqlite3', '.log', '.pem', '.key', '.yaml', '.yml', '.dll'}, rel)


def audit(label, tree):
    versions = defaultdict(list)
    for path, entry in tree.items():
        name = name_of(path)
        if entry['version'] not in versions[name]:
            versions[name].append(entry['version'])
    request = urllib.request.Request(REGISTRY + '-/npm/v1/security/advisories/bulk',
        data=json.dumps(versions).encode(), headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=45) as response:
        issues = json.load(response)
    counts = Counter(a['severity'] for group in issues.values() for a in group)
    check(issues == {}, f'{label} npm advisories: {dict(counts)}; {", ".join(sorted(issues))}')
    print(f'{label} audit clean: {len(tree)}', flush=True)


def main():
    if len(sys.argv) != 2 or not Path(sys.argv[1]).is_absolute() or os.name != 'nt':
        sys.exit('Usage on Windows: python -I stage-release.py <new absolute stage dir>')
    target = Path(sys.argv[1])
    check(target.parent.is_dir() and not os.path.lexists(target), 'Need existing parent and unused destination')
    with tempfile.TemporaryDirectory(dir=target.parent, prefix='clay-release-') as temp:
        root = Path(temp) / 'stage'
        print('Verifying upstream UI, Node and CLIProxyAPI', flush=True)
        lock = ui_files(root)
        deps = programs(root)
        with ThreadPoolExecutor(max_workers=8) as pool:
            dependencies(root, lock, pool)
            verify(root)
            print('Checking proxy module licenses', flush=True)
            proxy_licenses(root, deps, pool)
        root.rename(target)  # Windows refuses replacement, even after a concurrent create.
    print(f'Staged {target}')


if __name__ == '__main__':
    main()
