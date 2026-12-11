export function PageShellSkeleton() {
  return (
    <div aria-busy="true" aria-label="Memuat halaman" className="page-shell-skeleton" role="status">
      <div aria-hidden="true" className="page-shell-skeleton-header">
        <span className="skeleton skeleton-brand" />
        <div className="page-shell-skeleton-nav">
          <span className="skeleton skeleton-pill" />
          <span className="skeleton skeleton-pill skeleton-pill-short" />
          <span className="skeleton skeleton-avatar-sm" />
        </div>
      </div>
      <div aria-hidden="true" className="page-shell-skeleton-body">
        <span className="skeleton skeleton-title skeleton-w-40" />
        <span className="skeleton skeleton-line skeleton-w-60" />
        <div className="page-shell-skeleton-grid">
          {Array.from({ length: 4 }, (_, index) => (
            <div className="skeleton-panel" key={index}>
              <span className="skeleton skeleton-line skeleton-w-50" />
              <span className="skeleton skeleton-kpi" />
              <span className="skeleton skeleton-line skeleton-w-75" />
            </div>
          ))}
        </div>
      </div>
      <span className="sr-only-skeleton">Memuat halaman...</span>
    </div>
  )
}

export function AdminDashboardSkeleton() {
  return (
    <section aria-busy="true" aria-label="Memuat ringkasan dashboard" className="admin-dashboard-skeleton" role="status">
      <div aria-hidden="true" className="skeleton-panel skeleton-banner">
        <span className="skeleton skeleton-circle-md" />
        <div className="skeleton-stack">
          <span className="skeleton skeleton-line skeleton-w-35" />
          <span className="skeleton skeleton-line skeleton-w-60" />
        </div>
        <span className="skeleton skeleton-pill" />
      </div>
      <div aria-hidden="true" className="admin-dashboard-summary">
        {Array.from({ length: 4 }, (_, index) => (
          <div className="skeleton-panel" key={index}>
            <span className="skeleton skeleton-line skeleton-w-55" />
            <span className="skeleton skeleton-kpi" />
            <span className="skeleton skeleton-line skeleton-w-80" />
            <span className="skeleton skeleton-meter" />
          </div>
        ))}
      </div>
      <div aria-hidden="true" className="skeleton-panel skeleton-funnel-panel">
        <span className="skeleton skeleton-line skeleton-w-30" />
        <span className="skeleton skeleton-funnel-bar" />
        <div className="skeleton-funnel-legend">
          {Array.from({ length: 5 }, (_, index) => (
            <span className="skeleton skeleton-pill" key={index} />
          ))}
        </div>
      </div>
      <span className="sr-only-skeleton">Memuat ringkasan dashboard...</span>
    </section>
  )
}

export function AdminTableSkeleton({ columns = 6, rows = 6, label = 'Memuat data tabel' }) {
  return (
    <div aria-busy="true" aria-label={label} className="admin-table-skeleton" role="status">
      <div aria-hidden="true" className="admin-table-skeleton-head" style={{ '--skel-cols': columns }}>
        {Array.from({ length: columns }, (_, colIndex) => (
          <span className="skeleton skeleton-th" key={colIndex} />
        ))}
      </div>
      <div aria-hidden="true" className="admin-table-skeleton-body">
        {Array.from({ length: rows }, (_, rowIndex) => (
          <div className="admin-table-skeleton-row" key={rowIndex} style={{ '--skel-cols': columns }}>
            {Array.from({ length: columns }, (_, colIndex) => (
              <div className="admin-table-skeleton-cell" key={colIndex}>
                <span className={`skeleton skeleton-line ${colIndex === 0 ? 'skeleton-w-85' : colIndex === columns - 1 ? 'skeleton-w-55' : 'skeleton-w-75'}`} />
                {colIndex <= 2 && <span className="skeleton skeleton-line skeleton-line-sm skeleton-w-55" />}
              </div>
            ))}
          </div>
        ))}
      </div>
      <span className="sr-only-skeleton">{label}...</span>
    </div>
  )
}

