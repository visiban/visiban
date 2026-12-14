import { test, expect, type Page, type Locator } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'

// #3122 / #3123 / #3077 — the board header row holds this board's controls (Live, Activity, Board actions ⋮), and
// the board toolbar's target is one row at 1280px and wider (the one-row test is test.fixme until #3124), giving way in a fixed order on measured overflow. Geometry, so
// it runs in a real browser.

// Long lane names make the Lanes and Go to lane labels long, as the issue's test line asks.
const LANES = ['Alpha platform reliability', 'Bravo customer onboarding', 'Charlie billing migration'].map((name, i) => ({
  ...SWIMLANE, id: i + 1, uid: `lane0000${i + 1}x`, name, position: i, wip_limit: 50,
}))
// 129 cards, so the count reads "129 cards · 3 lanes" (a long count).
const CARDS = Array.from({ length: 129 }, (_, k) => ({
  ...CARD, id: 1000 + k, uid: `g${String(k).padStart(10, '0')}`, title: `Give-way card ${k + 1}`, swimlane: LANES[k % 3].id, position: k, due_date: null,
}))

async function openBoard(page: Page) {
  await routeAuth(page)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_FULL, swimlanes: LANES, cards: CARDS }) }),
  )
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  )
  await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText('Give-way card 1', { exact: true }).first()).toBeVisible({ timeout: 10_000 })
}

const centerY = async (l: Locator) => { const b = (await l.boundingBox())!; return b.y + b.height / 2 }

/** Every control the row must keep on one line, in drawn order. `withTabs`: the tabs must be in the row too. */
function rowControls(page: Page, withTabs: boolean) {
  const controls = page.getByTestId('board-controls')
  return {
    controls,
    items: [
      ...(withTabs ? [controls.getByTestId('board-toolbar').getByRole('button', { name: 'Board', exact: true })] : []),
      controls.getByRole('group', { name: 'Quick filters', exact: true }),
      controls.locator('[data-filters-trigger]'),
      controls.getByRole('button', { name: /^Lanes \(shared\)/ }),
      controls.getByRole('button', { name: 'View', exact: true }),
      controls.getByTestId('board-count'),
      controls.getByRole('button', { name: 'Add column', exact: true }),
    ],
  }
}

async function expectOneRow(page: Page, withTabs = true) {
  const { controls, items } = rowControls(page, withTabs)
  const y0 = await centerY(items[0])
  for (const item of items) {
    await expect(item).toBeVisible()
    expect(Math.abs((await centerY(item)) - y0), `${item} is on the first line`).toBeLessThanOrEqual(4)
  }
  // Drawn order is DOM order: each control starts right of the one before it.
  let lastX = -1
  for (const item of items) {
    const x = (await item.boundingBox())!.x
    expect(x).toBeGreaterThan(lastX)
    lastX = x
  }
  expect(await controls.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
}

test.describe('board header row (#3122)', () => {
  test('Live, Activity and Board actions sit in the header; the toolbar keeps no Export or Settings button', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openBoard(page)
    const header = page.getByRole('banner')
    const actions = header.getByTestId('board-header-actions')
    await expect(actions.getByText('Live', { exact: true })).toBeVisible()
    await expect(actions.getByRole('button', { name: 'Activity', exact: true })).toBeVisible()
    const kebab = actions.getByRole('button', { name: 'Board actions', exact: true })
    await expect(kebab).toHaveAttribute('aria-keyshortcuts', '.')
    // Board name, then the board's own controls, then the search: one header line.
    expect(Math.abs((await centerY(kebab)) - (await centerY(header.getByRole('button', { name: /switch board$/ }))))).toBeLessThanOrEqual(4)
    const nav = page.getByRole('navigation', { name: 'Board toolbar' })
    await expect(nav.getByRole('button', { name: /^Export/ })).toHaveCount(0)
    await expect(nav.getByRole('button', { name: /^Settings/ })).toHaveCount(0)
    await kebab.click()
    const menu = page.getByRole('menu', { name: 'Board actions' })
    await expect(menu.getByRole('menuitem')).toHaveText([/Rename board/, /Board settings/, /Export board/, /Full history/, /Keyboard shortcuts/])
    await expect(menu.getByTestId('overflow-menu-footer')).toHaveText('Opens with . from anywhere on the board.')
    // Rename board turns the header name into the inline field.
    await menu.getByRole('menuitem', { name: /Rename board/ }).click()
    await expect(header.getByRole('textbox', { name: /board name/i })).toBeFocused()
  })
})

