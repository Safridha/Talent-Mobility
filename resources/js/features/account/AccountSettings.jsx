import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Camera, Eye, FileText, KeyRound, Trash2, UploadCloud, UserRound } from 'lucide-react'
import { apiDownload, apiRequest } from '../../api'
import { AccountAvatar } from '../../components/account/AccountSettingsMenu'
import PasswordInput from '../../components/PasswordInput'
import PasswordRequirements from '../../components/PasswordRequirements'
import { meetsPasswordRequirements } from '../../components/passwordValidation'
import SuccessPopup from '../../components/SuccessPopup'
import { AccountProfileSkeleton, DocumentListSkeleton } from '../../components/Skeletons'
import { PdfPreviewModal } from '../admin/PdfPreviewModal'
import { prepareAvatar } from './prepareAvatar'
import { EDUCATION_OPTIONS } from './employeeOptions'
import { cleanNikInput, validateNik } from './nikValidation'
import SearchableSelect from '../../components/SearchableSelect'

const MAX_PROFILE_DOCUMENT_BYTES = 5 * 1024 * 1024
const MAX_PROFILE_DOCUMENTS = 5

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function AccountSettingsPage({
  avatarUrl,
  onAvatarChanged,
  onBack,
  onProfileUpdated,
  onSectionChange,
  section,
  session,
}) {
  const [name, setName] = useState(session.user.name)
  const [email, setEmail] = useState(session.user.email || '')
  const [employeeNumber, setEmployeeNumber] = useState(session.user.employee_number || '')
  const [nik, setNik] = useState(cleanNikInput(session.user.nik || ''))
  const isApplicant = session.role === 'applicant'
  const [master, setMaster] = useState({ bureaus: [] })
  const [masterError, setMasterError] = useState('')
  const [divisionId, setDivisionId] = useState('')
  const [divisionName, setDivisionName] = useState('')
  const [departmentId, setDepartmentId] = useState('')
  const [departmentName, setDepartmentName] = useState('')
  const [bureauId, setBureauId] = useState('')
  const [bureauName, setBureauName] = useState('')
  const [positionTitle, setPositionTitle] = useState('')
  const [lastEducation, setLastEducation] = useState('')
  const [selectedPhoto, setSelectedPhoto] = useState(null)
  const [photoPreview, setPhotoPreview] = useState('')
  const [isPreparingPhoto, setIsPreparingPhoto] = useState(false)
  // Applicants may add/remove an optional email; only the Super Admin may change an admin's email.
  const canEditEmail = session.role === 'applicant' || session.user.admin_role === 'super_admin'
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isSavingProfile, setIsSavingProfile] = useState(false)
  const [isSavingPhoto, setIsSavingPhoto] = useState(false)
  const [isSavingPassword, setIsSavingPassword] = useState(false)
  const photoInput = useRef(null)
  const documentInput = useRef(null)
  const [profileDocuments, setProfileDocuments] = useState([])
  const [hasApplications, setHasApplications] = useState(false)
  const [isLoadingDocuments, setIsLoadingDocuments] = useState(isApplicant)
  const [isUploadingDocuments, setIsUploadingDocuments] = useState(false)
  const [deletingDocumentId, setDeletingDocumentId] = useState(null)
  const [documentError, setDocumentError] = useState('')
  const [previewDocument, setPreviewDocument] = useState(null)

  function applyEmployeeProfile(profile) {
    setDivisionId(profile.division_id ? String(profile.division_id) : '')
    setDivisionName(profile.division_name || '')
    setDepartmentId(profile.department_id ? String(profile.department_id) : '')
    setDepartmentName(profile.department_name || '')
    setBureauId(profile.bureau_id ? String(profile.bureau_id) : '')
    setBureauName(profile.bureau_id ? '' : (profile.bureau_name || ''))
    setPositionTitle(profile.position_title || '')
    setLastEducation(profile.last_education || '')
  }

  useEffect(() => {
    if (!isApplicant) return undefined
    let active = true
    apiRequest('/account/employee-master')
      .then((response) => { if (active) setMaster({ bureaus: [], ...response }) })
      .catch(() => { if (active) setMasterError('Daftar biro / bengkel belum dapat dimuat. Muat ulang halaman; jika masih gagal, hubungi administrator.') })
    apiRequest('/account/documents')
      .then((response) => {
        if (!active) return
        setProfileDocuments(Array.isArray(response?.data) ? response.data : [])
        setHasApplications(Boolean(response?.has_applications))
      })
      .catch((requestError) => {
        if (active) setDocumentError(requestError.message)
      })
      .finally(() => {
        if (active) setIsLoadingDocuments(false)
      })
    return () => { active = false }
  }, [isApplicant])

  useEffect(() => {
    let active = true
    apiRequest('/account/profile')
      .then((profile) => {
        if (!active) return
        setName(profile.name)
        setEmail(profile.email || '')
        setEmployeeNumber(profile.employee_number || '')
        setNik(cleanNikInput(profile.nik || ''))
        applyEmployeeProfile(profile)
      })
      .catch((requestError) => {
        if (active) setError(requestError.message)
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })
    return () => { active = false }
  }, [session.role])

  useEffect(() => {
    if (!selectedPhoto) {
      setPhotoPreview('')
      return undefined
    }
    const url = URL.createObjectURL(selectedPhoto)
    setPhotoPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [selectedPhoto])

  // Picking a photo uploads it right away (after resizing); the preview shows while it saves.
  async function choosePhoto(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    setIsPreparingPhoto(true)
    try {
      const prepared = await prepareAvatar(file)
      setSelectedPhoto(prepared)
      setIsPreparingPhoto(false)
      await uploadPhoto(prepared)
    } catch (photoError) {
      setSelectedPhoto(null)
      setError(photoError.message)
    } finally {
      setIsPreparingPhoto(false)
    }
  }

  async function saveProfile(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    const cleanedNik = cleanNikInput(nik)
    if (isApplicant) {
      const nikCheck = validateNik(cleanedNik, { required: true })
      if (!nikCheck.valid) {
        setError(nikCheck.message)
        return
      }
    }
    setIsSavingProfile(true)
    try {
      const profilePayload = canEditEmail ? { name: name.trim(), email: email.trim() } : { name: name.trim() }
      if (isApplicant) profilePayload.nik = cleanedNik
      const profile = await apiRequest('/account/profile', {
        method: 'PATCH',
        body: JSON.stringify(profilePayload),
      })
      let saved = profile
      if (isApplicant) {
        saved = await apiRequest('/account/employee-profile', {
          method: 'PUT',
          body: JSON.stringify({
            division_id: divisionId ? Number(divisionId) : null,
            department_id: departmentId ? Number(departmentId) : null,
            bureau_id: bureauId ? Number(bureauId) : null,
            bureau_name: bureauId ? '' : bureauName.trim(),
            position_title: positionTitle.trim(),
            last_education: lastEducation,
          }),
        })
        applyEmployeeProfile(saved)
      }
      setName(saved.name)
      setEmail(saved.email || '')
      setEmployeeNumber(saved.employee_number || '')
      setNik(cleanNikInput(saved.nik || ''))
      onProfileUpdated(saved)
      setNotice('Profil berhasil diperbarui.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSavingProfile(false)
    }
  }

  async function uploadPhoto(file) {
    setError('')
    setNotice('')
    setIsSavingPhoto(true)
    try {
      const formData = new FormData()
      formData.append('photo', file)
      await apiRequest('/account/avatar', {
        method: 'POST',
        body: formData,
      })
      onAvatarChanged()
      setNotice('Foto profil berhasil diperbarui.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSelectedPhoto(null)
      setIsSavingPhoto(false)
    }
  }

  async function removePhoto() {
    setError('')
    setNotice('')
    setIsSavingPhoto(true)
    try {
      await apiRequest('/account/avatar', { method: 'DELETE' })
      onAvatarChanged()
      setNotice('Foto profil berhasil dihapus.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSavingPhoto(false)
    }
  }

  async function uploadDocuments(event) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!files.length) return
    setDocumentError('')
    setNotice('')
    if (profileDocuments.length + files.length > MAX_PROFILE_DOCUMENTS) {
      setDocumentError(`Maksimal ${MAX_PROFILE_DOCUMENTS} berkas PDF yang dapat disimpan di profil.`)
      return
    }
    if (files.some((file) => file.size > MAX_PROFILE_DOCUMENT_BYTES || !file.name.toLowerCase().endsWith('.pdf'))) {
      setDocumentError('Setiap berkas harus berupa PDF dengan ukuran maksimal 5 MB.')
      return
    }
    setIsUploadingDocuments(true)
    try {
      const formData = new FormData()
      files.forEach((file) => formData.append('document', file))
      const response = await apiRequest('/account/documents', {
        method: 'POST',
        body: formData,
      })
      setProfileDocuments(Array.isArray(response?.data) ? response.data : [])
      setHasApplications(Boolean(response?.has_applications))
      setNotice(response?.message || 'Berkas berhasil disimpan ke profil.')
    } catch (requestError) {
      setDocumentError(requestError.message)
    } finally {
      setIsUploadingDocuments(false)
    }
  }

  async function deleteDocument(doc) {
    setDocumentError('')
    setNotice('')
    setDeletingDocumentId(doc.id)
    try {
      const response = await apiRequest(`/account/documents/${doc.id}`, { method: 'DELETE' })
      setProfileDocuments(Array.isArray(response?.data) ? response.data : [])
      setHasApplications(Boolean(response?.has_applications))
      setNotice(response?.message || 'Berkas berhasil dihapus.')
    } catch (requestError) {
      setDocumentError(requestError.message)
    } finally {
      setDeletingDocumentId(null)
    }
  }

  async function downloadDocument(doc) {
    setDocumentError('')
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
    } catch (requestError) {
      setDocumentError(requestError.message)
    }
  }

  async function savePassword(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (newPassword !== confirmPassword) {
      setError('Konfirmasi kata sandi baru tidak sama.')
      return
    }
    if (!meetsPasswordRequirements(newPassword)) {
      setError('Kata sandi belum memenuhi semua persyaratan.')
      return
    }
    setIsSavingPassword(true)
    try {
      const response = await apiRequest('/account/password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      })
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setNotice(response.message)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSavingPassword(false)
    }
  }

  return (
    <section aria-labelledby="account-settings-title" className="account-settings-page">
      <div className="account-settings-page-heading">
        <button className="back-button account-settings-back" onClick={onBack} type="button">
          <ArrowLeft aria-hidden="true" size={16} />
          Kembali
        </button>
        <div>
          <span className="section-kicker">PENGATURAN AKUN</span>
          <h1 id="account-settings-title">{section === 'profile' ? 'Profil' : 'Keamanan & kata sandi'}</h1>
          <p>Kelola informasi dan keamanan akun Anda.</p>
        </div>
      </div>
      <nav aria-label="Bagian pengaturan akun" className="account-settings-tabs">
        <button className={section === 'profile' ? 'active' : ''} onClick={() => onSectionChange('profile')} type="button">
          <UserRound size={16} /> Profil
        </button>
        <button className={section === 'security' ? 'active' : ''} onClick={() => onSectionChange('security')} type="button">
          <KeyRound size={16} /> Keamanan &amp; kata sandi
        </button>
      </nav>
      {isLoading ? <AccountProfileSkeleton /> : (
        <>
          {section === 'profile' && (
            <>
            <section className="account-settings-photo">
              {photoPreview
                ? <img alt="Pratinjau foto profil" className="account-avatar account-settings-avatar" src={photoPreview} />
                : <AccountAvatar alt="Foto profil" avatarUrl={avatarUrl} className="account-settings-avatar" iconSize={40} name={name} />}
              <div>
                <strong>Foto profil</strong>
                <span>Foto apa pun bisa dipilih. Ukuran dikompres otomatis dan foto langsung tersimpan.</span>
                <input
                  accept="image/*"
                  aria-label="Pilih foto profil"
                  className="account-photo-input"
                  onChange={(event) => void choosePhoto(event)}
                  ref={photoInput}
                  type="file"
                />
                <div className="account-settings-actions">
                    <>
                      <button className="admin-small-button" disabled={isPreparingPhoto || isSavingPhoto} onClick={() => photoInput.current?.click()} type="button">
                        <Camera size={15} /> {isPreparingPhoto ? 'Memproses...' : isSavingPhoto ? 'Menyimpan...' : avatarUrl ? 'Ganti foto' : 'Pilih foto'}
                      </button>
                      {avatarUrl && (
                        <button className="admin-small-button danger" disabled={isSavingPhoto} onClick={() => void removePhoto()} type="button">
                          <Trash2 size={15} /> Hapus foto
                        </button>
                      )}
                    </>
                </div>
              </div>
            </section>
            <form className="account-settings-form" onSubmit={(event) => void saveProfile(event)}>
              <label>Nama
                <input autoComplete="name" maxLength={200} onChange={(event) => setName(event.target.value)} required value={name} />
              </label>
              {employeeNumber && (
                <label>NIP
                  <input readOnly value={employeeNumber} />
                </label>
              )}
              {isApplicant && (
                <>
                  <label><span>NIK (16 digit KTP) <em>*</em></span>
                    <input
                      autoComplete="off"
                      inputMode="numeric"
                      maxLength={16}
                      onChange={(event) => setNik(cleanNikInput(event.target.value))}
                      placeholder="16 digit angka sesuai KTP"
                      required
                      value={nik}
                    />
                    {(() => {
                      const check = validateNik(nik, { required: true })
                      return (
                        <span className={`account-settings-hint${nik && !check.valid ? ' error' : ''}`}>
                          {nik
                            ? (check.valid ? 'Format NIK valid (16/16 digit).' : check.message)
                            : `${nik.length}/16 digit angka sesuai KTP.`}
                        </span>
                      )
                    })()}
                  </label>
                  <label>Divisi
                    <input readOnly value={divisionName || 'Belum ditetapkan'} />
                    <span className="account-settings-hint">Hubungi admin untuk memperbarui divisi pada akun Anda.</span>
                  </label>
                  {departmentName && (
                    <label>Departemen
                      <input readOnly value={departmentName} />
                      <span className="account-settings-hint">Hubungi admin untuk memperbarui departemen pada akun Anda.</span>
                    </label>
                  )}
                  {departmentId && masterError && (
                    <span className="account-settings-hint error" role="alert">{masterError}</span>
                  )}
                  {departmentId && (() => {
                    const departmentBureaus = master.bureaus.filter((item) => String(item.department_id) === departmentId)
                    return (
                      <>
                        {departmentBureaus.length > 0 ? (
                          <>
                            <label>Biro / Bengkel (opsional)
                              <SearchableSelect
                                onChange={(value) => {
                                  setBureauId(value)
                                  if (value) setBureauName('')
                                }}
                                options={[
                                  { value: '', label: 'Tulis manual / belum diisi' },
                                  ...departmentBureaus.map((item) => ({ value: String(item.id), label: item.name })),
                                ]}
                                placeholder="Pilih biro / bengkel"
                                value={bureauId}
                              />
                            </label>
                            {!bureauId && (
                              <label>Nama Biro / Bengkel (tulis manual)
                                <input
                                  maxLength={80}
                                  onChange={(event) => setBureauName(event.target.value)}
                                  placeholder="Contoh: Biro Rekayasa / Bengkel RH 04"
                                  value={bureauName}
                                />
                              </label>
                            )}
                          </>
                        ) : (
                          <label>Biro / Bengkel (opsional)
                            <input
                              maxLength={80}
                              onChange={(event) => {
                                setBureauId('')
                                setBureauName(event.target.value)
                              }}
                              placeholder="Contoh: Biro Rekayasa / Bengkel RH 04"
                              value={bureauName}
                            />
                            <span className="account-settings-hint">Opsional. Kosongkan jika unit Anda tidak memiliki biro / bengkel.</span>
                          </label>
                        )}
                      </>
                    )
                  })()}
                  <label>Jabatan
                    <input maxLength={200} onChange={(event) => setPositionTitle(event.target.value)} value={positionTitle} />
                  </label>
                  <label>Pendidikan terakhir
                    <SearchableSelect
                      onChange={setLastEducation}
                      options={[
                        { value: '', label: 'Belum diisi' },
                        ...[...new Set([...EDUCATION_OPTIONS, lastEducation].filter(Boolean))].map((item) => ({ value: item, label: item })),
                      ]}
                      placeholder="Pilih pendidikan"
                      value={lastEducation}
                    />
                  </label>
                </>
              )}
              {canEditEmail ? (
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
              ) : (email || !employeeNumber) && (
                <label>Email akun
                  <input autoComplete="email" readOnly value={email} />
                </label>
              )}
              <button className="apply-button" disabled={isSavingProfile} type="submit">
                {isSavingProfile ? 'Menyimpan...' : 'Simpan profil'}
              </button>
            </form>
            {isApplicant && (
              <section aria-labelledby="account-documents-title" className="account-documents-section">
                <div className="account-documents-header">
                  <div className="account-documents-copy">
                    <h2 id="account-documents-title"><FileText aria-hidden="true" size={18} /> CV &amp; Portofolio (Berkas Lamaran)</h2>
                    <p>
                      Unggah CV atau berkas pendukung (PDF, maks. {MAX_PROFILE_DOCUMENTS} berkas, maks. 5 MB/berkas).
                      Berkas di sini otomatis dipakai untuk seluruh lamaran Anda - jika Anda memperbarui berkas di sini, detail lamaran Anda ikut terbarui otomatis.
                    </p>
                  </div>
                  <input
                    accept=".pdf,application/pdf"
                    aria-label="Unggah berkas PDF ke profil"
                    className="account-photo-input"
                    multiple
                    onChange={(event) => void uploadDocuments(event)}
                    ref={documentInput}
                    type="file"
                  />
                  <button
                    className="account-upload-pdf-button"
                    disabled={isUploadingDocuments || profileDocuments.length >= MAX_PROFILE_DOCUMENTS}
                    onClick={() => documentInput.current?.click()}
                    type="button"
                  >
                    <UploadCloud aria-hidden="true" size={16} />
                    <span>{isUploadingDocuments ? 'Mengunggah...' : `Unggah PDF (${profileDocuments.length}/${MAX_PROFILE_DOCUMENTS})`}</span>
                  </button>
                </div>

                {isLoadingDocuments ? (
                  <DocumentListSkeleton count={2} />
                ) : profileDocuments.length > 0 ? (
                  <ul className="account-document-list">
                    {profileDocuments.map((doc) => {
                      const cannotDeleteLast = hasApplications && profileDocuments.length <= 1
                      return (
                        <li className="account-document-item" key={doc.id}>
                          <div className="account-document-meta">
                            <strong>{doc.file_name}</strong>
                            <span>{doc.document_type === 'cv' ? 'CV' : 'Berkas pendukung'}{formatFileSize(doc.file_size) ? ` · ${formatFileSize(doc.file_size)}` : ''}</span>
                          </div>
                          <div className="account-document-actions">
                            <button
                              className="admin-small-button"
                              onClick={() => setPreviewDocument(doc)}
                              type="button"
                            >
                              <Eye aria-hidden="true" size={14} /> Lihat
                            </button>
                            <button
                              className="admin-small-button danger"
                              disabled={deletingDocumentId === doc.id || cannotDeleteLast}
                              onClick={() => void deleteDocument(doc)}
                              title={cannotDeleteLast ? 'Unggah berkas pengganti terlebih dahulu sebelum menghapus berkas terakhir karena Anda sudah memiliki lamaran terkirim' : undefined}
                              type="button"
                            >
                              <Trash2 aria-hidden="true" size={14} /> {deletingDocumentId === doc.id ? 'Menghapus...' : 'Hapus'}
                            </button>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                ) : (
                  <p className="account-document-empty">
                    Belum ada berkas PDF di profil. Unggah minimal 1 berkas (CV / Portofolio) agar dapat mengirim lamaran.
                  </p>
                )}

                {hasApplications && profileDocuments.length === 1 && (
                  <p className="account-settings-hint">
                    Untuk mengganti berkas terakhir, unggah berkas PDF baru terlebih dahulu lalu hapus berkas lama.
                  </p>
                )}
                {documentError && <p className="login-error" role="alert">{documentError}</p>}
              </section>
            )}
            </>
          )}
          {section === 'security' && (
            <form className="account-settings-form" onSubmit={(event) => void savePassword(event)}>
              <h3><KeyRound size={17} /> Ganti kata sandi</h3>
              <label>Kata sandi saat ini
                <PasswordInput autoComplete="current-password" maxLength={128} onChange={(event) => setCurrentPassword(event.target.value)} required value={currentPassword} />
              </label>
              <label>Kata sandi baru
                <PasswordInput autoComplete="new-password" maxLength={128} minLength={8} onChange={(event) => setNewPassword(event.target.value)} placeholder="Min. 8 karakter, huruf besar/kecil, dan angka" required value={newPassword} />
              </label>
              <label>Konfirmasi kata sandi baru
                <PasswordInput autoComplete="new-password" maxLength={128} onChange={(event) => setConfirmPassword(event.target.value)} required value={confirmPassword} />
              </label>
              <PasswordRequirements confirmation={confirmPassword} password={newPassword} />
              <button className="apply-button" disabled={isSavingPassword} type="submit">
                {isSavingPassword ? 'Menyimpan...' : 'Ganti kata sandi'}
              </button>
            </form>
          )}
        </>
      )}
      {error && <p className="login-error" role="alert">{error}</p>}
      <SuccessPopup message={notice} onClose={setNotice} />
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
    </section>
  )
}
