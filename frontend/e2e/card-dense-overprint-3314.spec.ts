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
  number_prefix: '', number_suffix: '', threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
}

/** The owner (avatar or unassigned circle): the last item right of the metadata row. */
const OWNER = '[data-testid="card-metadata-row"] ~ :last-child'

type Opts = { card?: Record<string, unknown> & { id: number }; fields?: unknown[]; reassign?: boolean; weightLimit?: boolean; height?: number; column?: Record<string, unknown> }
async function openDense(page: import('@playwright/test').Page, width: number, extraColumns: number, cardWidth: number, opts: Opts = {}) {
  const theCard = opts.card ?? CARD_3314
  await page.setViewportSize({ width, height: opts.height ?? 900 })
  await routeAuth(page)
  const flagged = opts.reassign === false ? [] : [{ card_id: theCard.id, reason: 'no_access' }]
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/needs-reassignment/`, (route) =>
    route.fulfill({ json: { board: BOARD_FULL.id, count: flagged.length, cards: flagged } }))
  const extra = Array.from({ length: extraColumns }, (_, i) => ({ ...COLUMN_TODO, id: 20 + i, uid: `colextra${i}x`, name: `Extra ${i + 1}`, position: 5 + i }))
  const columns = BOARD_FULL.columns.map((c) => ({ ...c, ...(opts.weightLimit && { weight_limit: 500 }), ...(c.id === theCard.column && opts.column) })) // the face shows weight only under an enforced limit
  await routeBoard(page, { ...BOARD_FULL, card_density: 'dense', enforce_weight_limits: !!opts.weightLimit, columns: [...columns, ...extra], cards: [theCard], custom_field_definitions: opts.fields ?? [FIELD] } as unknown as typeof BOARD_FULL)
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

// #2924 (owner ruling): without the Reassign chip, a pinned field that cannot fit leaves its count beside the lead's
// glyph, wherever both fit beside the title's 3rem. A 155 px card,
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
  // No signal at all: the `+1` is the row's first item, so it cannot wrap out of view; when dropped it is hidden.
  'no lead': { card: {}, says: '', glyph: false },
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
      if (!lead.says) { await expect(leadEl).toHaveCount(0); continue }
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
    // With no lead, a `+1` with no room gives way whole (never cut by the row edge); the value is still spoken.
    if (!lead.says) {
      for (const w of [112, 104, 96]) {
        await setWidth(card, w)
        const res = await card.getByTestId('card-dense-row').evaluate(measure, 0)
        expect(res.issues, `${w}px`).toEqual([])
        expect(res.shown, `${w}px`).not.toContain('card-dense-field-more')
        const sr = card.getByTestId('card-dense-field-sr')
        await expect(sr).toHaveText(`Account: ${LONG}`)
        expect(await sr.evaluate((el) => getComputedStyle(el).visibility), `${w}px`).toBe('visible')
      }
    }
    // The word comes back with the room for it.
    await setWidth(card, 420)
    if (lead.glyph) expect(await card.locator('[data-drop-word]').evaluate((el) => getComputedStyle(el).position)).not.toBe('absolute')
  })
}

/** A card with an Overdue lead and one pinned field. */
const overdueCard = (value: string, more: Record<string, unknown> = {}) =>
  ({ ...CARD, title: CARD_3314.title, due_date: '2020-01-01', assignee: BOARD_USER, custom_field_values: [{ field_definition: 940, value }], ...more })

/** At each width: the lead, and the field or its `+1` whole on the first line, with at least 3rem of title. */
async function expectFieldOrCount(card: import('@playwright/test').Locator, widths: number[]) {
  for (const w of widths) {
    await setWidth(card, w)
    const res = await card.getByTestId('card-dense-row').evaluate(measure, 48)
    expect(res.issues, `${w}px`).toEqual([])
    expect(res.shown.some((id) => id === 'card-dense-field' || id === 'card-dense-field-more'), `${w}px: ${res.shown.join(', ')}`).toBe(true)
    expect(res.shown.some((id) => id === 'card-status-line' || id === 'card-blocked-indicator'), `${w}px lead`).toBe(true)
  }
}

// The plan and the browser must agree on what fits: half a pixel of slack once kept a field that then wrapped out of
// view, so neither it nor the +1 showed at 334-335 px (a capped value), 325 px (Blocked) and 301 px (a one-digit value).
for (const [name, theCard, from, to] of [
  ['Acme', overdueCard('Acme'), 330, 338],
  ['Globex Corp', overdueCard('Globex Corp'), 330, 338],
  ['1', overdueCard('1'), 298, 304],
  ['a Blocked lead', overdueCard('Acme', { ...LEADS.blocked.card, due_date: null }), 322, 328],
] as const) {
  test(`the field turns into its +1 with no width showing neither (#2924): ${name}`, async ({ page }) => {
    const card = await openDense(page, 1440, 0, to, { card: theCard, reassign: false })
    await expectFieldOrCount(card, Array.from({ length: to - from + 1 }, (_, i) => to - i))
  })
}