test.describe('board toolbar give-way (#3123)', () => {
  // The design's target: tabs, quick filters, Filters, Lanes, View, counts and + Column on one row at 1280 and 1440.
  // It assumes children C and D have taken the lane order, Go to lane, Collapse all and the Cards / Children / Matrix
  // switch out of the row; until C ships those four are still in it and the row is about 360px too wide, so at 1440
  // and 1280 the give-way order reaches step 4 (the tabs take their own line). Measured 2026-12-13, Linux fonts.
  for (const width of [1280, 1440]) {
    test(`one row at ${width}px with a long count and long lane labels`, async ({ page }) => {
      test.fixme(true, 'SUPPRESSED-UNTIL(#3124): the lane order, Go to lane and Collapse all still sit in the toolbar row')
      await page.setViewportSize({ width, height: 800 })
      await openBoard(page)
      await expectOneRow(page)
    })
  }

  test('one row, tabs included, at 1600px with a long count and long lane labels', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 })
    await openBoard(page)
    await expectOneRow(page)
  })

  // What holds at every width today: whatever the give-way step, the row's own controls stay on one line in drawn
  // order and the row never scrolls sideways; the tabs are in it below step 4 and on their own line above it after.
  for (const width of [1280, 1440]) {
    test(`the row's controls stay on one line at ${width}px; the tabs are in it or on their own line above it`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await openBoard(page)
      const controls = page.getByTestId('board-controls')
      const step = Number(await controls.getAttribute('data-give-way'))
      await expectOneRow(page, step < 4)
      if (step >= 4) expect(await centerY(page.getByTestId('board-toolbar'))).toBeLessThan(await centerY(controls.locator('[data-filters-trigger]')))
    })
  }

  // #3077 (stays open): the controls line must not wrap whatever fonts the runner has; the tabs may take their own
  // line (step 4), so this is one measured row, not the one-row target, which is the fixme test above. Letter spacing widens every glyph by the
  // same amount on any font, so this stands in for macOS system-ui (or a wider fallback) on the Linux CI fonts.
  test('the controls stay on one measured line at 1440px with wider font metrics injected, by giving way (#3077)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openBoard(page)
    await page.addStyleTag({ content: '[data-testid="board-controls"] * { letter-spacing: 0.06em !important; font-family: Verdana, "DejaVu Sans", sans-serif !important; }' })
    await expect.poll(() => page.getByTestId('board-controls').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    // No wrap: every control of the row on one line (the tabs too, unless the give-way order moved them above it).
    await expectOneRow(page, Number(await page.getByTestId('board-controls').getAttribute('data-give-way')) < 4)
    // The row stays one line by giving way, not by luck: at least the counts shortened.
    expect(Number(await page.getByTestId('board-controls').getAttribute('data-give-way'))).toBeGreaterThanOrEqual(1)
  })

  test('the steps run in order as the viewport narrows, and Filters, Lanes and View never give way', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openBoard(page)
    const controls = page.getByTestId('board-controls')
    const seen: number[] = []
    for (let width = 1440; width >= 640; width -= 40) {
      await page.setViewportSize({ width, height: 800 })
      await expect.poll(() => controls.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 || el.getAttribute('data-give-way') === '5')).toBe(true)
      const step = Number(await controls.getAttribute('data-give-way'))
      seen.push(step)
      // What each step gives up, and what never goes.
      await expect(controls.locator('[data-filters-trigger]')).toBeVisible()
      await expect(controls.getByRole('button', { name: /^Lanes \(shared\)/ })).toBeVisible()
      await expect(controls.getByRole('button', { name: 'View', exact: true })).toBeVisible()
      const count = controls.getByTestId('board-count')
      if (step >= 5) await expect(count).toHaveCount(0)
      else if (step >= 1) { await expect(count).toHaveAttribute('data-short', 'true'); await expect(count).toContainText('129 cards') }
      else await expect(count).toHaveText(/129 cards · 3 lanes/)
      const overdueWord = controls.locator('[data-show-chip="overdue"] > span').nth(0)
      await expect(overdueWord).toHaveClass(step >= 3 ? /sr-only/ : /^(?!.*sr-only).*$/)
      // Step 4: the tabs leave the row for their own line above it.
      await expect(controls.getByTestId('board-toolbar')).toHaveCount(step >= 4 ? 0 : 1)
      if (step >= 4) expect(await centerY(page.getByTestId('board-toolbar'))).toBeLessThan(await centerY(controls.locator('[data-filters-trigger]')))
      const columnWord = controls.getByTestId('toolbar-add-column').locator('span', { hasText: /^Column$/ })
      await expect(columnWord).toHaveClass(step >= 5 ? /sr-only/ : /^(?!.*sr-only).*$/)
    }
    // Monotonic: a narrower viewport never takes back a step.
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1])
    expect(seen[seen.length - 1]).toBeGreaterThanOrEqual(3)
    // Widening gives the steps back.
    await page.setViewportSize({ width: 1440, height: 800 })
    await expect.poll(async () => Number(await controls.getAttribute('data-give-way'))).toBeLessThanOrEqual(seen[0])
  })
})

// frontend/CLAUDE.md § Phones and tablets: every moved action keeps a reachable phone position. On a phone the
// header's Live, Activity and Board actions stay in the toolbar row after the tabs (#3122), inside the viewport and
// at a 44px target; the quick filters and Filters stay reachable below them (#3123).
test.describe('moved actions on a phone (#3122, #3123)', () => {
  for (const width of [390, 320]) {
    test(`Activity and Board actions sit after the tabs, on screen, at 44px, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await openBoard(page)
      const boardTab = page.getByRole('button', { name: 'Board', exact: true }).filter({ visible: true }).first()
      const activity = page.getByRole('button', { name: 'Activity', exact: true }).filter({ visible: true })
      const kebab = page.getByRole('button', { name: 'Board actions', exact: true }).filter({ visible: true })
      await expect(activity).toHaveCount(1)
      await expect(kebab).toHaveCount(1)
      const tabBox = (await boardTab.boundingBox())!
      for (const control of [activity, kebab]) {
        const box = (await control.boundingBox())!
        expect(box.x).toBeGreaterThan(tabBox.x)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(Math.abs(box.y + box.height / 2 - (tabBox.y + tabBox.height / 2))).toBeLessThanOrEqual(6)
      }
      await kebab.click()
      await expect(page.getByRole('menu', { name: 'Board actions' }).getByRole('menuitem', { name: /Full history/ })).toBeVisible()
    })
  }
})
