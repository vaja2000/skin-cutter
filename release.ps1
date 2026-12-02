# Publishes the version in package.json as a GitHub release; installed apps pick it up automatically.
# Before running: bump "version" in package.json and commit.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$tag = "v$version"
if (git status --porcelain) { throw "Commit your changes first." }
if (-not (git tag --list $tag)) { git tag $tag }
git push origin main
git push origin $tag
$env:GH_TOKEN = [Environment]::GetEnvironmentVariable("GH_TOKEN", "User")
if (-not $env:GH_TOKEN) { throw "GH_TOKEN is not set (setx GH_TOKEN ...)." }
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
# electron-builder sometimes races itself creating the GitHub release ("already_exists");
# a second run then uploads the missing files to the release that now exists
for ($i = 0; $i -lt 3; $i++) {
  npm run release
  Start-Sleep 15
  $names = (Invoke-RestMethod "https://api.github.com/repos/vaja2000/skin-cutter/releases/tags/$tag").assets | ForEach-Object name
  if (($names -contains "latest.yml") -and ($names -contains "Skin-Cutter-Setup-$version.exe")) { "release $tag complete"; break }
}
