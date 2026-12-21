@echo off
setlocal
cd /d "%~dp0"
set "ELECTRON_EXE=%~dp0node_modules\electron\dist\electron.exe"
if not exist "%ELECTRON_EXE%" (
  echo [LOI] Khong tim thay Electron: "%ELECTRON_EXE%"
  pause
  exit /b 1
)
set "ELECTRON_RUN_AS_NODE="
start "" "%ELECTRON_EXE%" electron\main.mjs
