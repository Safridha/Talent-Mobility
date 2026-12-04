#!/usr/bin/env bash
# Pustaka bersama skrip rilis produksi (di-source oleh deploy-prod.sh dan rollback-prod.sh). JANGAN dijalankan langsung.
#
# MESIN RILIS STANDAR: berkas release-lib.sh, deploy-prod.sh, deploy-prod.ps1, rollback-prod.sh, rollback-prod.ps1 IDENTIK di
# repo SuperApp, ProActPAL, dan Talent-Mobility. Perbedaan antar aplikasi hanya di scripts/release.conf.
# Mengubah mesin: ubah di satu repo, salin byte-per-byte ke dua lainnya (versi ada di RELEASE_ENGINE_VERSION).
RELEASE_ENGINE_VERSION=3

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"
# shellcheck disable=SC1091
source "$REPO/scripts/release.conf"
BACKUP_SCRIPT="${BACKUP_SCRIPT:-/mnt/d/backups/_shared/backup-pg.sh}"
: "${APP:?release.conf: APP wajib}" "${ENV_FILE:?release.conf: ENV_FILE wajib}" "${DB_CONTAINER:?release.conf: DB_CONTAINER wajib}"
HEALTH_TRIES="${HEALTH_TRIES:-30}"
HEALTH_SLEEP="${HEALTH_SLEEP:-5}"
KEEP_ROLLBACK_IMAGES="${KEEP_ROLLBACK_IMAGES:-2}"
BUILD_CACHE_MAX_AGE="${BUILD_CACHE_MAX_AGE:-168h}"
BUILD_CACHE_MAX_SPACE="${BUILD_CACHE_MAX_SPACE:-80GB}"
BUILD_CACHE_RESERVED="${BUILD_CACHE_RESERVED:-40GB}"

say()  { printf '\n==> %s\n' "$*"; }
warn() { printf 'PERINGATAN: %s\n' "$*" >&2; }
die()  { printf 'GAGAL: %s\n' "$*" >&2; exit 1; }

# Git Windows (kredensial GitHub ada di Windows); git WSL sebagai cadangan. Keluaran CRLF dibersihkan.
GIT=git.exe; command -v "$GIT" >/dev/null 2>&1 || GIT=git
g() { "$GIT" "$@" | tr -d '\r'; }

# Compose produksi SELALU eksplisit: env produksi untuk interpolasi (--env-file) dan untuk env_file container (ENV_FILE).
compose() { ENV_FILE="$ENV_FILE" docker compose --env-file "$ENV_FILE" "${COMPOSE_ARGS[@]}" "$@"; }

# Nilai kunci dari env produksi: env_value KUNCI [bawaan]
env_value() {
  local v; v="$(sed -n "s/^$1=//p" "$ENV_FILE" | head -n1 | tr -d "\"'\r")"
  printf '%s' "${v:-${2:-}}"
}

# Pemeriksaan dasar: env produksi, penanda DEPLOY_ENV, Docker.
require_prod_env() {
  [ -f "$ENV_FILE" ] || die "$ENV_FILE tidak ada (env produksi; lihat docs/release.md)."
  [ "$(env_value DEPLOY_ENV)" = production ] || die "$ENV_FILE tidak memuat DEPLOY_ENV=production (bukan berkas env produksi?)."
  docker info >/dev/null 2>&1 || die "Docker engine tidak merespons (jalankan di WSL; cek: systemctl status docker)."
}

# Versi dari git: SHA pendek; gagal bila tak terbaca. Mengekspor GIT_SHA dan IMAGE_TAG (nama yang dipakai tiap compose).
resolve_version() {
  FULL="$(g rev-parse HEAD)"; SHA="$(g rev-parse --short HEAD)"
  [[ "$SHA" =~ ^[0-9a-f]{7,}$ ]] || die "Versi tidak terbaca dari git: '$SHA'. Deploy dibatalkan."
  export GIT_SHA="$SHA" IMAGE_TAG="$SHA"
}

