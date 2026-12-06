import { DEFAULT_THEME_ID, THEMES } from './themeCatalog'

const KNOWN_THEME_IDS = new Set(THEMES.map((theme) => theme.id))

/**
 * Menerapkan tema ke seluruh halaman (pelamar dan admin) lewat atribut data-theme pada <html>.
 * `animate` memberi transisi halus; dilewati pada pemuatan pertama dan bila pengguna meminta gerak dikurangi.
 */
export function applyTheme(themeId, { animate = false } = {}) {
  const root = document.documentElement
  const nextId = KNOWN_THEME_IDS.has(themeId) ? themeId : DEFAULT_THEME_ID
  if (root.dataset.theme === nextId) return

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (animate && root.dataset.theme !== undefined && !reduceMotion) {
    root.classList.add('theme-switching')
    window.clearTimeout(applyTheme.timer)
    applyTheme.timer = window.setTimeout(() => root.classList.remove('theme-switching'), 700)
  }
  root.dataset.theme = nextId
}
