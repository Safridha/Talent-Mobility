import { CalendarClock, CalendarDays, Hourglass, Lock } from 'lucide-react'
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
      stepInfo: {
        0: [
          { text: batch.all_units ? 'Semua unit kerja dibuka untuk batch ini.' : 'Hanya unit kerja tertentu yang dibuka.' },
          { text: daysLeft === 0 ? 'Hari ini hari terakhir pendaftaran.' : `Sisa ${daysLeft} hari lagi untuk mendaftar.`, accent: true },
        ],
      },
      emptyNote: '',
    }
  }
  if (phase === 'selection') {
    return {
      tone: 'selection',
      icon: Hourglass,
      step: 1,
      badge: 'Seleksi dan wawancara',
      title: `Pendaftaran ${batch.name} sudah berakhir`,
      stepInfo: {
        1: [
          { text: 'Proses seleksi & wawancara sedang berlangsung.', accent: true },
          { text: 'Unit kerja tetap dapat dilihat, tetapi belum dapat dilamar.' },
        ],
      },
      emptyNote: '',
    }
  }
  if (previous) {
    return {
      tone: 'idle',
      icon: Lock,
      step: 2,
      badge: 'Selesai',
      title: 'Batch baru belum dibuka',
      stepInfo: {
        2: [
          { text: `${previous.name} telah selesai.` },
          next
            ? { text: `${next.name} dibuka ${formatBatchDate(next.registration_start)}.`, accent: true }
            : { text: 'Pantau halaman ini untuk jadwal berikutnya.' },
        ],
      },
      emptyNote: '',
    }
  }
  return {
    tone: 'idle',
    icon: CalendarClock,
    step: -1,
    badge: 'Belum dibuka',
    title: 'Batch baru belum dibuka',
    stepInfo: next
      ? { 0: [{ text: `${next.name} dijadwalkan dibuka ${formatBatchDate(next.registration_start)}.`, accent: true }] }
      : {},
    emptyNote: next ? '' : 'Pantau halaman ini untuk jadwal pendaftaran berikutnya.',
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
        {STEPS.map((label, index) => {
          const info = view.stepInfo[index]
          return (
            <li className={index < view.step ? 'is-done' : index === view.step ? 'is-current' : ''} key={label}>
              <span aria-hidden="true" className="batch-banner-dot" />
              <span>{label}</span>
              {dates[index] ? <span className="batch-banner-step-date">{dates[index]}</span> : null}
              {info ? (
                <div className="batch-banner-step-info">
                  {info.map(({ text, accent }) => (
                    <span className={accent ? 'is-accent' : ''} key={text}>{text}</span>
                  ))}
                </div>
              ) : null}
            </li>
          )
        })}
      </ol>
      {view.emptyNote ? <p className="batch-banner-empty">{view.emptyNote}</p> : null}
    </section>
  )
}
