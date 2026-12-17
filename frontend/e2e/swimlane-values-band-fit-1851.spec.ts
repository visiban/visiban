import type { Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// #1851 — a fully loaded swimlane band (6 Band lane fields, the rollup, 8 swimlane values, a filter
// on so every value carries "of shown") must never run past the board's edge, with +N closed or
// open. Element boxes are measured against the board scroller: the page itself is overflow-hidden
// under the app shell, so a page-level scrollWidth check could never fail here.

const NUMBER_FIELD = {
  id: 5, uid: 'cfuid00005', name: 'Seats', field_type: 'number', choices: [], position: 0, is_required: false,
  help_text: '', number_prefix: '$', number_suffix: '', number_decimals: 0, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}

const laneField = (id: number, name: string, position: number) => ({
  id, uid: `sfuid0000${id}`, name, field_type: 'text', choices: [], position,
  show_on_row: false, is_admin_only: false, is_required: false, help_text: '', band_visibility: 'band',
  number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
})
const LANE_FIELDS = ['Region', 'Owner', 'Segment', 'Tier', 'Renewal', 'Partner'].map((name, i) => laneField(81 + i, name, i))

const LABELS = ['Seats total', 'Average deal', 'Largest deal', 'Smallest deal', 'Open seats', 'Deals counted', 'Pipeline sum', 'Upsell total']
const AGGREGATES = ['sum', 'average', 'max', 'min', 'sum', 'count', 'sum', 'sum'] as const
const DEFINITIONS = LABELS.map((label, i) => ({
  id: i + 1, uid: `cv${i + 1}`, position: i, label, aggregate: AGGREGATES[i], field: AGGREGATES[i] === 'count' ? null : 5,
  card_scope: 'all', scope_label: null, scope_column_ids: [], filter_mode: 'follow', placement: 'swimlane', group_by: 'swimlane', group_field: null, show_on_share_link: false,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}))

const LANES = Array.from({ length: 3 }, (_, i) => ({
  ...SWIMLANE, id: SWIMLANE.id + i * 1000, uid: `lane-values-${i}`, name: `North America ${i}`, position: i,
  custom_field_values: LANE_FIELDS.map((f) => ({ field_definition: f.id, value: `${f.name} value long enough` })),
}))

const RESULTS = DEFINITIONS.map((d, i) => ({
  id: d.id, uid: d.uid, shown_only: true, group_by: 'swimlane' as const, groups: [],
  lanes: LANES.map((l) => ({ swimlane_id: l.id, value: 1234567 + i * 1111, cards: 1, without_number: 0 })),
}))

const BOARD = {
  ...BOARD_FULL, current_user_role: 'member', lane_details_cap: 6, swimlane_rollup_field: 5,
  custom_field_definitions: [NUMBER_FIELD],
  swimlane_custom_field_definitions: LANE_FIELDS,
  swimlanes: LANES,
  cards: LANES.flatMap((l, i) => [
    { ...CARD, id: CARD.id + i * 10, uid: `crd-values-${i}a`, swimlane: l.id, column: COLUMN_TODO.id, priority: 'medium', custom_field_values: [{ field_definition: 5, value: '413000' }] },
    { ...CARD, id: CARD.id + i * 10 + 1, uid: `crd-values-${i}b`, title: `Hidden ${i}`, swimlane: l.id, column: COLUMN_TODO.id, priority: 'low', custom_field_values: [{ field_definition: 5, value: '12' }] },
  ]),
}

async function openBoard(page: Page, width: number, height = 900) {
  await page.setViewportSize({ width, height })
  // A filter on (Priority: medium), so every value reads "… of shown", the longest form.
  await page.addInitScript((id) => {
    localStorage.setItem(`board:${id}:filters`, JSON.stringify({
      search: '', assigneeIds: [], labelIds: [], priorities: ['medium'], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [],
    }))
  }, BOARD.id)
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  await page.route(new RegExp(`/api/v1/boards/${BOARD.id}/computed-values/results/`), (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(RESULTS) }))
  await page.route(new RegExp(`/api/v1/boards/${BOARD.id}/computed-values/(\\?.*)?$`), (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(DEFINITIONS) }))
  await page.goto(`/boards/${BOARD.id}`)
  // Loaded content, not placeholders: the numbers have landed under the filter.
  await expect(page.getByTestId('swimlane-value-number').first()).toBeVisible({ timeout: 10_000 })
  await expect(page.getByTestId('swimlane-value-placeholder')).toHaveCount(0)
  await expect(page.getByTestId('swimlane-value').first()).toContainText('of shown')
}

/** The furthest right any band content reaches past its band, and the band past the scroller's visible width. */
async function bandOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const scroller = document.querySelector('[data-board-scroll]') as HTMLElement
    const edge = scroller.getBoundingClientRect().left + scroller.clientWidth
    let worst = -Infinity
    for (const band of Array.from(document.querySelectorAll<HTMLElement>('[data-testid="swimlane-band"]'))) {
      const b = band.getBoundingClientRect()
      worst = Math.max(worst, b.right - edge)
      for (const el of Array.from(band.querySelectorAll<HTMLElement>('[data-testid="swimlane-band-stats"], [data-testid="swimlane-value"], [data-testid="swimlane-values-toggle"], [data-testid="swimlane-rollup"]'))) {
        const r = el.getBoundingClientRect()
        worst = Math.max(worst, r.right - b.right, r.right - edge)
      }
    }
    return worst
  })
}

