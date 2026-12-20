$ErrorActionPreference = 'Stop'
python -I (Join-Path $PSScriptRoot 'release.py')
if ($LASTEXITCODE) { throw 'Clay release build failed.' }
