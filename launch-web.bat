@echo off
setlocal
cd /d "%~dp0"
set "ELECTRON_EXE=%~dp0node_modules\electron\dist\electron.exe"
if not exist "%ELECTRON_EXE%" (
  echo [LOI] Khong tim thay runtime: "%ELECTRON_EXE%"
  pause
  exit /b 1
)
set "ELECTRON_RUN_AS_NODE=1"
echo Dang khoi dong Comic Story Veo 3 Studio (Web) tai http://127.0.0.1:3200 ...
start "" "http://127.0.0.1:3200"
"%ELECTRON_EXE%" src\server.mjs
