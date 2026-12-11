# Run only on one disposable QA desktop. Never elevate, run setup interactively, open Jobs, or touch live enrollment.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GITHUB_REF -cne 'refs/heads/main' -or
    $env:GITHUB_WORKFLOW_REF -cne 'gaurav123337/interviewiq/.github/workflows/windows-companion-release.yml@refs/heads/main' -or
    $env:SMOKE_OS -notin @('10','11') -or $env:SMOKE_SCENARIO -notin @('fresh','transition')) { throw 'Run on a protected disposable clean-machine lane only' }
. (Join-Path $PSScriptRoot 'release-policy.ps1')
# This read-only, administrator-provisioned image marker is an infrastructure contract, not a substitute for host/user checks.
$image = Get-Content -LiteralPath (Join-Path $env:ProgramData 'InterviewIQRelease\clean-image.json') -Raw | ConvertFrom-Json
if ($image.schema -ne 2 -or $image.restoreId -cnotmatch '\A[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\z' -or $image.disposable -ne $true -or $image.network -cne 'no-production' -or $image.windows -cne $env:SMOKE_OS) { throw 'Wrong clean image' }
$target = Join-Path $env:LOCALAPPDATA 'Programs\InterviewIQ Companion'
$data = Join-Path $env:LOCALAPPDATA 'InterviewIQ\apply-agent'
$group = Join-Path ([Environment]::GetFolderPath('Programs')) 'InterviewIQ Companion'
$startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'InterviewIQ Companion.lnk'
$launcher = Join-Path $target 'InterviewIQCompanion.exe'
$uninstaller = Join-Path $target 'unins000.exe'
$name = 'InterviewIQ-Companion-Windows-x64.exe'
$installer = Join-Path $env:RUNNER_TEMP "candidate\$name"
function Get-Installs {
    foreach ($hive in @('HKCU:', 'HKLM:')) { foreach ($software in @('Software','Software\WOW6432Node')) {
        $key = "$hive\$software\Microsoft\Windows\CurrentVersion\Uninstall"
        if (Test-Path -LiteralPath $key) {
            Get-ChildItem -LiteralPath $key | ForEach-Object { if ($_.PSChildName -eq 'InterviewIQ.Companion_is1' -or $_.GetValue('DisplayName') -like 'InterviewIQ Companion*') { $_ } }
        }
    } }
}
function Invoke-SmokeProcess([string]$File, [string]$Arguments) {
    $p = Start-Process -FilePath $File -ArgumentList $Arguments -WorkingDirectory $env:RUNNER_TEMP -PassThru
    try {
        $null = $p.Handle # Retain the process handle for ExitCode on Windows PowerShell 5.1.
        if (-not $p.WaitForExit(240000)) { throw "Smoke timed out: $([IO.Path]::GetFileName($File))" }
        if ($null -eq $p.ExitCode -or $p.ExitCode -ne 0) { throw "Smoke failed: $([IO.Path]::GetFileName($File)), exit $($p.ExitCode)" }
    } finally { $p.Dispose() } # Provisioner destroys the entire VM (including hung child processes) even on failure.
}
function Assert-Shortcut([string]$Link, [string]$Arguments) {
    if (-not (Test-Path -LiteralPath $Link -PathType Leaf)) { throw "Missing shortcut: $Link" }
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($Link)
    if ($shortcut.TargetPath -ne $launcher -or $shortcut.Arguments -cne $Arguments) { throw "Wrong shortcut: $Link" }
}
function Assert-Installed([string]$Version, [bool]$Candidate) {
    $entries = @(Get-Installs)
    if ($entries.Count -ne 1 -or $entries[0].Name -notlike 'HKEY_CURRENT_USER\*\InterviewIQ.Companion_is1' -or
        $entries[0].GetValue('DisplayVersion') -cne $Version -or $entries[0].GetValue('InstallLocation').TrimEnd('\') -ne $target -or
        @(Get-ChildItem -LiteralPath $target -Filter 'unins*.exe' -File).Count -ne 1) { throw 'Expected one per-user installation in the default directory' }
    if ($Candidate) {
        $null = Get-VerifiedExecutable $launcher $env:LAUNCHER_SHA256; $null = Get-VerifiedExecutable $uninstaller $env:UNINSTALLER_SHA256
    } else { $null = Get-VerifiedExecutable $launcher; $null = Get-VerifiedExecutable $uninstaller }
    Assert-Shortcut (Join-Path $group 'InterviewIQ Companion.lnk') ''
    Assert-Shortcut (Join-Path $group 'InterviewIQ Companion (Repair).lnk') '--repair'
}
$osInfo = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$groupRows = & "$env:SystemRoot\System32\whoami.exe" /groups /fo csv /nh
if ($LASTEXITCODE -ne 0) { throw 'Cannot determine Windows token memberships' }
$sids = @($groupRows | ConvertFrom-Csv -Header Group,Type,Sid,Attributes | ForEach-Object Sid)
$tools = @(Get-Command git.exe,node.exe,npm.cmd -CommandType Application -ErrorAction SilentlyContinue | ForEach-Object Source)
foreach ($dir in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, (Join-Path $env:LOCALAPPDATA 'Programs'))) {
    foreach ($installedTool in @('Git\cmd\git.exe','nodejs\node.exe')) { if (Test-Path -LiteralPath (Join-Path $dir $installedTool)) { $tools += $installedTool } }
}
$existing = (Test-Path -LiteralPath $target) -or (Test-Path -LiteralPath $data) -or (Test-Path -LiteralPath $group) -or (Test-Path -LiteralPath $startup) -or @(Get-Installs).Count -ne 0
$cache = [bool]$env:PLAYWRIGHT_BROWSERS_PATH -or (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'ms-playwright'))
if ($env:NODE_OPTIONS -or $env:NODE_PATH -or @(Get-ChildItem Env:INTERVIEWIQ_* -ErrorAction SilentlyContinue).Count) { throw 'Inherited application/runtime overrides are forbidden' }
$facts = @{ ProductType = [int]$osInfo.ProductType; Build = [int]$osInfo.BuildNumber; Architecture = $(if ($cpu.Architecture -eq 9) { 'AMD64' } else { 'other' });
    Process64 = [Environment]::Is64BitProcess; Interactive = ([Environment]::UserInteractive -and (Get-Process -Id $PID).SessionId -gt 0);
    GroupSids = $sids; Tools = $tools; Cache = $cache; Existing = $existing; Disposable = $image.disposable; Network = $image.network; ImageOS = $image.windows }
