@echo off
chcp 65001 >nul
node "%~dp0web.mjs"
if errorlevel 1 pause
