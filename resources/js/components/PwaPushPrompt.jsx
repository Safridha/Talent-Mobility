import { useEffect, useState } from 'react'
import { BellRing, CheckCircle2, Download, LoaderCircle, Smartphone, X } from 'lucide-react'
import { apiRequest } from '../api'

const STORAGE_KEY = 'talent-mobility:pwa-push-prompt'
const INITIAL_DELAY_MS = 3500
const COOLDOWN_DAYS_BY_DISMISS = [7, 14, 30]
const DAY_MS = 24 * 60 * 60 * 1000

function readPromptState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { dismissedCount: 0, snoozeUntil: 0, neverAsk: false }
    const parsed = JSON.parse(raw)
    return {
      dismissedCount: Number(parsed?.dismissedCount) || 0,
      snoozeUntil: Number(parsed?.snoozeUntil) || 0,
      neverAsk: Boolean(parsed?.neverAsk),
    }
  } catch {
    return { dismissedCount: 0, snoozeUntil: 0, neverAsk: false }
  }
}

function writePromptState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function isRunningStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches
    || window.navigator?.standalone === true
}

function isIosSafari() {
  const ua = window.navigator?.userAgent || ''
  const isIos = /iPad|iPhone|iPod/.test(ua)
    || (window.navigator?.platform === 'MacIntel' && window.navigator?.maxTouchPoints > 1)
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua)
  return isIos && isSafari
}

function decodeApplicationServerKey(value) {
  const padded = value + '='.repeat((4 - value.length % 4) % 4)
  const decoded = window.atob(padded.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0))
}

async function getPushRegistration() {
  await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  return navigator.serviceWorker.ready
}

