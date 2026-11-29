# Penyimpanan file unggahan

CV, surat lamaran, sertifikat (PDF), dan foto profil disimpan sebagai **file di volume Docker** (`FILE_STORAGE_DIR`, di container `/app/storage`, volume `app-storage`), sama seperti SuperApp dan Proact. Database hanya menyimpan path relatif: `application_documents.storage_path`, `applicants.profile_photo_path`, `admins.profile_photo_path`.

Sebelumnya file disimpan di database (kolom `content` dan `profile_photo`, BYTEA). Peralihan dilakukan bertahap dan aman, tanpa mengubah atau menghapus data lama sekaligus.

## Cara kerja

- **Unggah**: file ditulis ke disk (tulis ke file sementara, `fsync`, lalu rename), baru barisnya disimpan. Bila transaksi gagal, file ikut dihapus (`PendingFiles`).
- **Baca**: dari file bila baris punya path; bila tidak ada atau tidak terbaca, jatuh ke salinan di database bila masih ada. Baris lama (belum dimigrasi) tetap terbaca dari database.
- **`KEEP_DB_COPY`** (default `true`): unggahan baru juga disalin ke database. Ini jaring pengaman rollback ke image lama. Setelah versi baru stabil dan volume terbackup, set `false` di `.env.production`.
- **Tanpa file yatim** (migrasi `0048` + `file_maintenance.rs`):
  - Trigger database mencatat path file ke `stored_file_deletions` setiap baris penunjuk dihapus (termasuk cascade) atau diganti, dalam transaksi yang sama. Pekerja latar belakang (tiap 60 detik) menghapus file lalu catatannya.
  - Penyapu otomatis (tiap 6 jam) menghapus file yang tidak dirujuk baris mana pun dan berumur lebih dari 24 jam (sisa upload yang prosesnya mati). Ia menolak menghapus bila yatimnya lebih dari 25 file dan 10% dari semua file (tanda salah database), dan mencatat error bila ada baris yang file-nya hilang.

## Perintah pemeliharaan

Dijalankan di container aplikasi (menggantikan server, selesai lalu keluar):

```bash
docker compose exec app app-backend files-migrate     # salin file lama dari database ke disk (idempoten; tidak mengubah salinan DB)
docker compose exec app app-backend files-verify      # setiap file terbaca, ukuran cocok, sama dengan salinan DB
docker compose exec app app-backend files-clear-db    # kosongkan salinan DB hanya bila file diverifikasi identik
docker compose exec app app-backend files-gc          # daftar file yatim (dry run); tambah --delete untuk menghapus
```

## Urutan rollout produksi

1. Backup database sebelum deploy: `& 'D:\backups\_shared\Invoke-PgBackup.ps1' -App talent-mobility -Mode predeploy`.
2. Deploy image baru dengan `scripts/deploy-prod.sh` (lihat `docs/release.md`; otomatis backup, build bertag versi, health, tag rilis). Migrasi `0047` dan `0048` hanya menambah kolom, tabel, dan trigger.
3. Cek unduh dokumen dari admin (data lama masih dari database).
4. `files-migrate`, lalu `files-verify`. Salinan database tetap utuh.
5. Tambahkan volume ke backup restic (lihat `D:\backups\README.md`) dan pastikan snapshot pertama ada.
6. Setelah beberapa minggu stabil: `KEEP_DB_COPY=false`, lalu `files-clear-db` (opsional; baru ini yang mengecilkan database, sesudah `VACUUM FULL`).

## Rollback

Selama `KEEP_DB_COPY=true` dan `files-clear-db` belum dijalankan, image lama tetap bisa membaca semua data (kolom `content` dan `profile_photo` tetap terisi). Migrasi `0047`/`0048` bersifat aditif dan tidak mengganggu image lama.

## Pemulihan dari backup

Database dan volume file harus dipulihkan dari backup yang tanggalnya berdekatan. Bila database lebih lama dari volume, file berlebih disapu sebagai yatim setelah 24 jam; bila volume lebih lama dari database, ada baris yang menunjuk file hilang (dilaporkan di log, dan terbaca dari salinan database bila masih ada).

Staging: `scripts/staging-refresh.ps1` menyalin database dan volume file produksi. Uji end-to-end: `python scripts/staging/files_test.py` (lihat docstring).
