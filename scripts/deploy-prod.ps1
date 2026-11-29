# Pembungkus PowerShell: menjalankan scripts/deploy-prod.sh di WSL (engine Docker ada di WSL) dengan argumen yang sama.
# Berkas ini IDENTIK di SuperApp, ProActPAL, dan Talent-Mobility (mesin rilis standar; lihat docs/release.md).
#   .\scripts\deploy-prod.ps1 --dry-run
#   .\scripts\deploy-prod.ps1
$repo = (Resolve-Path "$PSScriptRoot\..").Path
$wslRepo = (wsl.exe -d Ubuntu-24.04 -e wslpath -a $repo | Out-String).Trim()
if (-not $wslRepo) { throw 'WSL (Ubuntu-24.04) tidak tersedia.' }
wsl.exe -d Ubuntu-24.04 -u root --cd $wslRepo -e bash scripts/deploy-prod.sh @args
exit $LASTEXITCODE
