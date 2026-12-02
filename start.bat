@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo 請先安裝 Node.js：https://nodejs.org
  pause
  exit /b 1
)
start "" http://127.0.0.1:8765
node serve.mjs
pause
