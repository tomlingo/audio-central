<#
  Prints the release notes for a version, taken from CHANGELOG.md.

    powershell -File packaging\release-notes.ps1 0.7.0 [installer.exe]

  A release (0.7.0) must have its own section in the changelog. A pre-release
  (0.7.0-rc.1) uses the Unreleased section, as that's what it's testing. With an
  installer, its SHA-256 is added so people can check their download.
#>
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [string]$Installer = ''
)

$ErrorActionPreference = 'Stop'
# Otherwise characters like an ellipsis are lost on the way out.
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false

# The text under a "## [name]" heading, up to the next one (or the link list).
function Get-Section([string[]]$lines, [string]$name) {
  $start = -1
  for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i].StartsWith("## [$name]")) { $start = $i; break }
  }
  if ($start -lt 0) { return $null }
  $body = @()
  for ($i = $start + 1; $i -lt $lines.Count; $i++) {
    if ($lines[$i].StartsWith('## [') -or $lines[$i] -match '^\[[^\]]+\]: ') { break }
    $body += $lines[$i]
  }
  return ($body -join "`n").Trim()
}

$lines = Get-Content (Join-Path $PSScriptRoot '..\CHANGELOG.md') -Encoding UTF8
$prerelease = $Version.Contains('-')
$notes = Get-Section $lines $(if ($prerelease) { 'Unreleased' } else { $Version })
if ($null -eq $notes -or (-not $prerelease -and -not $notes)) {
  [Console]::Error.WriteLine("CHANGELOG.md has no section for $(if ($prerelease) { 'Unreleased' } else { $Version })")
  exit 1
}
if ($prerelease) {
  $notes = "A pre-release for testing, not for everyday use.`n`n$(if ($notes) { $notes } else { 'No changes listed yet.' })"
}
if ($Installer) {
  $hash = (Get-FileHash $Installer -Algorithm SHA256).Hash.ToLower()
  $notes += "`n`n**$(Split-Path $Installer -Leaf)** SHA-256: ``$hash``"
}
$notes
