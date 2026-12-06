import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { apiRequest } from '../../api'
import { queryKeys } from '../../query/queryKeys'
import { DEFAULT_THEME_ID, THEMES } from '../../themeCatalog'
import { applyTheme } from '../../theme'

/** Khusus super admin: memilih tema tampilan yang berlaku untuk semua pengguna. */
export default function ThemeManager() {
  const queryClient = useQueryClient()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const themeQuery = useQuery({ queryKey: queryKeys.publicTheme, queryFn: () => apiRequest('/theme') })
  const activeId = themeQuery.data?.theme ?? DEFAULT_THEME_ID

  const saveMutation = useMutation({
    mutationFn: (themeId) => apiRequest('/admin/theme', {
      method: 'PUT',
      body: JSON.stringify({ theme: themeId }),
    }),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKeys.publicTheme, { theme: result.theme })
      applyTheme(result.theme, { animate: true })
      setError('')
      setNotice(result.message)
    },
    onError: (mutationError) => {
      setNotice('')
      setError(mutationError.message)
    },
  })

  return (
    <section className="theme-manager" aria-labelledby="theme-manager-title">
      <header className="theme-manager-heading">
        <div>
          <span className="theme-manager-kicker">Pengaturan tampilan</span>
          <h2 id="theme-manager-title">Tema Aplikasi</h2>
          <p>
            Tema yang dipilih berlaku untuk halaman lamaran pelamar dan dashboard admin, dan dilihat semua pengguna.
            Hanya super admin yang dapat mengubah tema.
          </p>
        </div>
        <span className="theme-manager-active">
          Aktif: <strong>{THEMES.find((theme) => theme.id === activeId)?.name ?? 'Basic'}</strong>
        </span>
      </header>

      {error && <p className="admin-alert error" role="alert">{error}</p>}
      {notice && !error && <p className="theme-manager-notice" role="status">{notice}</p>}

      <div className="theme-grid">
        {THEMES.map((theme) => {
          const isActive = theme.id === activeId
          const [bg, brand, accent, ink] = theme.swatches
          return (
            <article className={`theme-card${isActive ? ' is-active' : ''}`} key={theme.id}>
              <div className="theme-preview" style={{ background: bg }} aria-hidden="true">
                <div className="theme-preview-bar" style={{ background: brand }}>
                  <span style={{ background: accent }} />
                </div>
                <div className="theme-preview-body">
                  <span className="theme-preview-line" style={{ background: ink }} />
                  <span className="theme-preview-line short" style={{ background: ink }} />
                  <span className="theme-preview-chip" style={{ background: accent }} />
                </div>
                <div className="theme-preview-swatches">
                  {theme.swatches.map((color) => (
                    <i key={color} style={{ background: color }} />
                  ))}
                </div>
              </div>
              <div className="theme-card-body">
                <div className="theme-card-title">
                  <h3>{theme.name}</h3>
                  {isActive && <span className="theme-card-badge"><Check aria-hidden="true" size={13} /> Aktif</span>}
                </div>
                <span className="theme-card-genre">{theme.genre}</span>
                <p>{theme.description}</p>
                <button
                  className="theme-apply-button"
                  disabled={isActive || saveMutation.isPending}
                  onClick={() => saveMutation.mutate(theme.id)}
                  type="button"
                >
                  {isActive ? 'Sedang dipakai' : 'Terapkan tema'}
                </button>
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}
