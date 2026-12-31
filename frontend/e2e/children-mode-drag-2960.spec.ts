import { test, expect, type Locator, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, childBoardFull } from './fixtures/board'

// Children mode drag and drop (#2960): a child card drags to another column in its own row, on the child board's
// move endpoint, with Move's limits and refusals; a drop on another row is refused with nothing sent.
const PARENT = { ...CARD, title: 'Acme: analytics module' }
const BOARD = { ...BOARD_FULL, cards_can_have_children: true, cards: [PARENT] }
const LANE_ID = BOARD_FULL.swimlanes[0].id

const kid = (id: number, title: string, column_id: number) => ({
  id, title, column_id, swimlane_id: 1, position: 0, state: 'todo', assignee: null, blocked: false, blocked_at: null, blocked_reason: null, planned: false,
})
const parentRow = (id: number, title: string, children: ReturnType<typeof kid>[]) => ({
  id, title, swimlane_id: LANE_ID, column_id: PARENT.column, column_name: 'Discovery', assignee: null,
  rollup: { visible: true, total: children.length, done: 0, doing: children.filter((c) => c.column_id !== 100).length, todo: children.filter((c) => c.column_id === 100).length, blocked: 0, last_moved_at: null },
  in_progress: children.length, folded: false, planned: 0, planned_only: false, child_board_id: 7, children,
})
function view(spec: { col: number; doingCount?: number }) {
  return {
    board_total: { in_progress: 2, total: 2, blocked: 0, hidden: 0, planned: 0 },
    lanes: [{
      id: LANE_ID, name: BOARD_FULL.swimlanes[0].name, position: 0, parents: 2, child_boards: 1, total: 2,
      in_progress: 2, done: 0, doing: 0, todo: 2, blocked: 0, hidden: 0, folded: 0, planned: 0, planned_only: 0, last_moved_at: null,
    }],
    rows: [
      parentRow(PARENT.id, PARENT.title, [kid(20, 'Usage export spec', spec.col)]),
      parentRow(901, 'Acme: expansion pilot', [kid(23, 'Pilot rollout', 100)]),
    ],
    child_boards: [{
      id: 7, name: 'Delivery', role: 'member', enforce_wip_limits: true, enforce_wip_hard: false,
      columns: [
        { id: 100, name: 'To do', color: '#6B7280', wip_limit: null, is_done: false, card_count: 9 },
        { id: 101, name: 'Doing', color: '#3B82F6', wip_limit: 5, is_done: false, card_count: spec.doingCount ?? 4 },
        { id: 102, name: 'Review', color: '#A855F7', wip_limit: null, is_done: false, card_count: 1 },
        { id: 103, name: 'Done', color: '#22C55E', wip_limit: null, is_done: true, card_count: 3 },
      ],
    }],
    next_cursor: null,
  }
}

/** The child board's full read, read when a drag starts (#3556). `limited`: Review allows one Expedite card. */
function childBoard(limited: boolean) {
  const columns = view({ col: 100 }).child_boards[0].columns
  if (!limited) return childBoardFull(columns)
  const expedite = [{ field_definition: 9, value: 'Expedite' }]
  return childBoardFull(
    columns.map((c) => (c.id === 102 ? { ...c, class_wip_limits: { field: 9, limits: { Expedite: 1 } } } : c)),
    [{ id: 20, column: 100, custom_field_values: expedite }, { id: 30, column: 102, custom_field_values: expedite }],
    {
      class_of_service_field: 9,
      custom_field_definitions: [{
        id: 9, uid: 'field000009', name: 'Class', field_type: 'dropdown', choices: ['Expedite', 'Standard'], position: 0, show_on_card: false,
        is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain', choice_colors: {},
      }] as unknown as typeof BOARD_FULL.custom_field_definitions,
    },
  )
}

async function open(page: Page, doingCount?: number, classLimited = false) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await routeAuth(page)
  await routeBoard(page, BOARD as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/7\/full\/$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(childBoard(classLimited)) }),
  )
  const state = { col: 100, doingCount, reads: 0 }
  await page.route(/\/api\/v1\/boards\/\d+\/children-view\/(\?.*)?$/, (route) => {
    state.reads += 1
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(view(state)) })
  })
  await page.goto(`/boards/${BOARD.id}?show=children`)
  const mode = page.getByTestId('children-mode')
  await expect(mode.getByRole('link', { name: /^Usage export spec/ })).toBeVisible({ timeout: 10_000 })
  return { mode, state }
}

/** A real pointer drag: press, pass the 5px activation distance, move in steps, release. */
async function drag(page: Page, from: Locator, to: Locator, release = true) {
  const a = (await from.boundingBox())!
  const b = (await to.boundingBox())!
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2, { steps: 3 })
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 })
  if (release) await page.mouse.up()
}

const cell = (mode: Locator, row: number, col: number) => mode.locator(`[data-cell="${row}:${col}"]`)

