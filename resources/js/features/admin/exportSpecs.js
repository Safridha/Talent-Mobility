import { applicationStatusOptions } from '../applications/status'

// Data for the table exports (PDF and Excel). Excel gets every column; the PDF folds them into a few
// readable ones. Kept apart from the components so the shapes can be tested on their own.

export function applicationStatusLabel(status) {
  return applicationStatusOptions.find((option) => option.value === status)?.label || status
}

// "Divisi X / Departemen Y / Biro Z" -> "Biro Z" on the first line, its parents muted underneath.
function splitUnitPath(label) {
  const parts = String(label ?? '').split(' / ').filter(Boolean)
  if (parts.length < 2) return parts[0] ?? '-'
  const specific = parts.pop()
  return `${specific}\n${parts.join(' / ')}`
}

export function buildApplicationsExport(applications) {
  const joinLines = (...lines) => lines.filter(Boolean).join('\n')

  // Group applications per applicant so each row represents one pelamar with Permohonan 1..N columns.
  const groups = new Map()
  for (const application of applications) {
    const key = (application.employee_number || '').trim()
      || (application.applicant_email || '').trim().toLowerCase()
      || (application.applicant_name || '').trim().toLowerCase()
      || String(application.id)
    if (!groups.has(key)) {
      groups.set(key, {
        applicant_name: application.applicant_name || '-',
        employee_number: application.employee_number || '',
        applicant_nik: application.applicant_nik || '',
        origin_division: application.origin_division || application.current_unit || '',
        origin_unit: application.origin_unit || application.current_position || '',
        applications: [],
      })
    }
    const entry = groups.get(key)
    if (!entry.employee_number && application.employee_number) entry.employee_number = application.employee_number
    if (!entry.applicant_nik && application.applicant_nik) entry.applicant_nik = application.applicant_nik
    if (!entry.origin_division && (application.origin_division || application.current_unit)) {
      entry.origin_division = application.origin_division || application.current_unit
    }
    if (!entry.origin_unit && (application.origin_unit || application.current_position)) {
      entry.origin_unit = application.origin_unit || application.current_position
    }
    entry.applications.push(application)
  }

  const groupedApplicants = [...groups.values()].map((entry) => ({
    ...entry,
    applications: [...entry.applications].sort((a, b) => {
      const timeA = new Date(a.created_at).getTime()
      const timeB = new Date(b.created_at).getTime()
      if (Number.isNaN(timeA) || Number.isNaN(timeB)) return String(a.id).localeCompare(String(b.id))
      return timeA - timeB
    }),
  }))

  const maxPermohonan = Math.max(1, ...groupedApplicants.map((entry) => entry.applications.length))
  const permohonanHeaders = Array.from({ length: maxPermohonan }, (_, index) => `Permohonan ${index + 1}`)
  const headers = ['No', 'Data Pribadi', 'Asal Unit Kerja', ...permohonanHeaders]

  const formatPersonalData = (entry) => joinLines(
    entry.applicant_name,
    `NIP: ${entry.employee_number || '-'}`,
    `NIK: ${entry.applicant_nik || '-'}`,
  )
  const formatOriginUnit = (entry) => joinLines(entry.origin_division, entry.origin_unit) || '-'

  const permohonanWeight = Math.max(120, Math.round(450 / maxPermohonan))

  return {
    filename: 'lamaran',
    title: 'Lamaran Masuk',
    subtitle: `${groupedApplicants.length} pelamar · ${applications.length} lamaran`,
    summary: applicationStatusOptions.map((option) => ({
      label: option.label,
      value: applications.filter((application) => application.status === option.value).length,
    })),
    headers,
    centerColumns: [0],
    rows: groupedApplicants.map((entry, index) => [
      index + 1,
      formatPersonalData(entry),
      formatOriginUnit(entry),
      ...Array.from({ length: maxPermohonan }, (_, slot) => {
        const app = entry.applications[slot]
        return app ? (app.target_label || app.job_title || '-') : '-'
      }),
    ]),
    pdf: {
      orientation: 'landscape',
      headers,
      columns: [
        { weight: 32, type: 'center' },
        { weight: 190, type: 'person' },
        { weight: 160, type: 'stack' },
        ...Array.from({ length: maxPermohonan }, () => ({ weight: permohonanWeight, type: 'stack' })),
      ],
      rows: groupedApplicants.map((entry, index) => [
        index + 1,
        formatPersonalData(entry),
        formatOriginUnit(entry),
        ...Array.from({ length: maxPermohonan }, (_, slot) => {
          const app = entry.applications[slot]
          return app ? splitUnitPath(app.target_label || app.job_title) : '-'
        }),
      ]),
    },
  }
}

