import { Building2, CalendarDays, Check, Circle, Clock3, FileText, MessageSquareText, UserRound, X } from 'lucide-react'
import ModalBackdrop from '../../components/ModalBackdrop'
import { applicationStatusOptions, getApplicationStatusDescription } from '../applications/status'
import { formatApplicationTime } from '../applications/applicationTime'
import { formatBatchDate } from '../batches/batchFormat'
import ApplicationText from '../applications/ApplicationText'
import { applicationUnitLabel } from './applicationChoices'

const stages = [
  { value: 'submitted', label: 'Lamaran masuk', description: 'Lamaran berhasil dikirim.' },
  { value: 'screening', label: 'Seleksi', description: 'Tim meninjau kualifikasi dan dokumen.' },
  { value: 'interview', label: 'Wawancara', description: 'Tahap wawancara dengan tim terkait.' },
]

function stageState(stage, index, currentStatus, visitedStatuses) {
  if (stage.value === 'decision' && currentStatus === 'rejected') return 'rejected'
  if (stage.value === currentStatus || (
    stage.value === 'decision' && ['accepted', 'rejected'].includes(currentStatus)
  )) return 'current'
  if (visitedStatuses.has(stage.value)) return 'completed'
  if (stage.value === 'decision') {
    return 'upcoming'
  }
  const currentIndex = ['accepted', 'rejected'].includes(currentStatus)
    ? stages.length
    : stages.findIndex((item) => item.value === currentStatus)
  return currentIndex > index ? 'skipped' : 'upcoming'
}

