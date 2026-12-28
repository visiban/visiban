import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { measure } from './rowGeometry'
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
  // 8ch and the chip leave the row room for the lead alone below ~220 px, and the +1 drops too: #2924 leaves that row to the chip).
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
  // just in the DOM) while the stale callout has dropped. Fails if the drop plan (#3329) does not order the age after it.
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

// #2924 (owner ruling): a pinned field that cannot fit always leaves its count, beside the lead's glyph. A 155 px card,
// and the 139 px card of a 155 px column.
const LONG = 'Al Rajhi Capital and Investments Holding'
const day = 86_400_000
const LEADS: Record<string, { card: Record<string, unknown>; says: string; glyph: boolean }> = {
  overdue: { card: { due_date: '2020-01-01' }, says: 'Overdue', glyph: true },
  'due soon': { card: { due_date: new Date(Date.now() + day).toISOString().slice(0, 10) }, says: 'Due', glyph: true },
  stale: { card: { is_stale: true, last_moved_at: new Date(Date.now() - 45 * day).toISOString() }, says: 'Stale 45d', glyph: true },
  'overdue and stale': { card: { due_date: '2020-01-01', is_stale: true, last_moved_at: new Date(Date.now() - 45 * day).toISOString() }, says: 'Overdue', glyph: true },
  blocked: { card: { is_blocked: true, blocked_at: new Date(Date.now() - 5 * day).toISOString(), blocked_reason: 'Legal review' }, says: 'Blocked', glyph: true },
  waiting: { card: { is_blocked: true, blocked_at: new Date(Date.now() - 5 * day).toISOString(), blocked_until: '2099-05-04' }, says: 'Waiting', glyph: true },
  planned: { card: { planned: true, parent: { hidden: false, column_name: 'Negotiation and legal' }, needed_at_column: 5, needed_at_column_name: 'Negotiation and legal' }, says: 'Planned', glyph: false },
}
for (const [name, lead] of Object.entries(LEADS)) {
  test(`the +1 stays visible beside the lead: ${name}`, async ({ page }) => {
    const theCard = { ...CARD, title: CARD_3314.title, due_date: null, assignee: BOARD_USER, custom_field_values: [{ field_definition: 940, value: LONG }], ...lead.card }
    const card = await openDense(page, 1440, 0, 155, { card: theCard, reassign: false })
    for (const w of [155, 139, 180, 155]) {
      await setWidth(card, w)
      const res = await card.getByTestId('card-dense-row').evaluate(measure, 48)
      // A lead with no glyph is a column name: it ellipsizes, so its cut text is not a defect.
      expect(res.issues.filter((i) => lead.glyph || !i.startsWith('card-status-line')), `${w}px`).toEqual([])
      expect(res.shown, `${w}px`).toContain('card-dense-field-more')
      const more = card.getByTestId('card-dense-field-more')
      await expect(more).toHaveAttribute('title', `Account: ${LONG}`)
      const leadEl = card.locator('[data-testid="card-status-line"], [data-testid="card-blocked-indicator"]')
      const [m, l, row] = [(await more.boundingBox())!, (await leadEl.boundingBox())!, (await card.getByTestId('card-metadata-row').boundingBox())!]
      expect(m.width, `${w}px`).toBeGreaterThan(8)
      expect(m.x + m.width, `${w}px: whole`).toBeLessThanOrEqual(row.x + row.width + 0.5)
      expect(m.y, `${w}px: same line as the lead`).toBeLessThan(l.y + l.height)
      // The lead keeps its glyph, whole, and its words for a screen reader.
      expect((await leadEl.getAttribute('aria-label')) ?? (await leadEl.textContent())).toContain(lead.says)
      if (lead.glyph) {
        const g = (await leadEl.locator('svg').boundingBox())!
        expect(g.width, `${w}px glyph`).toBeGreaterThanOrEqual(12)
        expect(g.x + g.width, `${w}px glyph clear of the +1`).toBeLessThanOrEqual(m.x)
      }
    }
    // The word comes back with the room for it.
    await setWidth(card, 420)
    if (lead.glyph) expect(await card.locator('[data-drop-word]').evaluate((el) => getComputedStyle(el).position)).not.toBe('absolute')
  })
}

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

  for (const width of [320, 390]) {
    test(`a phone at ${width}px shows the field or its +1 beside an Overdue lead (#2924)`, async ({ page }) => {
      const theCard = { ...CARD, title: CARD_3314.title, due_date: '2020-01-01', assignee: BOARD_USER, custom_field_values: [{ field_definition: 940, value: LONG }] }
      const card = await openDense(page, width, 0, 0, { card: theCard, reassign: false })
      const res = await card.getByTestId('card-dense-row').evaluate(measure, 48)
      expect(res.issues).toEqual([])
      expect(res.shown.some((id) => id === 'card-dense-field' || id === 'card-dense-field-more'), `${JSON.stringify(await card.boundingBox())} ${res.shown.join(', ')}`).toBe(true)
      await expect(card.getByTestId('card-status-line').locator('svg')).toBeVisible()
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