# Pemeriksaan git untuk deploy: main, bersih, (pull), commit sudah di origin/main.
git_guard() {  # $1=PULL(0/1) $2=DRY(0/1) $3=ALLOW_DIRTY(0/1)
  [ "$(g branch --show-current)" = main ] || die "Cabang aktif bukan main."
  if [ -n "$(g status --porcelain --untracked-files=no)" ] && [ "$3" = 0 ]; then
    die "Ada perubahan tracked yang belum di-commit. Commit/stash dulu (atau --allow-dirty)."
  fi
  g fetch origin main >/dev/null 2>&1 || die "git fetch gagal (cek koneksi/kredensial GitHub)."
  if [ "$1" = 1 ]; then
    if [ "$2" = 1 ]; then
      local behind; behind=$(g rev-list --count HEAD..origin/main)
      [ "$behind" = 0 ] || warn "HEAD tertinggal $behind commit dari origin/main (git pull dijalankan saat deploy sungguhan)."
    else
      g pull --ff-only origin main >/dev/null || die "git pull bukan fast-forward."
    fi
  fi
  g merge-base --is-ancestor HEAD origin/main || die "HEAD belum ada di origin/main (push dulu, supaya CI dan riwayat rilis konsisten)."
}

# CI GitHub harus hijau untuk commit yang dirilis.
ci_guard() {  # $1=SKIP_CI(0/1)
  if [ "$1" = 1 ]; then warn "Pemeriksaan CI dilewati (--skip-ci-check)."; return 0; fi
  local GH="" c
  for c in gh gh.exe "/mnt/c/Program Files/GitHub CLI/gh.exe"; do
    if command -v "$c" >/dev/null 2>&1 || [ -x "$c" ]; then GH="$c"; break; fi
  done
  [ -n "$GH" ] || die "GitHub CLI (gh) tidak ditemukan untuk memeriksa CI. Pakai --skip-ci-check bila sengaja."
  local slug json fields=status,conclusion,workflowName,headSha
  slug="$(g remote get-url origin | sed -E 's#.*github\.com[:/]##; s#\.git$##')"
  json="$("$GH" run list --repo "$slug" --commit "$FULL" --limit 20 --json "$fields" 2>/dev/null | tr -d '\r' || true)"
  # Pencarian per commit di GitHub kadang kosong padahal run-nya ada: cocokkan SHA pada daftar run terbaru.
  if [ -z "$json" ] || [ "$json" = "[]" ]; then
    json="$("$GH" run list --repo "$slug" --limit 100 --json "$fields" 2>/dev/null | tr -d '\r' || true)"
  fi
  python3 - "$json" "$FULL" <<'PY' || exit 1
import json, sys
try:
    runs = json.loads(sys.argv[1] or "[]")
except ValueError:
    runs = []
runs = [r for r in runs if r.get("headSha") == sys.argv[2]]
if not runs:
    print("GAGAL: tidak ada run CI untuk commit ini. Tunggu CI selesai, atau pakai --skip-ci-check.", file=sys.stderr); sys.exit(1)
if any(r["status"] != "completed" for r in runs):
    print("GAGAL: CI untuk commit ini belum selesai. Tunggu hijau dulu.", file=sys.stderr); sys.exit(1)
bad = [r for r in runs if r["conclusion"] not in ("success", "skipped")]
if bad:
    print("GAGAL: CI merah untuk commit ini: " + ", ".join(f"{r['workflowName']}={r['conclusion']}" for r in bad), file=sys.stderr); sys.exit(1)
print("CI hijau untuk commit ini.")
PY
}

# Menunggu health (fungsi app_health dari release.conf) sampai sehat.
wait_healthy() {
  local i
  for i in $(seq 1 "$HEALTH_TRIES"); do
    if app_health; then return 0; fi
    sleep "$HEALTH_SLEEP"
  done
  return 1
}

