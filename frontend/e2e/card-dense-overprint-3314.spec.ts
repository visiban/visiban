import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_USER, CARD, CARD_BUSY, COLUMN_TODO } from './fixtures/board'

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

type Opts = { card?: Record<string, unknown> & { id: number }; fields?: unknown[]; reassign?: boolean }
async function openDense(page: import('@playwright/test').Page, width: number, extraColumns: number, cardWidth: number, opts: Opts = {}) {
  const theCard = opts.card ?? CARD_3314
  await page.setViewportSize({ width, height: 900 })
  await routeAuth(page)
  const flagged = opts.reassign === false ? [] : [{ card_id: theCard.id, reason: 'no_access' }]
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/needs-reassignment/`, (route) =>
    route.fulfill({ json: { board: BOARD_FULL.id, count: flagged.length, cards: flagged } }))
  const extra = Array.from({ length: extraColumns }, (_, i) => ({ ...COLUMN_TODO, id: 20 + i, uid: `colextra${i}x`, name: `Extra ${i + 1}`, position: 5 + i }))
  await routeBoard(page, { ...BOARD_FULL, card_density: 'dense', columns: [...BOARD_FULL.columns, ...extra], cards: [theCard], custom_field_definitions: opts.fields ?? [FIELD] } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const card = page.locator(`[data-card-id="${theCard.id}"]`)
  await expect(card).toBeVisible({ timeout: 10_000 })
  if (cardWidth) await setWidth(card, cardWidth)
  await expect(card.getByTestId('card-dense-row')).toBeVisible()
  return card
}

async function setWidth(card: import('@playwright/test').Locator, w: number) {
  // No transition: the card animates its width, and a box read mid-animation is a different width.
  await card.evaluate((el, w) => { el.style.transition = 'none'; el.style.width = `${w}px`; el.style.minWidth = `${w}px`; el.style.maxWidth = `${w}px` }, w)
  await card.page().evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r())))))
}

// Reads the face's geometry in the page. An item is "shown" when it sits on the row's first line; one wrapped onto
// the clipped second line was dropped whole. For each shown item the text-node Range rects must lie inside the
// item's own box (text overflowing a shrunk box is the overprint: border boxes alone never show it).
function measure(rowEl: Element, minTitle: number) {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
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
    if (it.id !== 'title' && it.r.height > (it.id === 'card-dense-field' ? 2.75 : 1.5) * rem) issues.push(`${it.id}: wrapped (height ${it.r.height})`)
  }
  for (let i = 0; i < textRects.length; i++) for (let j = i + 1; j < textRects.length; j++) {
    const a = textRects[i], b = textRects[j]
    if (a.id !== b.id && a.r.left < b.r.right - 0.5 && b.r.left < a.r.right - 0.5 && a.r.top < b.r.bottom - 0.5 && b.r.top < a.r.bottom - 0.5) issues.push(`${a.id}/${b.id}: text overlaps`)
  }
  const avatar = clip.parentElement!.lastElementChild as HTMLElement | null
  const ar = avatar?.getBoundingClientRect()
  if (!ar || ar.left < cr.left || ar.right > cr.right || ar.top < cr.top || ar.bottom > cr.bottom) issues.push(`owner outside the card: ${JSON.stringify(ar)} card ${JSON.stringify(cr)} el ${(clip.parentElement!.lastElementChild as HTMLElement).outerHTML.slice(0, 120)}`)
  if (title.getBoundingClientRect().width < minTitle) issues.push(`title narrower than ${minTitle} (${title.getBoundingClientRect().width})`)
  // #3314 owner decision: the Reassign chip never drops at Dense; it is whole, inside the card and on the row.
  const chip = rowEl.querySelector('[data-testid="card-needs-reassignment"]')
  if (chip) {
    const c = chip.getBoundingClientRect()
    if (c.width < 8 || c.left < cr.left || c.right > cr.right || c.top < rowRect.top - 0.5 || c.bottom > rowRect.bottom + 0.5) issues.push(`Reassign chip not shown whole: ${JSON.stringify(c)}`)
    if (chip.scrollWidth > chip.clientWidth + 1) issues.push('Reassign chip text cut')
  }
  // The lead sits on the title's center line (a row taller than its drawn content would leave it at the top).
  const lead = rowEl.querySelector('[data-testid="card-status-line"], [data-testid="card-blocked-indicator"]')
  const center = (r: DOMRect) => r.top + r.height / 2
  if (lead && Math.abs(center(lead.getBoundingClientRect()) - center(title.getBoundingClientRect())) > 2) issues.push(`lead off the title center: ${center(lead.getBoundingClientRect())} vs ${center(title.getBoundingClientRect())}`)
  return { issues, rowHeight: rowRect.height, metaHeight: clipRect.height, shown: items.map((i) => i.id) }
}

// minTitle is the title's 8ch (a 56 px floor here). A 120 px card is narrower than 8ch + the Reassign chip's short
// form + the owner: there the title yields last (#3314 owner decision: the chip never drops, the owner stays whole), so
// those cases pin the chip and the owner and accept a shorter title.
const CASES = [
  { name: 'desktop narrowest track', width: 1440, extraColumns: 9, cardWidth: 0, minTitle: 56 },
  { name: 'desktop sub-column 120px', width: 1440, extraColumns: 0, cardWidth: 120, minTitle: 24 },
  { name: 'desktop 180px', width: 1440, extraColumns: 0, cardWidth: 180, minTitle: 56 },
  { name: '768', width: 768, extraColumns: 7, cardWidth: 120, minTitle: 24 },
  { name: '390', width: 390, extraColumns: 3, cardWidth: 0, minTitle: 56 },
]

for (const c of CASES) {
  test(`dense face (mouse): nothing overlaps, wraps, is cut or clips the owner; Reassign stays: ${c.name}`, async ({ page }) => {
    const card = await openDense(page, c.width, c.extraColumns, c.cardWidth)
    await expect(card.getByTestId('card-needs-reassignment')).toBeVisible()
    const res = await card.getByTestId('card-dense-row').evaluate(measure, c.minTitle)
    expect(res.issues).toEqual([])
    expect(res.rowHeight).toBeLessThan(32)
  })
}

test('a plain Dense card keeps its pre-#3314 height: row 20 px, metadata row one text line (linux Dense baselines)', async ({ page }) => {
  const plain = { ...CARD, id: 77, uid: 'card000077c', title: 'Plain task', assignee: BOARD_USER, due_date: '2020-01-01' }
  const card = await openDense(page, 1440, 0, 0, { card: plain, fields: [], reassign: false })
  expect((await card.getByTestId('card-dense-row').boundingBox())!.height).toBe(20)
  expect((await card.getByTestId('card-metadata-row').boundingBox())!.height).toBeLessThanOrEqual(16)
  expect((await card.boundingBox())!.height).toBeLessThanOrEqual(38)
})

test('at a 150% root font size (24 px) every item stays inside the row (the row height is in rem)', async ({ page }) => {
  const card = await openDense(page, 1440, 0, 0, { reassign: false })
  await page.addStyleTag({ content: 'html { font-size: 24px !important; }' })
  await setWidth(card, 900)
  await expect(card.getByTestId('card-dense-field')).toBeVisible()
  const res = await card.getByTestId('card-dense-row').evaluate(measure, 56)
  expect(res.issues).toEqual([])
  expect(res.metaHeight).toBeGreaterThanOrEqual(33)
  await setWidth(card, 220)
  expect((await card.getByTestId('card-dense-row').evaluate(measure, 56)).issues).toEqual([])
})

test('the field or its +1 is on the first line whenever anything besides the lead shows (+1 outranks the age)', async ({ page }) => {
  // Without the Reassign chip, so the row has room for the lead and one more item at these widths (with it, the title's
  // 8ch and the chip leave the row room for the lead alone below ~220 px, and the lead's word drops after the +1).
  const card = await openDense(page, 390, 0, 320, { reassign: false })
  const NOT_EXTRA = /^(card-status-line|card-blocked-indicator|card-needs-reassignment|card-weight)$/
  for (const w of [320, 260, 200, 160, 140, 110]) {
    await setWidth(card, w)
    const res = await card.getByTestId('card-dense-row').evaluate(measure, 0)
    expect(res.issues, `${w}px`).toEqual([])
    const extras = res.shown.filter((id) => !NOT_EXTRA.test(id))
    if (extras.length) expect(extras.some((id) => id === 'card-dense-field' || id === 'card-dense-field-more'), `${w}px: ${extras.join(', ')}`).toBe(true)
  }
  // The +1 outranks the age: some width shows the +1 painted on the first line (its top above the row's bottom, not
  // just in the DOM) while the stale callout has dropped. Fails if the wrap measure (denseFieldWrapped) is removed.
  let outranked = 0
  for (const w of [220, 200, 180, 160, 140, 120]) {
    await setWidth(card, w)
    const pos = await card.getByTestId('card-dense-row').evaluate((row) => {
      const meta = row.querySelector('[data-testid="card-metadata-row"]')!
      const bottom = meta.getBoundingClientRect().bottom
      const on = (s: string) => { const el = meta.querySelector(s); return !!el && el.getBoundingClientRect().top < bottom - 0.5 }
      return { more: on('[data-testid="card-dense-field-more"]'), age: on('[data-testid="card-stale-callout"]') }
    })
    if (pos.more && !pos.age) outranked++
  }
  expect(outranked).toBeGreaterThan(0)
})

test('an unset pinned field narrowed 688 -> 120 px becomes a +1 (nothing focusable out of view) and comes back at 688', async ({ page }) => {
  const ghost = { ...CARD_3314, custom_field_values: [] }
  const card = await openDense(page, 1440, 0, 688, { card: ghost })
  const slot = card.getByTestId('card-dense-field')
  await expect(slot).toBeVisible()
  await setWidth(card, 120)
  await expect(card.getByTestId('card-dense-field-more')).toBeAttached()
  await expect(slot).toHaveCount(0)
  const outOfView = await card.getByTestId('card-dense-row').getByTestId('card-metadata-row').evaluate((meta) => {
    const bottom = meta.getBoundingClientRect().bottom
    return Array.from(meta.querySelectorAll('button, a, input, select, [tabindex]')).filter((el) => el.getBoundingClientRect().top >= bottom - 0.5).length
  })
  expect(outOfView).toBe(0)
  await setWidth(card, 688)
  await expect(slot).toBeVisible()
  await expect(card.getByTestId('card-dense-field-more')).toHaveCount(0)
})

test('a scrolled row resets so the lead stays visible', async ({ page }) => {
  const card = await openDense(page, 1440, 0, 200)
  const metaRow = card.getByTestId('card-metadata-row')
  await metaRow.evaluate((el) => { el.scrollTop = 14 })
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  expect(await metaRow.evaluate((el) => el.scrollTop)).toBe(0)
  await expect(card.getByTestId('card-status-line')).toBeVisible()
  expect((await card.getByTestId('card-dense-row').evaluate(measure, 56)).issues).toEqual([])
})

test.describe('coarse pointer (touch)', () => {
  test.use({ hasTouch: true, isMobile: true })
  for (const c of [{ name: 'card 420px', cardWidth: 420 }, { name: 'card 220px', cardWidth: 220 }]) {
    test(`dense face keeps every item inside the row and the lead on the title's center: ${c.name}`, async ({ page }) => {
      const card = await openDense(page, 420, 0, c.cardWidth)
      const res = await card.getByTestId('card-dense-row').evaluate(measure, 56)
      expect(res.issues).toEqual([])
      await expect(card.getByTestId('card-status-line')).toBeVisible()
    })
  }

  test('a short field value actually drawn takes the 44 px row, with the lead still on the title center', async ({ page }) => {
    const card = await openDense(page, 420, 0, 420, { reassign: false })
    await expect(card.getByTestId('card-dense-field')).toBeVisible()
    const res = await card.getByTestId('card-dense-row').evaluate(measure, 56)
    expect(res.issues).toEqual([])
    expect(res.metaHeight).toBe(44)
  })

  // 151 px is the 420 px viewport's track; its row content is 67 px after the touch reserves (pl-5 box, pr-11 ⋯), under
  // 8ch on its own, so only the owner, the chip and the overlays are pinned there.
  for (const c of [{ w: 151, minTitle: 0 }, { w: 240, minTitle: 56 }]) {
    test(`a focused, then selected, card keeps the owner inside and the title clear of the overlays: ${c.w}px card`, async ({ page }) => {
      const card = await openDense(page, 420, 0, c.w)
      const row = card.getByTestId('card-dense-row')
      const check = async () => {
        expect((await row.evaluate(measure, c.minTitle)).issues).toEqual([])
        const boxes = await card.evaluate((el) => {
          const r = (s: string) => el.querySelector(s)?.getBoundingClientRect() ?? null
          return { more: r('[data-testid="card-more-actions"]'), owner: r('[data-testid="card-dense-row"] [data-testid="avatar"]'), title: r('[data-testid="card-dense-row"] p') }
        })
        const hit = (a: DOMRect | null, b: DOMRect | null) => !!a && !!b && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5
        expect(hit(boxes.more, boxes.owner)).toBe(false)
        expect(hit(boxes.more, boxes.title)).toBe(false)
      }
      await card.focus()
      await check()
      await card.getByRole('checkbox', { name: /Select card/ }).click()
      await expect(card.getByRole('checkbox', { name: /Select card/ })).toHaveAttribute('aria-checked', 'true')
      await check()
    })
  }
})
