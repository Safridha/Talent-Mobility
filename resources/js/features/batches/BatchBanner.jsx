import { CalendarClock, CalendarDays, Hourglass, Lock } from 'lucide-react'
import { daysBetween, formatBatchDate, formatBatchRange } from './batchFormat'

const STEPS = ['Pendaftaran', 'Seleksi dan wawancara', 'Pengumuman']

function stepDates(batch) {
  if (!batch) return ['', '', '']
  return [
    formatBatchRange(batch.registration_start, batch.registration_end),
    formatBatchRange(batch.interview_start, batch.interview_end),
    batch.announcement_start ? formatBatchRange(batch.announcement_start, batch.announcement_end) : '',
  ]
}

function describe(data, isDivisionExcluded) {
  const { phase, batch, previous_batch: previous, next_batch: next, today } = data
  if (isDivisionExcluded && batch && (phase === 'registration' || phase === 'selection')) {
    return {
      tone: 'excluded',
      icon: Lock,
      step: phase === 'selection' ? 1 : 0,
      badge: 'Batch aktif - Dikecualikan',
      title: `${batch.name} sedang berlangsung`,
      summary: [
        { text: 'Divisi pada akun Anda dikecualikan dari batch ini.', accent: true },
        {
          text: phase === 'selection'
            ? 'Proses seleksi & wawancara sedang berjalan.'
            : `Periode pendaftaran berlangsung hingga ${formatBatchDate(batch.registration_end)}.`,
        },
      ],
    }
  }
  if (isDivisionExcluded && !batch && next) {
    return {
      tone: 'excluded',
      icon: Lock,
      step: previous ? 2 : -1,
      badge: 'Batch mendatang - Dikecualikan',
      title: `${next.name} belum dibuka`,
      summary: [
        { text: 'Divisi pada akun Anda dikecualikan dari batch mendatang ini.', accent: true },
        { text: `Dijadwalkan dibuka ${formatBatchDate(next.registration_start)}.` },
      ],
    }
  }
  if (phase === 'registration') {
    const daysLeft = daysBetween(today, batch.registration_end)
    return {
      tone: 'open',
      icon: CalendarDays,
      step: 0,
      badge: 'Pendaftaran dibuka',
      title: `${batch.name} sedang dibuka`,
      summary: [
        { text: batch.all_units ? 'Semua unit kerja dibuka untuk batch ini.' : 'Hanya unit kerja tertentu yang dibuka.' },
        { text: daysLeft === 0 ? 'Hari ini hari terakhir pendaftaran.' : `Sisa ${daysLeft} hari lagi untuk mendaftar.`, accent: true },
      ],
    }
  }
  if (phase === 'selection') {
    return {
      tone: 'selection',
      icon: Hourglass,
      step: 1,
      badge: 'Seleksi dan wawancara',
      title: `Pendaftaran ${batch.name} sudah berakhir`,
      summary: [
        { text: 'Proses seleksi dan wawancara sedang berlangsung.', accent: true },
        { text: 'Unit kerja masih dapat dilihat, tetapi sudah tidak menerima pendaftar.' },
      ],
    }
  }
  if (phase === 'waiting_announcement' || phase === 'announcement') {
    const published = phase === 'announcement'
    return {
      tone: 'selection',
      icon: CalendarClock,
      step: published ? 2 : 1,
      badge: published ? 'Masa pengumuman' : 'Menunggu pengumuman',
      title: `Pengumuman ${batch.name}`,
      summary: [
        { text: published ? `Konfirmasi pilihan unit di Lamaran Saya hingga ${formatBatchDate(batch.announcement_end)}.` : `Pengumuman dimulai ${formatBatchDate(batch.announcement_start)}.`, accent: true },
      ],
    }
  }
  if (previous) {
    return {
      tone: 'idle',
      icon: Lock,
      step: 2,
      badge: 'Selesai',
      title: 'Batch baru belum dibuka',
      summary: [
        { text: `${previous.name} telah selesai.` },
        next
          ? { text: `${next.name} dibuka ${formatBatchDate(next.registration_start)}.`, accent: true }
          : { text: 'Pantau halaman ini untuk jadwal berikutnya.' },
      ],
    }
  }
  return {
    tone: 'idle',
    icon: CalendarClock,
    step: -1,
    badge: 'Belum dibuka',
    title: 'Batch baru belum dibuka',
    summary: next
      ? [{ text: `${next.name} dijadwalkan dibuka ${formatBatchDate(next.registration_start)}.`, accent: true }]
      : [{ text: 'Pantau halaman ini untuk jadwal pendaftaran berikutnya.' }],
  }
}

/** Status banner for the recruitment batch, shown between the hero and the unit picker. */
export default function BatchBanner({ data, isDivisionExcluded = false }) {
  if (!data) return null
  const view = describe(data, isDivisionExcluded)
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
            <span className="batch-banner-step-label">{index === 2 && !dates[2] ? 'Selesai' : label}</span>
            {dates[index] ? <span className="batch-banner-step-date">{dates[index]}</span> : null}
          </li>
        ))}
      </ol>
      {view.summary.length > 0 && (
        <div className="batch-banner-summary">
          {view.summary.map(({ text, accent }, index) => (
            <span className={accent ? 'is-accent' : ''} key={text}>
              {index > 0 ? <span aria-hidden="true" className="batch-banner-sep"> - </span> : null}
              {text}
            </span>
          ))}
        </div>
      )}
    </section>
  )
}
