import { test, expect, type Page, type Locator } from './fixtures/test'
import AxeBuilder from '@axe-core/playwright'
import { routeAuth } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'

// #3122 / #3123 / #3077 — the board header row holds this board's controls (Live, Activity, Board actions ⋮), and
// the board toolbar is one row at 1280px and wider, giving way in a fixed order on measured overflow. Geometry, so it
// runs in a real browser.

// Long lane names make the Lanes and Go to lane labels long, as the issue's test line asks.
const LANES = ['Alpha platform reliability', 'Bravo customer onboarding', 'Charlie billing migration'].map((name, i) => ({
  ...SWIMLANE, id: i + 1, uid: `lane0000${i + 1}x`, name, position: i, wip_limit: 50,
}))
// 129 cards, so the count reads "129 cards · 3 lanes" (a long count).
const CARDS = Array.from({ length: 129 }, (_, k) => ({
  ...CARD, id: 1000 + k, uid: `g${String(k).padStart(10, '0')}`, title: `Give-way card ${k + 1}`, swimlane: LANES[k % 3].id, position: k, due_date: null,
}))

// #3125: a board whose cards have children, with one lane drawing from 4 other boards, so the View button carries
// the full hint "View · Children on 4 boards" (the widest View the design draws at 1280 and 1440).
// `perLane` is each lane's child-board count: one lane with boards gives an exact count (4, or 1), two or more give "Children on other boards" (#3252).
const childLanes = (perLane: number[]) => LANES.map((l, i) => ({
  id: l.id, name: l.name, position: i, parents: perLane[i] ? 3 : 0, child_boards: perLane[i] ?? 0, total: perLane[i] ? 12 : 0, in_progress: perLane[i] ? 12 : 0,
  done: 0, doing: 0, todo: 0, blocked: 0, hidden: 0, folded: 0, planned_only: 0, planned: 0, last_moved_at: null,
}))

// #3124 completeness: the widest Lanes trigger is a personal sort label, capped at 18rem and truncated
// ("Lanes (only you): Sorted by <field> <direction>"). A long lane field name reaches the cap.
const LONG_FIELD = {
  id: 77, uid: 'slf0000077x', name: 'Customer escalation priority tier', field_type: 'dropdown', choices: ['Critical', 'High', 'Low'], position: 0,
  show_on_row: true, is_admin_only: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
  number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}
const SORT_LANES = LANES.map((l, i) => ({ ...l, custom_field_values: [{ field_definition: LONG_FIELD.id, value: ['Low', 'Critical', 'High'][i] }] }))

