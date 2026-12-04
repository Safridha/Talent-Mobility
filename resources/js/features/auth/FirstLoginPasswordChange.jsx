import { useState } from 'react'
import { KeyRound, Mail } from 'lucide-react'
import Brand from '../../components/Brand'
import PasswordInput from '../../components/PasswordInput'
import PasswordRequirements from '../../components/PasswordRequirements'
import { meetsPasswordRequirements } from '../../components/passwordValidation'
import { apiRequest } from '../../api'

export default function FirstLoginPasswordChange({ onComplete, onLogout }) {
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [pendingSession, setPendingSession] = useState(null)
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    if (newPassword !== confirmPassword) {
      setError('Konfirmasi kata sandi tidak sama.')
      return
    }
    if (!meetsPasswordRequirements(newPassword)) {
      setError('Kata sandi belum memenuhi semua persyaratan.')
      return
    }

    setIsSubmitting(true)
    try {
      await apiRequest('/account/password', {
        method: 'POST',
        body: JSON.stringify({ new_password: newPassword }),
      })
      const session = await apiRequest('/session')
      if (!session || session.applicant?.must_change_password) {
        throw new Error('Kata sandi belum berhasil diperbarui. Silakan coba lagi.')
      }
      if (!session.applicant?.email) {
        setPendingSession(session)
        return
      }
      onComplete(session)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleEmailSubmit(event) {
    event.preventDefault()
    if (!pendingSession) return
    const trimmed = email.trim()
    if (!trimmed) {
      onComplete(pendingSession)
      return
    }
    setError('')
    setIsSubmitting(true)
    try {
      await apiRequest('/account/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name: pendingSession.applicant.name, email: trimmed }),
      })
      const updatedSession = await apiRequest('/session')
      onComplete(updatedSession || pendingSession)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleLogout() {
    setError('')
    try {
      await onLogout()
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  return (
    <main className="app-shell">
      <header className="site-header"><div className="header-inner"><Brand /></div></header>
      <div className="page-content first-login-page">
        <section aria-labelledby="first-login-title" className="detail-modal first-login-card">
          {pendingSession ? (
            <>
              <header className="first-login-heading">
                <span aria-hidden="true" className="first-login-icon"><Mail size={22} /></span>
                <div>
                  <h1 id="first-login-title">Tambahkan alamat Gmail</h1>
                  <p>Kata sandi berhasil diperbarui. Silakan isi alamat Gmail aktif Anda untuk informasi dan pemulihan akun (opsional).</p>
                </div>
              </header>
              <form className="account-settings-form first-login-form" onSubmit={(event) => void handleEmailSubmit(event)}>
                <label>Alamat Gmail (opsional)
                  <input
                    autoComplete="email"
                    maxLength={254}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="contoh@gmail.com"
                    type="email"
                    value={email}
                  />
                </label>
                {error && <p className="login-error" role="alert">{error}</p>}
                <div className="first-login-actions">
                  <button className="apply-button" disabled={isSubmitting} type="submit">
                    {isSubmitting ? 'Menyimpan...' : 'Simpan & lanjutkan'}
                  </button>
                  <button className="first-login-logout" disabled={isSubmitting} onClick={() => onComplete(pendingSession)} type="button">
                    Lewati dulu
                  </button>
                </div>
              </form>
            </>
          ) : (
            <>
              <header className="first-login-heading">
                <span aria-hidden="true" className="first-login-icon"><KeyRound size={22} /></span>
                <div>
                  <h1 id="first-login-title">Ganti kata sandi awal</h1>
                  <p>Anda masuk dengan kata sandi awal dari administrator. Demi keamanan, buat kata sandi baru sebelum melanjutkan.</p>
                </div>
              </header>
              <form className="account-settings-form first-login-form" onSubmit={(event) => void handleSubmit(event)}>
                <label>Kata sandi baru
                  <PasswordInput autoComplete="new-password" maxLength={128} minLength={8} onChange={(event) => setNewPassword(event.target.value)} required value={newPassword} />
                </label>
                <label>Konfirmasi kata sandi baru
                  <PasswordInput autoComplete="new-password" maxLength={128} onChange={(event) => setConfirmPassword(event.target.value)} required value={confirmPassword} />
                </label>
                <PasswordRequirements confirmation={confirmPassword} password={newPassword} />
                {error && <p className="login-error" role="alert">{error}</p>}
                <div className="first-login-actions">
                  <button className="apply-button" disabled={isSubmitting} type="submit">
                    {isSubmitting ? 'Menyimpan...' : 'Simpan kata sandi baru'}
                  </button>
                  <button className="first-login-logout" disabled={isSubmitting} onClick={() => void handleLogout()} type="button">
                    Keluar
                  </button>
                </div>
              </form>
            </>
          )}
        </section>
      </div>
    </main>
  )
}
