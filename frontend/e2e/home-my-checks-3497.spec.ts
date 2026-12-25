import type { Locator } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'

// #3497: Home's My checks lists the open checks the signed-in user owns, on anyone's card. A row
// opens the card on its board; long unbroken names wrap at every width.

const LONG = (seed: string) => seed.repeat(60).slice(0, 60)

const ROWS = Array.from({ length: 6 }, (_, i) => ({
  field: { id: 20 + i, name: i === 0 ? LONG('Security') : `Check ${i}` },
  value: i === 0 ? LONG('InReview') : i === 1 ? null : 'In review',
  next_action: i === 0 ? LONG('Chase') : '',
  target_date: i === 0 ? '2020-01-02' : i === 1 ? '2099-01-02' : null,
  card: { id: 100 + i, uid: `card${i}`, title: i === 0 ? LONG('Importer') : `Card ${i}` },
  board: { id: 1, uid: 'board00001x', name: i === 0 ? LONG('Website') : 'Design System' },
  column: { id: 10 + i, name: i === 0 ? LONG('Column') : 'In Review' },
}))

test.beforeEach(async ({ page }) => {
  await routeAuth(page)
  await page.route('**/api/v1/cards/dimension-plans/mine/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: ROWS.length, results: ROWS }) }),
  )
})

const box = async (locator: Locator) => (await locator.boundingBox())!

test('a row opens the card on its board', async ({ page }) => {
  await page.goto('/')
  const section = page.getByRole('region', { name: 'My checks' })
  await expect(section.getByText('6 open')).toBeVisible()
  const second = section.getByRole('link', { name: /^Check 1/ })
  await expect(second).toContainText('Not set')
  await expect(second).toHaveAttribute('href', '/boards/1?card=101')
  await routeBoard(page)
  await second.click()
  await page.waitForURL(/\/boards\/1\?card=101$/)
})

test('is not shown when you own no open checks', async ({ page }) => {
  await page.route('**/api/v1/cards/dimension-plans/mine/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, results: [] }) }),
  )
  const loaded = page.waitForResponse('**/api/v1/cards/dimension-plans/mine/')
  await page.goto('/')
  await loaded
  await expect(page.getByRole('region', { name: 'My cards' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'My checks' })).toHaveCount(0)
})

for (const width of [1280, 768, 390, 320]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width < 1024 })

    test('rows are 44px targets, wrap long names and follow My cards', async ({ page }) => {
      await page.goto('/')
      const section = page.getByRole('region', { name: 'My checks' })
      const rows = section.getByRole('link')
      await expect(rows).toHaveCount(width < 1024 ? 3 : 5)
      await expect(rows.first().getByText('Target passed')).toBeVisible()
      const frame = await box(section)
      expect(frame.x + frame.width).toBeLessThanOrEqual(width)
      for (let i = 0; i < 3; i++) {
        expect.soft((await box(rows.nth(i))).height, `row ${i} height`).toBeGreaterThanOrEqual(44)
      }
      // The section clips (overflow-hidden), so a name that did not wrap would be cut off, not
      // scroll: measure every text box against the section's own edge.
      const spill = await section.evaluate((el) => {
        const edge = el.getBoundingClientRect()
        return Array.from(el.querySelectorAll('a span:not(.sr-only)'))
          .filter((s) => { const r = s.getBoundingClientRect(); return r.right > edge.right || r.left < edge.left })
          .map((s) => s.textContent)
      })
      expect(spill).toEqual([])
      expect(await section.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)

      const cards = await box(page.getByRole('region', { name: 'My cards' }))
      expect(frame.y).toBeGreaterThanOrEqual(cards.y + cards.height)
      expect(frame.y).toBeLessThan((await box(page.getByRole('region', { name: 'All boards' }))).y)
      if (width < 1024) {
        await section.getByRole('button', { name: 'Show all 6' }).tap()
        await expect(rows).toHaveCount(6)
      }
    })
  })
}
