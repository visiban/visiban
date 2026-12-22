import type { Locator } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'

// #3138: Home's My cards lists the signed-in user's open cards across boards. A row opens the
// card on its board; on a phone the rows are 44px targets and nothing runs off the screen.

const iso = (offset: number) => {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

const ROWS = Array.from({ length: 6 }, (_, i) => ({
  id: 100 + i,
  uid: `card${i}`,
  title: i === 0 ? 'Redraw the onboarding illustrations for the new signup flow on small screens' : `Card ${i}`,
  priority: 'medium',
  due_date: i === 0 ? iso(-2) : i === 1 ? iso(1) : null,
  is_stale: i === 2,
  is_blocked: i === 0,
  board: { id: 1, uid: 'board00001x', name: i % 2 ? 'Brand refresh and website relaunch' : 'Design System' },
  column: { id: 10 + i, name: 'In Review' },
}))

test.beforeEach(async ({ page }) => {
  await routeAuth(page)
  await page.route('**/api/v1/cards/mine/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: ROWS.length, results: ROWS }) }),
  )
})

const box = async (locator: Locator) => (await locator.boundingBox())!

test('a row opens the card on its board', async ({ page }) => {
  await page.goto('/')
  const section = page.getByRole('region', { name: 'My cards' })
  await expect(section.getByText('6 open')).toBeVisible()
  const first = section.getByRole('link', { name: /Redraw the onboarding/ })
  await expect(first).toHaveAttribute('href', '/boards/1?card=100')
  await expect(first.getByText('Blocked')).toBeVisible()
  await expect(first.getByText('Overdue')).toBeVisible()
  await routeBoard(page)
  await first.click()
  await page.waitForURL(/\/boards\/1\?card=100$/)
})

test.describe('touch at 390px', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('rows are 44px targets, capped at three, and fit the screen', async ({ page }) => {
    await page.goto('/')
    const section = page.getByRole('region', { name: 'My cards' })
    const rows = section.getByRole('link')
    await expect(rows).toHaveCount(3)
    for (let i = 0; i < 3; i++) {
      const b = await box(rows.nth(i))
      expect.soft(b.height, `row ${i} height`).toBeGreaterThanOrEqual(44)
      expect.soft(b.x + b.width, `row ${i} right edge`).toBeLessThanOrEqual(390)
    }
    const toggle = section.getByRole('button', { name: 'Show all 6' })
    expect((await box(toggle)).height).toBeGreaterThanOrEqual(44)
    // Nothing in the section is wider than the section itself (a long title or board name wraps).
    const overflow = await section.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
    await toggle.tap()
    await expect(rows).toHaveCount(6)
  })

  test('sits after Jump back in and before All boards', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('user:prefs:recent-boards:1', JSON.stringify([{ id: 1, name: 'Board' }]))
    })
    await page.goto('/')
    const mine = await box(page.getByRole('region', { name: 'My cards' }))
    expect(mine.y).toBeLessThan((await box(page.getByRole('region', { name: 'All boards' }))).y)
    const jump = page.getByRole('region', { name: 'Jump back in' })
    await expect(jump).toBeVisible()
    expect((await box(jump)).y).toBeLessThan(mine.y)
  })
})
