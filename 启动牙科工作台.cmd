@echo off
setlocal
cd /d "%~dp0" || goto failed
echo Keep this window open while serving the dental workbench.
call npm run preview -- --host 127.0.0.1 --port 4174 --open
if not errorlevel 1 exit /b 0
:failed
echo Unable to start. Check Node.js, npm run setup and the preview port.
pause
exit /b 1
