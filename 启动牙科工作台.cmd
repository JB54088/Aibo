@echo off
setlocal
cd /d "%~dp0frontend" || goto failed
if not exist "dist\index.html" (
  call npm run build
  if errorlevel 1 goto failed
)
echo Keep this window open while using the dental workbench.
echo A browser will open on a free local port. Press Ctrl+C to stop.
call npm run preview -- --host 127.0.0.1 --port 4174 --open
if not errorlevel 1 exit /b 0
:failed
echo Unable to start. Check Node.js and frontend dependencies and the WASM build.
pause
exit /b 1
