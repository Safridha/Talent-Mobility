# Struktur database

PostgreSQL, skema dikelola oleh migrasi SQLx di `services/app-backend/migrations/` (dijalankan otomatis saat backend start).

## Hierarki organisasi

Master Data mengelola hierarki `divisions`, `departments`, dan `bureaus`. Akun pelamar, profil, cakupan admin, dan tujuan lowongan merujuk ke ID yang sama. Sekretariat Divisi adalah baris `departments` dengan `is_secretariat = true`. Setiap divisi dapat memiliki satu sekretariat.

Menu Lowongan mengubah `is_vacancy_unit` dan `description` pada unit yang dipilih. Departemen dan biro/bengkel dapat diaktifkan sendiri, termasuk ketika induknya hanya dipakai untuk menampilkan jalur organisasi. Batch menentukan kapan pelamar dapat mendaftar dan ke tujuan mana. Pengecualian divisi asal pada batch mengacu ke `divisions`.

Lamaran menyimpan **salinan teks** data asal pelamar (`applications.origin_division`, `origin_unit`) supaya riwayat lamaran tidak berubah ketika master data diubah.

## Pengumuman dan pilihan unit

Batch dapat menetapkan masa pengumuman setelah periode wawancara. Tanggal dihitung dalam kalender Asia/Jakarta. Pelamar dapat mengonfirmasi satu unit yang menerimanya per batch sejak pengumuman dimulai, termasuk setelah batas waktu pengumuman. Status seleksi tiap lamaran tetap dicatat. Pilihan akhir tersimpan pada `applications.chosen_at` dan dibatasi oleh indeks unik per pelamar dan batch.

Riwayat perubahan status dan komentar disimpan pada `application_status_notifications`. Pembersihan kotak notifikasi mengisi `dismissed_at` sehingga riwayat tetap tersedia untuk pelamar dan admin. Setelah masa pengumuman berakhir, pekerja latar belakang membuat satu pengingat per pelamar dan batch jika ada lebih dari satu penerimaan dan belum ada pilihan. Pengingat dalam aplikasi tersedia segera setelah dicatat, dan Web Push dikirim ke perangkat yang berlangganan.

## Diagram relasi

```mermaid
erDiagram
    divisions ||--o{ departments : "punya"
    departments ||--o{ bureaus : "punya"
    divisions ||--o{ applicants : "divisi"
    departments ||--o{ applicants : "departemen"
    bureaus ||--o{ applicants : "biro/bengkel"
    divisions ||--o{ admins : "cakupan kadiv"
    departments ||--o{ admins : "cakupan kadep"
    divisions ||--o{ job_postings : "tujuan"
    departments ||--o{ applications : "target_department_id"
    bureaus ||--o{ applications : "target_bureau_id"

    applicants ||--o{ applications : "melamar"
    applicants ||--o{ applicant_tokens : "sesi"
    applicants ||--o{ application_status_notifications : "notifikasi"
    applicants ||--o{ web_push_subscriptions : "push"
    applications ||--o{ application_documents : "berkas"
    applications ||--o{ admin_application_notifications : "notifikasi admin"
    job_types ||--o{ job_postings : "jenis"
    job_postings ||--o{ applications : "lowongan"

    admins ||--o{ admin_tokens : "sesi"
    admins ||--o{ admin_permissions : "izin"
    admins ||--o{ admin_audit_events : "aktor"
    admins ||--o{ admin_application_notifications : "penerima"
    admins ||--o{ web_push_subscriptions : "push"
```

## Aturan integritas penting

- **Hierarki konsisten lewat FK komposit.** `applicants (department_id, division_id)` mereferensikan `departments (id, division_id)` dan `applicants (bureau_id, department_id)` mereferensikan `bureaus (id, department_id)`. Jadi departemen tidak mungkin berpasangan dengan divisi yang salah, dan biro tidak mungkin berada di departemen lain. Constraint `applicants_bureau_requires_department_check` melarang biro tanpa departemen.
- **Tidak ada penghapusan diam-diam.** Semua relasi master memakai `ON DELETE RESTRICT`: divisi/departemen/biro yang masih punya turunan atau dipakai akun pelamar tidak bisa dihapus.
- **Nama unik per induk** (tanpa membedakan huruf besar/kecil): `divisions (lower(name))`, `departments (division_id, lower(name))`, `bureaus (department_id, lower(name))`.
- **NIP (`employee_number`) unik lintas akun.** Unik di `applicants` dan di `admins`, serta trigger `enforce_unique_employee_number` mencegah NIP yang sama dipakai pelamar dan admin sekaligus (login memakai NIP).
- **Email opsional** untuk pelamar (`applicants.email` boleh NULL, unik bila ada) dan wajib untuk admin. Email disimpan huruf kecil (CHECK). Email bukan pengenal login.
- **Sesi** disimpan di `applicant_tokens` / `admin_tokens` (hash token, kedaluwarsa), terhapus otomatis bersama akunnya (`ON DELETE CASCADE`).

## Tabel yang dihapus pada migrasi 0036, 0039, dan 0060

- `password_reset_tokens` (fitur lupa kata sandi dihapus; admin mereset ke kata sandi default).
- `employees`, `api_tokens` (sisa skema awal, tidak dipakai kode) dan `employee_directory` beserta izin `employees.view/manage` (digantikan akun pelamar + master data karyawan).

- `employee_divisions`, `employee_departments`, dan `employee_bureaus` (dipindahkan ke hierarki Master Data bersama pada 0060).

## Kolom lama yang masih ada

`applications.phone_number`, `current_position`, `current_unit` adalah kolom lama (kosong pada lamaran baru). Dipertahankan karena data riwayat lamaran lama mungkin masih memakainya.

## Konkurensi

Aturan idempotensi, kunci baris, dan advisory lock untuk tiap alur dijelaskan di [concurrency.md](concurrency.md). Tabel `idempotency_keys` menyimpan respons yang bisa diulang untuk permintaan pembuatan (kunci dihapus otomatis setelah 48 jam).
