import { useState } from 'react'
import { ArrowRight, Building2, CalendarDays, Download, Eye, FileText, History, Mail, MapPin, MessageSquareText, Paperclip, Save, UserRound, X } from 'lucide-react'
import { apiDownload } from '../../api'
import ModalBackdrop from '../../components/ModalBackdrop'
import SearchableSelect from '../../components/SearchableSelect'
import { PdfPreviewModal } from './PdfPreviewModal'
import { applicationStatusOptions, getAvailableApplicationStatuses } from '../applications/status'
import ApplicationText from '../applications/ApplicationText'

const DOCUMENT_TYPE_LABELS = {
  cv: 'CV',
  cover_letter: 'Surat pengantar',
  certificate: 'Sertifikat pendukung',
  supporting_document: 'Berkas pendukung',
}

const statusName = (status) => applicationStatusOptions.find((option) => option.value === status)?.label || status

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function ApplicationReview({
  application,
  onClose,
  onSave,
  isSaving,
  canChangeStatus = true,
  canDownloadDocuments = true,
}) {
  const [status, setStatus] = useState(application.status)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [downloadingDocumentId, setDownloadingDocumentId] = useState(null)
  const [previewFile, setPreviewFile] = useState(null)
  const documents = application.documents ?? []
  const reviewHistory = application.review_history ?? []
  const statusLabel = statusName(application.status)
  const statusChanged = status !== application.status
  const submittedAt = new Date(application.created_at)
  const submittedAtLabel = Number.isNaN(submittedAt.getTime())
    ? application.created_at
    : submittedAt.toLocaleString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })

  async function downloadDocument(file) {
    setError('')
    setDownloadingDocumentId(file.id)
    try {
      const blob = await apiDownload(
        `/admin/applications/${application.id}/documents/${file.id}`,
        {},
      )
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = file.file_name
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (downloadError) {
      setError(downloadError.message)
    } finally {
      setDownloadingDocumentId(null)
    }
  }

  function loadPreviewBlob(file, onProgress) {
    return apiDownload(`/admin/applications/${application.id}/documents/${file.id}`, { onProgress })
  }

  async function handleSave() {
    if (!statusChanged) return
    setError('')
    if (status === 'rejected' && !reason.trim()) {
      setError('Alasan wajib diisi saat status lamaran menjadi Ditolak.')
      return
    }
    try {
      await onSave(status, reason.trim())
      setReason('')
    } catch (saveError) {
      setError(saveError.message)
    }
  }

  return (
    <ModalBackdrop onDismiss={onClose}>
      <section aria-labelledby="application-review-title" aria-modal="true" className="detail-modal application-review-modal" onClick={(event) => event.stopPropagation()} role="dialog">
        <header className="application-review-header">
          <div className="modal-heading">
            <span className="division-tag"><FileText size={14} /> Detail lamaran</span>
            <button aria-label="Tutup detail lamaran" className="icon-button" onClick={onClose} type="button"><X size={20} /></button>
          </div>
          <h2 id="application-review-title">{application.applicant_name}</h2>
          <p>Lamaran untuk <strong>{application.target_label || application.job_title}</strong>{application.applicant_email ? ` · ${application.applicant_email}` : ''}</p>
          <div className="application-review-summary">
            <span className={`status-pill status-${application.status}`}>{statusLabel}</span>
            {application.chosen_at && <span className="application-choice-chip">Dipilih pelamar</span>}
            <span><CalendarDays aria-hidden="true" size={15} /> {submittedAtLabel}</span>
            <span><Paperclip aria-hidden="true" size={15} /> {documents.length} dokumen</span>
          </div>
        </header>

        <div className="application-review-content">
          <section className="application-review-section application-review-details">
            <h3><UserRound aria-hidden="true" size={17} /> Informasi pelamar &amp; lamaran</h3>
            <div className="application-review-details-grid">
              <div>
                <h4>Kontak pelamar</h4>
                <dl className="application-detail-grid">
                  <div><dt>Nama</dt><dd>{application.applicant_name}</dd></div>
                  <div className="application-detail-wide"><dt>Email</dt><dd>{application.applicant_email ? <a href={`mailto:${application.applicant_email}`}><Mail aria-hidden="true" size={14} /> <span>{application.applicant_email.split('@').map((part, index) => index === 0 ? part : <span key="domain"><wbr />@{part}</span>)}</span></a> : 'Belum diisi'}</dd></div>
                  {application.employee_number && <div><dt>NIP</dt><dd>{application.employee_number}</dd></div>}
                  <div><dt>NIK</dt><dd>{application.applicant_nik || 'Belum diisi'}</dd></div>
                </dl>
              </div>
              <div>
                <h4><Building2 aria-hidden="true" size={15} /> {application.employee_number ? 'Latar belakang kerja' : 'Pekerjaan saat ini'}</h4>
                <dl className="application-detail-grid">
                  {application.employee_number ? (
                    <>
                      <div><dt>Divisi</dt><dd>{application.origin_division || 'Belum diisi'}</dd></div>
                      <div className="application-detail-wide"><dt>Departemen / unit</dt><dd><MapPin aria-hidden="true" size={14} /> {application.origin_unit || 'Belum diisi'}</dd></div>
                    </>
                  ) : (
                    <>
                      <div><dt>Posisi</dt><dd>{application.current_position || 'Belum diisi'}</dd></div>
                      <div><dt>Unit / divisi</dt><dd>{application.current_unit || 'Belum diisi'}</dd></div>
                    </>
                  )}
                  {application.employee_number && (
                    <>
                      <div><dt>Pendidikan terakhir</dt><dd>{application.education_level || 'Belum diisi'}</dd></div>
                      <div><dt>Jurusan</dt><dd>{application.study_field || 'Belum diisi'}</dd></div>
                    </>
                  )}
                </dl>
              </div>
              <div className="application-review-detail-wide">
                <h4><FileText aria-hidden="true" size={15} /> Posisi yang dilamar</h4>
                <dl className="application-detail-grid">
                  {application.job_id && <div><dt>Jenis lamaran</dt><dd>Lowongan</dd></div>}
                  <div><dt>ID lamaran</dt><dd>{application.id}</dd></div>
                  {application.job_id && <div><dt>Kode posisi</dt><dd>{application.job_id}</dd></div>}
                  {!application.job_id && <div><dt>Unit tujuan</dt><dd>{application.target_label || application.job_title}</dd></div>}
                </dl>
                {!application.job_id && application.position_description && (
                  <p className="application-review-position-description">{application.position_description}</p>
                )}
              </div>
              <div className="application-review-detail-wide application-review-motivation">
                <h4>Motivasi &amp; rencana kontribusi</h4>
                <p>{application.motivation || 'Belum diisi.'}</p>
              </div>
            </div>
          </section>

          <section className="application-review-section application-review-history-section">
            <h3><History aria-hidden="true" size={17} /> Riwayat status &amp; komentar <span className="application-review-count">{reviewHistory.length + 1} aktivitas</span></h3>
            <ol className="application-review-history">
              <li className="application-review-history-entry is-submitted">
                <span aria-hidden="true" className="application-review-history-icon"><FileText size={15} /></span>
                <div className="application-review-history-body">
                  <div className="application-review-history-heading">
                    <strong>Lamaran dikirim</strong>
                    <time dateTime={application.created_at}>{submittedAtLabel}</time>
                  </div>
                  <span className="application-review-history-actor"><UserRound aria-hidden="true" size={14} />Pelamar</span>
                </div>
              </li>
              {reviewHistory.map((event) => {
                const isComment = event.kind === 'comment'
                return (
                  <li className={`application-review-history-entry ${isComment ? 'is-comment' : 'is-status'}`} key={event.id}>
                    <span aria-hidden="true" className="application-review-history-icon">
                      {isComment ? <MessageSquareText size={15} /> : <History size={15} />}
                    </span>
                    <div className="application-review-history-body">
                      <div className="application-review-history-heading">
                        {isComment ? (
                          <strong>Komentar untuk pelamar</strong>
                        ) : (
                          <span className="application-review-status-transition">
                            <span className={`status-pill status-${event.previous_status}`}>{statusName(event.previous_status)}</span>
                            <ArrowRight aria-hidden="true" size={14} />
                            <span className={`status-pill status-${event.new_status}`}>{statusName(event.new_status)}</span>
                          </span>
                        )}
                        <time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' })}</time>
                      </div>
                      <span className="application-review-history-actor"><UserRound aria-hidden="true" size={14} />{event.author_name || 'Tim seleksi'}</span>
                      {event.reason && <div className="application-review-history-reason"><ApplicationText text={event.reason} /></div>}
                    </div>
                  </li>
                )
              })}
            </ol>
          </section>

          {Boolean(application.other_applications?.length) && (
            <section className="application-review-section application-review-batch-section">
              <h3><Building2 aria-hidden="true" size={17} /> Lamaran lain di batch ini <span className="application-review-count">{application.other_applications.length} lamaran</span></h3>
              <ul className="application-review-batch-list">
                {application.other_applications.map((entry, index) => (
                  <li key={index}>
                    <span className="application-review-batch-target"><Building2 aria-hidden="true" size={16} />{entry.target_label}</span>
                    <span className="application-review-batch-meta">
                      <span className={`status-pill status-${entry.status}`}>{statusName(entry.status)}</span>
                      {entry.chosen_at && <span className="application-choice-chip">Dipilih pelamar</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="application-review-section application-review-followup">
            <div className="application-review-followup-grid">
              <div className="application-review-documents">
                <div className="application-review-section-heading">
                  <h3><Paperclip aria-hidden="true" size={17} /> Dokumen pendukung</h3>
                  <span>{documents.length} berkas</span>
                </div>
                {documents.length ? documents.map((file) => (
                  <div className="application-document-row" key={file.id}>
                    <span>{DOCUMENT_TYPE_LABELS[file.document_type] || 'Dokumen'} <small>{file.file_name}{formatFileSize(file.file_size) && ` · ${formatFileSize(file.file_size)}`}</small></span>
                    {canDownloadDocuments && (
                      <div className="application-document-actions">
                        <button
                          aria-label={`Lihat ${file.file_name}`}
                          className="admin-small-button"
                          onClick={() => setPreviewFile(file)}
                          type="button"
                        >
                          <Eye aria-hidden="true" size={15} /> Lihat
                        </button>
                        <button
                          className="admin-small-button"
                          disabled={downloadingDocumentId === file.id}
                          onClick={() => void downloadDocument(file)}
                          type="button"
                        >
                          <Download size={15} /> {downloadingDocumentId === file.id ? 'Mengunduh...' : 'Unduh'}
                        </button>
                      </div>
                    )}
                  </div>
                )) : <p className="application-document-empty">Belum ada dokumen pendukung.</p>}
              </div>

              {canChangeStatus ? (
                <div className="application-review-status">
                  <h3>Perbarui tahap seleksi</h3>
                  <p className="application-review-help">Perubahan status akan diberitahukan kepada pelamar. Penolakan wajib disertai alasan.</p>
                  <label className="application-status-select">Status proses
                    <SearchableSelect
                      onChange={setStatus}
                      options={getAvailableApplicationStatuses(application.status)}
                      value={status}
                    />
                  </label>
                  {statusChanged && (
                    <label className="application-status-select">Catatan untuk pelamar{status === 'rejected' ? ' (wajib)' : ' (opsional)'}
                      <textarea
                        maxLength={1000}
                        onChange={(event) => setReason(event.target.value)}
                        placeholder="Jelaskan alasan atau informasi untuk pelamar"
                        required={status === 'rejected'}
                        rows={3}
                        value={reason}
                      />
                    </label>
                  )}
                </div>
              ) : (
                <p className="application-review-readonly">Akun ini memiliki akses lihat saja; perubahan tahap seleksi tidak tersedia.</p>
              )}
            </div>
          </section>
          {error && <p className="login-error" role="alert">{error}</p>}
        </div>

        <footer className="detail-actions application-review-actions">
          <button className="detail-button" onClick={onClose} type="button">Tutup</button>
          {canChangeStatus && <button className="apply-button" disabled={isSaving || !statusChanged} onClick={handleSave} type="button">
            <Save size={16} /> {isSaving ? 'Menyimpan...' : 'Simpan status'}
          </button>}
        </footer>
      </section>
      {previewFile && (
        <PdfPreviewModal
          fileName={previewFile.file_name}
          key={previewFile.id}
          loadBlob={(onProgress) => loadPreviewBlob(previewFile, onProgress)}
          onClose={() => setPreviewFile(null)}
          onDownload={() => void downloadDocument(previewFile)}
          title={DOCUMENT_TYPE_LABELS[previewFile.document_type] || 'Dokumen'}
        />
      )}
    </ModalBackdrop>
  )
}
