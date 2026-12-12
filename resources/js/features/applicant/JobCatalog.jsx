import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '../../query/queryKeys'
import ApplicationForm from './ApplicationForm'
import JobCardSkeletons from '../../components/JobCardSkeletons'
import { ApplicantApplicationsSkeleton, NotificationListSkeleton } from '../../components/Skeletons'
import { ArrowLeft, Bell, Building2, CheckCheck, ChevronLeft, ChevronRight, Eye, EyeOff, FileText, LockKeyhole, LogIn, Megaphone, RotateCcw, Search, ShieldX, Users, Wrench, X } from 'lucide-react'
import { apiRequest, apiUpload } from '../../api'
import Brand from '../../components/Brand'
import ModalBackdrop from '../../components/ModalBackdrop'
import SuccessPopup from '../../components/SuccessPopup'
import SearchableSelect from '../../components/SearchableSelect'
import PushNotificationControl from '../../components/PushNotificationControl'
import PwaPushPrompt from '../../components/PwaPushPrompt'
import AccountSettingsMenu from '../../components/account/AccountSettingsMenu'
import { AccountSettingsPage } from '../account/AccountSettings'
import { useAccountAvatar } from '../account/useAccountAvatar.ts'
import ApplicantApplicationProgress from './ApplicantApplicationProgress'
import { AnnouncementResults, ApplicationChoiceDialog, VacanciesClosed } from './ApplicationAnnouncement'
import { groupApplicationBatches } from './applicationChoices'
import { getBureauTargetLabel } from './jobTargetLabels'
import ApplicationText from '../applications/ApplicationText'
import { formatApplicationTime } from '../applications/applicationTime'
import BatchBanner from '../batches/BatchBanner'
import { formatBatchDate } from '../batches/batchFormat'
import AuthDialog from '../auth/AuthDialog'
import { applicationStatusOptions, getApplicationStatusDescription } from '../applications/status'
import { usePathRoute } from '../../usePathRoute'
import { APPLICANT_ROUTES } from '../../routes'


const TARGETS_PER_PAGE = 12

// 1 2 3 ... 9 style page list: always first/last, the current page and its neighbours.
function pageNumbers(current, count) {
  if (count <= 7) return Array.from({ length: count }, (_, index) => index + 1)
  const pages = new Set([1, count, current - 1, current, current + 1])
  if (current <= 3) { pages.add(2); pages.add(3); pages.add(4) }
  if (current >= count - 2) { pages.add(count - 1); pages.add(count - 2); pages.add(count - 3) }
  const sorted = [...pages].filter((page) => page >= 1 && page <= count).sort((a, b) => a - b)
  const items = []
  sorted.forEach((page, index) => {
    if (index > 0 && page - sorted[index - 1] > 1) items.push('gap')
    items.push(page)
  })
  return items
}

function targetKind(target) {
  if (target.target_level === 'secretariat') return { label: 'Sekretariat Divisi', tone: 'department' }
  if (target.target_level === 'department') return { label: 'Departemen', tone: 'department' }
  return target.unit.startsWith('Bengkel') ? { label: 'Bengkel', tone: 'workshop' } : { label: 'Biro', tone: 'bureau' }
}

