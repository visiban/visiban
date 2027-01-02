import AxeBuilder from '@axe-core/playwright'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { measureCompact } from './rowGeometry'
import { BOARD_FULL, BOARD_USER, CARD_BUSY, COLUMN_TODO } from './fixtures/board'

// #3317 (closes #3316): the Compact row never overprints, never wraps, keeps the owner inside the card and last, keeps
// the title floor, and drops whole. One realistic deal carries everything: overdue + Reassign + stale + two pinned
// values + three labels + owner.
const DEAL = {
  ...CARD_BUSY,
  title: 'Mumbai logistics renewal and expansion',
  due_date: '2020-01-01',
  is_stale: true,
  last_moved_at: '2026-03-01T00:00:00Z',
  assignee: BOARD_USER,
  blocker_count: 0, is_blocked: false, blocked_at: null,
  labels: [
    { id: 901, uid: 'lbl0000901', name: 'Enterprise', color: '#3366ff' },
    { id: 902, uid: 'lbl0000902', name: 'Renewal', color: '#22aa55' },
    { id: 903, uid: 'lbl0000903', name: 'Pilot', color: '#aa2255' },
  ],
  custom_field_values: [{ field_definition: 950, value: '120000' }, { field_definition: 951, value: 'Commit' }],
}
const FIELD_BASE = {
  uid: 'cfuid0000950', position: 0, choices: [] as string[], show_on_card: true, is_required: false, help_text: '', number_decimals: null,
  choice_colors: {}, threshold_direction: '', threshold_warn: null, threshold_alert: null, number_prefix: '', number_suffix: '',
  threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z', number_style: 'plain',
}
const FIELDS = [
  { ...FIELD_BASE, id: 950, name: 'Deal value', field_type: 'number', number_prefix: '$' },
  { ...FIELD_BASE, id: 951, uid: 'cfuid0000951', position: 1, name: 'Forecast', field_type: 'dropdown', choices: ['Commit', 'Best case'] },
]
type Page = import('@playwright/test').Page

