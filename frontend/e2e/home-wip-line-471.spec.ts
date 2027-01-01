import { test, expect } from './fixtures/test'
import { BOARD_LIST_ITEM } from './fixtures/board'
import { routeAuth } from './helpers'

// #471: the over-WIP line sits in the narrow name column on phones and in its own column from sm.
// It must stay inside that column, whole, at every width: never over the status column.

const stages = Array.from({ length: 12 }, (_, i) => ({ uid: `s${i}`, name: `Stage ${i}`, color: '#2563EB', card_count: 5, wip_limit: 4 }))
const BOARDS = [true, false].map((hard, i) => ({
  ...BOARD_LIST_ITEM,
  id: i + 1,
  uid: `wipboard${i}`,
  name: `Platform operations board ${i + 1}`,
  enforce_wip_hard: hard,
  stage_counts: stages,
  // A date from an earlier year is the widest "Updated" text, so the name column is at its narrowest.
  updated_at: '2025-11-12T00:00:00Z',
  last_activity_at: '2025-11-12T00:00:00Z',
}))
const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
const list = (results: unknown[]) => json({ count: results.length, next: null, previous: null, results })

test.beforeEach(async ({ page }) => {
  await routeAuth(page)
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (route) => route.fulfill(list(BOARDS)))
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (route) => route.fulfill(list([])))
  await page.route(/\/api\/v1\/boards\/attention-counts\/\?/, (route) =>
    route.fulfill(json({ computed_at: '2026-12-16T10:42:00Z', results: BOARDS.map((b) => ({ board: b.id, stale: 12, blocked: 3 })) })))
  await page.addInitScript(() => {
    localStorage.setItem('user:prefs:recent-boards:1', JSON.stringify([{ id: 1, name: 'Platform operations board 1' }]))
  })
})

for (const width of [320, 360, 390, 768, 1024, 1440]) {
  test(`the over-WIP line stays in its column at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/')
    const rows = page.getByRole('region', { name: 'All boards' }).getByRole('listitem')
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toContainText('12 stale')
    for (const row of await rows.all()) {
      const line = row.getByText(/12 columns over WIP limit/)
      await expect(line).toBeVisible()
      const updated = (await row.getByText(/^Updated /).boundingBox())!
      // The ink, not the box: text that spills out of a nowrap box does not widen it.
      const ink = await line.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1)
        return {
          left: Math.min(...rects.map((r) => r.left)),
          right: Math.max(...rects.map((r) => r.right)),
          bottom: Math.max(...rects.map((r) => r.bottom)),
        }
      })
      // The status column sits beside the name column, or on the line below it where the name would
      // drop under its minimum width (#2883). Which one depends on font metrics, so allow both.
      expect(ink.right <= updated.x + 0.5 || ink.bottom <= updated.y + 0.5).toBe(true)
      const box = (await row.boundingBox())!
      expect(ink.left).toBeGreaterThanOrEqual(box.x)
      expect(ink.right).toBeLessThanOrEqual(box.x + box.width)
    }
    const tile = page.getByRole('region', { name: 'Jump back in' }).getByRole('listitem')
    const spill = await tile.getByText(/12 columns over WIP limit/).evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return Math.max(...Array.from(range.getClientRects()).map((r) => r.right)) - el.closest('li')!.getBoundingClientRect().right
    })
    expect(spill).toBeLessThanOrEqual(0)
  })
}
