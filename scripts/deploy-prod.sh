#!/usr/bin/env bash
# Deploy TALENT-MOBILITY (EMTOPRO) ke PRODUKSI (stack Docker di server ini; engine Docker ada di WSL).
#
# Jalankan dari Windows:
#   wsl -d Ubuntu-24.04 -u root -- bash /mnt/d/talentMobility/Talent-Mobility/scripts/deploy-prod.sh [opsi]
#
# Yang dilakukan:
#   1. Pemeriksaan: cabang main, tree bersih, commit sudah di origin/main, CI GitHub hijau untuk commit itu,
#      .env.docker ada, compose valid. Versi (IMAGE_TAG) DIISI OTOMATIS dari commit; gagal bila tak terbaca.
#   2. Backup database (dump -Fc, diverifikasi). Gagal = deploy dibatalkan.
#   3. Build image bertag versi (talent-mobility-app:<sha>); versi sebelumnya tetap ada untuk rollback.
#   4. Ganti service app saja (database tidak disentuh). Migrasi skema berjalan otomatis saat aplikasi start.
#   5. Cek health (http://127.0.0.1:<APP_PORT>/api/batches/current) dan files-verify (file unggahan terbaca).
#      Bila sehat: beri tag rilis (vTAHUN.BULAN.TANGGAL[.n]) beserta daftar perubahan sejak rilis sebelumnya, lalu push tag.
#
# Opsi: --dry-run | --no-pull | --no-tag | --skip-ci-check | --allow-dirty   (arti sama dengan deploy ProAct)
# Rollback: scripts/rollback-prod.sh <tag|sha>.   Dokumen: docs/file-storage.md, README.md.
set -Eeuo pipefail

APP=talent-mobility
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"
BACKUP_SCRIPT="${BACKUP_SCRIPT:-/mnt/d/backups/_shared/backup-pg.sh}"
DB_CONTAINER=talent-mobility-db-1

DRY=0 PULL=1 TAG=1 SKIP_CI=0 ALLOW_DIRTY=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;; --no-pull) PULL=0 ;; --no-tag) TAG=0 ;;
    --skip-ci-check) SKIP_CI=1 ;; --allow-dirty) ALLOW_DIRTY=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "Opsi tidak dikenal: $a (lihat --help)" >&2; exit 2 ;;
  esac
done

say()  { printf '\n==> %s\n' "$*"; }
warn() { printf 'PERINGATAN: %s\n' "$*" >&2; }
die()  { printf 'GAGAL: %s\n' "$*" >&2; exit 1; }

GIT=git.exe; command -v "$GIT" >/dev/null 2>&1 || GIT=git
g() { "$GIT" "$@" | tr -d '\r'; }
compose() { docker compose --env-file .env.docker "$@"; }

# ---------- 1. Pemeriksaan awal ----------
say "Pemeriksaan awal"
[ -f .env.docker ] || die ".env.docker tidak ada."
docker info >/dev/null 2>&1 || die "Docker engine tidak merespons (jalankan di WSL; cek: systemctl status docker)."
[ "$(g branch --show-current)" = main ] || die "Cabang aktif bukan main."
if [ -n "$(g status --porcelain --untracked-files=no)" ] && [ "$ALLOW_DIRTY" = 0 ]; then
  die "Ada perubahan tracked yang belum di-commit. Commit/stash dulu (atau --allow-dirty)."
fi
g fetch origin main >/dev/null 2>&1 || die "git fetch gagal (cek koneksi/kredensial GitHub)."
if [ "$PULL" = 1 ]; then
  if [ "$DRY" = 1 ]; then
    behind=$(g rev-list --count HEAD..origin/main); [ "$behind" = 0 ] || warn "HEAD tertinggal $behind commit dari origin/main (git pull akan dijalankan saat deploy sungguhan)."
  else
    g pull --ff-only origin main >/dev/null || die "git pull bukan fast-forward."
  fi
fi
g merge-base --is-ancestor HEAD origin/main || die "HEAD belum ada di origin/main (push dulu, supaya CI dan riwayat rilis konsisten)."

FULL="$(g rev-parse HEAD)"; SHA="$(g rev-parse --short HEAD)"
[[ "$SHA" =~ ^[0-9a-f]{7,}$ ]] || die "Versi (IMAGE_TAG) tidak terbaca dari git: '$SHA'. Deploy dibatalkan."
export IMAGE_TAG="$SHA"
echo "Versi: $SHA ($(g log -1 --format=%s | cut -c1-70))"

if [ "$SKIP_CI" = 1 ]; then
  warn "Pemeriksaan CI dilewati (--skip-ci-check)."