export function NotificationListSkeleton({ count = 3 }) {
  return (
    <div aria-busy="true" aria-label="Memuat notifikasi" className="notification-list-skeleton" role="status">
      {Array.from({ length: count }, (_, index) => (
        <div aria-hidden="true" className="notification-skeleton-item" key={index}>
          <span className="skeleton skeleton-line skeleton-w-65" />
          <span className="skeleton skeleton-line skeleton-line-sm skeleton-w-90" />
          <span className="skeleton skeleton-line skeleton-line-xs skeleton-w-35" />
        </div>
      ))}
      <span className="sr-only-skeleton">Memuat notifikasi...</span>
    </div>
  )
}

export function ApplicantApplicationsSkeleton({ count = 3 }) {
  return (
    <section aria-busy="true" aria-label="Memuat riwayat lamaran" className="applications-card-grid" role="status">
      {Array.from({ length: count }, (_, index) => (
        <article aria-hidden="true" className="application-card skeleton-application-card" key={index}>
          <div className="card-top">
            <span className="skeleton skeleton-pill" />
            <span className="skeleton skeleton-pill skeleton-pill-short" />
          </div>
          <span className="skeleton skeleton-title skeleton-w-75" />
          <span className="skeleton skeleton-line skeleton-w-60" />
          <span className="skeleton skeleton-line skeleton-line-sm skeleton-w-40" />
        </article>
      ))}
      <span className="sr-only-skeleton">Memuat riwayat lamaran...</span>
    </section>
  )
}

export function AccountProfileSkeleton() {
  return (
    <div aria-busy="true" aria-label="Memuat profil" className="account-profile-skeleton" role="status">
      <div aria-hidden="true" className="skeleton-panel skeleton-photo-card">
        <span className="skeleton skeleton-avatar-lg" />
        <div className="skeleton-stack">
          <span className="skeleton skeleton-line skeleton-w-30" />
          <span className="skeleton skeleton-line skeleton-w-75" />
          <span className="skeleton skeleton-button" />
        </div>
      </div>
      <div aria-hidden="true" className="skeleton-panel skeleton-form-card">
        {Array.from({ length: 6 }, (_, index) => (
          <div className="skeleton-field" key={index}>
            <span className="skeleton skeleton-line skeleton-line-xs skeleton-w-25" />
            <span className="skeleton skeleton-input" />
          </div>
        ))}
        <span className="skeleton skeleton-button skeleton-w-35" />
      </div>
      <span className="sr-only-skeleton">Memuat profil...</span>
    </div>
  )
}

export function DocumentListSkeleton({ count = 2 }) {
  return (
    <div aria-busy="true" aria-label="Memuat berkas profil" className="document-list-skeleton" role="status">
      {Array.from({ length: count }, (_, index) => (
        <div aria-hidden="true" className="account-document-item" key={index}>
          <div className="account-document-meta">
            <span className="skeleton skeleton-line skeleton-w-60" />
            <span className="skeleton skeleton-line skeleton-line-xs skeleton-w-35" style={{ marginTop: 6 }} />
          </div>
          <div className="account-document-actions">
            <span className="skeleton skeleton-button-sm" />
            <span className="skeleton skeleton-button-sm" />
          </div>
        </div>
      ))}
      <span className="sr-only-skeleton">Memuat berkas profil...</span>
    </div>
  )
}

export function ApplicationFormProfileSkeleton() {
  return (
    <div aria-busy="true" aria-label="Memuat data profil" className="application-form-skeleton" role="status">
      <div aria-hidden="true" className="skeleton-panel">
        <div className="skeleton-row-between">
          <span className="skeleton skeleton-line skeleton-w-35" />
          <span className="skeleton skeleton-line skeleton-line-xs skeleton-w-20" />
        </div>
        <div className="application-form-skeleton-dl">
          {Array.from({ length: 6 }, (_, index) => (
            <div className="skeleton-field" key={index}>
              <span className="skeleton skeleton-line skeleton-line-xs skeleton-w-40" />
              <span className="skeleton skeleton-line skeleton-w-80" />
            </div>
          ))}
        </div>
      </div>
      <div aria-hidden="true" className="skeleton-panel">
        <span className="skeleton skeleton-line skeleton-w-45" />
        <span className="skeleton skeleton-input" style={{ marginTop: 10 }} />
      </div>
      <span className="sr-only-skeleton">Memuat data profil...</span>
    </div>
  )
}