// The planner's float slack must stay under one layout unit (1/64 px): at 255 px these items need about 0.03 px more
// than the row has, and a plan that accepted it wrapped the `+1` out of view.
test('a Blocked, overdue and stale lead keeps the +1 at 255 px, with a plan that settles (#2924)', async ({ page }) => {
  const theCard = overdueCard(LONG, { ...LEADS.blocked.card, is_stale: true, last_moved_at: new Date(Date.now() - 45 * day).toISOString() })
  const card = await openDense(page, 1440, 0, 255, { card: theCard, reassign: false })
  for (const w of [255.25, 255, 254.75]) {
    await expectFieldOrCount(card, [w])
    // No resize loop: once laid out, the row's markup stays put.
    const mutations = await card.getByTestId('card-dense-row').evaluate((row) => new Promise<number>((resolve) => {
      let n = 0
      const mo = new MutationObserver((list) => { n += list.length })
      mo.observe(row, { subtree: true, childList: true, attributes: true, characterData: true })
      setTimeout(() => { mo.disconnect(); resolve(n) }, 500)
    }))
    expect(mutations, `${w}px`).toBe(0)
  }
})

// #3641: a planned lead has no glyph, and the `+1` caps its text. While the fit counted the capped box, the field and the
// `+1` undid each other forever on some card widths, and React's loop guard replaced the grid with "failed to load".
const PLANNED_SHORT = { ...CARD, title: CARD_3314.title, due_date: null, assignee: BOARD_USER,
  planned: true, parent: { hidden: false, column_name: 'In Delivery' }, needed_at_column: 5, needed_at_column_name: 'In Delivery',
  custom_field_values: [{ field_definition: 940, value: '7' }] }

test('a board of planned Dense cards loads at 1440x839 (#3641)', async ({ page }) => {
  for (const extraColumns of [1, 2, 3, 4, 5, 6]) {
    const card = await openDense(page, 1440, extraColumns, 0, { card: PLANNED_SHORT, reassign: false, height: 839 })
    await expect(card.getByTestId('card-status-line')).toContainText('Planned')
    await expect(page.getByText(/failed to load/)).toHaveCount(0)
  }
})

// The entry lead carries spoken-only words, which must not count as drawn width.
const AMOUNT = { ...FIELD, id: 501, uid: 'fld0000501a', name: 'Amount', field_type: 'number', position: 1, show_on_card: false }
const NEEDS_AMOUNT = { entry_enforcement: 'block', entry_requirements: [{ uid: 'req000000001', field_uid: AMOUNT.uid, field_set_uid: null, operator: 'gt', operand: '50000', position: 0 }] }
const ENTRY_SHORT = { ...PLANNED_SHORT, planned: false, parent: null, needed_at_column: null, needed_at_column_name: null }
for (const [name, theCard, opts] of [
  ['planned', PLANNED_SHORT, {}],
  ['planned, with the Reassign chip', PLANNED_SHORT, { reassign: true }],
  ['entry requirements', ENTRY_SHORT, { fields: [FIELD, AMOUNT], column: NEEDS_AMOUNT }],
  ['overridden entry requirements', { ...ENTRY_SHORT, entry_override_at: '2026-03-01T00:00:00Z' }, { fields: [FIELD, AMOUNT], column: NEEDS_AMOUNT }],
] as [string, Opts['card'] & object, Opts][]) {
  test(`a text lead and a short value settle at every card width (#3641): ${name}`, async ({ page }) => {
    test.setTimeout(90_000)
    const card = await openDense(page, 1440, 0, 420, { card: theCard, reassign: false, ...opts })
    await expect(card.locator('[data-drop-text]')).toHaveCount(1)
    const seen = new Set<string>()
    for (let w = 420; w >= 120; w -= 2) {
      await setWidth(card, w)
      await expect(page.getByText(/failed to load/), `${w}px`).toHaveCount(0)
      const res = await card.getByTestId('card-dense-row').evaluate(measure, 0)
      // The lead and the field's name ellipsize by design; anything else is a defect.
      expect(res.issues.filter((i) => !/^(card-status-line|card-entry-unmet)/.test(i) && i !== 'card-dense-field: text overflows its box'), `${w}px`).toEqual([])
      for (const id of res.shown) seen.add(id)
    }
    // The sweep crossed the width where the field turns into its `+1`.
    expect([...seen]).toEqual(expect.arrayContaining(['card-dense-field', 'card-dense-field-more']))
  })
}

