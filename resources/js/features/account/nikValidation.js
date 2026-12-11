const VALID_PROVINCE_CODES = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21,
  31, 32, 33, 34, 35, 36,
  51, 52, 53,
  61, 62, 63, 64, 65,
  71, 72, 73, 74, 75, 76,
  81, 82,
  91, 92, 93, 94, 95, 96,
])

const MAX_DAYS_BY_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

export function cleanNikInput(value) {
  return String(value ?? '').replace(/\D/g, '').slice(0, 16)
}

/**
 * Validates a 16-digit Indonesian NIK (Nomor Induk Kependudukan / KTP).
 * When `required` is false, an empty string is allowed.
 */
export function validateNik(raw, { required = true } = {}) {
  const digits = String(raw ?? '').trim()
  if (!digits) {
    return required
      ? { valid: false, message: 'NIK wajib diisi (16 digit angka).' }
      : { valid: true, message: '' }
  }
  if (!/^\d{16}$/.test(digits)) {
    return {
      valid: false,
      message: `NIK harus terdiri dari tepat 16 digit angka (saat ini ${digits.length} digit).`,
    }
  }
  if (/^(\d)\1{15}$/.test(digits)) {
    return { valid: false, message: 'Format NIK tidak valid (tidak boleh semua angka sama).' }
  }

  const province = Number(digits.slice(0, 2))
  const regency = Number(digits.slice(2, 4))
  const district = Number(digits.slice(4, 6))
  const dayRaw = Number(digits.slice(6, 8))
  const month = Number(digits.slice(8, 10))
  const sequence = digits.slice(12, 16)

  if (!VALID_PROVINCE_CODES.has(province)) {
    return { valid: false, message: `Kode provinsi (${digits.slice(0, 2)}) pada NIK tidak valid.` }
  }
  if (regency === 0 || district === 0) {
    return { valid: false, message: 'Kode kabupaten/kota atau kecamatan pada NIK tidak valid.' }
  }
  const day = dayRaw > 40 ? dayRaw - 40 : dayRaw
  if (day < 1 || day > 31 || month < 1 || month > 12) {
    return { valid: false, message: 'Tanggal atau bulan lahir pada NIK tidak valid.' }
  }
  if (day > MAX_DAYS_BY_MONTH[month - 1]) {
    return { valid: false, message: 'Tanggal lahir pada NIK tidak valid untuk bulan tersebut.' }
  }
  if (sequence === '0000') {
    return { valid: false, message: 'Nomor urut registrasi (4 digit terakhir) pada NIK tidak valid.' }
  }

  return { valid: true, message: '' }
}
