@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || goto failed
echo 正在启动艾珀牙科工作台，首次启动请保留此窗口。
call npm run preview -- --host 127.0.0.1 --port 4174 --open
if errorlevel 1 goto failed
echo.
echo 艾珀工作台已在运行。如果浏览器没有弹出，请打开 http://127.0.0.1:4174/
echo 此提示窗口将在 10 秒后关闭，已运行的服务会继续保留。
timeout /t 10 >nul 2>nul
exit /b 0
:failed
echo 请查看上方错误信息。若服务已启动，可在浏览器中直接输入 http://127.0.0.1:4174/
echo 如果提示端口被其他程序占用，请勿关闭其他服务，在项目目录尝试 npm run preview -- --port 4180 --open
pause
exit /b 1
