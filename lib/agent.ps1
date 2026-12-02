# Long-running helper started by server.js: compiles skycut.cs once and then answers one command
# per line on stdin, so arrow buttons react at once (no PowerShell start-up per command).
#   STATUS | RESET | SEND <file> | JOG <1..4> | STOP
# Every answer is one line: "OK <text>" or "ERR <message>".
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition ([System.IO.File]::ReadAllText((Join-Path $PSScriptRoot "skycut.cs")))
[Console]::Out.WriteLine("OK ready")
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  try {
    if ($line -eq "STATUS") { $out = if ([SkyCut]::Find()) { "found" } else { "missing" } }
    elseif ($line -eq "RESET") { [SkyCut]::Reset(); $out = "reset" }
    elseif ($line -match '^JOG ([1-4])$') { [SkyCut]::JogStart([int]$Matches[1]); $out = "jog" }
    elseif ($line -eq "STOP") { [SkyCut]::JogStop(); $out = "stop" }
    elseif ($line -match '^SEND (.+)$') { $out = "sent " + [SkyCut]::Send([System.IO.File]::ReadAllBytes($Matches[1])) }
    else { throw "unknown_command" }
    [Console]::Out.WriteLine("OK $out")
  } catch {
    [Console]::Out.WriteLine("ERR " + ($_.Exception.Message -replace "[\r\n]+", " "))
  }
  [Console]::Out.Flush()
}
