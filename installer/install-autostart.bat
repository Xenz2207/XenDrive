@echo off
chcp 65001 >nul
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "TARGET=%~dp0xendrive-server.exe"
set "WORKDIR=%~dp0"

powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('%STARTUP%\XenDrive Server.lnk'); $s.TargetPath = '%TARGET%'; $s.Arguments = '--web-dir ""%WORKDIR%web""'; $s.WorkingDirectory = '%WORKDIR%'; $s.WindowStyle = 7; $s.Save()"

echo.
echo [OK] ติดตั้ง XenDrive Server ให้เปิดอัตโนมัติพร้อม Windows เรียบร้อยแล้ว
echo      (ลิงก์อยู่ที่: %STARTUP%\XenDrive Server.lnk)
pause
