$ErrorActionPreference = 'Stop'
$ngrokCommand = Get-Command ngrok -ErrorAction Stop
Write-Host 'Open https://dashboard.ngrok.com/get-started/your-authtoken and copy your authtoken.'
Write-Host 'Paste it at the hidden prompt below. Do not paste it into the chat.'
$privateToken = Read-Host 'ngrok authtoken (hidden)' -AsSecureString
$tokenPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($privateToken)
try {
    $plainToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPointer)
    if ([string]::IsNullOrWhiteSpace($plainToken)) { throw 'No token was entered.' }
    & $ngrokCommand.Source config add-authtoken $plainToken
    if ($LASTEXITCODE -ne 0) { throw 'ngrok could not save the token.' }
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPointer)
    $plainToken = $null
    $privateToken.Dispose()
}
Write-Host 'Account connected. You can now run Start Family Demo.cmd.'
Read-Host 'Press Enter to close'
