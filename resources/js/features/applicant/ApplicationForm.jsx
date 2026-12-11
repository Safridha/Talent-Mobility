import { useEffect, useState } from 'react'
import { ArrowRight, Eye, FileText, UploadCloud, X } from 'lucide-react'
import ConfirmDialog from '../../components/ConfirmDialog'
import ModalBackdrop from '../../components/ModalBackdrop'
import SearchableSelect from '../../components/SearchableSelect'
import { ApplicationFormProfileSkeleton } from '../../components/Skeletons'
import { PdfPreviewModal } from '../admin/PdfPreviewModal'
import { apiDownload, apiRequest } from '../../api'
import { toApplicationEducation } from '../account/employeeOptions'
import { getJobTargetLabels } from './jobTargetLabels'

const MISSING_DIVISION_MESSAGE = 'Divisi pada akun Anda belum ditetapkan. Hubungi admin untuk menetapkan divisi terlebih dahulu sebelum melamar.'
const MISSING_DOCUMENTS_MESSAGE = 'Anda belum mengunggah CV / Portofolio di halaman Profil. Unggah minimal 1 berkas PDF di Profil terlebih dahulu sebelum melamar.'

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export default function ApplicationForm({ job, directTarget, session, isSubmitting, uploadProgress, onClose, onEditProfile, onSubmit }) {
  const [form, setForm] = useState({
    employee_number: '',
    applicant_full_name: session.applicant.name,
    education_level: '',
    study_field: '',
    motivation: '',
  })
  // Data the applicant already keeps in their profile is shown as a summary instead of asked again.
  // One key per form: every retry of this same submission resends it, so the server never applies it twice.
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  const [pendingBody, setPendingBody] = useState(null)
  const [profile, setProfile] = useState(null)
  const [profileError, setProfileError] = useState('')
  const [bureauMaster, setBureauMaster] = useState(null)
  const [bureauMode, setBureauMode] = useState('none') // none | master | manual
  const [profileBureauId, setProfileBureauId] = useState('')
  const [manualBureau, setManualBureau] = useState('')
  const [profileDocuments, setProfileDocuments] = useState(null)
  const [previewDocument, setPreviewDocument] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    apiRequest('/account/profile')
      .then((response) => { if (active) setProfile(response) })
      .catch((requestError) => { if (active) setProfileError(requestError.message) })
    apiRequest('/account/employee-master')
      .then((response) => { if (active) setBureauMaster(response) })
      .catch(() => { if (active) setBureauMaster({ bureaus: [] }) })
    apiRequest('/account/documents')
      .then((response) => { if (active) setProfileDocuments(Array.isArray(response?.data) ? response.data : []) })
      .catch((requestError) => { if (active) setProfileError(requestError.message) })
    return () => { active = false }
  }, [])

  const hasNip = Boolean(profile?.employee_number)
  const hasDivision = Boolean(profile?.division_name)
  const hasDepartment = Boolean(profile?.department_name)
  const hasEducation = Boolean(profile?.last_education)
  const hasDocuments = Array.isArray(profileDocuments) && profileDocuments.length > 0
  const departmentBureaus = hasDepartment
    ? (bureauMaster?.bureaus ?? []).filter(
        (bureau) => String(bureau.department_id) === String(profile?.department_id),
      )
    : []
  const hasBureau = Boolean(profile?.bureau_id || profile?.bureau_name)
  // Biro/Bengkel opsional dengan 3 pilihan (tidak ada, pilih dari daftar, tulis manual)
  // hanya muncul bila profil memiliki divisi dan departemen, serta belum memiliki biro/bengkel tersimpan.
  const showBureauForm = Boolean(profile) && hasDivision && hasDepartment && !hasBureau
  const chosenMasterBureau = departmentBureaus.find((bureau) => String(bureau.id) === profileBureauId)
  const selectedProfileBureau = hasBureau
    ? (profile.bureau_name || '')
    : !showBureauForm
      ? ''
      : bureauMode === 'master'
        ? chosenMasterBureau?.name || ''
        : bureauMode === 'manual'
          ? manualBureau.trim()
          : ''

  function updateField(event) {
    const { name, value } = event.target
    setForm((current) => ({ ...current, [name]: value }))
  }

  async function downloadDocument(doc) {
    setError('')
    try {
      const blob = await apiDownload(`/account/documents/${doc.id}`, {})
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = doc.file_name
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (downloadError) {
      setError(downloadError.message)
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    if (!profile || !bureauMaster || profileDocuments === null) return
    if (!hasDivision) {
      setError(MISSING_DIVISION_MESSAGE)
      return
    }
    if (!hasDocuments) {
      setError(MISSING_DOCUMENTS_MESSAGE)
      return
    }
    const body = new FormData()
    if (directTarget) {
      body.set('target_department_id', String(directTarget.target_department_id))
      if (directTarget.target_bureau_id) body.set('target_bureau_id', String(directTarget.target_bureau_id))
    } else {
      body.set('job_id', job.id)
    }
    body.set('employee_number', hasNip ? profile.employee_number : form.employee_number)
    body.set('applicant_full_name', profile.name || form.applicant_full_name)
    body.set('origin_division', profile.division_name)
    if (showBureauForm && bureauMode === 'master' && !profileBureauId) {
      setError('Pilih biro / bengkel dari daftar, atau pilih opsi lain.')
      return
    }
    if (showBureauForm && bureauMode === 'manual' && !manualBureau.trim()) {
      setError('Tulis nama biro / bengkel, atau pilih "Tidak ada".')
      return
    }
    const profileUnit = [profile.department_name, selectedProfileBureau]
      .filter(Boolean)
      .join(' / ')
      .slice(0, 160)
    body.set('origin_unit', profileUnit)
    body.set('education_level', hasEducation ? toApplicationEducation(profile.last_education) : form.education_level)
    body.set('study_field', form.study_field)
    body.set('motivation', form.motivation)
    setPendingBody(body)
  }

  async function sendApplication() {
    const body = pendingBody
    setPendingBody(null)
    if (!body) return
    try {
      // Save chosen or manually entered bureau to the applicant's profile so subsequent applications reuse it automatically.
      if (showBureauForm && profile.department_id && (bureauMode === 'master' || bureauMode === 'manual')) {
        await apiRequest('/account/employee-profile', {
          method: 'PUT',
          body: JSON.stringify({
            division_id: profile.division_id,
            department_id: profile.department_id,
            bureau_id: bureauMode === 'master' ? Number(profileBureauId) : null,
            bureau_name: bureauMode === 'manual' ? manualBureau.trim() : '',
            position_title: profile.position_title || '',
            last_education: profile.last_education || '',
          }),
        })
      }
      await onSubmit(body, idempotencyKey)
    } catch (submitError) {
      setError(submitError.message)
    }
  }

  return (
    <ModalBackdrop className="modal-backdrop application-form-backdrop" onDismiss={onClose}>
      <section
        aria-labelledby="application-form-title"
        aria-modal="true"
        className="detail-modal application-form-modal"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
      >
        <header className="application-form-header">
          <div>
            <span>FORMULIR PENGAJUAN INTERNAL</span>
            <h2 id="application-form-title">Mutasi &amp; Rotasi Karier Pegawai</h2>
            <p>Lengkapi data profil dan dokumen pendukung sesuai rekam jejak Anda.</p>
          </div>
          <button aria-label="Tutup formulir lamaran" className="job-detail-close" onClick={onClose} type="button"><X size={21} /></button>
        </header>
        <form className="application-form-shell" onSubmit={handleSubmit}>
          <div className="application-form-body">
            <div className="application-target-position">
              <strong>POSISI &amp; PENEMPATAN TUJUAN:</strong>
              <b>{directTarget ? directTarget.title : `[${job.id}] ${job.title}`}</b>
              <span>{directTarget
                ? [directTarget.division, directTarget.department, directTarget.unit].filter(Boolean).join(' › ')
                : getJobTargetLabels(job).join(' › ')}</span>
            </div>
            {profileError && <p className="login-error" role="alert">{profileError}</p>}
            {(!profile || !bureauMaster || profileDocuments === null) && !profileError && <ApplicationFormProfileSkeleton />}
            {profile && bureauMaster && profileDocuments !== null && (
              <section aria-label="Ringkasan data Anda" className="application-profile-summary">
                <header>
                  <strong>Data Anda dari profil</strong>
                  {onEditProfile && <button onClick={onEditProfile} type="button">Ubah di profil</button>}
                </header>
                <dl>
                  <div><dt>Nama</dt><dd>{profile.name}</dd></div>
                  {hasNip && <div><dt>NIP</dt><dd>{profile.employee_number}</dd></div>}
                  <div>
                    <dt>NIK</dt>
                    <dd>{profile.nik || <span className="application-summary-empty">Belum diisi</span>}</dd>
                  </div>
                  <div>
                    <dt>Divisi</dt>
                    <dd>{profile.division_name || <span className="application-summary-empty">Belum ditetapkan</span>}</dd>
                  </div>
                  {hasDepartment && <div><dt>Departemen</dt><dd>{profile.department_name}</dd></div>}
                  {(hasDepartment || profile.bureau_name) && (
                    <div>
                      <dt>Biro / Bengkel</dt>
                      <dd>{profile.bureau_name || <span className="application-summary-empty">Belum diisi</span>}</dd>
                    </div>
                  )}
                  {profile.position_title && <div><dt>Jabatan</dt><dd>{profile.position_title}</dd></div>}
                  {hasEducation && <div><dt>Pendidikan</dt><dd>{profile.last_education}</dd></div>}
                </dl>
                {hasDivision && (!hasNip || !hasEducation) && (
                  <p>Lengkapi data yang belum ada di profil pada formulir di bawah.</p>
                )}
              </section>
            )}
            {profile && bureauMaster && profileDocuments !== null && !hasDivision && (
              <p className="login-error" role="alert">{MISSING_DIVISION_MESSAGE}</p>
            )}
            {profile && bureauMaster && profileDocuments !== null && hasDivision && !hasDocuments && (
              <div className="application-missing-docs" role="alert">
                <strong><UploadCloud aria-hidden="true" size={16} /> CV / Portofolio belum diunggah di Profil</strong>
                <p>{MISSING_DOCUMENTS_MESSAGE}</p>
                {onEditProfile && (
                  <button className="apply-button" onClick={onEditProfile} type="button">
                    Buka Profil &amp; Unggah CV
                  </button>
                )}
              </div>
            )}
            {profile && bureauMaster && profileDocuments !== null && hasDivision && hasDocuments && (
            <div className="application-form-grid">
              {!hasNip && (
              <label htmlFor="application-employee-number">
                <span className="application-form-label">Nomor Induk Pegawai (NIP) <em>*</em></span>
                <input autoComplete="off" id="application-employee-number" maxLength={40} name="employee_number" onChange={updateField} placeholder="Contoh: 19890412201" required value={form.employee_number} />
              </label>
              )}

              {showBureauForm && (
                <fieldset className="application-form-wide application-bureau-field">
                  <legend className="application-form-label">Biro / Bengkel Asal <small>(opsional)</small></legend>
                  <div className="application-bureau-options" role="radiogroup">
                    <label>
                      <input checked={bureauMode === 'none'} name="bureau-mode" onChange={() => setBureauMode('none')} type="radio" />
                      <span>Tidak ada / tidak perlu diisi</span>
                    </label>
                    <label className={departmentBureaus.length ? '' : 'is-disabled'}>
                      <input checked={bureauMode === 'master'} disabled={!departmentBureaus.length} name="bureau-mode" onChange={() => setBureauMode('master')} type="radio" />
                      <span>Pilih dari daftar{departmentBureaus.length ? '' : ' (belum ada untuk departemen ini)'}</span>
                    </label>
                    <label>
                      <input checked={bureauMode === 'manual'} name="bureau-mode" onChange={() => setBureauMode('manual')} type="radio" />
                      <span>Tulis manual</span>
                    </label>
                  </div>
                  {bureauMode === 'master' && (
                    <>
                      <SearchableSelect
                        id="application-profile-bureau"
                        onChange={setProfileBureauId}
                        options={departmentBureaus.map((bureau) => ({ value: String(bureau.id), label: bureau.name }))}
                        placeholder="Pilih biro / bengkel asal"
                        required
                        value={profileBureauId}
                      />
                      <small className="application-form-hint">Hanya biro / bengkel di bawah {profile.department_name}. Akan disimpan di profil Anda, jadi tidak perlu diisi lagi.</small>
                    </>
                  )}
                  {bureauMode === 'manual' && (
                    <>
                      <input
                        autoComplete="off"
                        maxLength={80}
                        onChange={(event) => setManualBureau(event.target.value)}
                        placeholder="Contoh: Biro Perancangan Kapal"
                        required
                        value={manualBureau}
                      />
                      <small className="application-form-hint">Akan disimpan di profil Anda, jadi tidak perlu diisi lagi pada lamaran berikutnya.</small>
                    </>
                  )}
                </fieldset>
              )}
              {!hasEducation && (
              <label htmlFor="application-education-level">
                <span className="application-form-label">Jenjang Pendidikan <em>*</em></span>
                <SearchableSelect
                  id="application-education-level"
                  name="education_level"
                  onChange={(value) => setForm((current) => ({ ...current, education_level: value }))}
                  options={['SMA/SMK', 'D1', 'D2', 'D3', 'D4/S1', 'S2', 'S3', 'Lainnya'].map((level) => ({ value: level, label: level }))}
                  placeholder="Pilih jenjang"
                  required
                  value={form.education_level}
                />
              </label>
              )}
              <label htmlFor="application-study-field">
                <span className="application-form-label">Jurusan / Bidang Studi <em>*</em></span>
                <input id="application-study-field" maxLength={160} name="study_field" onChange={updateField} placeholder="Contoh: Teknik Perkapalan / Teknik Mesin" required value={form.study_field} />
              </label>
              <label className="application-form-wide" htmlFor="application-motivation">
                <span className="application-form-label">Motivasi &amp; Rencana Kontribusi di Unit Tujuan <em>*</em></span>
                <textarea id="application-motivation" maxLength={3000} name="motivation" onChange={updateField} placeholder="Jelaskan alasan Anda ingin beralih tugas ke posisi ini serta kemampuan utama yang bisa Anda berikan..." required rows="3" value={form.motivation} />
              </label>
              <section aria-label="Berkas dari profil" className="application-profile-docs application-form-wide">
                <header>
                  <strong><FileText aria-hidden="true" size={15} /> CV &amp; Portofolio dari profil ({profileDocuments.length} berkas)</strong>
                  {onEditProfile && <button onClick={onEditProfile} type="button">Kelola di profil</button>}
                </header>
                <ul className="application-selected-files">
                  {profileDocuments.map((doc) => (
                    <li key={doc.id}>
                      <span>{doc.file_name}{formatFileSize(doc.file_size) ? ` · ${formatFileSize(doc.file_size)}` : ''}</span>
                      <button
                        aria-label={`Lihat ${doc.file_name}`}
                        className="application-doc-preview-btn"
                        onClick={() => setPreviewDocument(doc)}
                        type="button"
                      >
                        <Eye aria-hidden="true" size={14} /> Lihat
                      </button>
                    </li>
                  ))}
                </ul>
                <small className="application-form-hint">
                  Berkas di atas otomatis dilampirkan. Jika Anda memperbarui CV/portofolio di Profil setelah melamar, detail lamaran Anda ikut diperbarui otomatis.
                </small>
              </section>
              {error && <p className="login-error application-form-wide" role="alert">{error}</p>}
            </div>
            )}
          </div>
          {isSubmitting && uploadProgress !== null && uploadProgress !== undefined && (
            <div aria-label="Progres unggah" aria-valuemax={100} aria-valuemin={0} aria-valuenow={Math.round(uploadProgress * 100)} className="application-upload-progress" role="progressbar">
              <span style={{ width: `${Math.round(uploadProgress * 100)}%` }} />
            </div>
          )}
          <footer className="application-form-footer">
            <button className="application-form-cancel" onClick={onClose} type="button">Batal</button>
            <button className="apply-button" disabled={isSubmitting || !profile || !bureauMaster || !hasDivision || !hasDocuments} type="submit">
              {isSubmitting
                ? (uploadProgress === null || uploadProgress === undefined
                  ? 'Mengirim...'
                  : uploadProgress >= 1 ? 'Memproses...' : `Mengunggah ${Math.round(uploadProgress * 100)}%`)
                : 'Kirim Pendaftaran'} <ArrowRight size={16} />
            </button>
          </footer>
        </form>
      </section>
      {pendingBody && (
        <ConfirmDialog
          confirmLabel="Ya, kirim"
          message="Pastikan data dan berkas di profil Anda sudah benar. Setelah dikirim, lamaran akan langsung diproses."
          onCancel={() => setPendingBody(null)}
          onConfirm={sendApplication}
          title="Kirim lamaran sekarang?"
        />
      )}
      {previewDocument && (
        <PdfPreviewModal
          fileName={previewDocument.file_name}
          key={previewDocument.id}
          loadBlob={(onProgress) => apiDownload(`/account/documents/${previewDocument.id}`, { onProgress })}
          onClose={() => setPreviewDocument(null)}
          onDownload={() => void downloadDocument(previewDocument)}
          title={previewDocument.document_type === 'cv' ? 'CV' : 'Berkas pendukung'}
        />
      )}
    </ModalBackdrop>
  )
}
