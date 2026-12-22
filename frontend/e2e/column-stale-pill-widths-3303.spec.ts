import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO } from './fixtures/board'

// #3303 (owner ruling 2026-12-21): the admin stale pill shows "Stale 14d" from a ~215px header and the long
// "Stale after 14 days · N stale cards" from a ~322px header; the short text never wraps or collides with the header buttons.
const old = new Date(Date.now() - 42 * 86_400_000).toISOString()
const commit = { ...COLUMN_TODO, staleness_threshold_days: 14, staleness_source: 'column', effective_staleness_threshold_days: 14 }
const board = { ...BOARD_FULL, columns: [commit, BOARD_FULL.columns[1]], cards: [{ ...CARD, column_entered_at: old, last_moved_at: old, is_stale: true }] }

test.describe('admin stale pill by header width (#3303)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  for (const [width, want] of [[160, 'none'], [190, 'none'], [215, 'short'], [260, 'short'], [300, 'short'], [322, 'long'], [360, 'long'], [400, 'long']] as const) {
    test(`header ${width}px shows ${want}`, async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, board as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${board.id}`)
      const pill = page.getByTestId('column-stale-pill').first()
      await expect(pill).toBeVisible({ timeout: 10_000 })
      const m = await pill.evaluate((el, w) => {
        let header: HTMLElement | null = el as HTMLElement
        while (header && getComputedStyle(header).containerType !== 'inline-size') header = header.parentElement
        header!.style.width = `${w}px`
        header!.style.maxWidth = `${w}px`
        header!.style.flex = `0 0 ${w}px`
        const vis = (id: string) => { const n = el.querySelector(`[data-testid="${id}"]`) as HTMLElement | null; return !!n && getComputedStyle(n).display !== 'none' }
        const pr = el.getBoundingClientRect()
        const hr = header!.getBoundingClientRect()
        const text = el.querySelector('[data-testid="column-stale-pill-short"], [data-testid="column-stale-pill-text"]') as HTMLElement | null
        const shown = ['column-stale-pill-short', 'column-stale-pill-text'].map((id) => el.querySelector(`[data-testid="${id}"]`) as HTMLElement).find((n) => n && getComputedStyle(n).display !== 'none')
        const others = Array.from(header!.querySelectorAll('button')).filter((b) => b !== el).map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0 && Math.min(r.bottom, pr.bottom) - Math.max(r.top, pr.top) > 2)
        const overlaps = others.filter((r) => Math.min(r.right, pr.right) - Math.max(r.left, pr.left) > 0.5).length
        const ov = others.filter((r) => Math.min(r.right, pr.right) - Math.max(r.left, pr.left) > 0.5).map((r) => [Math.round(r.left), Math.round(r.right)]); return { ov, pill: [Math.round(pr.left), Math.round(pr.right)], short: vis('column-stale-pill-short'), long: vis('column-stale-pill-text'), h: pr.height, w: pr.width, inside: pr.right <= hr.right + 0.5 && pr.left >= hr.left - 0.5, overlaps, lineH: shown ? shown.getBoundingClientRect().height : 0, ws: text ? getComputedStyle(text).whiteSpace : '' }
      }, width)
      expect(m.short).toBe(want === 'short')
      expect(m.long).toBe(want === 'long')
      expect(m.overlaps, `pill overlaps a header button ${JSON.stringify([m.ov, m.pill])}`).toBe(0)
      expect(m.inside, 'pill inside the header').toBe(true)
      if (want !== 'none') expect(m.lineH, 'text does not wrap').toBeLessThan(20)
      expect(m.h).toBeGreaterThanOrEqual(20)
    })
  }
})
