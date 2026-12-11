export function applicationUnitLabel(application) {
  return [application.division, application.department, application.unit].filter(Boolean).join(' / ') || application.job_title
}

export function groupApplicationBatches(applications) {
  const batches = new Map()
  for (const application of applications) {
    if (!batches.has(application.batch_id)) {
      batches.set(application.batch_id, {
        id: application.batch_id,
        name: application.batch_name || 'Riwayat lamaran',
        start: application.announcement_start,
        end: application.announcement_end,
        applications: [],
        accepted: [],
        chosen: null,
      })
    }
    const batch = batches.get(application.batch_id)
    batch.applications.push(application)
    if (application.status === 'accepted') batch.accepted.push(application)
    if (application.chosen_at) batch.chosen = application
  }
  return batches
}
