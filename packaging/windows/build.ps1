<#
  Builds the Windows installer for Audio Central.

    powershell -ExecutionPolicy Bypass -File packaging\windows\build.ps1

  Puts together dist\windows\Audio Central\ (the layout installed in Program Files):
    Audio Central.exe        the server and its icon by the clock, with .NET included
                             (published from server\AudioCentral.Server)
    public\                  the web pages
    ffmpeg\                  ffmpeg, with its licence
    licenses\                third-party licences
  then, if Inno Setup 6 is installed, makes dist\windows\AudioCentral-Setup-<version>.exe.

  Options:
    -Version <x.y.z>      the version to build (default: the <Version> in
                          server\AudioCentral.Server\AudioCentral.Server.csproj). A release
                          build from a tag passes the tag's version.
    -FfmpegDir <folder>   use the ffmpeg.exe (and any DLLs) in this folder instead of
                          downloading the pinned build below; its LICENSE and README
                          are copied if found one level up.
    -SkipInstaller        stop after putting the folder together

  Needs the .NET 10 SDK. ffmpeg is checked against the checksum pinned below (Gyan's
  versioned "full shared" build). To move to a newer ffmpeg, change the version and
  the checksum together (GitHub shows each file's SHA-256 on the release page).
#>
param(
  [string]$Version = '',
  [string]$FfmpegDir = '',
  [string]$FfmpegVersion = '9.1',
  [string]$FfmpegSha256 = 'd010a19b78d5eae62dca8d4c7f195acd56dae8ed6fb85f72821edd9437da2898',
  [switch]$SkipInstaller
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is much faster without it

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$project = [xml](Get-Content (Join-Path $root 'server\AudioCentral.Server\AudioCentral.Server.csproj') -Raw)
$version = if ($Version) { $Version } else { "$($project.Project.PropertyGroup.Version)".Trim() }
$dist = Join-Path $root 'dist\windows'
$stage = Join-Path $dist 'Audio Central'
$downloads = Join-Path $root 'dist\downloads'

function Step($text) { Write-Host "==> $text" -ForegroundColor Cyan }

Step "Audio Central $version"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage, $downloads | Out-Null
New-Item -ItemType Directory -Force (Join-Path $stage 'licenses') | Out-Null

# ---- The program's icon ----
Step 'The icon'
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

# ---- The program ----
Step 'The program'
# Self-contained: .NET comes with it, so nothing else needs installing.
& dotnet publish (Join-Path $root 'server\AudioCentral.Server') -c Release -r win-x64 --self-contained true `
  -o $stage "-p:Version=$version" "-p:ApplicationIcon=$iconPath" -p:DebugType=none --nologo
if ($LASTEXITCODE -ne 0) { throw 'The program failed to build' }
# The name people know it by (Start with Windows and the Start menu use it too).
Move-Item (Join-Path $stage 'AudioCentral.exe') (Join-Path $stage 'Audio Central.exe')
Copy-Item (Join-Path $root 'public') $stage -Recurse
foreach ($file in 'README.md', 'CHANGELOG.md') { Copy-Item (Join-Path $root $file) $stage }
# Audio Central's own licence (GPL 3 or later), shown by the installer too.
Copy-Item (Join-Path $root 'LICENSE') (Join-Path $stage 'LICENSE.txt')
@"
Audio Central includes these, each under its own licence:

  .NET (the runtime, ASP.NET Core and Windows Forms), MIT licence:
    https://github.com/dotnet/runtime/blob/main/LICENSE.TXT
  NAudio (NAudio.Core.dll, NAudio.Wasapi.dll), MIT licence:
    https://github.com/naudio/NAudio/blob/master/license.txt
  TagLib# (TagLibSharp.dll), GNU Lesser General Public License 2.1; it's an unchanged
  separate library, which can be replaced with another build of the same version:
    https://github.com/mono/taglib-sharp
"@ | Set-Content (Join-Path $stage 'licenses\NOTICE.txt') -Encoding utf8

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
$ffmpegOut = Join-Path $stage 'ffmpeg'
New-Item -ItemType Directory -Force $ffmpegOut | Out-Null
$source = Join-Path $FfmpegDir 'ffmpeg.exe'
if (-not (Test-Path $source)) { throw "ffmpeg.exe isn't in $FfmpegDir" }
Copy-Item $source $ffmpegOut
# Shared builds keep most of ffmpeg in DLLs next to the programs.
Get-ChildItem $FfmpegDir -Filter *.dll | Copy-Item -Destination $ffmpegOut
$ffmpegExe = Join-Path $ffmpegOut 'ffmpeg.exe'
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
Audio Central includes ffmpeg, unchanged, run as a separate program.

    $versionLine

ffmpeg is free software licensed under the GNU General Public License (version 3 for
this build); see "ffmpeg LICENSE.txt". Its source code is at https://ffmpeg.org/download.html
(the release matching the version above), and the build's own notes, with the
libraries it includes and where to get them, are in "ffmpeg README.txt".
A copy of the exact source can also be asked for from the Audio Central project:
https://github.com/tomlingo/audio-central/issues
"@ | Set-Content (Join-Path $stage 'licenses\ffmpeg NOTICE.txt') -Encoding utf8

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
