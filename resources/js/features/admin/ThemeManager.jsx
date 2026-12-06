import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { apiRequest } from '../../api'
import { queryKeys } from '../../query/queryKeys'
import { DEFAULT_PALETTE_ID, DEFAULT_THEME_ID, PALETTES, THEMES } from '../../themeCatalog'
import { applyTheme } from '../../theme'

/** Khusus super admin: memilih tema desain dan palet warna yang berlaku untuk semua pengguna. */
export default function ThemeManager() {
  const queryClient = useQueryClient()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // Palet yang sedang dipilih pada tiap kartu tema (sebelum diterapkan).
  const [draftPalettes, setDraftPalettes] = useState({})
  const themeQuery = useQuery({ queryKey: queryKeys.publicTheme, queryFn: () => apiRequest('/theme') })
  const activeTheme = themeQuery.data?.theme ?? DEFAULT_THEME_ID
  const activePalette = themeQuery.data?.palette ?? DEFAULT_PALETTE_ID

  const saveMutation = useMutation({
    mutationFn: ({ theme, palette }) => apiRequest('/admin/theme', {
      method: 'PUT',
      body: JSON.stringify({ theme, palette }),
    }),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKeys.publicTheme, { theme: result.theme, palette: result.palette })
      applyTheme(result.theme, { palette: result.palette, animate: true })
      setError('')
      setNotice(result.message)
    },
    onError: (mutationError) => {
      setNotice('')
      setError(mutationError.message)
    },
  })

  const activeThemeName = THEMES.find((theme) => theme.id === activeTheme)?.name ?? 'Basic'
  const activePaletteName = PALETTES.find((palette) => palette.id === activePalette)?.name ?? 'Biru Navy'

  return (
    <section className="theme-manager" aria-labelledby="theme-manager-title">
      <header className="theme-manager-heading">
        <div>
          <span className="theme-manager-kicker">Pengaturan tampilan</span>
          <h2 id="theme-manager-title">Tema Aplikasi</h2>
          <p>
            Tema menentukan desain (bentuk, bayangan, font, dan gaya tombol), sedangkan palet menentukan warnanya.
            Pilihan yang diterapkan berlaku untuk halaman pelamar dan admin, dan dilihat semua pengguna.
            Hanya super admin yang dapat mengubah tema.
          </p>
        </div>
        <span className="theme-manager-active">
          Aktif: <strong>{activeThemeName}</strong> · {activePaletteName}
        </span>
      </header>

      {error && <p className="admin-alert error" role="alert">{error}</p>}
      {notice && !error && <p className="theme-manager-notice" role="status">{notice}</p>}

      <div className="theme-grid">
        {THEMES.map((theme) => {
          const isThemeActive = theme.id === activeTheme
          const selectedPalette = draftPalettes[theme.id] ?? (isThemeActive ? activePalette : DEFAULT_PALETTE_ID)
          const isApplied = isThemeActive && selectedPalette === activePalette
          return (
            <article className={`theme-card${isThemeActive ? ' is-active' : ''}`} key={theme.id}>
              <div className="theme-preview" data-theme={theme.id} data-palette={selectedPalette} aria-hidden="true">
                <div className="theme-preview-bar">
                  <span />
                  <span />
                </div>
                <div className="theme-preview-surface">
                  <span className="theme-preview-line" />
                  <span className="theme-preview-line short" />
                  <span className="theme-preview-btn">Lamar</span>
                </div>
              </div>
              <div className="theme-card-body">
                <div className="theme-card-title">
                  <h3>{theme.name}</h3>
                  {isThemeActive && <span className="theme-card-badge"><Check aria-hidden="true" size={13} /> Aktif</span>}
                </div>
                <span className="theme-card-genre">{theme.genre}</span>
                <p>{theme.description}</p>

                <div className="theme-palette-picker" role="radiogroup" aria-label={`Palet warna untuk ${theme.name}`}>
                  {PALETTES.map((palette) => {
                    const checked = selectedPalette === palette.id
                    return (
                      <button
                        aria-checked={checked}
                        aria-label={palette.name}
                        className={`theme-palette-option${checked ? ' is-selected' : ''}`}
                        key={palette.id}
                        onClick={() => setDraftPalettes((current) => ({ ...current, [theme.id]: palette.id }))}
                        role="radio"
                        title={palette.description}
                        type="button"
                      >
                        <span className="theme-palette-dots" aria-hidden="true">
                          {palette.swatches.map((color) => <i key={color} style={{ background: color }} />)}
                        </span>
                        <span className="theme-palette-name">{palette.name}</span>
                      </button>
                    )
                  })}
                </div>

                <button
                  className="theme-apply-button"
                  disabled={isApplied || saveMutation.isPending}
                  onClick={() => saveMutation.mutate({ theme: theme.id, palette: selectedPalette })}
                  type="button"
                >
                  {isApplied ? 'Sedang dipakai' : 'Terapkan'}
                </button>
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}