export default function PwaPushPrompt() {
  const [readyToShow, setReadyToShow] = useState(false)
  const [hidden, setHidden] = useState(() => {
    const saved = readPromptState()
    return saved.neverAsk || saved.snoozeUntil > Date.now()
  })
  const [isStandalone, setIsStandalone] = useState(() => isRunningStandalone())
  const [installEvent, setInstallEvent] = useState(null)
  const [isInstalling, setIsInstalling] = useState(false)
  const [pushConfig, setPushConfig] = useState(null)
  const [pushSupported, setPushSupported] = useState(false)
  const [pushPermission, setPushPermission] = useState('default')
  const [hasSubscription, setHasSubscription] = useState(false)
  const [isEnablingPush, setIsEnablingPush] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const iosSafari = isIosSafari()

  useEffect(() => {
    if (hidden) return undefined
    const timer = window.setTimeout(() => setReadyToShow(true), INITIAL_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [hidden])

  useEffect(() => {
    function handleBeforeInstall(event) {
      event.preventDefault()
      setInstallEvent(event)
    }
    function handleAppInstalled() {
      setInstallEvent(null)
      setIsStandalone(true)
      setStatusMessage('Aplikasi berhasil dipasang di perangkat Anda.')
    }
    window.addEventListener('beforeinstallprompt', handleBeforeInstall)
    window.addEventListener('appinstalled', handleAppInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall)
      window.removeEventListener('appinstalled', handleAppInstalled)
    }
  }, [])

  useEffect(() => {
    let active = true
    async function inspectPush() {
      try {
        const config = await apiRequest('/push/config')
        if (!active) return
        setPushConfig(config)
        const supported = Boolean(
          config?.enabled
          && window.isSecureContext
          && 'Notification' in window
          && 'serviceWorker' in navigator
          && 'PushManager' in window,
        )
        setPushSupported(supported)
        if (!supported) return
        setPushPermission(Notification.permission)
        const registration = await getPushRegistration()
        const existing = await registration.pushManager.getSubscription()
        if (active) setHasSubscription(Boolean(existing))
      } catch {
        // Silent failure: prompt simply omits push if config cannot be read.
      }
    }
    void inspectPush()
    const handlePushChanged = () => { void inspectPush() }
    window.addEventListener('talent-mobility:push-changed', handlePushChanged)
    return () => {
      active = false
      window.removeEventListener('talent-mobility:push-changed', handlePushChanged)
    }
  }, [])

  const canEnablePush = pushSupported && pushPermission !== 'denied' && !hasSubscription
  const canInstallPwa = !isStandalone && (Boolean(installEvent) || iosSafari)
  const needsAnything = canEnablePush || canInstallPwa

  useEffect(() => {
    if (!statusMessage) return undefined
    if (!needsAnything) {
      const timer = window.setTimeout(() => setHidden(true), 2400)
      return () => window.clearTimeout(timer)
    }
    return undefined
  }, [needsAnything, statusMessage])

  if (hidden || !readyToShow || (!needsAnything && !statusMessage)) {
    return null
  }

  function snooze() {
    const current = readPromptState()
    const nextCount = current.dismissedCount + 1
    const cooldownDays = COOLDOWN_DAYS_BY_DISMISS[Math.min(nextCount - 1, COOLDOWN_DAYS_BY_DISMISS.length - 1)]
    writePromptState({
      dismissedCount: nextCount,
      snoozeUntil: Date.now() + cooldownDays * DAY_MS,
      neverAsk: false,
    })
    setHidden(true)
  }

  function neverAskAgain() {
    const current = readPromptState()
    writePromptState({
      ...current,
      neverAsk: true,
    })
    setHidden(true)
  }

  async function handleEnablePush() {
    if (!pushConfig?.public_key) return
    setErrorMessage('')
    setStatusMessage('')
    setIsEnablingPush(true)
    let createdSubscription = null
    try {
      const permission = await Notification.requestPermission()
      setPushPermission(permission)
      if (permission !== 'granted') {
        throw new Error('Izin notifikasi belum diberikan di browser.')
      }
      const registration = await getPushRegistration()
      const existing = await registration.pushManager.getSubscription()
      createdSubscription = existing || await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeApplicationServerKey(pushConfig.public_key),
      })
      try {
        await apiRequest('/push/subscriptions', {
          method: 'PUT',
          body: JSON.stringify(createdSubscription.toJSON()),
        })
      } catch (requestError) {
        if (!existing) await createdSubscription.unsubscribe()
        throw requestError
      }
      setHasSubscription(true)
      setStatusMessage('Notifikasi push aktif. Anda akan diberi tahu saat status lamaran berubah.')
      window.dispatchEvent(new Event('talent-mobility:push-changed'))
    } catch (requestError) {
      setErrorMessage(requestError.message || 'Notifikasi push belum dapat diaktifkan.')
    } finally {
      setIsEnablingPush(false)
    }
  }

  async function handleInstallPwa() {
    if (!installEvent) return
    setErrorMessage('')
    setIsInstalling(true)
    try {
      await installEvent.prompt()
      const choice = await installEvent.userChoice
      if (choice?.outcome === 'accepted') {
        setInstallEvent(null)
        setIsStandalone(true)
        setStatusMessage('Aplikasi mulai dipasang di perangkat Anda.')
      }
    } catch {
      setErrorMessage('Pemasangan aplikasi dibatalkan atau belum didukung browser.')
    } finally {
      setIsInstalling(false)
    }
  }

  return (
    <aside aria-label="Rekomendasi aplikasi dan notifikasi" className="pwa-push-prompt" role="complementary">
      <div className="pwa-push-prompt-head">
        <span aria-hidden="true" className="pwa-push-prompt-icon">
          {canEnablePush ? <BellRing size={18} /> : <Smartphone size={18} />}
        </span>
        <div>
          <strong>Pantau status lamaran lebih cepat</strong>
          <p>
            {canInstallPwa && canEnablePush
              ? 'Pasang aplikasi (PWA) dan aktifkan notifikasi agar langsung tahu saat status lamaran Anda berubah.'
              : canEnablePush
                ? 'Aktifkan notifikasi perangkat agar langsung tahu setiap kali status lamaran Anda diperbarui.'
                : 'Pasang Talent Mobility ke layar utama agar lebih cepat diakses seperti aplikasi.'}
          </p>
        </div>
        <button aria-label="Tutup rekomendasi" className="pwa-push-prompt-close" onClick={snooze} type="button">
          <X size={16} />
        </button>
      </div>

      {statusMessage && (
        <p className="pwa-push-prompt-status" role="status">
          <CheckCircle2 aria-hidden="true" size={14} /> {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p className="pwa-push-prompt-error" role="alert">{errorMessage}</p>
      )}

      <div className="pwa-push-prompt-actions">
        {canEnablePush && (
          <button
            className="pwa-push-prompt-btn primary"
            disabled={isEnablingPush}
            onClick={() => void handleEnablePush()}
            type="button"
          >
            {isEnablingPush
              ? <><LoaderCircle aria-hidden="true" className="push-notification-spinner" size={14} /> Mengaktifkan...</>
              : <><BellRing aria-hidden="true" size={14} /> Aktifkan notifikasi</>}
          </button>
        )}
        {!isStandalone && installEvent && (
          <button
            className={`pwa-push-prompt-btn${canEnablePush ? ' secondary' : ' primary'}`}
            disabled={isInstalling}
            onClick={() => void handleInstallPwa()}
            type="button"
          >
            <Download aria-hidden="true" size={14} /> {isInstalling ? 'Memasang...' : 'Pasang aplikasi'}
          </button>
        )}
      </div>

      {!isStandalone && !installEvent && iosSafari && (
        <p className="pwa-push-prompt-ios-hint">
          Di Safari iOS: ketuk <strong>Bagikan</strong> lalu pilih <strong>Tambah ke Layar Utama</strong> agar notifikasi push dapat diaktifkan.
        </p>
      )}

      <div className="pwa-push-prompt-footer">
        <button onClick={snooze} type="button">Nanti saja</button>
        <button onClick={neverAskAgain} type="button">Jangan ingatkan lagi</button>
      </div>
    </aside>
  )
}