async function setAllOpen(page: Page, open: boolean) {
  const toggles = page.getByTestId('swimlane-values-toggle')
  const n = await toggles.count()
  expect(n).toBe(LANES.length)
  for (let i = 0; i < n; i++) {
    const t = toggles.nth(i)
    if ((await t.getAttribute('aria-expanded')) !== String(open)) await t.click()
    await expect(t).toHaveAttribute('aria-expanded', String(open))
  }
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
}

for (const width of [2560, 1920, 1440, 1024]) {
  test(`a fully loaded band stays inside the board at ${width}px, with +N closed and open`, async ({ page }) => {
    await openBoard(page, width)
    await setAllOpen(page, false)
    await expect(page.getByTestId('swimlane-value')).toHaveCount(LANES.length * 2)
    expect(await bandOverflow(page)).toBeLessThanOrEqual(0.5)
    await setAllOpen(page, true)
    await expect(page.getByTestId('swimlane-value')).toHaveCount(LANES.length * 8)
    expect(await bandOverflow(page)).toBeLessThanOrEqual(0.5)
    // The band grew to hold the wrapped values; the next lane's band still starts below it.
    const bands = page.getByTestId('swimlane-band')
    const first = (await bands.nth(0).boundingBox())!
    const second = (await bands.nth(1).boundingBox())!
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height - 1)
  })
}

test('the board keeps a focused card clear of the tallest wrapped band (scroll padding follows it)', async ({ page }) => {
  await openBoard(page, 1024)
  /** The scroller's scroll-padding-top less the header and 8px: the band height it clears. */
  const padded = () => page.evaluate(() => {
    const scroller = document.querySelector('[data-board-scroll]') as HTMLElement
    const header = parseFloat(getComputedStyle(scroller).getPropertyValue('--board-header-h'))
    return parseFloat(getComputedStyle(scroller).scrollPaddingTop) - header - 8
  })
  const tallest = () => page.evaluate(() => Math.max(
    ...Array.from(document.querySelectorAll<HTMLElement>('[data-testid="swimlane-band"]')).map((b) => b.getBoundingClientRect().height),
  ))
  for (const open of [false, true]) {
    await setAllOpen(page, open)
    const band = await tallest()
    expect(band).toBeGreaterThan(38)
    await expect.poll(padded).toBe(Math.ceil(band))
  }
})

// #3226 — the design's two limits for a band under load at 1024px: the lane name keeps at least 14
// characters visible ("North America 0" is 15) and the closed band wraps to two lines at most (60px).
test('at 1024px the lane name keeps 14 characters and a closed band is two lines at most', async ({ page }) => {
  await openBoard(page, 1024)
  await setAllOpen(page, false)
  const names = page.getByTestId('swimlane-name')
  const n = await names.count()
  expect(n).toBe(LANES.length)
  for (let i = 0; i < n; i++) {
    // Truncation is allowed under this load, but the box must still hold the first 14 characters.
    const m = await names.nth(i).evaluate((el) => {
      const cs = getComputedStyle(el)
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
      return { text: el.textContent ?? '', box: el.clientWidth, fourteen: ctx.measureText((el.textContent ?? '').slice(0, 14)).width }
    })
    expect(m.text.length).toBeGreaterThanOrEqual(14)
    expect(m.box).toBeGreaterThanOrEqual(Math.floor(m.fourteen))
  }
  const bands = page.getByTestId('swimlane-band')
  for (let i = 0; i < n; i++) expect((await bands.nth(i).boundingBox())!.height).toBeLessThanOrEqual(60.5)
})

test('the measurement fails when the values cannot wrap (proof the check can fail)', async ({ page }) => {
  await openBoard(page, 1440)
  await setAllOpen(page, true)
  // Inject the pre-fix layout: one unwrapping line that may not shrink.
  await page.evaluate(() => {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-testid="swimlane-values"]'))) el.style.flexWrap = 'nowrap'
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-testid="swimlane-band-stats"]'))) el.style.flexShrink = '0'
  })
  expect(await bandOverflow(page)).toBeGreaterThan(0.5)
})

test('on a 390px phone the values line wraps inside the screen, with +N closed and open', async ({ page }) => {
  await openBoard(page, 390, 844)
  const measure = () => page.evaluate(() => {
    let worst = -Infinity
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-testid="phone-lane-values"], [data-testid="swimlane-value"], [data-testid="swimlane-values-toggle"]'))) {
      worst = Math.max(worst, el.getBoundingClientRect().right - document.documentElement.clientWidth)
    }
    return worst
  })
  await setAllOpen(page, false)
  expect(await measure()).toBeLessThanOrEqual(0.5)
  await setAllOpen(page, true)
  expect(await measure()).toBeLessThanOrEqual(0.5)
  // The once-per-session line shows on a phone too.
  await expect(page.getByTestId('swimlane-values-filter-note')).toHaveText('Swimlane values now count shown cards only, marked “of shown”.')
})
