import { DEFAULT_PALETTE_ID, DEFAULT_THEME_ID, PALETTES, THEMES } from './themeCatalog'

const KNOWN_THEME_IDS = new Set(THEMES.map((theme) => theme.id))
const KNOWN_PALETTE_IDS = new Set(PALETTES.map((palette) => palette.id))

/**
 * Menerapkan tema desain dan palet warna ke seluruh halaman (pelamar dan admin).
 * Tema dan palet disimpan sebagai atribut data-* pada <html>; `animate` memberi transisi halus,
 * dilewati pada pemuatan pertama dan bila pengguna meminta gerak dikurangi.
 */
export function applyTheme(themeId, { palette, animate = false } = {}) {
  const root = document.documentElement
  const nextTheme = KNOWN_THEME_IDS.has(themeId) ? themeId : DEFAULT_THEME_ID
  const nextPalette = KNOWN_PALETTE_IDS.has(palette) ? palette : DEFAULT_PALETTE_ID
  if (root.dataset.theme === nextTheme && root.dataset.palette === nextPalette) return

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (animate && root.dataset.theme !== undefined && !reduceMotion) {
    root.classList.add('theme-switching')
    window.clearTimeout(applyTheme.timer)
    applyTheme.timer = window.setTimeout(() => root.classList.remove('theme-switching'), 700)
  }
  root.dataset.theme = nextTheme
  root.dataset.palette = nextPalette
}
