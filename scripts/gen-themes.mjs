// Membuat tema tampilan dari resources/css/App.css.
//
// Langkah 1 (sekali): setiap warna hex di App.css diganti menjadi var(--c-<hex>), sehingga
//   selector, layout, dan isi halaman tidak berubah. Hanya nilai warnanya yang bisa diganti tema.
// Langkah 2 (setiap dijalankan): menulis resources/css/themes.css (nilai bawaan + satu blok per tema)
//   dan resources/js/themeCatalog.js (daftar tema untuk menu admin).
//
// Jalankan: node scripts/gen-themes.mjs
// Jangan edit themes.css / themeCatalog.js secara manual: ubah definisi tema di sini lalu jalankan ulang.

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const appCssPath = resolve(root, 'resources/css/App.css')
const themesCssPath = resolve(root, 'resources/css/themes.css')
const catalogPath = resolve(root, 'resources/js/themeCatalog.js')

// Warna hue "biru" (185–275) di-remap ke brandHue; warna netral (saturasi rendah) ke neutralHue;
// warna semantik (merah, hijau, amber) tidak diubah hue-nya agar status tetap terbaca.
// Lightness tiap warna dipertahankan, jadi kontras teks terhadap latar tidak berubah.
const THEMES = [
  { id: 'ocean', name: 'Samudra', genre: 'Laut · Biru kehijauan', description: 'Biru laut yang tenang dengan sentuhan cyan.', brandHue: 196, brandSatMul: 1.15, neutralHue: 200, neutralSat: 0.14 },
  { id: 'hutan', name: 'Hutan', genre: 'Alam · Hijau', description: 'Nuansa hijau hutan yang sejuk dan menenangkan.', brandHue: 150, brandSatMul: 0.95, neutralHue: 150, neutralSat: 0.1 },
  { id: 'senja', name: 'Senja', genre: 'Hangat · Oranye', description: 'Warna senja yang hangat dan bersemangat.', brandHue: 18, brandSatMul: 1.05, neutralHue: 22, neutralSat: 0.16 },
  { id: 'lavender', name: 'Lavender', genre: 'Lembut · Ungu', description: 'Ungu pastel yang lembut untuk tampilan santai.', brandHue: 262, brandSatMul: 0.95, neutralHue: 265, neutralSat: 0.14 },
  { id: 'mawar', name: 'Mawar', genre: 'Feminin · Merah muda', description: 'Merah muda mawar dengan kesan ramah.', brandHue: 335, brandSatMul: 0.95, neutralHue: 330, neutralSat: 0.12 },
  { id: 'mint', name: 'Mint', genre: 'Segar · Teal', description: 'Teal mint yang segar dan modern.', brandHue: 172, brandSatMul: 0.9, neutralHue: 175, neutralSat: 0.1 },
  { id: 'sahara', name: 'Sahara', genre: 'Earthy · Cokelat', description: 'Nuansa pasir dan tanah yang hangat dan tenang.', brandHue: 30, brandSatMul: 0.55, neutralHue: 35, neutralSat: 0.2 },
  { id: 'neon', name: 'Neon', genre: 'Futuristik · Magenta', description: 'Magenta neon yang tegas dan energik.', brandHue: 292, brandSatMul: 1.6, neutralHue: 280, neutralSat: 0.22 },
  { id: 'emas', name: 'Emas', genre: 'Elegan · Kuning keemasan', description: 'Aksen emas yang elegan untuk tampilan formal.', brandHue: 42, brandSatMul: 0.9, neutralHue: 45, neutralSat: 0.14 },
  { id: 'monokrom', name: 'Monokrom', genre: 'Minimalis · Abu-abu', description: 'Hitam, putih, dan abu-abu tanpa warna.', brandHue: 0, brandSatMul: 0, neutralHue: 0, neutralSat: 0 },
]

const DEFAULT_SWATCH_HEXES = ['f7f9fc', '1e3a8a', '2563eb', '172033']

