const formatter = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Jakarta',
})

// PostgreSQL timestamptz::text can include a space, microseconds, and an offset such as +00.
const postgresTimestamp = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d+)?([+-]\d{2})(?::(\d{2}))?$/

export function formatApplicationTime(value) {
  let date = value
  if (typeof value === 'string') {
    const timestamp = value.trim().replace(postgresTimestamp, (_, day, time, fraction = '.000', offset, minutes = '00') => (
      `${day}T${time}${fraction.slice(0, 4).padEnd(4, '0')}${offset}:${minutes}`
    ))
    date = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp) ? new Date(timestamp) : null
  }
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return 'Tanggal tidak tersedia'
  return `${formatter.format(date)} WIB`
}
