$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$run = Join-Path $root 'runtime'
$config = Get-Content -LiteralPath (Join-Path $root 'local.json') -Raw -Encoding utf8 | ConvertFrom-Json
$entry = Join-Path $root 'server.mjs'
$node = 'C:\Program Files\nodejs\node.exe'
function Test-StarBridge {
  try {
    $status = Invoke-RestMethod -Uri "http://127.0.0.1:$($config.localPort)/api/status" -TimeoutSec 2
    return ($status.paired -eq $false)
  } catch {return $false}
}
function Confirm-StarBridgeHttps {
  & $node (Join-Path $PSScriptRoot 'check-server.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Local StarBridge is running but the LAN HTTPS check failed.' }
}
if (Test-StarBridge) {
  Confirm-StarBridgeHttps
  Write-Output 'StarBridge already running. LAN HTTPS verified.'
  exit 0
}
$p = Start-Process -FilePath $node -ArgumentList ('"'+$entry+'"') -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardError (Join-Path $run 'server.err') -PassThru
for ($i=0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 500
  if ($p.HasExited) { break }
  if (Test-StarBridge) {
    Confirm-StarBridgeHttps
    Write-Output "StarBridge ready at https://$($config.ip):$($config.port)"
    exit 0
  }
}
throw 'Failed to start StarBridge; check the local runtime/server.err'