function expandHex(hex) {
  return hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex
}

function hexToHsl(hex) {
  const r = parseInt(hex.slice(0, 2), 16) / 255
  const g = parseInt(hex.slice(2, 4), 16) / 255
  const b = parseInt(hex.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
  }
  return { h, s, l }
}

function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const hp = (((h % 360) + 360) % 360) / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  let [r, g, b] = [0, 0, 0]
  if (hp < 1) [r, g, b] = [c, x, 0]
  else if (hp < 2) [r, g, b] = [x, c, 0]
  else if (hp < 3) [r, g, b] = [0, c, x]
  else if (hp < 4) [r, g, b] = [0, x, c]
  else if (hp < 5) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const m = l - c / 2
  return [r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')
}

function transform(hex, theme) {
  if (!theme) return hex
  const { h, s, l } = hexToHsl(hex)
  if (s < 0.2) return hslToHex(theme.neutralHue, theme.neutralSat, l)
  if (h >= 185 && h <= 275) return hslToHex(theme.brandHue, Math.min(1, s * theme.brandSatMul), l)
  return hex
}

// Langkah 1: ganti hex di App.css dengan variabel (hanya jika masih ada hex).
let appCss = readFileSync(appCssPath, 'utf8')
const converted = appCss.replace(/#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})(?![0-9a-fA-F])/g, (_, hex) => `var(--c-${expandHex(hex).toLowerCase()})`)
if (converted !== appCss) {
  writeFileSync(appCssPath, converted)
  appCss = converted
}

// Daftar warna yang dipakai App.css (sumber kebenaran untuk setiap variabel tema).
const colorVars = [...new Set([...appCss.matchAll(/--c-([0-9a-f]{6})\b/g)].map((m) => m[1]))].sort()

// Langkah 2: themes.css
const header = '/* Dibuat oleh scripts/gen-themes.mjs. Jangan edit manual. */'
let themesCss = `${header}\n:root {\n${colorVars.map((hex) => `  --c-${hex}: #${hex};`).join('\n')}\n}\n`
for (const theme of THEMES) {
  themesCss += `\nhtml[data-theme="${theme.id}"] {\n${colorVars.map((hex) => `  --c-${hex}: #${transform(hex, theme)};`).join('\n')}\n}\n`
}
themesCss += `
/* Transisi halus saat tema berganti (kelas ditambahkan sebentar oleh applyTheme). */
html.theme-switching,
html.theme-switching *,
html.theme-switching *::before,
html.theme-switching *::after {
  transition: background-color .6s ease, color .6s ease, border-color .6s ease, fill .6s ease, stroke .6s ease, box-shadow .6s ease !important;
}
@media (prefers-reduced-motion: reduce) {
  html.theme-switching,
  html.theme-switching * { transition: none !important; }
}
`
writeFileSync(themesCssPath, themesCss)

// Langkah 3: katalog untuk UI admin (pratinjau memakai empat warna inti tema).
const catalog = [
  { id: 'default', name: 'Basic', genre: 'Klasik · Navy & biru', description: 'Tampilan dasar aplikasi, dipakai sebagai tema default.', swatches: DEFAULT_SWATCH_HEXES },
  ...THEMES.map((theme) => ({
    id: theme.id,
    name: theme.name,
    genre: theme.genre,
    description: theme.description,
    swatches: DEFAULT_SWATCH_HEXES.map((hex) => `#${transform(hex, theme)}`),
  })),
]
const catalogJs = `${header}\nexport const DEFAULT_THEME_ID = 'default'\n\nexport const THEMES = ${JSON.stringify(catalog.map((t) => ({ ...t, swatches: t.swatches.map((c) => (c.startsWith('#') ? c : `#${c}`)) })), null, 2)}\n`
writeFileSync(catalogPath, catalogJs)

console.log(`colorVars=${colorVars.length} themes=${THEMES.length}`)
