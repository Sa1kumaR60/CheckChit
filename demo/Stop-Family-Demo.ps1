$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$manifestFile = Join-Path $projectRoot 'backend/storage/demo/chit_demo_family/processes.json'
if (!(Test-Path -LiteralPath $manifestFile)) { Write-Host 'No demo processes are recorded.'; return }
$saved = Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json
foreach ($entry in @(@{id=$saved.tunnel; match='ngrok.*http.*127\.0\.0\.1:5080'}, @{id=$saved.awake; match='Keep-Awake\.ps1'}, @{id=$saved.server; match='scripts[\\/]start_demo\.js'})) {
    if (!$entry.id) { continue }
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($entry.id)" -ErrorAction SilentlyContinue
    if ($process -and $process.CommandLine -match $entry.match) { Stop-Process -Id $entry.id -ErrorAction SilentlyContinue }
}
Remove-Item -LiteralPath $manifestFile
Write-Host 'Demo stopped. Accounts, groups, photos and transaction history remain saved.'
