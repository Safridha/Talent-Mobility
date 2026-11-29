# Pembungkus PowerShell: menjalankan scripts/rollback-prod.sh di WSL dengan argumen yang sama.
# Berkas ini IDENTIK di SuperApp, ProActPAL, dan Talent-Mobility (mesin rilis standar; lihat docs/release.md).
#   .\scripts\rollback-prod.ps1 v2026.11.27 --dry-run
#   .\scripts\rollback-prod.ps1 v2026.11.27 --yes
$repo = (Resolve-Path "$PSScriptRoot\..").Path
$wslRepo = (wsl.exe -d Ubuntu-24.04 -e wslpath -a $repo | Out-String).Trim()
if (-not $wslRepo) { throw 'WSL (Ubuntu-24.04) tidak tersedia.' }
wsl.exe -d Ubuntu-24.04 -u root --cd $wslRepo -e bash scripts/rollback-prod.sh @args
exit $LASTEXITCODE
