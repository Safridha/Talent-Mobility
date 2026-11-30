import { Building2, CalendarClock, CalendarDays, Clock, Hourglass, Lock } from 'lucide-react'
import { daysBetween, formatBatchDate, formatBatchRange } from './batchFormat'

const STEPS = ['Pendaftaran', 'Seleksi dan wawancara', 'Selesai']

function stepDates(batch) {
  if (!batch) return ['', '', '']
  return [
    formatBatchRange(batch.registration_start, batch.registration_end),
    formatBatchRange(batch.interview_start, batch.interview_end),
    formatBatchDate(batch.interview_end),
  ]
}

function describe(data) {
  const { phase, batch, previous_batch: previous, next_batch: next, today } = data
  if (phase === 'registration') {
    const daysLeft = daysBetween(today, batch.registration_end)
    return {
      tone: 'open',
      icon: CalendarDays,
      step: 0,
      badge: 'Pendaftaran dibuka',
      title: `${batch.name} sedang dibuka`,
      summary: `Pendaftaran aktif pada ${formatBatchRange(batch.registration_start, batch.registration_end)}.`,
      meta: [
        {
          icon: Building2,
          text: batch.all_units ? 'Semua unit kerja dibuka untuk batch ini' : 'Hanya unit kerja tertentu yang dibuka',
        },
        {
          icon: Clock,
          text: daysLeft === 0 ? 'Hari terakhir pendaftaran' : `Sisa ${daysLeft} hari lagi untuk mendaftar`,
          accent: true,
        },
      ],
      notes: [],
    }
  }
  if (phase === 'selection') {
    return {
      tone: 'selection',
      icon: Hourglass,
      step: 1,
      badge: 'Seleksi dan wawancara',
      title: `Pendaftaran ${batch.name} sudah berakhir`,
      summary: `Sedang berlangsung proses seleksi & wawancara pada ${formatBatchRange(batch.interview_start, batch.interview_end)}.`,
      meta: [],
      notes: ['Unit kerja batch sebelumnya tetap dapat dilihat, tetapi belum dapat dilamar.'],
    }
  }
  const idleLines = [
    previous ? `${previous.name} telah selesai pada ${formatBatchDate(previous.interview_end)}.` : null,
    next
      ? `${next.name} dijadwalkan dibuka pada ${formatBatchDate(next.registration_start)}.`
      : 'Pantau halaman ini untuk jadwal pendaftaran berikutnya.',
    'Unit kerja batch sebelumnya tetap dapat dilihat, tetapi belum dapat dilamar.',
  ].filter(Boolean)
  return {
    tone: 'idle',
    icon: previous ? Lock : CalendarClock,
    step: previous ? 2 : -1,
    badge: previous ? 'Selesai' : 'Belum dibuka',
    title: 'Batch baru belum dibuka',
    summary: idleLines[0],
    meta: [],
    notes: idleLines.slice(1),
  }
}

/** Status banner for the recruitment batch, shown between the hero and the unit picker. */
export default function BatchBanner({ data }) {
  if (!data) return null
  const view = describe(data)
  const dates = stepDates(data.batch ?? data.previous_batch ?? data.next_batch)
  const Icon = view.icon
  return (
    <section aria-label="Status batch pendaftaran" className={`batch-banner is-${view.tone}`} role="status">
      <div className="batch-banner-head">
        <span aria-hidden="true" className="batch-banner-icon"><Icon size={20} /></span>
        <h2>{view.title}</h2>
        <span className="batch-banner-badge">{view.badge}</span>
      </div>
      <ol aria-label="Tahapan batch" className="batch-banner-steps">
        {STEPS.map((label, index) => (
          <li className={index < view.step ? 'is-done' : index === view.step ? 'is-current' : ''} key={label}>
            <span aria-hidden="true" className="batch-banner-dot" />
            <span>{label}</span>
            {dates[index] ? <span className="batch-banner-step-date">{dates[index]}</span> : null}
          </li>
        ))}
      </ol>
      <div className="batch-banner-footer">
        <div className="batch-banner-copy">
          <p className="batch-banner-summary">{view.summary}</p>
          {view.notes.map((note) => <p className="batch-banner-note" key={note}>{note}</p>)}
        </div>
        {view.meta.length > 0 ? (
          <div className="batch-banner-meta">
            {view.meta.map(({ icon: MetaIcon, text, accent }) => (
              <span className={`batch-banner-chip${accent ? ' is-accent' : ''}`} key={text}>
                <MetaIcon aria-hidden="true" size={14} />
                <span>{text}</span>
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  )
}
