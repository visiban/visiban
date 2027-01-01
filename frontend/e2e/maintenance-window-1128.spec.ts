import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_USER, SITE_CONFIG } from './fixtures/board'

// #1128: the scheduled maintenance announcement and the admin Schedule block, measured in a real
// browser because jsdom has no layout (wrapping, 44px targets, sideways overflow).

const HOUR = 3_600_000
const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString()

async function openGeneral(page: Page, width: number, startsInHours: number) {
  const starts_at = inHours(startsInHours)
  // Always on another day, so the sentence has its longest form.
  const expected_end_at = inHours(startsInHours + 30)
  await page.setViewportSize({ width, height: 844 })
  await routeAuth(page)
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ json: { ...BOARD_USER, is_site_admin: true } }))
  await page.route('**/api/v1/auth/site-config/', (route) =>
    route.fulfill({ json: { ...SITE_CONFIG, maintenance_window: { starts_at, expected_end_at } } }))
  await page.route('**/api/v1/admin/**', (route) =>
    route.fulfill({ json: { count: 0, offset: 0, page_size: 50, results: [] } }))
  await page.route('**/api/v1/admin/settings/', (route) =>
    route.fulfill({
      json: {
        registration_mode: 'open', uploads_enabled: true, maintenance_mode: false, maintenance_message: '',
        maintenance_scheduled_start_at: starts_at, maintenance_expected_end_at: expected_end_at,
        pat_max_lifetime_days: null, pat_default_lifetime_days: null, docs_base_url: null,
        require_email_confirmation: false, email_confirmation_mode: 'optional', email_confirmation_source: 'stored',
      },
    }))
  await page.route('**/api/v1/admin/settings/email-confirmation/', (route) =>
    route.fulfill({
      json: {
        own_email_confirmed: true, mail_available: true, link_requested: false, unconfirmed_active_users: 0,
        unconfirmed_site_admins: 0, active_users_without_email: 0, blocked_reason: null,
      },
    }))
  await page.goto('/admin?tab=general')
  await expect(page.getByTestId('maintenance-schedule')).toBeVisible()
}

for (const width of [1280, 768, 390, 320]) {
  test(`the announcement wraps and the Schedule block fits at ${width}px`, async ({ page }, testInfo) => {
    await openGeneral(page, width, 48)
    const banner = page.getByTestId('maintenance-scheduled-banner')
    await expect(banner).toContainText('Changes will be paused until about')
    expect(await banner.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const dismiss = page.getByRole('button', { name: 'Dismiss maintenance notice' })
    const box = (await dismiss.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    if (width < 640) {
      expect(box.width).toBeGreaterThanOrEqual(44)
      expect(box.height).toBeGreaterThanOrEqual(44)
    }

    const block = page.getByTestId('maintenance-schedule')
    await block.scrollIntoViewIfNeeded()
    expect(await block.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    for (const label of ['Start date', 'Start time', 'Expected end date', 'Expected end time']) {
      const input = page.getByLabel(label, { exact: true })
      const b = (await input.boundingBox())!
      expect(b.x + b.width).toBeLessThanOrEqual(width)
      // Narrower than this, the native picker icon covers the end of a full date.
      if (label.endsWith('date')) expect(b.width).toBeGreaterThanOrEqual(135)
      if (width < 640) expect(b.height).toBeGreaterThanOrEqual(44)
    }
    await testInfo.attach(`maintenance-${width}`, { body: await page.screenshot(), contentType: 'image/png' })
  })
}

test('dismissing by keyboard moves focus to the main landmark', async ({ page }) => {
  await openGeneral(page, 1280, 48)
  await page.getByRole('button', { name: 'Dismiss maintenance notice' }).press('Enter')
  await expect(page.getByTestId('maintenance-scheduled-banner')).toHaveCount(0)
  await expect(page.locator('#main-content')).toBeFocused()
})

test('the announcement cannot be dismissed in the final hour', async ({ page }) => {
  await openGeneral(page, 390, 0.5)
  await expect(page.getByTestId('maintenance-scheduled-banner')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Dismiss maintenance notice' })).toHaveCount(0)
})
