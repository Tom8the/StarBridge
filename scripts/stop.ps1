$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$state = Join-Path $root 'runtime\server.json'
if (!(Test-Path -LiteralPath $state)) {Write-Output 'Not running';return}
$target = Get-Content -LiteralPath $state -Raw -Encoding UTF8 | ConvertFrom-Json
$proc = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$($target.pid)"
if (!$proc) {Write-Output 'Not running';return}
if (($proc.Name -ne 'node.exe') -or !$proc.CommandLine.Contains((Join-Path $root 'server.mjs'))) {throw 'Unexpected process. Stop cancelled.'}
$active = Get-ChildItem -LiteralPath (Join-Path $root 'runtime\sessions') -Filter '*.json' | Where-Object {
  (Get-Content -LiteralPath $_.FullName -Encoding UTF8 -Raw | ConvertFrom-Json).status -in 'waiting','starting','running','stopping'
}
if ($active) { throw 'Active sessions. Please stop or complete them first.' }
Stop-Process -Id $target.pid -ErrorAction Stop
Wait-Process -Id $target.pid -Timeout 8 -ErrorAction SilentlyContinue
Write-Output 'StarBridge stopped'
