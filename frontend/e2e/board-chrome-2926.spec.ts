import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'
import { BOARD_TOOLBAR_WIDE_PX } from '../src/utils/showChips'

// #2926 — board chrome phase 1: the one toolbar row (and where it wraps), the 390px check folded in
// from #2763, and the sticky lane bands' handoff at lane boundaries, with Details open and with a
// collapsed lane. Geometry, so it runs in a real browser; jsdom cannot lay out sticky elements.

const LANES = ['Alpha', 'Bravo', 'Charlie'].map((name, i) => ({ ...SWIMLANE, id: i + 1, uid: `lane0000${i + 1}x`, name, position: i, wip_limit: 50 }))
const CARDS = LANES.flatMap((lane, li) =>
  Array.from({ length: 10 }, (_, k) => ({
    ...CARD, id: 100 + li * 20 + k, uid: `c${li}${String(k).padStart(9, '0')}`, title: `${lane.name} card ${k + 1}`, swimlane: lane.id, position: k, due_date: null,
  })),
)

async function openBoard(page: Page, columns: typeof BOARD_FULL.columns = BOARD_FULL.columns, query = '') {
  await routeAuth(page)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_FULL, columns, swimlanes: LANES, cards: CARDS }) }),
  )
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  // The board search (?f_search=) is a debounced server read; whether it is sent before the test ends is a
  // race, and an unanswered one fails the #2533 api guard. Answer it with no matches (#3020 fix-mr).
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/?*search=*`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  )
  await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
  await page.goto(`/boards/${BOARD_FULL.id}${query}`)
  await expect(page.getByText('Alpha card 1').first()).toBeVisible({ timeout: 10_000 })
}

const laneOf = (page: Page, name: string) => page.locator(`[data-swimlane-id="${LANES.find((l) => l.name === name)!.id}"]`).first()
const band = (page: Page, name: string) => laneOf(page, name).getByTestId('swimlane-band')
const box = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())!

/** Scrolls the board so `name`'s band would sit `past` px above the header's bottom edge. */
async function scrollBandTo(page: Page, name: string, past: number) {
  const headerBottom = (await box(page.getByTestId('board-header-row'))).y + (await box(page.getByTestId('board-header-row'))).height
  const wrapperTop = (await box(laneOf(page, name))).y
  await page.locator('[data-board-scroll]').evaluate((el, d) => { el.scrollTop += d }, wrapperTop - headerBottom + past)
  return headerBottom
}

test.describe('board toolbar row (#2926)', () => {
  test(`one line at ${BOARD_TOOLBAR_WIDE_PX}px; below it the chips and count take a second line`, async ({ page }) => {
    await page.setViewportSize({ width: BOARD_TOOLBAR_WIDE_PX, height: 800 })
    await openBoard(page)
    const controls = page.getByTestId('board-controls')
    const chips = controls.getByRole('group', { name: 'Show', exact: true })
    const filters = controls.locator('[data-filters-trigger]')
    await expect(page.getByTestId('board-toolbar-second-line')).toHaveCount(0)
    const centre = async (l: typeof chips) => { const b = await box(l); return b.y + b.height / 2 }
    expect(Math.abs((await centre(chips)) - (await centre(filters)))).toBeLessThanOrEqual(4)
    await expect(controls.getByRole('button', { name: /^Lanes \(shared\): Board order/ })).toBeVisible()
    await expect(controls.getByTestId('board-count')).toHaveText(`${CARDS.length} cards · 3 lanes`)
    // #3025: the admin's "+ Column" after View is shown, and never pushes Filters off the chips' line.
    await expect(controls.getByRole('button', { name: 'Add column', exact: true })).toBeVisible()

    await page.setViewportSize({ width: BOARD_TOOLBAR_WIDE_PX - 1, height: 800 })
    const second = page.getByTestId('board-toolbar-second-line')
    await expect(second).toBeVisible()
    await expect(second.getByRole('group', { name: 'Show', exact: true })).toBeVisible()
    expect(await centre(filters)).toBeLessThan(await centre(second.getByRole('group', { name: 'Show', exact: true })))
    // Nothing scrolls sideways inside the row.
    expect(await controls.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })

  // #3025 (owner, 2026-12-11): when the end slot wraps to a second line, "+ Column" sits at that line's right end, under View.
  for (const width of [1280, 1440]) {
    test(`${width}px with a filter active: "+ Column" is at the right end of the toolbar row`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await openBoard(page, BOARD_FULL.columns, '?f_priorities=medium&f_search=card')
      const controls = page.getByTestId('board-controls')
      const add = controls.getByTestId('toolbar-add-column')
      await expect(add).toBeVisible()
      const a = await box(add)
      const row = await box(controls)
      // Wrapped to the second line or not, the button's right edge is the toolbar row's right end.
      expect(a.x + a.width).toBeGreaterThan(row.x + row.width - 24)
    })
  }

  test('390px: the toolbar never scrolls the page sideways (#2763)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await openBoard(page)
    for (const id of ['board-toolbar']) {
      expect(await page.getByTestId(id).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  // #2763: the page-level check above cannot fail under the app shell (it is overflow-hidden), so measure the
  // toolbar's own box: no control may end past the toolbar's right edge, and the row itself fits the viewport.
  test('390px: no control in the toolbar row ends past the toolbar box (#2763)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await openBoard(page)
    // Loaded content first: openBoard waited for the cards, and the toolbar has its buttons by then.
    await expect(page.getByTestId('board-toolbar').getByRole('button').first()).toBeVisible()
    const toolbar = await box(page.getByTestId('board-toolbar'))
    expect(toolbar.x + toolbar.width).toBeLessThanOrEqual(390 + 1)
    const overshoot = await page.getByTestId('board-toolbar').evaluate((el) => {
      const right = el.getBoundingClientRect().right
      return Array.from(el.querySelectorAll('button, [role="group"], input'))
        .map((c) => ({ right: c.getBoundingClientRect(), name: c.getAttribute('aria-label') ?? c.textContent ?? '' }))
        .filter((c) => c.right.width > 0 && c.right.right > right + 1)
        .map((c) => c.name.slice(0, 40))
    })
    expect(overshoot).toEqual([])
  })
})

test.describe('sticky lane bands (#2926)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await openBoard(page)
  })

  test('Details opened while the band is already stuck appears directly under it, inside the viewport (#2953)', async ({ page }) => {
    // A short window so the board scrolls before Details is open: the band is stuck first, then Details is clicked.
    await page.setViewportSize({ width: 1280, height: 420 })
    const headerBottom = await scrollBandTo(page, 'Alpha', 60)
    expect(await page.locator('[data-board-scroll]').evaluate((e) => e.scrollTop)).toBeGreaterThan(0)
    // A real mouse click at the toggle's position, as a user does: Playwright's own click re-scrolls the board to the top.
    const toggle = await box(band(page, 'Alpha').getByTestId('swimlane-fields-toggle'))
    await page.mouse.click(toggle.x + toggle.width / 2, toggle.y + toggle.height / 2)
    const details = laneOf(page, 'Alpha').getByTestId('swimlane-details')
    await expect(details).toBeVisible()
    const alpha = await box(band(page, 'Alpha'))
    expect(Math.abs(alpha.y - (headerBottom - 1))).toBeLessThanOrEqual(1.5)
    const panel = await box(details)
    expect(Math.abs(panel.y - (alpha.y + alpha.height - 1))).toBeLessThanOrEqual(1.5)
    const vh = page.viewportSize()!.height
    expect(panel.y).toBeGreaterThanOrEqual(headerBottom - 1.5)
    expect(panel.y + panel.height).toBeLessThanOrEqual(vh)

    // The next band pushes both off; they never stack.
    await scrollBandTo(page, 'Bravo', 20)
    const alpha2 = await box(band(page, 'Alpha'))
    const bravo = await box(band(page, 'Bravo'))
    expect(Math.abs(bravo.y - (headerBottom - 1))).toBeLessThanOrEqual(1.5)
    expect(alpha2.y + alpha2.height).toBeLessThanOrEqual(bravo.y + 1)
    const panel2 = await box(details)
    expect(panel2.y + panel2.height).toBeLessThanOrEqual(bravo.y + 1.5)
  })

  test('a band that is not stuck: its open Details sits right under it (#2953)', async ({ page }) => {
    await band(page, 'Alpha').getByTestId('swimlane-fields-toggle').click()
    const details = laneOf(page, 'Alpha').getByTestId('swimlane-details')
    await expect(details).toBeVisible()
    const alpha = await box(band(page, 'Alpha'))
    const panel = await box(details)
    expect(Math.abs(panel.y - (alpha.y + alpha.height - 1))).toBeLessThanOrEqual(1.5)
  })

  test('a collapsed lane\'s band pins under the column headers at a scrolled position and hands off to the next lane', async ({ page }) => {
    await page.getByRole('button', { name: 'Collapse Bravo' }).click()
    const bravoBand = band(page, 'Bravo')
    expect(await bravoBand.evaluate((el) => getComputedStyle(el).position)).toBe('sticky')
    // Bravo's band is 20px past the header's bottom edge: a sticky band sits at it, an ordinary one has scrolled up.
    const headerBottom = await scrollBandTo(page, 'Bravo', 20)
    const pinned = await box(bravoBand)
    expect(Math.abs(pinned.y - (headerBottom - 1))).toBeLessThanOrEqual(1.5)
    await scrollBandTo(page, 'Charlie', 10)
    const bravo = await box(bravoBand)
    const charlie = await box(band(page, 'Charlie'))
    expect(Math.abs(charlie.y - (headerBottom - 1))).toBeLessThanOrEqual(1.5)
    expect(bravo.y + bravo.height).toBeLessThanOrEqual(charlie.y + 1)
  })

  test('the column header row is 36px with no sub-columns', async ({ page }) => {
    expect(Math.round((await box(page.getByTestId('board-header-row'))).height)).toBe(36)
  })
})

test.describe('column header with a split column (#2926)', () => {
  test('the column header row is 56px when a column draws a sub-column line', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    const columns = BOARD_FULL.columns.map((c, i) => (i === 0
      ? { ...c, sub_columns: [{ id: 901, uid: 'sub000000001', position: 0, name: 'Doing' }, { id: 902, uid: 'sub000000002', position: 1, name: 'Review' }] }
      : c))
    await openBoard(page, columns)
    await expect(page.locator('[data-board-scroll]')).toHaveAttribute('data-header-variant', 'sub-line')
    expect(Math.round((await box(page.getByTestId('board-header-row'))).height)).toBe(56)
  })
})

// #2926 round 2 (BLOCKER): the collapsed strip is a direct item of the fixed-height header row; its old
// column layout (py-3, vertical label) was clipped to the color dot. Its count must be drawn inside the
// row, in both header variants.
async function expectCollapsedCountInsideRow(page: Page) {
  await page.getByRole('button', { name: 'Collapse column To Do' }).click()
  const strip = page.getByTestId('board-header-row').getByTestId('collapsed-column-header')
  const count = strip.getByTestId('collapsed-column-count')
  await expect(count).toBeVisible()
  const row = await box(page.getByTestId('board-header-row'))
  const s = await box(strip)
  const c = await box(count)
  expect(c.height).toBeGreaterThan(0)
  expect(c.y).toBeGreaterThanOrEqual(row.y)
  expect(c.y + c.height).toBeLessThanOrEqual(row.y + row.height)
  // ...and inside the strip itself, which clips (overflow-hidden): a count outside it is invisible.
  expect(c.y).toBeGreaterThanOrEqual(s.y)
  expect(c.y + c.height).toBeLessThanOrEqual(s.y + s.height)
  expect(c.x).toBeGreaterThanOrEqual(s.x)
  expect(c.x + c.width).toBeLessThanOrEqual(s.x + s.width)
}

test.describe('collapsed column header (#2926)', () => {
  test('36px row: the collapsed column\'s count is drawn inside the header row', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await openBoard(page)
    await expectCollapsedCountInsideRow(page)
  })

  test('56px row: the collapsed column\'s count is drawn inside the header row', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    const columns = BOARD_FULL.columns.map((c, i) => (i === 1
      ? { ...c, sub_columns: [{ id: 901, uid: 'sub000000001', position: 0, name: 'Doing' }, { id: 902, uid: 'sub000000002', position: 1, name: 'Review' }] }
      : c))
    await openBoard(page, columns)
    await expect(page.locator('[data-board-scroll]')).toHaveAttribute('data-header-variant', 'sub-line')
    await expectCollapsedCountInsideRow(page)
  })
})

// #2939 — the header layout fits its fixed height exactly, so nothing may overflow it. Per variant:
// the row and each header cell it holds (a 24px icon button may poke out of the 20px name line inside a cell; the cell's own box is what clips) report scrollHeight <= clientHeight (an overflow is clipped or bleeds
// into the sticky lane band below).
const SPLIT_COLUMNS = BOARD_FULL.columns.map((c, i) => (i === 0
  ? { ...c, sub_columns: [{ id: 901, uid: 'sub000000001', position: 0, name: 'Doing' }, { id: 902, uid: 'sub000000002', position: 1, name: 'Review' }] }
  : c))

async function expectHeaderFits(page: Page, expectedHeight: number) {
  const row = page.getByTestId('board-header-row')
  expect(Math.round((await box(row)).height)).toBe(expectedHeight)
  const overflowing = await row.evaluate((el) => [el, ...Array.from(el.children)]
    .filter((n) => n.scrollHeight > n.clientHeight)
    .map((n) => `${n.getAttribute('data-testid') ?? n.tagName}: ${n.scrollHeight} > ${n.clientHeight}`))
  expect(overflowing).toEqual([])
}

const FIT_VARIANTS = [
  { name: '36px, no sub-columns', columns: undefined, height: 36 },
  { name: '56px, sub-column line', columns: SPLIT_COLUMNS, height: 56 },
]

test.describe('column header exact fit, fine pointer (#2939)', () => {
  for (const v of FIT_VARIANTS) {
    test(`${v.name}: expanded headers do not overflow the row`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      await openBoard(page, v.columns)
      await expectHeaderFits(page, v.height)
    })

    test(`${v.name}: with a collapsed strip nothing overflows the row`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      await openBoard(page, v.columns)
      await page.getByRole('button', { name: 'Collapse column To Do' }).click()
      await expect(page.getByTestId('collapsed-column-header')).toBeVisible()
      await expectHeaderFits(page, v.height)
    })
  }
})

test.describe('column header exact fit, coarse pointer (#2939)', () => {
  test.use({ hasTouch: true })
  const COARSE = [
    { name: '60px, no sub-columns', columns: undefined, height: 60 },
    { name: '80px, sub-column line', columns: SPLIT_COLUMNS, height: 80 },
  ]
  for (const v of COARSE) {
    test(`${v.name}: expanded headers and a collapsed strip do not overflow the row`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      await openBoard(page, v.columns)
      await expectHeaderFits(page, v.height)
      // Coarse pointer: since #2843 Collapse lives in the column kebab, not a header button.
      await page.getByRole('button', { name: 'Actions for column "To Do"' }).click()
      await page.getByRole('menuitem', { name: 'Collapse column' }).click()
      await expect(page.getByTestId('collapsed-column-header')).toBeVisible()
      await expectHeaderFits(page, v.height)
    })
  }
})
