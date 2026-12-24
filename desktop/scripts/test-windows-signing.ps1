# Tests scripts/windows-signing.ps1 with a mock signer and a mock
# Get-AuthenticodeSignature: missing or partial configuration, a failing signer,
# and every non-Valid signature status. Run on Windows (PowerShell 5 or 7):
#   ./scripts/test-windows-signing.ps1
# It cannot prove Azure access, real certificate trust, timestamping or
# SmartScreen behaviour; see docs/windows-signing.md.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/windows-signing.ps1"

$keys = 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TENANT_ID', 'AZURE_ENDPOINT', 'AZURE_ACCOUNT_NAME', 'AZURE_PROFILE_NAME'
$saved = @{}
foreach ($key in $keys) { $saved[$key] = [Environment]::GetEnvironmentVariable($key) }

function Require($condition, $message) { if (-not $condition) { throw $message } }
function Must-Throw([scriptblock]$action, $message) {
    $threw = $false
    try { & $action } catch { $threw = $true }
    Require $threw $message
}

$script:calls = 0
$script:exitCode = 0
$script:status = 'Valid'
$script:timestamp = 'fixture'
# Functions win over the real executable and cmdlet of the same name.
function trusted-signing-cli { $script:calls++; $global:LASTEXITCODE = $script:exitCode }
function Get-AuthenticodeSignature { param($LiteralPath) return @{ Status = $script:status; TimeStamperCertificate = $script:timestamp } }

try {
    # Nothing configured: unsigned build, the signer is never called.
    foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $null) }
    Require (-not (Test-WindowsSigningConfigured)) 'Empty config must skip signing'
    Sign-Authenticode 'fixture.exe'
    Require ($script:calls -eq 0) 'Unsigned builds must not call the signer'

    # Any single missing value (or an empty one) disables signing.
    foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, 'fixture') }
    foreach ($key in $keys) {
        [Environment]::SetEnvironmentVariable($key, $null)
        Require (-not (Test-WindowsSigningConfigured)) "Missing $key must skip signing"
        [Environment]::SetEnvironmentVariable($key, '')
        Require (-not (Test-WindowsSigningConfigured)) "Empty $key must skip signing"
        [Environment]::SetEnvironmentVariable($key, 'fixture')
    }
    Require ($script:calls -eq 0) 'Partial config must not call the signer'

    # Complete config: signs once and verifies.
    Require (Test-WindowsSigningConfigured) 'Complete config must enable signing'
    Sign-Authenticode 'fixture.exe' 'TimeWren'
    Require ($script:calls -eq 1) 'A configured build must sign'

    # A failing signer fails the build (no unsigned fallback).
    $script:exitCode = 1
    Must-Throw { Sign-Authenticode 'fixture.exe' } 'A signer failure must fail the build'
    $script:exitCode = 0

    # Anything but Valid fails, and so does a missing timestamp.
    foreach ($status in @('NotSigned', 'HashMismatch', 'NotTrusted', 'UnknownError')) {
        $script:status = $status
        Must-Throw { Sign-Authenticode 'fixture.exe' } "Status $status must fail the build"
    }
    $script:status = 'Valid'
    $script:timestamp = $null
    Must-Throw { Sign-Authenticode 'fixture.exe' } 'A missing timestamp must fail the build'

    Write-Host 'Windows signing tests passed (mock signer and Authenticode)'
} finally {
    foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
}
