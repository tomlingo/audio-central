<#
  Builds the Windows installer for Audio Central.

    powershell -ExecutionPolicy Bypass -File packaging\windows\build.ps1

  Puts together dist\windows\Audio Central\ (the layout installed in Program Files):
    Audio Central.exe        the server and its icon by the clock, with .NET included
                             (published from server\AudioCentral.Server)
    public\                  the web pages
    ffmpeg\                  a small ffmpeg, for AAC rips only, with its licence
    licenses\                third-party licences
  then, if Inno Setup 6 is installed, makes dist\windows\AudioCentral-Setup-<version>.exe.

  Options:
    -Version <x.y.z>      the version to build (default: the <Version> in
                          server\AudioCentral.Server\AudioCentral.Server.csproj). A release
                          build from a tag passes the tag's version.
    -FfmpegDir <folder>   where the small ffmpeg is (default: dist\ffmpeg-aac)
    -SkipInstaller        stop after putting the folder together

  Needs the .NET 10 SDK, and the small ffmpeg made by packaging\ffmpeg\build.sh. It's
  built on GitHub: the release workflow makes it itself; for a build here, run the
  ffmpeg workflow (Actions > ffmpeg > Run workflow) and unzip its "ffmpeg-aac" artifact
  into dist\ffmpeg-aac.
#>
param(
  [string]$Version = '',
  [string]$FfmpegDir = '',
  [switch]$SkipInstaller
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is much faster without it

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$project = [xml](Get-Content (Join-Path $root 'server\AudioCentral.Server\AudioCentral.Server.csproj') -Raw)
$version = if ($Version) { $Version } else { "$($project.Project.PropertyGroup.Version)".Trim() }
$dist = Join-Path $root 'dist\windows'
$stage = Join-Path $dist 'Audio Central'

function Step($text) { Write-Host "==> $text" -ForegroundColor Cyan }

Step "Audio Central $version"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage | Out-Null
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
# Only for AAC rips: the small LGPL build from packaging\ffmpeg\build.sh.
Step 'ffmpeg'
if (-not $FfmpegDir) { $FfmpegDir = Join-Path $root 'dist\ffmpeg-aac' }
$source = Join-Path $FfmpegDir 'ffmpeg.exe'
if (-not (Test-Path $source)) {
  throw "ffmpeg.exe isn't in $FfmpegDir. Run the ffmpeg workflow on GitHub (Actions > ffmpeg > Run workflow) and unzip its ffmpeg-aac artifact there, or pass -FfmpegDir."
}
foreach ($doc in 'COPYING.LGPLv2.1', 'BUILD.txt') {
  if (-not (Test-Path (Join-Path $FfmpegDir $doc))) { throw "$doc isn't in ${FfmpegDir}: use the build from packaging\ffmpeg\build.sh" }
}
$ffmpegOut = Join-Path $stage 'ffmpeg'
New-Item -ItemType Directory -Force $ffmpegOut | Out-Null
Copy-Item $source $ffmpegOut
$ffmpegExe = Join-Path $ffmpegOut 'ffmpeg.exe'

# It must be the LGPL build, and must make an AAC rip: a second of silence, from a pipe
# as the ripper sends it.
$about = (& $ffmpegExe -hide_banner -version 2>&1) -join "`n"
if ($about -match '--enable-gpl') { throw 'This ffmpeg is a GPL build; the installer takes the LGPL one from packaging\ffmpeg\build.sh' }
$versionLine = ($about -split "`n")[0]
$trial = Join-Path ([System.IO.Path]::GetTempPath()) "audio-central-aac-$PID.m4a"
$info = New-Object System.Diagnostics.ProcessStartInfo $ffmpegExe
$info.Arguments = "-hide_banner -loglevel error -y -f s16le -ar 44100 -ac 2 -i pipe:0 -c:a aac -b:a 256k -f ipod `"$trial`""
$info.UseShellExecute = $false
$info.RedirectStandardInput = $true
$info.RedirectStandardError = $true
# Windows PowerShell starts the pipe with a byte order mark unless the encoding has none.
$inputEncoding = [Console]::InputEncoding
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
try { $run = [System.Diagnostics.Process]::Start($info) } finally { [Console]::InputEncoding = $inputEncoding }
$errors = $run.StandardError.ReadToEndAsync()
$silence = New-Object byte[] (44100 * 4)
$run.StandardInput.BaseStream.Write($silence, 0, $silence.Length)
$run.StandardInput.Close()
$run.WaitForExit()
$made = (Test-Path $trial) -and (Get-Item $trial).Length -gt 0
Remove-Item $trial -ErrorAction SilentlyContinue
if ($run.ExitCode -ne 0 -or -not $made) { throw "This ffmpeg can't make an AAC rip: $($errors.Result)" }

# Its licence, and what it was built from (the LGPL asks for both to go with it).
Copy-Item (Join-Path $FfmpegDir 'COPYING.LGPLv2.1') (Join-Path $stage 'licenses\ffmpeg LICENSE.txt')
Copy-Item (Join-Path $FfmpegDir 'BUILD.txt') (Join-Path $stage 'licenses\ffmpeg BUILD.txt')
$ffmpegMB = [math]::Round((Get-Item $ffmpegExe).Length / 1MB, 1)
Write-Host "    $versionLine ($ffmpegMB MB)"
@"
Audio Central includes ffmpeg, unchanged, run as a separate program, to encode AAC
when ripping CDs.

    $versionLine

ffmpeg is free software licensed under the GNU Lesser General Public License 2.1 or
later; see "ffmpeg LICENSE.txt". "ffmpeg BUILD.txt" says which source it was built
from (with a link to it) and how. A copy of the exact source can also be asked for
from the Audio Central project: https://github.com/tomlingo/audio-central/issues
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
