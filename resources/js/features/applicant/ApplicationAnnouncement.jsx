import { useEffect, useId, useRef, useState } from 'react'
import { ArrowRight, BadgeCheck, Building2, CalendarDays, Check, ClipboardList, Clock3, FileX, GitFork, Sparkles } from 'lucide-react'
import { applicationStatusOptions } from '../applications/status'
import { formatBatchDate, formatBatchRange } from '../batches/batchFormat'

import { applicationUnitLabel } from './applicationChoices'

function StatusBadge({ application, chosen }) {
  if (application.chosen_at) return <span className="application-choice-chip">Unit pilihan Anda</span>
  const status = applicationStatusOptions.find((item) => item.value === application.status)
  return <span className={`status-pill status-${application.status}`}>{chosen && application.status === 'accepted' ? 'Diterima · unit lain dipilih' : status?.label || application.status}</span>
}

function AnnouncementHeader({ icon: Icon, label, title, titleId, children }) {
  return (
    <header className="application-result-hero">
      <div className="application-result-intro">
        <p className="application-result-kicker">{label}</p>
        <h1 id={titleId}>{title}</h1>
        {children}
      </div>
      <div className="application-result-art" aria-hidden="true">
        <span className="application-result-icon"><Icon size={37} strokeWidth={1.6} /></span>
        <Sparkles className="application-result-sparkles" size={26} strokeWidth={1.5} />
      </div>
    </header>
  )
}

export function AnnouncementResults({ batch, onChoose, onView }) {
  const acceptedCount = batch.accepted.length
  const allRejected = batch.applications.every((application) => application.status === 'rejected')
  const Icon = acceptedCount ? BadgeCheck : allRejected ? FileX : Clock3
  const acceptedApplication = batch.chosen || (acceptedCount === 1 ? batch.accepted[0] : null)
  const title = acceptedApplication
    ? `Selamat, Anda diterima di ${applicationUnitLabel(acceptedApplication)}!`
    : acceptedCount ? 'Selamat, Anda diterima!' : allRejected ? 'Mohon maaf, lamaran Anda belum dapat kami lanjutkan' : 'Hasil seleksi sedang diproses'
  const resultClass = acceptedCount ? 'is-accepted' : allRejected ? 'is-rejected' : ''
  return (
    <section aria-labelledby="announcement-title" className={`application-result-panel ${resultClass}`}>
      <AnnouncementHeader icon={Icon} label={`Pengumuman ${batch.name}`} title={title} titleId="announcement-title">
        <p>{batch.chosen ? <>Pilihan Anda sudah dikonfirmasi untuk <strong>{applicationUnitLabel(batch.chosen)}</strong>.</>
          : acceptedCount > 1 ? <>Anda diterima di <strong>{acceptedCount} unit</strong>. Pilih satu unit tempat Anda akan bekerja.</>
            : acceptedCount ? 'Hanya satu unit yang menerima lamaran Anda. Penerimaan dikonfirmasi otomatis; Anda tidak perlu memilih.'
              : allRejected ? 'Terima kasih sudah mengikuti seleksi. Rincian hasil dan catatan tersedia di Lamaran Saya.'
                : 'Periksa status tiap unit dan catatan tim seleksi di Lamaran Saya.'}</p>
        {acceptedCount > 1 && !batch.chosen && (
          <div className="application-result-next-step">
            <button className="apply-button" onClick={onChoose} type="button">Pilih unit kerja <ArrowRight aria-hidden="true" size={17} /></button>
            <span className="application-result-deadline">
              <CalendarDays aria-hidden="true" size={15} /> Pilih hingga <time dateTime={batch.end}>{formatBatchDate(batch.end)}</time>
            </span>
          </div>
        )}
      </AnnouncementHeader>
      <div className="application-result-content">
        <h2>Hasil per unit</h2>
        <ul className="application-related-list">
          {batch.applications.map((application) => {
            const hierarchy = [application.division, application.department, application.unit].filter(Boolean)
            const unit = hierarchy.pop() || application.job_title
            return (
              <li key={application.id}>
                <div className="application-result-unit">
                  <span aria-hidden="true"><Building2 size={18} /></span>
                  <div><strong>{unit}</strong>{hierarchy.length > 0 && <small>{hierarchy.join(' / ')}</small>}</div>
                </div>
                <StatusBadge application={application} chosen={batch.chosen} />
              </li>
            )
          })}
        </ul>
        <div className="application-choice-actions">
          <button className="detail-button" onClick={onView} type="button"><ClipboardList aria-hidden="true" size={17} /> Lihat Lamaran Saya</button>
        </div>
      </div>
    </section>
  )
}

