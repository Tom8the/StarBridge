$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework
$root = Split-Path -Parent $PSScriptRoot
$utf8 = [Text.UTF8Encoding]::new($false)
$node = [Diagnostics.Process]::new()
$node.StartInfo.FileName = Join-Path $env:ProgramFiles 'nodejs\node.exe'
$node.StartInfo.Arguments = '"'+(Join-Path $root 'manage.mjs')+'" --window'
$node.StartInfo.WorkingDirectory = $root
$node.StartInfo.UseShellExecute = $false
$node.StartInfo.CreateNoWindow = $true
$node.StartInfo.RedirectStandardInput = $true
$node.StartInfo.RedirectStandardOutput = $true
$node.StartInfo.StandardOutputEncoding = $utf8
$layout = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
 Title="管理星桥 · StarBridge" WindowStartupLocation="CenterScreen" Width="560" Height="550"
 MinWidth="470" MinHeight="395" FontFamily="Microsoft YaHei UI, Microsoft YaHei, SimSun"
 FontSize="15" Foreground="#24233F" Background="#F6F7FB">
 <Window.Resources>
  <Style TargetType="Button">
   <Setter Property="Cursor" Value="Hand"/>
   <Setter Property="Foreground" Value="#29294A"/>
   <Setter Property="Background" Value="White"/>
   <Setter Property="Padding" Value="16,10"/>
   <Setter Property="Margin" Value="0,0,0,8"/>
   <Setter Property="Template">
    <Setter.Value>
     <ControlTemplate TargetType="Button">
      <Border Name="tile" CornerRadius="8" Background="{TemplateBinding Background}" BorderThickness="1" BorderBrush="#E0E2EF" Padding="{TemplateBinding Padding}">
       <ContentPresenter HorizontalAlignment="{TemplateBinding HorizontalContentAlignment}" VerticalAlignment="Center"/>
      </Border>
      <ControlTemplate.Triggers>
       <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="tile" Property="BorderBrush" Value="#766CE6"/></Trigger>
       <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="tile" Property="BorderBrush" Value="#766CE6"/></Trigger>
      </ControlTemplate.Triggers>
     </ControlTemplate>
    </Setter.Value>
   </Setter>
  </Style>
 </Window.Resources>
 <DockPanel Margin="26,22,26,16">
  <StackPanel DockPanel.Dock="Top" Margin="0,0,0,14">
   <TextBlock FontWeight="Bold" FontSize="23">管理星桥 <Run Foreground="#6055C9" FontSize="16">StarBridge</Run></TextBlock>
   <TextBlock Name="Address" Margin="0,4,0,0" FontSize="13" Foreground="#646782"/>
  </StackPanel>
  <StackPanel DockPanel.Dock="Bottom" Orientation="Horizontal" HorizontalAlignment="Right" Margin="0,10,0,0">
   <Button Name="Back" MinWidth="88" Content="返回"/>
   <Button Name="OK" MinWidth="88" Margin="10,0,0,8" Content="确认" Background="#5B51DC" Foreground="White"/>
  </StackPanel>
  <ScrollViewer Name="Scroll" VerticalScrollBarVisibility="Auto">
   <StackPanel>
    <TextBlock Name="Notice" Foreground="#5047AE" TextWrapping="Wrap" Margin="0,0,0,12" FontSize="14"/>
    <TextBlock Name="Prompt" TextWrapping="Wrap" Margin="0,0,0,12"/>
    <StackPanel Name="Choices"/>
    <TextBox Name="Answer" Padding="10" BorderBrush="#AAA6E1" FontSize="16"/>
   </StackPanel>
  </ScrollViewer>
 </DockPanel>
</Window>
"@
function Show-ManagerPage {
    $line = $node.StandardOutput.ReadLine()
    if (!$line) { throw 'Management process disconnected' }
    $page = $line | ConvertFrom-Json
    $script:homePage = $page.home
    $address.Text = $page.url
    $notice.Text = $page.notice
    $notice.Visibility = if ($page.notice) { 'Visible' } else { 'Collapsed' }
    $prompt.Text = $page.prompt
    $prompt.Visibility = if ($page.home) { 'Collapsed' } else { 'Visible' }
    $back.Content = if ($page.home) { '0    退出' } else { '返回' }
    $answer.Clear()
    $answer.Visibility = if ($page.items.Count) { 'Collapsed' } else { 'Visible' }
    $ok.Visibility = $answer.Visibility
    $ok.IsDefault = !$page.items.Count
    $choices.Children.Clear()
    $scroll.ScrollToTop()
    for ($i=0; $i -lt $page.items.Count; $i++){
        $btn = [Windows.Controls.Button]::new()
        $btn.Tag = [string]($i+1)
        $btn.HorizontalContentAlignment = 'Left'
        $label = [Windows.Controls.TextBlock]::new()
        $label.Text = $btn.Tag+'      '+$page.items[$i]
        $label.TextWrapping = 'Wrap'
        $btn.Content = $label
        $btn.Add_Click({param($sender,$e) Submit-ManagerAnswer $sender.Tag})
        [void]$choices.Children.Add($btn)
    }
    if (!$page.items.Count) { [void]$answer.Focus() }
}
function Submit-ManagerAnswer($value) {
    try {
        $json = if ($null -eq $value) { 'null' } else { ConvertTo-Json -InputObject ([string]$value) -Compress }
        $bytes = $utf8.GetBytes($json+[Environment]::NewLine)
        $node.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
        $node.StandardInput.BaseStream.Flush()
        Show-ManagerPage
    } catch {
        [void][Windows.MessageBox]::Show('操作未完成，请重新打开管理星桥。','星桥')
        $window.Close()
    }
}
function Go-ManagerBack {
    if ($homePage) { $window.Close() } else { Submit-ManagerAnswer $null }
}
try {
    $window = [Windows.Markup.XamlReader]::Parse($layout)
    foreach ($name in 'Address','Notice','Prompt','Choices','Answer','OK','Back','Scroll') {
        Set-Variable -Name $name -Value $window.FindName($name)
    }
    $ok.Add_Click({Submit-ManagerAnswer $answer.Text})
    $back.Add_Click({Go-ManagerBack})
    $window.Add_PreviewKeyDown({
        param($sender,$e)
        if ($e.Key -eq 'Escape') { $e.Handled=$true; Go-ManagerBack }
        elseif ($homePage -and $e.Key.ToString() -match '^(D|NumPad)([0-4])$') {
            $e.Handled=$true
            if ($Matches[2] -eq '0') { $window.Close() } else { Submit-ManagerAnswer $Matches[2] }
        }
    })
    $started=$node.Start()
    Show-ManagerPage
    [void]$window.ShowDialog()
} catch {
    [void][Windows.MessageBox]::Show('管理窗口启动失败。请检查 Node.js 和本地配置，或用 node manage.mjs 打开命令行菜单。','星桥')
    exit 1
} finally {
    if ($started -and !$node.HasExited) { $node.StandardInput.Close() }
    $node.Dispose()
}
