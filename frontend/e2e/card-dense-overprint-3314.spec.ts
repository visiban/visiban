import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_USER, CARD_BUSY, COLUMN_TODO } from './fixtures/board'

// #3314: the Dense one-row face (card-dense-row) never overprints, never wraps, never cuts an item mid-way and never
// clips the owner, at any column width and at both pointer types. One realistic card carries everything at once:
// overdue + stale (age callout) + Reassign chip + pinned field + weight + owner.
const CARD_3314 = {
  ...CARD_BUSY,
  title: 'Riyadh renewal and expansion negotiation',
  due_date: '2020-01-01',
  is_stale: true,
  last_moved_at: '2026-03-01T00:00:00Z',
  assignee: BOARD_USER,
  custom_field_values: [{ field_definition: 940, value: 'Acme' }],
}
const FIELD = {
  id: 940, uid: 'cfuid0000940', name: 'Account', field_type: 'text', position: 0, choices: [], show_on_card: true, is_required: false,
  help_text: '', number_decimals: null, choice_colors: {}, threshold_direction: '', threshold_warn: null, threshold_alert: null,
  number_prefix: '', number_suffix: '', threshold_warn_days: null, threshold_alert_days: null, created_at: '2026-01-01T00:00:00Z',
}

async function openDense(page: import('@playwright/test').Page, width: number, extraColumns: number, cardWidth: number) {
  await page.setViewportSize({ width, height: 900 })
  await routeAuth(page)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/needs-reassignment/`, (route) =>
    route.fulfill({ json: { board: BOARD_FULL.id, count: 1, cards: [{ card_id: CARD_3314.id, reason: 'no_access' }] } }))
  const extra = Array.from({ length: extraColumns }, (_, i) => ({ ...COLUMN_TODO, id: 20 + i, uid: `colextra${i}x`, name: `Extra ${i + 1}`, position: 5 + i }))
  await routeBoard(page, { ...BOARD_FULL, card_density: 'dense', columns: [...BOARD_FULL.columns, ...extra], cards: [CARD_3314], custom_field_definitions: [FIELD] } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const card = page.locator(`[data-card-id="${CARD_3314.id}"]`)
  await expect(card).toBeVisible({ timeout: 10_000 })
  if (cardWidth) await card.evaluate((el, w) => { el.style.width = `${w}px`; el.style.minWidth = `${w}px`; el.style.maxWidth = `${w}px` }, cardWidth)
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  await expect(card.getByTestId('card-dense-row')).toBeVisible()
  return card
}

// Reads the face's geometry in the page. An item is "shown" when it sits on the row's first line; one wrapped onto
// the clipped second line was dropped whole. For each shown item the text-node Range rects must lie inside the
// item's own box (text overflowing a shrunk box is the overprint: border boxes alone never show it).
function measure(rowEl: Element) {
  const cardEl = rowEl.closest('[data-card-id]') as HTMLElement
  const clip = rowEl.querySelector('[data-testid="card-metadata-row"]') as HTMLElement
  const cr = cardEl.getBoundingClientRect()
  const clipRect = clip.getBoundingClientRect()
  const rowRect = rowEl.getBoundingClientRect()
  const IDS = /^(card-status-line|card-blocked-indicator|card-stale-callout|card-secondary-|card-dense-field|card-weight|card-needs-reassignment)/
  const items: { id: string; el: HTMLElement; r: DOMRect }[] = []
  rowEl.querySelectorAll('[data-testid]').forEach((el) => {
    const id = el.getAttribute('data-testid')!
    if (!IDS.test(id) || id.endsWith('-sr')) return
    const r = el.getBoundingClientRect()
    if (r.width < 1) return
    if (el.closest('[data-testid="card-metadata-row"]') && r.top >= clipRect.bottom - 0.5) return // dropped whole
    items.push({ id, el: el as HTMLElement, r })
  })
  const issues: string[] = []
  const textRects: { id: string; r: DOMRect }[] = []
  const droppedText = new Set<string>()
  const title = rowEl.querySelector('p') as HTMLElement
  const all = [...items, { id: 'title', el: title, r: title.getBoundingClientRect() }]
  for (const it of all) {
    const walker = document.createTreeWalker(it.el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const parent = (n as Text).parentElement!
      if (parent.closest('.sr-only') || !n.textContent!.trim()) continue
      const range = document.createRange(); range.selectNodeContents(n)
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 1) continue
        if (it.id !== 'title' && r.top >= it.r.bottom - 0.5) { droppedText.add(it.id); continue } // word wrapped onto the item's clipped second line: dropped whole, glyph and name stay
        if (it.id !== 'title') {
          if (r.left < it.r.left - 0.5 || r.right > it.r.right + 0.5) issues.push(`${it.id}: text overflows its box`)
          if (r.bottom > clipRect.bottom + 0.5 || r.top < rowRect.top - 0.5 - 4) issues.push(`${it.id}: text outside the row`)
        }
        textRects.push({ id: it.id, r })
      }
    }
    if (it.id !== 'title' && it.el.scrollWidth > it.el.clientWidth + 1 && !droppedText.has(it.id) && !/card-dense-field/.test(it.id)) issues.push(`${it.id}: scrollWidth > clientWidth`)
    if (it.id !== 'title' && it.r.right > clipRect.right + 0.5 && it.el.closest('[data-testid="card-metadata-row"]')) issues.push(`${it.id}: cut by the row edge`)
    if (it.id !== 'title' && it.r.top < rowRect.top - 0.5 || it.r.bottom > rowRect.bottom + 0.5) issues.push(`${it.id}: box outside the row (${Math.round(it.r.top - rowRect.top)}..${Math.round(it.r.bottom - rowRect.top)} of ${Math.round(rowRect.height)})`)
    if (it.id !== 'title' && it.r.height > 24) issues.push(`${it.id}: wrapped (height ${it.r.height})`)
  }
  for (let i = 0; i < textRects.length; i++) for (let j = i + 1; j < textRects.length; j++) {
    const a = textRects[i], b = textRects[j]
    if (a.id !== b.id && a.r.left < b.r.right - 0.5 && b.r.left < a.r.right - 0.5 && a.r.top < b.r.bottom - 0.5 && b.r.top < a.r.bottom - 0.5) issues.push(`${a.id}/${b.id}: text overlaps`)
  }
  const avatar = clip.parentElement!.lastElementChild as HTMLElement | null
  const ar = avatar?.getBoundingClientRect()
  if (!ar || ar.left < cr.left || ar.right > cr.right || ar.top < cr.top || ar.bottom > cr.bottom) issues.push(`owner outside the card: ${JSON.stringify(ar)} card ${JSON.stringify(cr)} el ${(clip.parentElement!.lastElementChild as HTMLElement).outerHTML.slice(0, 120)}`)
  if (title.getBoundingClientRect().width < 56) issues.push(`title narrower than 8ch (${title.getBoundingClientRect().width})`)
  return { issues, rowHeight: rowRect.height, shown: items.map((i) => i.id) }
}

const CASES = [
  { name: 'desktop narrowest track', width: 1440, extraColumns: 9, cardWidth: 0 },
  { name: 'desktop sub-column 120px', width: 1440, extraColumns: 0, cardWidth: 120 },
  { name: 'desktop 180px', width: 1440, extraColumns: 0, cardWidth: 180 },
  { name: '768', width: 768, extraColumns: 7, cardWidth: 120 },
  { name: '390', width: 390, extraColumns: 3, cardWidth: 0 },
]

for (const c of CASES) {
  test(`dense face (mouse): nothing overlaps, wraps, is cut or clips the owner: ${c.name}`, async ({ page }) => {
    const card = await openDense(page, c.width, c.extraColumns, c.cardWidth)
    await expect(card.getByTestId('card-needs-reassignment')).toBeAttached()
    const res = await card.getByTestId('card-dense-row').evaluate(measure)
    expect(res.issues).toEqual([])
    expect(res.rowHeight).toBeLessThan(32)
  })
}

test.describe('coarse pointer (touch)', () => {
  test.use({ hasTouch: true, isMobile: true })
  for (const c of [{ name: 'card 420px', width: 420, extraColumns: 0, cardWidth: 420 }, { name: 'card 220px', width: 420, extraColumns: 0, cardWidth: 220 }]) {
    test(`dense face with a pinned field keeps every item inside the row: ${c.name}`, async ({ page }) => {
      const card = await openDense(page, c.width, c.extraColumns, c.cardWidth)
      const res = await card.getByTestId('card-dense-row').evaluate(measure)
      expect(res.issues).toEqual([])
      // The lead and the age are on the row's box, not pushed down by a 44 px chip (the 44 px target is the row).
      await expect(card.getByTestId('card-status-line')).toBeVisible()
    })
  }
})

test('a dropped field is a visible +1, never a silent drop; a scrolled row resets so the lead stays visible', async ({ page }) => {
  const card = await openDense(page, 1440, 0, 200)
  const row = card.getByTestId('card-dense-row')
  const more = card.getByTestId('card-dense-field-more')
  const slot = card.getByTestId('card-dense-field')
  // Either the field is drawn on the first line, or its `+1` is: never neither.
  await expect.poll(async () => (await more.count()) + (await slot.count())).toBeGreaterThan(0)
  const metaRow = card.getByTestId('card-metadata-row')
  await metaRow.evaluate((el) => { el.scrollTop = 14 })
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  expect(await metaRow.evaluate((el) => el.scrollTop)).toBe(0)
  await expect(card.getByTestId('card-status-line')).toBeVisible()
  expect((await row.evaluate(measure)).issues).toEqual([])
})
