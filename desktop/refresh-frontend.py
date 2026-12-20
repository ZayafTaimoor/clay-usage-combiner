"""python -I -B refresh-frontend.py — rebuild the 1.27.1 browser tree only."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import urllib.request

HERE = Path(__file__).resolve().parent
INPUT = HERE / 'target/release-input-02'
OUTPUT = HERE / 'target/refreshed-ui'
SOURCE = '035730c4e00db6b832bc4c53908997f0b9f1781ea085228e10e894054a4b2b03'
LOCK = '9914eb4cd1d000d1cfb88708a262b28b39aca324db94cb1cd9dc5e6cbcb75e88'
NODE = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
TOOLS = set('vite @vitejs/plugin-react tailwindcss autoprefixer postcss @rollup/rollup-win32-x64-msvc @esbuild/win32-x64'.split())
PINS = {
    'react-router': ('7.18.5', 'dTgvcXDOrLPrlLHrcZAqWveiK1hMSqN+rGAJzegP8HtmNkfRxOoshGWBNX3ZJ0cZjOHkRdlUJtaIhZMLLyGyPw=='),
    'react-router-dom': ('7.18.5', '9HcfDMU6JJ/fp6gJZYGwNE6RknVGS4kBjH1HkNw959mCJi70TVwdipQWv2FEol9uGpi+SZTFtVpJPtEQfayeOw=='),
    'cookie': ('1.1.1', 'ei8Aos7ja0weRpFzJnEA9UHJ/7XQmqglbRwnf2ATjcB9Wq874VKH9kfjjirM6UhU2/E5fFYadylyhFldcqSidQ=='),
    'set-cookie-parser': ('2.7.2', 'oeM1lpU/UvhTxw+g3cIfxXHyJRc/uidd3yK1P242gzHds0udQBYzs3y8j4gCCW+ZJ7ad0yctld8RYO+bdurlvw=='),
    'i18next': ('26.3.4', 'pa7m0d7pBDqGHZxljT+WPFeyFgQ7P7SciPPo1tTqYuO0z4sqADYhwnBESmmGp/wEof1inwdls/k8ZgTg8rxFHA=='),
    'katex': ('0.18.2', '3snve4y0SXTMequLim1FMiPvLGElySam0blN5xQZBqEY3lOJz1TnuaaiugnBZBqHzlSAGmFTYL7MCQkORuLKCA=='),
    'mdast-util-to-hast': ('13.2.2', 'l2pnmOuqs+SGLVpTVXnRLQu5v1AzvDe181404fbXzzqObVxrAnnVxapAP27pUwzLBL/ABIkgUhGlPVU7QSvIFg=='),
    'prismjs': ('1.30.0', 'DEvV2ZF2r2/63V+tK8hQvrR2ZGn10srHbXviTlcv7Kpzw8jWiNTqbVgjO3IY8RxrrOUF8VPMQQFysYYYv0YZxw=='),
}


def load(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


stage = load(HERE / 'stage-release.py')
check = stage.check


def verified(path, digest):
    data = path.read_bytes()
    check(hashlib.sha256(data).hexdigest() == digest, f'Digest mismatch: {path}')
    return data


def build(work, cache=None):
    root = work / 'build'
    out = work / 'result'
    stage.put(work, 'node.exe', verified(INPUT / 'runtime/node.exe', NODE))
    archive = INPUT / f'source/claudecodeui-1.27.1-{stage.COMMIT}.tar.gz'
    with stage.tar(verified(archive, SOURCE)) as src:
        for m in src:
            path = m.name.partition('/')[2]
            if m.isfile() and (path.startswith(('src/', 'shared/', 'public/icons/')) or
                    path in ('package.json', 'package-lock.json', 'index.html', 'tsconfig.json',
                             'vite.config.js', 'tailwind.config.js', 'postcss.config.js',
                             'server/index.js', 'server/claude-sdk.js', 'public/sw.js',
                             'public/api-docs.html', 'public/clear-cache.html', 'public/manifest.json') or
                    re.fullmatch(r'public/[\w-]+\.(png|svg)', path)):
                stage.put(root, path, src.extractfile(m).read())
    lock = json.loads(verified(root / 'package-lock.json', LOCK))['packages']
    roots = set(lock['']['dependencies']) - stage.SERVER - {'@tailwindcss/typography'}
    blobs = {}
    for name, (version, sri) in PINS.items():
        integrity = 'sha512-' + sri
        spec = name + '@' + version
        data = blobs[integrity] = stage.npm_archive(spec, integrity)
        with stage.tar(data) as pkg:
            meta = json.loads(pkg.extractfile('package/package.json').read())
        check((meta['name'], meta['version']) == (name, version), spec)
        lock['node_modules/' + name] = dict(meta, integrity=integrity)
    # Force refractor's nested copy to the same fixed Prism as the top-level package.
    del lock['node_modules/refractor/node_modules/prismjs']
    browser = stage.closure(lock, roots)
    tree = stage.closure(lock, roots | TOOLS | {'@tailwindcss/typography'})
    versions = {}
    for path, record in browser.items():
        versions.setdefault(record.get('name', stage.name_of(path)), []).append(record['version'])
    req = urllib.request.Request(stage.REGISTRY + '-/npm/v1/security/advisories/bulk',
        data=json.dumps(versions).encode(), headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as response:
        issues = json.load(response)
    check(issues == {}, f'Browser advisories: {issues}')
    print('Browser audit clean:', len(browser), flush=True)

    def install(path):
        record = tree[path]
        sri = record['integrity']
        spec = record.get('name', stage.name_of(path)) + '@' + record['version']
        data = blobs.get(sri)
        if cache and (p := cache / hashlib.sha256(sri.encode()).hexdigest()).is_file():
            data = p.read_bytes()
        if not data:
            data = stage.npm_archive(spec, sri)
        check('sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode() == sri, spec)
        with stage.tar(data) as pkg:
            for m in pkg:
                rel = m.name.partition('/')[2]
                if m.isfile() and not any(part.startswith('.') for part in rel.split('/')) and not rel.endswith(('.map', '.d.ts')):
                    if 'node_modules' in rel.split('/') or rel.startswith(('test/', 'tests/')):
                        continue
                    stage.put(root / path, rel, pkg.extractfile(m).read())
        if path in browser:
            return stage.package_files(None, spec, record, [], {spec: data})
        return ''

    with ThreadPoolExecutor(16) as pool:
        notices = ''.join(pool.map(install, sorted(tree)))
    stage.put(out, 'licenses/browser-dependencies.txt', notices.encode())
    manifest = {p: [r['version'], r['integrity'], p in browser] for p, r in sorted(tree.items())}
    stage.put(out, 'browser-lock.json', json.dumps(manifest, indent=2).encode())
    env = {k: str(work) for k in ('HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'PATH')}
    env.update(SystemRoot=os.environ['SystemRoot'], NODE_ENV='production')
    subprocess.run([work / 'node.exe', 'node_modules/vite/bin/vite.js', 'build'], cwd=root, env=env, check=True)
    shutil.copytree(root / 'dist', out / 'dist')
    return out


def finish(work):
    out = work / 'result'
    root = work / 'build'
    patch = load(HERE.parent / 'patch-clay.py')
    patch.UI = root
    patch.DIST = root / 'dist'
    # Use only the copied, verified runtime for syntax checks too.
    class Checker:
        @staticmethod
        def run(args, **kw):
            return subprocess.run([work / 'node.exe', *args[1:]], cwd=root,
                                  env={'SystemRoot': os.environ['SystemRoot']}, **kw)
    patch.subprocess = Checker
    try:
        patch.build(installed=True)
        failure = None
    except (ValueError, subprocess.CalledProcessError) as exc:
        failure = str(exc)
    hashes = {p.relative_to(out).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
              for p in sorted(out.rglob('*')) if p.is_file()}
    stage.put(out, 'patch.json', json.dumps({'source': SOURCE, 'lock': LOCK, 'files': hashes,
              'compatible': failure is None, 'error': failure}, indent=2).encode())
    if OUTPUT.exists():
        raise FileExistsError(OUTPUT)
    out.rename(OUTPUT)
    check(failure is None, f'Not release-compatible: {failure}')


if __name__ == '__main__':
    if OUTPUT.exists():
        raise FileExistsError(OUTPUT)
    urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({})))
    with tempfile.TemporaryDirectory(dir=HERE / 'target') as tmp:
        build(Path(tmp))
        finish(Path(tmp))