export default function ApplicantApplicationProgress({ application, job, relatedApplications = [], onClose }) {
  const currentStatus = application.status
  const currentStatusLabel = applicationStatusOptions.find((item) => item.value === currentStatus)?.label || currentStatus
  const acceptedUnitCount = Number(currentStatus === 'accepted')
    + relatedApplications.filter((entry) => entry.status === 'accepted').length
  const isSingleAutomaticAcceptance = currentStatus === 'accepted'
    && acceptedUnitCount === 1
    && !application.chosen_at
  const currentStatusDescription = isSingleAutomaticAcceptance
    ? 'Hanya satu unit yang menerima lamaran Anda. Penerimaan dikonfirmasi otomatis; Anda tidak perlu memilih.'
    : getApplicationStatusDescription(currentStatus) || 'Status lamaran sedang diperbarui.'
  const events = Array.isArray(application.status_history) ? application.status_history : []
  const history = events.filter((entry) => entry.kind !== 'comment')
  const comments = events.filter((entry) => entry.kind === 'comment')
  const visitedStatuses = new Set(['submitted', ...history.map((item) => item.status)])
  const decisionStage = {
    value: 'decision',
    label: currentStatus === 'accepted' || currentStatus === 'rejected' ? currentStatusLabel : 'Keputusan akhir',
    description: currentStatus === 'accepted'
      ? 'Lamaran Anda diterima.'
      : currentStatus === 'rejected'
        ? 'Terima kasih telah mengikuti proses seleksi. Saat ini, lamaran Anda belum dapat kami lanjutkan.'
        : 'Menunggu keputusan akhir',
  }
  const progressStages = [...stages, decisionStage]

  return (
    <ModalBackdrop className="modal-backdrop application-progress-backdrop" onDismiss={onClose}>
      <section
        aria-labelledby="application-progress-title"
        aria-modal="true"
        className="detail-modal application-progress-modal"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
      >
        <header className="application-progress-header">
          <div className="application-progress-heading">
            <span><FileText aria-hidden="true" size={16} /> Perkembangan lamaran</span>
            <button aria-label="Tutup perkembangan lamaran" className="icon-button" onClick={onClose} type="button">
              <X size={20} />
            </button>
          </div>
          <h2 id="application-progress-title">{job?.title || 'Detail lamaran'}</h2>
          <div className="application-progress-current">
            <span>Status saat ini</span>
            <strong className={`status-pill status-${currentStatus}`}>{currentStatusLabel}</strong>
            {application.chosen_at && <span className="application-choice-chip">Unit pilihan Anda</span>}
          </div>
          <p>{currentStatusDescription}</p>
          {application.announcement_pending && application.announcement_start && (
            <p>Hasil akhir diumumkan mulai {formatBatchDate(application.announcement_start)}.</p>
          )}
        </header>

        <div className="application-progress-content">
          <section aria-label="Informasi lamaran" className="application-progress-summary">
            <h3>Informasi lamaran</h3>
            <dl>
              <div>
                <dt><CalendarDays aria-hidden="true" size={14} /> Tanggal melamar</dt>
                <dd>{formatApplicationTime(application.created_at)}</dd>
              </div>
              {job?.division && <div><dt><Building2 aria-hidden="true" size={14} /> Divisi</dt><dd>{job.division}</dd></div>}
              {job?.department && <div><dt>Departemen</dt><dd>{job.department}</dd></div>}
              {job?.unit && <div><dt>Unit</dt><dd>{job.unit}</dd></div>}
              {application.job_id && <div><dt>Jenis lamaran</dt><dd>Lowongan</dd></div>}
              {application.job_id && <div><dt>ID posisi</dt><dd>{application.job_id}</dd></div>}
              <div><dt>ID lamaran</dt><dd>{application.id}</dd></div>
            </dl>
            {!application.job_id && application.position_description && (
              <p className="application-progress-position-description"><ApplicationText text={application.position_description} /></p>
            )}
            {comments.length > 0 && <section className="application-progress-extra">
              <h3 className="application-progress-section-title"><MessageSquareText aria-hidden="true" size={15} />Komentar tim seleksi</h3>
              <ol className="application-event-list">
                {comments.map((entry, index) => (
                  <li key={index}>
                    <div className="application-progress-event-meta">
                      <span className="application-progress-actor"><UserRound aria-hidden="true" size={14} />{entry.author_name || 'Tim seleksi'}</span>
                      <time dateTime={entry.created_at}>{formatApplicationTime(entry.created_at)}</time>
                    </div>
                    <div><ApplicationText text={entry.reason} /></div>
                  </li>
                ))}
              </ol>
            </section>}
            {relatedApplications.length > 0 && <section className="application-progress-extra">
              <h3>Lamaran lain di batch ini</h3>
              <ul className="application-related-list">
                {relatedApplications.map((entry) => (
                  <li key={entry.id}>
                    <span className="application-progress-related-unit"><Building2 aria-hidden="true" size={16} />{applicationUnitLabel(entry)}</span>
                    <span className={`status-pill status-${entry.status}`}>{applicationStatusOptions.find((option) => option.value === entry.status)?.label || entry.status}</span>
                    {entry.chosen_at && <span className="application-choice-chip">Unit pilihan Anda</span>}
                  </li>
                ))}
              </ul>
            </section>}
          </section>

          <aside aria-label="Tahapan seleksi" className="application-progress-sidebar">
            <h3>Tahapan seleksi</h3>
            <ol>
              {progressStages.map((stage, index) => {
                const state = stageState(stage, index, currentStatus, visitedStatuses)
                const historyStatus = stage.value === 'decision'
                  ? ['accepted', 'rejected'].includes(currentStatus) ? currentStatus : null
                  : stage.value
                const historyEntry = [...history]
                  .reverse()
                  .find((item) => item.status === historyStatus)
                const timestamp = historyEntry?.created_at
                const note = historyEntry?.reason
                const actor = historyEntry?.author_name || (historyEntry?.status === 'submitted' ? 'Pelamar' : 'Tim seleksi')
                const noteClass = state === 'rejected' ? ' is-rejected' : (state === 'completed' || (stage.value === 'decision' && currentStatus === 'accepted')) ? ' is-done' : ''
                return (
                  <li className={`application-progress-step is-${state}`} key={stage.value}>
                    <span aria-hidden="true" className="application-progress-indicator">
                      {state === 'completed' ? <Check size={14} /> : state === 'current' ? <Clock3 size={14} /> : state === 'rejected' ? <X size={14} /> : state === 'skipped' ? <X size={13} /> : <Circle size={12} />}
                    </span>
                    <div>
                      <strong>{stage.label}</strong>
                      <p>{state === 'current' ? `Sedang berlangsung. ${stage.description}` : state === 'skipped' ? 'Tahap ini tidak dilalui.' : stage.description}</p>
                      {(timestamp || historyEntry?.author_name || historyEntry?.status === 'submitted') && (
                        <div className="application-progress-event-meta">
                          {actor && <span className="application-progress-actor"><UserRound aria-hidden="true" size={14} />{actor}</span>}
                          {timestamp && <time dateTime={timestamp}>{formatApplicationTime(timestamp)}</time>}
                        </div>
                      )}
                      {note && <p className={`application-progress-note${noteClass}`}><b>Catatan</b>{' '}<ApplicationText text={note} /></p>}
                      {state === 'upcoming' && <span className="application-progress-upcoming"><Clock3 size={12} /> Menunggu</span>}
                    </div>
                  </li>
                )
              })}
            </ol>
          </aside>
        </div>

        <footer className="application-progress-footer">
          <span>Status terakhir: <strong>{currentStatusLabel}</strong></span>
          <button className="detail-button" onClick={onClose} type="button">Tutup</button>
        </footer>
      </section>
    </ModalBackdrop>
  )
}
