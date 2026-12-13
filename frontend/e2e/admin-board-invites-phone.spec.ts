import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_USER } from './fixtures/board'

// #3072 — Admin → Board invites on a phone: Revoke and its Confirm / Cancel must be
// reachable without scrolling sideways. jsdom has no layout, so this measures in a real browser.

const ROWS = 12

const invites = Array.from({ length: ROWS }, (_, i) => ({
  id: 100 + i,
  board_id: 10 + i,
  board_name: i === 3 ? 'a-very-long-board-name-with-no-spaces-that-keeps-going-and-going-on-and-on' : `Launch plan ${i}`,
  role: 'member',
  delivery: i % 2 ? 'email' : 'link',
  status: 'pending',
  prefix: `vbnb_${String(i).padStart(4, '0')}`,
  expires_at: '2027-01-05T12:00:00Z',
  created_at: '2026-12-01T12:00:00Z',
  created_by_username: `owner-with-a-long-name-${i}`,
  single_use: false,
  use_count: 0,
  can_register: i % 3 !== 0,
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
  await page.route('**/api/v1/admin/board-invite-links/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: ROWS, offset: 0, page_size: 50, results: invites }) }),
  )
  await page.goto('/admin?tab=board_invites')
  await expect(page.getByTestId('board-invite-card')).toHaveCount(ROWS)
}

async function expectInViewport(page: Page, locator: ReturnType<Page['getByRole']>, width: number) {
  await locator.scrollIntoViewIfNeeded()
  const box = (await locator.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(Math.round(box.x + box.width)).toBeLessThanOrEqual(width)
}

for (const width of [390, 320]) {
  test(`Board invites at ${width}px: Revoke, Confirm and Cancel fit without sideways scroll (#3072)`, async ({ page }) => {
    await openTab(page, width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const revoke = page.getByRole('button', { name: 'Revoke invite vbnb_0003 for a-very-long-board-name-with-no-spaces-that-keeps-going-and-going-on-and-on' })
    await expectInViewport(page, revoke, width)
    expect((await revoke.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await revoke.click()
    const group = page.getByRole('group', { name: 'Revoke invite' })
    await expect(group).toBeVisible()
    await expectInViewport(page, group, width)
    await expectInViewport(page, group.getByRole('button', { name: 'Cancel' }), width)
    await expectInViewport(page, group.getByRole('button', { name: 'Revoke invite' }), width)
    // The wrapper that holds the cards never scrolls sideways either.
    const well = page.getByTestId('board-invite-card').first().locator('..')
    expect(await well.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
}
