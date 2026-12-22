$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$dir=Join-Path $root 'work\export-build'
$wheels=Join-Path $dir 'wheels'
New-Item -ItemType Directory -Path $wheels -Force | Out-Null
$req=Join-Path $PSScriptRoot 'export-requirements.txt'
& python -m pip download --require-hashes --only-binary=:all: --disable-pip-version-check --platform manylinux_2_28_x86_64 --platform manylinux2014_x86_64 --platform manylinux_2_17_x86_64 --python-version 3.13 --implementation cp --abi cp313 -d $wheels -r $req
if ($LASTEXITCODE) {throw 'Export dependencies download failed'}
Copy-Item -LiteralPath $req,(Join-Path $PSScriptRoot 'export.py') -Destination $dir -Force
Copy-Item -LiteralPath (Join-Path $env:WINDIR 'Fonts\NotoSansSC-VF.ttf') -Destination $dir -Force
@'
FROM python:3.13-slim
COPY wheels /wheels
COPY export-requirements.txt /requirements.txt
RUN python -m pip install --no-cache-dir --no-index --find-links=/wheels --require-hashes -r /requirements.txt
COPY NotoSansSC-VF.ttf /NotoSansSC-VF.ttf
RUN python -m fontTools.varLib.instancer /NotoSansSC-VF.ttf wght=400 --output /NotoSansSC.ttf
COPY export.py /export.py
USER 1000:1000
'@ | Set-Content -LiteralPath (Join-Path $dir 'Dockerfile') -Encoding Ascii
& docker build --pull=false --network=none -t starbridge-export:1 $dir
if ($LASTEXITCODE) {throw 'Export container build failed'}
