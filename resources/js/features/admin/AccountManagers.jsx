import { useEffect, useRef, useState } from 'react'
import { Database, FileSpreadsheet, KeyRound, MoreVertical, Plus, Shield, ShieldCheck, Trash2, Users } from 'lucide-react'
import { apiRequest } from '../../api'
import SearchableSelect from '../../components/SearchableSelect'
import { AdminTableSkeleton } from '../../components/Skeletons'
import { AdminTableToolbar, ConfirmDialog, AdminFormDialog } from './AdminPrimitives'
import { AdminTablePagination } from './AdminPagination'
import { useAdminPagination } from './useAdminPagination'
import { exportTable } from './exportTable'
import { buildAccountsExport } from './exportSpecs'
import SuccessPopup from '../../components/SuccessPopup'
import ApplicantImportDialog from './ApplicantImportDialog'
import EmployeeMasterManager from './EmployeeMasterManager'
import { EDUCATION_OPTIONS } from '../account/employeeOptions'
import { cleanNikInput, validateNik } from '../account/nikValidation'


const adminRoles = [
  { value: 'admin', label: 'Admin Operasional' },
  { value: 'division_head', label: 'Kepala Divisi (Kadiv)' },
  { value: 'department_head', label: 'Kepala Departemen (Kadep)' },
]

const adminPermissionGroups = [
  {
    title: 'Lamaran',
    permissions: [
      ['applications.view', 'Lihat data pelamar', 'Melihat daftar dan detail lamaran'],
      ['applications.change_status', 'Ubah tahapan seleksi', 'Memproses lamaran ke tahap berikutnya'],
      ['applications.download_documents', 'Unduh dokumen pelamar', 'Mengunduh berkas yang diunggah pelamar'],
    ],
  },
  {
    title: 'Akun pelamar',
    permissions: [
      ['applicant_accounts.manage', 'Akses kelola akun pelamar', 'Lihat daftar, buat, impor, aktif/nonaktif, dan master data'],
      ['applicant_accounts.edit', 'Edit data akun', 'Ubah nama, NIP, email, dan data kepegawaian'],
      ['applicant_accounts.reset_password', 'Reset kata sandi', 'Kembalikan ke kata sandi awal pelamar'],
      ['applicant_accounts.delete', 'Hapus akun permanen', 'Menghapus akun beserta seluruh lamaran dan dokumennya'],
    ],
  },
]

const APPLICATION_PERMISSIONS = [
  'applications.view',
  'applications.change_status',
  'applications.download_documents',
]
const APPLICANT_ACCOUNT_PERMISSIONS = [
  'applicant_accounts.manage',
  'applicant_accounts.edit',
  'applicant_accounts.reset_password',
  'applicant_accounts.delete',
]
// Sub-grants only make sense (and are only accepted by the API) together with the base grant.
const APPLICANT_ACCOUNT_SUB_PERMISSIONS = APPLICANT_ACCOUNT_PERMISSIONS.slice(1)
const ADMIN_PERMISSIONS = [...APPLICATION_PERMISSIONS, ...APPLICANT_ACCOUNT_PERMISSIONS]
const ACTIVE_ADMIN_PERMISSION_KEYS = new Set(ADMIN_PERMISSIONS)
const defaultAdminPermissions = {
  // Same as the server defaults: everything except the irreversible permanent delete.
  admin: ADMIN_PERMISSIONS.filter((permission) => permission !== 'applicant_accounts.delete'),
  division_head: APPLICATION_PERMISSIONS,
  department_head: APPLICATION_PERMISSIONS,
  super_admin: [],
}

const ACTIVE_WINDOW_MS = 5 * 60 * 1000

function describeLastActivity(account, now) {
  const seen = account.last_seen_at ? new Date(account.last_seen_at).getTime() : NaN
  const login = account.last_login_at ? new Date(account.last_login_at).getTime() : NaN
  const latest = Math.max(Number.isNaN(seen) ? 0 : seen, Number.isNaN(login) ? 0 : login)
  if (!latest) return { active: false, label: 'Belum pernah login' }
  const diff = Math.max(0, now - latest)
  if (diff < ACTIVE_WINDOW_MS) return { active: true, label: 'Sedang aktif' }
  const minutes = Math.floor(diff / 60000)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  const months = Math.floor(days / 30)
  let label
  if (months >= 1) label = `${months} bulan yang lalu`
  else if (days >= 1) label = `${days} hari yang lalu`
  else if (hours >= 1) label = `${hours} jam yang lalu`
  else label = `${minutes} menit yang lalu`
  return { active: false, label, title: new Date(latest).toLocaleString('id-ID') }
}

function permissionsForRole(role) {
  return defaultAdminPermissions[role] || []
}

function applyPermissionToggle(currentPermissions, permission, checked) {
  const permissions = new Set(currentPermissions)
  if (checked) {
    permissions.add(permission)
    if (permission.startsWith('applications.') && permission !== 'applications.view') permissions.add('applications.view')
    if (APPLICANT_ACCOUNT_SUB_PERMISSIONS.includes(permission)) permissions.add('applicant_accounts.manage')
  } else {
    permissions.delete(permission)
    if (permission === 'applicant_accounts.manage') {
      for (const key of APPLICANT_ACCOUNT_SUB_PERMISSIONS) permissions.delete(key)
    }
    if (permission === 'applications.view') {
      for (const key of ['applications.change_status', 'applications.download_documents']) permissions.delete(key)
    }
  }
  return [...permissions]
}

function emptyAccountForm() {
  return {
    name: '',
    employee_number: '',
    nik: '',
    division_id: '',
    department_id: '',
    bureau_id: '',
    position_title: '',
    last_education: '',
    email: '',
    reset_password: false,
    admin_role: '',
    permissions: [],
  }
}


function useNow(intervalMs = 30000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(timer)
  }, [intervalMs])
  return now
}

