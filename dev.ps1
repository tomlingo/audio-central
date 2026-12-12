<#
  Runs a test copy of Audio Central, and builds and restarts it when the server's code
  is saved. Web app changes (public\) only need a page reload. Ctrl+C stops it.

    powershell -ExecutionPolicy Bypass -File dev.ps1 [-Port 3001] [-Music <folder>]

  It never touches your own playlists, favourites or settings: everything is kept in
  %TEMP%\audio-central-dev. It's silent, has no icon by the clock and leaves the CD
  drive alone. The music is a few made-up songs, unless -Music says otherwise. Edit
  album and Change cover write to that folder, so point it at a copy of real music.
#>
param(
  [int]$Port = 3001,
  [string]$Music = ''
)

$ErrorActionPreference = 'Stop'

$project = Join-Path $PSScriptRoot 'server\AudioCentral.Server'
$exe = Join-Path $project 'bin\Debug\net10.0-windows10.0.19041.0\AudioCentral.exe'
$devHome = Join-Path $env:TEMP 'audio-central-dev'

# Two short albums with covers, made once with ffmpeg.
function New-TestMusic([string]$folder) {
  if (Test-Path $folder) { return }
  New-Item -ItemType Directory $folder | Out-Null
  if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    Write-Host "ffmpeg isn't on the PATH, so there are no test songs. Put some in $folder." -ForegroundColor Yellow
    return
  }
  $pitch = 220
  foreach ($album in @(@('First Album', 'teal'), @('Second Album', 'orange'))) {
    $dir = Join-Path $folder "Test Artist - $($album[0])"
    New-Item -ItemType Directory $dir | Out-Null
    & ffmpeg -loglevel error -f lavfi -i "color=$($album[1]):size=500x500" -frames:v 1 (Join-Path $dir 'cover.jpg')
    foreach ($n in 1..3) {
      $pitch += 40
      & ffmpeg -loglevel error -f lavfi -i "sine=frequency=${pitch}:duration=40" `
        -metadata "title=Song $n" -metadata 'artist=Test Artist' -metadata "album=$($album[0])" -metadata "track=$n" `
        (Join-Path $dir "0$n Song $n.flac")
    }
  }
}

# The server's source files and when each was saved, as one text to compare.
function Get-SourceState {
  $files = Get-ChildItem $project -Recurse -File -Include *.cs, *.csproj -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch '\\(bin|obj)\\' }
  return ($files | ForEach-Object { "$($_.FullName)|$($_.LastWriteTimeUtc.Ticks)" }) -join "`n"
}

# The settings go to the server only, so they don't stay behind in this window.
function Start-Server {
  $info = New-Object System.Diagnostics.ProcessStartInfo $exe
  $info.UseShellExecute = $false
  foreach ($name in 'DATA_DIR', 'CACHE_DIR', 'SETTINGS_FILE', 'AUDIO_CENTRAL_PUBLIC') { $info.EnvironmentVariables.Remove($name) }
  $info.EnvironmentVariables['PORT'] = "$Port"
  $info.EnvironmentVariables['AUDIO_CENTRAL_HOME'] = $devHome
  $info.EnvironmentVariables['MUSIC_DIR'] = $Music
  $info.EnvironmentVariables['CD_RIPPING'] = 'off'
  $info.EnvironmentVariables['HOST_PLAYBACK'] = 'silent'
  $info.EnvironmentVariables['TRAY'] = 'off'
  $info.EnvironmentVariables['UPDATES'] = 'off'
  return [System.Diagnostics.Process]::Start($info)
}

function Stop-Server($server) {
  if ($server -and -not $server.HasExited) {
    $server.Kill()
    $server.WaitForExit()
  }
}

if ($Music) {
  $Music = (Resolve-Path -LiteralPath $Music).ProviderPath
} else {
  $Music = Join-Path $devHome 'music'
  New-TestMusic $Music
}

$server = $null
try {
  while ($true) {
    # Read before building, so a file saved during the build counts as a change.
    $state = Get-SourceState
    # The running program's file can't be replaced, so it stops first.
    Stop-Server $server
    $server = $null
    $clock = [System.Diagnostics.Stopwatch]::StartNew()
    & dotnet build $project -v quiet -nologo
    if ($LASTEXITCODE -eq 0) {
      $server = Start-Server
      Write-Host ("Built in {0:n1} s. Waiting for changes; Ctrl+C stops." -f $clock.Elapsed.TotalSeconds) -ForegroundColor Green
    } else {
      Write-Host 'The build failed. Fix it and save to try again.' -ForegroundColor Red
    }

    $told = $false
    while ((Get-SourceState) -eq $state) {
      if ($server -and $server.HasExited -and -not $told) {
        Write-Host 'The server stopped. Save a file to start it again.' -ForegroundColor Yellow
        $told = $true
      }
      Start-Sleep -Milliseconds 250
    }
    # Several files saved together are one change.
    do {
      $settled = Get-SourceState
      Start-Sleep -Milliseconds 150
    } while ((Get-SourceState) -ne $settled)
    Write-Host 'Changed; building again.' -ForegroundColor Cyan
  }
} finally {
  Stop-Server $server
}