else
  GH=""; for c in gh gh.exe "/mnt/c/Program Files/GitHub CLI/gh.exe"; do
    if command -v "$c" >/dev/null 2>&1 || [ -x "$c" ]; then GH="$c"; break; fi
  done
  [ -n "$GH" ] || die "GitHub CLI (gh) tidak ditemukan untuk memeriksa CI. Pakai --skip-ci-check bila sengaja."
  slug="$(g remote get-url origin | sed -E 's#.*github\.com[:/]##; s#\.git$##')"
  json="$("$GH" run list --repo "$slug" --commit "$FULL" --limit 20 --json status,conclusion,workflowName 2>/dev/null | tr -d '\r' || true)"
  python3 - "$json" <<'PY' || exit 1
import json, sys
try:
    runs = json.loads(sys.argv[1] or "[]")
except ValueError:
    runs = []
if not runs:
    print("GAGAL: tidak ada run CI untuk commit ini. Tunggu CI selesai, atau pakai --skip-ci-check.", file=sys.stderr); sys.exit(1)
if any(r["status"] != "completed" for r in runs):
    print("GAGAL: CI untuk commit ini belum selesai. Tunggu hijau dulu.", file=sys.stderr); sys.exit(1)
bad = [r for r in runs if r["conclusion"] not in ("success", "skipped")]
if bad:
    print("GAGAL: CI merah untuk commit ini: " + ", ".join(f"{r['workflowName']}={r['conclusion']}" for r in bad), file=sys.stderr); sys.exit(1)
print("CI hijau untuk commit ini.")
PY
fi

compose config --quiet || die "compose config tidak valid."
[ -f "$BACKUP_SCRIPT" ] || die "Skrip backup tidak ada: $BACKUP_SCRIPT"
APP_PORT="$(sed -n 's/^APP_PORT=//p' .env.docker | head -n1 | tr -d "\"'\r")"; APP_PORT="${APP_PORT:-8000}"
echo "Health: http://127.0.0.1:$APP_PORT/api/batches/current"

if [ "$DRY" = 1 ]; then
  say "DRY RUN selesai: semua pemeriksaan lolos. Yang akan dilakukan:"
  echo "  backup DB -> build talent-mobility-app:$SHA -> up app -> health + files-verify -> tag rilis"
  exit 0
fi

# ---------- 2. Backup ----------
say "Backup database sebelum deploy"
bash "$BACKUP_SCRIPT" "$APP" "$DB_CONTAINER" predeploy 3 || die "Backup gagal; deploy dibatalkan."

# ---------- 3. Build ----------
say "Build image (versi $SHA)"
built=0
for attempt in 1 2 3; do
  if compose build app; then built=1; break; fi
  echo "Build gagal (percobaan $attempt/3)."; [ "$attempt" -lt 3 ] && sleep 20
done
[ "$built" = 1 ] || die "Build gagal setelah 3 percobaan."

# ---------- 4. Update ----------
say "Ganti service app (database tidak disentuh; migrasi otomatis saat start)"
compose up -d --no-deps app || die "up gagal."

# ---------- 5. Health + tag ----------
say "Cek health"
ok=0
for _ in $(seq 1 40); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$APP_PORT/api/batches/current" || true)"
  if [ "$code" = 200 ]; then ok=1; break; fi
  sleep 3
done
compose ps app
if [ "$ok" != 1 ]; then
  compose logs --tail=40 app || true
  die "Health check gagal. Rollback: bash scripts/rollback-prod.sh <tag-sebelumnya>. Tag rilis TIDAK dibuat."
fi
echo "Sehat."
compose exec -T app app-backend files-verify 2>&1 | grep -v ' INFO ' | tail -n 4 || warn "files-verify melaporkan masalah; periksa file unggahan (docs/file-storage.md)."

if [ "$TAG" = 1 ]; then
  existing="$(g tag --points-at HEAD)"
  if [ -n "$existing" ]; then
    echo "Commit ini sudah bertag: $existing (tag baru tidak dibuat)."
  else
    base="v$(date +%Y.%m.%d)"; t="$base"; n=1
    while [ -n "$(g tag -l "$t")" ] || g ls-remote --exit-code --tags origin "refs/tags/$t" >/dev/null 2>&1; do n=$((n+1)); t="$base.$n"; done
    prev="$(g describe --tags --abbrev=0 2>/dev/null || true)"
    if [ -n "$prev" ]; then range="$prev..HEAD"; else range="HEAD"; fi
    notes="$(g log --oneline --no-merges "$range" 2>/dev/null | head -n 40 || true)"
    g tag -a "$t" -m "Rilis produksi $APP $SHA" -m "Perubahan sejak ${prev:-awal}:
$notes" >/dev/null || die "Gagal membuat tag."
    g push origin "$t" >/dev/null 2>&1 && echo "Tag rilis: $t (sudah dipush)" || warn "Tag $t dibuat lokal tetapi push gagal; jalankan: git push origin $t"
  fi
fi
say "SELESAI: $APP versi $SHA"
