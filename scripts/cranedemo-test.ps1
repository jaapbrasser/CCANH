#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Check cranedemo (#42): it starts in demo mode on 127.0.0.1, moves to the
    next port when the first is taken, and a second start finds the running
    instance instead of starting another. Used by CI; runs on any OS.
.PARAMETER Exe
    Path to cranedemo(.exe).
#>
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Exe)

$ErrorActionPreference = 'Stop'
$exePath = (Resolve-Path $Exe).Path
$data = Join-Path ([IO.Path]::GetTempPath()) "cranedemo-test-$PID"
New-Item -ItemType Directory -Force $data | Out-Null

# Occupy a port so cranedemo has to fall back to a later one.
$blocker = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 8080)
try { $blocker.Start(); $blocked = $true } catch { $blocked = $false; Write-Host 'port 8080 already in use; fine' }

$proc = Start-Process -FilePath $exePath -ArgumentList '--no-browser', '--data-dir', $data -PassThru `
    -RedirectStandardOutput (Join-Path $data 'out.txt') -RedirectStandardError (Join-Path $data 'err.txt')
try {
    $instance = Join-Path $data 'cranedemo.instance'
    $health = $null
    for ($i = 0; $i -lt 60 -and -not $health; $i++) {
        Start-Sleep -Milliseconds 500
        if ($proc.HasExited) { throw "cranedemo exited: $(Get-Content (Join-Path $data 'err.txt') -Raw)" }
        if (Test-Path $instance) {
            $port = [int](Get-Content $instance -Raw).Trim()
            try { $health = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/health" -TimeoutSec 2 } catch { }
        }
    }
    if (-not $health) { throw 'cranedemo did not answer within 30 s' }
    if ($health.mode -ne 'demo') { throw "expected demo mode, got '$($health.mode)'" }
    if ($blocked -and $port -eq 8080) { throw 'cranedemo bound 8080 although it was taken' }
    Write-Host "OK: demo mode on 127.0.0.1:$port"

    $second = & $exePath --no-browser --data-dir $data 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { throw "second start failed: $second" }
    if ($second -notmatch 'already running') { throw "second start didn't find the running instance: $second" }
    Write-Host 'OK: a second start opens the running instance'
} finally {
    if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force }
    if ($blocked) { $blocker.Stop() }
    Remove-Item -Recurse -Force $data -ErrorAction SilentlyContinue
}
