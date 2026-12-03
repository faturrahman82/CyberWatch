import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

const evidenceDir = resolve(process.cwd(), '..', 'evidence', 'browser')
const email = 'browser-admin@cyberwatch.invalid'
const password = 'Browser-Test-Only-Password-734!'

test('login, 16 layar, dan detail aset serta insiden', async ({ page }) => {
  mkdirSync(evidenceDir, { recursive: true })
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'Masuk ke akun' })).toBeVisible()
  await page.screenshot({ path: resolve(evidenceDir, '01-masuk.png'), fullPage: true })
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Kata sandi').fill(password)
  await page.getByRole('button', { name: 'Masuk' }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible()
  await expect(page.locator('.nav-link small')).toHaveCount(0)
  await expect(page.getByText('Data HMPS dan Proxmox tidak dicampur ke lingkungan Demo · Data ilustratif.', { exact: true })).toBeVisible()
  await expect(page.locator('.panel').first()).toHaveCSS('animation-name', 'card-enter')
  const refresh = page.getByRole('button', { name: 'Perbarui' })
  await refresh.hover()
  await page.waitForTimeout(180)
  const hoverTransform = await refresh.evaluate((element) => getComputedStyle(element).transform)
  expect(hoverTransform).not.toBe('none')
  const refreshBox = await refresh.boundingBox()
  if (!refreshBox) throw new Error('Tombol perbarui tidak memiliki kotak interaksi.')
  await page.mouse.move(refreshBox.x + refreshBox.width / 2, refreshBox.y + refreshBox.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(25)
  const activeTransform = await refresh.evaluate((element) => getComputedStyle(element).transform)
  await page.mouse.up()
  expect(activeTransform).not.toBe('none')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const reducedMotionDuration = await page.locator('.panel').first().evaluate((element) => {
    const duration = getComputedStyle(element).animationDuration
    return duration.endsWith('ms') ? Number.parseFloat(duration) : Number.parseFloat(duration) * 1000
  })
  expect(reducedMotionDuration).toBeLessThan(1)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(page.locator('.source-note')).toContainText('Demo ·')
  await expect(page.locator('.source-note')).toContainText('E2E Terisolasi')
  await expect(page.locator('.source-note')).toContainText('Data ilustratif')
  await expect(page.locator('.kpi-card').first().locator('strong')).toHaveText('1')
  await expect(page.locator('.chart-wrap .recharts-dot')).toHaveCount(3)
  await expect(page.locator('.loading-ring')).toHaveCount(0)
  await expect(page.locator('.state-error')).toHaveCount(0)
  await page.screenshot({ path: resolve(evidenceDir, '02-ringkasan.png'), fullPage: true })

  const screens = [
    { path: '/monitoring', title: 'Monitoring Infrastruktur', number: '03' },
    { path: '/assets', title: 'Daftar Aset + Detail Server', number: '04' },
    { path: '/security', title: 'Monitoring Keamanan', number: '05' },
    { path: '/alerts', title: 'Alert', number: '06' },
    { path: '/incidents', title: 'Manajemen Insiden', number: '07' },
    { path: '/backups', title: 'Cadangan', number: '09' },
    { path: '/recovery', title: 'Uji Pemulihan', number: '10' },
    { path: '/reports', title: 'Laporan & Analitik', number: '11' },
    { path: '/users', title: 'Pengguna', number: '12' },
    { path: '/audit', title: 'Audit Log', number: '13' },
    { path: '/settings', title: 'Pengaturan Umum', number: '14' },
    { path: '/rules', title: 'Aturan Deteksi', number: '15' },
    { path: '/topology', title: 'Topologi Infrastruktur', number: '16' },
  ]
  let incidentDetailPath = ''

  for (const screen of screens) {
    const topologyResponse = screen.number === '16'
      ? page.waitForResponse((candidate) => new URL(candidate.url()).pathname === '/api/v1/topology')
      : undefined
    await page.locator(`.main-nav a[href="${screen.path}"]`).click()
    if (topologyResponse) {
      await topologyResponse
    }
    await expect(page).toHaveURL(new RegExp(`${screen.path}$`))
    await expect(page.getByRole('heading', { level: 1, name: screen.title, exact: true })).toBeVisible()
    await expect(page.locator('.loading-ring')).toHaveCount(0)
    await expect(page.locator('.state-error')).toHaveCount(0)
    if (screen.number === '16') await expect(page.getByText('PRATINJAU P2', { exact: true })).toBeVisible()
    if (screen.number === '16') await expect(page.getByText('Browser E2E Server', { exact: true })).toBeVisible()
    await page.screenshot({ path: resolve(evidenceDir, `${screen.number}-${screen.path.slice(1)}.png`), fullPage: true })

    if (screen.number === '04') {
      await page.getByRole('button', { name: 'Browser E2E Server' }).click()
      await expect(page.getByText('Agent terdaftar')).toBeVisible()
      await expect(page.locator('.loading-ring')).toHaveCount(0)
      await page.screenshot({ path: resolve(evidenceDir, '04b-detail-server.png'), fullPage: true })
      await page.getByRole('button', { name: 'Tutup detail' }).click()
    }

    if (screen.number === '07') {
      await page.getByRole('button', { name: 'Laporkan insiden' }).click()
      const incidentForm = page.locator('form.form-panel').filter({ has: page.getByRole('heading', { name: 'Insiden baru' }) })
      await incidentForm.locator('input[name="title"]').fill('Insiden pemeriksaan browser')
      await incidentForm.locator('select[name="category"]').selectOption('security')
      await incidentForm.locator('select[name="severity"]').selectOption('high')
      await incidentForm.locator('input[name="reason"]').fill('Insiden dibuat untuk verifikasi alur browser.')
      const createResponse = page.waitForResponse((candidate) => candidate.url().endsWith('/api/v1/incidents') && candidate.status() === 201)
      const incidentDetailResponse = page.waitForResponse((candidate) => candidate.url().includes('/api/v1/incidents/') && candidate.status() === 200)
      await incidentForm.getByRole('button', { name: 'Simpan insiden' }).click()
      await createResponse
      await expect(page).toHaveURL(/\/incidents\/[A-Z0-9]+$/)
      incidentDetailPath = new URL(page.url()).pathname
      await incidentDetailResponse
      await expect(page.getByRole('heading', { level: 1, name: 'Detail Insiden' })).toBeVisible()
      await expect(page.getByText('Insiden pemeriksaan browser')).toBeVisible()
      await expect(page.getByText('HALAMAN 08', { exact: false })).toBeVisible()
      await expect(page.locator('.loading-ring')).toHaveCount(0)
      await page.screenshot({ path: resolve(evidenceDir, '08-detail-insiden.png'), fullPage: true })
      await page.getByRole('link', { name: 'Semua insiden' }).click()
      await expect(page).toHaveURL(/\/incidents$/)
    }
  }

  // A 640 CSS-pixel layout viewport approximates desktop content at 200% zoom.
  await page.setViewportSize({ width: 640, height: 900 })
  const zoomRoutes = [
    { path: '/dashboard', title: 'Dashboard' },
    ...screens.map(({ path, title }) => ({ path, title })),
    { path: incidentDetailPath, title: 'Detail Insiden' },
  ]
  for (const screen of zoomRoutes) {
    await page.goto(screen.path)
    await expect(page.getByRole('heading', { level: 1, name: screen.title, exact: true })).toBeVisible()
    await expect(page.locator('.loading-ring')).toHaveCount(0)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
    expect(overflow, `layout setara zoom 200% tidak boleh meluber pada ${screen.path}`).toBe(false)
  }
  const dashboardResponseTimes: number[] = []
  const recordDashboardResponse = (response: import('@playwright/test').Response) => {
    if (new URL(response.url()).pathname === '/api/v1/monitoring/traffic') dashboardResponseTimes.push(Date.now())
  }
  page.on('response', recordDashboardResponse)
  await page.goto('/dashboard')
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard', exact: true })).toBeVisible()
  await expect.poll(() => dashboardResponseTimes.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
  const refreshIntervalMs = dashboardResponseTimes[1]! - dashboardResponseTimes[0]!
  expect(refreshIntervalMs, 'grafik harus mengambil data ulang sekitar tiap 5 detik').toBeGreaterThanOrEqual(4_000)
  expect(refreshIntervalMs, 'grafik tidak boleh berhenti memperbarui data').toBeLessThan(10_000)
  page.off('response', recordDashboardResponse)
  await page.screenshot({ path: resolve(evidenceDir, '20-ringkasan-zoom-200.png'), fullPage: true })

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
  expect(overflow, 'halaman desktop tidak boleh meluber horizontal').toBe(false)
  expect(pageErrors).toEqual([])
})

test('keyboard dan reflow sampai 320 CSS px', async ({ page }) => {
  mkdirSync(evidenceDir, { recursive: true })
  await page.setViewportSize({ width: 640, height: 900 })
  await page.goto('/login')
  const loginOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
  expect(loginOverflow, 'halaman masuk tidak boleh meluber pada layout setara zoom 200%').toBe(false)
  await page.keyboard.press('Tab')
  await expect(page.locator(':focus')).toHaveAttribute('id', 'login-email')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Kata sandi').fill(password)
  await page.getByRole('button', { name: 'Masuk' }).click()
  await expect(page).toHaveURL(/\/dashboard$/)

  for (const viewport of [{ width: 1280, height: 720 }, { width: 768, height: 1024 }, { width: 640, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 720 }]) {
    await page.setViewportSize(viewport)
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
    expect(overflow, `halaman tidak boleh meluber pada ${viewport.width}px`).toBe(false)
    if (viewport.width <= 620) {
      const reservedArea = await page.evaluate(() => Math.abs(document.querySelector('.workspace')!.getBoundingClientRect().bottom - document.querySelector('.sidebar')!.getBoundingClientRect().top))
      expect(reservedArea, `navigasi tidak boleh menutupi halaman pada ${viewport.width}px`).toBeLessThanOrEqual(1)
      await expect(page.locator('.nav-link span').filter({ hasText: 'Monitoring Infrastruktur' })).toBeVisible()
    }
  }

  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: resolve(evidenceDir, '17-ringkasan-mobile-390.png'), fullPage: true })
  await page.goto('/alerts')
  await expect(page.getByRole('heading', { level: 1, name: 'Alert' })).toBeVisible()
  const alertOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
  expect(alertOverflow, 'halaman alert tidak boleh meluber pada 390px').toBe(false)
})