export function buildAccountsExport(isAdminAccount, accounts, adminRoles) {
  const statusLabel = (account) => (account.is_active ? 'Aktif' : 'Nonaktif')
  const headers = isAdminAccount
    ? ['Nama', 'Email', 'Peran', 'Lingkup organisasi', 'Izin aktif', 'Terdaftar', 'Status']
    : ['NIP', 'NIK', 'Nama', 'Divisi', 'Departemen', 'Biro', 'Jabatan', 'Pendidikan', 'Email', 'Lamaran', 'Status']
  return {
    filename: isAdminAccount ? 'akun-admin' : 'akun-pelamar',
    title: isAdminAccount ? 'Akun Admin' : 'Akun Pelamar',
    subtitle: `${accounts.length} akun`,
    summary: ['Aktif', 'Nonaktif'].map((label) => ({ label, value: accounts.filter((account) => statusLabel(account) === label).length })),
    headers,
    statusColumn: headers.length - 1,
    rows: accounts.map((account) => (isAdminAccount
      ? [
          account.name,
          account.email,
          adminRoles.find((role) => role.value === account.admin_role)?.label || account.admin_role,
          account.scope_label,
          (account.permissions || []).length,
          new Date(account.created_at),
          statusLabel(account),
        ]
      : [
          account.employee_number || '-',
          account.nik || '-',
          account.name,
          account.division_name || '-',
          account.department_name || '-',
          account.bureau_name || '-',
          account.position_title || '-',
          account.last_education || '-',
          account.email || '-',
          account.applications_count,
          statusLabel(account),
        ])),
    pdf: {
      headers: isAdminAccount
        ? ['Akun', 'Peran', 'Lingkup organisasi', 'Izin', 'Terdaftar', 'Status']
        : ['Pelamar', 'Unit kerja', 'Jabatan', 'Pendidikan', 'Lamaran', 'Status'],
      columns: isAdminAccount
        ? [{ weight: 230, type: 'person' }, { weight: 130 }, { weight: 170 }, { weight: 40, type: 'center' }, { weight: 90 }, { weight: 90, type: 'status' }]
        : [{ weight: 240, type: 'person' }, { weight: 190, type: 'stack' }, { weight: 120 }, { weight: 80 }, { weight: 50, type: 'center' }, { weight: 90, type: 'status' }],
      rows: accounts.map((account) => (isAdminAccount
        ? [
            [account.name, account.email].filter(Boolean).join('\n'),
            adminRoles.find((role) => role.value === account.admin_role)?.label || account.admin_role,
            account.scope_label || '-',
            (account.permissions || []).length,
            new Date(account.created_at).toLocaleDateString('id-ID'),
            statusLabel(account),
          ]
        : [
            [
              account.name,
              [
                account.employee_number ? `NIP ${account.employee_number}` : null,
                account.nik ? `NIK ${account.nik}` : null,
              ].filter(Boolean).join('  ·  '),
              account.email,
            ].filter(Boolean).join('\n'),
            [account.division_name || '-', [account.department_name, account.bureau_name].filter(Boolean).join(' / ')].filter(Boolean).join('\n'),
            account.position_title || '-',
            account.last_education || '-',
            account.applications_count,
            statusLabel(account),
          ])),
    },
  }
}
