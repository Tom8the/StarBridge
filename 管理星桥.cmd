@echo off
setlocal
cd /d "%~dp0"
if /i "%~1"=="--cli" goto cli
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0scripts\manage-window.ps1"
exit /b %errorlevel%
:cli
"C:\Program Files\nodejs\node.exe" "%~dp0manage.mjs"
