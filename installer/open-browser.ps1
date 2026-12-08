param([switch]$NoBrowser)

$ErrorActionPreference = "Stop"

function Get-LocalResponse([string]$Uri) {
    # Use IPv4 loopback directly and bypass the machine's HTTP proxy.
    $request = [System.Net.WebRequest]::Create($Uri)
    $request.Proxy = $null
    $request.Timeout = 2000
    $request.ReadWriteTimeout = 2000
    $response = $request.GetResponse()
    try {
        $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
        try { return $reader.ReadToEnd() }
        finally { $reader.Dispose() }
    } finally { $response.Dispose() }
}

try {
    $port = 8080
    $configPath = Join-Path $PSScriptRoot "config.json"
    if (Test-Path -LiteralPath $configPath) {
        $cfg = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
        if ($cfg.port) { $port = [int]$cfg.port }
    }
    $url = "http://127.0.0.1:$port"
    $lastError = "No response received."
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        try {
            $health = Get-LocalResponse "$url/api/health" | ConvertFrom-Json
            if (!$health.ok -or $health.engine -notlike 'Rust + phai-sql*') {
                throw "The health endpoint did not identify a ready XenDrive server."
            }
            $page = Get-LocalResponse $url
            if ($page -notmatch '<html') { throw "Web UI response is missing HTML. Check web/index.html." }
            Write-Host "[OK] Web UI ready: $url"
            if (!$NoBrowser) { Start-Process $url }
            exit 0
        } catch {
            $lastError = $_.Exception.Message
        }
        Start-Sleep -Seconds 1
    }
    throw "Server or Web UI did not become ready at $url. Last error: $lastError"
} catch {
    $message = "[ERROR] $($_.Exception.Message)"
    Write-Host $message
    $message | Set-Content -LiteralPath (Join-Path $PSScriptRoot "startup-browser.log") -Encoding UTF8
    exit 1
}
