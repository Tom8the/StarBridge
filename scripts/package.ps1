$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cfg = Get-Content -LiteralPath (Join-Path $root 'local.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$out = Join-Path $root 'dist'
$client = Join-Path $out 'StarBridgeClient'
New-Item -ItemType Directory -Force -Path $client | Out-Null
$files = @(Get-ChildItem -LiteralPath (Join-Path $root 'client') -File | Where-Object { $_.Extension -in '.mjs','.cmd','.md' })
foreach ($file in $files) { Copy-Item -LiteralPath $file.FullName -Destination $client -Force }
Copy-Item -LiteralPath (Join-Path $root 'StarBridge.cer') -Destination $client -Force
[IO.File]::WriteAllText((Join-Path $client 'server.json'),(@{ip=$cfg.ip;port=$cfg.port}|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
$members = @($files | ForEach-Object {Join-Path $client $_.Name}) + @((Join-Path $client 'StarBridge.cer'),(Join-Path $client 'server.json'))
Compress-Archive -LiteralPath $members -DestinationPath (Join-Path $out 'StarBridgeClient.zip') -Force
# Keep published files in the project. Session files stay in private account folders.
$deliver = Join-Path $root 'outputs'
New-Item -ItemType Directory -Path $deliver -Force | Out-Null
if ((Get-Item -LiteralPath $deliver -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
  throw 'Invalid outputs directory'
}
Copy-Item -LiteralPath (Join-Path $out 'StarBridgeClient.zip') -Destination $deliver -Force
Copy-Item -LiteralPath (Join-Path $root 'README.md') -Destination (Join-Path $deliver '星桥-使用和维护说明.md') -Force
