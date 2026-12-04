$ErrorActionPreference = "Continue"
$baseDir = $PSScriptRoot
$cfgPath = Join-Path $baseDir "tunnel-config.json"
if (!(Test-Path $cfgPath)) {
    Write-Host "[Tunnel] tunnel-config.json not found - running local/LAN only"
    exit 0
}

$cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
$discoveryUrl = $cfg.discovery_url.TrimEnd('/')
$secret = $cfg.cluster_secret
$port = if ($cfg.port) { [int]$cfg.port } else { 8080 }
$nodeIdRaw = if ($cfg.node_id) { $cfg.node_id } else { $env:COMPUTERNAME }
$nodeId = ($nodeIdRaw.ToLower() -replace '[^a-z0-9-]+', '-').Trim('-')
if ([string]::IsNullOrWhiteSpace($nodeId)) { $nodeId = "xendrive-pc" }

$cloudflaredExe = Join-Path $baseDir "cloudflared.exe"
if (!(Test-Path $cloudflaredExe)) {
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) { $cloudflaredExe = $cmd.Source }
    else {
        Write-Host "[Tunnel] cloudflared.exe not found"
        exit 1
    }
}

function Get-LanIp {
    try {
        $sock = New-Object System.Net.Sockets.UdpClient
        $sock.Connect("8.8.8.8", 80)
        $ip = $sock.Client.LocalEndPoint.Address.ToString()
        $sock.Close()
        return $ip
    } catch { return $null }
}

function Register-Node($url) {
    $body = @{
        node_id    = $nodeId
        server_url = $url
        hostname   = $env:COMPUTERNAME
        lan_ip     = (Get-LanIp)
        port       = $port
    } | ConvertTo-Json
    try {
        $resp = Invoke-RestMethod -Uri "$discoveryUrl/register" -Method Post -Headers @{ "X-Cluster-Secret" = $secret } -ContentType "application/json" -Body $body -TimeoutSec 15
        return $resp.ok
    } catch {
        Write-Host "[Tunnel] Heartbeat error: $($_.Exception.Message)"
        return $false
    }
}

$logFile = Join-Path $baseDir "cloudflared.log"

while ($true) {
    if (Test-Path $logFile) { Remove-Item -Force $logFile }
    Write-Host "[Tunnel] Starting Cloudflare Tunnel -> http://127.0.0.1:$port ..."
    $proc = Start-Process -FilePath $cloudflaredExe -ArgumentList @("tunnel", "--url", "http://127.0.0.1:$port", "--no-autoupdate") -RedirectStandardError $logFile -NoNewWindow -PassThru

    $tunnelUrl = $null
    for ($i = 0; $i -lt 45; $i++) {
        if ($proc.HasExited) { break }
        if (Test-Path $logFile) {
            $txt = Get-Content $logFile -Raw -ErrorAction SilentlyContinue
            if ($txt -match 'https://[a-z0-9-]+\.trycloudflare\.com') {
                $tunnelUrl = $Matches[0]
                break
            }
        }
        Start-Sleep -Seconds 1
    }

    if ($tunnelUrl) {
        Write-Host "[Tunnel] Node ID         : $nodeId"
        Write-Host "[Tunnel] Live Public URL : $tunnelUrl"
        if (Register-Node $tunnelUrl) {
            Write-Host "[Tunnel] Registered to Discovery ($discoveryUrl) -> Vercel/Cloudflare auto-connected!"
        }
        while (!$proc.HasExited) {
            Start-Sleep -Seconds 60
            if (!$proc.HasExited) {
                [void](Register-Node $tunnelUrl)
            }
        }
    }

    if (!$proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
    Write-Host "[Tunnel] Reconnecting in 5 seconds..."
    Start-Sleep -Seconds 5
}
