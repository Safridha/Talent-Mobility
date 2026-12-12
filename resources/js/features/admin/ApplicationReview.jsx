import { useEffect, useId, useRef, useState } from 'react'
import { ArrowRight, Building2, CalendarDays, Check, ChevronRight, ClipboardCheck, Download, Eye, FileText, History, Mail, MapPin, MessageSquareText, Save, UserRound, X } from 'lucide-react'
import { apiDownload } from '../../api'
import ModalBackdrop from '../../components/ModalBackdrop'
import SearchableSelect from '../../components/SearchableSelect'
import { PdfPreviewModal } from './PdfPreviewModal'
import { applicationStatusOptions, getAvailableApplicationStatuses } from '../applications/status'
import { formatApplicationTime } from '../applications/applicationTime'
import ApplicationText from '../applications/ApplicationText'

const DOCUMENT_TYPE_LABELS = {
  cv: 'CV',
  cover_letter: 'Surat pengantar',
  certificate: 'Sertifikat pendukung',
  supporting_document: 'Berkas pendukung',
}

const statusName = (status) => applicationStatusOptions.find((option) => option.value === status)?.label || status
const statusDescriptions = {
  submitted: 'Lamaran sudah masuk dan menunggu peninjauan dari unit.',
  screening: 'Unit sedang menilai berkas dan kesesuaian kualifikasi. Status seleksi terlihat oleh pelamar.',
  interview: 'Pelamar berada pada tahap wawancara. Status proses terlihat oleh pelamar.',
  accepted: 'Keputusan final ditampilkan serentak kepada pelamar sesuai periode pengumuman batch.',
  rejected: 'Keputusan final ditampilkan serentak kepada pelamar sesuai periode pengumuman batch.',
}
const REVIEW_TABS = [{ id: 'detail', label: 'Detail' }, { id: 'history', label: 'Riwayat' }]

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function ReviewSection({ title, summary, children }) {
  return (
    <details className="application-review-section" open>
      <summary className="application-review-section-toggle">
        <ChevronRight aria-hidden="true" size={17} className="application-review-section-chevron" />
        <span className="application-review-section-title">{title}</span>
        {summary && <span className="application-review-count">{summary}</span>}
      </summary>
      <div className="application-review-section-content">{children}</div>
    </details>
  )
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
  const statusBaseRef = useRef(application.status)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [downloadingDocumentId, setDownloadingDocumentId] = useState(null)
  const [previewFile, setPreviewFile] = useState(null)
  const [activeTab, setActiveTab] = useState('detail')
  const tabsId = useId()
  const reasonRef = useRef(null)
  const documents = application.documents ?? []
  const reviewHistory = application.review_history ?? []
  const otherApplications = application.other_applications ?? []
  const selectedApplication = application.chosen_at ? application : otherApplications.find((entry) => entry.chosen_at)
  const hasAcceptance = application.status === 'accepted' || otherApplications.some((entry) => entry.status === 'accepted')
  const selectionLabel = selectedApplication
    ? (application.chosen_at ? 'Memilih unit ini' : 'Memilih unit lain')
    : (hasAcceptance ? 'Belum mengonfirmasi pilihan' : 'Belum ada unit yang menerima')
  const selectionDescription = selectedApplication
    ? (selectedApplication === application
      ? 'Pelamar telah menetapkan unit ini sebagai pilihan akhirnya.'
      : 'Pelamar telah menetapkan unit lain sebagai pilihan akhir.')
    : (hasAcceptance
      ? 'Pelamar sudah menerima tawaran, tetapi belum menetapkan pilihan akhir.'
      : 'Pilihan akhir belum dapat ditetapkan sebelum ada unit yang menerima.')
  const decision = reviewHistory.findLast((event) => event.kind === 'status' && event.new_status === application.status)
  const decisionTime = decision?.created_at || (application.status === 'submitted' ? application.created_at : null)
  const decisionMetaLabel = decision?.author_name
    ? `Diperbarui oleh ${decision.author_name}`
    : decision ? 'Status diperbarui' : 'Lamaran masuk'
  const statusChanged = status !== application.status
  const submittedAtLabel = formatApplicationTime(application.created_at)
  const viewingDetail = activeTab === 'detail'

  useEffect(() => {
    setStatus((current) => current === statusBaseRef.current ? application.status : current)
    statusBaseRef.current = application.status
  }, [application.status])

  function handleTabKeys(event) {
    const otherTab = viewingDetail ? 'history' : 'detail'
    const nextTab = { ArrowLeft: otherTab, ArrowRight: otherTab, Home: 'detail', End: 'history' }[event.key]
    if (!nextTab || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    setActiveTab(nextTab)
    event.currentTarget.querySelector(`[data-review-tab="${nextTab}"]`)?.focus()
  }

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
      const field = reasonRef.current
      if (field) {
        field.closest('details').open = true
        field.focus()
      }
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
          <p>Lamaran untuk <strong>{application.target_label || application.job_title}</strong></p>
          <div className="application-review-summary">
            <span><CalendarDays aria-hidden="true" size={15} /> Dikirim {submittedAtLabel}</span>
          </div>
        </header>

        <div aria-label="Tinjau lamaran" className="application-review-tabs" onKeyDown={handleTabKeys} role="tablist">
          {REVIEW_TABS.map(({ id, label }) => (
            <button
              aria-selected={activeTab === id}
              className="application-review-tab"
              data-review-tab={id}
              id={`${tabsId}-${id}-tab`}
              key={id}
              onClick={() => setActiveTab(id)}
              role="tab"
              tabIndex={activeTab === id ? 0 : -1}
              type="button"
            >
              {label}
              {id === 'history' && <span aria-hidden="true" className="application-review-count">{reviewHistory.length + 1}</span>}
            </button>
          ))}
        </div>

        <div aria-labelledby={`${tabsId}-detail-tab`} className="application-review-content" hidden={!viewingDetail} role="tabpanel">
          <dl className="application-review-outcomes">
            <div>
              <dt><ClipboardCheck aria-hidden="true" size={17} /> Keputusan unit</dt>
              <dd><span className={`status-pill status-${application.status}`}>{statusName(application.status)}</span></dd>
              <dd className="application-review-outcome-description">{statusDescriptions[application.status] || 'Status terbaru yang tercatat untuk lamaran ini.'}</dd>
              {decisionTime && (
                <dd className="application-review-outcome-meta">
                  <span>{decisionMetaLabel}</span>
                  <time dateTime={decisionTime}>{formatApplicationTime(decisionTime)}</time>
                </dd>
              )}
            </div>
            <div className="application-review-outcome-choice">
              <dt><UserRound aria-hidden="true" size={17} /> Pilihan pelamar</dt>
              <dd className="application-review-outcome-state">{selectionLabel}</dd>
              <dd className="application-review-outcome-description">{selectionDescription}</dd>
              {selectedApplication && (
                <dd className="application-review-outcome-meta">
                  {selectedApplication !== application && <span>{selectedApplication.target_label}</span>}
                  <time dateTime={selectedApplication.chosen_at}>{formatApplicationTime(selectedApplication.chosen_at)}</time>
                </dd>
              )}
            </div>
          </dl>

          <ReviewSection title="Informasi pelamar & lamaran">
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
          </ReviewSection>

          {otherApplications.length > 0 && (
            <ReviewSection summary={`${otherApplications.length} lamaran`} title="Lamaran lain di batch ini">
              <ul className="application-review-batch-list">
                {otherApplications.map((entry, index) => (
                  <li key={index}>
                    <span className="application-review-batch-target"><Building2 aria-hidden="true" size={16} />{entry.target_label}</span>
                    <span className="application-review-batch-meta">
                      <span className={`status-pill status-${entry.status}`}>{statusName(entry.status)}</span>
                      {entry.chosen_at ? (
                        <span className="admin-application-choice-chip"><Check aria-hidden="true" size={13} /> Pilihan pelamar: unit ini</span>
                      ) : entry.status === 'accepted' && selectedApplication && (
                        <span className="application-review-batch-choice">Pilihan pelamar: unit lain</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </ReviewSection>
          )}

          <ReviewSection summary={`${documents.length} berkas`} title="Dokumen pendukung">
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
          </ReviewSection>

          <ReviewSection title="Tahap seleksi">
            {canChangeStatus ? (
              <div className="application-review-status">
                <p className="application-review-help">Seleksi dan wawancara langsung terlihat selama proses berlangsung. Status diterima atau ditolak tampil saat pengumuman dimulai. Penolakan wajib disertai alasan.</p>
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
                      ref={reasonRef}
                      required={status === 'rejected'}
                      rows={3}
                      value={reason}
                    />
                  </label>
                )}
              </div>
            ) : (
              <p className="application-review-readonly">Akun ini memiliki akses lihat saja. Perubahan tahap seleksi tidak tersedia.</p>
            )}
          </ReviewSection>
        </div>

        <div aria-labelledby={`${tabsId}-history-tab`} className="application-review-content" hidden={viewingDetail} role="tabpanel" tabIndex={viewingDetail ? undefined : 0}>
          <ol aria-label="Riwayat status dan komentar" className="application-review-history">
            <li className="application-review-history-entry">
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
                      <time dateTime={event.created_at}>{formatApplicationTime(event.created_at)}</time>
                    </div>
                    <span className="application-review-history-actor"><UserRound aria-hidden="true" size={14} />{event.author_name || 'Tim seleksi'}</span>
                    {event.reason && <div className="application-review-history-reason"><ApplicationText text={event.reason} /></div>}
                  </div>
                </li>
              )
            })}
          </ol>
        </div>

        <footer className="detail-actions application-review-actions">
          {viewingDetail && error && <p className="login-error" role="alert">{error}</p>}
          <button className="detail-button" onClick={onClose} type="button">Tutup</button>
          {viewingDetail && canChangeStatus && <button className="apply-button" disabled={isSaving || !statusChanged} onClick={handleSave} type="button">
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