test('a child drags to another column in its row: one column-only move, no bounce, focus on the card', async ({ page }) => {
  const { mode, state } = await open(page)
  const moves: unknown[] = []
  await page.route(/\/api\/v1\/boards\/7\/cards\/20\/move\/?(\?.*)?$/, async (route) => {
    moves.push(route.request().postDataJSON())
    state.col = 102
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ card: { id: 20 } }) })
  })
  const card = mode.getByRole('link', { name: /^Usage export spec/ })
  const readsBefore = state.reads
  await expect(mode.locator('[data-segment="doing"]')).toHaveCount(0)
  await drag(page, card, cell(mode, PARENT.id, 102), false)
  await expect(page.getByTestId('children-drag-overlay')).toHaveText('Usage export spec')
  await expect(cell(mode, PARENT.id, 102)).toHaveAttribute('data-drop-over', 'accept')
  await page.mouse.up()
  await expect(cell(mode, PARENT.id, 102).getByRole('link', { name: /^Usage export spec/ })).toBeVisible()
  // The card shows in Review before the request lands (optimistic), so wait for the one move.
  // 9999 is "last": the server clamps it to the end of the cell (#3360).
  await expect.poll(() => moves).toEqual([{ column_id: 102, position: 9999 }])
  // The re-read after the move keeps it in Review: no bounce back to To do.
  await expect(cell(mode, PARENT.id, 100).getByRole('link', { name: /^Usage export spec/ })).toHaveCount(0)
  await expect(mode.getByRole('link', { name: /^Usage export spec/ })).toBeFocused()
  await expect(page.getByTestId('move-blocked-toast')).toHaveCount(0)
  // The re-read happened and the row's rollup now counts the child as doing, not to do.
  await expect.poll(() => state.reads).toBeGreaterThan(readsBefore)
  await expect(mode.locator('[data-segment="doing"]')).toHaveCount(1)
  expect(moves).toHaveLength(1)
})

test('a drop on another row is refused and said, with nothing sent', async ({ page }) => {
  const { mode } = await open(page)
  let sent = 0
  await page.route(/\/api\/v1\/boards\/7\/cards\/\d+\/move\/?(\?.*)?$/, (route) => { sent += 1; return route.fulfill({ status: 200, body: '{}' }) })
  await drag(page, mode.getByRole('link', { name: /^Usage export spec/ }), cell(mode, 901, 102), false)
  await expect(cell(mode, 901, 102)).toHaveAttribute('data-drop-over', 'refuse')
  await expect(cell(mode, 901, 102).getByTestId('cell-drop-blocked')).toHaveText('Same row only')
  // A hard refusal wears the blocked mark, never the warning triangle.
  await expect(cell(mode, 901, 102).getByTestId('cell-drop-blocked').locator('[data-status-icon="blocked"]')).toBeVisible()
  await page.mouse.up()
  await expect(page.getByTestId('move-blocked-toast')).toContainText('Usage export spec stays in its row')
  await expect(cell(mode, PARENT.id, 100).getByRole('link', { name: /^Usage export spec/ })).toBeVisible()
  expect(sent).toBe(0)
})

test("a column at its enforced limit is forecast from pickup and refused with Move's reason, nothing sent", async ({ page }) => {
  const { mode } = await open(page, 5)
  let sent = 0
  await page.route(/\/api\/v1\/boards\/7\/cards\/\d+\/move\/?(\?.*)?$/, (route) => { sent += 1; return route.fulfill({ status: 200, body: '{}' }) })
  await drag(page, mode.getByRole('link', { name: /^Usage export spec/ }), cell(mode, PARENT.id, 101), false)
  await expect(cell(mode, PARENT.id, 101).getByTestId('cell-drop-blocked')).toHaveText('WIP 5/5')
  await expect(cell(mode, PARENT.id, 101).getByTestId('cell-drop-blocked').locator('[data-status-icon="warning"]')).toBeVisible()
  await page.mouse.up()
  await expect(page.getByTestId('move-blocked-toast')).toBeVisible()
  await expect(cell(mode, PARENT.id, 100).getByRole('link', { name: /^Usage export spec/ })).toBeVisible()
  expect(sent).toBe(0)
})

test('a class at its limit in the target column is forecast and refused by name, nothing sent (#3556)', async ({ page }) => {
  const { mode } = await open(page, undefined, true)
  let sent = 0
  await page.route(/\/api\/v1\/boards\/7\/cards\/\d+\/move\/?(\?.*)?$/, (route) => { sent += 1; return route.fulfill({ status: 200, body: '{}' }) })
  // The class limits come from the child board's read, made when the drag starts.
  const read = page.waitForResponse(/\/api\/v1\/boards\/7\/full\/$/)
  await drag(page, mode.getByRole('link', { name: /^Usage export spec/ }), cell(mode, PARENT.id, 102), false)
  await read
  await expect(cell(mode, PARENT.id, 102).getByTestId('cell-drop-blocked')).toHaveText('Expedite 1/1', { timeout: 15_000 })
  await page.mouse.up()
  await expect(page.getByTestId('move-blocked-toast')).toContainText('Expedite')
  await expect(cell(mode, PARENT.id, 100).getByRole('link', { name: /^Usage export spec/ })).toBeVisible()
  expect(sent).toBe(0)
})

test("the child board's refusal rolls the card back and shows the move toast", async ({ page }) => {
  const { mode } = await open(page)
  await page.route(/\/api\/v1\/boards\/7\/cards\/20\/move\/?(\?.*)?$/, (route) => route.fulfill({
    status: 409, contentType: 'application/json',
    body: JSON.stringify({ code: 'entry_requirements_unmet', detail: 'Needs an estimate.', column_name: 'Review', mode: 'hard', unmet: [] }),
  }))
  await drag(page, mode.getByRole('link', { name: /^Usage export spec/ }), cell(mode, PARENT.id, 102))
  await expect(page.getByTestId('move-blocked-toast')).toBeVisible()
  await expect(cell(mode, PARENT.id, 100).getByRole('link', { name: /^Usage export spec/ })).toBeVisible()
  await expect(cell(mode, PARENT.id, 102).getByRole('link', { name: /^Usage export spec/ })).toHaveCount(0)
})
