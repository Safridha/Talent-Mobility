#!/usr/bin/env bash
# Rollback TALENT-MOBILITY produksi ke versi sebelumnya (tag rilis atau commit), memakai image bertag versi yang masih tersimpan.
#
#   wsl -d Ubuntu-24.04 -u root -- bash /mnt/d/talentMobility/Talent-Mobility/scripts/rollback-prod.sh v2026.11.29 [--yes] [--dry-run]
#
# Hanya mengganti image service app; database dan volume file tidak disentuh.
# CATATAN: migrasi database TIDAK dikembalikan (0047 dan 0048 bersifat aditif sehingga image lama tetap bisa berjalan,
# tetapi file yang diunggah sesudah KEEP_DB_COPY=false hanya ada di volume). Untuk memulihkan data, ikuti D:\backups\README.md.
set -Eeuo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"
TARGET="" YES=0 DRY=0
for a in "$@"; do
  case "$a" in
    --yes) YES=1 ;; --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    -*) echo "Opsi tidak dikenal: $a" >&2; exit 2 ;;
    *) TARGET="$a" ;;
  esac
done
[ -n "$TARGET" ] || { echo "Pemakaian: rollback-prod.sh <tag|sha> [--yes] [--dry-run]" >&2; exit 2; }

die() { printf 'GAGAL: %s\n' "$*" >&2; exit 1; }
GIT=git.exe; command -v "$GIT" >/dev/null 2>&1 || GIT=git
g() { "$GIT" "$@" | tr -d '\r'; }
compose() { docker compose --env-file .env.docker "$@"; }

[ -f .env.docker ] || die ".env.docker tidak ada."
SHA="$(g rev-parse --short "$TARGET^{commit}" 2>/dev/null)" || die "'$TARGET' bukan tag/commit yang dikenal."
docker image inspect "talent-mobility-app:$SHA" >/dev/null 2>&1 || die "Image talent-mobility-app:$SHA tidak tersimpan (dibangun sebelum image bertag versi, atau sudah dibersihkan)."
CURRENT="$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' talent-mobility-app-1 2>/dev/null || true)"
echo "Versi berjalan: ${CURRENT:-(tanpa label)}  ->  rollback ke: $SHA ($TARGET)"
export IMAGE_TAG="$SHA"
compose config --quiet || die "compose config tidak valid."
if [ "$DRY" = 1 ]; then echo "DRY RUN: pemeriksaan lolos, tidak ada yang diubah."; exit 0; fi
if [ "$YES" = 0 ]; then
  [ -t 0 ] || die "Jalankan dengan --yes (tidak ada terminal untuk konfirmasi)."
  read -r -p "Ketik 'ya' untuk rollback: " ans; [ "$ans" = ya ] || die "Dibatalkan."
fi

compose up -d --no-deps --no-build app || die "up gagal."
APP_PORT="$(sed -n 's/^APP_PORT=//p' .env.docker | head -n1 | tr -d "\"'\r")"; APP_PORT="${APP_PORT:-8000}"
for _ in $(seq 1 40); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$APP_PORT/api/batches/current" || true)"
  if [ "$code" = 200 ]; then compose ps app; echo "Rollback ke $SHA sehat."; exit 0; fi
  sleep 3
done
compose logs --tail=40 app || true
die "Rollback ke $SHA tidak sehat. Cek log di atas."