export function VacanciesClosed({ batchData, onView }) {
  const next = batchData.next_batch
  const previous = batchData.previous_batch
  return (
    <section aria-labelledby="vacancies-closed-title" className="application-result-panel">
      <AnnouncementHeader icon={CalendarDays} label="Lowongan Internal Mobility" title="Belum ada lowongan aktif" titleId="vacancies-closed-title">
        <p>Pendaftaran akan dibuka kembali pada periode berikutnya.</p>
      </AnnouncementHeader>
      <div className="application-result-content">
        <div className="application-result-schedules">
          <section>
            <CalendarDays aria-hidden="true" size={19} />
            <h2>Pendaftaran berikutnya</h2>
            <p>{next ? <>{next.name} dijadwalkan pada <strong>{formatBatchRange(next.registration_start, next.registration_end)}</strong>.</> : 'Jadwal pendaftaran berikutnya belum tersedia. Jadwal akan ditampilkan di sini setelah ditetapkan.'}</p>
          </section>
          {previous?.announcement_end && <section>
            <Clock3 aria-hidden="true" size={19} />
            <h2>Periode terakhir</h2>
            <p>Masa pengumuman {previous.name} telah berakhir pada <strong>{formatBatchDate(previous.announcement_end)}</strong>.</p>
          </section>}
        </div>
        {onView && <div className="application-choice-actions"><button className="detail-button" onClick={onView} type="button"><ClipboardList aria-hidden="true" size={17} /> Lihat Lamaran Saya</button></div>}
      </div>
    </section>
  )
}

export function ApplicationChoiceDialog({ batch, overdue, onClose, onConfirm }) {
  const dialogRef = useRef(null)
  const titleId = useId()
  const descriptionId = useId()
  const [selectedId, setSelectedId] = useState('')
  const [error, setError] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog.open) dialog.showModal()
    return () => { if (dialog.open) dialog.close() }
  }, [])

  async function submit(event) {
    event.preventDefault()
    if (!selectedId || isSaving) return
    setError('')
    setIsSaving(true)
    try {
      await onConfirm(selectedId)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <dialog aria-describedby={descriptionId} aria-labelledby={titleId} className="application-choice-dialog" closedby="closerequest" onCancel={(event) => { event.preventDefault(); if (!isSaving) onClose() }} ref={dialogRef}>
      <form aria-labelledby={titleId} className="application-choice-form" onSubmit={submit}>
        <header>
          <span className="application-choice-icon"><GitFork aria-hidden="true" size={22} /></span>
          <h1 id={titleId}>{overdue ? 'Segera pilih unit kerja' : 'Konfirmasi pilihan unit kerja'}</h1>
          <p id={descriptionId}>{overdue ? `Masa pengumuman ${batch.name} sudah berakhir. Pilihan Anda masih dapat dikonfirmasi.` : `Pilih satu dari unit yang menerima Anda di ${batch.name}.`}</p>
        </header>
        <fieldset className="application-choice-options">
          <legend>Unit kerja yang menerima Anda</legend>
          {batch.accepted.map((application) => (
            <label key={application.id}>
              <input checked={selectedId === application.id} name="application_id" onChange={() => setSelectedId(application.id)} required type="radio" value={application.id} />
              <span>{applicationUnitLabel(application)}</span>
              <Check aria-hidden="true" className="application-choice-option-check" size={17} />
            </label>
          ))}
        </fieldset>
        <p className="application-choice-note">Pilihan bersifat final setelah dikonfirmasi.</p>
        {error && <p className="login-error" role="alert">{error}</p>}
        <footer className="application-choice-actions">
          <button className="detail-button" disabled={isSaving} onClick={onClose} type="button" autoFocus>Nanti</button>
          <button className="apply-button" disabled={isSaving} type="submit">{isSaving ? 'Mengonfirmasi...' : 'Konfirmasi pilihan'}</button>
        </footer>
      </form>
    </dialog>
  )
}
