// Run against Vite with mocked APIs; never sends email or writes production data.
// PLAYWRIGHT_MODULE can point at an existing Playwright installation.
import assert from 'node:assert/strict'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome' })
const origin = process.env.BLAST_TEST_ORIGIN || 'http://127.0.0.1:5178'
const session = { role: 'admin', admin: { id: 1, name: 'Admin Uji', email: 'admin@example.test', admin_role: 'super_admin', permissions: [], must_change_password: false } }
const recipients = [{ id: 11, name: 'Pelamar Belum NIK', email: 'pelamar@example.test', employee_number: '0011', division: 'Divisi Teknik', department: 'Departemen Perencanaan', last_sent_at: null }, { id: 12, name: 'Pelamar Tanpa Email', email: '', division: null, department: null, last_sent_at: null }]
try {
  for (const [timezoneId, width] of [['Asia/Jakarta', 1280], ['Asia/Makassar', 390], ['Asia/Jayapura', 320]]) {
    const context = await browser.newContext({ timezoneId, viewport: { width, height: 900 } })
    await context.addInitScript((value) => localStorage.setItem('talent-mobility:admin-session', JSON.stringify(value)), session)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    let posted, saved, cancelled = false, configured = true
    let settings = { automation_enabled: false, statuses: ['interview'], subject: 'Pembaruan lamaran', message: 'Silakan ikuti petunjuk berikut.' }
    await page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url())
      const path = url.pathname.replace('/api', '')
      let data = {}
      if (path === '/session' || path === '/admin/session') data = session
      else if (path === '/theme') data = { theme: 'default', palette: 'blue' }
      else if (path === '/admin/organization') data = { divisions: [], departments: [], bureaus: [] }
      else if (path === '/admin/notifications') data = { data: [], unread_count: 0 }
      else if (path === '/admin/email-blast/settings') {
        if (route.request().method() === 'PUT') { saved = route.request().postDataJSON(); settings = saved; data = { message: 'Pengaturan disimpan.' } }
        else data = { settings, service: { configured, enabled: configured, from: 'Talent <test@example.test>', public_url: 'https://talent.example.test' } }
      } else if (path === '/admin/email-blast/recipients') data = { data: recipients, total: 2, page: 1, page_size: 50 }
      else if (path === '/admin/email-blast/campaigns') {
        posted = route.request().postDataJSON()
        assert.ok(route.request().headers()['idempotency-key'])
        data = { campaign_id: 'test-campaign', queued: 1, skipped: 0 }
      } else if (path === '/admin/email-blast/campaigns/test-campaign') { cancelled = true; data = { message: '1 email dibatalkan.' } }
      else if (path === '/admin/email-blast/history') data = { counts: { pending: posted && !cancelled ? 1 : 0 }, data: [], campaigns: posted ? [{ id: 'test-campaign', subject: posted.subject, audience: posted.audience, scheduled_at: '2099-12-31 03:30:00+00', total: 1, sent: 0, pending: cancelled ? 0 : 1 }] : [] }
      else if (path === '/account/avatar') return route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"No avatar"}' })
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) })
    })
    await page.goto(`${origin}/admin/blast-gmail`)
    await page.getByRole('heading', { name: 'Blast gmail', exact: true }).waitFor()
    const manager = page.locator('.blast-manager')
    assert.equal(await manager.getByLabel('Filter pendaftar').inputValue(), 'missing_nik')
    assert.equal(await page.getByRole('checkbox', { name: 'Pilih Pelamar Tanpa Email', exact: true }).isDisabled(), true)
    await page.getByRole('checkbox', { name: 'Pilih Pelamar Belum NIK', exact: true }).check()
    await manager.getByLabel('Subjek email', { exact: true }).fill('Pesan umum untuk {{nama}}')
    await manager.getByLabel('Isi pesan', { exact: true }).fill('Silakan periksa {{link_profil}}. Terima kasih.')
    assert.match(await page.locator('.blast-preview').innerText(), /https:\/\/talent.example.test\/akun\/profil/)
    await manager.getByLabel('Waktu pengiriman').selectOption('scheduled')
    await manager.getByLabel(/Tanggal dan jam/ ).fill('2099-12-31T10:30')
    await manager.getByRole('checkbox', { name: /Saya sudah memeriksa/ }).check()
    assert.match(await manager.getByRole('checkbox', { name: /Saya sudah memeriksa/ }).locator('..').innerText(), /10[.:]30 WIB/)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${timezoneId} horizontal page overflow`)
    if (process.env.BLAST_TEST_SCREENSHOT && width === 390) await page.screenshot({ path: process.env.BLAST_TEST_SCREENSHOT, fullPage: true })
    await manager.getByRole('button', { name: 'Jadwalkan blast', exact: true }).click()
    await page.getByText('1 email dijadwalkan.', { exact: true }).waitFor()
    assert.equal(posted.scheduled_at_wib, '2099-12-31T10:30', 'browser zone must not shift WIB')
    assert.deepEqual(posted.applicant_ids, [11])
    await manager.getByRole('button', { name: 'Batalkan antrean', exact: true }).click()
    await page.getByText('1 email dibatalkan.', { exact: true }).waitFor()
    assert.equal(cancelled, true)
    await manager.getByRole('button', { name: 'Otomatisasi', exact: true }).click()
    await manager.getByRole('checkbox', { name: 'Aktifkan email otomatis', exact: true }).check()
    await manager.getByLabel('Isi pesan', { exact: true }).fill('Selamat mengikuti wawancara.')
    await manager.getByRole('button', { name: 'Simpan otomatisasi', exact: true }).click()
    await page.getByText('Pengaturan disimpan.', { exact: true }).waitFor()
    assert.deepEqual(saved.statuses, ['interview']); assert.equal(saved.automation_enabled, true)
    assert.match(await page.locator('.blast-preview').innerText(), /Catatan untuk pelamar/)
    assert.doesNotMatch(await page.locator('.blast-preview').innerText(), /Admin Uji/)
    configured = false
    await page.reload()
    await page.getByText('Menunggu aktivasi Resend', { exact: true }).waitFor()
    assert.equal(await manager.getByRole('button', { name: 'Kirim blast', exact: true }).isDisabled(), true)
    assert.deepEqual(errors, [])
    console.log(`PASS ${timezoneId} ${width}px: selection, personalization, scheduled WIB, cancellation, automation, missing credentials, no overflow`)
    await context.close()
  }
} finally { await browser.close() }
