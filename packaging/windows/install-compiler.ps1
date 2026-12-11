# Inno's compiler installer is pinned by content, not just by its release URL. Shared by both build lanes.
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:RUNNER_TEMP 'iq-inno-6.7.4'
$null = New-Item -ItemType Directory -Path $dir -ErrorAction Stop
$file = Join-Path $dir 'innosetup-6.7.4.exe'
& node (Join-Path $PSScriptRoot 'release-https.mjs') compiler $file
if ($LASTEXITCODE -ne 0) { throw 'Pinned compiler download failed' }
$expected = 'a549929319f9120716677c685535ca4671e4b937b5fdc87e2585f32d8eb30e8c'
if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) { throw 'Inno Setup compiler digest mismatch' }
$target = Join-Path $dir 'compiler'
$result = Start-Process -FilePath $file -ArgumentList "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CURRENTUSER /NOICONS /DIR=`"$target`"" -Wait -PassThru
$iscc = Join-Path $target 'ISCC.exe'
if ($result.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $iscc -PathType Leaf)) { throw 'Inno Setup compiler install failed' }
"INTERVIEWIQ_ISCC=$iscc" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append