async function openCompact(page: Page, opts: { width: number; height?: number; density?: string; columns?: number; cards?: Record<string, unknown>[]; reassign?: boolean }) {
  await page.setViewportSize({ width: opts.width, height: opts.height ?? 900 })
  await page.addInitScript(() => localStorage.setItem('user:prefs:card-layout', 'compact'))
  await routeAuth(page)
  const cards = opts.cards ?? [DEAL]
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/needs-reassignment/`, (route) =>
    route.fulfill({ json: { board: BOARD_FULL.id, count: opts.reassign === false ? 0 : cards.length, cards: (opts.reassign === false ? [] : cards).map((c) => ({ card_id: c.id, reason: 'no_access' })) } }))
  const extraCount = Math.max(0, (opts.columns ?? BOARD_FULL.columns.length) - BOARD_FULL.columns.length)
  const extra = Array.from({ length: extraCount }, (_, i) => ({ ...COLUMN_TODO, id: 20 + i, uid: `colextra${i}x`, name: `Extra ${i + 1}`, position: 5 + i }))
  const columns = opts.columns && opts.columns < BOARD_FULL.columns.length ? BOARD_FULL.columns.slice(0, opts.columns) : [...BOARD_FULL.columns, ...extra]
  await routeBoard(page, { ...BOARD_FULL, card_density: opts.density ?? 'standard', columns, cards, custom_field_definitions: FIELDS } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
}

async function setWidth(card: import('@playwright/test').Locator, w: number) {
  await card.evaluate((el, w) => { el.style.transition = 'none'; el.style.width = `${w}px`; el.style.minWidth = `${w}px`; el.style.maxWidth = `${w}px` }, w)
  await card.page().evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r())))))
}

// The title's floor yields only to the flag, ⇄ and owner (about 70 px with gaps) and the row's padding (18 px; touch 64 more).
const floorAt = (w: number, floor: number, touch: boolean) => Math.max(0, Math.min(floor, w - 18 - (touch ? (w < 168 ? 12 : 64) : 0) - 70))
const CASES = [
  ...[108, 148, 153, 167, 168, 248, 280, 320, 357].map((w) => ({ density: 'standard', w, floor: 120, height: 30 })),
  ...[192, 214, 236].map((w) => ({ density: 'dense', w, floor: 104, height: 26 })),
  // Comfortable's row is 36 px tall (it was never asserted before).
  ...[320, 357].map((w) => ({ density: 'comfortable', w, floor: 120, height: 36 })),
]

for (const touch of [false, true]) {
  test.describe(touch ? 'coarse pointer (touch)' : 'fine pointer (mouse)', () => {
    if (touch) test.use({ hasTouch: true, isMobile: true })
    // #3328: under 168 px the touch reserves shrink (pl-3, pr-0) and the ⋯ hides, so the row fits at 108 / 148 / 153 / 167.
    for (const c of CASES) {
      test(`${c.density} ${c.w} px: one line, no overlap, owner last and inside, title floor`, async ({ page }) => {
        await openCompact(page, { width: 1440, density: c.density })
        const card = page.locator(`[data-card-id="${DEAL.id}"]`)
        await expect(card.getByTestId('card-compact-row')).toBeVisible({ timeout: 10_000 })
        await setWidth(card, c.w)
        const res = await card.getByTestId('card-compact-row').evaluate(measureCompact, floorAt(c.w, c.floor, touch))
        expect(res.issues).toEqual([])
        // The glyph, ⇄ and owner never drop.
        expect(res.shown).toEqual(expect.arrayContaining(['card-compact-signal-glyph', 'card-compact-title', 'card-owner']))
        expect(res.shown.some((id) => id === 'card-needs-reassignment' || id === 'card-reassign-short-form')).toBe(true)
        // +N must show once a value is hidden and the row can hold it beside the floor, the never-dropping flag, ⇄ and owner
        // (the planner's numbers: floor + 70 + the 22 px `+N` and its gap) inside the card's padding (18, touch 64 more).
        if (res.hiddenValue && c.w - 18 - (touch ? (c.w < 168 ? 12 : 64) : 0) >= c.floor + 70 + 22) expect(res.more).toBe(true)
        if (touch) {
          expect(res.cardHeight).toBeGreaterThanOrEqual(46)
          // ⋯ More actions is hidden under 168 px on touch and back at 168 (#3328).
          const more = card.getByTestId('card-more-actions')
          if (c.w < 168) await expect(more).toBeHidden()
          else await expect(more).toBeVisible()
        }
        else expect(Math.round(res.cardHeight)).toBe(c.height)
      })
    }
  })
}

// Owner decision 1: from 320 px a card with at most one signal keeps two values (the word gives way first).
for (const density of ['standard', 'dense'] as const) {
  test(`${density} 320 px, one signal (Overdue only): two value chips stay visible`, async ({ page }) => {
    const ONE = { ...DEAL, is_stale: false, last_moved_at: new Date().toISOString(), updated_at: new Date().toISOString() }
    await openCompact(page, { width: 1440, density, cards: [ONE], reassign: false })
    const card = page.locator(`[data-card-id="${DEAL.id}"]`)
    await expect(card.getByTestId('card-compact-row')).toBeVisible({ timeout: 10_000 })
    await setWidth(card, 320)
    const res = await card.getByTestId('card-compact-row').evaluate(measureCompact, 0)
    expect(res.issues).toEqual([])
    expect(res.shown).toEqual(expect.arrayContaining(['card-compact-signal-glyph', 'card-compact-v1', 'card-compact-v2']))
    expect(res.shown).not.toContain('card-compact-signal-word')
  })
}

test('the signal glyph sits at the same x on every flagged card in a cell, and the card is axe-clean', async ({ page }) => {
  const second = { ...DEAL, id: DEAL.id + 1, uid: 'card3317b', title: 'Short', is_stale: false, due_date: null, blocker_count: 1, is_blocked: true, position: 1 }
  await openCompact(page, { width: 1440, cards: [DEAL, second] })
  const rows = page.getByTestId('card-compact-row')
  await expect(rows).toHaveCount(2, { timeout: 10_000 })
  const xs = await Promise.all([0, 1].map(async (i) => (await rows.nth(i).evaluate(measureCompact, 0)).glyphX))
  expect(xs[0]).not.toBeNull()
  expect(xs[0]).toBeCloseTo(xs[1]!, 0)
  const results = await new AxeBuilder({ page }).include('[data-card-id]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(results.violations.map((v) => v.id)).toEqual([])
})

// Across counts: the cell decides, no cap. Big screens: six columns, one lane (the issue's big-screen table).
const SWEEP = [
  { width: 2560, height: 1440, standard: 1, dense: 2 },
  { width: 3008, height: 1692, standard: 1, dense: 2 },
  { width: 3840, height: 2160, standard: 2, dense: 3 },
]
for (const s of SWEEP) {
  for (const density of ['standard', 'dense'] as const) {
    test(`${s.width} wide, six columns, ${density}: ${s[density]} across`, async ({ page }) => {
      await openCompact(page, { width: s.width, height: s.height, density, columns: 6 })
      const grid = page.locator('[data-compact-grid]').first()
      await expect(grid).toBeVisible({ timeout: 10_000 })
      const tracks = await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)
      expect(tracks).toBe(s[density])
    })
  }
}

for (const width of [1440, 768]) {
  test(`${width} wide: every Compact card fits its track (no overflow)`, async ({ page }) => {
    await openCompact(page, { width })
    const card = page.locator(`[data-card-id="${DEAL.id}"]`)
    await expect(card.getByTestId('card-compact-row')).toBeVisible({ timeout: 10_000 })
    const res = await card.getByTestId('card-compact-row').evaluate(measureCompact, 0)
    expect(res.issues).toEqual([])
    const fits = await card.evaluate((el) => el.getBoundingClientRect().right <= (el.closest('[data-compact-grid]') as HTMLElement).getBoundingClientRect().right + 0.5)
    expect(fits).toBe(true)
  })
}
