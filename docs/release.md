# Rilis, versi, dan rollback (produksi)

> Dokumen ini berstruktur sama di SuperApp, ProActPAL, dan Talent-Mobility. Bagian 1 sampai 5 identik; hanya bagian 6 yang khusus aplikasi.

## 1. Perintah

```powershell
.\scripts\deploy-prod.ps1 --dry-run             # periksa dulu: tidak mengubah apa pun
.\scripts\deploy-prod.ps1                       # deploy sungguhan
.\scripts\rollback-prod.ps1 <tag|sha> --dry-run # periksa rollback
.\scripts\rollback-prod.ps1 <tag|sha>           # kembali ke rilis lama (tanya konfirmasi; --yes untuk melewati)
```

Pembungkus PowerShell menjalankan skrip bash yang sama di WSL (engine Docker ada di WSL). Langsung di WSL: `bash scripts/deploy-prod.sh [opsi]`.

Opsi deploy: `--dry-run`, `--yes` (setujui konfirmasi, mis. migrasi Pending), `--no-pull`, `--no-tag`, `--skip-ci-check` (darurat), `--allow-dirty` (tidak disarankan).

## 2. Prinsip

1. **Versi otomatis dari git.** `GIT_SHA` dan `IMAGE_TAG` = hash commit (`git rev-parse --short HEAD`), tidak diketik manual. Bila tidak terbaca, deploy dibatalkan (tidak diam-diam menjadi `local`).
2. **Hanya dari commit yang pantas dirilis:** cabang `main`, tree bersih, commit sudah di `origin/main`, dan **CI GitHub hijau** untuk commit itu (bila pencarian run per commit di GitHub kosong, SHA dicocokkan pada 100 run terbaru; syarat hijau tetap sama).
3. **Backup dulu:** dump database `-Fc` diverifikasi (`D:\backups\<app>\predeploy`, retensi 3). Gagal = deploy batal.
4. **Image bertag versi** (`<image>:<sha>`): versi sebelumnya tetap tersimpan, jadi rollback tidak perlu build ulang.
5. **Tag rilis otomatis** setelah health OK: `vTAHUN.BULAN.TANGGAL` (`.2`, `.3`, dst. bila beberapa kali sehari), berisi daftar perubahan sejak rilis sebelumnya, lalu dipush. Lihat riwayat: `git tag -n20`.
6. **Rollback = deploy tag sebelumnya** memakai image yang tersimpan. **Migrasi database tidak dikembalikan**; bila rilis yang dibatalkan mengubah skema atau data, pulihkan dari backup (`D:\backups\README.md`). Setelah deploy sehat, mesin rilis otomatis menyisakan maksimal **2 image rollback terbaru** (`KEEP_ROLLBACK_IMAGES=2`, ditambah versi aktif dan image yang masih dipakai container) serta membersihkan cache layer build yang kedaluwarsa (`> 168h`).

## 3. Pengaman env produksi

Env produksi selalu `.env.production` (gitignored) dan memuat penanda `DEPLOY_ENV=production`. Compose produksi **wajib** memakai `--env-file .env.production`; tanpa itu (mis. terbaca `.env` lokal) compose **menolak jalan** (`DEPLOY_ENV ... is missing a value`). Skrip rilis menolak env yang tidak memuat penanda itu. `.env` lokal untuk pengembangan tidak boleh berisi rahasia produksi. Contoh berkas: lihat bagian 6.

## 4. Mesin rilis standar

Lima berkas **identik byte-per-byte** di ketiga repo: `scripts/release-lib.sh`, `deploy-prod.sh`, `rollback-prod.sh`, `deploy-prod.ps1`, `rollback-prod.ps1` (versi mesin: `RELEASE_ENGINE_VERSION` di `release-lib.sh`). Mengubah mesin: ubah di satu repo, salin ke dua lainnya, lalu periksa hash (`Get-FileHash`). Yang berbeda antar aplikasi hanya `scripts/release.conf`.

## 5. `scripts/release.conf` (per aplikasi)

| Variabel | Arti |
|---|---|
| `APP` | nama aplikasi (nama folder backup, teks tag) |
| `ENV_FILE` | berkas env produksi (`.env.production`) |
| `COMPOSE_ARGS` | argumen compose tambahan (file `-f`, `--project-directory`) |
| `DB_CONTAINER`, `BACKUP_OPTIONAL` | container database untuk backup; `1` = lewati bila belum berjalan (deploy pertama) |
| `BUILD_SERVICES`, `UP_SERVICES`, `UP_FLAGS` | service yang dibangun dan diperbarui (`UP_SERVICES` kosong = semua) |
| `ROLLBACK_IMAGES` | image yang harus ada bertag `<sha>` agar rollback bisa |
| `LOG_SERVICE`, `HEALTH_TRIES`, `HEALTH_SLEEP` | log saat gagal; jumlah dan jeda cek health |
| `app_health` | fungsi: sukses (exit 0) bila aplikasi sehat |
| `app_running_version` | fungsi: versi yang sedang berjalan (ditampilkan saat rollback) |
| `app_preflight`, `app_prepare`, `app_post_check` | hook opsional: pemeriksaan awal, langkah sebelum update (mis. migrasi), pemeriksaan sesudah sehat |

## 6. Khusus Talent-Mobility

| | |
|---|---|
| Env produksi | `.env.production` (contoh: `.env.production.example`; dulu bernama `.env.docker`) |
| Build / update | build `app`; update `app` saja (`--no-deps`, database dan volume tidak disentuh) |
| Langkah khusus | tidak ada: migrasi skema berjalan otomatis saat aplikasi start |
| Health | `http://127.0.0.1:<APP_PORT>/api/batches/current` berstatus 200 |
| Pemeriksaan sesudah sehat | `app-backend files-verify` (file unggahan di volume `app-storage` terbaca dan cocok); hanya peringatan bila bermasalah |
| Image | `talent-mobility-app:<sha>`, label `org.opencontainers.image.revision` dan env `APP_VERSION` di container |
| Tag awal | `v2026.11.29` = `802f9bc` |
| Catatan rollback | Migrasi `0047` dan `0048` bersifat aditif sehingga image lama tetap bisa berjalan, tetapi file yang diunggah sesudah `KEEP_DB_COPY=false` hanya ada di volume `app-storage`. Detail penyimpanan file: `docs/file-storage.md`. |