/**
 * The narrowest card that has room for the `+1`: the ruled minimums and fixed sizes, plus the widths of the text drawn.
 * Text widths follow the platform's system font (the `+1` is 13.1 px on macOS, 14.4 px in the CI image), so the exact
 * width differs by a pixel or two between them and is computed here, never written down. `chrome` is what the card
 * takes beside the row: 22 px (padding and border), 76 px at a coarse pointer (the checkbox and the ⋯ as well).
 */
async function narrowestWithCount(card: import('@playwright/test').Locator, { chrome = 22, chip = false } = {}) {
  const need = await card.getByTestId('card-dense-row').evaluate((row, chip) => {
    const w = (s: string) => row.querySelector(s)?.getBoundingClientRect().width ?? 0
    const ruler = document.createElement('span')
    ruler.style.cssText = 'position:absolute;width:8ch'
    row.querySelector('p')!.appendChild(ruler)
    const eightCh = ruler.getBoundingClientRect().width
    ruler.remove()
    const weight = w('[data-testid="card-weight"]')
    // glyph 12, the +1, the weight and the 20 px owner, 4 px apart
    const right = 12 + 4 + w('[data-drop-id="more"]') + (weight && 4 + weight) + 4 + 20
    // the title: 3rem and a 4 px gap, or with the Reassign chip 8ch, the chip and two 8 px gaps
    return right + (chip ? eightCh + 8 + w('[data-testid="card-needs-reassignment"]') + 8 : 48 + 4)
  }, chip)
  return Math.ceil(need - 0.01) + chrome
}

/** The owner's ruling below that width: the `+1` drops whole; the title's 3rem, the lead and the weight stay. */
async function expectCountGivesWay(card: import('@playwright/test').Locator, w: number, minTitle: number) {
  await setWidth(card, w)
  const res = await card.getByTestId('card-dense-row').evaluate(measure, minTitle)
  expect(res.issues, `${w}px`).toEqual([])
  expect(res.shown, `${w}px`).not.toContain('card-dense-field-more')
  expect(res.shown, `${w}px`).not.toContain('card-dense-field')
  expect(res.shown, `${w}px`).toContain('card-status-line')
  await expect(card.getByTestId('card-dense-field-sr')).toHaveText(`Account: ${LONG}`)
}

// 139 px is the card of a 155 px column. Each digit of the weight takes about 7 px more. `about` is the narrowest
// width in macOS's font (ui-conventions/cards.md); any other font may move it by 2 px at most.
for (const { weight, about, widths } of [
  { weight: 3, about: 139, widths: [142, 155, 223] },
  { weight: 13, about: 145, widths: [148, 155, 229] },
  { weight: 100, about: 153, widths: [155, 183, 242] },
]) {
  test(`the +1 stays beside a lead and a weight of ${weight} (#2924)`, async ({ page }) => {
    const card = await openDense(page, 1440, 0, 155, { card: overdueCard(LONG, { weight }), reassign: false, weightLimit: true })
    const first = await narrowestWithCount(card)
    expect(Math.abs(first - about), `narrowest ${first}px`).toBeLessThanOrEqual(2)
    await expectFieldOrCount(card, [first, first + 1, first + 2, ...widths])
    await expectCountGivesWay(card, first - 1, 48)
    await expect(card.getByTestId('card-weight')).toBeVisible()
  })
}

