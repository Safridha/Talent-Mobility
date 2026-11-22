# Fungsi bersama untuk skrip staging (di-dot-source oleh deploy-staging.ps1, staging-refresh.ps1, staging-test.ps1).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location $root
$envFile = Join-Path $root '.env.staging'
$prodDb = 'talent-mobility-db-1'
$stagingDb = 'talent-mobility-staging-db-1'
$publicUrl = 'https://emtopro-staging.4connectivity.my.id'

# Staging permanen: ikut jaringan tunnel agar bisa dijangkau lewat hostname publik.
$compose = @('compose', '-f', 'compose.staging.yaml', '-f', 'compose.staging.tunnel.yaml', '--env-file', '.env.staging')
# Tumpukan tes: proyek terpisah, tanpa jaringan tunnel, port 8011, DB sendiri (tidak menyentuh salinan produksi).
$testProject = 'talent-mobility-staging-test'
$composeTest = @('compose', '-p', $testProject, '-f', 'compose.staging.yaml', '--env-file', '.env.staging')

# --- Mesin Docker --------------------------------------------------------------------------------
# Otomatis memilih: Docker di Windows (Docker Desktop) bila tersambung, kalau tidak engine di dalam WSL.
# Paksa dengan STAGING_DOCKER=windows|wsl; ganti distro WSL dengan STAGING_WSL_DISTRO (bawaan Ubuntu-24.04).
$wslDistro = if ($env:STAGING_WSL_DISTRO) { $env:STAGING_WSL_DISTRO } else { 'Ubuntu-24.04' }

function Test-DockerWindows {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & docker version --format '{{.Server.Version}}' *> $null
    return ($LASTEXITCODE -eq 0)
  } catch { return $false } finally { $ErrorActionPreference = $previous }
}

$dockerMode = $env:STAGING_DOCKER
if (-not $dockerMode) { $dockerMode = if (Test-DockerWindows) { 'windows' } else { 'wsl' } }
$wslRoot = $null
if ($dockerMode -eq 'wsl') {
  # -e (tanpa shell) agar tanda $ dan kutip tidak diubah; wslpath mengubah D:\... menjadi /mnt/d/...
  $wslRoot = ((& wsl.exe -d $wslDistro -e wslpath -a $root) | Out-String).Trim()
  if (-not $wslRoot) { throw "Tidak bisa memakai WSL ($wslDistro). Jalankan Docker Desktop atau atur STAGING_WSL_DISTRO." }
  # Variabel ini ikut ke proses WSL: dipakai interpolasi compose pada tumpukan tes (port 8011).
  $env:WSLENV = ((@($env:WSLENV, 'STAGING_PORT', 'STAGING_PUBLIC_URL') | Where-Object { $_ }) -join ':')
  # Dibaca scripts/staging/flow_test.py agar perintah docker-nya juga lewat WSL.
  $env:STAGING_WSL_DISTRO = $wslDistro
  $env:STAGING_WSL_ROOT = $wslRoot
  Write-Host "Mesin Docker: WSL ($wslDistro)" -ForegroundColor DarkGray
} else {
  $env:STAGING_WSL_DISTRO = $null
  $env:STAGING_WSL_ROOT = $null
}

function New-Secret([int]$Length) {
  $bytes = New-Object byte[] ($Length * 3)
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $text = [Convert]::ToBase64String($bytes) -replace '[^A-Za-z0-9]', ''
  return $text.Substring(0, $Length)
}

function Initialize-StagingEnv {
  if (Test-Path $envFile) { return }
  # Kredensial acak khusus staging (huruf besar/kecil, angka, simbol agar memenuhi aturan kata sandi).
  $content = @"
# Dibuat otomatis oleh scripts/deploy-staging.ps1. Tidak di-commit. Hanya untuk staging.
STAGING_PORT=8010
STAGING_PUBLIC_URL=$publicUrl
POSTGRES_PASSWORD=$(New-Secret 24)
ADMIN_EMAIL=admin-staging@example.test
# Kata sandi uji: setelah staging-refresh.ps1, SEMUA akun (pelamar dan admin) memakai kata sandi ini.
ADMIN_PASSWORD=$(New-Secret 16)aA1!
DEFAULT_APPLICANT_PASSWORD=$(New-Secret 16)aA1!
# Cloudflare Turnstile dimatikan di staging (kosong = tidak ada widget dan tidak ada verifikasi).
VITE_TURNSTILE_SITE_KEY=
TURNSTILE_SECRET_KEY=
"@
  # UTF-8 tanpa BOM: BOM merusak nama variabel pertama di env-file Docker.
  [System.IO.File]::WriteAllText($envFile, $content, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host ".env.staging dibuat dengan rahasia acak baru (gitignored)." -ForegroundColor Cyan
}

function Get-EnvValue([string]$Path, [string]$Name, [string]$Default = '') {
  if (-not (Test-Path $Path)) { return $Default }
  $line = Select-String -Path $Path -Pattern "^$Name=(.*)$" | Select-Object -First 1
  if ($line -and $line.Matches[0].Groups[1].Value.Trim()) { return $line.Matches[0].Groups[1].Value.Trim() }
  return $Default
}

function Wait-App([string]$Port) {
  $url = "http://127.0.0.1:$Port/"
  for ($i = 0; $i -lt 90; $i++) {
    try {
      $null = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
      Write-Host "Siap di $url" -ForegroundColor Green
      return
    } catch { Start-Sleep -Seconds 1 }
  }
  throw "Belum merespons di $url. Lihat log: docker compose -f compose.staging.yaml --env-file .env.staging logs app"
}

# Menjalankan docker pada mesin terpilih. Raw: tanpa melempar kesalahan (cek $LASTEXITCODE sendiri).
function Invoke-DockerRaw {
  if ($dockerMode -eq 'wsl') { & wsl.exe -d $wslDistro --cd $wslRoot -e docker @args }
  else { & docker @args }
}

function Invoke-Docker {
  Invoke-DockerRaw @args
  if ($LASTEXITCODE -ne 0) { throw "docker $($args -join ' ') gagal (kode $LASTEXITCODE)." }
}

# File dump sementara harus berada di sisi yang sama dengan mesin Docker (WSL: /tmp di dalam distro).
function New-TempDumpPath([string]$Stamp) {
  if ($dockerMode -eq 'wsl') { return "/tmp/staging-refresh-$Stamp.dump" }
  return (Join-Path ([System.IO.Path]::GetTempPath()) "staging-refresh-$Stamp.dump")
}

function Remove-TempFile([string]$Path) {
  if ($dockerMode -eq 'wsl') { & wsl.exe -d $wslDistro -e rm -f $Path }
  elseif (Test-Path $Path) { Remove-Item $Path -Force }
}
