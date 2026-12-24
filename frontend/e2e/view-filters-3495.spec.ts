import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #3495: the View sheet's "Won't apply" lines and Children view's note at phone widths, and the quick filter
// surviving the trip back to Cards view.
const PARENT = { ...CARD, title: 'Acme: analytics module' }
const BOARD = { ...BOARD_FULL, cards_can_have_children: true, cards: [PARENT] }
const LANE_ID = BOARD_FULL.swimlanes[0].id

// The server's shape since #2551: the 1 planned child is its own bucket, in total but not in todo or in_progress.
const view = {
  board_total: { in_progress: 4, total: 6, blocked: 1, hidden: 4, planned: 1 },
  lanes: [{
    id: LANE_ID, name: BOARD_FULL.swimlanes[0].name, position: 0, parents: 2, child_boards: 1, total: 6,
    in_progress: 4, done: 1, doing: 1, todo: 2, blocked: 1, hidden: 4, folded: 0, planned: 1, planned_only: 0,
    last_moved_at: null,
  }],
  rows: [
    {
      id: PARENT.id, title: PARENT.title, swimlane_id: LANE_ID, column_id: PARENT.column, column_name: 'Discovery',
      assignee: null, rollup: { visible: true, total: 6, done: 1, doing: 1, todo: 2, blocked: 1, last_moved_at: null },
      in_progress: 4, folded: false, planned: 1, planned_only: false, child_board_id: 7,
      children: [
        { id: 20, title: 'Usage export spec', column_id: 100, swimlane_id: 1, position: 0, state: 'todo', assignee: null, blocked: false, blocked_at: null, blocked_reason: null, planned: false },
        { id: 21, title: 'Proposal workshop', column_id: 100, swimlane_id: 1, position: 1, state: 'todo', assignee: null, blocked: false, blocked_at: null, blocked_reason: null, planned: true },
        { id: 22, title: 'SSO for analytics', column_id: 101, swimlane_id: 1, position: 0, state: 'blocked', assignee: null, blocked: true, blocked_at: '2026-11-20T09:00:00Z', blocked_reason: 'IdP access', planned: false },
      ],
    },
    {
      id: 900, title: 'Acme: expansion pilot', swimlane_id: LANE_ID, column_id: PARENT.column, column_name: 'Qualify',
      assignee: null, rollup: { visible: false, total: 4 }, in_progress: null, folded: false, planned: null,
      planned_only: false, child_board_id: null, children: [],
    },
  ],
  child_boards: [{
    id: 7, name: 'Delivery', role: 'member', enforce_wip_limits: false, enforce_wip_hard: false,
    columns: [
      { id: 100, name: 'To do', color: '#6B7280', wip_limit: null, is_done: false, card_count: 9 },
      { id: 101, name: 'Doing', color: '#3B82F6', wip_limit: 5, is_done: false, card_count: 4 },
      { id: 102, name: 'Done', color: '#22C55E', wip_limit: null, is_done: true, card_count: 3 },
    ],
  }],
  next_cursor: null,
}

async function setup(page: Page) {
  await routeAuth(page)
  await routeBoard(page, BOARD as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/\d+\/children-view\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(view) }),
  )
}

async function openShowAs(page: Page) {
  const show = page.getByTestId('show-mode')
  if (await show.isVisible()) return show
  await page.getByTestId('view-menu-trigger').click()
  await expect(show).toBeVisible()
  return show
}

for (const width of [320, 390]) {
  test(`Show as and Children view name the filters left out at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await setup(page)
    await page.addInitScript((id) => {
      localStorage.setItem(`board:${id}:filters`, JSON.stringify({ priorities: ['low', 'medium', 'high', 'critical'] }))
    }, BOARD.id)
    await page.goto(`/boards/${BOARD.id}?show=overdue`)
    await expect(page.getByRole('navigation', { name: 'Board toolbar' })).toBeVisible({ timeout: 10_000 })
    const show = await openShowAs(page)
    await expect(page.getByTestId('show-as-ignored-children')).toHaveText("Won't apply: priority, quick filters.")
    await expect(show.getByRole('button', { name: 'Children' })).toHaveAccessibleDescription("Won't apply: priority, quick filters.")
    const panel = page.getByTestId('view-menu-panel')
    // The sheet scrolls down only: measured on its own box, since the app shell hides page overflow.
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)

    await show.getByRole('button', { name: 'Children' }).click()
    await panel.getByRole('button', { name: 'Close' }).click()
    const note = page.getByTestId('children-ignored-filters')
    await expect(note).toHaveText('Filters not applied in Children view: priority, quick filters (Overdue). They apply again in Cards view.')
    await expect(page.getByTestId('children-mode')).toBeVisible()
    expect(await note.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    const box = (await note.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(width)

    await (await openShowAs(page)).getByRole('button', { name: 'Cards' }).click()
    await expect(page).toHaveURL(/show=overdue/)
    await expect(note).toHaveCount(0)
  })
}
