$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $PSScriptRoot "dist\XenDrive-Server-Windows-x64"
$zipPath = Join-Path $PSScriptRoot "dist\XenDrive-Server-Windows-x64.zip"

$serverExe = Join-Path $root "server\target\release\xendrive-server.exe"
$webDist = Join-Path $root "web\dist"
$apkSrc = Join-Path $root "android\app\build\outputs\apk\release\app-release.apk"
$secretFile = Join-Path $PSScriptRoot "cluster-secret.txt"
$cloudflaredExe = "C:\Program Files (x86)\cloudflared\cloudflared.exe"

if (!(Test-Path $serverExe)) { throw "Missing $serverExe - build server first" }
if (!(Test-Path $webDist)) { throw "Missing $webDist - build web first" }

if (Test-Path $outDir) { Remove-Item -Recurse -Force $outDir }
New-Item -ItemType Directory -Force -Path "$outDir\web\download" | Out-Null

Copy-Item -Force $serverExe "$outDir\xendrive-server.exe"
Copy-Item -Force -Recurse "$webDist\*" "$outDir\web\"
Copy-Item -Force (Join-Path $PSScriptRoot "install-and-run.bat") "$outDir\"
Copy-Item -Force (Join-Path $PSScriptRoot "install-autostart.bat") "$outDir\"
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

if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
Compress-Archive -Path "$outDir\*" -DestinationPath $zipPath -CompressionLevel Optimal

Write-Host ""
Write-Host "[OK] Portable Server Package built:"
Write-Host "  Folder : $outDir"
Write-Host "  ZIP    : $zipPath"
Get-Item $zipPath | Select-Object Name, @{N='SizeMB';E={[math]::Round($_.Length/1MB,2)}}
