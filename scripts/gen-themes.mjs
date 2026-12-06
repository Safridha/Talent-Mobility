// Membuat palet warna dan katalog tema dari resources/css/App.css.
//
// Langkah 1 (sekali, sudah dijalankan): setiap warna hex di App.css diganti menjadi var(--c-<hex>),
//   sehingga selector, layout, dan isi halaman tidak berubah; hanya nilai variabelnya yang bisa diganti.
// Langkah 2 (setiap dijalankan):
//   - resources/css/themes.css: nilai warna untuk tiap palet (biru = asli, ungu, hijau).
//   - resources/js/themeCatalog.js: daftar tema desain dan palet untuk menu admin.
// Gaya desain tiap tema (bentuk, border, bayangan, font) ditulis tangan di resources/css/theme-styles.css.
//
// Jalankan: node scripts/gen-themes.mjs
// Jangan edit themes.css / themeCatalog.js secara manual.

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const appCssPath = resolve(root, 'resources/css/App.css')
const themesCssPath = resolve(root, 'resources/css/themes.css')
const catalogPath = resolve(root, 'resources/js/themeCatalog.js')

// Palet warna. `null` = nilai asli di App.css.
const PALETTES = [
  { id: 'biru', name: 'Biru Navy', description: 'Warna asli aplikasi: navy dan biru.', tune: null },
  { id: 'ungu', name: 'Ungu Lavender', description: 'Ungu lembut dengan permukaan keabu-abuan kebiruan.', tune: { brandHue: 262, brandSatMul: 0.95, neutralHue: 265, neutralSat: 0.14 } },
  { id: 'hijau', name: 'Hijau Zamrud', description: 'Hijau zamrud yang segar dengan permukaan hijau muda.', tune: { brandHue: 158, brandSatMul: 0.95, neutralHue: 160, neutralSat: 0.1 } },
]

// Tema desain. Gaya visualnya ada di theme-styles.css (selector [data-theme="<id>"]).
const THEMES = [
  { id: 'default', name: 'Basic', genre: 'Klasik · Bersih', description: 'Tampilan dasar aplikasi, dipakai sebagai tema default.' },
  { id: 'glass', name: 'Glass', genre: 'Glassmorphism · Kaca buram', description: 'Permukaan kaca transparan dengan blur dan latar gradasi lembut.' },
  { id: 'neo', name: 'Neo Brutal', genre: 'Neo-brutalism · Tegas', description: 'Border tebal, bayangan keras, sudut tajam, dan warna mencolok.' },
  { id: 'futur', name: 'Futuristik', genre: 'Sci-fi · Neon', description: 'Garis neon bercahaya, sudut tajam, dan huruf kapital berjarak lebar.' },
  { id: 'soft', name: 'Soft UI', genre: 'Neumorphism · Lembut', description: 'Bayangan timbul lembut dengan permukaan menyatu dengan latar.' },
  { id: 'retro', name: 'Retro Y2K', genre: 'Retro · Playful', description: 'Sudut membulat, tombol gradasi, dan kesan era 2000-an yang ceria.' },
  { id: 'editorial', name: 'Editorial', genre: 'Majalah · Serif', description: 'Judul serif, garis tipis, dan tata letak berkesan cetak.' },
  { id: 'minimal', name: 'Minimalis', genre: 'Minimalis · Datar', description: 'Tanpa bayangan, garis halus, dan ruang kosong yang lapang.' },
  { id: 'paper', name: 'Kertas', genre: 'Buku catatan · Hangat', description: 'Latar kertas bergaris, border putus-putus, dan nuansa buku catatan.' },
  { id: 'aurora', name: 'Aurora', genre: 'Gradasi hidup · Animasi', description: 'Latar gradasi yang bergerak pelan dengan kartu putih lembut.' },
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

// Warna biru (hue 185–275) dipindah ke brandHue; warna netral (saturasi rendah) ke neutralHue.
// Warna semantik (merah, hijau, amber) tidak diubah agar status tetap terbaca. Lightness dipertahankan.
function transform(hex, tune) {
  if (!tune) return hex
  const { h, s, l } = hexToHsl(hex)
  if (s < 0.2) return hslToHex(tune.neutralHue, tune.neutralSat, l)
  if (h >= 185 && h <= 275) return hslToHex(tune.brandHue, Math.min(1, s * tune.brandSatMul), l)
  return hex
}

// Langkah 1: ganti hex di App.css dengan variabel (hanya jika masih ada hex).
let appCss = readFileSync(appCssPath, 'utf8')
const converted = appCss.replace(/#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})(?![0-9a-fA-F])/g, (_, hex) => `var(--c-${expandHex(hex).toLowerCase()})`)
if (converted !== appCss) {
  writeFileSync(appCssPath, converted)
  appCss = converted
}

// Semua variabel warna yang dipakai App.css (sumber kebenaran untuk tiap palet).
const colorVars = [...new Set([...appCss.matchAll(/--c-([0-9a-f]{6})\b/g)].map((m) => m[1]))].sort()

// Langkah 2: themes.css berisi nilai tiap palet. Palet biru = nilai asli dan juga menjadi default :root.
const header = '/* Dibuat oleh scripts/gen-themes.mjs. Jangan edit manual. */'
let themesCss = `${header}\n:root {\n${colorVars.map((hex) => `  --c-${hex}: #${hex};`).join('\n')}\n}\n`
for (const palette of PALETTES) {
  themesCss += `\n[data-palette="${palette.id}"] {\n${colorVars.map((hex) => `  --c-${hex}: #${transform(hex, palette.tune)};`).join('\n')}\n}\n`
}
writeFileSync(themesCssPath, themesCss)

// Langkah 3: katalog untuk UI admin. Pratinjau memakai empat warna inti palet.
const swatchesFor = (palette) => DEFAULT_SWATCH_HEXES.map((hex) => `#${transform(hex, palette.tune)}`)
const catalog = {
  themes: THEMES,
  palettes: PALETTES.map((palette) => ({ id: palette.id, name: palette.name, description: palette.description, swatches: swatchesFor(palette) })),
}
const catalogJs = `${header}\nexport const DEFAULT_THEME_ID = 'default'\nexport const DEFAULT_PALETTE_ID = 'biru'\n\nexport const THEMES = ${JSON.stringify(catalog.themes, null, 2)}\n\nexport const PALETTES = ${JSON.stringify(catalog.palettes, null, 2)}\n`
writeFileSync(catalogPath, catalogJs)

console.log(`colorVars=${colorVars.length} palettes=${PALETTES.length} themes=${THEMES.length}`)
