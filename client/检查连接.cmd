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
"%~dp0bin\node.exe" "%~dp0web.mjs" --check
set "result=%errorlevel%"
pause
exit /b %result%
