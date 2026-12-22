$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$run = Join-Path $root 'runtime'
$lab = Join-Path $root 'workspaces\playground'
New-Item -ItemType Directory -Force -Path $run,$lab | Out-Null
$userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& "$env:WINDIR\System32\icacls.exe" $run /inheritance:r /grant:r "*$($userSid):(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null
if ($LASTEXITCODE) { throw 'Cannot restrict runtime file access' }
foreach ($n in 'devices','pending','sessions','accounts') { New-Item -ItemType Directory -Force -Path (Join-Path $run $n) | Out-Null }
$cfg = Join-Path $root 'local.json'
if (!(Test-Path -LiteralPath $cfg)) {
  $config = @{ip='192.168.3.63';port=13443;localPort=13444}
  [IO.File]::WriteAllText($cfg,($config|ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
}
$config = Get-Content -LiteralPath $cfg -Raw -Encoding UTF8 | ConvertFrom-Json
$ip = $config.ip
$ssl = 'C:\Program Files\Git\usr\bin\openssl.exe'
$key = Join-Path $run 'tls.key'
$crt = Join-Path $run 'tls.crt'
if (!(Test-Path -LiteralPath $crt)) {
  if (Test-Path -LiteralPath $key) { throw 'TLS key already exists, check runtime' }
  & $ssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout $key -out $crt -days 365 -subj "/CN=$ip" -addext "subjectAltName=IP:$ip,IP:127.0.0.1,DNS:localhost" -addext 'basicConstraints=critical,CA:FALSE' -addext 'extendedKeyUsage=serverAuth' 2>$null
  if ($LASTEXITCODE) { throw 'TLS setup failed' }
}
& $ssl x509 -in $crt -outform der -out (Join-Path $root 'StarBridge.cer')
if ($LASTEXITCODE) { throw 'TLS export failed' }
