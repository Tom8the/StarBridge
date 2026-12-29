@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
set "NODE_OPTIONS="
set "NODE_PATH="
if not exist "%~dp0bin\node.exe" (
  echo 未找到内置运行环境，请完整解压 StarBridgeClient.zip 后再启动。
  pause
  exit /b 1
)
set "mode="
if /i "%~1"=="--no-open" set "mode=--no-open"
if /i "%~1"=="--check" set "mode=--check"
"%~dp0bin\node.exe" "%~dp0web.mjs" %mode%
set "result=%errorlevel%"
if not "%result%"=="0" pause
exit /b %result%
