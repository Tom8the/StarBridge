$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$dir=Join-Path $root 'work\docs-build'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$wheel=Join-Path $dir 'pypdf-6.12.2-py3-none-any.whl'
if (!(Test-Path -LiteralPath $wheel)) {
  & python -m pip download --only-binary=:all: --no-deps --disable-pip-version-check -d $dir 'pypdf==6.12.2'
  if ($LASTEXITCODE) {throw 'PDF reader download failed'}
}
if ((Get-FileHash -LiteralPath $wheel).Hash -ne '67B2699357A1F3F4C945940EA80826349EE507C9E2577724A14B4941982C104D') {throw 'PDF reader checksum mismatch'}
Copy-Item -LiteralPath (Join-Path $root 'scripts\extract.py') -Destination $dir -Force
@'
FROM python:3.13-slim
COPY pypdf-6.12.2-py3-none-any.whl /tmp/
RUN pip install --no-cache-dir --no-index --no-deps /tmp/pypdf-6.12.2-py3-none-any.whl
COPY extract.py /extract.py
USER 1000:1000
'@ | Set-Content -LiteralPath (Join-Path $dir 'Dockerfile') -Encoding Ascii
& docker build --pull=false --network=none -t starbridge-docs:1 $dir
if ($LASTEXITCODE) { throw 'Document reader build failed' }
