$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $PSScriptRoot "dist\XenDrive-Server-Windows-x64"
$zipPath = Join-Path $PSScriptRoot "dist\XenDrive-Server-Windows-x64.zip"
$updateZipPath = Join-Path $PSScriptRoot "dist\XenDrive-Folder-Upload-Update.zip"

$serverExe = Join-Path $root "server\target\release\xendrive-server.exe"
$webDist = Join-Path $root "web\dist"
$apkSrc = Join-Path $root "android\app\build\outputs\apk\release\app-release.apk"
$secretFile = Join-Path $PSScriptRoot "cluster-secret.txt"
$cloudflaredExe = "C:\Program Files (x86)\cloudflared\cloudflared.exe"

if (!(Test-Path $serverExe)) { throw "Missing $serverExe - build server first" }
if (!(Test-Path (Join-Path $webDist "index.html"))) { throw "Missing $webDist\index.html - build web first" }

if ([IO.Path]::GetFullPath($outDir) -ne [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "dist\XenDrive-Server-Windows-x64"))) {
    throw "Refusing to remove unexpected output directory: $outDir"
}
if ((Test-Path (Join-Path $outDir "config.json")) -or (Test-Path (Join-Path $outDir "data"))) {
    throw "Output directory contains runtime data. Move the running installation before rebuilding: $outDir"
}
if (Test-Path $outDir) { Remove-Item -Recurse -Force $outDir }
New-Item -ItemType Directory -Force -Path "$outDir\web\download" | Out-Null

Copy-Item -Force $serverExe "$outDir\xendrive-server.exe"
Copy-Item -Force -Recurse "$webDist\*" "$outDir\web\"
Copy-Item -Force (Join-Path $PSScriptRoot "install-and-run.bat") "$outDir\"
Copy-Item -Force (Join-Path $PSScriptRoot "install-autostart.bat") "$outDir\"
Copy-Item -Force (Join-Path $PSScriptRoot "open-browser.ps1") "$outDir\"
Copy-Item -Force (Join-Path $PSScriptRoot "tunnel-bridge.ps1") "$outDir\"

if (Test-Path $cloudflaredExe) {
    Copy-Item -Force $cloudflaredExe "$outDir\cloudflared.exe"
}

if (Test-Path $secretFile) {
    $secret = (Get-Content $secretFile -Raw).Trim()
    $tunnelCfg = @{
        discovery_url  = "https://xendrive-discovery.xenz-wora.workers.dev"
        cluster_secret = $secret
        port           = 8080
    } | ConvertTo-Json
    Set-Content -Path "$outDir\tunnel-config.json" -Value $tunnelCfg -Encoding UTF8
}

if (Test-Path $apkSrc) {
    Copy-Item -Force $apkSrc "$outDir\web\download\XenDrive.apk"
    Copy-Item -Force $apkSrc (Join-Path $root "XenDrive.apk")
}

@'
XenDrive v2 - Windows x64

1. Right-click XenDrive-Server-Windows-x64.zip and choose Extract All.
2. Open the extracted folder. It must contain xendrive-server.exe and web/index.html.
3. Double-click install-and-run.bat and keep the server console open.
4. The browser opens once the server is ready (default: http://127.0.0.1:8080).

Do not run the BAT directly inside the ZIP or copy only the BAT to another PC.
If xendrive-server.exe disappears, review Windows Security Protection history.
Only restore/allow files after verifying their source; do not disable antivirus.
Online frontend: https://web-bay-gamma-53.vercel.app (gamma, not gemma).
The online frontend also needs your server running to access your files.
'@ | Set-Content -LiteralPath (Join-Path $outDir "START-HERE.txt") -Encoding UTF8

@'
Updating an existing XenDrive server (folder upload support)

1. Stop uploads and stop the existing server before updating.
2. Back up config.json and the data directory selected during setup.
   Keep config.json safe: it contains the database encryption password.
3. Keep a copy of the existing xendrive-server.exe and web folder for rollback.
4. Copy ONLY xendrive-server.exe and the web folder from this package into
   the existing installation. Keep config.json, tunnel-config.json and all data.
5. Run install-and-run.bat again and verify login, existing files, and a small
   folder upload. The /api/health endpoint should show supports_folder_upload: true.

Rollback: stop the server, restore the saved EXE and web folder, then restart.
This update uses the existing database schema; it does not migrate your data.
Folder upload preserves folders containing files. Empty directories are skipped
because the browser folder picker does not provide them.
'@ | Set-Content -LiteralPath (Join-Path $outDir "UPGRADE.txt") -Encoding UTF8

if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
Compress-Archive -Path "$outDir\*" -DestinationPath $zipPath -CompressionLevel Optimal
Compress-Archive -LiteralPath @("$outDir\xendrive-server.exe", "$outDir\web", "$outDir\UPGRADE.txt") -DestinationPath $updateZipPath -CompressionLevel Optimal -Force

Write-Host ""
Write-Host "[OK] Portable Server Package built:"
Write-Host "  Folder : $outDir"
Write-Host "  ZIP    : $zipPath"
Write-Host "  Update : $updateZipPath"
Get-Item $zipPath | Select-Object Name, @{N='SizeMB';E={[math]::Round($_.Length/1MB,2)}}
