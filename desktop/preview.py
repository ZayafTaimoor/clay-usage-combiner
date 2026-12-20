"""Stage Clay 0.3 on the matching, untouched local v0.2.0 candidate 6.

    python -I desktop/preview.py <candidate-6>                      offline preview (desktop/target/Clay-Drive-Next)
    python -I desktop/preview.py <candidate-6> <Clay.exe> <out>     release stage with a newly built shell
"""
import hashlib
from pathlib import Path
import runpy
import shutil
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
OUT = HERE / 'target/Clay-Drive-Next'
SOURCE = Path('source/clay-0.2.0.zip')


def stage(base, shell=None, out=OUT):
    if out.exists():
        raise FileExistsError(f'Refusing to replace {out}')
    for name, expected in {
        'Clay.exe': '5ec0efa33271b11cf0b0264f8a354ee56da4841a999f9bd055cf86275aa58bec',
        SOURCE: '3f9b0f95f5657f1b8bf71b322fcaaa571a6149f16b116dcd048555799c6e002d',
        'runtime/ui/dist/assets/clay.js': '8459136e0426a0b0009e0598733499cd57c78a57be5c6a772d1656b3c9617d2f',
        'runtime/ui/dist/index.html': 'b9a24f1bed654062d53418983cf394e166407855bf3539ed9dd6d085462cc994',
        'runtime/ui/server/claude-sdk.js': '4e6f88973cdf830b9e5274c76ae739339ca6ffe3c24ad141de7a7a6c37b636af',
    }.items():
        if hashlib.sha256((base / name).read_bytes()).hexdigest() != expected:
            raise ValueError(f'Not the matching Clay 0.2.0 candidate: {name}')
    for p in base.rglob('*'):
        if p.is_symlink() or p.is_junction() or p.name.lower() in {'accounts','workspaces.json','.env','proxy-key.txt','data-root.txt'} or p.suffix.lower() in {'.db','.jsonl','.pem','.key','.yaml','.yml','.sqlite','.log'}:
            raise ValueError('Unexpected entry: ' + str(p))
    ui = base / 'runtime/ui'
    with zipfile.ZipFile(base / SOURCE) as z:
        for name in ('accounts.mjs','desktop.mjs','setup.js','setup.css'):
            original = ui / ('server' if name.endswith('.mjs') else 'dist') / name
            if original.read_bytes() != z.read('desktop/assets/' + name):
                raise ValueError('Base runtime differs from the release source: ' + name)

    # Load only our local build helpers, not any code from the candidate.
    release = runpy.run_path(str(HERE / 'release.py'))
    patch = release['load']('patch', HERE.parent / 'patch-clay.py')
    patch.names.update(patch.BUILDS[patch.RELEASE_BUILD])
    js = patch.upgrade_chat((ui / 'dist/assets/clay.js').read_text(encoding='utf8'))
    html = (ui / 'dist/index.html').read_text(encoding='utf8')
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as work:
        preview = Path(work) / out.name
        outputs = patch.desktop_assets(preview / 'runtime/ui', js, html)
        outputs[preview / 'runtime/ui/server/claude-sdk.js'] = patch.upgrade_sdk((ui / 'server/claude-sdk.js').read_text(encoding='utf8'))
        patch.check_scripts(outputs)
        shutil.copytree(base, preview)
        patch.write_outputs(outputs)
        if shell:
            shutil.copyfile(shell, preview / 'Clay.exe')
        (preview / SOURCE).unlink()
        release['archive_source'](preview / 'source/clay-0.3.0.zip')
        preview.rename(out)
    print(out)


if __name__ == '__main__':
    args = [Path(a).resolve() for a in sys.argv[1:]]
    stage(args[0], args[1] if len(args) > 1 else None, args[2] if len(args) > 2 else OUT)
