import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Bell, Building2, CalendarDays, CalendarRange, Check, CheckCheck, CheckCircle2, Clock, Database, Eye, FileText, Inbox, Layers, LayoutGrid, MessageSquare, Palette, Search, ShieldCheck, Users, X, XCircle } from 'lucide-react'
import { apiDownload, apiRequest } from '../../api'
import Brand from '../../components/Brand'
import AccountSettingsMenu from '../../components/account/AccountSettingsMenu'
import { applicationStatusOptions } from '../applications/status'
import { formatApplicationTime } from '../applications/applicationTime'
import { batchPhaseLabels, daysBetween, formatBatchDate, formatBatchRange } from '../batches/batchFormat'
import { AccountSettingsPage } from '../account/AccountSettings'
import { useAccountAvatar } from '../account/useAccountAvatar.ts'
import { AdminTableToolbar } from './AdminPrimitives'
import { AdminTablePagination } from './AdminPagination'
import { useAdminPagination } from './useAdminPagination'
import { downloadApplicantPdf } from './downloadPdf'
import { exportTable } from './exportTable'
import { buildApplicationsExport } from './exportSpecs'
import SuccessPopup from '../../components/SuccessPopup'
import PushNotificationControl from '../../components/PushNotificationControl'
import VacancyUnitManager from './VacancyUnitManager'
import MasterDataManager from './MasterDataManager'
import BatchManager from './BatchManager'
import ThemeManager from './ThemeManager'
import EmailBlastManager from './EmailBlastManager'
import { AdminDashboardSkeleton, AdminTableSkeleton, NotificationListSkeleton } from '../../components/Skeletons'
import { AccountManager } from './AccountManagers'
import { ApplicationReview } from './ApplicationReview'
import { ApplicationDownloadMenu } from './ApplicationDownloadMenu'
import { AdminBottomNav } from './AdminBottomNav'
import { AdminSidebar } from './AdminSidebar'
import { AdminAuditLog } from './AdminAuditLog'
import { queryKeys } from '../../query/queryKeys'
import { usePathRoute, readPath } from '../../usePathRoute'
import NotFoundPage from '../../components/NotFoundPage'
import { ADMIN_ROUTES, ADMIN_VIEW_ROUTES, LEGACY_ADMIN_ROUTE_ALIASES } from '../../routes'

// `icon` is used in the desktop sidebar; `barIcon` and `shortLabel` in the mobile bottom bar.
const ADMIN_VIEW_PRESENTATION = {
  dashboard: { label: 'Dashboard', shortLabel: 'Dashboard', icon: LayoutGrid },
  applications: { label: 'Lamaran Masuk', shortLabel: 'Lamaran', icon: FileText },
  accounts: { label: 'Manajemen Akun', shortLabel: 'Akun', icon: Users },
  masterData: { label: 'Master Data', shortLabel: 'Master', icon: Database },
  vacancies: { label: 'Lowongan', shortLabel: 'Lowongan', icon: Building2 },
  batches: { label: 'Batch Periode', shortLabel: 'Batch', icon: CalendarRange },
  audit: { label: 'Riwayat Audit', shortLabel: 'Audit', icon: ShieldCheck },
  theme: { label: 'Tema', shortLabel: 'Tema', icon: Palette },
  emailBlast: { label: 'Blast gmail', shortLabel: 'Blast', icon: Inbox },
}
// Excel gets every column; the PDF folds them into a few readable ones (name + NIP + email, etc.).

const DASHBOARD_STATUS_ICONS = {
  submitted: Inbox,
  screening: Search,
  interview: MessageSquare,
  accepted: CheckCircle2,
  rejected: XCircle,
}

function formatRatio(total, unique) {
  if (!unique) return 'Belum ada pelamar'
  const ratio = (total / unique).toLocaleString('id-ID', { maximumFractionDigits: 1 })
  return `Rata-rata ${ratio} lamaran/orang`
}

function formatShare(count, total) {
  if (!total) return '0%'
  return `${Math.round((count / total) * 100)}%`
}

function saveDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function AdminDashboard({ session, onLogout, onProfileUpdated }) {
  const queryClient = useQueryClient()
  const [route, navigate] = usePathRoute('admin/dashboard', ADMIN_ROUTES)
  const routeView = Object.entries(ADMIN_VIEW_ROUTES)
    .find(([, view]) => route === `admin/${view}`)?.[0]
    || LEGACY_ADMIN_ROUTE_ALIASES[route]
    || 'dashboard'
  const accountSection = route === 'admin/account/profile' ? 'profile' : route === 'admin/account/security' ? 'security' : null
  const [accountReturnView, setAccountReturnView] = useState(routeView)
  const activeView = accountSection ? accountReturnView : routeView
  const [isSavingStatus, setIsSavingStatus] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [applicationSearch, setApplicationSearch] = useState('')
  const [applicationStatusFilter, setApplicationStatusFilter] = useState('all')
  const [applicationTargetFilter, setApplicationTargetFilter] = useState('all')
  // null = not chosen yet: show the batch that is running now (or every batch when none is).
  const [applicationBatchChoice, setApplicationBatchChoice] = useState(null)
  const [selectedApplication, setSelectedApplication] = useState(null)
  const statusRequestKey = useRef(null)
  const [downloadingApplicationId, setDownloadingApplicationId] = useState(null)
  const [exportingApplicationId, setExportingApplicationId] = useState(null)
  const [logoutError, setLogoutError] = useState('')
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false)
  const [isMarkingAllNotifications, setIsMarkingAllNotifications] = useState(false)
  const [markingNotificationId, setMarkingNotificationId] = useState(null)
  const isAuthenticated = Boolean(session)
  const adminRole = session.admin.admin_role || 'super_admin'
  const isSuperAdmin = adminRole === 'super_admin'
  const grantedPermissions = new Set(session.admin.permissions || [])
  const hasPermission = (permission) => isSuperAdmin || grantedPermissions.has(permission)
  const canViewApplications = hasPermission('applications.view')
  const canChangeApplicationStatus = hasPermission('applications.change_status')
  const canDownloadApplicationDocuments = hasPermission('applications.download_documents')
  const canManageApplicantAccounts = hasPermission('applicant_accounts.manage')
  const canViewOrganizationOptions = isSuperAdmin || canManageApplicantAccounts
  const [avatarUrl, refreshAvatar] = useAccountAvatar(isAuthenticated)
  const adminSessionQuery = useQuery({
    queryKey: queryKeys.adminSession,
    queryFn: () => apiRequest('/admin/session'),
    enabled: isAuthenticated,
    refetchInterval: 30000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    retry: false,
  })
  const [dashboardBatchFilter, setDashboardBatchFilter] = useState('')
  const dashboardQuery = useQuery({
    queryKey: [...queryKeys.adminDashboard, dashboardBatchFilter],
    queryFn: () => apiRequest(dashboardBatchFilter ? `/admin/dashboard?batch_id=${encodeURIComponent(dashboardBatchFilter)}` : '/admin/dashboard'),
    enabled: canViewApplications && activeView === 'dashboard',
    refetchInterval: 10_000,
  })
  const applicationsQuery = useQuery({
    queryKey: queryKeys.adminApplications,
    queryFn: () => apiRequest('/admin/applications'),
    enabled: canViewApplications && activeView === 'applications',
    refetchInterval: 10_000,
  })
  const applicationDetailQuery = useQuery({
    queryKey: [...queryKeys.adminApplications, 'detail', selectedApplication?.id],
    queryFn: () => apiRequest(`/admin/applications/${selectedApplication.id}`),
    enabled: Boolean(selectedApplication),
    refetchInterval: 10_000,
  })
  const organizationQuery = useQuery({
    queryKey: queryKeys.adminOrganization,
    queryFn: () => apiRequest('/admin/organization'),
    enabled: canViewOrganizationOptions,
  })
  const adminNotificationsQuery = useQuery({
    queryKey: queryKeys.adminNotifications,
    queryFn: () => apiRequest('/admin/notifications'),
    refetchInterval: 10_000,
    enabled: canViewApplications,
  })
  const reviewApplication = applicationDetailQuery.data?.id === selectedApplication?.id
    ? applicationDetailQuery.data
    : selectedApplication
  const metrics = dashboardQuery.data
  const applications = applicationsQuery.data?.data ?? []
  const organization = organizationQuery.data ?? { divisions: [], departments: [], bureaus: [] }
  const adminNotifications = adminNotificationsQuery.data?.data ?? []
  const unreadNotificationCount = adminNotificationsQuery.data?.unread_count ?? 0
  const isLoading = activeView === 'dashboard'
    ? dashboardQuery.isPending
    : activeView === 'applications' && applicationsQuery.isPending
  const queryError = [
    adminSessionQuery,
    dashboardQuery,
    ...(canViewApplications ? [applicationsQuery, adminNotificationsQuery] : []),
    ...(selectedApplication ? [applicationDetailQuery] : []),
    ...(canViewOrganizationOptions ? [organizationQuery] : []),
  ]
    .find((query) => query.error)?.error?.message ?? ''

  function refresh() {
    setError('')
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.admin }),
      queryClient.invalidateQueries({ queryKey: queryKeys.publicOrganization }),
    ])
  }

  async function openApplication(applicationId) {
    setError('')
    try {
      const application = await apiRequest(`/admin/applications/${applicationId}`)
      queryClient.setQueryData(
        [...queryKeys.adminApplications, 'detail', application.id],
        application,
      )
      setSelectedApplication(application)
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  async function downloadPrimaryApplicationDocument(application) {
    setError('')
    setDownloadingApplicationId(application.id)
    try {
      const details = await apiRequest(`/admin/applications/${application.id}`)
      const file = details.documents.find((document) => document.document_type === 'cv')
        || details.documents[0]
      if (!file) throw new Error('Lamaran ini belum memiliki CV atau berkas pendukung.')
      const blob = await apiDownload(
        `/admin/applications/${application.id}/documents/${file.id}`,
        {},
      )
      const safeName = file.file_name.replace(/[\\/:*?"<>|]/g, '_')
      saveDownload(blob, `lamaran-${application.id}-${safeName}`)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setDownloadingApplicationId(null)
    }
  }

  async function loadApplicationDocuments(application) {
    const details = await apiRequest(`/admin/applications/${application.id}`)
    return details.documents ?? []
  }

  async function downloadApplicationDocument(application, file) {
    setError('')
    setDownloadingApplicationId(application.id)
    try {
      const blob = await apiDownload(`/admin/applications/${application.id}/documents/${file.id}`, {})
      const safeName = file.file_name.replace(/[\\/:*?"<>|]/g, '_')
      saveDownload(blob, `lamaran-${application.id}-${safeName}`)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setDownloadingApplicationId(null)
    }
  }

  async function downloadApplicationArchive(application) {
    setError('')
    setDownloadingApplicationId(application.id)
    try {
      const blob = await apiDownload(`/admin/applications/${application.id}/documents-archive`, {})
      saveDownload(blob, `lamaran-${application.id}-berkas.zip`)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setDownloadingApplicationId(null)
    }
  }

  async function downloadApplicantData(application) {
    setError('')
    setExportingApplicationId(application.id)
    try {
      const details = await apiRequest(`/admin/applications/${application.id}`)
      await downloadApplicantPdf(details, {
        statusLabel: applicationStatusOptions.find((status) => status.value === details.status)?.label,
      })
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setExportingApplicationId(null)
    }
  }

  async function openAdminNotification(notification) {
    setError('')
    try {
      if (!notification.read_at) {
        await apiRequest(`/admin/notifications/${notification.id}/read`, {
          method: 'PATCH',
        })
        await queryClient.invalidateQueries({ queryKey: queryKeys.adminNotifications })
      }
      setIsNotificationsOpen(false)
      navigateView('applications')
      await openApplication(notification.application_id)
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  // The X on a notification: mark just that one as read (it stays in the list, dimmed).
  async function markNotificationRead(notification) {
    if (notification.read_at || markingNotificationId) return
    setError('')
    setMarkingNotificationId(notification.id)
    try {
      await apiRequest(`/admin/notifications/${notification.id}/read`, { method: 'PATCH' })
      await queryClient.invalidateQueries({ queryKey: queryKeys.adminNotifications })
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setMarkingNotificationId(null)
    }
  }

  // "Tandai semua terbaca": one request instead of marking notifications one by one.
  async function markAllNotificationsRead() {
    if (!unreadNotificationCount || isMarkingAllNotifications) return
    setError('')
    setIsMarkingAllNotifications(true)
    try {
      await apiRequest('/admin/notifications/read', { method: 'PATCH' })
      await queryClient.invalidateQueries({ queryKey: queryKeys.adminNotifications })
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsMarkingAllNotifications(false)
    }
  }

  async function saveApplicationStatus(status, reason) {
    const application = reviewApplication
    const { id } = application
    const requestBody = { status, reason, expected_status: application.status }
    const signature = JSON.stringify([id, requestBody.status, requestBody.reason, requestBody.expected_status])
    if (statusRequestKey.current?.signature !== signature) {
      statusRequestKey.current = { signature, key: crypto.randomUUID() }
    }
    setIsSavingStatus(true)
    try {
      const result = await apiRequest(`/admin/applications/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify(requestBody),
        headers: { 'Idempotency-Key': statusRequestKey.current.key },
      })
      const updateApplication = (current) => {
        if (current?.id !== id) return current
        const history = current.review_history ?? []
        const hasEvent = result.event && history.some((event) => event.id === result.event.id)
        return {
          ...current,
          status: result.status,
          review_history: result.event && !hasEvent ? [...history, result.event] : history,
        }
      }
      setSelectedApplication(updateApplication)
      queryClient.setQueryData(
        [...queryKeys.adminApplications, 'detail', id],
        (current) => updateApplication(current ?? selectedApplication),
      )
      statusRequestKey.current = null
      setNotice(result.message)
      setError('')
      await refresh()
    } finally {
      setIsSavingStatus(false)
    }
  }

  async function handleLogout() {
    setLogoutError('')
    try {
      await onLogout()
    } catch (requestError) {
      setLogoutError(requestError.message)
    }
  }

  const activeBatchQuery = useQuery({ queryKey: queryKeys.publicBatch, queryFn: () => apiRequest('/batches/current'), enabled: canViewApplications })
  const activeBatchId = activeBatchQuery.data?.batch ? String(activeBatchQuery.data.batch.id) : null
  const applicationBatchOptions = [...new Map(applications.filter((application) => application.batch_id).map((application) => [
    String(application.batch_id),
    { value: String(application.batch_id), label: application.batch_name },
  ])).values()].sort((left, right) => Number(right.value) - Number(left.value))
  const applicationBatchFilter = applicationBatchChoice
    ?? (activeBatchId && applicationBatchOptions.some((option) => option.value === activeBatchId) ? activeBatchId : 'all')
  const applicationTargetOptions = [...new Map(applications.map((application) => [
    application.target_key || (application.job_id ? `job:${application.job_id}` : `direct:${application.id}`),
    {
      value: application.target_key || (application.job_id ? `job:${application.job_id}` : `direct:${application.id}`),
      label: application.target_label || application.job_title,
    },
  ])).values()].sort((left, right) => left.label.localeCompare(right.label, 'id'))
  const filteredApplications = applications.filter((application) => {
    const query = applicationSearch.trim().toLocaleLowerCase('id')
    const matchesSearch = `${application.applicant_name} ${application.applicant_email} ${application.employee_number || ''} ${application.job_title} ${application.target_label || ''} ${application.job_id || ''} ${application.created_at}`
      .toLocaleLowerCase('id')
      .includes(query)
    const matchesStatus = applicationStatusFilter === 'all' || application.status === applicationStatusFilter
    const targetKey = application.target_key || (application.job_id ? `job:${application.job_id}` : `direct:${application.id}`)
    const matchesTarget = applicationTargetFilter === 'all' || targetKey === applicationTargetFilter
    const matchesBatch = applicationBatchFilter === 'all' || String(application.batch_id) === applicationBatchFilter
    return matchesSearch && matchesStatus && matchesTarget && matchesBatch
  })
  const { items: pageApplications, page: applicationsPage, setPage: setApplicationsPage } = useAdminPagination(filteredApplications)

  const availableViews = useMemo(() => {
    const access = {
      dashboard: canViewApplications,
      applications: canViewApplications,
      accounts: canManageApplicantAccounts || isSuperAdmin,
      masterData: canManageApplicantAccounts || isSuperAdmin,
      vacancies: isSuperAdmin,
      batches: isSuperAdmin,
      audit: isSuperAdmin,
      theme: isSuperAdmin,
      emailBlast: isSuperAdmin,
    }
    return Object.keys(ADMIN_VIEW_ROUTES).filter((view) => access[view])
  }, [canManageApplicantAccounts, canViewApplications, isSuperAdmin])
  const views = availableViews.map((id) => {
    const { label, shortLabel, icon: Icon } = ADMIN_VIEW_PRESENTATION[id]
    return { id, label, shortLabel, icon: <Icon size={17} />, barIcon: <Icon size={22} /> }
  })
  // A view the account may not open: redirect from the bare "/" (default route), otherwise show "not found".
  const isViewUnavailable = Boolean(availableViews.length) && !accountSection && !availableViews.includes(activeView)
  const isForbiddenView = isViewUnavailable && readPath() !== ''
  useEffect(() => {
    if (isViewUnavailable && readPath() === '') {
      navigate(`admin/${ADMIN_VIEW_ROUTES[availableViews[0]] || 'dashboard'}`)
    }
  }, [isViewUnavailable, availableViews, navigate])

  function navigateView(view) {
    setAccountReturnView(view)
    navigate(`admin/${ADMIN_VIEW_ROUTES[view]}`)
  }

  function navigateAccountSection(section) {
    if (section) setAccountReturnView(activeView)
    navigate(section ? `admin/account/${section}` : `admin/${ADMIN_VIEW_ROUTES[activeView]}`)
  }

  return (
    <main className="admin-shell">
      <header className="admin-header">
        <div className="admin-header-inner">
          <Brand />
          <div className="admin-header-user">
            {canViewApplications && <div className="admin-notification-wrap">
              <button
                aria-expanded={isNotificationsOpen}
                aria-label={`Notifikasi lamaran, ${unreadNotificationCount} belum dibaca`}
                className="admin-notification-button"
                onClick={() => setIsNotificationsOpen((open) => !open)}
                type="button"
              >
                <Bell size={20} />
                {unreadNotificationCount > 0 && <span className="admin-notification-badge">{unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}</span>}
              </button>
              {isNotificationsOpen && (
                <section aria-label="Notifikasi lamaran baru" className="admin-notification-panel" role="dialog">
                  <div className="admin-notification-heading">
                    <div><strong>Lamaran baru</strong><span>Lamaran untuk unit dalam lingkup Anda · {unreadNotificationCount} belum dibaca</span></div>
                    <button aria-label="Tutup notifikasi" className="admin-notification-close" onClick={() => setIsNotificationsOpen(false)} type="button"><X size={17} /></button>
                  </div>
                  <PushNotificationControl />
                  {unreadNotificationCount > 0 && (
                    <div className="notification-clear-row">
                      <span>{unreadNotificationCount} belum dibaca</span>
                      <button
                        className="notification-clear-button"
                        disabled={isMarkingAllNotifications}
                        onClick={() => void markAllNotificationsRead()}
                        type="button"
                      >
                        <CheckCheck aria-hidden="true" size={14} />
                        {isMarkingAllNotifications ? 'Memproses...' : 'Tandai semua terbaca'}
                      </button>
                    </div>
                  )}
                  {adminNotificationsQuery.isPending ? (
                    <NotificationListSkeleton count={3} />
                  ) : adminNotificationsQuery.error ? (
                    <p className="admin-notification-empty" role="alert">{adminNotificationsQuery.error.message}</p>
                  ) : adminNotifications.length ? (
                    <div className="admin-notification-list">
                      {adminNotifications.map((notification) => (
                        <div className={`admin-notification-row${notification.read_at ? '' : ' unread'}`} key={notification.id}>
                          <button
                            className="admin-notification-item"
                            onClick={() => void openAdminNotification(notification)}
                            type="button"
                          >
                            <span className="admin-notification-item-title">{notification.applicant_name}</span>
                            <span>{notification.job_id ? `${notification.target_label || notification.job_title} · Riwayat lowongan lama` : notification.target_label || notification.job_title}</span>
                            <small>{formatApplicationTime(notification.created_at)}</small>
                          </button>
                          {!notification.read_at && (
                            <button
                              aria-label={`Tandai notifikasi ${notification.applicant_name} sudah dibaca`}
                              className="notification-dismiss"
                              disabled={markingNotificationId === notification.id}
                              onClick={() => void markNotificationRead(notification)}
                              title="Tandai sudah dibaca"
                              type="button"
                            >
                              <X aria-hidden="true" size={14} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : <p className="admin-notification-empty">Belum ada lamaran baru.</p>}
                </section>
              )}
            </div>}
            <AccountSettingsMenu
              avatarUrl={avatarUrl}
              email={session.admin.email}
              name={session.admin.name}
              onLogout={handleLogout}
              onSelect={navigateAccountSection}
            />
          </div>
        </div>
      </header>
      <div className={accountSection ? 'admin-content admin-account-content' : 'admin-content'}>
        {logoutError && <p className="admin-alert error" role="alert">{logoutError}</p>}
        {accountSection ? (
          <AccountSettingsPage
            avatarUrl={avatarUrl}
            onAvatarChanged={refreshAvatar}
            onBack={() => navigateAccountSection(null)}
            onProfileUpdated={onProfileUpdated}
            onSectionChange={navigateAccountSection}
            section={accountSection}
            session={{ role: session.role, user: session.admin }}
          />
        ) : (
          <>
            <div className="admin-workspace">
              <AdminSidebar activeView={activeView} badges={{ applications: unreadNotificationCount }} onNavigate={navigateView} views={views} />
              <div className="admin-main-content" key={activeView}>
        {isForbiddenView ? (
          <NotFoundPage embedded />
        ) : !availableViews.length ? (
          <section aria-live="polite" className="admin-loading">
            Akun ini belum memiliki izin untuk fitur admin yang aktif. Hubungi Super Admin untuk memperbarui akses.
          </section>
        ) : <>
        {(error || queryError) && <p className="admin-alert error" role="alert">{error || queryError}</p>}
        {activeView === 'dashboard' && (
          isLoading ? <AdminDashboardSkeleton /> : metrics && (() => {
            const batchInfo = activeBatchQuery.data
            const activeBatch = batchInfo?.batch ?? null
            const activePhase = batchInfo?.phase ?? null
            const selectedBatchValue = dashboardBatchFilter || (metrics.selected_batch_id ? String(metrics.selected_batch_id) : 'all')
            const isViewingDifferentBatch = Boolean(activeBatch && selectedBatchValue !== String(activeBatch.id))
            const scopeLabel = metrics.selected_batch_name || 'Semua Batch'
            const totalApplications = metrics.applications_total ?? 0
            const inProgressCount = (metrics.applications_submitted ?? 0) + (metrics.applications_screening ?? 0) + (metrics.applications_interview ?? 0)
            const decidedCount = (metrics.applications_accepted ?? 0) + (metrics.applications_rejected ?? 0)
            const daysLeft = activeBatch && activePhase === 'registration' && batchInfo?.today
              ? daysBetween(batchInfo.today, activeBatch.registration_end)
              : null

            function openApplicationsFromDashboard(statusValue) {
              setApplicationStatusFilter(statusValue)
              setApplicationBatchChoice(selectedBatchValue === 'all' ? 'all' : selectedBatchValue)
              navigateView('applications')
            }

            return (
              <section className="admin-dashboard-view">
                <header aria-label="Informasi batch aktif dan filter dashboard" className={`admin-dashboard-toolbar admin-dashboard-active-banner${activeBatch ? '' : ' is-idle'}`}>
                  <div className="admin-dashboard-banner-lead">
                    <span aria-hidden="true" className="admin-dashboard-banner-icon">
                      {activeBatch ? <CalendarDays size={20} /> : <Clock size={20} />}
                    </span>
                    <div className="admin-dashboard-batch-heading">
                      <div className="admin-dashboard-batch-title-row">
                        <h2>
                          {activeBatch
                            ? `Batch Aktif Saat Ini: ${activeBatch.name}`
                            : 'Tidak ada batch aktif saat ini'}
                        </h2>
                        {activeBatch && activePhase && batchPhaseLabels[activePhase] && (
                          <span className={`admin-dashboard-phase-pill is-${activePhase}`}>
                            {batchPhaseLabels[activePhase]}
                          </span>
                        )}
                      </div>
                      <p className="admin-dashboard-batch-dates">
                        {activeBatch ? (
                          <>
                            <span>
                              Pendaftaran: <strong>{formatBatchRange(activeBatch.registration_start, activeBatch.registration_end)}</strong>
                            </span>
                            {activeBatch.interview_start && activeBatch.interview_end && (
                              <span className="admin-dashboard-meta-sep" aria-hidden="true">·</span>
                            )}
                            {activeBatch.interview_start && activeBatch.interview_end && (
                              <span>
                                Wawancara: <strong>{formatBatchRange(activeBatch.interview_start, activeBatch.interview_end)}</strong>
                              </span>
                            )}
                            {activeBatch.announcement_start && (
                              <span>Pengumuman <strong>{formatBatchRange(activeBatch.announcement_start, activeBatch.announcement_end)}</strong></span>
                            )}
                            {daysLeft !== null && (
                              <>
                                <span className="admin-dashboard-meta-sep" aria-hidden="true">·</span>
                                <span className="admin-dashboard-countdown">
                                  {daysLeft <= 0 ? 'Hari terakhir pendaftaran' : `Sisa ${daysLeft} hari`}
                                </span>
                              </>
                            )}
                          </>
                        ) : batchInfo?.next_batch ? (
                          <>Jadwal berikutnya: <strong>{batchInfo.next_batch.name}</strong> (dibuka {formatBatchDate(batchInfo.next_batch.registration_start)})</>
                        ) : batchInfo?.previous_batch ? (
                          <>Batch terakhir: <strong>{batchInfo.previous_batch.name}</strong> (selesai {formatBatchDate(batchInfo.previous_batch.interview_end)})</>
                        ) : (
                          'Belum ada jadwal batch periode yang aktif.'
                        )}
                      </p>
                      {isViewingDifferentBatch && (
                        <p className="admin-dashboard-scope-note">
                          Data kartu di bawah menampilkan rekap: <strong>{scopeLabel}</strong>
                        </p>
                      )}
                    </div>
                  </div>
                  <label className="admin-dashboard-batch-filter">
                    <span>Filter Batch</span>
                    <select
                      aria-label="Filter Batch Dashboard"
                      onChange={(event) => setDashboardBatchFilter(event.target.value)}
                      value={selectedBatchValue}
                    >
                      {(metrics.batches || []).map((batch) => (
                        <option key={batch.id} value={String(batch.id)}>
                          {batch.name}{batch.is_active ? ' (Aktif)' : ''}
                        </option>
                      ))}
                      <option value="all">Semua Batch</option>
                    </select>
                  </label>
                </header>

                {canViewApplications && (
                  <>
                    <div className="admin-dashboard-summary">
                      <button
                        aria-label={`Lihat seluruh ${totalApplications} lamaran pada ${scopeLabel}`}
                        className="admin-summary-card admin-summary-total"
                        onClick={() => openApplicationsFromDashboard('all')}
                        type="button"
                      >
                        <div className="admin-summary-head">
                          <span>Total lamaran</span>
                          <span aria-hidden="true" className="admin-summary-icon"><Layers size={16} /></span>
                        </div>
                        <div className="admin-summary-value">
                          <strong>{totalApplications.toLocaleString('id-ID')}</strong>
                          <span className="admin-summary-pill">
                            {metrics.unique_applicants.toLocaleString('id-ID')} orang
                          </span>
                        </div>
                        <div className="admin-summary-foot">
                          <small>{formatRatio(totalApplications, metrics.unique_applicants)}</small>
                          <span className="admin-summary-cta">
                            Semua <ArrowRight aria-hidden="true" size={13} />
                          </span>
                        </div>
                      </button>

                      {applicationStatusOptions.map((status) => {
                        const count = metrics[`applications_${status.value}`] ?? 0
                        const sharePercent = totalApplications ? Math.round((count / totalApplications) * 100) : 0
                        const StatusIcon = DASHBOARD_STATUS_ICONS[status.value]
                        return (
                          <button
                            aria-label={`Lihat ${count} lamaran dengan status ${status.label} pada ${scopeLabel}`}
                            className={`admin-summary-card admin-summary-status status-${status.value}`}
                            key={status.value}
                            onClick={() => openApplicationsFromDashboard(status.value)}
                            type="button"
                          >
                            <div className="admin-summary-head">
                              <span>{status.label}</span>
                              <span aria-hidden="true" className="admin-summary-icon">
                                <StatusIcon size={16} />
                              </span>
                            </div>
                            <div className="admin-summary-value">
                              <strong>{count.toLocaleString('id-ID')}</strong>
                              <span className="admin-summary-share">{formatShare(count, totalApplications)}</span>
                            </div>
                            <div className="admin-summary-foot">
                              <div aria-hidden="true" className="admin-summary-meter">
                                <span style={{ width: `${sharePercent}%` }} />
                              </div>
                              <span className="admin-summary-cta">
                                Lihat lamaran <ArrowRight aria-hidden="true" size={13} />
                              </span>
                            </div>
                          </button>
                        )
                      })}
                    </div>

                    <article aria-label="Distribusi tahap seleksi" className="admin-dashboard-funnel">
                      <div className="admin-dashboard-funnel-head">
                        <div>
                          <h3>Distribusi Tahap Seleksi</h3>
                          <p>
                            {totalApplications > 0
                              ? `${scopeLabel} · ${inProgressCount.toLocaleString('id-ID')} dalam proses, ${decidedCount.toLocaleString('id-ID')} sudah diputuskan`
                              : `${scopeLabel} · Belum ada lamaran yang masuk`}
                          </p>
                        </div>
                        <span className="admin-dashboard-funnel-total">
                          {metrics.unique_applicants.toLocaleString('id-ID')} pelamar unik
                        </span>
                      </div>
                      <div aria-hidden="true" className="admin-dashboard-funnel-bar">
                        {totalApplications > 0 ? applicationStatusOptions.map((status) => {
                          const count = metrics[`applications_${status.value}`] ?? 0
                          if (!count) return null
                          const width = (count / totalApplications) * 100
                          return (
                            <span
                              className={`funnel-seg status-${status.value}`}
                              key={status.value}
                              style={{ width: `${width}%` }}
                              title={`${status.label}: ${count} (${formatShare(count, totalApplications)})`}
                            />
                          )
                        }) : (
                          <span className="funnel-seg is-empty" style={{ width: '100%' }} />
                        )}
                      </div>
                      <ul className="admin-dashboard-funnel-legend">
                        {applicationStatusOptions.map((status) => {
                          const count = metrics[`applications_${status.value}`] ?? 0
                          return (
                            <li key={status.value}>
                              <span aria-hidden="true" className={`funnel-dot status-${status.value}`} />
                              <span className="funnel-label">{status.label}</span>
                              <strong>{count.toLocaleString('id-ID')}</strong>
                              <span className="funnel-pct">({formatShare(count, totalApplications)})</span>
                            </li>
                          )
                        })}
                      </ul>
                    </article>
                  </>
                )}
              </section>
            )
          })()
        )}
        {activeView === 'applications' && (
          <section className="admin-table-panel">
            <div className="admin-table-heading"><div><h2>Lamaran masuk</h2><p>{filteredApplications.length === applications.length ? `${applications.length} lamaran` : `${filteredApplications.length} dari ${applications.length} lamaran`}</p></div></div>
            {!isLoading && (
              <AdminTableToolbar
                onPageChange={setApplicationsPage}
                filters={[
                  {
                    label: 'Batch',
                    value: applicationBatchFilter,
                    onChange: setApplicationBatchChoice,
                    options: applicationBatchOptions,
                  },
                  {
                    label: 'Status lamaran',
                    value: applicationStatusFilter,
                    onChange: setApplicationStatusFilter,
                    options: applicationStatusOptions.map((status) => ({ value: status.value, label: status.label })),
                  },
                  {
                    label: 'Unit tujuan',
                    value: applicationTargetFilter,
                    onChange: setApplicationTargetFilter,
                    options: applicationTargetOptions,
                  },
                ]}
                onSearchChange={setApplicationSearch}
                search={applicationSearch}
                searchPlaceholder="Cari pelamar, email, NIP, posisi..."
                onDownload={(format, context) => exportTable(format, buildApplicationsExport(filteredApplications), context)}
                downloadDisabled={!filteredApplications.length}
              />
            )}
            {isLoading ? <AdminTableSkeleton columns={7} label="Memuat lamaran masuk" rows={6} /> : filteredApplications.length ? (
              <div className="admin-table-scroll">
                <table className="admin-table application-table">
                  <thead><tr><th>BATCH / WAKTU</th><th>NIP &amp; NAMA</th><th>UNIT ASAL</th><th>UNIT DITUJU</th><th>PENDIDIKAN</th><th>KEPUTUSAN ADMIN/UNIT</th><th>AKSI</th></tr></thead>
                  <tbody>
                    {pageApplications.map((application) => {
                      const rawId = String(application.id)
                      const batchLabel = application.batch_name || 'Tanpa batch'
                      return (
                        <tr key={application.id}>
                          <td className="position-code admin-reg-cell">{batchLabel}<small className="admin-reg-id" title={`${batchLabel} · ${rawId}`}>{rawId}</small><span className="admin-table-subtext">{formatApplicationTime(application.created_at)}</span></td>
                          <td className="position-name">
                            {application.applicant_name}
                            <span className="admin-table-subtext">NIP: {application.employee_number || '-'}</span>
                            <span className="admin-table-subtext">{application.applicant_email}</span>
                          </td>
                          <td>{application.origin_division || application.current_unit || '-'}<span className="admin-table-subtext">{application.origin_unit || application.current_position || ''}</span></td>
                          <td className="position-name">{application.target_label || application.job_title}{application.job_id && <span className="admin-table-subtext">Riwayat lowongan lama</span>}</td>
                          <td>{application.education_level || '-'}<span className="admin-table-subtext">{application.study_field || ''}</span></td>
                          <td>
                            <div className="admin-application-outcomes">
                              <span className={`status-pill status-${application.status}`}>{applicationStatusOptions.find((status) => status.value === application.status)?.label || application.status}</span>
                              {application.chosen_at && <span className="admin-application-choice-chip"><Check aria-hidden="true" size={13} /> Pilihan pelamar: unit ini</span>}
                            </div>
                          </td>
                          <td>
                            <div className="application-row-actions">
                              <button className="admin-small-button application-review-button" onClick={() => void openApplication(application.id)} type="button"><Eye aria-hidden="true" size={15} />Tinjau</button>
                              <ApplicationDownloadMenu
                                application={application}
                                canDownloadDocuments={canDownloadApplicationDocuments}
                                isBusy={exportingApplicationId === application.id || downloadingApplicationId === application.id}
                                loadDocuments={loadApplicationDocuments}
                                onDownloadArchive={downloadApplicationArchive}
                                onDownloadData={downloadApplicantData}
                                onDownloadDocument={downloadApplicationDocument}
                                onDownloadPrimary={downloadPrimaryApplicationDocument}
                              />
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : <div className="admin-loading">{applications.length ? 'Tidak ada lamaran yang cocok.' : 'Belum ada lamaran masuk.'}</div>}
            {!isLoading && <AdminTablePagination onPageChange={setApplicationsPage} page={applicationsPage} total={filteredApplications.length} />}
          </section>
        )}
        {activeView === 'accounts' && <AccountManager organization={organization} session={session} />}
        {activeView === 'masterData' && (canManageApplicantAccounts || isSuperAdmin) && (
          <MasterDataManager onChanged={refresh} />
        )}
        {activeView === 'audit' && isSuperAdmin && <AdminAuditLog />}
        {activeView === 'vacancies' && isSuperAdmin && (
          <VacancyUnitManager
            isLoading={organizationQuery.isPending}
            organization={organization}
          />
        )}
        {activeView === 'batches' && isSuperAdmin && <BatchManager />}
        {activeView === 'theme' && isSuperAdmin && <ThemeManager />}
        {activeView === 'emailBlast' && isSuperAdmin && <EmailBlastManager />}
        </>}
              </div>
            </div>
          </>
        )}
      </div>
      <SuccessPopup message={notice} onClose={setNotice} />
      {selectedApplication && (
        <ApplicationReview
          application={reviewApplication}
          canChangeStatus={canChangeApplicationStatus}
          canDownloadDocuments={canDownloadApplicationDocuments}
          isSaving={isSavingStatus}
          onClose={() => setSelectedApplication(null)}
          onSave={saveApplicationStatus}
        />
      )}
      {availableViews.length > 0 && (
        <AdminBottomNav activeView={accountSection ? null : activeView} onNavigate={navigateView} views={views} />
      )}
    </main>
  )
}
