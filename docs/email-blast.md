# Blast gmail / Resend

Menu **Blast gmail** tersedia untuk Super Admin di `/admin/blast-gmail`, termasuk melalui **Lainnya** pada mobile. Nama menu mengikuti kebutuhan produk; pengiriman menggunakan Resend dan mendukung alamat penerima selain Gmail.

## Aktivasi produksi

1. Verifikasi domain atau subdomain milik organisasi di Resend. Tambahkan record DNS SPF/DKIM yang diberikan Resend. Alamat `@gmail.com` tidak bisa digunakan sebagai domain pengirim organisasi.
2. Buat API key Resend dengan izin mengirim email, idealnya dibatasi ke domain pengirim tersebut.
3. Isi variabel berikut dalam `.env.production` di server. Jangan masukkan key ke frontend, Git, atau log.

   ```dotenv
   RESEND_ENABLED=true
   RESEND_API_KEY=re_REPLACE_WITH_SECRET
   RESEND_FROM_EMAIL="Talent Mobility <notifikasi@domain-terverifikasi.example>"
   RESEND_REPLY_TO=hr@domain-organisasi.example
   APP_PUBLIC_URL=https://alamat-aplikasi.example
   ```

   `RESEND_REPLY_TO` opsional; alamat pengirim dan `APP_PUBLIC_URL` wajib. Compose meneruskan konfigurasi ini ke backend. Terapkan melalui prosedur deploy standar (`docs/release.md`); perubahan environment memerlukan pembuatan ulang container, bukan hanya restart proses.
4. Buka menu Blast gmail dan pastikan indikator menunjukkan konfigurasi tersedia. Indikator memeriksa kelengkapan konfigurasi lokal, bukan status verifikasi domain di Resend.
5. Untuk uji nyata, pilih hanya akun uji yang alamat emailnya Anda kuasai, isi pesan uji, periksa pratinjau, centang konfirmasi, lalu kirim. Periksa penerimaan email dan dashboard Resend sebelum blast ke pendaftar sungguhan.

Staging tidak menerima variabel Resend melalui Compose secara default sehingga salinan data produksi tidak menyebabkan pengiriman nyata. Tanpa key dan `RESEND_ENABLED=true`, endpoint pengiriman manual menolak permintaan dan worker tidak berjalan. Pengaturan otomatisasi tetap dapat disiapkan.

## Blast umum dan pengingat NIK

- Subjek dan pesan dapat diubah untuk kebutuhan umum. Variabel yang didukung: `{{nama}}`, `{{link_profil}}`, `{{link_lamaran}}`. Salam dan tautan akun ditambahkan otomatis.
- Filter **Belum mengisi NIK** hanya menampilkan pendaftar aktif dengan NIK kosong. Nilai NIK tidak dikirim ke menu ini. Filter **Semua pendaftar aktif** juga dapat dipilih.
- Penerima dipilih secara eksplisit, maksimal 500 per blast. Pilihan tetap ada saat berpindah halaman atau melakukan pencarian; mengubah filter mengosongkan pilihan. Tanpa email, akun tidak dapat dipilih.
- Pilih **Kirim sekarang** atau **Jadwalkan sekali kirim**. Tanggal dan jam selalu ditafsirkan sebagai WIB, terlepas dari zona waktu perangkat. Database menyimpan instant sebagai `timestamptz`.
- Saat blast dibuat, filter, alamat email, dan keaktifan diperiksa server. Sebelum pengiriman diperiksa lagi: penerima yang sudah mengisi NIK, email berubah, atau akun dinonaktifkan akan dilewati. Pendaftar baru tidak otomatis ditambahkan ke blast terjadwal.
- Jadwal dijalankan oleh worker aplikasi dari antrean persisten PostgreSQL. Restart tidak menghilangkan jadwal. Saat server mati pada waktu terjadwal, pengiriman menyusul setelah server hidup. Pengiriman bertahap, bukan jaminan semua email tiba tepat pada menit yang dipilih.
- **Batalkan antrean** membatalkan penerima yang belum diproses. Email yang sedang dikirim atau sudah diterima Resend tidak dapat ditarik kembali.

## Otomatisasi status

Otomatisasi awalnya nonaktif, dengan Wawancara sebagai tahap terpilih. Super Admin dapat memilih tahap lain dan mengatur subjek serta pengantar pesan. Perubahan status melalui admin, Kadiv, atau Kadep tetap mengikuti otorisasi dan hierarki yang sudah ada.

Email dibuat dalam transaksi database yang sama dengan perubahan status. Isinya mencakup unit tujuan, perubahan status sebelum → sesudah, dan catatan yang diberikan saat perubahan tersebut. **Nama admin tidak dicantumkan.** Komentar tanpa perubahan status tidak memicu email. Mengaktifkan otomatisasi tidak mengirim ulang seluruh riwayat lama.

Email keputusan Diterima / Tidak lolos ditahan hingga tanggal mulai pengumuman batch di WIB. Jika status berubah lagi sebelum email dikirim, email lama dilewati. Menonaktifkan otomatisasi atau menghapus tahap dari pilihan menahan email terkait yang belum dikirim; mengaktifkannya kembali melanjutkan antrean yang masih relevan. Pesan yang sudah masuk antrean mempertahankan isi ketika dibuat.

## Keandalan dan riwayat

Setiap penerima mendapat satu email terpisah; tidak menggunakan daftar CC/BCC. Riwayat menampilkan antrean, percobaan, diterima Resend, gagal, atau dilewati. **Diterima Resend** berarti penyedia menerima permintaan, bukan bukti email tiba di inbox. Bounce/delivery dapat diperiksa di dashboard Resend menggunakan ID penyedia yang tersimpan pada API riwayat. Webhook delivery belum termasuk implementasi ini.

Permintaan blast memakai `Idempotency-Key` agar pengulangan request yang sama tidak membuat kampanye ganda. Setiap email memiliki UUID tersendiri untuk deduplikasi lintas environment, payload yang tidak berubah setelah percobaan pertama, serta lease persisten. Error jaringan, HTTP 429, 408, dan 5xx dicoba ulang dengan jeda, maksimal 8 percobaan dan dalam jendela 23 jam. Setelah jendela aman terlewati, riwayat menunjukkan gagal; periksa Resend sebelum membuat blast baru. Percobaan ulang normal mengikuti `Retry-After` jika tersedia. Worker mengirim paling cepat satu email per detik dan hanya berjalan saat layanan diaktifkan.

Referensi: [API pengiriman Resend](https://resend.com/docs/api-reference/emails/send-email), [idempotency 24 jam](https://resend.com/docs/dashboard/emails/idempotency-keys), [verifikasi domain](https://resend.com/docs/dashboard/domains/introduction).
