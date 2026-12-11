import { useState } from 'react'
import { IdCard, KeyRound, Mail } from 'lucide-react'
import Brand from '../../components/Brand'
import PasswordInput from '../../components/PasswordInput'
import PasswordRequirements from '../../components/PasswordRequirements'
import { meetsPasswordRequirements } from '../../components/passwordValidation'
import { cleanNikInput, validateNik } from '../account/nikValidation'
import { apiRequest } from '../../api'

function accountNeedsProfileCompletion(session) {
  const isApplicant = Boolean(session?.applicant && !session?.admin)
  const account = session?.admin ?? session?.applicant
  if (!account) return false
  return !account.email || (isApplicant && !account.nik)
}

export default function FirstLoginPasswordChange({ onComplete, onLogout, session }) {
  const initialAccount = session?.admin ?? session?.applicant
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [pendingSession, setPendingSession] = useState(() => (
    initialAccount && !initialAccount.must_change_password && accountNeedsProfileCompletion(session) ? session : null
  ))
  const [email, setEmail] = useState(() => initialAccount?.email || '')
  const [nik, setNik] = useState(() => cleanNikInput(initialAccount?.nik || ''))
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  const pendingIsApplicant = Boolean(pendingSession?.applicant && !pendingSession?.admin)
  const pendingAccount = pendingSession?.admin ?? pendingSession?.applicant
  const needsEmail = Boolean(pendingAccount && !pendingAccount.email)
  const needsNik = Boolean(pendingIsApplicant && pendingAccount && !pendingAccount.nik)
  const nikCheck = validateNik(nik, { required: true })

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
      const nextSession = await apiRequest('/session')
      const nextAccount = nextSession?.admin ?? nextSession?.applicant
      if (!nextSession || nextAccount?.must_change_password) {
        throw new Error('Kata sandi belum berhasil diperbarui. Silakan coba lagi.')
      }
      if (accountNeedsProfileCompletion(nextSession)) {
        setEmail(nextAccount?.email || '')
        setNik(cleanNikInput(nextAccount?.nik || ''))
        setPendingSession(nextSession)
        return
      }
      onComplete(nextSession)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleProfileSubmit(event) {
    event.preventDefault()
    if (!pendingSession || !pendingAccount) return
    const trimmedEmail = email.trim()
    if (needsEmail && !trimmedEmail) {
      setError('Alamat Gmail wajib diisi.')
      return
    }
    const cleanedNik = cleanNikInput(nik)
    if (needsNik) {
      const check = validateNik(cleanedNik, { required: true })
      if (!check.valid) {
        setError(check.message)
        return
      }
    }
    setError('')
    setIsSubmitting(true)
    try {
      const payload = { name: pendingAccount.name }
      if (needsEmail) payload.email = trimmedEmail
      if (needsNik) payload.nik = cleanedNik
      await apiRequest('/account/profile', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      })
      const updatedSession = await apiRequest('/session')
      if (!updatedSession || accountNeedsProfileCompletion(updatedSession)) {
        throw new Error('Data profil belum berhasil disimpan. Silakan coba lagi.')
      }
      onComplete(updatedSession)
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
                <span aria-hidden="true" className="first-login-icon">
                  {needsNik && !needsEmail ? <IdCard size={22} /> : <Mail size={22} />}
                </span>
                <div>
                  <h1 id="first-login-title">
                    {needsEmail && needsNik
                      ? 'Lengkapi alamat Gmail & NIK'
                      : needsNik
                        ? 'Lengkapi NIK Anda'
                        : 'Lengkapi alamat Gmail'}
                  </h1>
                  <p>
                    {needsEmail && needsNik
                      ? 'Silakan isi alamat Gmail aktif dan NIK 16 digit sesuai KTP sebelum melanjutkan.'
                      : needsNik
                        ? 'Untuk melengkapi data karyawan, silakan isi NIK 16 digit sesuai KTP sebelum melanjutkan.'
                        : 'Silakan isi alamat Gmail aktif.'}
                  </p>
                </div>
              </header>
              <form className="account-settings-form first-login-form" onSubmit={(event) => void handleProfileSubmit(event)}>
                {needsEmail ? (
                  <label><span>Alamat Gmail <em>*</em></span>
                    <input
                      autoComplete="email"
                      maxLength={254}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="contoh@gmail.com"
                      required
                      type="email"
                      value={email}
                    />
                  </label>
                ) : pendingAccount?.email ? (
                  <label><span>Alamat Gmail (tersimpan)</span>
                    <input readOnly value={pendingAccount.email} />
                  </label>
                ) : null}
                {needsNik && (
                  <label><span>NIK (16 digit KTP) <em>*</em></span>
                    <input
                      autoComplete="off"
                      inputMode="numeric"
                      maxLength={16}
                      onChange={(event) => setNik(cleanNikInput(event.target.value))}
                      placeholder="Contoh: 3578011508950002"
                      required
                      value={nik}
                    />
                    <span className={`account-settings-hint${nik && !nikCheck.valid ? ' error' : ''}`}>
                      {nik
                        ? (nikCheck.valid ? 'Format NIK valid (16/16 digit).' : `${nikCheck.message}`)
                        : `${nik.length}/16 digit angka sesuai KTP.`}
                    </span>
                  </label>
                )}
                {error && <p className="login-error" role="alert">{error}</p>}
                <div className="first-login-actions">
                  <button className="apply-button" disabled={isSubmitting} type="submit">
                    {isSubmitting ? 'Menyimpan...' : 'Simpan & lanjutkan'}
                  </button>
                  <button className="first-login-logout" disabled={isSubmitting} onClick={() => void handleLogout()} type="button">
                    Keluar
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
