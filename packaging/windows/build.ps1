<#
  Builds the Windows installer for Audio Central.

    powershell -ExecutionPolicy Bypass -File packaging\windows\build.ps1

  Puts together dist\windows\Audio Central\ (the layout installed in Program Files):
    Audio Central.exe        the tray app (compiled here from tray\AudioCentral.cs)
    node\node.exe            Node.js, downloaded from nodejs.org and checked
    app\                     the server, web pages and node_modules
    app\ffmpeg\              ffmpeg, ffplay and ffprobe, with their licence
    licenses\                third-party licences
  then, if Inno Setup 6 is installed, makes dist\windows\AudioCentral-Setup-<version>.exe.

  Options:
    -Version <x.y.z>      the version to build (default: package.json's). A release
                          build from a tag passes the tag's version.
    -FfmpegDir <folder>   use the ffmpeg.exe, ffplay.exe and ffprobe.exe in this folder
                          instead of downloading the pinned build below. It must be a
                          GPL build with libcdio (CD ripping); its LICENSE and README
                          are copied if found one level up.
    -NodeVersion <x.y.z>  the Node.js to bundle (default below)
    -SkipInstaller        stop after putting the folder together

  Everything downloaded is checked: Node.js against nodejs.org's published checksums,
  ffmpeg against the checksum pinned below (Gyan's versioned "full shared" build: the
  smallest that includes libcdio). To move to a newer ffmpeg, change the version and
  the checksum together (GitHub shows each file's SHA-256 on the release page).
#>
param(
  [string]$Version = '',
  [string]$FfmpegDir = '',
  [string]$NodeVersion = '26.13.1',
  [string]$FfmpegVersion = '9.1',
  [string]$FfmpegSha256 = 'd010a19b78d5eae62dca8d4c7f195acd56dae8ed6fb85f72821edd9437da2898',
  [switch]$SkipInstaller
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is much faster without it

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$package = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = if ($Version) { $Version } else { $package.version }
$dist = Join-Path $root 'dist\windows'
$stage = Join-Path $dist 'Audio Central'
$downloads = Join-Path $root 'dist\downloads'

function Step($text) { Write-Host "==> $text" -ForegroundColor Cyan }

Step "Audio Central $version"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage, $downloads | Out-Null
New-Item -ItemType Directory -Force (Join-Path $stage 'licenses') | Out-Null

# ---- The app ----
Step 'Copying the app'
$app = Join-Path $stage 'app'
New-Item -ItemType Directory -Force $app | Out-Null
Get-ChildItem $root -File -Filter *.js | Copy-Item -Destination $app
foreach ($file in 'package.json', 'package-lock.json', 'README.md', 'CHANGELOG.md', 'LICENSE') {
  Copy-Item (Join-Path $root $file) $app
}
# Audio Central's own licence (GPL 3 or later), shown by the installer too.
Copy-Item (Join-Path $root 'LICENSE') (Join-Path $stage 'LICENSE.txt')
Copy-Item (Join-Path $root 'public') $app -Recurse
# Only what the server needs to run (there are no dev dependencies to leave out yet).
Copy-Item (Join-Path $root 'node_modules') $app -Recurse

# ---- Node.js ----
Step "Node.js $NodeVersion"
$nodeZipName = "node-v$NodeVersion-win-x64.zip"
$nodeZip = Join-Path $downloads $nodeZipName
$nodeBase = "https://nodejs.org/dist/v$NodeVersion"
if (-not (Test-Path $nodeZip)) {
  Invoke-WebRequest "$nodeBase/$nodeZipName" -OutFile "$nodeZip.part"
  Move-Item "$nodeZip.part" $nodeZip
}
# Check it against the checksums Node.js publishes.
$sums = (Invoke-WebRequest "$nodeBase/SHASUMS256.txt" -UseBasicParsing).Content
$expected = ($sums -split "`n" | Where-Object { $_ -match "\s$([regex]::Escape($nodeZipName))$" }) -replace '\s.*$', ''
$actual = (Get-FileHash $nodeZip -Algorithm SHA256).Hash.ToLower()
if (-not $expected -or $actual -ne $expected.Trim()) {
  Remove-Item $nodeZip
  throw "$nodeZipName doesn't match the published checksum; deleted it, try again"
}
$nodeUnpacked = Join-Path $downloads "node-v$NodeVersion-win-x64"
if (-not (Test-Path $nodeUnpacked)) { Expand-Archive $nodeZip -DestinationPath $downloads }
New-Item -ItemType Directory -Force (Join-Path $stage 'node') | Out-Null
Copy-Item (Join-Path $nodeUnpacked 'node.exe') (Join-Path $stage 'node')
Copy-Item (Join-Path $nodeUnpacked 'LICENSE') (Join-Path $stage 'licenses\Node.js LICENSE.txt')

# ---- ffmpeg ----
Step 'ffmpeg'
if (-not $FfmpegDir) {
  $ffmpegName = "ffmpeg-$FfmpegVersion-full_build-shared"
  $ffmpegZip = Join-Path $downloads "$ffmpegName.zip"
  if (-not (Test-Path $ffmpegZip)) {
    Invoke-WebRequest "https://github.com/GyanD/codexffmpeg/releases/download/$FfmpegVersion/$ffmpegName.zip" -OutFile "$ffmpegZip.part"
    Move-Item "$ffmpegZip.part" $ffmpegZip
  }
  if ((Get-FileHash $ffmpegZip -Algorithm SHA256).Hash.ToLower() -ne $FfmpegSha256) {
    Remove-Item $ffmpegZip
    throw "$ffmpegName.zip doesn't match the pinned checksum; deleted it, try again"
  }
  $ffmpegUnpacked = Join-Path $downloads $ffmpegName
  if (-not (Test-Path $ffmpegUnpacked)) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($ffmpegZip, $downloads)
  }
  $FfmpegDir = Join-Path $ffmpegUnpacked 'bin'
}
$ffmpegOut = Join-Path $app 'ffmpeg'
New-Item -ItemType Directory -Force $ffmpegOut | Out-Null
foreach ($exe in 'ffmpeg.exe', 'ffplay.exe', 'ffprobe.exe') {
  $source = Join-Path $FfmpegDir $exe
  if (-not (Test-Path $source)) { throw "$exe isn't in $FfmpegDir" }
  Copy-Item $source $ffmpegOut
}
# Shared builds keep most of ffmpeg in DLLs next to the programs.
Get-ChildItem $FfmpegDir -Filter *.dll | Copy-Item -Destination $ffmpegOut
$ffmpegExe = Join-Path $ffmpegOut 'ffmpeg.exe'
$devices = & $ffmpegExe -hide_banner -devices 2>&1 | Out-String
if ($devices -notmatch 'libcdio') { throw "This ffmpeg can't read CDs (no libcdio); use a GPL build that has it" }
$versionLine = (& $ffmpegExe -hide_banner -version 2>&1 | Select-Object -First 1)
# Its licence, and where its source is (the GPL asks for both to go with it).
$ffmpegHome = Split-Path $FfmpegDir
foreach ($doc in 'LICENSE', 'README.txt') {
  $docPath = Join-Path $ffmpegHome $doc
  if (Test-Path $docPath) { Copy-Item $docPath (Join-Path $stage "licenses\ffmpeg $doc") }
}
$ffmpegMB = [math]::Round(((Get-ChildItem $ffmpegOut | Measure-Object Length -Sum).Sum / 1MB))
Write-Host "    $versionLine ($ffmpegMB MB)"
@"
Audio Central includes ffmpeg, ffplay and ffprobe, unchanged, run as separate programs.

    $versionLine

ffmpeg is free software licensed under the GNU General Public License (version 3 for
this build); see "ffmpeg LICENSE.txt". Its source code is at https://ffmpeg.org/download.html
(the release matching the version above), and the build's own notes, with the
libraries it includes and where to get them, are in "ffmpeg README.txt".
A copy of the exact source can also be asked for from the Audio Central project:
https://github.com/tomlingo/audio-central/issues
"@ | Set-Content (Join-Path $stage 'licenses\ffmpeg NOTICE.txt') -Encoding utf8

# ---- The tray app and its icon ----
Step 'The tray app'
Add-Type -AssemblyName System.Drawing
$iconPath = Join-Path $dist 'audio-central.ico'
# An .ico holding PNGs at the sizes Windows asks for, made from the app's 512px icon.
$source = [System.Drawing.Image]::FromFile((Join-Path $root 'public\icons\icon-512.png'))
$images = foreach ($size in 16, 20, 24, 32, 40, 48, 64, 256) {
  $bitmap = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bitmap)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.DrawImage($source, 0, 0, $size, $size)
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bitmap.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bitmap.Dispose()
  [pscustomobject]@{ Size = $size; Bytes = $ms.ToArray() }
}
$source.Dispose()
$out = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $out
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$images.Count)
$offset = 6 + 16 * $images.Count
foreach ($img in $images) {
  $dim = if ($img.Size -ge 256) { 0 } else { $img.Size }
  $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32)
  $w.Write([uint32]$img.Bytes.Length); $w.Write([uint32]$offset)
  $offset += $img.Bytes.Length
}
foreach ($img in $images) { $w.Write($img.Bytes) }
$w.Flush()
[System.IO.File]::WriteAllBytes($iconPath, $out.ToArray())

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "The C# compiler that comes with Windows isn't at $csc" }
$trayExe = Join-Path $stage 'Audio Central.exe'
& $csc /nologo /target:winexe /optimize+ "/out:$trayExe" "/win32icon:$iconPath" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll (Join-Path $PSScriptRoot 'tray\AudioCentral.cs')
if ($LASTEXITCODE -ne 0) { throw 'The tray app failed to compile' }

$totalMB = [math]::Round(((Get-ChildItem $stage -Recurse -File | Measure-Object Length -Sum).Sum / 1MB))
Write-Host "    $stage ($totalMB MB)"

# ---- The installer ----
if ($SkipInstaller) { return }
Step 'The installer'
$iscc = @(
  (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
  (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) {
  Write-Warning 'Inno Setup 6 is not installed, so no installer was made (winget install JRSoftware.InnoSetup).'
  return
}
& $iscc /Q "/DAppVersion=$version" "/DStageDir=$stage" "/DOutputDir=$dist" "/DIconFile=$iconPath" `
  (Join-Path $PSScriptRoot 'installer.iss')
if ($LASTEXITCODE -ne 0) { throw 'Inno Setup failed' }
Write-Host "    $(Join-Path $dist "AudioCentral-Setup-$version.exe")"
