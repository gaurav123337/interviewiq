# Only the production entry point selects protected-source pins and the private share. Dot-source for inert policy tests.
param([string]$Payload)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'release-policy.ps1')
function Expand-ReviewedDependencies([string]$Store, $Pins, [string]$Destination) {
    Expand-ReviewedArchive $Store $Pins.runtime (Join-Path $Destination 'runtime')
    Expand-ReviewedArchive $Store $Pins.modules (Join-Path $Destination 'node_modules')
    foreach ($file in @('runtime\node.exe','runtime\LICENSE','node_modules\playwright-core\browsers.json')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Destination $file) -PathType Leaf)) { throw "Reviewed inputs missing: $file" }
    }
    # Read verified data; never run Playwright's installer, its host probes, or the bundled runtime on the signer.
    $manifest = Get-Content -LiteralPath (Join-Path $Destination 'node_modules\playwright-core\browsers.json') -Raw | ConvertFrom-Json
    $browsers = Join-Path $Destination 'browsers'; $null = New-Item -ItemType Directory -Path $browsers
    foreach ($name in @('chromium','chromium-headless-shell','ffmpeg','winldd')) {
        $entry = @($manifest.browsers | Where-Object { $_.name -ceq $name }); if ($entry.Count -ne 1) { throw "Invalid browser descriptor: $name" }
        $revision = $entry[0].revisionOverrides.win64; if (-not $revision) { $revision = $entry[0].revision }
        if ($revision -cnotmatch '\A[1-9][0-9]*\z') { throw 'Invalid browser revision' }
        Expand-ReviewedArchive $Store $Pins.$name (Join-Path $browsers ($name.Replace('-','_')+'-'+$revision))
    }
}
if ($MyInvocation.InvocationName -ne '.') {
    if ([string]::IsNullOrWhiteSpace($Payload) -or -not [IO.Path]::IsPathRooted($Payload)) { throw 'Absolute release payload directory required' }
    $pins = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'release-approvals.json') -Raw | ConvertFrom-Json).archives
    Expand-ReviewedDependencies (Join-Path (Get-PrivateStage) 'inputs') $pins $Payload
}
