#!/usr/bin/env bash
# Rollback PRODUKSI ke versi sebelumnya (tag rilis atau commit) memakai image bertag versi yang masih tersimpan.
# Mesin rilis standar: identik di SuperApp, ProActPAL, dan Talent-Mobility (beda aplikasi = scripts/release.conf).
#
#   .\scripts\rollback-prod.ps1 v2026.11.27 [--yes] [--dry-run]       (PowerShell; memanggil skrip ini di WSL)
#   bash scripts/rollback-prod.sh v2026.11.27 [--yes] [--dry-run]     (langsung di WSL)
#
# Hanya mengganti image service aplikasi; database dan volume tidak disentuh.
# CATATAN: migrasi database TIDAK dikembalikan. Bila rilis yang dibatalkan mengubah skema atau data, pulihkan dari backup
# (D:\backups\<app>\predeploy atau auto\monthly) sesuai D:\backups\README.md.
set -Eeuo pipefail
# shellcheck disable=SC1091
source "$(dirname "${BASH_SOURCE[0]}")/release-lib.sh"

TARGET="" YES=0 DRY=0
for a in "$@"; do
  case "$a" in
    --yes) YES=1 ;; --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    -*) echo "Opsi tidak dikenal: $a" >&2; exit 2 ;;
    *) TARGET="$a" ;;
  esac
done
[ -n "$TARGET" ] || { echo "Pemakaian: rollback-prod.sh <tag|sha> [--yes] [--dry-run]" >&2; exit 2; }

require_prod_env
SHA="$(g rev-parse --short "$TARGET^{commit}" 2>/dev/null)" || die "'$TARGET' bukan tag/commit yang dikenal."
for img in "${ROLLBACK_IMAGES[@]}"; do
  docker image inspect "$img:$SHA" >/dev/null 2>&1 || die "Image $img:$SHA tidak tersimpan (dibangun sebelum image bertag versi, atau sudah dibersihkan)."
done
echo "Versi berjalan: $(app_running_version)  ->  rollback ke: $SHA ($TARGET)"
export GIT_SHA="$SHA" IMAGE_TAG="$SHA"
compose config --quiet || die "compose config tidak valid."
if [ "$DRY" = 1 ]; then echo "DRY RUN: pemeriksaan lolos, tidak ada yang diubah."; exit 0; fi
if [ "$YES" = 0 ]; then
  [ -t 0 ] || die "Jalankan dengan --yes (tidak ada terminal untuk konfirmasi)."
  read -r -p "Ketik 'ya' untuk rollback: " ans; [ "$ans" = ya ] || die "Dibatalkan."
fi

compose up -d "${UP_FLAGS[@]}" --no-build "${UP_SERVICES[@]}" || die "up gagal."
if wait_healthy; then compose ps || true; echo "Rollback ke $SHA sehat."; exit 0; fi
compose logs --tail=40 "${LOG_SERVICE:-${UP_SERVICES[0]:-}}" 2>/dev/null || true
die "Rollback ke $SHA tidak sehat. Cek log di atas."