async function openBoard(page: Page, { childBoards = false, longSort = false, perLane = [4] }: { childBoards?: boolean; longSort?: boolean; perLane?: number[] } = {}) {
  await routeAuth(page)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ...BOARD_FULL, swimlanes: longSort ? SORT_LANES : LANES, cards: CARDS, cards_can_have_children: childBoards,
      ...(longSort ? { swimlane_custom_field_definitions: [LONG_FIELD] } : {}),
    }) }),
  )
  if (childBoards) {
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/children-view/**`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ board_total: { in_progress: 12, total: 12, blocked: 0, hidden: 0, planned: 0 }, lanes: childLanes(perLane), rows: [], child_boards: [], next_cursor: null }) }),
    )
  }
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
      // By test id: with a personal sort its name is the sort label (#3124).
      controls.getByTestId('lanes-menu-trigger'),
      // The trigger, by its test id: with a child-board hint its name is its visible content, "View · Children on 4 boards" (#3125).
      controls.getByTestId('view-menu-trigger'),
      controls.getByTestId('board-count'),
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
    await expect(menu.getByRole('menuitem')).toHaveText([/Rename board/, /Add column/, /Board settings/, /Export board/, /Preview as a member/, /Full history/, /Keyboard shortcuts/])
    await expect(menu.getByTestId('overflow-menu-footer')).toHaveText('Opens with . from anywhere on the board.')
    // Rename board turns the header name into the inline field.
    await menu.getByRole('menuitem', { name: /Rename board/ }).click()
    await expect(header.getByRole('textbox', { name: /board name/i })).toBeFocused()
  })
})

test.describe('board toolbar give-way (#3123)', () => {
  // The design: tabs, quick filters, Filters, Lanes, View, counts on one row at 1280 and 1440, now that
  // the lane controls (#3124, the Lanes menu) and Cards / Children / Matrix (#3125, View › Show as) left the row. With
  // the child-board hint too, the View button's widest form.
  for (const width of [1280, 1440]) {
    for (const childBoards of [false, true]) {
      test(`one row at ${width}px with a long count and long lane labels${childBoards ? ', and the child-board hint' : ''}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 })
        await openBoard(page, { childBoards })
        if (childBoards) await expect(page.getByTestId('view-child-boards-hint')).toHaveText('· Children on 4 boards')
        await expectOneRow(page)
      })
    }
  }

  // #3124 completeness: the Lanes trigger at its widest, a personal sort with a long field name (18rem, truncated),
  // with the child-board hint on View too. The row stays one line; the give-way steps may run, but the controls never wrap.
  for (const width of [1280, 1440]) {
    test(`one row at ${width}px with the widest Lanes label, a long personal sort`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await openBoard(page, { childBoards: true, longSort: true })
      const trigger = page.getByTestId('lanes-menu-trigger')
      await trigger.click()
      await page.getByRole('button', { name: /^Sort lanes by: Board order/ }).click()
      await page.getByRole('dialog', { name: 'Lane order' }).getByRole('radio', { name: LONG_FIELD.name }).click()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog', { name: 'Lanes' })).toBeHidden()
      await expect(trigger).toHaveText(/^Lanes \(only you\): Sorted by Customer escalation priority tier/)
      // At the 18rem cap, the label truncates inside it.
      const w = (await trigger.boundingBox())!.width
      expect(w).toBeLessThanOrEqual(288.5)
      expect(w).toBeGreaterThan(250)
      expect(await trigger.locator('span').first().evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
      // One line for the controls; at 1280 the tabs may take their own line above it (give-way step 4).
      await expectOneRow(page, width >= 1440)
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

  // #3077: the controls line must not wrap whatever fonts the runner has. Font-independent: the window is first sized
  // so the row only just fits at step 0 with this runner's own fonts (24px to spare), so the wider metrics injected
  // after it overflow on every OS, and the row has to give way to stay on one line. Letter spacing widens every glyph
  // by the same amount on any font, so it stands in for macOS system-ui (or a wider fallback) on the Linux CI fonts.
  test('the controls stay on one measured line with wider font metrics injected, by giving way (#3077)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openBoard(page)
    const row = page.getByTestId('board-controls')
    await expect(row).toHaveAttribute('data-give-way', '0')
    // The spare room at step 0 is the spacer before the counts (`flex-1`), the row's only stretchy child.
    const spare = await row.evaluate((el) => Array.from(el.children).filter((c) => c.classList.contains('flex-1')).reduce((w, c) => w + c.getBoundingClientRect().width, 0))
    expect(spare).toBeGreaterThan(24)
    await page.setViewportSize({ width: Math.floor(1440 - spare + 24), height: 800 })
    await expect.poll(() => row.evaluate((el) => Array.from(el.children).filter((c) => c.classList.contains('flex-1')).reduce((w, c) => w + c.getBoundingClientRect().width, 0))).toBeLessThanOrEqual(26)
    await expect(row).toHaveAttribute('data-give-way', '0')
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
      await expect(controls.getByRole('button', { name: 'Lanes', exact: true })).toBeVisible()
      await expect(controls.getByTestId('view-menu-trigger')).toBeVisible()
      const count = controls.getByTestId('board-count')
      if (step >= 5) await expect(count).toHaveCount(0)
      else if (step >= 1) { await expect(count).toHaveAttribute('data-short', 'true'); await expect(count).toContainText('129 cards') }
      else await expect(count).toHaveText(/129 cards · 3 lanes/)
      const overdueWord = controls.locator('[data-show-chip="overdue"] > span').nth(0)
      await expect(overdueWord).toHaveClass(step >= 3 ? /sr-only/ : /^(?!.*sr-only).*$/)
      // Step 4: the tabs leave the row for their own line above it.
      await expect(controls.getByTestId('board-toolbar')).toHaveCount(step >= 4 ? 0 : 1)
      if (step >= 4) expect(await centerY(page.getByTestId('board-toolbar'))).toBeLessThan(await centerY(controls.locator('[data-filters-trigger]')))
      // #3336: no Add column in the toolbar at any give-way step.
      await expect(controls.getByRole('button', { name: 'Add column' })).toHaveCount(0)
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
        expect(box.x + box.width).toBeLessThanOrEqual(width)
        expect(box.height).toBeGreaterThanOrEqual(44)
        // #3126: Activity and Board actions are in the two-line phone header, above the tabs.
        expect(box.y + box.height).toBeLessThanOrEqual(tabBox.y + 1)
      }
      await kebab.click()
      await expect(page.getByRole('menu', { name: 'Board actions' }).getByRole('menuitem', { name: /Full history/ })).toBeVisible()
    })
  }
})

// #3252: the View button's name contains its visible label (WCAG 2.5.3, axe label-content-name-mismatch),
// in the full form "View · Children on 4 boards" (1440) and the badge form (1024 and phones).
test.describe('View button name matches its visible label (#3252)', () => {
  // [perLane, full form at 1440, badge form at 1024 and 390]: 4 and 1 are exact counts, two lanes with boards read "Children on other boards".
  const CASES = [
    [[4], 'View · Children on 4 boards', 'View 4 boards with children'],
    [[1], 'View · Children on 1 board', 'View 1 board with children'],
    [[2, 3], 'View · Children on other boards', 'View Children on other boards'],
  ] as const
  for (const [perLane, full, badge] of CASES) {
    for (const [width, name] of [[1440, full], [1024, badge], [390, badge]] as const) {
      test(`no label-content-name-mismatch with lanes ${perLane.join('+')} at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 })
        await openBoard(page, { childBoards: true, perLane: [...perLane] })
        const trigger = page.getByTestId('view-menu-trigger')
        await expect(trigger).toBeVisible()
        // 1024 is the give-way boundary: with Add column out of the toolbar (#3336) the hint is the full form or the badge
        // depending on font metrics (CI's Linux fonts keep the full form), so there either name is right; axe below proves the label match.
        await expect(trigger).toHaveAccessibleName(width === 1024 ? new RegExp(`^(${full}|${badge})$`) : name)
        const results = await new AxeBuilder({ page }).include('[data-testid="view-menu-trigger"]').withRules(['label-content-name-mismatch']).analyze()
        expect(results.violations).toEqual([])
      })
    }
  }
})
