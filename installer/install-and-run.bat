@echo off
chcp 65001 >nul
title XenDrive v2 Personal Cloud Server
cd /d "%~dp0"

echo ========================================================
echo   Starting XenDrive v2 Server (Rust + phai-sql DB)...
echo ========================================================
echo.

:: Require the complete extracted package, not a BAT opened inside the ZIP.
if not exist "%~dp0xendrive-server.exe" (
    echo [ERROR] Missing xendrive-server.exe in "%~dp0"
    echo Extract ALL files from XenDrive-Server-Windows-x64.zip first.
    echo If the EXE disappeared, check Windows Security Protection history.
    pause
    exit /b 1
)
if not exist "%~dp0web\index.html" (
    echo [ERROR] Missing web\index.html. Extract the complete ZIP first.
    pause
    exit /b 1
)

:: Start Cloudflare Auto-Tunnel + Discovery Heartbeat in background
if exist "%~dp0tunnel-config.json" (
    echo [Auto-Connect] Launching Cloudflare Tunnel bridge...
    start "XenDrive Tunnel" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tunnel-bridge.ps1"
)

:: Open the browser only when the server and web frontend are ready.
if exist "%~dp0open-browser.ps1" (
    start "" /b powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0open-browser.ps1"
)

"%~dp0xendrive-server.exe" --config "%~dp0config.json" --web-dir "%~dp0web"
pause
