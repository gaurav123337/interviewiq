$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'release-policy.ps1')
if ($env:GITHUB_REPOSITORY -cne 'gaurav123337/interviewiq' -or $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or
    $env:GITHUB_REF -cne 'refs/heads/main' -or $env:GITHUB_REF_PROTECTED -cne 'true' -or $env:OWNER_APPROVED -cne 'true' -or
    $env:REDISTRIBUTION_CONFIRMED -cne 'true') { throw 'Approved protected release context required' }
$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\..\package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z' -or $env:RELEASE_TAG -cne "apply-companion-v$version") { throw 'Version/tag mismatch' }
$work = Join-Path $env:RUNNER_TEMP 'iq-sign'
# Assemble first-party files and compile Launcher.cs from this protected checkout. No builder-supplied launcher, npm, browser or candidate program runs on the signer.
& node (Join-Path $PSScriptRoot 'build.mjs') --stage-release $work
if ($LASTEXITCODE -ne 0) { throw 'Reviewed inputs unavailable or candidate assembly failed' }
$env:IQ_SIGN_ROOT = $work
$payload = Join-Path $work 'payload'
$output = Join-Path $work 'output'; $uninstallers = Join-Path $work 'uninstaller'
$null = New-Item -ItemType Directory -Path $output,$uninstallers
$hook = Join-Path $PSScriptRoot 'sign-file.ps1'
$launcher = Join-Path $payload 'InterviewIQCompanion.exe'
& $hook -Target $launcher
$launcherHash = (Get-VerifiedExecutable $launcher).Sha256
# Sign before [Files] consumes the launcher; sign setup/uninstaller through Inno, not by modifying an already published installer.
$shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$signTool = '/Scompanion=$q{0}$q -NoLogo -NoProfile -NonInteractive -File $q{1}$q -Target $f' -f $shell,$hook
& $env:INTERVIEWIQ_ISCC '/Qp' '/DCompanionProduction=1' "/DCompanionVersion=$version" "/DCompanionPayload=$payload" "/DCompanionOutput=$output" "/DCompanionUninstallers=$uninstallers" $signTool (Join-Path $PSScriptRoot 'Companion.iss')
if ($LASTEXITCODE -ne 0) { throw 'Signed compilation failed' }
$setup = Join-Path $output 'InterviewIQ-Companion-Windows-x64.exe'
$verifiedSetup = Get-VerifiedExecutable $setup
$uninstallerHash = (Get-VerifiedExecutable (Join-Path $work 'uninstaller-reference.exe')).Sha256
# Private authenticated storage only. Fail on a reused run/attempt; no release or public Actions executable artifact.
$candidateDir = Get-PrivateCandidateDir
$null = New-Item -ItemType Directory -Path $candidateDir -ErrorAction Stop
$candidate = Join-Path $candidateDir 'InterviewIQ-Companion-Windows-x64.exe'
[IO.File]::Copy($setup,$candidate,$false)
$null = Assert-FileDigest $candidate $verifiedSetup.Sha256
@("installer_sha256=$($verifiedSetup.Sha256)", "launcher_sha256=$launcherHash", "uninstaller_sha256=$uninstallerHash", "publisher=$($verifiedSetup.Publisher)", "signer_thumbprint=$($verifiedSetup.Thumbprint)") | Out-File -FilePath $env:GITHUB_OUTPUT -Encoding utf8 -Append