export function AccountListManager({
  accountType,
  currentAdminId,
  organization,
  canEdit = false,
  canResetPassword = false,
  canPermanentlyDelete = false,
  canGrantAdmin = false,
}) {
  const isAdminAccount = accountType === 'admin'
  const accountsPath = isAdminAccount ? '/admin/admin-accounts' : '/admin/accounts'
  const accountKind = isAdminAccount ? 'admin' : 'pelamar'
  const now = useNow()
  const [accounts, setAccounts] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [divisionFilter, setDivisionFilter] = useState('all')
  const [editingId, setEditingId] = useState(null)
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false)
  // New key each time the create dialog opens; resent on retries/double clicks of the same submission.
  const createKey = useRef('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [form, setForm] = useState(emptyAccountForm)
  const [pendingDelete, setPendingDelete] = useState(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [pendingPermanentDelete, setPendingPermanentDelete] = useState(null)
  const [isPermanentDeleting, setIsPermanentDeleting] = useState(false)
  const [updatingStatusId, setUpdatingStatusId] = useState(null)
  const [pendingReset, setPendingReset] = useState(null)
  const [isResetting, setIsResetting] = useState(false)
  const [openActionMenu, setOpenActionMenu] = useState(null)
  const [grantingAccount, setGrantingAccount] = useState(null)
  const [grantForm, setGrantForm] = useState(emptyAccountForm)
  const [grantError, setGrantError] = useState('')
  const [isGranting, setIsGranting] = useState(false)
  const divisions = organization?.divisions ?? []
  const departments = organization?.departments ?? []
  const [employeeMaster, setEmployeeMaster] = useState({ divisions: [], departments: [], bureaus: [] })
  const [isImportOpen, setIsImportOpen] = useState(false)

  function loadEmployeeMaster() {
    if (isAdminAccount) return
    apiRequest('/admin/employee-master')
      .then((response) => setEmployeeMaster({ bureaus: [], ...response }))
      .catch(() => {})
  }

  useEffect(loadEmployeeMaster, [isAdminAccount])

  useEffect(() => {
    let active = true
    apiRequest(accountsPath)
      .then((response) => {
        if (active) {
          if (!Array.isArray(response.data)) {
            throw new Error(`Backend belum menyediakan daftar akun ${accountKind}. Jalankan backend versi terbaru dan terapkan migrasi database.`)
          }
          setAccounts(response.data)
          setLoadError('')
        }
      })
      .catch((requestError) => {
        if (active) setLoadError(requestError.message)
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })
    return () => { active = false }
  }, [accountKind, accountsPath, refreshKey])

  useEffect(() => {
    // Quietly refresh so the "Sedang aktif" / last-login column stays current.
    const timer = window.setInterval(() => {
      if (document.hidden) return
      apiRequest(accountsPath)
        .then((response) => { if (Array.isArray(response.data)) setAccounts(response.data) })
        .catch(() => {})
    }, 60000)
    return () => window.clearInterval(timer)
  }, [accountsPath])

  useEffect(() => {
    if (!openActionMenu) return undefined
    function handleOutside(event) {
      if (event.target instanceof Element && (event.target.closest('.account-action-menu') || event.target.closest('.account-more-button'))) {
        return
      }
      setOpenActionMenu(null)
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') setOpenActionMenu(null)
    }
    function handleViewportChange() {
      setOpenActionMenu(null)
    }
    document.addEventListener('pointerdown', handleOutside)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('scroll', handleViewportChange, true)
    window.addEventListener('resize', handleViewportChange)
    return () => {
      document.removeEventListener('pointerdown', handleOutside)
      document.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('scroll', handleViewportChange, true)
      window.removeEventListener('resize', handleViewportChange)
    }
  }, [openActionMenu])

  function refreshAccounts() {
    setLoadError('')
    setIsLoading(true)
    setRefreshKey((current) => current + 1)
  }

  function resetForm() {
    setForm(emptyAccountForm())
    setEditingId(null)
    setIsCreateModalOpen(false)
  }

  async function submitAccount(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (isAdminAccount && form.admin_role !== 'super_admin' && form.permissions.length === 0) {
      setError('Akun admin harus memiliki setidaknya satu hak akses.')
      return
    }
    if (!isAdminAccount && form.nik.trim()) {
      const nikCheck = validateNik(form.nik, { required: false })
      if (!nikCheck.valid) {
        setError(nikCheck.message)
        return
      }
    }
    setIsSaving(true)
    const body = { name: form.name.trim(), email: form.email.trim() }
    if (editingId && (isAdminAccount || canResetPassword)) body.reset_password = form.reset_password
    body.employee_number = form.employee_number.trim()
    if (!isAdminAccount) {
      body.nik = cleanNikInput(form.nik)
      body.division_id = form.division_id ? Number(form.division_id) : null
      body.department_id = form.department_id ? Number(form.department_id) : null
      body.bureau_id = form.bureau_id ? Number(form.bureau_id) : null
      body.position_title = form.position_title.trim()
      body.last_education = form.last_education
    }
    if (isAdminAccount) {
      body.admin_role = form.admin_role
      body.division_id = form.admin_role === 'division_head' ? Number(form.division_id) : null
      body.department_id = form.admin_role === 'department_head' ? Number(form.department_id) : null
      body.bureau_id = null
      body.permissions = form.permissions
    }
    try {
      await apiRequest(editingId ? `${accountsPath}/${editingId}` : accountsPath, {
        method: editingId ? 'PUT' : 'POST',
        body: JSON.stringify(body),
        headers: !editingId && !isAdminAccount && createKey.current ? { 'Idempotency-Key': createKey.current } : undefined,
      })
      setNotice(editingId
        ? form.reset_password
          ? `Kata sandi ${accountKind} direset ke kata sandi awal. ${isAdminAccount ? 'Admin' : 'Pelamar'} wajib menggantinya saat masuk berikutnya.`
          : `Perubahan akun ${accountKind} berhasil disimpan. Sesi aktifnya telah diakhiri.`
        : `Akun ${accountKind} dibuat. ${isAdminAccount ? 'Admin' : 'Pelamar'} masuk dengan NIP dan kata sandi awal, lalu wajib menggantinya saat masuk pertama.`)
      resetForm()
      refreshAccounts()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSaving(false)
    }
  }

  function editAccount(account) {
    setIsCreateModalOpen(false)
    setEditingId(account.id)
    const role = account.admin_role || 'division_head'
    const allowedPermissions = permissionsForRole(role)
    setForm({
      ...emptyAccountForm(),
      name: account.name,
      employee_number: account.employee_number || '',
      nik: cleanNikInput(account.nik || ''),
      position_title: account.position_title || '',
      last_education: account.last_education || '',
      email: account.email || '',
      admin_role: role,
      division_id: account.division_id ? String(account.division_id) : '',
      department_id: account.department_id ? String(account.department_id) : '',
      bureau_id: account.bureau_id ? String(account.bureau_id) : '',
      permissions: account.permissions || allowedPermissions,
    })
    setError('')
    setNotice('')
  }

  function openCreateForm() {
    createKey.current = crypto.randomUUID()
    resetForm()
    setError('')
    setNotice('')
    setIsCreateModalOpen(true)
  }

  function togglePermission(permission, checked) {
    setForm((current) => ({
      ...current,
      permissions: applyPermissionToggle(current.permissions, permission, checked),
    }))
  }

  function normalizeOrgText(value) {
    return String(value || '')
      .toLocaleLowerCase('id')
      .replace(/\bdan\b/g, '&')
      .replace(/[^a-z0-9&]+/g, ' ')
      .replace(/\s*&\s*/g, '&')
      .trim()
  }

  function stripParentheses(value) {
    return String(value || '').replace(/\([^)]*\)/g, ' ')
  }

  function extractParenthetical(value) {
    const matches = [...String(value || '').matchAll(/\(([^)]+)\)/g)]
    return matches.map((match) => match[1])
  }

  function inferGrantRole(positionTitle) {
    const title = String(positionTitle || '').trim().toLocaleLowerCase('id')
    if (!title) return ''
    if (/^(plt\.?|pjs\.?|pj\.?)?\s*(kepala\s+divisi|kadiv)\b/.test(title)) return 'division_head'
    if (/^(plt\.?|pjs\.?|pj\.?)?\s*(kepala\s+departemen|kadep|kadept|ka\.?\s*dep)\b/.test(title)) return 'department_head'
    return ''
  }

  function matchesOrgName(itemName, candidateName) {
    const normItem = normalizeOrgText(itemName)
    const normCand = normalizeOrgText(candidateName)
    if (!normItem || !normCand) return false
    if (normItem === normCand) return true
    if (normalizeOrgText(stripParentheses(itemName)) === normalizeOrgText(stripParentheses(candidateName))) return true
    const strippedCand = normCand.replace(/^(divisi|departemen)\s+/, '')
    const strippedItem = normItem.replace(/^(divisi|departemen)\s+/, '')
    if (strippedCand && strippedItem && (strippedItem === strippedCand || strippedItem.includes(strippedCand) || strippedCand.includes(strippedItem))) {
      // Ensure trailing numbers like "1" vs "2" match when present.
      const candNum = strippedCand.match(/\b(\d+)$/)?.[1] || ''
      const itemNum = strippedItem.match(/\b(\d+)$/)?.[1] || ''
      if (candNum === itemNum) return true
    }
    for (const paren of extractParenthetical(itemName)) {
      const normParen = normalizeOrgText(paren)
      if (!normParen) continue
      const candNum = strippedCand.match(/\b(\d+)$/)?.[1] || ''
      const itemNum = strippedItem.match(/\b(\d+)$/)?.[1] || ''
      if (candNum === itemNum && strippedCand.includes(normParen)) return true
    }
    return false
  }

  function findMatchingDivisionId(account) {
    const candidates = [
      account?.division_name,
      String(account?.position_title || '').replace(/^(plt\.?|pjs\.?|pj\.?)?\s*(kepala\s+divisi|kadiv)\s*/i, ''),
    ].filter(Boolean)
    for (const candidate of candidates) {
      const match = divisions.find((division) => matchesOrgName(division.name, candidate))
      if (match) return String(match.id)
    }
    return ''
  }

  function findMatchingDepartmentId(account) {
    const matchedDivId = findMatchingDivisionId(account)
    const scopedDepartments = matchedDivId
      ? departments.filter((department) => String(department.division_id) === matchedDivId)
      : departments
    const candidates = [
      account?.department_name,
      String(account?.position_title || '').replace(/^(plt\.?|pjs\.?|pj\.?)?\s*(kepala\s+departemen|kadep|kadept|ka\.?\s*dep)\s*/i, ''),
    ].filter(Boolean)
    for (const pool of [scopedDepartments, departments]) {
      for (const candidate of candidates) {
        const match = pool.find((department) => matchesOrgName(department.name, candidate))
        if (match) return String(match.id)
      }
    }
    return ''
  }

  function openGrantAdminModal(account) {
    setOpenActionMenu(null)
    setGrantingAccount(account)
    setGrantError('')
    const detectedRole = inferGrantRole(account.position_title)
    const suggestedDivisionId = detectedRole === 'division_head' ? findMatchingDivisionId(account) : ''
    const suggestedDepartmentId = detectedRole === 'department_head' ? findMatchingDepartmentId(account) : ''
    setGrantForm({
      ...emptyAccountForm(),
      name: account.name || '',
      employee_number: account.employee_number || '',
      email: account.email || '',
      admin_role: detectedRole,
      division_id: suggestedDivisionId,
      department_id: suggestedDepartmentId,
      bureau_id: '',
      permissions: detectedRole ? permissionsForRole(detectedRole) : [],
    })
  }

  function closeGrantModal() {
    setGrantingAccount(null)
    setGrantForm(emptyAccountForm())
    setGrantError('')
  }

  function selectGrantRole(adminRole) {
    const suggestedDivisionId = adminRole === 'division_head'
      ? findMatchingDivisionId(grantingAccount)
      : ''
    const suggestedDepartmentId = adminRole === 'department_head'
      ? findMatchingDepartmentId(grantingAccount)
      : ''
    setGrantForm((current) => ({
      ...current,
      admin_role: adminRole,
      division_id: suggestedDivisionId,
      department_id: suggestedDepartmentId,
      bureau_id: '',
      permissions: permissionsForRole(adminRole),
    }))
  }

  function toggleGrantPermission(permission, checked) {
    setGrantForm((current) => ({
      ...current,
      permissions: applyPermissionToggle(current.permissions, permission, checked),
    }))
  }

  async function submitGrantAdmin(event) {
    event.preventDefault()
    if (!grantingAccount) return
    setGrantError('')
    if (!grantForm.admin_role) {
      setGrantError('Pilih peran admin terlebih dahulu.')
      return
    }
    if (grantForm.admin_role === 'division_head' && !grantForm.division_id) {
      setGrantError('Pilih divisi yang dikelola.')
      return
    }
    if (grantForm.admin_role === 'department_head' && !grantForm.department_id) {
      setGrantError('Pilih departemen yang dikelola.')
      return
    }
    if (grantForm.permissions.length === 0) {
      setGrantError('Akun admin harus memiliki setidaknya satu hak akses.')
      return
    }
    setIsGranting(true)
    try {
      await apiRequest(`/admin/accounts/${grantingAccount.id}/grant-admin`, {
        method: 'POST',
        body: JSON.stringify({
          name: grantForm.name.trim(),
          employee_number: grantForm.employee_number.trim(),
          email: grantForm.email.trim(),
          admin_role: grantForm.admin_role,
          division_id: grantForm.admin_role === 'division_head' ? Number(grantForm.division_id) : null,
          department_id: grantForm.admin_role === 'department_head' ? Number(grantForm.department_id) : null,
          bureau_id: null,
          permissions: grantForm.permissions,
        }),
      })
      const convertedName = grantForm.name.trim()
      closeGrantModal()
      setNotice(`Akun ${convertedName} berhasil dikonversi menjadi akun admin dan akun pelamar asalnya telah dihapus.`)
      refreshAccounts()
    } catch (requestError) {
      setGrantError(requestError.message)
    } finally {
      setIsGranting(false)
    }
  }

  function toggleRowActionMenu(event, account) {
    if (openActionMenu?.account.id === account.id) {
      setOpenActionMenu(null)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    const openUp = window.innerHeight - rect.bottom < 130
    setOpenActionMenu({
      account,
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      right: Math.max(12, window.innerWidth - rect.right),
      openUp,
    })
  }

  async function setAccountActive(account, isActive) {
    if (!isActive) {
      setError('')
      setPendingDelete(account)
      return
    }
    setError('')
    setNotice('')
    setUpdatingStatusId(account.id)
    try {
      await apiRequest(
        `${accountsPath}/${account.id}/status`,
        {
          method: 'PATCH',
          body: JSON.stringify({ is_active: true }),
        },
      )
      setNotice(`Akun ${accountKind} berhasil diaktifkan kembali.`)
      refreshAccounts()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setUpdatingStatusId(null)
    }
  }

  async function resetPassword() {
    if (!pendingReset) return
    setError('')
    setIsResetting(true)
    try {
      const response = await apiRequest(`${accountsPath}/${pendingReset.id}/reset-password`, { method: 'POST' })
      setPendingReset(null)
      setNotice(response.message)
      refreshAccounts()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsResetting(false)
    }
  }

  async function deleteAccount() {
    if (!pendingDelete) return
    setError('')
    setIsDeleting(true)
    try {
      await apiRequest(`${accountsPath}/${pendingDelete.id}`, { method: 'DELETE' })
      setPendingDelete(null)
      setNotice(`Akun ${accountKind} berhasil dinonaktifkan. Riwayat dan dokumen tetap tersimpan.`)
      refreshAccounts()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsDeleting(false)
    }
  }

  async function permanentlyDeleteAccount(confirmation) {
    if (!pendingPermanentDelete) return
    setError('')
    setIsPermanentDeleting(true)
    try {
      const response = await apiRequest(`/admin/accounts/${pendingPermanentDelete.id}/permanent`, {
        method: 'DELETE',
        body: JSON.stringify({ confirmation }),
      })
      setPendingPermanentDelete(null)
      setNotice(response.message)
      refreshAccounts()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsPermanentDeleting(false)
    }
  }

  const divisionOptions = isAdminAccount ? divisions : employeeMaster.divisions
  const departmentDivisions = new Map(departments.map(({ id, division_id }) => [id, division_id]))
  const filteredAccounts = accounts.filter((account) => {
    const accountDivision = isAdminAccount && account.admin_role === 'department_head'
      ? departmentDivisions.get(account.department_id)
      : account.division_id
    return (
      `${account.name} ${account.email} ${account.admin_role || ''} ${account.scope_label || ''} ${account.employee_number || ''} ${account.nik || ''} ${account.division_name || ''} ${account.department_name || ''} ${account.bureau_name || ''} ${account.position_title || ''}`.toLocaleLowerCase('id').includes(search.trim().toLocaleLowerCase('id'))
      && (statusFilter === 'all' || (account.is_active ? 'active' : 'inactive') === statusFilter)
      && (divisionFilter === 'all' || (accountDivision == null ? 'none' : String(accountDivision)) === divisionFilter)
    )
  })
  const { items: pageAccounts, page, setPage } = useAdminPagination(filteredAccounts)
  const activeCount = accounts.filter((account) => account.is_active).length
  const activeSuperAdminCount = accounts.filter((account) => account.is_active && account.admin_role === 'super_admin').length
  function renderAdminRoleAndPermissions({
    currentForm,
    onSelectRole,
    onChangeDivision,
    onChangeDepartment,
    onTogglePerm,
    isSuperAdminReadonly = false,
  }) {
    return (
      <>
        {isSuperAdminReadonly ? (
          <label><span>Peran admin</span>
            <input aria-readonly="true" readOnly value="Super Admin" />
          </label>
        ) : (
          <label><span>Peran admin <em>*</em></span>
            <SearchableSelect
              onChange={onSelectRole}
              options={adminRoles}
              placeholder="Pilih peran admin"
              required
              value={currentForm.admin_role}
            />
          </label>
        )}
        {currentForm.admin_role === 'division_head' && (
          <label><span>Divisi yang dikelola <em>*</em></span>
            <SearchableSelect
              onChange={onChangeDivision}
              options={divisions.map((division) => ({ value: String(division.id), label: division.name }))}
              placeholder="Pilih divisi"
              required
              value={currentForm.division_id}
            />
          </label>
        )}
        {currentForm.admin_role === 'department_head' && (
          <label><span>Departemen yang dikelola <em>*</em></span>
            <SearchableSelect
              onChange={onChangeDepartment}
              options={departments.map((department) => {
                const division = divisions.find((item) => item.id === department.division_id)
                return {
                  value: String(department.id),
                  label: `${division ? `${division.name} / ` : ''}${department.name}`,
                }
              })}
              placeholder="Pilih departemen"
              required
              value={currentForm.department_id}
            />
          </label>
        )}
        {currentForm.admin_role && currentForm.admin_role !== 'super_admin' && (
          <fieldset className="account-permissions">
            <legend>Hak akses akun <em>*</em></legend>
            <p className="organization-help">
              Izin di bawah hanya berlaku pada lingkup organisasi akun ini. Kepala divisi tetap terbatas pada divisinya; kepala departemen pada departemen dan biro/bengkelnya.
            </p>
            <div className="account-permission-groups">
              {adminPermissionGroups.map((group) => {
                const availablePermissions = group.permissions.filter(([permission]) => (
                  currentForm.admin_role === 'admin'
                  || !permission.startsWith('applicant_accounts.')
                ))
                const mainPermissions = availablePermissions.filter(([permission]) => !APPLICANT_ACCOUNT_SUB_PERMISSIONS.includes(permission))
                const subPermissions = availablePermissions.filter(([permission]) => APPLICANT_ACCOUNT_SUB_PERMISSIONS.includes(permission))
                const renderOption = ([permission, label, description]) => {
                  const isOn = currentForm.permissions.includes(permission)
                  const isDanger = permission === 'applicant_accounts.delete'
                  return (
                    <label
                      className={`permission-option${isOn ? ' is-on' : ''}${isDanger ? ' is-danger' : ''}`}
                      key={permission}
                    >
                      <input
                        checked={isOn}
                        className="permission-input"
                        onChange={(event) => onTogglePerm(permission, event.target.checked)}
                        type="checkbox"
                      />
                      <span className="permission-text">
                        <strong>{label}</strong>
                        <small>{description}</small>
                      </span>
                      <span aria-hidden="true" className="permission-switch" />
                    </label>
                  )
                }
                return availablePermissions.length ? (
                  <section className="account-permission-group" key={group.title}>
                    <h4>{group.title}</h4>
                    {mainPermissions.map(renderOption)}
                    {subPermissions.length > 0 && (
                      <div
                        aria-label="Tindakan yang diizinkan"
                        className={`permission-sub-list${currentForm.permissions.includes('applicant_accounts.manage') ? '' : ' is-muted'}`}
                        role="group"
                      >
                        {subPermissions.map(renderOption)}
                      </div>
                    )}
                  </section>
                ) : null
              })}
            </div>
          </fieldset>
        )}
        {currentForm.admin_role === 'admin' && (
          <p className="organization-help account-form-help">Admin Operasional dapat melihat dan memproses seluruh lamaran serta mengelola lowongan, tetapi tidak dapat mengelola akun admin atau struktur organisasi.</p>
        )}
        {currentForm.admin_role === 'super_admin' && (
          <p className="organization-help account-form-help">Super Admin adalah akun sistem dan tidak dapat dibuat atau diubah perannya dari Kelola Akun.</p>
        )}
        {currentForm.admin_role === 'division_head' && (
          <p className="organization-help account-form-help">Kepala Divisi dapat melihat dan memproses lamaran untuk semua lowongan di divisi ini, termasuk departemen dan biro di bawahnya.</p>
        )}
        {currentForm.admin_role === 'department_head' && (
          <p className="organization-help account-form-help">Kepala Departemen dapat melihat dan memproses lamaran untuk departemen ini serta biro/bengkel di bawahnya. Biro tidak memiliki akun login tersendiri.</p>
        )}
      </>
    )
  }

  const accountForm = (
    <form className="organization-form account-manager-form" onSubmit={submitAccount}>
      <p className="organization-help account-form-help">
        {!editingId
          ? <>Akun dibuat dengan kata sandi awal. {isAdminAccount ? 'Admin' : 'Pelamar'} masuk memakai NIP dan wajib menggantinya saat masuk pertama. Email tidak wajib.</>
          : <><em>*</em> Wajib diisi. {isAdminAccount ? 'Admin' : 'Pelamar'} masuk memakai NIP.</>}
      </p>
      <label><span>Nama lengkap <em>*</em></span>
        <input autoComplete="name" maxLength={200} onChange={(event) => setForm({ ...form, name: event.target.value })} required value={form.name} />
      </label>
      {isAdminAccount && (
        <label><span>NIP (untuk login) <em>*</em></span>
          <input inputMode="numeric" maxLength={40} onChange={(event) => setForm({ ...form, employee_number: event.target.value })} required value={form.employee_number} />
        </label>
      )}
      {!isAdminAccount && (
        <>
          <label><span>NIP <em>*</em></span>
            <input inputMode="numeric" maxLength={40} onChange={(event) => setForm({ ...form, employee_number: event.target.value })} required value={form.employee_number} />
          </label>
          <label><span>NIK (opsional)</span>
            <input
              autoComplete="off"
              inputMode="numeric"
              maxLength={16}
              onChange={(event) => setForm({ ...form, nik: cleanNikInput(event.target.value) })}
              placeholder="Kosongkan agar diisi pelamar saat login"
              value={form.nik}
            />
          </label>
          <label><span>Divisi</span>
            <SearchableSelect
              onChange={(value) => setForm((current) => ({ ...current, division_id: value, department_id: '', bureau_id: '' }))}
              options={[{ value: '', label: 'Tanpa divisi' }, ...employeeMaster.divisions.map((item) => ({ value: String(item.id), label: item.name }))]}
              placeholder="Pilih divisi"
              value={form.division_id}
            />
          </label>
          {form.division_id && (
            <label><span>Departemen</span>
              <SearchableSelect
                onChange={(value) => setForm((current) => ({ ...current, department_id: value, bureau_id: '' }))}
                options={[
                  { value: '', label: 'Tanpa departemen' },
                  ...employeeMaster.departments
                    .filter((item) => String(item.division_id) === String(form.division_id))
                    .map((item) => ({ value: String(item.id), label: item.name })),
                ]}
                placeholder="Pilih departemen"
                value={form.department_id}
              />
            </label>
          )}
          {form.department_id && (
            <label><span>Biro / Bengkel</span>
              <SearchableSelect
                onChange={(value) => setForm((current) => ({ ...current, bureau_id: value }))}
                options={[
                  { value: '', label: 'Tanpa biro / bengkel' },
                  ...employeeMaster.bureaus
                    .filter((item) => String(item.department_id) === String(form.department_id))
                    .map((item) => ({ value: String(item.id), label: item.name })),
                ]}
                placeholder="Pilih biro / bengkel"
                value={form.bureau_id}
              />
            </label>
          )}
          <label><span>Jabatan</span>
            <input maxLength={200} onChange={(event) => setForm({ ...form, position_title: event.target.value })} value={form.position_title} />
          </label>
          <label><span>Pendidikan terakhir</span>
            <SearchableSelect
              onChange={(value) => setForm((current) => ({ ...current, last_education: value }))}
              options={[
                { value: '', label: 'Belum diisi' },
                ...[...new Set([...EDUCATION_OPTIONS, form.last_education].filter(Boolean))].map((item) => ({ value: item, label: item })),
              ]}
              placeholder="Pilih pendidikan"
              value={form.last_education}
            />
          </label>
        </>
      )}
      <label><span>Email (opsional)</span>
        <input autoComplete="email" maxLength={254} onChange={(event) => setForm({ ...form, email: event.target.value })} type="email" value={form.email} />
      </label>
      {editingId && (isAdminAccount || canResetPassword) ? (
        <label className="account-permission-option">
          <input checked={form.reset_password} onChange={(event) => setForm({ ...form, reset_password: event.target.checked })} type="checkbox" />
          <span>Reset kata sandi ke kata sandi awal. {isAdminAccount ? 'Admin' : 'Pelamar'} wajib menggantinya saat masuk berikutnya.</span>
        </label>
      ) : null}
      {isAdminAccount && renderAdminRoleAndPermissions({
        currentForm: form,
        isSuperAdminReadonly: Boolean(editingId && form.admin_role === 'super_admin'),
        onSelectRole: (adminRole) => setForm((current) => ({
          ...current,
          admin_role: adminRole,
          division_id: '',
          department_id: '',
          bureau_id: '',
          permissions: permissionsForRole(adminRole),
        })),
        onChangeDivision: (value) => setForm((current) => ({ ...current, division_id: value })),
        onChangeDepartment: (value) => setForm((current) => ({ ...current, department_id: value })),
        onTogglePerm: togglePermission,
      })}
      <p className="organization-help account-form-help">
        {editingId
          ? 'Menyimpan perubahan akan mengakhiri semua sesi aktif akun.'
          : 'Akun baru langsung Aktif setelah disimpan.'}
      </p>
      {error && <p className="admin-alert error" role="alert">{error}</p>}
      <div className="organization-form-actions">
        {editingId && <button className="detail-button" onClick={resetForm} type="button">Batal edit</button>}
        {!editingId && isCreateModalOpen && <button className="detail-button" onClick={resetForm} type="button">Batal</button>}
        <button className="apply-button" disabled={isSaving} type="submit">
          {isSaving ? 'Menyimpan...' : editingId ? 'Simpan perubahan' : <><Plus size={16} /> Tambah akun</>}
        </button>
      </div>
    </form>
  )

  return (
    <section className="account-manager">
      <div className="admin-table-heading">
        <div><h2>Monitoring akun {accountKind}</h2><p>{accounts.length} akun terdaftar · {activeCount} aktif</p></div>
        <div className="account-heading-actions">
          {!isAdminAccount && (
            <>
              <button className="detail-button" onClick={() => setIsImportOpen(true)} type="button"><FileSpreadsheet size={16} /> Import Excel</button>
            </>
          )}
          <button className="apply-button" onClick={openCreateForm} type="button"><Plus size={16} /> Tambah akun {accountKind}</button>
        </div>
      </div>
      {editingId && (
        <AdminFormDialog className="admin-account-editor-modal" onClose={resetForm} title={`Edit akun ${accountKind}`}>
          {accountForm}
        </AdminFormDialog>
      )}
      <AdminTableToolbar
        filters={[
          {
            label: 'Status akun',
            value: statusFilter,
            onChange: setStatusFilter,
            options: [{ value: 'active', label: 'Aktif' }, { value: 'inactive', label: 'Nonaktif' }],
          },
          {
            label: 'Divisi',
            allLabel: 'Semua divisi',
            value: divisionFilter,
            onChange: setDivisionFilter,
            options: [
              ...divisionOptions.map(({ id, name }) => ({ value: String(id), label: name })),
              { value: 'none', label: isAdminAccount ? 'Tanpa cakupan divisi' : 'Tanpa divisi' },
            ],
          },
        ]}
        onPageChange={setPage}
        onSearchChange={setSearch}
        search={search}
        searchPlaceholder={isAdminAccount ? 'Cari nama atau email...' : 'Cari nama, NIP, NIK, divisi, atau jabatan...'}
        onDownload={(format, context) => exportTable(format, buildAccountsExport(isAdminAccount, filteredAccounts, adminRoles), context)}
        downloadDisabled={isLoading || Boolean(loadError) || !filteredAccounts.length}
      />
      <div className="admin-table-scroll">
        {isLoading ? (
          <AdminTableSkeleton columns={isAdminAccount ? 7 : 8} label={`Memuat akun ${accountKind}`} rows={6} />
        ) : loadError ? (
          <div className="admin-loading account-load-error" role="alert">
            <p>{loadError}</p>
            <button className="admin-small-button" onClick={refreshAccounts} type="button">Coba lagi</button>
          </div>
        ) : filteredAccounts.length ? (
          <table className="admin-table account-table">
            <thead><tr><th>AKUN</th>{isAdminAccount && <th>PERAN / LINGKUP</th>}{!isAdminAccount && <><th>DATA KARYAWAN</th><th>LAMARAN</th></>}<th>KATA SANDI</th><th>TERDAFTAR</th><th>LOGIN TERAKHIR</th><th>STATUS</th><th className="admin-actions-head">AKSI</th></tr></thead>
            <tbody>
              {pageAccounts.map((account) => {
                const isCurrentAdmin = isAdminAccount && account.id === currentAdminId
                const isLastActiveAdmin = isAdminAccount && account.is_active && account.admin_role === 'super_admin' && activeSuperAdminCount <= 1
                return (
                <tr key={account.id}>
                  <td className="position-name">{account.name}{isAdminAccount && account.employee_number && <span className="admin-table-subtext">NIP {account.employee_number}</span>}<span className="admin-table-subtext">{account.email || 'Tanpa email'}</span></td>
                  {isAdminAccount && <td>
                    {adminRoles.find((role) => role.value === account.admin_role)?.label || account.admin_role}
                    <span className="admin-table-subtext">{account.scope_label}</span>
                    <span className="admin-table-subtext">{account.admin_role === 'super_admin' ? 'Hak akses penuh' : `${(account.permissions || []).filter((permission) => ACTIVE_ADMIN_PERMISSION_KEYS.has(permission)).length} izin aktif`}</span>
                  </td>}
                  {!isAdminAccount && <td>
                    {account.employee_number ? <>NIP {account.employee_number}</> : <span className="admin-table-subtext">NIP belum diisi</span>}
                    <span className="admin-table-subtext">{account.nik ? `NIK ${account.nik}` : 'NIK belum diisi'}</span>
                    <span className="admin-table-subtext">{[account.division_name, account.department_name, account.bureau_name].filter(Boolean).join(' / ') || 'Divisi/departemen belum diisi'}</span>
                    <span className="admin-table-subtext">{[account.position_title, account.last_education].filter(Boolean).join(' · ') || 'Jabatan belum diisi'}</span>
                  </td>}
                  {!isAdminAccount && <td>{account.applications_count}</td>}
                  <td>{account.must_change_password ? 'Wajib diganti saat masuk' : 'Sudah diganti'}</td>
                  <td>{new Date(account.created_at).toLocaleDateString('id-ID')}</td>
                  <td>{(() => {
                    const activity = describeLastActivity(account, now)
                    return <span className={`account-activity${activity.active ? ' is-online' : ''}`} title={activity.title}>{activity.active && <i aria-hidden="true" />}{activity.label}</span>
                  })()}</td>
                  <td>
                    <div className="account-status-control">
                      <span className={account.is_active ? 'account-status active' : 'account-status inactive'}>{account.is_active ? 'Aktif' : 'Nonaktif'}</span>
                      <button
                        aria-checked={account.is_active}
                        aria-label={`${account.is_active ? 'Nonaktifkan' : 'Aktifkan'} akun ${account.email || account.employee_number || account.name}`}
                        className={`admin-job-toggle account-status-toggle${account.is_active ? ' active' : ''}`}
                        disabled={updatingStatusId === account.id || isCurrentAdmin || isLastActiveAdmin}
                        onClick={() => void setAccountActive(account, !account.is_active)}
                        role="switch"
                        title={isCurrentAdmin ? 'Akun yang sedang digunakan tidak dapat dinonaktifkan' : isLastActiveAdmin ? 'Super Admin aktif terakhir tidak dapat dinonaktifkan' : undefined}
                        type="button"
                      >
                        <span aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                  <td className="admin-row-actions">
                    {isCurrentAdmin
                      ? <span className="admin-table-subtext">Akun admin Anda</span>
                      : <>
                        {(isAdminAccount || canEdit) && (
                          <button className="admin-small-button" onClick={() => editAccount(account)} type="button">Edit</button>
                        )}
                        {(isAdminAccount || canResetPassword) && (
                          <button
                            aria-label={`Reset kata sandi ${account.name} ke default`}
                            className="admin-small-button admin-icon-button"
                            onClick={() => { setError(''); setPendingReset(account) }}
                            title="Reset kata sandi ke kata sandi awal"
                            type="button"
                          >
                            <KeyRound aria-hidden="true" size={15} />
                          </button>
                        )}
                        {!isAdminAccount && (canGrantAdmin || canPermanentlyDelete) && (
                          <button
                            aria-expanded={openActionMenu?.account.id === account.id}
                            aria-haspopup="menu"
                            aria-label={`Aksi lainnya untuk ${account.name}`}
                            className="admin-small-button admin-icon-button account-more-button"
                            onClick={(event) => toggleRowActionMenu(event, account)}
                            title="Aksi lainnya"
                            type="button"
                          >
                            <MoreVertical aria-hidden="true" size={16} />
                          </button>
                        )}
                      </>}
                  </td>
                </tr>
                )
              })}
            </tbody>
          </table>
        ) : (
          <div className="admin-loading">{accounts.length ? 'Tidak ada akun yang cocok.' : `Belum ada akun ${accountKind}.`}</div>
        )}
      </div>
      {!isLoading && !loadError && (
        <AdminTablePagination onPageChange={setPage} page={page} total={filteredAccounts.length} />
      )}
      <p className="admin-table-note">
        {isAdminAccount
          ? 'Admin yang sedang digunakan tidak dapat diubah atau dinonaktifkan. Super Admin aktif terakhir tidak dapat dinonaktifkan atau diturunkan perannya. Perubahan akun mengakhiri sesi aktifnya.'
          : 'Akun yang dinonaktifkan tidak dapat masuk, tetapi data lamaran dan dokumen tetap dipertahankan. Reset kata sandi akan mengakhiri sesi aktif pelamar.'}
      </p>
      <SuccessPopup message={notice} onClose={setNotice} />
      {isImportOpen && (
        <ApplicantImportDialog
          onClose={() => setIsImportOpen(false)}
          onImported={() => { refreshAccounts(); loadEmployeeMaster() }}
        />
      )}
      {openActionMenu && (
        <div
          aria-label={`Aksi untuk ${openActionMenu.account.name}`}
          className="account-action-menu"
          role="menu"
          style={{
            top: openActionMenu.top,
            right: openActionMenu.right,
            transform: openActionMenu.openUp ? 'translateY(-100%)' : undefined,
          }}
        >
          {canGrantAdmin && (
            <button
              className="account-action-menu-item"
              onClick={() => openGrantAdminModal(openActionMenu.account)}
              role="menuitem"
              type="button"
            >
              <ShieldCheck aria-hidden="true" size={15} /> Grant admin access
            </button>
          )}
          {canPermanentlyDelete && (
            <button
              className="account-action-menu-item danger"
              onClick={() => {
                const target = openActionMenu.account
                setOpenActionMenu(null)
                setError('')
                setPendingPermanentDelete(target)
              }}
              role="menuitem"
              type="button"
            >
              <Trash2 aria-hidden="true" size={15} /> Hapus akun permanen
            </button>
          )}
        </div>
      )}
      {grantingAccount && (
        <AdminFormDialog
          className="admin-account-editor-modal"
          description="Konversi akun pelamar menjadi akun admin. Akun pelamar asal akan dihapus agar NIP tidak ganda."
          onClose={closeGrantModal}
          title="Grant admin access"
        >
          <form className="organization-form account-manager-form" onSubmit={(event) => void submitGrantAdmin(event)}>
            <div className="account-grant-source">
              <strong>Akun pelamar sumber: {grantingAccount.name}</strong>
              <span>
                {[grantingAccount.division_name, grantingAccount.department_name].filter(Boolean).join(' / ') || 'Divisi/departemen belum diisi'}
                {grantingAccount.applications_count > 0
                  ? ` · ${grantingAccount.applications_count} riwayat lamaran ikut terhapus saat dikonversi`
                  : ' · Belum memiliki riwayat lamaran'}
              </span>
              <small>Kata sandi dan foto profil tetap dipertahankan pada akun admin baru. Sesi pelamar lama akan diakhiri.</small>
            </div>
            <label><span>Nama lengkap <em>*</em></span>
              <input autoComplete="name" maxLength={200} onChange={(event) => setGrantForm({ ...grantForm, name: event.target.value })} required value={grantForm.name} />
            </label>
            <label><span>NIP (untuk login) <em>*</em></span>
              <input inputMode="numeric" maxLength={40} onChange={(event) => setGrantForm({ ...grantForm, employee_number: event.target.value })} required value={grantForm.employee_number} />
            </label>
            <label><span>Email (opsional)</span>
              <input autoComplete="email" maxLength={254} onChange={(event) => setGrantForm({ ...grantForm, email: event.target.value })} type="email" value={grantForm.email} />
            </label>
            {renderAdminRoleAndPermissions({
              currentForm: grantForm,
              onSelectRole: selectGrantRole,
              onChangeDivision: (value) => setGrantForm((current) => ({ ...current, division_id: value })),
              onChangeDepartment: (value) => setGrantForm((current) => ({ ...current, department_id: value })),
              onTogglePerm: toggleGrantPermission,
            })}
            {grantError && <p className="admin-alert error" role="alert">{grantError}</p>}
            <div className="organization-form-actions">
              <button className="detail-button" onClick={closeGrantModal} type="button">Batal</button>
              <button className="apply-button" disabled={isGranting} type="submit">
                {isGranting ? 'Mengonversi...' : <><ShieldCheck size={16} /> Konversi ke akun admin</>}
              </button>
            </div>
          </form>
        </AdminFormDialog>
      )}
      {isCreateModalOpen && (
        <AdminFormDialog onClose={resetForm} title={`Tambah akun ${accountKind}`}>
          {accountForm}
        </AdminFormDialog>
      )}
      {pendingReset && (
        <ConfirmDialog
          busyLabel="Mereset..."
          confirmLabel="Reset kata sandi"
          error={error}
          icon={KeyRound}
          isBusy={isResetting}
          message={`Kata sandi ${pendingReset.name}${pendingReset.employee_number ? ` (NIP ${pendingReset.employee_number})` : ''} akan direset ke kata sandi awal. Sesi aktifnya diakhiri dan ${isAdminAccount ? 'admin' : 'pelamar'} wajib menggantinya saat masuk berikutnya.`}
          onCancel={() => { setPendingReset(null); setError('') }}
          onConfirm={() => void resetPassword()}
          title="Reset kata sandi ke default?"
          tone="primary"
        />
      )}
      {pendingPermanentDelete && (
        <ConfirmDialog
          busyLabel="Menghapus..."
          confirmLabel="Ya, hapus permanen"
          confirmPhrase={`hapus akun ${pendingPermanentDelete.employee_number || pendingPermanentDelete.id}`}
          details={[
            `Seluruh lamaran (${pendingPermanentDelete.applications_count ?? 0}), dokumen, notifikasi, dan sesi pelamar ikut terhapus dan tidak dapat dipulihkan.`,
            'Pelamar tidak dapat masuk lagi dan jumlah lamarannya tidak lagi dihitung dalam batas lamaran.',
            'Jika hanya ingin menutup akses sementara dengan riwayat tetap tersimpan, gunakan tombol Nonaktifkan.',
            'Tindakan ini dicatat di audit log.',
          ]}
          error={error}
          isBusy={isPermanentDeleting}
          message={`Akun ${pendingPermanentDelete.name}${pendingPermanentDelete.employee_number ? ` (NIP ${pendingPermanentDelete.employee_number})` : ''} akan dihapus permanen.`}
          onCancel={() => { setPendingPermanentDelete(null); setError('') }}
          onConfirm={(typed) => void permanentlyDeleteAccount(typed)}
          title="Hapus akun pelamar permanen?"
        />
      )}
      {pendingDelete && (
        <ConfirmDialog
          busyLabel="Menonaktifkan..."
          confirmLabel="Nonaktifkan"
          error={error}
          isBusy={isDeleting}
          message={`Akun ${pendingDelete.email || pendingDelete.employee_number || pendingDelete.name} akan dinonaktifkan. Riwayat lamaran dan dokumen tetap tersimpan.`}
          onCancel={() => { setPendingDelete(null); setError('') }}
          onConfirm={() => void deleteAccount()}
          title={`Nonaktifkan akun ${accountKind}?`}
        />
      )}
    </section>
  )
}

