import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { apiRequest } from '../../api'
import SearchableSelect from '../../components/SearchableSelect'
import { AdminTableSkeleton } from '../../components/Skeletons'
import { AdminTableToolbar, ConfirmDialog, AdminFormDialog } from './AdminPrimitives'
import { AdminTablePagination } from './AdminPagination'
import { useAdminPagination } from './useAdminPagination'
import { exportTable } from './exportTable'
import SuccessPopup from '../../components/SuccessPopup'

const EMPTY_LIST = []
const EMPTY_VACANCY_ORG = { divisions: EMPTY_LIST, departments: EMPTY_LIST, bureaus: EMPTY_LIST }
const EMPTY_MASTER_DATA = { divisions: EMPTY_LIST, departments: EMPTY_LIST, bureaus: EMPTY_LIST }

export function VacancyUnitLevelManager({
  level,
  vacancyOrganization = EMPTY_VACANCY_ORG,
  masterData = EMPTY_MASTER_DATA,
  isLoading,
  onRefresh,
}) {
  const definitions = {
    divisions: { label: 'Divisi', collection: 'divisions', path: '/admin/divisions' },
    departments: {
      label: 'Departemen',
      collection: 'departments',
      path: '/admin/departments',
      parentCollection: 'divisions',
      parentField: 'division_id',
      parentLabel: 'Divisi',
    },
    bureaus: {
      label: 'Biro / bengkel',
      collection: 'bureaus',
      path: '/admin/bureaus',
      parentCollection: 'departments',
      parentField: 'department_id',
      parentLabel: 'Departemen',
    },
  }
  const definition = definitions[level]
  const items = vacancyOrganization[definition.collection] ?? EMPTY_LIST
  const parents = definition.parentCollection ? (vacancyOrganization[definition.parentCollection] ?? EMPTY_LIST) : EMPTY_LIST
  const masterDivisions = masterData.divisions ?? EMPTY_LIST
  const masterDepartments = masterData.departments ?? EMPTY_LIST

  const [form, setForm] = useState({
    name: '',
    master_division_id: '',
    master_department_id: '',
    description: '',
    secretariat_name: '',
    secretariat_description: '',
    unit_type: 'biro',
  })
  const [parentId, setParentId] = useState('')
  const [search, setSearch] = useState('')
  const [parentFilter, setParentFilter] = useState('all')
  const [divisionFilter, setDivisionFilter] = useState('all')
  const [editingId, setEditingId] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false)
  const [pendingDelete, setPendingDelete] = useState(null)
  const [isDeleting, setIsDeleting] = useState(false)

  const editingItem = useMemo(
    () => (editingId ? items.find((item) => item.id === editingId) ?? null : null),
    [editingId, items],
  )

  const usedMasterDivisionIds = useMemo(() => new Set(
    (vacancyOrganization.divisions ?? [])
      .filter((division) => division.id !== editingId && division.master_division_id)
      .map((division) => division.master_division_id),
  ), [editingId, vacancyOrganization.divisions])

  const availableMasterDivisionOptions = useMemo(() => (
    masterDivisions
      .filter((masterDiv) => !usedMasterDivisionIds.has(masterDiv.id))
      .map((masterDiv) => ({ value: String(masterDiv.id), label: masterDiv.name }))
  ), [masterDivisions, usedMasterDivisionIds])

  const selectedVacancyDivision = useMemo(() => {
    if (level !== 'departments') return null
    const targetDivisionId = editingItem ? editingItem.division_id : Number(parentId)
    if (!targetDivisionId) return null
    return (vacancyOrganization.divisions ?? []).find((division) => division.id === targetDivisionId) ?? null
  }, [editingItem, level, parentId, vacancyOrganization.divisions])

  const usedMasterDepartmentIds = useMemo(() => new Set(
    (vacancyOrganization.departments ?? [])
      .filter((department) => department.id !== editingId && department.master_department_id)
      .map((department) => department.master_department_id),
  ), [editingId, vacancyOrganization.departments])

  const availableMasterDepartmentOptions = useMemo(() => {
    if (level !== 'departments' || !selectedVacancyDivision?.master_division_id) return []
    return masterDepartments
      .filter((masterDept) => (
        masterDept.division_id === selectedVacancyDivision.master_division_id
        && !usedMasterDepartmentIds.has(masterDept.id)
      ))
      .map((masterDept) => ({ value: String(masterDept.id), label: masterDept.name }))
  }, [level, masterDepartments, selectedVacancyDivision, usedMasterDepartmentIds])

  function resetForm() {
    setForm({
      name: '',
      master_division_id: '',
      master_department_id: '',
      description: '',
      secretariat_name: '',
      secretariat_description: '',
      unit_type: 'biro',
    })
    setParentId('')
    setEditingId(null)
    setIsCreateModalOpen(false)
  }

  function getParentName(item) {
    if (!item) return '-'
    if (level === 'departments') {
      return vacancyOrganization.divisions.find((division) => division.id === item.division_id)?.name || 'Divisi tidak ditemukan'
    }
    if (level === 'bureaus') {
      const department = vacancyOrganization.departments.find((entry) => entry.id === item.department_id)
      const division = vacancyOrganization.divisions.find((entry) => entry.id === department?.division_id)
      return `${division?.name || 'Divisi'} / ${department?.name || 'Departemen'}`
    }
    return '-'
  }

  function getParentOptionName(parent) {
    if (level !== 'bureaus') return parent.name
    const division = vacancyOrganization.divisions.find((item) => item.id === parent.division_id)
    return `${division?.name || 'Divisi tidak ditemukan'} / ${parent.name}`
  }

  const parentFilterOptions = level === 'bureaus' && divisionFilter !== 'all'
    ? parents.filter((parent) => String(parent.division_id) === divisionFilter)
    : parents

  const filteredItems = items.filter((item) => {
    const query = search.trim().toLocaleLowerCase('id')
    const matchesSearch = [
      item.name,
      item.description,
      item.secretariat_name,
      item.secretariat_description,
      getParentName(item),
    ].join(' ').toLocaleLowerCase('id').includes(query)
    const department = level === 'bureaus'
      ? vacancyOrganization.departments.find((entry) => entry.id === item.department_id)
      : null
    const matchesDivision = level !== 'bureaus'
      || divisionFilter === 'all'
      || String(department?.division_id) === divisionFilter
    const matchesParent = !definition.parentField
      || parentFilter === 'all'
      || String(item[definition.parentField]) === parentFilter
    return matchesSearch && matchesDivision && matchesParent
  })
  const { items: pageItems, page, setPage } = useAdminPagination(filteredItems)

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setNotice('')

    if (level === 'divisions' && !form.master_division_id) {
      setError('Pilih divisi dari Master Data terlebih dahulu.')
      return
    }
    if (level === 'departments' && !editingId && !parentId) {
      setError('Pilih divisi induk terlebih dahulu.')
      return
    }
    if (level === 'departments' && !form.master_department_id) {
      setError('Pilih departemen dari Master Data terlebih dahulu.')
      return
    }

    setIsSaving(true)
    const body = {
      description: form.description.trim(),
    }
    if (level === 'divisions') {
      body.master_division_id = Number(form.master_division_id)
      body.secretariat_name = form.secretariat_name.trim()
      body.secretariat_description = form.secretariat_description.trim()
    } else if (level === 'departments') {
      body.master_department_id = Number(form.master_department_id)
      if (!editingId) body.division_id = Number(parentId)
    } else {
      body.name = form.name.trim()
      body.unit_type = form.unit_type
      if (!editingId) body.department_id = Number(parentId)
    }

    try {
      await apiRequest(editingId ? `${definition.path}/${editingId}` : definition.path, {
        method: editingId ? 'PUT' : 'POST',
        body: JSON.stringify(body),
      })
      setNotice(editingId ? `${definition.label} berhasil disimpan.` : `${definition.label} berhasil ditambahkan.`)
      resetForm()
      onRefresh()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSaving(false)
    }
  }

  async function deleteItem() {
    if (!pendingDelete) return
    setError('')
    setIsDeleting(true)
    try {
      await apiRequest(`${definition.path}/${pendingDelete.id}`, { method: 'DELETE' })
      if (editingId === pendingDelete.id) resetForm()
      setPendingDelete(null)
      setNotice(`${definition.label} berhasil dihapus.`)
      onRefresh()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsDeleting(false)
    }
  }

  function editItem(item) {
    setIsCreateModalOpen(false)
    setEditingId(item.id)
    setForm({
      name: item.name,
      master_division_id: item.master_division_id ? String(item.master_division_id) : '',
      master_department_id: item.master_department_id ? String(item.master_department_id) : '',
      description: item.description || '',
      secretariat_name: item.secretariat_name || '',
      secretariat_description: item.secretariat_description || '',
      unit_type: item.unit_type || 'biro',
    })
    setParentId(item.division_id ? String(item.division_id) : item.department_id ? String(item.department_id) : '')
    setError('')
    setNotice('')
  }

  function openCreateForm() {
    resetForm()
    setError('')
    setNotice('')
    setIsCreateModalOpen(true)
  }

  const isSubmitDisabled = isSaving
    || (definition.parentField && !editingId && !parents.length)
    || (level === 'divisions' && !availableMasterDivisionOptions.length)
    || (level === 'departments' && (!selectedVacancyDivision || !availableMasterDepartmentOptions.length))

  const editorForm = (
    <form className={isCreateModalOpen ? 'organization-form admin-popup-form' : 'organization-form'} onSubmit={handleSubmit}>
      <p className="organization-help admin-form-wide"><em>*</em> Wajib diisi. Kolom bertanda (opsional) boleh dikosongkan.</p>
      {level === 'departments' && (
        <label>
          <span>{definition.parentLabel} {!editingId && <em>*</em>}</span>
          <SearchableSelect
            disabled={Boolean(editingId) || !parents.length}
            onChange={(value) => {
              setParentId(value)
              setForm((current) => ({ ...current, master_department_id: '' }))
            }}
            options={editingId
              ? [{ value: getParentName(editingItem), label: getParentName(editingItem) }]
              : parents.map((parent) => ({ value: String(parent.id), label: getParentOptionName(parent) }))}
            placeholder="Pilih divisi lowongan"
            required={!editingId}
            value={editingId ? getParentName(editingItem) : parentId}
          />
        </label>
      )}
      {level === 'divisions' && (
        <label>
          <span>Divisi (dari Master Data) <em>*</em></span>
          <SearchableSelect
            disabled={!availableMasterDivisionOptions.length}
            onChange={(value) => setForm((current) => ({ ...current, master_division_id: value }))}
            options={availableMasterDivisionOptions}
            placeholder={availableMasterDivisionOptions.length ? 'Pilih divisi dari Master Data' : 'Semua divisi Master Data sudah terdaftar'}
            required
            value={form.master_division_id}
          />
          {!availableMasterDivisionOptions.length && (
            <small className="organization-help">Tambahkan divisi baru di menu Master Data terlebih dahulu agar muncul di pilihan ini.</small>
          )}
        </label>
      )}
      {level === 'departments' && (
        <label>
          <span>Departemen (dari Master Data) <em>*</em></span>
          <SearchableSelect
            disabled={!selectedVacancyDivision || !availableMasterDepartmentOptions.length}
            onChange={(value) => setForm((current) => ({ ...current, master_department_id: value }))}
            options={availableMasterDepartmentOptions}
            placeholder={
              !selectedVacancyDivision
                ? 'Pilih divisi terlebih dahulu'
                : availableMasterDepartmentOptions.length
                  ? 'Pilih departemen dari Master Data'
                  : 'Semua departemen Master Data untuk divisi ini sudah terdaftar'
            }
            required
            value={form.master_department_id}
          />
          {selectedVacancyDivision && !availableMasterDepartmentOptions.length && (
            <small className="organization-help">Tambahkan departemen baru pada divisi ini melalui menu Master Data agar muncul di pilihan ini.</small>
          )}
        </label>
      )}
      {level === 'bureaus' && (
        <>
          <label>
            <span>{definition.label} <em>*</em></span>
            <input maxLength={160} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} required value={form.name} />
          </label>
          <label>
            <span>{definition.parentLabel} {!editingId && <em>*</em>}</span>
            <SearchableSelect
              disabled={Boolean(editingId) || !parents.length}
              onChange={setParentId}
              options={editingId
                ? [{ value: getParentName(editingItem), label: getParentName(editingItem) }]
                : parents.map((parent) => ({ value: String(parent.id), label: getParentOptionName(parent) }))}
              placeholder={`Pilih ${definition.parentLabel.toLocaleLowerCase('id')}`}
              required={!editingId}
              value={editingId ? getParentName(editingItem) : parentId}
            />
          </label>
          <label>
            <span>Jenis unit <em>*</em></span>
            <SearchableSelect
              onChange={(value) => setForm((current) => ({ ...current, unit_type: value }))}
              options={[{ value: 'biro', label: 'Biro' }, { value: 'bengkel', label: 'Bengkel' }]}
              required
              value={form.unit_type}
            />
          </label>
        </>
      )}
      <label>
        <span>Deskripsi {definition.label.toLocaleLowerCase('id')} (opsional)</span>
        <textarea maxLength={4000} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} rows={4} value={form.description} />
      </label>
      {level === 'divisions' && (
        <>
          <label>
            <span>Sekretariat Divisi (opsional)</span>
            <input maxLength={160} onChange={(event) => setForm((current) => ({ ...current, secretariat_name: event.target.value }))} value={form.secretariat_name} />
          </label>
          <label>
            <span>Deskripsi Sekretariat Divisi (opsional)</span>
            <textarea maxLength={4000} onChange={(event) => setForm((current) => ({ ...current, secretariat_description: event.target.value }))} rows={4} value={form.secretariat_description} />
          </label>
        </>
      )}
      {definition.parentField && !parents.length && (
        <p className="organization-help">Tambahkan {definition.parentLabel.toLocaleLowerCase('id')} terlebih dahulu agar dapat menghubungkan data ini.</p>
      )}
      {error && <p className="admin-alert error" role="alert">{error}</p>}
      <div className="organization-form-actions">
        {editingId && <button className="detail-button" onClick={resetForm} type="button">Batal edit</button>}
        {isCreateModalOpen && <button className="detail-button" onClick={resetForm} type="button">Batal</button>}
        <button className="apply-button" disabled={isSubmitDisabled} type="submit">
          {isSaving ? 'Menyimpan...' : editingId ? 'Simpan perubahan' : `Tambah ${definition.label.toLocaleLowerCase('id')}`}
        </button>
      </div>
    </form>
  )

  return (
    <section className="admin-organization-view">
      <div className="admin-table-heading">
        <div>
          <h2>Kelola {definition.label.toLocaleLowerCase('id')}</h2>
          <p>{items.length} {definition.label.toLocaleLowerCase('id')} terdaftar</p>
        </div>
        <button className="apply-button" onClick={openCreateForm} type="button"><Plus size={16} /> Tambah {definition.label.toLocaleLowerCase('id')}</button>
      </div>
      {editingId && (
        <AdminFormDialog
          className="admin-compact-editor-modal"
          onClose={resetForm}
          title={`Edit ${definition.label.toLocaleLowerCase('id')}`}
        >
          {editorForm}
        </AdminFormDialog>
      )}
      <AdminTableToolbar
        filters={level === 'bureaus'
          ? [
              {
                label: 'Divisi',
                value: divisionFilter,
                onChange: (value) => {
                  setDivisionFilter(value)
                  setParentFilter('all')
                },
                options: vacancyOrganization.divisions.map((division) => ({
                  value: String(division.id),
                  label: division.name,
                })),
              },
              {
                label: 'Departemen',
                value: parentFilter,
                onChange: setParentFilter,
                options: parentFilterOptions.map((parent) => ({
                  value: String(parent.id),
                  label: getParentOptionName(parent),
                })),
              },
            ]
          : definition.parentField ? [{
              label: definition.parentLabel,
              value: parentFilter,
              onChange: setParentFilter,
              options: parents.map((parent) => ({ value: String(parent.id), label: parent.name })),
            }] : []}
        onPageChange={setPage}
        onSearchChange={setSearch}
        search={search}
        searchPlaceholder={`Cari ${definition.label.toLocaleLowerCase('id')}${definition.parentField ? ' atau induknya' : ''}...`}
        onDownload={(format, context) => exportTable(format, {
          filename: `lowongan-${level}`,
          title: level === 'divisions'
            ? 'Daftar Divisi Lowongan'
            : level === 'departments'
              ? 'Daftar Departemen Lowongan'
              : 'Daftar Biro dan Bengkel Lowongan',
          subtitle: `${filteredItems.length} data`,
          headers: level === 'divisions'
            ? ['Divisi', 'Deskripsi', 'Sekretariat', 'Deskripsi sekretariat']
            : level === 'departments'
              ? ['Departemen', 'Divisi', 'Deskripsi']
              : ['Unit kerja', 'Jenis unit', 'Departemen / divisi', 'Deskripsi'],
          rows: filteredItems.map((item) => level === 'divisions'
            ? [item.name, item.description, item.secretariat_name, item.secretariat_description]
            : level === 'departments'
              ? [item.name, getParentName(item), item.description]
              : [item.name, item.unit_type === 'bengkel' ? 'Bengkel' : 'Biro', getParentName(item), item.description]),
        }, context)}
        downloadDisabled={isLoading || !filteredItems.length}
      />
      <div className="admin-table-scroll">
        {isLoading ? (
          <AdminTableSkeleton columns={level === 'divisions' ? 5 : 4} label="Memuat data lowongan unit kerja" rows={5} />
        ) : filteredItems.length ? (
          <table className="admin-table organization-table">
            <thead>
              <tr>
                <th>NAMA</th>
                {level === 'bureaus' && <th>JENIS UNIT</th>}
                <th>DESKRIPSI</th>
                {level === 'divisions' && <><th>SEKRETARIAT DIVISI</th><th>DESKRIPSI SEKRETARIAT</th></>}
                {definition.parentField && <th>{definition.parentLabel.toUpperCase()}</th>}
                <th className="admin-actions-head">AKSI</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((item) => (
                <tr key={item.id}>
                  <td className="position-name">{item.name}</td>
                  {level === 'bureaus' && <td>{item.unit_type === 'bengkel' ? 'Bengkel' : 'Biro'}</td>}
                  {level === 'divisions' ? (
                    <>
                      <td>{item.description || '-'}</td>
                      <td className="position-name">{item.secretariat_name || '-'}</td>
                      <td>{item.secretariat_description || '-'}</td>
                    </>
                  ) : (
                    <td>{item.description || '-'}</td>
                  )}
                  {definition.parentField && <td>{getParentName(item)}</td>}
                  <td className="admin-row-actions">
                    <button className="admin-small-button" onClick={() => editItem(item)} type="button">Edit</button>
                    <button className="admin-small-button danger" onClick={() => { setError(''); setPendingDelete(item) }} type="button">Hapus</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="admin-loading">{items.length ? 'Tidak ada data yang cocok.' : `Belum ada ${definition.label.toLocaleLowerCase('id')}.`}</div>
        )}
      </div>
      {!isLoading && (
        <AdminTablePagination onPageChange={setPage} page={page} total={filteredItems.length} />
      )}
      <SuccessPopup message={notice} onClose={setNotice} />
      {isCreateModalOpen && (
        <AdminFormDialog className="admin-compact-editor-modal" onClose={resetForm} title={`Tambah ${definition.label.toLocaleLowerCase('id')}`}>
          {editorForm}
        </AdminFormDialog>
      )}
      {pendingDelete && (
        <ConfirmDialog
          error={error}
          isBusy={isDeleting}
          message={`Data ${definition.label.toLocaleLowerCase('id')} "${pendingDelete.name}" akan dihapus permanen. Penghapusan ditolak jika masih memiliki unit bawahan atau digunakan oleh lowongan, akun admin, maupun direktori karyawan.`}
          onCancel={() => { setPendingDelete(null); setError('') }}
          onConfirm={() => void deleteItem()}
          title={`Hapus ${definition.label.toLocaleLowerCase('id')}?`}
        />
      )}
    </section>
  )
}

export function VacancyUnitManager({
  vacancyOrganization = EMPTY_VACANCY_ORG,
  masterData = EMPTY_MASTER_DATA,
  isLoading,
  onRefresh,
}) {
  const [level, setLevel] = useState('divisions')
  const levels = [
    { id: 'divisions', label: 'Divisi', count: vacancyOrganization.divisions.length, guide: 'Pilih Divisi dari Master Data untuk dibuka sebagai tujuan lowongan.' },
    { id: 'departments', label: 'Departemen', count: vacancyOrganization.departments.length, guide: 'Pilih Divisi, lalu pilih Departemen dari Master Data untuk dibuka sebagai tujuan lowongan.' },
    { id: 'bureaus', label: 'Biro / Bengkel', count: vacancyOrganization.bureaus.length, guide: 'Pilih Divisi, lalu Departemen untuk melihat atau menambah biro / bengkel tujuan lowongan.' },
  ]
  const activeLevel = levels.find((item) => item.id === level)

  return (
    <section className="admin-unit-work">
      <header className="admin-unit-work-header">
        <div>
          <h2>Kelola Lowongan Unit Kerja</h2>
          <p>Pilih Divisi dan Departemen dari Master Data, lalu kelola Biro / Bengkel yang dibuka untuk lowongan.</p>
        </div>
        <ul aria-label="Jumlah unit kerja lowongan" className="admin-unit-work-counts">
          {levels.map((item) => (
            <li key={item.id}>
              <strong>{item.count}</strong>
              <span>{item.label}</span>
            </li>
          ))}
        </ul>
      </header>
      <div aria-label="Tingkat unit kerja lowongan" className="admin-unit-level-tabs" role="tablist">
        {levels.map((item) => (
          <button
            aria-selected={level === item.id}
            className={level === item.id ? 'active' : ''}
            aria-controls="unit-work-panel"
            id={`unit-work-tab-${item.id}`}
            key={item.id}
            onClick={() => setLevel(item.id)}
            role="tab"
            type="button"
          >
            {item.label}
          </button>
        ))}
      </div>
      <p className="admin-unit-work-guide">
        <strong>{activeLevel?.label}:</strong> {activeLevel?.guide} Perubahan nama divisi atau departemen dilakukan dari menu Master Data agar selalu selaras.
      </p>
      <div
        aria-labelledby={`unit-work-tab-${level}`}
        id="unit-work-panel"
        role="tabpanel"
      >
        <VacancyUnitLevelManager
          isLoading={isLoading}
          key={level}
          level={level}
          masterData={masterData}
          onRefresh={onRefresh}
          vacancyOrganization={vacancyOrganization}
        />
      </div>
    </section>
  )
}

export { VacancyUnitManager as UnitWorkManager, VacancyUnitLevelManager as OrganizationManager }
