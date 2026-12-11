import { useEffect, useId, useRef, useState } from 'react'
import { CalendarDays, CheckCircle2, Clock3, Megaphone, XCircle } from 'lucide-react'
import { applicationStatusOptions } from '../applications/status'
import { formatBatchDate, formatBatchRange } from '../batches/batchFormat'

import { applicationUnitLabel } from './applicationChoices'

function StatusBadge({ application, chosen }) {
  if (application.chosen_at) return <span className="application-choice-chip">Unit pilihan Anda</span>
  const status = applicationStatusOptions.find((item) => item.value === application.status)
  return <span className={`status-pill status-${application.status}`}>{chosen && application.status === 'accepted' ? 'Diterima · unit lain dipilih' : status?.label || application.status}</span>
}

export function AnnouncementResults({ batch, onChoose, onView }) {
  const acceptedCount = batch.accepted.length
  const allRejected = batch.applications.every((application) => application.status === 'rejected')
  const Icon = acceptedCount ? CheckCircle2 : allRejected ? XCircle : Clock3
  const title = acceptedCount ? 'Selamat, Anda diterima!' : allRejected ? 'Mohon maaf, Anda belum berhasil' : 'Hasil seleksi sedang diproses'
  return (
    <section aria-labelledby="announcement-title" className={`application-result-panel ${acceptedCount ? 'is-accepted' : ''}`}>
      <header>
        <span className="application-result-icon"><Icon aria-hidden="true" size={25} /></span>
        <div><p>Pengumuman {batch.name}</p><h1 id="announcement-title">{title}</h1></div>
      </header>
      <p>{batch.chosen ? `Pilihan terkonfirmasi: ${applicationUnitLabel(batch.chosen)}.`
        : acceptedCount > 1 ? `Anda diterima di ${acceptedCount} unit. Pilih satu unit kerja hingga ${formatBatchDate(batch.end)}.`
          : acceptedCount ? `Anda dapat mengonfirmasi unit kerja hingga ${formatBatchDate(batch.end)}.`
            : allRejected ? 'Terima kasih sudah mengikuti seleksi. Rincian hasil dan catatan tersedia di Lamaran Saya.'
              : 'Periksa status tiap unit dan catatan tim seleksi di Lamaran Saya.'}</p>
      <ul className="application-related-list">
        {batch.applications.map((application) => (
          <li key={application.id}><strong>{applicationUnitLabel(application)}</strong><StatusBadge application={application} chosen={batch.chosen} /></li>
        ))}
      </ul>
      <div className="application-choice-actions">
        {acceptedCount > 0 && !batch.chosen && <button className="apply-button" onClick={onChoose} type="button">{acceptedCount > 1 ? 'Pilih unit kerja' : 'Konfirmasi unit kerja'}</button>}
        <button className="detail-button" onClick={onView} type="button">Lihat Lamaran Saya</button>
      </div>
    </section>
  )
}

export function VacanciesClosed({ batchData, onView }) {
  const next = batchData.next_batch
  const previous = batchData.previous_batch
  return (
    <section aria-labelledby="vacancies-closed-title" className="application-result-panel">
      <header>
        <span className="application-result-icon"><CalendarDays aria-hidden="true" size={25} /></span>
        <div><p>Lowongan Internal Mobility</p><h1 id="vacancies-closed-title">Belum ada lowongan aktif</h1></div>
      </header>
      {previous?.announcement_end && <p>Masa pengumuman {previous.name} telah berakhir pada {formatBatchDate(previous.announcement_end)}.</p>}
      <p>{next ? <>Pendaftaran {next.name} dijadwalkan pada <strong>{formatBatchRange(next.registration_start, next.registration_end)}</strong>.</> : 'Jadwal pendaftaran berikutnya belum tersedia. Jadwal akan ditampilkan di sini setelah ditetapkan.'}</p>
      {onView && <div className="application-choice-actions"><button className="detail-button" onClick={onView} type="button">Lihat Lamaran Saya</button></div>}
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
          <Megaphone aria-hidden="true" size={22} />
          <h1 id={titleId}>{overdue ? 'Segera pilih unit kerja' : 'Konfirmasi pilihan unit kerja'}</h1>
          <p id={descriptionId}>{overdue ? `Masa pengumuman ${batch.name} sudah berakhir. Pilihan Anda masih dapat dikonfirmasi.` : `Pilih satu dari unit yang menerima Anda di ${batch.name}.`}</p>
        </header>
        <fieldset className="application-choice-options">
          <legend>Unit kerja yang menerima Anda</legend>
          {batch.accepted.map((application) => (
            <label key={application.id}>
              <input checked={selectedId === application.id} name="application_id" onChange={() => setSelectedId(application.id)} required type="radio" value={application.id} />
              <span>{applicationUnitLabel(application)}</span>
            </label>
          ))}
        </fieldset>
        <p>Pilihan bersifat final setelah dikonfirmasi.</p>
        {error && <p className="login-error" role="alert">{error}</p>}
        <footer className="application-choice-actions">
          <button className="detail-button" disabled={isSaving} onClick={onClose} type="button" autoFocus>Nanti</button>
          <button className="apply-button" disabled={isSaving} type="submit">{isSaving ? 'Mengonfirmasi...' : 'Konfirmasi pilihan'}</button>
        </footer>
      </form>
    </dialog>
  )
}
