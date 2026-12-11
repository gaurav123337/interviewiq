# Offline evidence fixtures only: never query a signature, certificate store, local identity or registry.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\packaging\windows\release-policy.ps1')
function Reject($Label, [scriptblock]$Check) {
    try { & $Check } catch { return }
    throw "Accepted invalid fixture: $Label"
}
$publisher = 'CN=Inert Fixture'
$thumb = 'A' * 40
$valid = @{ Status = 'Valid'; Type = 'Authenticode'; Publisher = $publisher; Thumbprint = $thumb; Timestamp = $true; VerifyExit = 0 }
Assert-SignatureEvidence $valid $publisher $thumb
foreach ($pair in @(@('Status','NotSigned'), @('Status','HashMismatch'), @('Status','NotTrusted'), @('Type','Catalog'),
    @('Publisher','CN=Other'), @('Thumbprint',('B' * 40)), @('Timestamp',$false), @('VerifyExit',1), @('VerifyExit',2))) {
    $copy = $valid.Clone(); $copy[$pair[0]] = $pair[1]
    Reject "signature $($pair[0]) $($pair[1])" { Assert-SignatureEvidence $copy $publisher $thumb }
}
$file = [IO.Path]::GetTempFileName()
try {
    [IO.File]::WriteAllText($file,'abc',[Text.UTF8Encoding]::new($false))
    $expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    $null = Assert-FileDigest $file $expected
    [IO.File]::AppendAllText($file,'d'); Reject 'changed bytes' { $null = Assert-FileDigest $file $expected }
    Reject 'missing digest' { $null = Assert-FileDigest $file '' }
} finally { Remove-Item -LiteralPath $file }
$clean = @{ ProductType = 1; Build = 19045; Architecture = 'AMD64'; Process64 = $true; Interactive = $true;
    GroupSids = @('S-1-5-32-545','S-1-16-8192'); Tools = @(); Cache = $false; Existing = $false;
    Disposable = $true; Network = 'no-production'; ImageOS = '10' }
Assert-CleanFacts $clean '10'
$eleven = $clean.Clone(); $eleven.Build = 22631; $eleven.ImageOS = '11'; Assert-CleanFacts $eleven '11'
foreach ($pair in @(@('ProductType',3), @('Build',22631), @('Architecture','ARM64'), @('Process64',$false),
    @('Interactive',$false), @('GroupSids',@('S-1-5-32-544','S-1-16-8192')), @('GroupSids',@('S-1-16-12288')),
    @('Tools',@('git.exe')), @('Tools',@('node.exe')), @('Cache',$true), @('Existing',$true),
    @('Disposable',$false), @('Network','unrestricted'), @('ImageOS','11'))) {
    $copy = $clean.Clone(); $copy[$pair[0]] = $pair[1]
    Reject "clean machine $($pair[0])" { Assert-CleanFacts $copy '10' }
}
'Passed signature, digest, timestamp and clean standard-user policy fixtures.'

# Only inert bytes; no SMB, installers, credential stores or browser processes.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$tmp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
try {
    $src = Join-Path $tmp 'original'; $store = Join-Path $tmp 'store'; $work = Join-Path $tmp 'work'
    $null = New-Item -ItemType Directory -Path $src,$store,$work
    [IO.File]::WriteAllText((Join-Path $src 'fixture.txt'),'reviewed')
    $zip = Join-Path $tmp 'fixture.zip'; [IO.Compression.ZipFile]::CreateFromDirectory($src,$zip)
    $hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant(); $blob = Join-Path $store ($hash+'.zip'); [IO.File]::Copy($zip,$blob)
    $good = Join-Path $work 'good'; Expand-ReviewedArchive $store $hash $good
    if ([IO.File]::ReadAllText((Join-Path $good 'fixture.txt')) -cne 'reviewed') { throw 'Approved archive did not round-trip' }
    [IO.File]::AppendAllText($blob,'changed')
    $bad = Join-Path $work 'bad'; Reject 'altered reviewed archive' { Expand-ReviewedArchive $store $hash $bad }
    if (Test-Path $bad) { throw 'Altered bytes reached extraction' }
    Reject 'no approved archive hash' { Expand-ReviewedArchive $store '' $bad }

    # Exercise the actual six-part release layout. Files called .exe here are plain text and never run.
    . (Join-Path $PSScriptRoot '..\..\packaging\windows\stage-reviewed-inputs.ps1')
    $pins = @{}; $names = @('runtime','modules','chromium','chromium-headless-shell','ffmpeg','winldd')
    foreach ($name in $names) {
        $part = Join-Path $tmp ('part-'+$name); $null = New-Item -ItemType Directory -Path $part
        [IO.File]::WriteAllText((Join-Path $part 'fixture.txt'),$name)
        if ($name -eq 'runtime') { foreach ($f in @('node.exe','LICENSE')) { [IO.File]::WriteAllText((Join-Path $part $f),'inert') } }
        if ($name -eq 'modules') {
            $m = Join-Path $part 'playwright-core'; $null = New-Item -ItemType Directory -Path $m
            $items = @($names[2..5] | ForEach-Object { @{name=$_;revision='17'} }); $items[0].revisionOverrides = @{win64='19'}
            [IO.File]::WriteAllText((Join-Path $m 'browsers.json'),(@{browsers=$items} | ConvertTo-Json -Depth 5))
        }
        $archive = Join-Path $tmp ($name+'.zip'); [IO.Compression.ZipFile]::CreateFromDirectory($part,$archive)
        $pins[$name]=(Get-FileHash $archive -Algorithm SHA256).Hash.ToLowerInvariant()
        [IO.File]::Copy($archive,(Join-Path $store ($pins[$name]+'.zip')))
    }
    $payload = Join-Path $tmp 'payload'; $null = New-Item -ItemType Directory -Path $payload
    Expand-ReviewedDependencies $store ([pscustomobject]$pins) $payload
    foreach ($item in @(@('browsers/chromium-19','chromium'),@('browsers/chromium_headless_shell-17','chromium-headless-shell'),@('browsers/ffmpeg-17','ffmpeg'),@('browsers/winldd-17','winldd'),@('runtime','runtime'),@('node_modules','modules'))) {
        if ([IO.File]::ReadAllText((Join-Path $payload ($item[0]+'/fixture.txt'))) -cne $item[1]) { throw 'Wrong approved component in staging' }
    }
    [IO.File]::AppendAllText((Join-Path $store ($pins.winldd+'.zip')),'altered')
    $other = Join-Path $tmp 'second'; $null = New-Item -ItemType Directory -Path $other
    Reject 'changed final component' { Expand-ReviewedDependencies $store ([pscustomobject]$pins) $other }
    if (Test-Path (Join-Path $other 'browsers/winldd-17')) { throw 'Changed browser helper reached payload' }
} finally { if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force } }
'Passed inert reviewed-archive and complete dependency staging fixtures.'
