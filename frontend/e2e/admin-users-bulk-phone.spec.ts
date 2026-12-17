import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_USER } from './fixtures/board'

// #3184/#3185 — Site admin → Users on a phone: the last sign-in line and the activity counts fit,
// the bulk bar docks to the bottom inside the viewport with 44px targets, the last row and the pager
// stay reachable above it, and the confirmation is a bottom sheet. jsdom has no layout.

const H = 844
const rows = Array.from({ length: 14 }, (_, i) => ({
  id: i + 2, username: `person${String(i).padStart(2, '0')}`, email: `person${i}@example.com`,
  display_name: `Person ${i} with a fairly long display name`, first_name: '', last_name: '', avatar_url: '',
  is_active: true, is_site_admin: false, can_access_all_content: false, is_superuser: false, must_change_password: false,
  has_completed_tour: true, date_joined: '2024-01-01T00:00:00Z',
  last_login: i % 3 === 0 ? null : new Date(Date.now() - i * 86_400_000).toISOString(), owned_boards: [],
}))

async function openUsers(page: Page, width: number) {
  await page.setViewportSize({ width, height: H })
  await routeAuth(page)
  await page.route('**/api/v1/auth/user/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_USER, is_site_admin: true }) }),
  )
  await page.route('**/api/v1/admin/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, offset: 0, page_size: 50, results: [] }) }),
  )
  await page.route('**/api/v1/admin/users/**', (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        count: rows.length, offset: 0, page_size: 50, results: rows,
        counts: { all: 14, active: 14, deactivated: 0, admins: 0, inactive: 5 },
        activity: { active_7d: 6, active_30d: 9, active_90d: 9, never_signed_in: 5 },
      }),
    }),
  )
  await page.goto('/admin?tab=users')
  await expect(page.getByRole('checkbox', { name: 'Select Person 13 with a fairly long display name' })).toBeVisible()
}

for (const width of [390, 320]) {
  test.describe(`Site admin Users bulk bar at ${width}px (#3185)`, () => {
    test('the page never scrolls sideways and the bar fits with 44px targets', async ({ page }) => {
      await openUsers(page, width)
      await expect(page.getByLabel('Sign-ins by active accounts')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.getByRole('checkbox', { name: 'Select all on this page' }).check()
      const bar = page.getByRole('region', { name: 'Bulk actions' })
      await expect(bar).toBeVisible()
      await expect(bar.getByText('14 selected')).toBeVisible()
      const box = (await bar.boundingBox())!
      expect(Math.round(box.x)).toBe(0)
      expect(Math.round(box.width)).toBe(width)
      expect(Math.round(box.y + box.height)).toBeLessThanOrEqual(H)
      for (const name of [/^Deactivate/, /^Reactivate/, /^Make admin/, /^Demote/, /Clear selection/]) {
        const b = bar.getByRole('button', { name })
        const bb = (await b.boundingBox())!
        expect(bb.height).toBeGreaterThanOrEqual(44)
        expect(bb.x).toBeGreaterThanOrEqual(0)
        expect(bb.x + bb.width).toBeLessThanOrEqual(width)
      }
    })

    test('the last row and the pager stay reachable above the bar', async ({ page }) => {
      await openUsers(page, width)
      await page.getByRole('checkbox', { name: 'Select all on this page' }).check()
      const barTop = (await page.getByRole('region', { name: 'Bulk actions' }).boundingBox())!.y
      const showing = page.getByText(/^Showing 1–14 of 14$/)
      await showing.scrollIntoViewIfNeeded()
      // Scroll the shell all the way down, then check nothing sits under the bar.
      await page.mouse.wheel(0, 5000)
      const last = page.getByRole('checkbox', { name: 'Select Person 13 with a fairly long display name' })
      const lastBox = (await last.boundingBox())!
      const showingBox = (await showing.boundingBox())!
      expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(barTop)
      expect(showingBox.y + showingBox.height).toBeLessThanOrEqual(barTop)
    })

    test('the confirmation opens as a bottom sheet inside the viewport', async ({ page }) => {
      await openUsers(page, width)
      await page.getByRole('checkbox', { name: 'Select all on this page' }).check()
      await page.getByRole('region', { name: 'Bulk actions' }).getByRole('button', { name: /^Deactivate/ }).click()
      const sheet = page.getByRole('dialog', { name: 'Deactivate 14 accounts?' })
      await expect(sheet).toBeVisible()
      const box = (await sheet.boundingBox())!
      expect(Math.round(box.width)).toBe(width)
      expect(Math.round(box.y + box.height)).toBeLessThanOrEqual(H)
      await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
    })
  })
}
