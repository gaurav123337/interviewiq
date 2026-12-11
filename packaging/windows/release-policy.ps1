# Shared by signing and clean verification. Policy fixtures exercise only facts and file hashes, never machine trust stores.
function Assert-FileDigest([string]$File, [string]$Expected) {
    if ($Expected -cnotmatch '\A[0-9a-f]{64}\z') { throw 'A pinned SHA-256 is required' }
    $actual = (Get-FileHash -LiteralPath $File -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    if ($actual -cne $Expected) { throw "SHA-256 mismatch: $File" }; return $actual
}
function Get-PrivateStage {
    if ($env:APPLY_WINDOWS_PRIVATE_STAGE -notmatch '\A\\\\[a-zA-Z0-9][a-zA-Z0-9.-]*\\[a-zA-Z0-9][a-zA-Z0-9_-]*\z') { throw 'An owner-provisioned private SMB server/share is required' }
    return $env:APPLY_WINDOWS_PRIVATE_STAGE
}
function Get-PrivateCandidateDir {
    if ($env:GITHUB_RUN_ID -cnotmatch '\A[1-9][0-9]*\z' -or $env:GITHUB_RUN_ATTEMPT -cnotmatch '\A[1-9][0-9]*\z') { throw 'Invalid run identity' }
    return Join-Path (Get-PrivateStage) "runs\$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT"
}
function Expand-ReviewedArchive([string]$Store, [string]$Expected, [string]$Destination) {
    if ($Expected -cnotmatch '\A[0-9a-f]{64}\z' -or (Test-Path -LiteralPath $Destination)) { throw 'Fresh destination and independently approved archive digest required' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $local = Join-Path ([IO.Path]::GetTempPath()) (([guid]::NewGuid().ToString())+'.zip')
    try {
        [IO.File]::Copy((Join-Path $Store ($Expected+'.zip')), $local, $false)
        $null = Assert-FileDigest $local $Expected
        # Only extract that verified local copy into its own new directory; never execute an archive helper or use an observed cache digest.
        [IO.Compression.ZipFile]::ExtractToDirectory($local, $Destination)
    } finally { if ([IO.File]::Exists($local)) { [IO.File]::Delete($local) } }
}
function Assert-SignatureEvidence($Facts, [string]$Publisher, [string]$Thumbprint) {
    if ([string]::IsNullOrWhiteSpace($Publisher) -or $Thumbprint -cnotmatch '\A[0-9A-F]{40}\z' -or
        $Facts.Status -cne 'Valid' -or $Facts.Type -cne 'Authenticode' -or $Facts.Publisher -cne $Publisher -or
        $Facts.Thumbprint -cne $Thumbprint -or $Facts.Timestamp -ne $true -or $Facts.VerifyExit -ne 0) {
        throw 'Expected a trusted embedded Authenticode signature, exact publisher and certificate, and a verified timestamp (no warnings)'
    }
}
function Get-VerifiedExecutable([string]$File, [string]$Expected) {
    if (-not [IO.Path]::IsPathRooted($env:APPLY_WINDOWS_SIGNTOOL) -or -not (Test-Path -LiteralPath $env:APPLY_WINDOWS_SIGNTOOL -PathType Leaf)) { throw 'Owner-provisioned SDK SignTool is required' }
    # /pa applies Windows Authenticode policy, /all verifies all signatures, /tw makes a missing timestamp a warning.
    # Nonzero (including SignTool's warning exit code 2) never passes. No key/store enumeration, custom roots or trust overrides.
    & $env:APPLY_WINDOWS_SIGNTOOL verify /pa /all /tw /v $File | Out-Host
    $code = $LASTEXITCODE
    $s = Get-AuthenticodeSignature -LiteralPath $File -ErrorAction Stop
    $facts = @{ Status = [string]$s.Status; Type = [string]$s.SignatureType; Publisher = $s.SignerCertificate.Subject;
        Thumbprint = $s.SignerCertificate.Thumbprint; Timestamp = ($null -ne $s.TimeStamperCertificate); VerifyExit = $code }
    Assert-SignatureEvidence $facts $env:APPLY_WINDOWS_INSTALLER_PUBLISHER $env:APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT
    $digest = if ($PSBoundParameters.ContainsKey('Expected')) { Assert-FileDigest $File $Expected } else { (Get-FileHash -LiteralPath $File -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant() }
    return [pscustomobject]@{ Sha256 = $digest; Publisher = $facts.Publisher; Thumbprint = $facts.Thumbprint }
}
function Assert-CleanFacts($Facts, [ValidateSet('10','11')][string]$OS) {
    if ($Facts.Disposable -ne $true -or $Facts.Network -cne 'no-production' -or $Facts.ImageOS -cne $OS) { throw 'A freshly restored, no-production verification image is required' }
    if ($Facts.ProductType -ne 1 -or $Facts.Build -lt 10240 -or (($Facts.Build -ge 22000) -ne ($OS -eq '11')) -or
        $Facts.Architecture -cne 'AMD64' -or $Facts.Process64 -ne $true -or $Facts.Interactive -ne $true) { throw "Expected interactive Windows $OS client, native x64" }
    # whoami lists deny-only administrator membership too; a filtered UAC admin token is not a standard user.
    if ($Facts.GroupSids -contains 'S-1-5-32-544' -or $Facts.GroupSids -notcontains 'S-1-16-8192') { throw 'A medium-integrity standard user, not an administrator, is required' }
    if (@($Facts.Tools).Count -ne 0 -or $Facts.Cache -ne $false -or $Facts.Existing -ne $false) { throw 'Expected a fresh user without Git, Node/npm, browser cache, companion state or existing installation' }
}
