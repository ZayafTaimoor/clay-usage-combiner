"""Build (never run) a Clay installer from an isolated Windows distribution stage."""

import argparse
import hashlib
import io
import os
from pathlib import Path
import stat
import subprocess
import tempfile
from urllib.request import urlopen
from zipfile import ZipFile


SCRIPT = Path(__file__).resolve().with_suffix('.iss')
# Tools.InnoSetup is a NuGet repack. Pin the entire archive, including the
# compiler inputs, and independently require the publisher's signed ISCC.
PACKAGE = 'https://api.nuget.org/v3-flatcontainer/tools.innosetup/6.7.3/tools.innosetup.6.7.3.nupkg'
SHA256 = 'f780898e402ff80612cc8d9fcb8c6e02932bd1cb4c900ffdaa31f9341cfb49f4'
VERIFY = r"""
$ErrorActionPreference = 'Stop'
$sig = Get-AuthenticodeSignature -LiteralPath '.\ISCC.exe'
if ($sig.Status -ne 'Valid' -or
    $sig.SignerCertificate.Thumbprint -ne 'E0AB19C8D38CBF9C44709925122A7A02F8C70CB7') {
    throw 'Expected a valid Pyrsys B.V. signature on ISCC.exe'
}
"""


def compiler(work: Path) -> Path:
    with urlopen(PACKAGE, timeout=90) as response:
        data = response.read(20 * 1024 * 1024)
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError('Inno Setup package SHA-256 mismatch')

    with ZipFile(io.BytesIO(data)) as archive:
        files = ['ISCC.exe', 'Default.isl', 'ISPPBuiltins.iss']
        for name in ('ISCmplr.dll', 'ISPP.dll', 'Setup.e32', 'SetupLdr.e32',
                     'SetupLdr.e64', 'islzma.dll', 'islzma32.exe', 'islzma64.exe'):
            files.extend((name, name + '.issig'))
        for name in files:
            (work / name).write_bytes(archive.read('tools/' + name))

    powershell = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    subprocess.run([powershell, '-NoProfile', '-NonInteractive', '-Command', VERIFY],
                   cwd=work, check=True)
    return work / 'ISCC.exe'


def check_stage(stage: Path) -> None:
    # Inno's recursive source wildcard must not follow links into other trees.
    def check(path: Path) -> None:
        if path.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError(f'Reparse point in distribution stage: {path}')

    check(stage)
    check(stage / 'Clay.exe')
    runtime = stage / 'runtime'
    check(runtime)
    if not (stage / 'Clay.exe').is_file() or not runtime.is_dir():
        raise ValueError('Expected Clay.exe and a runtime directory')
    pending = [runtime, stage / 'licenses', stage / 'source']
    for folder in pending:
        check(folder)
    while pending:
        with os.scandir(pending.pop()) as entries:
            for entry in entries:
                if entry.stat(follow_symlinks=False).st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                    raise ValueError(f'Reparse point in runtime: {entry.path}')
                if entry.is_dir(follow_symlinks=False):
                    pending.append(entry.path)


def build(stage: Path, output: Path) -> None:
    if os.name != 'nt':
        raise ValueError('Windows is required')
    if not stage.is_absolute() or not output.is_absolute() or output.suffix.lower() != '.exe':
        raise ValueError('Provide an absolute stage directory and an absolute .exe output path')
    check_stage(stage)
    stage = stage.resolve(strict=True)
    if output.resolve().is_relative_to(stage):
        raise ValueError('Output must be outside the stage')
    if os.path.lexists(output):
        raise FileExistsError(f'Refusing to overwrite {output}')
    output.parent.mkdir(parents=True, exist_ok=True)
    # Keep the compiler and its dependencies out of PATH and the staged app.
    # Publish only a completed build; Windows rename refuses existing targets.
    with tempfile.TemporaryDirectory(prefix='clay-iscc-') as tools, \
         tempfile.TemporaryDirectory(prefix='clay-build-', dir=output.parent) as dest:
        iscc = compiler(Path(tools))
        subprocess.run([iscc, '/Qp', f'/DStage={stage}', f'/O{dest}', SCRIPT],
                       cwd=tools, check=True)
        (Path(dest) / 'ClaySetup.exe').rename(output)
    print(output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    try:
        build(args.stage, args.output)
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f'installer: {exc}\n')