Assert-CleanFacts $facts $env:SMOKE_OS
$checks = [ordered]@{ pristine = $true }
$null = New-Item -ItemType Directory -Path (Split-Path -Parent $installer) -ErrorAction Stop
[IO.File]::Copy((Join-Path (Get-PrivateCandidateDir) $name),$installer,$false)
$verifiedSetup = Get-VerifiedExecutable $installer $env:INSTALLER_SHA256
$silent = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-'
$version = $env:RELEASE_TAG.Substring('apply-companion-v'.Length)
$priorUpgrade = $env:SMOKE_SCENARIO -eq 'transition' -and [bool]$env:PREVIOUS_TAG
if ($priorUpgrade) {
    if ($env:PREVIOUS_TAG -notmatch '\Aapply-companion-v[0-9]+\.[0-9]+\.[0-9]+\z') { throw 'Invalid upgrade baseline tag' }
    $previous = Join-Path $env:RUNNER_TEMP 'previous-installer.exe'
    if ($env:PREVIOUS_SHA256 -cnotmatch '\A[0-9a-f]{64}\z') { throw 'Invalid immutable baseline digest' }
    # The official source job pinned the public release asset digest. QA never follows a remote download redirect.
    [IO.File]::Copy((Join-Path (Get-PrivateStage) ("baselines/{0}.exe" -f $env:PREVIOUS_SHA256)),$previous,$false)
    $null = Get-VerifiedExecutable $previous $env:PREVIOUS_SHA256
    Invoke-SmokeProcess $previous $silent; Assert-Installed ($env:PREVIOUS_TAG.Substring('apply-companion-v'.Length)) $false
} else {
    if (-not $env:PREVIOUS_TAG -and $env:PREVIOUS_SHA256) { throw 'Invalid first-release baseline' }
    Invoke-SmokeProcess $installer $silent; Assert-Installed $version $true
}
if (Test-Path -LiteralPath $startup) { throw 'Default install enabled startup' }
if ($env:SMOKE_SCENARIO -eq 'fresh') {
    # The first candidate runtime check occurs before any prior install, reinstall, or synthetic state.
    Invoke-SmokeProcess $launcher '--check-package'; $checks['freshCandidate'] = $true
}
$checks['defaultInstall'] = $true
# Exercise installed state, not a file in the install directory: user data and pairing metadata must survive replacement.
$state = Join-Path $data 'state\55555555-5555-4555-8555-555555555555'
$null = New-Item -Path $state -ItemType Directory -Force
$marker = Join-Path $state 'synthetic-state.json'; $binding = Join-Path $data 'binding.json'
[IO.File]::WriteAllText($marker,'{"synthetic":"preserve"}')
[IO.File]::WriteAllText($binding,'{"version":1,"endpoint":"http://127.0.0.1:1/functions/v1/apply-agent","vault":"os","bindingId":"55555555-5555-4555-8555-555555555555"}')
$stateHash = (Get-FileHash -LiteralPath $marker).Hash.ToLowerInvariant(); $bindingHash = (Get-FileHash -LiteralPath $binding).Hash.ToLowerInvariant()
function Assert-State { $null = Assert-FileDigest $marker $stateHash; $null = Assert-FileDigest $binding $bindingHash }
Invoke-SmokeProcess $installer $silent; Assert-Installed $version $true; Assert-State
if (Test-Path -LiteralPath $startup) { throw 'Upgrade/reinstall enabled startup without consent' }
$checks['startupOff'] = $true; $checks['signaturesAndHashes'] = $true
if ($env:SMOKE_SCENARIO -eq 'transition') {
    $checks['statePreserved'] = $true
    if ($priorUpgrade) { $checks['priorUpgrade'] = $true } else { $checks['sameVersionReinstall'] = $true }
}
Invoke-SmokeProcess $launcher '--check-package'; $checks['bundledRuntime'] = $true
Invoke-SmokeProcess $installer "$silent /TASKS=`"startup`""; Assert-Installed $version $true; Assert-State; Assert-Shortcut $startup ''
$checks['optInShortcut'] = $true
Invoke-SmokeProcess (Join-Path $target 'runtime\node.exe') ('"{0}" "{1}"' -f (Join-Path $PSScriptRoot 'smoke-lifecycle.mjs'),$target)
Assert-State; $checks['repairStop'] = $true
Invoke-SmokeProcess $uninstaller $silent
# Inno uninstalls via a temporary child. Wait boundedly for its final deletion/registry cleanup.
$deadline = [DateTime]::UtcNow.AddSeconds(30)
while ((Test-Path -LiteralPath $target) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 200 }
if ((Test-Path -LiteralPath $target) -or (Test-Path -LiteralPath $startup) -or (Test-Path -LiteralPath $group) -or @(Get-Installs).Count -ne 0) { throw 'Uninstall left companion files, shortcuts, or registration' }
Assert-State
$checks['uninstall'] = $true; $checks['userState'] = $true
$notRun = @('interactive-tray','live-pairing'); if (-not $env:PREVIOUS_TAG) { $notRun += 'prior-version-upgrade' }
$report = [ordered]@{ version = 2; windows = $env:SMOKE_OS; scenario = $env:SMOKE_SCENARIO; restoreId = $image.restoreId;
    osBuild = $facts.Build; commit = $env:GITHUB_SHA; tag = $env:RELEASE_TAG; runId = $env:GITHUB_RUN_ID; runAttempt = $env:GITHUB_RUN_ATTEMPT;
    installerSha256 = $verifiedSetup.Sha256; launcherSha256 = $env:LAUNCHER_SHA256; uninstallerSha256 = $env:UNINSTALLER_SHA256;
    publisher = $verifiedSetup.Publisher; signerThumbprint = $verifiedSetup.Thumbprint; previousTag = [string]$env:PREVIOUS_TAG;
    previousSha256 = [string]$env:PREVIOUS_SHA256; checks = $checks; simulated = @('pending-enrollment','stdin-stop'); notRun = $notRun }
[IO.File]::WriteAllText((Join-Path $env:RUNNER_TEMP "smoke-$env:SMOKE_OS-$env:SMOKE_SCENARIO.json"), ($report | ConvertTo-Json -Depth 3), [Text.UTF8Encoding]::new($false))
