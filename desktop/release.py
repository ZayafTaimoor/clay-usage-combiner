import hashlib
import json
import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUTPUT = ROOT / 'release/ClaySetup-0.3.0-x64.exe'


def load(name, script):
    spec = importlib.util.spec_from_file_location(name, script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


TARGET = 'x86_64-pc-windows-msvc'
SHELL = HERE/'target'/TARGET/'release/clay.exe'


def build_shell():
    env = dict(os.environ, CARGO_ENCODED_RUSTFLAGS='\x1f'.join(['--remap-path-prefix='+str(Path.home())+'=/build','-Cstrip=symbols','-Ctarget-feature=+crt-static']))
    subprocess.run(['cargo','build','--release','--locked','--target',TARGET,'--manifest-path',HERE/'Cargo.toml'],env=env,check=True)
    binary = SHELL.read_bytes().lower()
    if b'vcruntime140' in binary or b'msvcp140' in binary:
        raise ValueError('External Visual C++ runtime dependency')
    if any(str(Path.home()).lower().encode(enc) in binary for enc in ('utf8','utf-16-le')):
        raise ValueError('Developer profile in Rust binary')


def frontend(stage, work):
    refresh = load('refresh', HERE/'refresh-frontend.py')
    refresh.INPUT = stage
    work.mkdir()
    out = refresh.build(work)
    dist = stage/'runtime/ui/dist'
    shutil.rmtree(dist)
    shutil.copytree(out/'dist', dist)
    for src, name in ((out/'licenses/browser-dependencies.txt','browser-dependencies.txt'), (out/'browser-lock.json','browser-lock.json')):
        with (stage/'licenses'/name).open('xb') as f:
            f.write(src.read_bytes())


def prepare(stage):
    blob = 'de9a7e660e173136b351982a34f715af424ff812'
    request = urllib.request.Request('https://api.github.com/repos/wravery/webview2-rs/git/blobs/'+blob, headers={'Accept':'application/vnd.github.raw'})
    with urllib.request.urlopen(request, timeout=30) as response:
        notice = response.read()
    if hashlib.sha1(b'blob %d\0' % len(notice) + notice).hexdigest() != blob or not notice.startswith(b'MIT License\n\nCopyright (c) 2021 Bill Avery'):
        raise ValueError('Unexpected WebView2 license')
    (stage/'licenses/webview2-rs.txt').write_bytes(notice)
    meta = json.loads(subprocess.check_output(['cargo','metadata','--locked','--offline','--format-version=1','--filter-platform','x86_64-pc-windows-msvc','--manifest-path',HERE/'Cargo.toml']))
    with (stage/'licenses/rust-dependencies.txt').open('x',encoding='utf8') as out:
        for dep in meta['packages']:
            if not dep['source']: continue
            print(dep['name'],dep['version'],dep['license'],dep['repository'] or '',file=out)
            print(', '.join(dep['authors']),file=out)
            for item in sorted(Path(dep['manifest_path']).parent.iterdir()):
                if item.name.lower().startswith(('license','notice','copying')) and item.is_file():
                    print(item.read_text(encoding='utf8',errors='replace'),file=out)
    patch = load('patch', ROOT/'patch-clay.py')
    patch.UI = stage/'runtime/ui'
    patch.DIST = patch.UI/'dist'
    patch.build(installed=True)
    original, = (patch.DIST/'assets').glob('index-*.js')
    original.unlink()
    for name in ('sw.js','manifest.json','api-docs.html','clear-cache.html'):
        (patch.DIST/name).unlink(missing_ok=True)
    shutil.copyfile(SHELL,stage/'Clay.exe')
    archive_source(stage/'source/clay-0.3.0.zip')
    for p in stage.rglob('*'):
        if p.is_symlink() or p.is_junction(): raise ValueError(p)
        if not p.is_file(): continue
        rel = p.relative_to(stage).as_posix()
        if p.suffix.lower() == '.exe' and rel not in {'Clay.exe','runtime/cli-proxy-api.exe','runtime/node.exe'}: raise ValueError(p)
        if p.suffix.lower() in {'.env','.pem','.key','.db','.log','.yaml','.yml','.sqlite','.jsonl'} or p.name.lower() in {'proxy-key.txt','data-root.txt'}: raise ValueError(p)
        if p.suffix in {'.js','.mjs','.html','.css','.py'} and str(Path.home()).lower().encode() in p.read_bytes().lower(): raise ValueError(p)


def archive_source(destination):
    files = ['Cargo.toml','Cargo.lock','build.rs','installer.iss','installer.py','stage-release.py','refresh-frontend.py','release.py','stage.ps1',
             'preview.py','preview.test.mjs','drive.test.mjs','ui.test.mjs',
             'src/main.rs','src/services.rs','assets/clay.ico','assets/start.html','assets/connection.js','assets/chat-files.mjs',
             'assets/composer.mjs','assets/clay.css','assets/model-switch.js','assets/setup.js','assets/setup.css','assets/desktop.mjs',
             'assets/accounts.mjs','assets/drive.mjs','assets/threads.mjs','assets/drive-ui.js','assets/workspace.js','assets/workspace.css',
             'assets/quota.mjs','assets/updater.mjs','assets/controls.js','assets/updates.js','quota.test.mjs','updater.test.mjs','sign-release.mjs']
    with zipfile.ZipFile(destination,'x',zipfile.ZIP_DEFLATED) as z:
        for src in [ROOT/'patch-clay.py', *(HERE/name for name in files)]:
            data = src.read_bytes()
            if str(Path.home()).lower().encode() in data.lower():
                raise ValueError(f'Developer profile in {src.name}')
            z.writestr(src.relative_to(ROOT).as_posix(), data)


def package(stage):
    load('installer',HERE/'installer.py').build(stage, OUTPUT)
    print('SHA256', hashlib.sha256(OUTPUT.read_bytes()).hexdigest())


if __name__ == '__main__':
    if OUTPUT.exists(): raise FileExistsError(OUTPUT)
    urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({})))
    build_shell()
    with tempfile.TemporaryDirectory(dir=HERE/'target') as temp:
        stage = Path(temp)/'stage'
        subprocess.run([sys.executable,'-I',HERE/'stage-release.py',stage],check=True)
        frontend(stage, Path(temp)/'frontend')
        prepare(stage)
        package(stage)
