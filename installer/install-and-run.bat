@echo off
chcp 65001 >nul
title XenDrive v2 Personal Cloud Server
cd /d "%~dp0"

echo ========================================================
echo   Starting XenDrive v2 Server (Rust + phai-sql DB)...
echo ========================================================
echo.

:: Start Cloudflare Auto-Tunnel + Discovery Heartbeat in background
if exist "%~dp0tunnel-config.json" (
    echo [Auto-Connect] Launching Cloudflare Tunnel bridge...
    start "XenDrive Tunnel" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tunnel-bridge.ps1"
)

:: Open browser automatically after 2 seconds
start "" /b cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:8080"

xendrive-server.exe --web-dir "%~dp0web"
pause
