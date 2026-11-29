# Rilis, versi, dan rollback (produksi)

```bash
# dari Windows (PowerShell):
wsl -d Ubuntu-24.04 -u root -- bash /mnt/d/talentMobility/Talent-Mobility/scripts/deploy-prod.sh --dry-run   # periksa dulu, tidak mengubah apa pun
wsl -d Ubuntu-24.04 -u root -- bash /mnt/d/talentMobility/Talent-Mobility/scripts/deploy-prod.sh             # deploy sungguhan
wsl -d Ubuntu-24.04 -u root -- bash /mnt/d/talentMobility/Talent-Mobility/scripts/rollback-prod.sh v2026.11.29  # kembali ke rilis lama
```

## Versi
- **Versi = hash commit**, diisi otomatis sebagai `IMAGE_TAG` (`git rev-parse --short HEAD`). Deploy dibatalkan bila tidak terbaca (tidak lagi diam-diam menjadi `local`).
- Terlihat di: tag image `talent-mobility-app:<sha>`, label `org.opencontainers.image.revision`, dan variabel `APP_VERSION` di container.
- **Tag rilis** `vTAHUN.BULAN.TANGGAL` (`.2`, `.3`, dst. bila ada beberapa rilis sehari) dibuat otomatis setelah health OK, berisi daftar perubahan sejak rilis sebelumnya, lalu dipush. Lihat riwayat: `git tag -n20`.
- **Tag awal:** `v2026.11.29` = `802f9bc` (versi produksi saat penomoran tag mulai diterapkan; image `talent-mobility-app:802f9bc` sudah diberi tag).

## Yang dilakukan `deploy-prod.sh`
1. Pemeriksaan: cabang `main`, tree bersih, commit sudah di `origin/main`, **CI GitHub hijau untuk commit itu** (`--skip-ci-check` hanya untuk darurat), `.env.docker` ada, compose valid.
2. Backup database (gagal = deploy batal).
3. Build image bertag versi; versi sebelumnya tetap tersimpan untuk rollback.
4. Ganti service `app` saja (database tidak disentuh); migrasi skema berjalan otomatis saat aplikasi start.
5. Cek health (`/api/batches/current`) dan `files-verify` (file unggahan terbaca), lalu tag rilis.

Opsi: `--dry-run`, `--no-pull`, `--no-tag`, `--skip-ci-check`, `--allow-dirty`.

## Rollback
`rollback-prod.sh <tag|sha>` mengganti image `app` ke versi bertag yang masih tersimpan. **Migrasi database tidak dikembalikan.** Migrasi `0047` dan `0048` bersifat aditif sehingga image lama tetap bisa berjalan, tetapi file yang diunggah sesudah `KEEP_DB_COPY=false` hanya ada di volume `app-storage`. Untuk memulihkan data, ikuti `D:\backups\README.md`. Image lama dibersihkan manual; sisakan beberapa versi terakhir.
