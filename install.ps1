#Requires -Version 5.1
# agent-harness installer bootstrap for Windows PowerShell 5.1.
# ASCII only: PowerShell 5.1 reads files without BOM as ANSI.
# Checks Node.js >= 20, then runs scripts/install.mjs with the same arguments.
# All user-facing messages in Russian are printed by install.mjs itself.

$ErrorActionPreference = 'Stop'

$nodeOk = $false
try {
    $raw = (& node --version) 2>$null
    if ($raw) {
        $major = [int](($raw -replace '^v', '').Split('.')[0])
        if ($major -ge 20) { $nodeOk = $true }
        else { Write-Host "Node.js $raw is too old: version 20 or newer is required." }
    }
} catch {
    $nodeOk = $false
}

if (-not $nodeOk) {
    Write-Host 'Node.js 20+ not found. Install it with:'
    Write-Host '  winget install --id OpenJS.NodeJS.LTS -e'
    Write-Host 'Then close this terminal, open a new one and run install.ps1 again.'
    exit 1
}

# Dependencies exactly as in package-lock.json (npm ci); reinstalled when the lock is newer than node_modules.
$scripts = Join-Path $PSScriptRoot 'scripts'
$lock = Join-Path $scripts 'package-lock.json'
$mark = Join-Path $scripts 'node_modules\.package-lock.json'
$need = -not (Test-Path $mark)
if ((-not $need) -and (Test-Path $lock)) {
    $need = (Get-Item $lock).LastWriteTime -gt (Get-Item $mark).LastWriteTime
}
if ($need) {
    $npmCmd = 'install'
    if (Test-Path $lock) { $npmCmd = 'ci' }
    Push-Location $scripts
    try {
        & npm $npmCmd --no-audit --no-fund --loglevel=error
        $npmCode = $LASTEXITCODE
    } finally {
        Pop-Location
    }
    if ($npmCode -ne 0) {
        Write-Host "npm $npmCmd failed in ${scripts}: see the output above, fix it and run install.ps1 again."
        exit 1
    }
}

& node (Join-Path $scripts 'install.mjs') @args
exit $LASTEXITCODE
