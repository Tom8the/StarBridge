$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$node=Join-Path $PSScriptRoot 'bin\node.exe'
$entry=Join-Path $PSScriptRoot 'web.mjs'
$env:NODE_OPTIONS=''
$env:NODE_PATH=''
$child=New-Object Diagnostics.Process
$child.StartInfo.FileName=$node
$child.StartInfo.Arguments='"'+$entry+'" --tray'
$child.StartInfo.UseShellExecute=$false
$child.StartInfo.RedirectStandardInput=$true
$child.StartInfo.CreateNoWindow=$true
$child.Start() | Out-Null
$tray=New-Object System.Windows.Forms.NotifyIcon
$timer=New-Object System.Windows.Forms.Timer
try {
  $tray.Icon=[Drawing.Icon]::ExtractAssociatedIcon($node)
  $tray.Text='StarBridge'
  $tray.ContextMenuStrip=New-Object System.Windows.Forms.ContextMenuStrip
  $open={ if (!$child.HasExited) { Start-Process 'http://127.0.0.1:13445/' } }
  $tray.add_DoubleClick($open)
  $tray.ContextMenuStrip.Items.Add('Open StarBridge',$null,$open) | Out-Null
  $tray.ContextMenuStrip.Items.Add('Exit',$null,{[Windows.Forms.Application]::ExitThread()}) | Out-Null
  $timer.Interval=1500
  $timer.add_Tick({if ($child.HasExited) { $timer.Stop(); [Windows.Forms.MessageBox]::Show('Client stopped. Check the connection or an existing client.') | Out-Null; [Windows.Forms.Application]::ExitThread() }})
  $tray.Visible=$true
  $timer.Start()
  [Windows.Forms.Application]::Run()
} finally {
  $timer.Dispose()
  $tray.Visible=$false
  $tray.Dispose()
  $child.StandardInput.Close()
  $child.Dispose()
}
