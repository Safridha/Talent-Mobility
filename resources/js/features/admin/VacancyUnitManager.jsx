import { useState } from 'react'
import { Plus } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { apiRequest } from '../../api'
import { queryKeys } from '../../query/queryKeys'
import { AdminTableSkeleton } from '../../components/Skeletons'
import { AdminFormDialog, AdminTableToolbar, ConfirmDialog } from './AdminPrimitives'
import { AdminTablePagination } from './AdminPagination'
import { useAdminPagination } from './useAdminPagination'
import { exportTable } from './exportTable'
import SuccessPopup from '../../components/SuccessPopup'

const LEVELS = {
  divisions: { label: 'Divisi', collection: 'divisions' },
  secretariats: { label: 'Sekretariat Divisi', collection: 'departments', isSecretariat: true },
  departments: { label: 'Departemen', collection: 'departments', isSecretariat: false },
  bureaus: { label: 'Biro / Bengkel', collection: 'bureaus' },
}

function VacancyLevel({ definition, organization, isLoading }) {
  const queryClient = useQueryClient()
  const { label, collection, isSecretariat } = definition
  const units = organization[collection].filter((item) => collection !== 'departments' || item.is_secretariat === isSecretariat)
  const divisionById = new Map(organization.divisions.map((item) => [item.id, item]))
  const departmentById = new Map(organization.departments.map((item) => [item.id, item]))
  const [search, setSearch] = useState('')
  const [divisionFilter, setDivisionFilter] = useState('all')
  const [form, setForm] = useState(null)
  const [deactivating, setDeactivating] = useState(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  function divisionIdOf(unit) {
    return unit.division_id ?? departmentById.get(unit.department_id)?.division_id
  }

  function parentName(unit) {
    return [divisionById.get(divisionIdOf(unit))?.name, departmentById.get(unit.department_id)?.name].filter(Boolean).join(' / ')
  }

  const activeUnits = units.filter((unit) => unit.is_vacancy_unit)
  const availableUnits = units.filter((unit) => !unit.is_vacancy_unit)
  const selectedUnit = units.find((unit) => String(unit.id) === form?.id)
  const hasParent = collection !== 'divisions'
  const needle = search.trim().toLocaleLowerCase('id')
  const rows = activeUnits.filter((unit) => (
    (divisionFilter === 'all' || String(divisionIdOf(unit)) === divisionFilter)
    && [unit.name, parentName(unit), unit.description].some((value) => value?.toLocaleLowerCase('id').includes(needle))
  ))
  const { items: pageRows, page, setPage } = useAdminPagination(rows)

  function openForm(unit) {
    setError('')
    setForm({ id: unit ? String(unit.id) : '', description: unit?.description ?? '', editing: Boolean(unit) })
  }

  async function save(unit, changes) {
    if (!unit) return
    setIsSaving(true)
    setError('')
    try {
      await apiRequest(`/admin/vacancy-units/${collection}/${unit.id}`, {
        method: 'PATCH',
        body: JSON.stringify(changes),
      })
      setForm(null)
      setDeactivating(null)
      setNotice(changes.is_vacancy_unit === false ? 'Lowongan unit kerja dinonaktifkan.' : 'Lowongan unit kerja disimpan.')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.adminOrganization }),
        queryClient.invalidateQueries({ queryKey: queryKeys.adminMasterData }),
        queryClient.invalidateQueries({ queryKey: queryKeys.publicOrganization }),
      ])
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <section className="admin-organization-view">
      <div className="admin-table-heading">
        <h3>{label}</h3>
        <button className="apply-button" disabled={isLoading || !availableUnits.length} onClick={() => openForm()} type="button">
          <Plus size={16} /> Aktifkan unit
        </button>
      </div>
      <AdminTableToolbar
        filters={hasParent ? [{
          label: 'Divisi',
          value: divisionFilter,
          onChange: setDivisionFilter,
          options: organization.divisions.map((unit) => ({ value: String(unit.id), label: unit.name })),
        }] : []}
        onPageChange={setPage}
        onSearchChange={setSearch}
        search={search}
        searchPlaceholder={`Cari ${label.toLocaleLowerCase('id')}...`}
        onDownload={(format, context) => exportTable(format, {
          filename: `lowongan-${collection}`,
          title: `Daftar ${label} Lowongan`,
          subtitle: `${rows.length} data`,
          headers: [label, ...(hasParent ? ['Unit induk'] : []), 'Deskripsi'],
          rows: rows.map((unit) => [unit.name, ...(hasParent ? [parentName(unit)] : []), unit.description]),
        }, context)}
        downloadDisabled={isLoading || !rows.length}
      />
      <div className="admin-table-scroll">
        {isLoading ? (
          <AdminTableSkeleton columns={hasParent ? 4 : 3} label="Memuat lowongan unit kerja" rows={5} />
        ) : rows.length ? (
          <table className="admin-table organization-table">
            <thead><tr><th>Nama</th>{hasParent && <th>Unit induk</th>}<th>Deskripsi</th><th className="admin-actions-head">Aksi</th></tr></thead>
            <tbody>{pageRows.map((unit) => (
              <tr key={unit.id}>
                <td className="position-name">{unit.name}</td>
                {hasParent && <td>{parentName(unit)}</td>}
                <td>{unit.description || '–'}</td>
                <td className="admin-row-actions">
                  <button className="admin-small-button" onClick={() => openForm(unit)} type="button">Edit deskripsi</button>
                  <button className="admin-small-button danger" onClick={() => { setError(''); setDeactivating(unit) }} type="button">Nonaktifkan</button>
                </td>
              </tr>
            ))}</tbody>
          </table>
        ) : (
          <div className="admin-loading">{activeUnits.length ? 'Tidak ada data yang cocok.' : 'Belum ada unit aktif untuk lowongan.'}</div>
        )}
      </div>
      {!isLoading && <AdminTablePagination onPageChange={setPage} page={page} total={rows.length} />}
      {form && (
        <AdminFormDialog className="admin-compact-editor-modal" onClose={() => setForm(null)} title={form.editing ? 'Edit deskripsi lowongan' : `Aktifkan ${label.toLocaleLowerCase('id')}`}>
          <form className="organization-form" onSubmit={(event) => {
            event.preventDefault()
            void save(selectedUnit, { description: form.description, is_vacancy_unit: form.editing ? undefined : true })
          }}>
            {form.editing ? <p className="organization-help">{selectedUnit?.name}</p> : (
              <label>{label} dari Master Data
                <select name="unit_id" onChange={(event) => {
                  const unit = availableUnits.find((item) => String(item.id) === event.target.value)
                  setForm({ ...form, id: event.target.value, description: unit?.description ?? '' })
                }} required value={form.id}>
                  <option value="">Pilih unit</option>
                  {availableUnits.map((unit) => (
                    <option key={unit.id} value={unit.id}>{[parentName(unit), unit.name].filter(Boolean).join(' / ')}</option>
                  ))}
                </select>
              </label>
            )}
            <label>Deskripsi lowongan
              <textarea maxLength={4000} name="description" onChange={(event) => setForm({ ...form, description: event.target.value })} rows={4} value={form.description} />
            </label>
            {error && <p className="admin-alert error" role="alert">{error}</p>}
            <div className="organization-form-actions">
              <button className="detail-button" onClick={() => setForm(null)} type="button">Batal</button>
              <button className="apply-button" disabled={isSaving} type="submit">{isSaving ? 'Menyimpan...' : form.editing ? 'Simpan deskripsi' : 'Aktifkan unit'}</button>
            </div>
          </form>
        </AdminFormDialog>
      )}
      {deactivating && (
        <ConfirmDialog
          error={error}
          isBusy={isSaving}
          message={`Tutup lowongan untuk ${deactivating.name}? Unit dan riwayat lamaran tetap tersimpan.`}
          onCancel={() => setDeactivating(null)}
          onConfirm={() => void save(deactivating, { is_vacancy_unit: false })}
          title="Nonaktifkan lowongan"
        />
      )}
      <SuccessPopup message={notice} onClose={setNotice} />
    </section>
  )
}

export default function VacancyUnitManager({ organization, isLoading }) {
  const [level, setLevel] = useState('divisions')
  return (
    <section className="admin-unit-work">
      <header className="admin-unit-work-header">
        <div><h2>Kelola Lowongan Unit Kerja</h2><p>Aktifkan unit dari Master Data dan isi deskripsi lowongannya.</p></div>
      </header>
      <nav aria-label="Jenis unit lowongan" className="admin-unit-level-tabs">
        {Object.entries(LEVELS).map(([id, { label }]) => (
          <button aria-pressed={level === id} className={level === id ? 'active' : ''} key={id} onClick={() => setLevel(id)} type="button">{label}</button>
        ))}
      </nav>
      <VacancyLevel definition={LEVELS[level]} isLoading={isLoading} key={level} organization={organization} />
    </section>
  )
}