# Tag rilis vTAHUN.BULAN.TANGGAL[.n] beserta daftar perubahan sejak tag sebelumnya, lalu push.
make_release_tag() {
  local existing base t n prev range notes
  existing="$(g tag --points-at HEAD)"
  if [ -n "$existing" ]; then echo "Commit ini sudah bertag: $existing (tag baru tidak dibuat)."; return 0; fi
  base="v$(date +%Y.%m.%d)"; t="$base"; n=1
  while [ -n "$(g tag -l "$t")" ] || g ls-remote --exit-code --tags origin "refs/tags/$t" >/dev/null 2>&1; do n=$((n+1)); t="$base.$n"; done
  prev="$(g describe --tags --abbrev=0 2>/dev/null || true)"
  if [ -n "$prev" ]; then range="$prev..HEAD"; else range="HEAD"; fi
  notes="$(g log --oneline --no-merges "$range" 2>/dev/null | head -n 40 || true)"
  g tag -a "$t" -m "Rilis produksi $APP $SHA" -m "Perubahan sejak ${prev:-awal}:
$notes" >/dev/null || die "Gagal membuat tag."
  if g push origin "$t" >/dev/null 2>&1; then echo "Tag rilis: $t (sudah dipush)"; else warn "Tag $t dibuat lokal tetapi push gagal; jalankan: git push origin $t"; fi
}

# Sisakan versi aktif + KEEP_ROLLBACK_IMAGES (default 2) versi rollback terbaru per image di ROLLBACK_IMAGES,
# selalu melindungi image yang sedang dipakai container serta membersihkan image dangling (<none>).
prune_old_images() {
  local keep_total=$(( KEEP_ROLLBACK_IMAGES + 1 ))
  local -a used_refs=()
  mapfile -t used_refs < <(docker ps -a --format '{{.Image}}' 2>/dev/null | sort -u)
  local img t ref kept removed u in_use
  for img in "${ROLLBACK_IMAGES[@]}"; do
    kept=0
    removed=0
    while IFS= read -r t; do
      [ -n "$t" ] || continue
      ref="$img:$t"
      in_use=0
      if [ "$t" = "$SHA" ]; then
        in_use=1
      else
        for u in "${used_refs[@]}"; do
          [ "$u" = "$ref" ] && { in_use=1; break; }
        done
      fi
      if [ "$kept" -lt "$keep_total" ] || [ "$in_use" = 1 ]; then
        kept=$((kept + 1))
        continue
      fi
      if docker image rm "$ref" >/dev/null 2>&1; then
        removed=$((removed + 1))
      fi
    done < <(
      docker images --format '{{.Tag}}' "$img" 2>/dev/null \
        | grep -vxE '<none>|latest|local' \
        | while IFS= read -r tag; do
            [ -n "$tag" ] || continue
            printf '%s\t%s\n' "$(docker image inspect -f '{{.Created}}' "$img:$tag" 2>/dev/null || echo '1970-01-01T00:00:00Z')" "$tag"
          done \
        | LC_ALL=C sort -r \
        | cut -f2
    )
    [ "$removed" -eq 0 ] || echo "Retensi image $img: dipertahankan=$kept, dihapus=$removed"
  done
  docker image prune -f >/dev/null 2>&1 || true
}

# Bersihkan cache layer build lama yang kedaluwarsa tanpa membuang layer aktif terbaru.
prune_build_cache() {
  docker builder prune -f \
    --filter "until=${BUILD_CACHE_MAX_AGE}" \
    --max-used-space "${BUILD_CACHE_MAX_SPACE}" \
    --reserved-space "${BUILD_CACHE_RESERVED}" >/dev/null 2>&1 \
  || docker builder prune -f --filter "until=${BUILD_CACHE_MAX_AGE}" >/dev/null 2>&1 \
  || warn "Pembersihan cache build lama gagal (tidak memengaruhi rilis)."
}

# Hook bawaan (boleh ditimpa di release.conf).
declare -F app_preflight >/dev/null || app_preflight() { :; }
declare -F app_prepare   >/dev/null || app_prepare()   { :; }
declare -F app_post_check >/dev/null || app_post_check() { :; }
declare -F app_running_version >/dev/null || app_running_version() { echo "?"; }
