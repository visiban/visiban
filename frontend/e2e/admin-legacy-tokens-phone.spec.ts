import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_USER } from './fixtures/board'

// #3044 ux-review — Admin → Legacy tokens on a phone: Revoke and its Confirm / Cancel must be
// reachable without scrolling sideways. jsdom has no layout, so this measures in a real browser.

const ROWS = 12

const tokens = Array.from({ length: ROWS }, (_, i) => ({
  id: 100 + i,
  name: i === 3 ? 'a-very-long-token-name-with-no-spaces-that-keeps-going-and-going-on-and-on' : `ci-deploy-${i}`,
  prefix: `vbn_${String(i).padStart(4, '0')}`,
  owner: { id: 10 + i, username: `owner-with-a-long-name-${i}` },
  created_at: '2026-03-02T10:15:00Z',
  last_used_at: i % 2 ? null : '2026-12-10T08:01:12Z',
  expires_at: i % 3 ? null : '2027-01-05T12:00:00Z',
}))

async function openTab(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 })
  await routeAuth(page)
  await page.route('**/api/v1/auth/user/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_USER, is_site_admin: true }) }),
  )
  await page.route('**/api/v1/admin/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, offset: 0, page_size: 50, results: [] }) }),
  )
  await page.route('**/api/v1/admin/legacy-tokens/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: ROWS, offset: 0, page_size: 50, results: tokens }) }),
  )
  await page.goto('/admin?tab=legacy_tokens')
  await expect(page.getByTestId('legacy-token-card')).toHaveCount(ROWS)
}

async function expectInViewport(page: Page, locator: ReturnType<Page['getByRole']>, width: number) {
  await locator.scrollIntoViewIfNeeded()
  const box = (await locator.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(Math.round(box.x + box.width)).toBeLessThanOrEqual(width)
}

for (const width of [390, 320]) {
  test(`Legacy tokens at ${width}px: Revoke, Confirm and Cancel fit without sideways scroll (#3044)`, async ({ page }) => {
    await openTab(page, width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const revoke = page.getByRole('button', { name: 'Revoke token vbn_0003 owned by owner-with-a-long-name-3' })
    await expectInViewport(page, revoke, width)
    expect((await revoke.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await revoke.click()
    const group = page.getByRole('group', { name: 'Revoke token' })
    await expect(group).toBeVisible()
    await expectInViewport(page, group, width)
    await expectInViewport(page, group.getByRole('button', { name: 'Cancel' }), width)
    await expectInViewport(page, group.getByRole('button', { name: 'Revoke token' }), width)
    // The wrapper that holds the cards never scrolls sideways either.
    const well = page.getByTestId('legacy-token-card').first().locator('..')
    expect(await well.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
}
