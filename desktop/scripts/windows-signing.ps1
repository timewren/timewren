# Authenticode signing helpers for the Windows installer (Azure Artifact Signing,
# formerly Trusted Signing). Dot-source this file; it defines functions only.
# Ported from the Tauri app's scripts/windows-signing.ps1 (issue #21).
#
# Signing is all-or-nothing: with all six Azure values present every signed file
# MUST end up with a Valid Authenticode signature and a timestamp, otherwise the
# build fails. With any value missing nothing is signed (an unsigned build,
# which the release notes announce). There is no fallback to unsigned output
# after a signing failure.
#
# ASCII only on purpose: Windows PowerShell 5 reads a BOM-less script as ANSI.
$ErrorActionPreference = 'Stop'

$script:WindowsSigningVariables = @(
    'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TENANT_ID',
    'AZURE_ENDPOINT', 'AZURE_ACCOUNT_NAME', 'AZURE_PROFILE_NAME'
)

# True only when all six values are set and non-empty.
function Test-WindowsSigningConfigured {
    foreach ($name in $script:WindowsSigningVariables) {
        if (-not [Environment]::GetEnvironmentVariable($name)) { return $false }
    }
    return $true
}

# Fails unless the file has a Valid Authenticode signature with a timestamp.
function Assert-Authenticode([string]$Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid') {
        throw "Authenticode signature is not Valid for ${Path}: $($signature.Status)"
    }
    if (-not $signature.TimeStamperCertificate) {
        throw "Authenticode timestamp is missing for $Path"
    }
}

# Signs one file and verifies the result. Does nothing when signing is not configured.
function Sign-Authenticode([string]$Path, [string]$Description = 'TimeTrack') {
    if (-not (Test-WindowsSigningConfigured)) { return }
    if (-not (Get-Command trusted-signing-cli -ErrorAction SilentlyContinue)) {
        throw 'Azure signing is configured but trusted-signing-cli is missing (cargo install trusted-signing-cli --locked)'
    }
    trusted-signing-cli -e $env:AZURE_ENDPOINT -a $env:AZURE_ACCOUNT_NAME -c $env:AZURE_PROFILE_NAME -d $Description $Path
    if ($LASTEXITCODE -ne 0) { throw "Authenticode signing failed (exit $LASTEXITCODE) for $Path" }
    Assert-Authenticode $Path
}