export default function JobCatalog({ session, onLogin, onLogout, onProfileUpdated, sessionNotice }) {
  const queryClient = useQueryClient()
  const [route, navigate] = usePathRoute('lowongan', APPLICANT_ROUTES)
  const accountSection = route === 'akun/profil' ? 'profile' : route === 'akun/keamanan' ? 'security' : null
  const [accountReturnTab, setAccountReturnTab] = useState(route === 'lamaran' ? 'applications' : 'jobs')
  const activeTab = accountSection
    ? accountReturnTab
    : route === 'lamaran' ? 'applications' : 'jobs'
  const organizationQuery = useQuery({
    queryKey: queryKeys.publicOrganization,
    queryFn: async () => apiRequest('/organization'),
  })
  const organization = organizationQuery.data ?? { divisions: [], departments: [], bureaus: [] }
  const isLoading = organizationQuery.isPending
  const organizationError = organizationQuery.error?.message || ''
  const [logoutError, setLogoutError] = useState('')
  const [applicationActionError, setApplicationActionError] = useState('')
  const [applicationNotice, setApplicationNotice] = useState('')
  const [divisionId, setDivisionId] = useState('')
  const [departmentId, setDepartmentId] = useState('')
  const [unitTarget, setUnitTarget] = useState('')
  const [targetPage, setTargetPage] = useState(1)
  const [showExcludedUnits, setShowExcludedUnits] = useState(false)
  const resultsRef = useRef(null)
  const [selectedApplicationId, setSelectedApplicationId] = useState(null)
  const [choiceBatchId, setChoiceBatchId] = useState(null)
  const [dismissedReminders, setDismissedReminders] = useState([])
  const [selectedDirectTarget, setSelectedDirectTarget] = useState(null)
  const [authMode, setAuthMode] = useState(null)
  const [applicationFormOpen, setApplicationFormOpen] = useState(false)
  const [pendingDirectTarget, setPendingDirectTarget] = useState(null)
  const [applyingJobId, setApplyingJobId] = useState('')
  const [uploadProgress, setUploadProgress] = useState(null)
  const [notificationActionError, setNotificationActionError] = useState('')
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false)
  const [markingNotificationId, setMarkingNotificationId] = useState(null)
  const [isMarkingAllNotifications, setIsMarkingAllNotifications] = useState(false)
  const isAuthenticated = Boolean(session)
  const [avatarUrl, refreshAvatar] = useAccountAvatar(isAuthenticated)
  const applicationsQuery = useQuery({
    queryKey: queryKeys.applicantApplications,
    queryFn: () => apiRequest('/applications'),
    enabled: isAuthenticated,
    refetchInterval: 10_000,
  })
  const notificationsQuery = useQuery({
    queryKey: queryKeys.applicantNotifications,
    queryFn: () => apiRequest('/notifications'),
    enabled: isAuthenticated,
    refetchInterval: 10_000,
  })
  const currentUserApplications = applicationsQuery.data?.data ?? []
  // The server counts every submitted application (any status) against the admin-set limit.
  const batchQuery = useQuery({
    queryKey: queryKeys.publicBatch,
    queryFn: () => apiRequest('/batches/current'),
    refetchInterval: 60_000,
  })
  const batchData = batchQuery.data
  const applicationBatches = groupApplicationBatches(currentUserApplications)
  const choiceToday = applicationsQuery.data?.today || batchData?.today || ''
  const eligibleChoices = [...applicationBatches.values()].filter((batch) => batch.start && batch.start <= choiceToday && batch.accepted.length > 1 && !batch.chosen)
  const overdueChoice = eligibleChoices.find((batch) => batch.accepted.length > 1 && batch.end < choiceToday && !dismissedReminders.includes(batch.id))
  const announcedBatch = batchData?.phase === 'announcement' && applicationBatches.get(batchData.batch?.id)
  const vacanciesClosed = ['closed', 'upcoming'].includes(batchData?.phase)
  // Applying is only possible while a batch is open for registration, and only for the units it activates.
  const isRegistrationOpen = batchData?.phase === 'registration'
  const openBatch = isRegistrationOpen ? batchData.batch : null
  const listingBatch = batchData?.batch ?? batchData?.next_batch
  const excludesApplicant = (applicant) => listingBatch?.excluded_division_ids?.includes(applicant?.division_id)
  const isDivisionExcluded = excludesApplicant(session?.applicant)
  function isUnitOpen(target) {
    if (!openBatch) return false
    if (openBatch.all_units || openBatch.department_ids.includes(target.target_department_id)) return true
    // A single biro / bengkel can be opened without opening its whole department.
    return target.target_bureau_id != null && (openBatch.bureau_ids ?? []).includes(target.target_bureau_id)
  }
  const batchApplicationCount = applicationsQuery.data?.batch_application_count ?? 0
  const maxApplications = applicationsQuery.data?.max_applications ?? null
  const remainingApplications = maxApplications === null
    ? null
    : Math.max(0, maxApplications - batchApplicationCount)
  const isApplyLimitReached = remainingApplications === 0
  const selectedApplication = currentUserApplications.find((application) => application.id === selectedApplicationId)
  const choiceBatch = session && !accountSection && !selectedApplication && !applicationFormOpen && !authMode
    ? eligibleChoices.find((batch) => batch.id === choiceBatchId) || overdueChoice
    : null
  const selectedApplicationJob = selectedApplication ? {
    id: selectedApplication.job_id,
    title: selectedApplication.job_title || selectedApplication.position_title,
    division: selectedApplication.division,
    department: selectedApplication.department,
    unit: selectedApplication.unit,
  } : null
  const isApplicationsLoading = Boolean(isAuthenticated && applicationsQuery.isPending)
  const currentUserNotifications = notificationsQuery.data?.data ?? []
  const currentUnreadNotificationCount = notificationsQuery.data?.unread_count ?? 0
  const applicationsError = applicationActionError || applicationsQuery.error?.message || ''
  const notificationsError = notificationActionError || notificationsQuery.error?.message || ''
  const submitApplicationMutation = useMutation({
    mutationFn: ({ body, idempotencyKey }) => apiUpload('/applications', {
      method: 'POST',
      body,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
      onProgress: setUploadProgress,
    }),
    onSuccess: (application, { position }) => {
      queryClient.setQueryData(queryKeys.applicantApplications, (current) => {
        const data = current?.data ?? []
        if (data.some((item) => item.id === application.application_id)) return current
        return {
          ...current,
          data: [...data, {
            id: application.application_id,
            batch_id: openBatch?.id,
            batch_name: openBatch?.name,
            announcement_start: openBatch?.announcement_start,
            announcement_end: openBatch?.announcement_end,
            job_id: application.job_id,
            target_department_id: application.target_department_id,
            target_bureau_id: application.target_bureau_id,
            job_title: position.title,
            target_level: position.target_level,
            division: position.division,
            department: position.department,
            unit: position.unit,
            position_description: position.description || null,
            status: application.status,
            created_at: application.created_at,
          }],
        }
      })
      void queryClient.invalidateQueries({ queryKey: queryKeys.applicantNotifications })
      void queryClient.invalidateQueries({ queryKey: queryKeys.applicantApplications })
      setApplicationNotice(`Lamaran untuk ${position.title} berhasil dikirim.`)
    },
  })
  const markNotificationMutation = useMutation({
    mutationFn: (notification) => apiRequest(`/notifications/${notification.id}/read`, {
      method: 'PATCH',
    }),
    onSuccess: (_, notification) => {
      queryClient.setQueryData(queryKeys.applicantNotifications, (current) => {
        if (!current) return current
        const wasUnread = current.data.some((item) => item.id === notification.id && !item.read_at)
        return {
          ...current,
          data: current.data.map((item) => (
            item.id === notification.id ? { ...item, read_at: new Date().toISOString() } : item
          )),
          unread_count: Math.max(0, current.unread_count - Number(wasUnread)),
          read_count: current.read_count + Number(wasUnread),
        }
      })
    },
  })

  useEffect(() => {
    if (!session && (route === 'lamaran' || route.startsWith('akun/'))) {
      navigate('lowongan')
    }
  }, [navigate, route, session])

  function navigateTab(tab) {
    navigate(tab === 'applications' ? 'lamaran' : 'lowongan')
  }

  function navigateAccountSection(section) {
    if (section) setAccountReturnTab(activeTab)
    navigate(section ? `akun/${section === 'profile' ? 'profil' : 'keamanan'}` : activeTab === 'applications' ? 'lamaran' : 'lowongan')
  }

  const divisions = organization.divisions
  const departments = useMemo(
    () => organization.departments.filter((department) => !divisionId || String(department.division_id) === divisionId),
    [divisionId, organization.departments],
  )
  const units = useMemo(() => organization.bureaus
    .filter((bureau) => {
      const department = organization.departments.find((item) => String(item.id) === String(bureau.department_id))
      return (!divisionId || String(department?.division_id) === divisionId)
        && (!departmentId || String(bureau.department_id) === departmentId)
    })
    .map((bureau) => ({
      key: `bureau:${bureau.id}`,
      label: getBureauTargetLabel(bureau),
    })), [departmentId, divisionId, organization.bureaus, organization.departments])
  const directTargets = useMemo(() => {
    const matchedDepartments = organization.departments.filter((department) => (
      (!divisionId || String(department.division_id) === divisionId)
      && (!departmentId || String(department.id) === departmentId)
    ))
    const matchedDepartmentIds = new Set(matchedDepartments.map((department) => String(department.id)))
    const matchedBureaus = organization.bureaus.filter((bureau) => (
      matchedDepartmentIds.has(String(bureau.department_id))
    ))

    if (unitTarget.startsWith('bureau:')) {
      const bureauId = unitTarget.slice('bureau:'.length)
      return matchedBureaus
        .filter((bureau) => String(bureau.id) === bureauId)
        .map((bureau) => {
          const department = matchedDepartments.find((item) => String(item.id) === String(bureau.department_id))
          const division = organization.divisions.find((item) => String(item.id) === String(department?.division_id))
          return {
            key: `direct:${bureau.department_id}:${bureau.id}`,
            title: bureau.name,
            target_department_id: bureau.department_id,
            target_bureau_id: bureau.id,
            target_level: 'bureau',
            division: division?.name || '',
            department: department?.name || '',
            unit: getBureauTargetLabel(bureau),
            description: (bureau.description || '').trim(),
          }
        })
    }

    return matchedDepartments.flatMap((department) => {
      const division = organization.divisions.find((item) => String(item.id) === String(department.division_id))
      const departmentTarget = {
        key: `direct:${department.id}:`,
        title: department.name,
        target_department_id: department.id,
        target_bureau_id: null,
        target_level: department.is_secretariat ? 'secretariat' : 'department',
        division: division?.name || '',
        department: department.name,
        unit: '',
        description: (department.description || '').trim(),
      }
      const bureauTargets = matchedBureaus
        .filter((bureau) => String(bureau.department_id) === String(department.id))
        .map((bureau) => ({
          key: `direct:${department.id}:${bureau.id}`,
          title: bureau.name,
          target_department_id: department.id,
          target_bureau_id: bureau.id,
          target_level: 'bureau',
          division: division?.name || '',
          department: department.name,
          unit: getBureauTargetLabel(bureau),
          description: (bureau.description || '').trim(),
        }))
      return department.is_vacancy_unit ? [departmentTarget, ...bureauTargets] : bureauTargets
    })
  }, [departmentId, divisionId, organization.bureaus, organization.departments, organization.divisions, unitTarget])
  useEffect(() => { setTargetPage(1) }, [divisionId, departmentId, unitTarget])
  const targetPageCount = Math.max(1, Math.ceil(directTargets.length / TARGETS_PER_PAGE))
  const currentTargetPage = Math.min(targetPage, targetPageCount)
  const visibleTargets = directTargets.slice((currentTargetPage - 1) * TARGETS_PER_PAGE, currentTargetPage * TARGETS_PER_PAGE)

  function goToTargetPage(nextPage) {
    setTargetPage(Math.min(Math.max(1, nextPage), targetPageCount))
    resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const appliedDirectTargetKeys = new Set(currentUserApplications
    .filter((application) => !application.job_id && application.status !== 'rejected')
    .map((application) => `direct:${application.target_department_id}:${application.target_bureau_id ?? ''}`))

  function resetDirectTargetSelection() {
    setDivisionId('')
    setDepartmentId('')
    setUnitTarget('')
    setApplicationActionError('')
  }

  async function submitApplication(position, body, idempotencyKey) {
    setApplicationNotice('')
    setApplicationActionError('')
    setApplyingJobId(position.id || position.key)
    try {
      await submitApplicationMutation.mutateAsync({ position, body, idempotencyKey })
    } catch (requestError) {
      setApplicationActionError(requestError.message)
      throw requestError
    } finally {
      setApplyingJobId('')
      setUploadProgress(null)
    }
  }

  function handleDirectApply(directTarget) {
    setApplicationNotice('')
    if (!session) {
      setPendingDirectTarget(directTarget)
      setAuthMode('login')
      return
    }
    if (isDivisionExcluded) return
    if (!isUnitOpen(directTarget)) {
      setApplicationActionError(isRegistrationOpen ? 'Unit tujuan ini tidak dibuka pada batch yang sedang berlangsung.' : 'Pendaftaran belum dibuka atau sudah ditutup.')
      return
    }
    if (isApplyLimitReached) {
      setApplicationActionError('Anda telah mencapai batas maksimal lamaran yang diizinkan.')
      return
    }
    if (appliedDirectTargetKeys.has(directTarget.key)) {
      setApplicationActionError('Anda sudah melamar unit ini dan lamaran masih diproses.')
      return
    }
    setPendingDirectTarget(directTarget)
    setApplicationFormOpen(true)
  }

  function handleAuthSuccess(newSession) {
    onLogin(newSession)
    setAuthMode(null)
    setApplicationActionError('')
    if (pendingDirectTarget && newSession.role !== 'admin' && !excludesApplicant(newSession.applicant)) {
      setApplicationFormOpen(true)
    } else {
      setPendingDirectTarget(null)
      setApplicationFormOpen(false)
    }
  }

  async function handleApplicationSubmit(body, idempotencyKey) {
    const position = pendingDirectTarget
    if (!position || !session || isDivisionExcluded) return
    await submitApplication(position, body, idempotencyKey)
    setApplicationFormOpen(false)
    setPendingDirectTarget(null)
  }

  async function openApplicantNotification(notification) {
    navigateTab('applications')
    setIsNotificationsOpen(false)
    if (notification.kind === 'choice_reminder') {
      const application = currentUserApplications.find((item) => item.id === notification.application_id)
      setChoiceBatchId(application?.batch_id ?? null)
    } else {
      setSelectedApplicationId(notification.application_id)
    }
    if (notification.read_at) return
    setMarkingNotificationId(notification.id)
    setNotificationActionError('')
    try {
      await markNotificationMutation.mutateAsync(notification)
    } catch (requestError) {
      setNotificationActionError(requestError.message)
    } finally {
      setMarkingNotificationId(null)
    }
  }

  function closeChoice(batchId) {
    setChoiceBatchId(null)
    setDismissedReminders((current) => [...current, batchId])
  }

  async function confirmChoice(applicationId) {
    const result = await apiRequest(`/applications/${encodeURIComponent(applicationId)}/choice`, { method: 'PUT' })
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.applicantApplications }),
      queryClient.invalidateQueries({ queryKey: queryKeys.applicantNotifications }),
    ])
    closeChoice(choiceBatch.id)
    setApplicationNotice(result.message)
  }

  // The X on a notification: mark just that one as read (it stays in the list, dimmed).
  async function dismissNotification(notification) {
    if (notification.read_at || markingNotificationId) return
    setMarkingNotificationId(notification.id)
    setNotificationActionError('')
    try {
      await markNotificationMutation.mutateAsync(notification)
    } catch (requestError) {
      setNotificationActionError(requestError.message)
    } finally {
      setMarkingNotificationId(null)
    }
  }

  // "Tandai semua terbaca": one request instead of marking notifications one by one.
  async function markAllNotificationsRead() {
    if (!currentUnreadNotificationCount || isMarkingAllNotifications) return
    setNotificationActionError('')
    setIsMarkingAllNotifications(true)
    try {
      await apiRequest('/notifications/read', { method: 'PATCH' })
      await queryClient.invalidateQueries({ queryKey: queryKeys.applicantNotifications })
    } catch (requestError) {
      setNotificationActionError(requestError.message)
    } finally {
      setIsMarkingAllNotifications(false)
    }
  }

  async function handleLogout() {
    setLogoutError('')
    try {
      await onLogout()
      setApplicationActionError('')
      setNotificationActionError('')
      setIsNotificationsOpen(false)
      navigateTab('jobs')
    } catch (requestError) {
      setLogoutError(requestError.message)
    }
  }

  return (
    <main className="app-shell" id="home">
      <header className="site-header">
        <div className="header-inner">
          <Brand />
          <div className="header-account">
            {session ? (
              <div className="signed-in-user">
                <div className="applicant-notification-menu">
                  <button
                    aria-expanded={isNotificationsOpen}
                    aria-haspopup="dialog"
                    aria-label={`Pembaruan status lamaran, ${currentUnreadNotificationCount} belum dibaca`}
                    className="applicant-notification-button"
                    onClick={() => setIsNotificationsOpen((current) => !current)}
                    title="Notifikasi"
                    type="button"
                  >
                    <Bell size={18} />
                    {currentUnreadNotificationCount > 0 && (
                      <span className="applicant-notification-count">
                        {currentUnreadNotificationCount > 99 ? '99+' : currentUnreadNotificationCount}
                      </span>
                    )}
                  </button>
                  {isNotificationsOpen && (
                    <section aria-label="Notifikasi status lamaran" className="applicant-notification-panel" role="dialog">
                      <header>
                        <div><strong>Status lamaran</strong><span>Perubahan proses dari tim rekrutmen</span></div>
                        <button aria-label="Tutup notifikasi" onClick={() => setIsNotificationsOpen(false)} type="button"><X size={17} /></button>
                      </header>
                      <PushNotificationControl isAuthenticated={isAuthenticated} />
                      {currentUnreadNotificationCount > 0 && (
                        <div className="notification-clear-row">
                          <span>{currentUnreadNotificationCount} belum dibaca</span>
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
                      {notificationsError ? (
                        <p className="applicant-notification-error" role="alert">{notificationsError}</p>
                      ) : notificationsQuery.isPending ? (
                        <NotificationListSkeleton count={3} />
                      ) : currentUserNotifications.length ? (
                        <ul>
                          {currentUserNotifications.map((notification) => {
                            const previousStatus = applicationStatusOptions.find((status) => status.value === notification.previous_status)?.label || notification.previous_status
                            const newStatus = applicationStatusOptions.find((status) => status.value === notification.new_status)?.label || notification.new_status
                            return (
                              <li className={notification.read_at ? '' : 'unread'} key={notification.id}>
                                {!notification.read_at && (
                                  <button
                                    aria-label={`Tandai pembaruan ${notification.job_title} sudah dibaca`}
                                    className="notification-dismiss"
                                    disabled={markingNotificationId === notification.id}
                                    onClick={() => void dismissNotification(notification)}
                                    title="Tandai sudah dibaca"
                                    type="button"
                                  >
                                    <X aria-hidden="true" size={14} />
                                  </button>
                                )}
                                <span className="applicant-notification-status">{notification.kind === 'choice_reminder' ? 'Pengingat pilih unit' : notification.kind === 'comment' ? 'Komentar baru' : newStatus}</span>
                                <strong>{notification.job_title}</strong>
                                {notification.kind === 'status' && <p>Status berubah dari {previousStatus} menjadi {newStatus}.</p>}
                                {notification.reason && <p className="applicant-notification-reason"><ApplicationText text={notification.reason} /></p>}
                                <time dateTime={notification.created_at}>{formatApplicationTime(notification.created_at)}</time>
                                <button
                                  className="applicant-notification-open"
                                  disabled={markingNotificationId === notification.id}
                                  onClick={() => void openApplicantNotification(notification)}
                                  type="button"
                                >
                                  {markingNotificationId === notification.id ? 'Membuka...' : notification.kind === 'choice_reminder' ? 'Pilih unit kerja' : 'Lihat lamaran'}
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      ) : (
                        <p className="applicant-notification-empty">Belum ada pembaruan status lamaran.</p>
                      )}
                    </section>
                  )}
                </div>
                <AccountSettingsMenu
                  applicationCount={currentUserApplications.length}
                  avatarUrl={avatarUrl}
                  email={session.applicant.email || session.applicant.employee_number || ''}
                  name={session.applicant.name}
                  onApplications={() => navigateTab('applications')}
                  onLogout={handleLogout}
                  onSelect={navigateAccountSection}
                />
              </div>
            ) : (
              <div className="auth-actions">
                <button className="header-auth-button" onClick={() => setAuthMode('login')}><LogIn size={16} /> Masuk</button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="page-content">
        {(logoutError || sessionNotice) && <p className="login-error" role="alert">{logoutError || sessionNotice}</p>}
        {accountSection ? (
          <AccountSettingsPage
            avatarUrl={avatarUrl}
            onAvatarChanged={refreshAvatar}
            onBack={() => navigateAccountSection(null)}
            onProfileUpdated={onProfileUpdated}
            onSectionChange={navigateAccountSection}
            section={accountSection}
            session={{ role: session.role, user: session.applicant }}
          />
        ) : activeTab === 'jobs' && announcedBatch ? (
          <AnnouncementResults batch={announcedBatch} onChoose={() => setChoiceBatchId(announcedBatch.id)} onView={() => navigateTab('applications')} />
        ) : activeTab === 'jobs' && vacanciesClosed ? (
          <VacanciesClosed batchData={batchData} onView={session ? () => navigateTab('applications') : null} />
        ) : activeTab === 'jobs' ? (
          <>
            <section className="hero-panel">
              <div className="hero-copy">
                <span className="hero-badge"><span><Megaphone aria-hidden="true" size={12} /></span> Program Internal Mobility</span>
                <h1>Reskilling, Upskilling, Mobility in Production</h1>
                <p>Program PAL Indonesia melalui reskilling, upskilling, dan mobilitas talenta lintas fungsi untuk memberdayakan karyawan menjadi kekuatan nyata dalam proses produksi.</p>
              </div>
              <div className="hero-stats organization-hero-stats" aria-label="Unit kerja yang tersedia untuk Lamar Langsung">
                <div><strong>{organization.divisions.length}</strong><span>Divisi</span></div>
                <div><strong>{organization.departments.length}</strong><span>Departemen</span></div>
                <div><strong>{organization.bureaus.length}</strong><span>Biro / Bengkel</span></div>
              </div>
            </section>

            <BatchBanner data={batchData} isDivisionExcluded={isDivisionExcluded} />

            {isDivisionExcluded ? (
              <section aria-label="Status pengecualian divisi" className="division-exclusion-gate" role="status">
                <span aria-hidden="true" className="division-exclusion-gate-icon">
                  <ShieldX size={26} />
                </span>
                <div className="division-exclusion-gate-copy">
                  <span className="division-exclusion-gate-badge">
                    {session.applicant.division_name
                      ? `${session.applicant.division_name} - Dikecualikan dari ${listingBatch.name}`
                      : `Dikecualikan dari ${listingBatch.name}`}
                  </span>
                  <h2>Divisi Anda Tidak Termasuk Sasaran Batch Ini</h2>
                  <p>
                    {session.applicant.division_name
                      ? <>Akun pelamar dari <strong>{session.applicant.division_name}</strong> belum dapat mengajukan lamaran pada <strong>{listingBatch.name}</strong>.</>
                      : <>Divisi yang tercatat pada akun Anda belum dapat mengajukan lamaran pada <strong>{listingBatch.name}</strong>.</>}
                    {' '}Jika Anda ingin melihat informasi unit tujuan, buka daftar unit dalam mode baca.
                  </p>
                </div>
                <div className="division-exclusion-gate-actions">
                  <button
                    aria-expanded={showExcludedUnits}
                    className="division-exclusion-toggle"
                    onClick={() => setShowExcludedUnits((open) => !open)}
                    type="button"
                  >
                    {showExcludedUnits
                      ? <><EyeOff aria-hidden="true" size={15} /> Sembunyikan Daftar Unit</>
                      : <><Eye aria-hidden="true" size={15} /> Tetap Lihat Daftar Unit (Mode Baca)</>}
                  </button>
                  {isAuthenticated && (
                    <button
                      className="division-exclusion-history"
                      onClick={() => navigate('lamaran')}
                      type="button"
                    >
                      <FileText aria-hidden="true" size={15} /> Lihat Riwayat Lamaran Saya
                    </button>
                  )}
                </div>
              </section>
            ) : (
              <h2 className="public-vacancies-heading">Semua Lowongan</h2>
            )}

            {(!isDivisionExcluded || showExcludedUnits) && (
            <>
            <section aria-label="Pilih tujuan lamaran langsung" className="direct-application-picker">
              <header className="direct-application-picker-heading">
                <div>
                  <span className="direct-application-picker-kicker">
                    {isDivisionExcluded ? 'MODE BACA - PENGAJUAN DINONAKTIFKAN' : 'TUJUAN LAMARAN'}
                  </span>
                  <h2>{isDivisionExcluded ? 'Filter unit tujuan' : 'Pilih unit tujuan'}</h2>
                  <p>Pilih Divisi dan Departemen. Biro atau Bengkel dapat dipilih jika ingin tujuan yang lebih spesifik.</p>
                </div>
                <button
                  className="reset-button"
                  disabled={!divisionId && !departmentId && !unitTarget}
                  onClick={resetDirectTargetSelection}
                  type="button"
                >
                  <RotateCcw size={14} /> Atur ulang
                </button>
              </header>
              <div className="direct-application-picker-grid">
                <label>
                  <span><b>1</b> Divisi</span>
                  <SearchableSelect
                    onChange={(value) => {
                      setDivisionId(value)
                      setDepartmentId('')
                      setUnitTarget('')
                      setApplicationActionError('')
                    }}
                    options={[
                      { value: '', label: 'Semua divisi' },
                      ...divisions.map((item) => ({ value: String(item.id), label: item.name })),
                    ]}
                    value={divisionId}
                  />
                </label>
                <label>
                  <span><b>2</b> Departemen</span>
                  <SearchableSelect
                    disabled={!divisionId}
                    onChange={(value) => {
                      setDepartmentId(value)
                      setUnitTarget('')
                      setApplicationActionError('')
                    }}
                    options={[
                      { value: '', label: 'Semua departemen' },
                      ...departments.map((item) => ({ value: String(item.id), label: item.name })),
                    ]}
                    value={departmentId}
                  />
                </label>
                <label>
                  <span><b>3</b> Biro / Bengkel <small>(opsional)</small></span>
                  <SearchableSelect
                    disabled={!divisionId}
                    onChange={(value) => {
                      setUnitTarget(value)
                      setApplicationActionError('')
                    }}
                    options={[
                      { value: '', label: 'Semua biro / bengkel' },
                      ...units.map((item) => ({ value: item.key, label: item.label })),
                    ]}
                    value={unitTarget}
                  />
                </label>
              </div>
            </section>

            {applicationsError && <p className="login-error" role="alert">{applicationsError}</p>}
            {isAuthenticated && isRegistrationOpen && !isDivisionExcluded && remainingApplications !== null && (
              <p
                className={`apply-quota${isApplyLimitReached ? ' apply-quota-empty' : remainingApplications <= 1 ? ' apply-quota-low' : ''}`}
                role="status"
              >
                {isApplyLimitReached
                  ? `Batas lamaran habis (${batchApplicationCount}/${maxApplications}). Anda tidak dapat melamar lagi.`
                  : `Sisa kesempatan melamar: ${remainingApplications} dari ${maxApplications}`}
              </p>
            )}
            {isLoading ? (
              <JobCardSkeletons count={6} />
            ) : organizationError ? (
              <section className="empty-state"><h2>Unit kerja belum dapat dimuat</h2><p role="alert">{organizationError}</p></section>
            ) : directTargets.length > 0 ? (
              <section aria-label="Pilihan unit kerja" className="direct-application-results" ref={resultsRef}>
                <div className="results-bar">
                  <span><strong>{directTargets.length}</strong> tujuan tersedia di {divisions.length} divisi.</span>
                  <span>{isDivisionExcluded ? 'Pilih unit untuk melihat cakupan tugas.' : 'Pilih unit untuk melihat cakupan tugas atau mengajukan lamaran.'}</span>
                </div>
                <div className="job-grid public-job-grid direct-application-grid">
                  {visibleTargets.map((target) => {
                    const hasApplied = appliedDirectTargetKeys.has(target.key)
                    const unitOpen = isUnitOpen(target)
                    const isApplying = applyingJobId === target.key
                    const kind = targetKind(target)
                    return (
                      <article className={`job-card direct-application-card card-accent-${kind.tone}${isDivisionExcluded ? ' is-division-excluded' : ''}`} key={target.key}>
                        <div className="card-top">
                          <span className="division-tag"><Building2 size={14} /> <span>{target.division}</span></span>
                          <span className={`target-kind target-kind-${kind.tone}`}>{kind.label}</span>
                        </div>
                        <h2 title={target.title}>{target.title}</h2>
                        {target.target_level === 'bureau' && (
                          <div className="job-organization">
                            <span><Users size={15} />{target.department}</span>
                          </div>
                        )}
                        <p className="job-summary direct-application-card-description">
                          {target.description || `Ajukan lamaran untuk ${target.target_level === 'department' ? 'seluruh departemen ini' : 'unit ini'}.`}
                        </p>
                        <div className="card-footer">
                          {isDivisionExcluded ? (
                            <>
                              <span className="division-exclusion-readonly">
                                <LockKeyhole aria-hidden="true" size={14} /> Hanya lihat
                              </span>
                              <button
                                className="detail-button"
                                onClick={() => setSelectedDirectTarget(target)}
                                type="button"
                              >
                                <Eye size={15} /> Lihat detail
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                className="detail-button"
                                onClick={() => setSelectedDirectTarget(target)}
                                type="button"
                              >
                                <Eye size={15} /> Lihat detail
                              </button>
                              <button
                                className="apply-button"
                                disabled={hasApplied || !unitOpen || isApplyLimitReached || Boolean(applyingJobId)}
                                title={!unitOpen ? (isRegistrationOpen ? 'Unit ini tidak dibuka pada batch yang sedang berlangsung' : 'Pendaftaran belum dibuka atau sudah ditutup') : undefined}
                                onClick={() => handleDirectApply(target)}
                                type="button"
                              >
                                {isApplying ? 'Mengirim...' : hasApplied ? 'Sudah melamar' : !unitOpen ? (isRegistrationOpen ? 'Tidak dibuka' : 'Pendaftaran ditutup') : isApplyLimitReached ? 'Batas habis' : 'Apply'}
                              </button>
                            </>
                          )}
                        </div>
                      </article>
                    )
                  })}
                </div>
                {targetPageCount > 1 && (
                  <div className="job-pagination-bar">
                    <p className="job-pagination-summary">
                      Menampilkan {(currentTargetPage - 1) * TARGETS_PER_PAGE + 1}-{Math.min(currentTargetPage * TARGETS_PER_PAGE, directTargets.length)} dari {directTargets.length} unit
                    </p>
                    <nav aria-label="Halaman daftar unit" className="job-pagination">
                      <button aria-label="Halaman sebelumnya" className="job-pagination-control" disabled={currentTargetPage === 1} onClick={() => goToTargetPage(currentTargetPage - 1)} type="button">
                        <ChevronLeft aria-hidden="true" size={18} />
                      </button>
                      {pageNumbers(currentTargetPage, targetPageCount).map((item, index) => (
                        item === 'gap'
                          ? <span aria-hidden="true" className="job-pagination-gap" key={`gap-${index}`}>...</span>
                          : (
                            <button
                              aria-current={item === currentTargetPage ? 'page' : undefined}
                              aria-label={`Halaman ${item}`}
                              className={`job-pagination-page${item === currentTargetPage ? ' active' : ''}`}
                              key={item}
                              onClick={() => goToTargetPage(item)}
                              type="button"
                            >
                              {item}
                            </button>
                          )
                      ))}
                      <button aria-label="Halaman berikutnya" className="job-pagination-control" disabled={currentTargetPage === targetPageCount} onClick={() => goToTargetPage(currentTargetPage + 1)} type="button">
                        <ChevronRight aria-hidden="true" size={18} />
                      </button>
                    </nav>
                  </div>
                )}
              </section>
            ) : (
              <section className="empty-state">
                <Search size={24} />
                <h2>Tidak ada unit yang sesuai</h2>
                <p>Periksa kembali pilihan Divisi, Departemen, atau Biro/Bengkel yang tersedia.</p>
              </section>
            )}
            </>
            )}
          </>
        ) : activeTab === 'applications' && session ? (
          <section aria-labelledby="my-applications-title" className="applications-page">
            <section className="hero-panel applications-hero">
              <div className="hero-copy">
                <span className="hero-badge"><FileText size={14} /> Perkembangan proses</span>
                <h1 id="my-applications-title">Lamaran Saya</h1>
                <p>Pantau status dan informasi terbaru untuk setiap posisi yang Anda lamar.</p>
              </div>
              <div className="hero-stats">
                <div><strong>{currentUserApplications.length}</strong><span>Total lamaran</span></div>
                <div>
                  <strong>{currentUserApplications.filter((application) => ['submitted', 'screening', 'interview'].includes(application.status)).length}</strong>
                  <span>Dalam proses</span>
                </div>
                <div>
                  <strong>{currentUserApplications.filter((application) => ['accepted', 'rejected'].includes(application.status)).length}</strong>
                  <span>Selesai</span>
                </div>
              </div>
            </section>
            <button className="back-button application-back-button" onClick={() => navigateTab('jobs')} type="button">
              <ArrowLeft aria-hidden="true" size={16} /> Kembali ke lowongan
            </button>
            {eligibleChoices.map((batch) => (
              <section className="application-choice-banner" key={batch.id}>
                <div><strong>{batch.name} · {batch.accepted.length} unit menerima</strong>
                  <p>{batch.end < choiceToday ? 'Masa pengumuman telah berakhir. Segera konfirmasi pilihan Anda.' : `Masa pengumuman berakhir ${formatBatchDate(batch.end)}.`}</p></div>
                <button className="apply-button" onClick={() => setChoiceBatchId(batch.id)} type="button">Pilih unit kerja</button>
              </section>
            ))}
            {(applicationActionError || applicationsQuery.isError) && applicationsError ? (
              <section className="applications-page-state"><h2>Riwayat belum dapat dimuat</h2><p role="alert">{applicationsError}</p></section>
            ) : isApplicationsLoading ? (
              <ApplicantApplicationsSkeleton count={3} />
            ) : currentUserApplications.length ? (
              <section aria-label="Riwayat lamaran" className="applications-card-grid">
                {currentUserApplications.map((application) => {
                  const job = application.job_title || application.position_title ? {
                    title: application.job_title || application.position_title,
                    division: application.division,
                    department: application.department,
                    unit: application.unit,
                  } : null
                  const acceptedCount = applicationBatches.get(application.batch_id)?.accepted.length ?? 0
                  const isSingleAutomaticAcceptance = application.status === 'accepted'
                    && acceptedCount === 1
                    && !application.chosen_at
                  const status = applicationStatusOptions.find((item) => item.value === application.status)
                  return (
                    <button
                      aria-label={`Lihat perkembangan lamaran untuk ${job?.title || 'posisi ini'}`}
                      className="application-card application-card-button"
                      key={application.id}
                      onClick={() => setSelectedApplicationId(application.id)}
                      type="button"
                    >
                      <div className="application-card-top">
                        <span className={`status-pill status-${application.status}`}>{status?.label || application.status}</span>
                        {application.chosen_at && <span className="application-choice-chip">Unit pilihan Anda</span>}
                        <time dateTime={application.created_at}>{formatApplicationTime(application.created_at)}</time>
                      </div>
                      <h2>{job?.title || application.job_title || application.position_title || 'Posisi tidak lagi tersedia'}</h2>
                      {job && (job.division || job.department || job.unit) ? (
                        <div className="application-card-organization">
                          {job.division && <span><Building2 size={15} />{job.division}</span>}
                          {job.department && <span><Users size={15} />{job.department}</span>}
                          {job.unit && <span><Wrench size={15} />{job.unit}</span>}
                        </div>
                      ) : !application.job_title && !application.position_title ? (
                        <p className="application-card-unavailable">Detail posisi sudah tidak tersedia.</p>
                      ) : null}
                      {application.batch_name && <span className="application-card-batch">{application.batch_name} · {applicationBatches.get(application.batch_id)?.applications.length} lamaran</span>}
                      <p className="application-card-summary">{isSingleAutomaticAcceptance
                        ? 'Hanya satu unit yang menerima lamaran Anda. Penerimaan dikonfirmasi otomatis; Anda tidak perlu memilih.'
                        : getApplicationStatusDescription(application.status) || 'Status lamaran sedang diperbarui.'}</p>
                      {application.announcement_pending && application.announcement_start && (
                        <p className="application-card-summary">Hasil akhir diumumkan mulai {formatBatchDate(application.announcement_start)}.</p>
                      )}
                      <footer><span>ID lamaran</span><code>{application.id || 'ID belum tersedia'}</code></footer>
                    </button>
                  )
                })}
              </section>
            ) : (
              <section className="applications-page-state">
                <FileText size={24} />
                <h2>Belum ada lamaran</h2>
                <p>Temukan posisi yang sesuai dengan pengalaman Anda, lalu kirim lamaran untuk mulai mengikuti proses seleksi.</p>
              </section>
            )}
          </section>
        ) : null}
      </div>

      {selectedDirectTarget && (
        <ModalBackdrop onDismiss={() => setSelectedDirectTarget(null)}>
          <section
            aria-labelledby="direct-target-detail-title"
            aria-modal="true"
            className="detail-modal direct-target-detail-modal"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
          >
            <div className="modal-heading">
              <span className="division-tag"><Building2 size={14} /> {selectedDirectTarget.division}</span>
              <button
                aria-label="Tutup detail unit"
                className="icon-button"
                onClick={() => setSelectedDirectTarget(null)}
                type="button"
              >
                <X size={20} />
              </button>
            </div>
            <h2 id="direct-target-detail-title">{selectedDirectTarget.title}</h2>
            <div className="job-organization">
              <span><Users size={15} />{selectedDirectTarget.department}</span>
              {selectedDirectTarget.unit && <span><Wrench size={15} />{selectedDirectTarget.unit}</span>}
            </div>
            <section className="direct-target-detail-description">
              <h3>Deskripsi unit</h3>
              <p>{selectedDirectTarget.description || 'Deskripsi unit belum tersedia pada master data.'}</p>
            </section>
            <footer className="detail-actions">
              <button className="detail-button" onClick={() => setSelectedDirectTarget(null)} type="button">Tutup</button>
              <button
                className={`apply-button${isDivisionExcluded ? ' division-exclusion-action' : ''}`}
                disabled={isDivisionExcluded || appliedDirectTargetKeys.has(selectedDirectTarget.key) || !isUnitOpen(selectedDirectTarget) || isApplyLimitReached || Boolean(applyingJobId)}
                title={!isDivisionExcluded && !isUnitOpen(selectedDirectTarget) ? (isRegistrationOpen ? 'Unit ini tidak dibuka pada batch yang sedang berlangsung' : 'Pendaftaran belum dibuka atau sudah ditutup') : undefined}
                onClick={() => {
                  const target = selectedDirectTarget
                  setSelectedDirectTarget(null)
                  handleDirectApply(target)
                }}
                type="button"
              >
                {isDivisionExcluded
                  ? <><LockKeyhole aria-hidden="true" size={14} /> Tidak dapat melamar</>
                  : appliedDirectTargetKeys.has(selectedDirectTarget.key)
                    ? 'Sudah melamar'
                    : !isUnitOpen(selectedDirectTarget)
                      ? (isRegistrationOpen ? 'Tidak dibuka' : 'Pendaftaran ditutup')
                      : isApplyLimitReached ? 'Batas habis' : 'Apply'}
              </button>
            </footer>
          </section>
        </ModalBackdrop>
      )}
      {authMode && (
        <AuthDialog initialMode={authMode} onClose={() => { setAuthMode(null); setPendingDirectTarget(null) }} onSuccess={handleAuthSuccess} />
      )}
      {applicationFormOpen && pendingDirectTarget && session && !isDivisionExcluded && (
        <ApplicationForm
          directTarget={pendingDirectTarget}
          isSubmitting={applyingJobId === pendingDirectTarget.key}
          uploadProgress={uploadProgress}
          job={null}
          onClose={() => { setApplicationFormOpen(false); setPendingDirectTarget(null) }}
          onEditProfile={() => { setApplicationFormOpen(false); setPendingDirectTarget(null); navigateAccountSection('profile') }}
          onSubmit={handleApplicationSubmit}
          session={session}
        />
      )}
      {selectedApplication && (
        <ApplicantApplicationProgress
          application={selectedApplication}
          job={selectedApplicationJob}
          relatedApplications={applicationBatches.get(selectedApplication.batch_id)?.applications.filter((item) => item.id !== selectedApplication.id) ?? []}
          onClose={() => setSelectedApplicationId(null)}
        />
      )}
      {choiceBatch && <ApplicationChoiceDialog batch={choiceBatch} key={choiceBatch.id} overdue={choiceBatch.end < choiceToday} onClose={() => closeChoice(choiceBatch.id)} onConfirm={confirmChoice} />}
      <SuccessPopup message={applicationNotice} onClose={setApplicationNotice} />
      {isAuthenticated && <PwaPushPrompt />}
    </main>
  )
}
