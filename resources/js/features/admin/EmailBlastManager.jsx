import { useId, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, CheckCircle2, Mail, RefreshCw, Send, Settings2, Users } from 'lucide-react'
import { apiRequest } from '../../api'
import { formatApplicationTime } from '../applications/applicationTime'
import './emailBlast.css'

const BASE = '/admin/email-blast'
const KEY = ['admin', 'email-blast']
const STATUS_OPTIONS = [['screening', 'Seleksi administrasi'], ['interview', 'Wawancara'], ['accepted', 'Diterima'], ['rejected', 'Tidak lolos']]
const DELIVERY_LABELS = { pending: 'Menunggu jadwal / antrean', sending: 'Sedang dikirim', sent: 'Diterima Resend', failed: 'Gagal', skipped: 'Dilewati / dibatalkan' }
const INITIAL_MESSAGE = 'Mohon lengkapi NIK Anda melalui menu Profil agar data pendaftaran Anda lengkap.\n\nBuka profil: {{link_profil}}\n\nTerima kasih atas perhatian dan kerja samanya.'
const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value || '')

function MessageFields({ subject, message, onChange }) {
  const id = useId()
  return <>
    <label>Subjek email<input required maxLength={200} value={subject} onChange={(e) => onChange({ subject: e.target.value })} /></label>
    <label htmlFor={`${id}-message`}>Isi pesan</label><textarea id={`${id}-message`} required rows={8} maxLength={10000} value={message} onChange={(e) => onChange({ message: e.target.value })} />
    <div className="blast-variables"><span>Sisipkan:</span>{['{{nama}}', '{{link_profil}}', '{{link_lamaran}}'].map((token) => <button key={token} type="button" onClick={() => onChange({ message: `${message}${message.endsWith(' ') || !message ? '' : ' '}${token}` })}>{token}</button>)}</div>
    <small>Nama penerima dan tautan diisi otomatis. Tulis URL lengkap (https://…) agar tautan dapat langsung dibuka.</small>
  </>
}

function Preview({ subject, message, name = 'Nama Pelamar', publicUrl, automation = false }) {
  const origin = publicUrl || window.location.origin
  const personalize = (text) => text.replaceAll('{{nama}}', name).replaceAll('{{link_profil}}', `${origin}/akun/profil`).replaceAll('{{link_lamaran}}', `${origin}/lamaran`)
  return <section className="blast-preview" aria-label="Pratinjau email">
    <span className="blast-eyebrow">PRATINJAU {automation ? 'CONTOH WAWANCARA' : 'PESAN'}</span>
    <h3>{personalize(subject) || 'Subjek email'}</h3>
    <div className="blast-email-text">Halo {name},{'\n\n'}{personalize(message)}{automation && '\n\nUnit tujuan: Divisi / Departemen tujuan\nPerubahan status: Seleksi administrasi → Wawancara\n\nCatatan untuk pelamar:\n[Catatan yang ditulis saat admin mengubah status]'}{'\n\n'}Buka akun Talent Mobility: {origin}/{automation ? 'lamaran' : 'akun/profil'}</div>
  </section>
}

export default function EmailBlastManager() {
  const client = useQueryClient()
  const [section, setSection] = useState('compose')
  const [audience, setAudience] = useState('missing_nik')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState({})
  const [draft, setDraft] = useState({ subject: 'Lengkapi data profil Talent Mobility Anda', message: INITIAL_MESSAGE })
  const [scheduleMode, setScheduleMode] = useState('now')
  const [schedule, setSchedule] = useState('')
  const [settingsDraft, setSettingsDraft] = useState(null)
  const [approvedPayload, setApprovedPayload] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const requestKey = useRef(null)
  const settingsQuery = useQuery({ queryKey: [...KEY, 'settings'], queryFn: () => apiRequest(`${BASE}/settings`) })
  const recipientsQuery = useQuery({ queryKey: [...KEY, 'recipients', audience, search, page], queryFn: () => apiRequest(`${BASE}/recipients?${new URLSearchParams({ audience, search, page: String(page) })}`), enabled: section === 'compose' })
  const historyQuery = useQuery({ queryKey: [...KEY, 'history'], queryFn: () => apiRequest(`${BASE}/history`), refetchInterval: section === 'history' ? 10000 : false })
  const service = settingsQuery.data?.service
  const settings = settingsDraft || settingsQuery.data?.settings
  const rows = recipientsQuery.data?.data || []
  const selectableRows = rows.filter((row) => validEmail(row.email))
  const selectedCount = Object.keys(selected).length
  const allVisibleSelected = selectableRows.length > 0 && selectableRows.every((row) => selected[row.id])
  const payload = { audience, applicant_ids: Object.keys(selected).map(Number).sort((a, b) => a - b), ...draft, scheduled_at_wib: scheduleMode === 'scheduled' ? schedule : null }
  const fingerprint = JSON.stringify(payload)
  const ready = service?.configured && service?.enabled
  const counts = historyQuery.data?.counts || {}
  const queryError = settingsQuery.error || (section === 'compose' ? recipientsQuery.error : section === 'history' ? historyQuery.error : null)
  function updateDraft(values) { setDraft((current) => ({ ...current, ...values })) }
  function updateSettings(values) { setSettingsDraft({ ...settings, ...values }) }
  function toggleRecipient(row) {
    setSelected((current) => {
      const next = { ...current }
      if (next[row.id]) delete next[row.id]
      else if (Object.keys(next).length < 500) next[row.id] = row
      return next
    })
  }
  async function action(work) {
    setBusy(true); setError(''); setNotice('')
    try { await work(); await client.invalidateQueries({ queryKey: KEY }) }
    catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }
  function send(event) {
    event.preventDefault()
    if (busy || approvedPayload !== fingerprint || !selectedCount || !ready) return
    if (requestKey.current?.fingerprint !== fingerprint) requestKey.current = { fingerprint, key: crypto.randomUUID() }
    action(async () => {
      const result = await apiRequest(`${BASE}/campaigns`, { method: 'POST', headers: { 'Idempotency-Key': requestKey.current.key }, body: fingerprint })
      setNotice(`${result.queued} email ${scheduleMode === 'scheduled' ? 'dijadwalkan' : 'masuk antrean'}.${result.skipped ? ` ${result.skipped} penerima dilewati karena tidak lagi memenuhi filter atau email tidak valid.` : ''}`)
      setSelected({}); setApprovedPayload(''); requestKey.current = null; setSection('history')
    })
  }
  return <section className="blast-manager" aria-labelledby="blast-title">
    <header className="blast-heading"><div className="blast-heading-icon"><Mail size={26} /></div><div><span className="blast-eyebrow">KOMUNIKASI PENDAFTAR</span><h2 id="blast-title">Blast gmail</h2><p>Pesan yang tepat, untuk penerima yang Anda pilih. Dikirim melalui Resend ke alamat email pendaftar.</p></div></header>
    <div className="blast-service"><span className={`blast-service-dot ${ready ? 'ready' : ''}`} /><div><strong>{ready ? 'Konfigurasi Resend tersedia' : 'Menunggu aktivasi Resend'}</strong><p>{ready ? `Pengirim: ${service.from}. Status pengiriman dapat dipantau di Riwayat.` : 'Siapkan pesan dan otomatisasi. Pengiriman tersedia setelah kredensial, alamat pengirim, dan aktivasi Resend diatur di server.'}</p></div></div>
    <nav className="blast-tabs" aria-label="Bagian Blast gmail">{[['compose', Send, 'Buat blast'], ['automation', Settings2, 'Otomatisasi'], ['history', CalendarClock, 'Jadwal & riwayat']].map(([value, Icon, label]) => <button type="button" key={value} aria-current={section === value ? 'page' : undefined} onClick={() => setSection(value)}><Icon size={17} />{label}</button>)}</nav>
    {(error || queryError) && <p className="admin-alert error" role="alert">{error || queryError.message}</p>}
    {notice && <p className="blast-notice" role="status"><CheckCircle2 size={18} />{notice}</p>}

    {section === 'compose' && <form onSubmit={send} className="blast-compose"><fieldset disabled={busy} className="blast-fieldset">
      <section className="blast-card"><div className="blast-section-heading"><h3><Users size={19} />1. Pilih penerima</h3><span>{selectedCount} dipilih / maks. 500</span></div>
        <div className="blast-grid"><label>Filter pendaftar<select value={audience} onChange={(e) => { setAudience(e.target.value); setSelected({}); setPage(1) }}><option value="missing_nik">Belum mengisi NIK</option><option value="all">Semua pendaftar aktif</option></select></label><label>Cari nama, NIP, atau email<input type="search" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} placeholder="Cari penerima…" /></label></div>
        <p className="blast-help">{audience === 'missing_nik' ? 'Hanya akun aktif yang belum mengisi NIK. Diperiksa kembali saat pengiriman.' : 'Semua akun pendaftar aktif. Pilih siapa saja yang perlu menerima pesan ini.'} Akun tanpa email tidak dapat dipilih.</p>
        <div className="blast-table-wrap" tabIndex={0} role="region" aria-label="Daftar calon penerima"><table className="blast-table"><thead><tr><th scope="col"><input type="checkbox" aria-label="Pilih semua penerima pada halaman ini" checked={allVisibleSelected} disabled={!selectableRows.length} onChange={() => setSelected((current) => { const next = { ...current }; for (const row of selectableRows) { if (allVisibleSelected) delete next[row.id]; else if (Object.keys(next).length < 500) next[row.id] = row } return next })} /></th><th scope="col">Pendaftar</th><th scope="col">Email</th><th scope="col">Unit asal</th><th scope="col">Blast terakhir</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><input type="checkbox" aria-label={`Pilih ${row.name}`} checked={!!selected[row.id]} disabled={!validEmail(row.email) || (!selected[row.id] && selectedCount >= 500)} onChange={() => toggleRecipient(row)} /></td><th scope="row">{row.name}<small>{row.employee_number || 'NIP belum diisi'}</small></th><td>{row.email || 'Belum ada email'}{row.email && !validEmail(row.email) && <small>Email tidak valid</small>}</td><td>{row.division || '—'}<small>{row.department}</small></td><td>{row.last_sent_at ? formatApplicationTime(row.last_sent_at) : 'Belum pernah'}</td></tr>)}</tbody></table>{recipientsQuery.isPending && <p className="blast-empty" role="status">Memuat penerima…</p>}{!recipientsQuery.isPending && !rows.length && <p className="blast-empty">Tidak ada pendaftar yang cocok dengan filter ini.</p>}</div>
        <div className="blast-pagination"><span>{recipientsQuery.data?.total || 0} pendaftar · Halaman {recipientsQuery.data?.page || page}</span><button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Sebelumnya</button><button type="button" disabled={!recipientsQuery.data || (recipientsQuery.data.page * 50 >= recipientsQuery.data.total)} onClick={() => setPage(page + 1)}>Berikutnya</button></div>
        {selectedCount > 0 && <details className="blast-selection"><summary>{selectedCount} penerima dipilih (termasuk halaman lain)</summary><ul>{Object.values(selected).map((row) => <li key={row.id}>{row.name} · {row.email}<button type="button" onClick={() => toggleRecipient(row)} aria-label={`Hapus ${row.name} dari pilihan`}>Hapus</button></li>)}</ul><button type="button" onClick={() => setSelected({})}>Kosongkan pilihan</button></details>}
      </section>
      <div className="blast-grid blast-editor-grid"><section className="blast-card"><h3>2. Tulis pesan</h3><MessageFields {...draft} onChange={updateDraft} /><small>Pesan bebas disesuaikan untuk kebutuhan lain; filter penerima tidak mengubah isi pesan.</small></section><Preview {...draft} name={Object.values(selected)[0]?.name} publicUrl={service?.public_url} /></div>
      <section className="blast-card"><h3>3. Atur pengiriman</h3><div className="blast-grid"><label>Waktu pengiriman<select value={scheduleMode} onChange={(e) => setScheduleMode(e.target.value)}><option value="now">Kirim sekarang</option><option value="scheduled">Jadwalkan sekali kirim</option></select></label>{scheduleMode === 'scheduled' && <label>Tanggal dan jam (WIB)<input type="datetime-local" required value={schedule} onChange={(e) => setSchedule(e.target.value)} /><small>Tetap WIB, termasuk jika perangkat Anda berada di WITA atau WIT.</small></label>}</div>
        <label className="blast-check"><input type="checkbox" checked={approvedPayload === fingerprint} onChange={(e) => setApprovedPayload(e.target.checked ? fingerprint : '')} />Saya sudah memeriksa isi pesan dan {selectedCount} penerima{scheduleMode === 'scheduled' && schedule ? ` untuk ${formatApplicationTime(`${schedule}:00+07:00`)}` : ''}.</label>
        <div className="blast-send-row"><p>Setiap penerima mendapat email tersendiri. Alamat penerima lain tidak dicantumkan.</p><button className="blast-primary" type="submit" disabled={!ready || !selectedCount || approvedPayload !== fingerprint || busy}><Send size={17} />{busy ? 'Memproses…' : scheduleMode === 'scheduled' ? 'Jadwalkan blast' : 'Kirim blast'}</button></div>
      </section>
    </fieldset></form>}

    {section === 'automation' && (settings ? <form onSubmit={(e) => { e.preventDefault(); action(async () => { const result = await apiRequest(`${BASE}/settings`, { method: 'PUT', body: JSON.stringify(settings) }); setNotice(result.message); setSettingsDraft(null) }) }}><fieldset disabled={busy} className="blast-fieldset"><section className="blast-card"><h3>Email perubahan status lamaran</h3><p className="blast-help">Berlaku untuk perubahan status baru setelah diaktifkan, termasuk perubahan oleh Kepala Divisi dan Kepala Departemen. Komentar tanpa perubahan status tidak memicu email.</p><label className="blast-check"><input type="checkbox" checked={settings.automation_enabled} onChange={(e) => updateSettings({ automation_enabled: e.target.checked })} />Aktifkan email otomatis</label><fieldset className="blast-statuses"><legend>Kirim saat status berubah menjadi</legend>{STATUS_OPTIONS.map(([value, label]) => <label className="blast-check" key={value}><input type="checkbox" checked={settings.statuses.includes(value)} onChange={(e) => updateSettings({ statuses: e.target.checked ? [...settings.statuses, value] : settings.statuses.filter((s) => s !== value) })} />{label}</label>)}</fieldset><p className="blast-help">Email Diterima / Tidak lolos menunggu masa pengumuman. Pesan antrean ditahan jika otomatisasi atau tahap terkait dinonaktifkan; status yang sudah berubah lagi akan dilewati.</p></section><div className="blast-grid blast-editor-grid"><section className="blast-card"><h3>Isi pesan otomatis</h3><MessageFields subject={settings.subject} message={settings.message} onChange={updateSettings} /><p className="blast-help">Unit tujuan, status sebelum → sesudah, dan catatan pada perubahan status selalu disertakan. Nama admin tidak dicantumkan.</p></section><Preview subject={settings.subject} message={settings.message} automation publicUrl={service?.public_url} /></div><button className="blast-primary" type="submit" disabled={busy || (settings.automation_enabled && !settings.statuses.length)}>{busy ? 'Menyimpan…' : 'Simpan otomatisasi'}</button></fieldset></form> : <p role="status">Memuat pengaturan…</p>)}

    {section === 'history' && <><div className="blast-stats">{[['pending', 'Antrean'], ['sent', 'Diterima Resend'], ['failed', 'Gagal'], ['skipped', 'Dilewati']].map(([key, label]) => <div key={key}><strong>{counts[key] || 0}</strong><span>{label}</span></div>)}</div><section className="blast-card"><div className="blast-section-heading"><h3>Jadwal & blast terbaru</h3><button type="button" disabled={busy} onClick={() => client.invalidateQueries({ queryKey: KEY })}><RefreshCw size={16} />Perbarui</button></div><p className="blast-help">Semua waktu menggunakan WIB. Pembatalan hanya berlaku untuk email yang masih menunggu antrean.</p><div className="blast-campaigns">{(historyQuery.data?.campaigns || []).map((campaign) => <article key={campaign.id}><div><strong>{campaign.subject}</strong><p>{campaign.scheduled_at ? formatApplicationTime(campaign.scheduled_at) : 'Kirim langsung'} · {campaign.audience === 'missing_nik' ? 'Belum mengisi NIK' : 'Pendaftar aktif'}</p><small>{campaign.total} penerima · {campaign.sent} diterima Resend · {campaign.pending} menunggu</small></div>{campaign.pending > 0 && <button type="button" disabled={busy} onClick={() => action(async () => { const result = await apiRequest(`${BASE}/campaigns/${campaign.id}`, { method: 'DELETE' }); setNotice(result.message) })}>Batalkan antrean</button>}</article>)}{!historyQuery.data?.campaigns?.length && <p>Belum ada blast dijadwalkan atau dikirim.</p>}</div></section><section className="blast-card"><h3>Riwayat per penerima</h3><p className="blast-help">Menampilkan 200 aktivitas terakhir. “Diterima Resend” berarti permintaan pengiriman berhasil diterima penyedia; status masuk inbox / bounce dapat diperiksa di dashboard Resend.</p><div className="blast-table-wrap" tabIndex={0} role="region" aria-label="Riwayat pengiriman email"><table className="blast-table"><thead><tr><th scope="col">Penerima</th><th scope="col">Pesan</th><th scope="col">Status</th><th scope="col">Waktu</th></tr></thead><tbody>{(historyQuery.data?.data || []).map((row) => <tr key={row.id}><th scope="row">{row.name}<small>{row.recipient || 'Tanpa email'}</small></th><td>{row.subject}<small>{row.kind === 'status' ? 'Otomatisasi status' : 'Blast manual'}</small></td><td><span className={`blast-delivery ${row.status}`}>{DELIVERY_LABELS[row.status] || row.status}</span>{row.last_error && <small>{row.last_error}</small>}</td><td>{formatApplicationTime(row.sent_at || row.created_at)}<small>{row.sent_at ? 'Diterima Resend' : 'Masuk antrean'}</small></td></tr>)}</tbody></table>{!historyQuery.data?.data?.length && <p className="blast-empty">Belum ada aktivitas pengiriman.</p>}</div></section></>}
  </section>
}
