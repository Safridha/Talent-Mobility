#!/usr/bin/env bash
# Deploy PRODUKSI (mesin rilis standar, identik di SuperApp, ProActPAL, dan Talent-Mobility; beda aplikasi = scripts/release.conf).
#
# Jalankan dari PowerShell:   .\scripts\deploy-prod.ps1 [opsi]      (pembungkus yang memanggil skrip ini di WSL)
# atau langsung di WSL:       bash scripts/deploy-prod.sh [opsi]
#
# Urutan (berhenti di langkah pertama yang gagal; pemeriksaan awal tidak mengubah apa pun):
#   1. Pemeriksaan: env produksi, cabang main, tree bersih, commit sudah di origin/main, CI GitHub hijau untuk commit itu.
#      Versi (GIT_SHA dan IMAGE_TAG) DIISI OTOMATIS dari commit; gagal bila tak terbaca.
#   2. Backup database (dump -Fc, diverifikasi). Gagal = deploy dibatalkan.
#   3. Build image bertag versi (versi sebelumnya tetap ada untuk rollback).
#   4. Langkah khusus aplikasi (mis. migrasi), lalu perbarui service.
#   5. Cek health. Bila sehat: pemeriksaan tambahan aplikasi, tag rilis vTAHUN.BULAN.TANGGAL[.n], lalu bersihkan image lama & cache build kedaluwarsa.
#
# Opsi: --dry-run         hanya pemeriksaan + rencana, tidak mengubah apa pun
#       --yes             setujui otomatis konfirmasi (mis. migrasi Pending)
#       --no-pull         jangan git pull (pakai checkout apa adanya)
#       --no-tag          jangan membuat tag rilis
#       --skip-ci-check   lewati pemeriksaan CI (darurat)
#       --allow-dirty     izinkan perubahan tracked yang belum di-commit (tidak disarankan)
# Rollback: rollback-prod.sh <tag|sha>.   Panduan: docs/release.md.
set -Eeuo pipefail
# shellcheck disable=SC1091
source "$(dirname "${BASH_SOURCE[0]}")/release-lib.sh"

DRY=0 YES=0 PULL=1 TAG=1 SKIP_CI=0 ALLOW_DIRTY=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;; --yes) YES=1 ;; --no-pull) PULL=0 ;; --no-tag) TAG=0 ;;
    --skip-ci-check) SKIP_CI=1 ;; --allow-dirty) ALLOW_DIRTY=1 ;;
    -h|--help) sed -n '2,23p' "$0"; exit 0 ;;
    *) echo "Opsi tidak dikenal: $a (lihat --help)" >&2; exit 2 ;;
  esac
done

# ---------- 1. Pemeriksaan awal ----------
say "Pemeriksaan awal ($APP)"
require_prod_env
git_guard "$PULL" "$DRY" "$ALLOW_DIRTY"
resolve_version
echo "Versi: $SHA ($(g log -1 --format=%s | cut -c1-70))"
ci_guard "$SKIP_CI"
app_preflight
compose config --quiet || die "compose config tidak valid."
[ -f "$BACKUP_SCRIPT" ] || die "Skrip backup tidak ada: $BACKUP_SCRIPT"

if [ "$DRY" = 1 ]; then
  say "DRY RUN selesai: semua pemeriksaan lolos. Yang akan dilakukan:"
  echo "  backup DB -> build ${BUILD_SERVICES[*]} (versi $SHA) -> update ${UP_SERVICES[*]:-semua service} -> health -> tag rilis"
  exit 0
fi

# ---------- 2. Backup ----------
say "Backup database sebelum deploy"
if [ "$(docker inspect -f '{{.State.Running}}' "$DB_CONTAINER" 2>/dev/null || true)" = true ]; then
  bash "$BACKUP_SCRIPT" "$APP" "$DB_CONTAINER" predeploy 3 || die "Backup gagal; deploy dibatalkan."
elif [ "${BACKUP_OPTIONAL:-0}" = 1 ]; then
  warn "Container database $DB_CONTAINER belum berjalan; backup dilewati (deploy pertama)."
else
  die "Container database $DB_CONTAINER tidak berjalan; backup tidak bisa dibuat. Deploy dibatalkan."
fi

# ---------- 3. Build ----------
say "Build image (versi $SHA)"
built=0
for attempt in 1 2 3; do
  if compose build "${BUILD_SERVICES[@]}"; then built=1; break; fi
  echo "Build gagal (percobaan $attempt/3)."; [ "$attempt" -lt 3 ] && sleep 20
done
[ "$built" = 1 ] || die "Build gagal setelah 3 percobaan."

# ---------- 4. Langkah aplikasi + update ----------
app_prepare
say "Perbarui layanan"
compose up -d "${UP_FLAGS[@]}" "${UP_SERVICES[@]}" || die "up gagal."

# ---------- 5. Health + tag ----------
say "Cek health"
if ! wait_healthy; then
  compose ps || true
  compose logs --tail=40 "${LOG_SERVICE:-${UP_SERVICES[0]:-}}" 2>/dev/null || true
  die "Health check gagal. Rollback: bash scripts/rollback-prod.sh <tag-sebelumnya>. Tag rilis TIDAK dibuat."
fi
compose ps || true
echo "Sehat."
app_post_check
[ "$TAG" = 1 ] && make_release_tag
prune_old_images
prune_build_cache
say "SELESAI: $APP versi $SHA"