export function AccountManager({ session, organization }) {
  const canManageAdminAccounts = session.admin.admin_role === 'super_admin'
  const grantedPermissions = new Set(session.admin.permissions || [])
  // Super Admin has every action; other admins only what their checklist grants.
  const hasPermission = (permission) => canManageAdminAccounts || grantedPermissions.has(permission)
  const [accountType, setAccountType] = useState(canManageAdminAccounts ? 'admin' : 'applicant')
  return (
    <section className="account-management-page">
      <nav aria-label="Jenis akun" className="account-type-tabs">
        <button
          aria-pressed={accountType === 'master'}
          className={accountType === 'master' ? 'account-type-tab active' : 'account-type-tab'}
          onClick={() => setAccountType('master')}
          type="button"
        >
          <Database size={17} /> Master Data
        </button>
        <button
          aria-pressed={accountType === 'applicant'}
          className={accountType === 'applicant' ? 'account-type-tab active' : 'account-type-tab'}
          onClick={() => setAccountType('applicant')}
          type="button"
        >
          <Users size={17} /> Akun Pelamar
        </button>
        {canManageAdminAccounts && (
          <button
            aria-pressed={accountType === 'admin'}
            className={accountType === 'admin' ? 'account-type-tab active' : 'account-type-tab'}
            onClick={() => setAccountType('admin')}
            type="button"
          >
            <Shield size={17} /> Akun Admin
          </button>
        )}
      </nav>
      {canManageAdminAccounts && accountType === 'admin' && (
          <p className="admin-table-note">Buat akun kepala divisi, kepala departemen, atau admin operasional di sini memakai NIP. Akun dibuat dengan kata sandi awal dan admin wajib menggantinya serta melengkapi email saat masuk pertama.</p>
      )}
      {accountType === 'master' ? (
        <EmployeeMasterManager />
      ) : (
        <AccountListManager
          accountType={accountType}
          canEdit={hasPermission('applicant_accounts.edit')}
          canGrantAdmin={canManageAdminAccounts}
          canPermanentlyDelete={hasPermission('applicant_accounts.delete')}
          canResetPassword={hasPermission('applicant_accounts.reset_password')}
          currentAdminId={session.admin.id}
          key={accountType}
          organization={organization}
        />
      )}
    </section>
  )
}
