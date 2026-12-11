# Inno 6.7.4 calls this with $f for uninst.e32.tmp and the completed setup. No caller-supplied command or key material.
param([Parameter(Mandatory)][string]$Target)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'release-policy.ps1')
$work = Join-Path $env:RUNNER_TEMP 'iq-sign'
if ($env:GITHUB_REPOSITORY -cne 'gaurav123337/interviewiq' -or $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or
    $env:GITHUB_REF -cne 'refs/heads/main' -or $env:GITHUB_REF_PROTECTED -cne 'true' -or $env:IQ_SIGN_ROOT -ne $work) { throw 'Protected signing job required' }
$launcher = Join-Path $work 'payload\InterviewIQCompanion.exe'
$uninstaller = Join-Path $work 'uninstaller\uninst.e32.tmp'
$setup = Join-Path $work 'output\InterviewIQ-Companion-Windows-x64.exe'
$Target = [IO.Path]::GetFullPath($Target)
if (@($launcher,$uninstaller,$setup) -notcontains $Target) { throw 'Unexpected signing target' }
if ($env:APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT -cnotmatch '\A[0-9A-F]{40}\z' -or [string]::IsNullOrWhiteSpace($env:APPLY_WINDOWS_INSTALLER_PUBLISHER)) { throw 'Approved signer required' }
$tsa = [uri]$env:APPLY_WINDOWS_TIMESTAMP_URL
if (-not $tsa.IsAbsoluteUri -or $tsa.Scheme -ne 'https' -or $tsa.UserInfo -or $tsa.Fragment) { throw 'Configure an HTTPS RFC 3161 timestamp service' }
& node (Join-Path $PSScriptRoot 'release.mjs') timestamp-target
if ($LASTEXITCODE -ne 0) { throw 'Timestamp destination was not verified; signing refused' }
if (-not [IO.Path]::IsPathRooted($env:APPLY_WINDOWS_SIGNTOOL) -or -not (Test-Path -LiteralPath $env:APPLY_WINDOWS_SIGNTOOL -PathType Leaf)) { throw 'Owner-provisioned Windows SDK SignTool required' }
# Exact current-user certificate selector. The owner provisions its service-backed KSP/HSM; no PFX, export, /a, or store listing.
& $env:APPLY_WINDOWS_SIGNTOOL sign /s My /sha1 $env:APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT /fd SHA256 /tr $tsa.AbsoluteUri /td SHA256 $Target
if ($LASTEXITCODE -ne 0) { throw 'Signing or timestamping failed' }
if ($Target -eq $uninstaller) {
    # ISCC deletes this temporary signed PE as soon as the callback returns. Keep the exact bytes for the independent installed-file check.
    $reference = Join-Path $work 'uninstaller-reference.exe'
    [IO.File]::Copy($Target,$reference,$false)
    $Target = $reference
}
$null = Get-VerifiedExecutable $Target
