$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cfg = Get-Content -LiteralPath (Join-Path $root 'local.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$out = Join-Path $root 'dist'
$client = Join-Path $out 'StarBridgeClient'
New-Item -ItemType Directory -Force -Path $client | Out-Null
# Pin the Windows build and the matching third-party notices, independently of PATH.
$version = 'v24.15.0'
$nodeHash = '3331E1FFE19874215472217C5E94F5A0C6D8E18C4AC7111D3937AA0AD5E9B4A5'
$licenseHash = '4573185D56580DA2B890BA34A85A409257640F1C5632EADE4300137266194D18'
$work = Join-Path $root 'work'
$bin = Join-Path $client 'bin'
New-Item -ItemType Directory -Force -Path $work,$bin | Out-Null
$node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
if (!(Test-Path -LiteralPath $node -PathType Leaf) -or (Get-FileHash -LiteralPath $node).Hash -ne $nodeHash) {
  $node = Join-Path $work "node-$version-win-x64.exe"
  if (!(Test-Path -LiteralPath $node -PathType Leaf)) {
    throw "Place the official https://nodejs.org/dist/$version/win-x64/node.exe at $node on the build machine."
  }
}
$license = Join-Path $work "node-$version-LICENSE.txt"
if (!(Test-Path -LiteralPath $license -PathType Leaf)) {
  Invoke-WebRequest -UseBasicParsing -Uri "https://raw.githubusercontent.com/nodejs/node/$version/LICENSE" -OutFile $license -TimeoutSec 60
}
if ((Get-FileHash -LiteralPath $license).Hash -ne $licenseHash) {throw 'Node license checksum mismatch'}
if ((Get-FileHash -LiteralPath $node).Hash -ne $nodeHash) {throw 'Node runtime checksum mismatch'}
Copy-Item -LiteralPath $node -Destination (Join-Path $bin 'node.exe') -Force
Copy-Item -LiteralPath $license -Destination (Join-Path $bin 'LICENSE.txt') -Force
$names = @('connection.mjs','update.mjs','打开星桥.cmd','托盘启动.cmd','tray.ps1','检查连接.cmd','使用说明.md')
foreach ($name in $names) {
  Copy-Item -LiteralPath (Join-Path (Join-Path $root 'client') $name) -Destination $client -Force
}
$app = 'app-' + (Get-Content -LiteralPath (Join-Path $root 'client/version.txt') -Raw).Trim()
if ($app -notmatch '^app-[0-9]+\.[0-9]+\.[0-9]+$') { throw 'Invalid client version' }
New-Item -ItemType Directory -Force -Path (Join-Path $client $app) | Out-Null
foreach ($name in @('web.mjs','starbridge.mjs','session.mjs','skills.mjs','connection.mjs')) {
  Copy-Item -LiteralPath (Join-Path $root "client/$name") -Destination (Join-Path $client "$app/$name") -Force
  $names += "$app/$name"
}
foreach ($name in @('web','starbridge')) {
  Copy-Item -LiteralPath (Join-Path $root "client/launch-$name.mjs") -Destination (Join-Path $client "$name.mjs") -Force
  $names += "$name.mjs"
}
Copy-Item -LiteralPath (Join-Path $root 'client/version.txt') -Destination $client -Force
$names += 'version.txt'
Copy-Item -LiteralPath (Join-Path $root 'StarBridge.cer') -Destination $client -Force
[IO.File]::WriteAllText((Join-Path $client 'server.json'),(@{ip=$cfg.ip;port=$cfg.port}|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
# Only archive the explicitly listed files. Never include stale files in dist.
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$members = $names + @('StarBridge.cer','server.json','bin/node.exe','bin/LICENSE.txt')
$archive = Join-Path $out 'StarBridgeClient.zip'
$file = [IO.File]::Open($archive,[IO.FileMode]::Create)
try {
  $zip = [IO.Compression.ZipArchive]::new($file,[IO.Compression.ZipArchiveMode]::Create,$true,[Text.Encoding]::UTF8)
  try {
    foreach ($name in $members) {
      [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $client $name),$name,[IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
  } finally { $zip.Dispose() }
} finally { $file.Dispose() }
# Keep published files in the project. Session files stay in private account folders.
$deliver = Join-Path $root 'outputs'
New-Item -ItemType Directory -Path $deliver -Force | Out-Null
if ((Get-Item -LiteralPath $deliver -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
  throw 'Invalid outputs directory'
}
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$exe = Join-Path $out 'StarBridgeClient.exe'
$icon = Join-Path $root 'client\StarBridge.ico'
$bundle = (Get-FileHash -LiteralPath $archive).Hash
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll "/resource:$archive,$bundle" "/win32icon:$icon" "/out:$exe" (Join-Path $root 'client\DesktopClient.cs')
if ($LASTEXITCODE -ne 0) { throw 'Client EXE compilation failed' }
Copy-Item -LiteralPath $archive,$exe -Destination $deliver -Force
Copy-Item -LiteralPath (Join-Path $root 'README.md') -Destination (Join-Path $deliver '星桥-使用和维护说明.md') -Force
& $node (Join-Path $root 'scripts/publish-client.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Client update publication failed' }