// Owner ruling 2026-12-28 (#2924): with the Reassign chip, the chip and the title's 8ch (#3314) win over the +1.
test('with the Reassign chip, the chip and the title keep their room and the +1 gives way (#2924, ruled exception)', async ({ page }) => {
  const card = await openDense(page, 1440, 0, 148, { card: overdueCard(LONG) })
  // Twice: with the chip's short form (cards up to 213 px), and again where it has just grown to its word (from 214 px).
  // The narrowest width with the +1 follows the font's 8ch, so it is computed; `to` is a width that has room in any font.
  for (const { from, to } of [{ from: 148, to: 190 }, { from: 214, to: 240 }]) {
    await setWidth(card, from)
    const first = await narrowestWithCount(card, { chip: true })
    expect(first, `narrowest from ${from}px`).toBeGreaterThan(from)
    expect(first, `narrowest from ${from}px`).toBeLessThanOrEqual(to)
    for (const w of [from, Math.floor((from + first) / 2), first - 1]) {
      await expectCountGivesWay(card, w, 56)
      await expect(card.getByTestId('card-needs-reassignment')).toBeVisible()
    }
    for (const w of [first, to]) {
      await setWidth(card, w)
      const res = await card.getByTestId('card-dense-row').evaluate(measure, 56)
      expect(res.issues, `${w}px`).toEqual([])
      expect(res.shown, `${w}px`).toContain('card-needs-reassignment')
      expect(res.shown, `${w}px`).toContain('card-dense-field-more')
    }
  }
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

  // 183 px is the track at 768 and 1024 px viewports with four extra columns.
  for (const widths of [[183, 190], [196, 210, 240, 275]]) {
    test(`the field or its +1 stays beside an Overdue lead, clear of the 44 px ⋯, on cards of ${widths.join(', ')} px (#2924)`, async ({ page }) => {
      const card = await openDense(page, 1024, 4, 0, { card: overdueCard(LONG), reassign: false })
      expect(Math.round((await card.boundingBox())!.width)).toBe(183)
      for (const w of widths) {
        await expectFieldOrCount(card, [w])
        const [more, owner] = [(await card.getByTestId('card-more-actions').boundingBox())!, (await card.locator(OWNER).boundingBox())!]
        expect(more.width, `${w}px`).toBeGreaterThanOrEqual(44)
        expect(more.height, `${w}px`).toBeGreaterThanOrEqual(44)
        expect(owner.x + owner.width, `${w}px: owner clear of the menu`).toBeLessThanOrEqual(more.x + 0.5)
      }
    })
  }

  test('the +1 stays beside a lead and a weight from about 193 px up (#2924)', async ({ page }) => {
    const card = await openDense(page, 1024, 0, 193, { card: overdueCard(LONG, { weight: 3 }), reassign: false, weightLimit: true })
    const first = await narrowestWithCount(card, { chrome: 76 })
    expect(Math.abs(first - 193), `narrowest ${first}px`).toBeLessThanOrEqual(2)
    await expectFieldOrCount(card, [first, first + 1, 206, 287])
    await expectCountGivesWay(card, first - 1, 48)
  })

  test('a short field value actually drawn takes the 44 px row, with the lead still on the title center', async ({ page }) => {
    const card = await openDense(page, 420, 0, 420, { reassign: false })
    await expect(card.getByTestId('card-dense-field')).toBeVisible()
    const res = await card.getByTestId('card-dense-row').evaluate(measure, 56)
    expect(res.issues).toEqual([])
    expect(res.metaHeight).toBe(44)
  })

  test('a field once drawn stays drawn as the card grows: its name gives way, not the value (#2924, #2910)', async ({ page }) => {
    // The slot once kept the full name's width, so a wider card (420-430 px on Linux, 440 px and up on macOS) swapped a
    // value that fits for the +1.
    const card = await openDense(page, 700, 0, 340, { reassign: false })
    let drawn = 0
    for (let w = 340; w <= 520; w += 10) {
      await setWidth(card, w)
      const res = await card.getByTestId('card-dense-row').evaluate(measure, 56)
      // The name ellipsizes, and its text is read at its uncut width; the value is checked on its own below.
      expect(res.issues.filter((m) => m !== 'card-dense-field: text overflows its box'), `${w}px`).toEqual([])
      if (!res.shown.includes('card-dense-field')) { expect(drawn, `${w}px lost the field`).toBe(0); continue }
      drawn++
      const [slot, value] = [(await card.getByTestId('card-dense-field').boundingBox())!, (await card.getByTestId('card-dense-field').getByText('Acme', { exact: true }).boundingBox())!]
      expect(value.x + value.width, `${w}px: value whole`).toBeLessThanOrEqual(slot.x + slot.width + 0.5)
    }
    expect(drawn).toBeGreaterThan(5)
  })

  // 151 px is the 420 px viewport's track; its row content is 75 px after the touch reserves (pl-5 box, 34 px for the ⋯), under
  // 8ch on its own, so only the owner, the chip and the overlays are pinned there.
  for (const c of [{ w: 151, minTitle: 0 }, { w: 240, minTitle: 56 }]) {
    test(`a focused, then selected, card keeps the owner inside and the title clear of the overlays: ${c.w}px card`, async ({ page }) => {
      const card = await openDense(page, 420, 0, c.w)
      const row = card.getByTestId('card-dense-row')
      const check = async () => {
        expect((await row.evaluate(measure, c.minTitle)).issues).toEqual([])
        const boxes = await card.evaluate((el, OWNER) => {
          const r = (s: string) => el.querySelector(s)?.getBoundingClientRect() ?? null
          return { more: r('[data-testid="card-more-actions"]'), owner: r(OWNER), title: r('[data-testid="card-dense-row"] p') }
        }, OWNER)
        expect(boxes.owner).not.toBeNull()
        expect(boxes.more).not.toBeNull()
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
