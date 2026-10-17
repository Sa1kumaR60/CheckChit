param([Parameter(Mandatory=$true)][int]$ServerProcessId)
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class FamilyDemoAwake {
  [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);
}
'@
try {
    [void][FamilyDemoAwake]::SetThreadExecutionState([uint32]2147483649)
    while (Get-Process -Id $ServerProcessId -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 10 }
} finally { [void][FamilyDemoAwake]::SetThreadExecutionState([uint32]2147483648) }
