[CmdletBinding()]
param([switch]$CompileOnly)
$ErrorActionPreference = 'Stop'
try {
    Add-Type -Path (Join-Path $PSScriptRoot 'TeamsDetector.cs')
    if ($CompileOnly) { Write-Output 'TeamsDetector compiled (no probe)'; exit 0 }
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    [MeetingWorkspace.TeamsDetector]::Run()
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
}
