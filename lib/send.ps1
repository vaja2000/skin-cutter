# Command-line access to the cutter (the app uses agent.ps1, which keeps running).
#   -Status              prints "found" or "missing"
#   -Path <file>         resets the cutter, then sends the file's bytes
#   -Reset               only the reset ("BAUD1;" x5, as the Daqin app's Reset button)
#   -Jog <1..4> -Ms <n>  moves like the Daqin "Cutter Panel" arrows for <n> ms
param([string]$Path, [switch]$Status, [switch]$Reset, [int]$Jog = 0, [int]$Ms = 200)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition ([System.IO.File]::ReadAllText((Join-Path $PSScriptRoot "skycut.cs")))

if ($Jog -ge 1 -and $Jog -le 4) {
  [SkyCut]::Jog($Jog, $Ms)
  "jog $Jog $Ms"
  exit 0
}
if ($Reset) {
  [SkyCut]::Reset()
  "reset"
  exit 0
}
if ($Status) {
  if ([SkyCut]::Find()) { "found" } else { "missing" }
  exit 0
}
if (-not $Path) { throw "Path is required" }
$bytes = [System.IO.File]::ReadAllBytes($Path)
"sent " + [SkyCut]::Send($bytes)
