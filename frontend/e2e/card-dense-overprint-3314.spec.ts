import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_USER, CARD_BUSY, COLUMN_TODO } from './fixtures/board'

// #3314: the Dense one-row face (card-dense-row) never overprints, never wraps and never clips the owner, at any
// column width. A realistic card: overdue + stale (so the age callout shows) + weight + owner.
const CARD_3314 = {
  ...CARD_BUSY,
  title: 'Riyadh renewal and expansion negotiation',
  due_date: '2020-01-01',
  is_stale: true,
  last_moved_at: '2026-03-01T00:00:00Z',
  assignee: BOARD_USER,
}

// `subColumn` squeezes the card to a sub-column's track width (the narrowest face the board draws).
const WIDTHS = [
  { name: 'desktop', width: 1440, extraColumns: 9, cardWidth: 0 },
  { name: 'desktop sub-column 120px', width: 1440, extraColumns: 0, cardWidth: 120 },
  { name: '768', width: 768, extraColumns: 7, cardWidth: 120 },
  { name: '390', width: 390, extraColumns: 3, cardWidth: 0 },
]

for (const { name, width, extraColumns, cardWidth } of WIDTHS) {
  test(`dense face: no overlap, no wrap, owner inside the card at ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await routeAuth(page)
    const extra = Array.from({ length: extraColumns }, (_, i) => ({ ...COLUMN_TODO, id: 20 + i, uid: `colextra${i}x`, name: `Extra ${i + 1}`, position: 5 + i }))
    await routeBoard(page, { ...BOARD_FULL, card_density: 'dense', columns: [...BOARD_FULL.columns, ...extra], cards: [CARD_3314] } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const card = page.locator(`[data-card-id="${CARD_3314.id}"]`)
    await expect(card).toBeVisible({ timeout: 10_000 })
    if (cardWidth) await card.evaluate((el, w) => { el.style.width = `${w}px`; el.style.maxWidth = `${w}px` }, cardWidth)
    const row = card.getByTestId('card-dense-row')
    await expect(row).toBeVisible()

    const result = await row.evaluate((rowEl) => {
      const cardEl = rowEl.closest('[data-card-id]') as HTMLElement
      const clip = rowEl.querySelector('[data-testid="card-metadata-row"]') as HTMLElement | null
      const cr = cardEl.getBoundingClientRect()
      const clipRect = clip?.getBoundingClientRect()
      // Visible leaves: text-bearing or glyph elements that are not sr-only; items clipped away by the metadata row are dropped, not overlapping.
      const boxes: { id: string; r: DOMRect }[] = []
      const cut: string[] = []
      rowEl.querySelectorAll('[data-testid]').forEach((el) => {
        const id = el.getAttribute('data-testid')!
        if (!/^(card-status-line|card-blocked-indicator|card-stale-callout|card-secondary-|card-dense-field|card-weight|card-needs-reassignment)/.test(id) && id !== 'card-owner') return
        const r = el.getBoundingClientRect()
        if (r.width < 1) return
        if (clipRect && el.closest('[data-testid="card-metadata-row"]')) {
          if (r.top >= clipRect.bottom - 0.5) return // dropped whole: wrapped onto the clipped second line
          if (r.right > clipRect.right + 0.5) cut.push(id) // cut mid-item by the row's edge
        }
        boxes.push({ id, r })
      })
      const avatar = rowEl.querySelector('img, [data-testid="avatar"], [class*="rounded-full"]') as HTMLElement | null
      const overlaps: string[] = []
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].r, b = boxes[j].r
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlaps.push(`${boxes[i].id}/${boxes[j].id}`)
      }
      const title = rowEl.querySelector('p') as HTMLElement
      const ar = avatar?.getBoundingClientRect()
      return {
        overlaps,
        cut,
        rowHeight: rowEl.getBoundingClientRect().height,
        textHeights: boxes.filter((b) => b.id !== 'card-owner').map((b) => b.r.height),
        titleWidth: title.getBoundingClientRect().width,
        ownerInside: !!ar && ar.left >= cr.left && ar.right <= cr.right && ar.top >= cr.top && ar.bottom <= cr.bottom,
      }
    })
    expect(result.overlaps).toEqual([])
    expect(result.cut).toEqual([])
    expect(result.rowHeight).toBeLessThan(32)
    for (const h of result.textHeights) expect(h).toBeLessThanOrEqual(20)
    expect(result.titleWidth).toBeGreaterThanOrEqual(56)
    expect(result.ownerInside).toBe(true)
    await expect(card.getByTestId('card-status-line')).toHaveAttribute('data-status-kind', 'overdue')
  })
}
