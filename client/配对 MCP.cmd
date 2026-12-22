@echo off
chcp 65001 >nul
node "%~dp0starbridge.mjs" pair
pause
