param([switch]$LocalOnly, [switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $projectRoot 'backend'
$runtime = Join-Path $backend 'storage/demo/chit_demo_family'
$nodeCommand = (Get-Command node -ErrorAction Stop).Source
$npmCommand = (Get-Command npm.cmd -ErrorAction Stop).Source
$manifestFile = Join-Path $runtime 'processes.json'
if (Test-Path -LiteralPath $manifestFile) {
    $previous = Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json
    if ($previous.server -and (Get-Process -Id $previous.server -ErrorAction SilentlyContinue)) {
        Write-Host 'The demo is already running. Open http://localhost:5080. Use Stop Family Demo.cmd before restarting.'
        return
    }
}
Push-Location $backend
try {
    & $nodeCommand 'scripts/setup_demo.js'
    if ($LASTEXITCODE -ne 0) { throw 'Demo setup failed. Check local MySQL is running.' }
} finally { Pop-Location }
if (!$SkipBuild) {
    Push-Location (Join-Path $projectRoot 'new_react')
    try { & $npmCommand run build; if ($LASTEXITCODE -ne 0) { throw 'The app build failed.' } }
    finally { Pop-Location }
}
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
$starter = Join-Path $backend 'scripts/start_demo.js'
$server = Start-Process -FilePath $nodeCommand -ArgumentList @('"' + $starter + '"') -WorkingDirectory $backend -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $runtime 'server.log') -RedirectStandardError (Join-Path $runtime 'server-errors.log')
$processes = @{ server = $server.Id; tunnel = $null; awake = $null; started = (Get-Date).ToString('o') }
$processes | ConvertTo-Json | Set-Content -LiteralPath $manifestFile
$healthy = $false
for ($attempt=0; $attempt -lt 30; $attempt++) {
    try { $info = Invoke-RestMethod 'http://127.0.0.1:5080/api/app-info' -TimeoutSec 2; if ($info.demo) { $healthy=$true; break } } catch { }
    if ($server.HasExited) { break }
    Start-Sleep -Milliseconds 500
}
if (!$healthy) { throw 'Demo server did not start. See backend/storage/demo/chit_demo_family/server-errors.log.' }
$awake = Start-Process powershell.exe -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + (Join-Path $PSScriptRoot 'Keep-Awake.ps1') + '"'),'-ServerProcessId',$server.Id) -WindowStyle Hidden -PassThru
$processes.awake = $awake.Id
$processes | ConvertTo-Json | Set-Content -LiteralPath $manifestFile
Write-Host 'Local demo ready: http://localhost:5080'
Write-Host 'Organizer login is in backend/storage/demo/chit_demo_family/organizer-login.txt. Keep that file private.'
if (!$LocalOnly) {
    $ngrokCommand = Get-Command ngrok -ErrorAction SilentlyContinue
    if (!$ngrokCommand) { throw 'Install ngrok, then run Connect ngrok.cmd.' }
    & $ngrokCommand.Source config check
    if ($LASTEXITCODE -ne 0) { Write-Host 'Run Connect ngrok.cmd to connect your account. The local demo is ready.'; return }
    # Do not take over a tunnel that belongs to another application.
    try { $existing = Invoke-RestMethod 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 1 } catch { $existing = $null }
    if ($existing) { throw 'Another ngrok session is already running. Stop that session before starting this demo tunnel.' }
    $tunnel = Start-Process -FilePath $ngrokCommand.Source -ArgumentList @('http','http://127.0.0.1:5080','--log=stdout','--log-format=json') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $runtime 'ngrok.log') -RedirectStandardError (Join-Path $runtime 'ngrok-errors.log')
    $processes.tunnel = $tunnel.Id
    $processes | ConvertTo-Json | Set-Content -LiteralPath $manifestFile
    $publicUrl = $null
    for ($attempt=0; $attempt -lt 30; $attempt++) {
        try {
            $tunnels = Invoke-RestMethod 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 2
            $publicUrl = ($tunnels.tunnels | Where-Object {$_.public_url -like 'https://*' -and $_.config.addr -match '5080'} | Select-Object -First 1).public_url
            if ($publicUrl) { break }
        } catch { }
        if ($tunnel.HasExited) { break }
        Start-Sleep -Milliseconds 500
    }
    if (!$publicUrl) { throw 'The public link is not ready. Check ngrok-errors.log and your ngrok account.' }
    & $nodeCommand (Join-Path $backend 'scripts/generate_demo_share.js') $publicUrl
    if ($LASTEXITCODE -ne 0) { throw 'Unable to generate event sharing page.' }
    Write-Host "Family app link: $publicUrl"
    Write-Host 'QR code and installation guide: backend/storage/demo/chit_demo_family/event-share.html'
}
