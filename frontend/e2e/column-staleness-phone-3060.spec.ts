import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO } from './fixtures/board'

// #3060 (audit G14): in the phone column actions row the drawn 24px staleness pill must sit on its neighbors'
// midline, and its 44x44 hit area must not run into the buttons on either side.
const old = new Date(Date.now() - 42 * 86_400_000).toISOString()
const commit = { ...COLUMN_TODO, staleness_threshold_days: 14, staleness_source: 'column', effective_staleness_threshold_days: 14 }
const board = { ...BOARD_FULL, columns: [commit, BOARD_FULL.columns[1]], cards: [{ ...CARD, column_entered_at: old, last_moved_at: old, is_stale: true }] }

for (const width of [390, 320]) {
  test.describe(`phone ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true })

    test('the staleness pill is on the midline and clear of its neighbors (#3060)', async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, board as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${board.id}`)
      const row = page.getByTestId('phone-column-actions-row')
      await expect(row.getByTestId('column-stale-pill')).toBeVisible({ timeout: 10_000 })
      const m = await row.evaluate((el) => {
        const r = (e: Element) => e.getBoundingClientRect()
        const hit = r(el.querySelector('[data-testid="column-stale-pill"]')!)
        const drawn = r(el.querySelector('[data-testid="column-stale-pill-drawn"]')!)
        const others = Array.from(el.querySelectorAll("button"))
          .filter((b) => b.getAttribute('data-testid') !== 'column-stale-pill')
          .map((b) => r(b))
          .filter((b) => Math.abs(b.top - hit.top) < 60) // same wrapped line
        return { hit, drawn, others: others.map((b) => ({ left: b.left, right: b.right, top: b.top, bottom: b.bottom })), hitBox: { w: hit.width, h: hit.height, cy: hit.top + hit.height / 2 }, drawnBox: { w: drawn.width, h: drawn.height, cy: drawn.top + drawn.height / 2, cx: drawn.left + drawn.width / 2, hcx: hit.left + hit.width / 2 } }
      })
      expect(m.hitBox.w).toBeGreaterThanOrEqual(44)
      expect(m.hitBox.h).toBeGreaterThanOrEqual(44)
      expect(m.drawnBox.w).toBe(24)
      expect(m.drawnBox.h).toBe(24)
      // Drawn pill centered in its own hit area, and that area on the same midline as every neighbor.
      expect(Math.abs(m.drawnBox.cy - m.hitBox.cy)).toBeLessThan(1)
      expect(Math.abs(m.drawnBox.cx - m.drawnBox.hcx)).toBeLessThan(1)
      expect(m.others.length).toBeGreaterThan(0)
      for (const o of m.others) {
        expect(Math.abs((o.top + o.bottom) / 2 - m.hitBox.cy), 'midline').toBeLessThan(1)
        const overlap = Math.min(o.right, m.hit.right) - Math.max(o.left, m.hit.left)
        expect(overlap, 'hit area overlaps a neighbor horizontally').toBeLessThanOrEqual(0)
      }
    })
  })
}
