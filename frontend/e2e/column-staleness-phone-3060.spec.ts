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

// The pill FIRST on its line (a never-stale column has no stale-count button before it): -mx-1 must not clip its hit
// area or 2px focus ring against the row, and it stays on the midline of whatever follows.
const never = { ...COLUMN_TODO, staleness_threshold_days: null, never_stale: true, staleness_source: 'never', effective_staleness_threshold_days: null }
const boardFirst = { ...BOARD_FULL, columns: [never, BOARD_FULL.columns[1]], cards: [{ ...CARD, column_entered_at: old, last_moved_at: old, is_stale: false }] }

for (const width of [390, 320]) {
  test.describe(`phone ${width}px, pill first`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true })

    test('the pill first on its line stays inside the row with its focus ring (#3060)', async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, boardFirst as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${boardFirst.id}`)
      const row = page.getByTestId('phone-column-actions-row')
      const pill = row.getByTestId('column-stale-pill')
      await expect(pill).toBeVisible({ timeout: 10_000 })
      await expect(row.getByTestId('column-stale-count-button')).toHaveCount(0)
      await pill.focus()
      const m = await row.evaluate((el) => {
        const r = (e: Element) => e.getBoundingClientRect()
        const pillEl = el.querySelector('[data-testid="column-stale-pill"]')!
        const hit = r(pillEl)
        const drawn = r(el.querySelector('[data-testid="column-stale-pill-drawn"]')!)
        const rowBox = r(el)
        const first = el.firstElementChild === pillEl
        const others = Array.from(el.querySelectorAll('button')).filter((b) => b !== pillEl).map((b) => r(b)).filter((b) => Math.abs(b.top - hit.top) < 60)
        return { hit, drawn, row: rowBox, first, others, ring: getComputedStyle(pillEl).boxShadow, clip: getComputedStyle(el).overflow }
      })
      expect(m.first, 'pill is the first item in the row').toBe(true)
      expect(Math.abs((m.drawn.top + m.drawn.height / 2) - (m.hit.top + m.hit.height / 2))).toBeLessThan(1)
      // The 2px ring is drawn just outside the 44px hit box: it must stay on screen and inside the row (not clipped).
      expect(m.clip, 'row does not clip').toBe('visible')
      expect(m.hit.left - 2, 'ring on screen (left)').toBeGreaterThanOrEqual(0)
      expect(m.hit.right + 2, 'ring on screen (right)').toBeLessThanOrEqual(width)
      expect(m.hit.top - 2).toBeGreaterThanOrEqual(m.row.top - 2)
      expect(m.hit.bottom + 2).toBeLessThanOrEqual(m.row.bottom + 2)
      for (const o of m.others) {
        expect(Math.abs((o.top + o.bottom) / 2 - (m.hit.top + m.hit.height / 2)), 'midline').toBeLessThan(1)
        expect(Math.min(o.right, m.hit.right) - Math.max(o.left, m.hit.left), 'overlap').toBeLessThanOrEqual(0)
      }
    })
  })
}
