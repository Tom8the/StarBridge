$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$venv = Join-Path $root 'runtime\flow-env'
$python = Join-Path $venv 'Scripts\python.exe'
if (!(Test-Path -LiteralPath $python)) {
    uv venv --python 3.14 $venv
    if ($LASTEXITCODE) {throw 'Could not create the private environment'}
}
uv pip install --link-mode copy --python $python 'gflow-cli==0.118.0' 'pillow==13.0.0'
if ($LASTEXITCODE) {throw 'gflow installation failed'}
$mode = if (Test-Path -LiteralPath (Join-Path $root 'runtime\flow-profile.sha256')) {'--check'} else {'--bind'}
$work = Join-Path $root 'work\flow-setup'
New-Item -ItemType Directory -Path $work -Force | Out-Null
Push-Location -LiteralPath $work
try {
    $state = & $python -I -X utf8 (Join-Path $PSScriptRoot 'flow-image.py') $mode | ConvertFrom-Json
    if (!$state.ready) {throw 'Expected one signed-in gflow profile, or the previously bound profile.'}
    Write-Output 'StarBridge gflow ready'
} finally {Pop-Location}
