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
echo MCP 已共用网页配对。请使用「打开星桥.cmd」。
call "%~dp0打开星桥.cmd"
exit /b %errorlevel%
