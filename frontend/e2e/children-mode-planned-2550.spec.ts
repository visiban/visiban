import { test, expect, type Page } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// Children mode planned sections (#2550, design #2371 §8): the lane total counts planned children on their own, a
// parent's planned children fold into "N planned · Show" in the first column, a parent with only planned work folds
// at the end of the lane, and "Only planned" unfolds that parent. A phone and a wide window.
const PARENT = { ...CARD, title: 'Hooli: rollout' }
const BOARD = { ...BOARD_FULL, cards_can_have_children: true, cards: [PARENT] }
const LANE = BOARD_FULL.swimlanes[0]

const child = (id: number, title: string, columnId: number, planned: boolean, state = 'todo') => ({
  id, title, column_id: columnId, swimlane_id: 1, position: id, state, assignee: null,
  blocked: false, blocked_at: null, blocked_reason: null, planned,
})

// The server's shape (#2551): planned children are their own bucket, in `total` but never in todo or in_progress.
const view = {
  board_total: { in_progress: 2, total: 5, blocked: 0, hidden: 0, planned: 2 },
  lanes: [{
    id: LANE.id, name: LANE.name, position: 0, parents: 2, child_boards: 1, total: 5,
    in_progress: 2, done: 1, doing: 1, todo: 1, blocked: 0, hidden: 0, folded: 1, planned: 2, planned_only: 1,
    last_moved_at: null,
  }],
  rows: [
    {
      id: PARENT.id, title: PARENT.title, swimlane_id: LANE.id, column_id: PARENT.column, column_name: 'Discovery',
      assignee: null, rollup: { visible: true, total: 4, done: 1, doing: 1, todo: 1, blocked: 0, last_moved_at: null },
      in_progress: 2, folded: false, planned: 1, planned_only: false, child_board_id: 7,
      children: [child(20, 'Usage export', 100, false), child(21, 'Pricing review', 100, true), child(22, 'Billing hooks', 101, false, 'doing')],
    },
    {
      id: 901, title: 'Hooli: pilot', swimlane_id: LANE.id, column_id: PARENT.column, column_name: 'Discovery',
      assignee: null, rollup: { visible: true, total: 1, done: 0, doing: 0, todo: 0, blocked: 0, last_moved_at: null },
      in_progress: 0, folded: true, planned: 1, planned_only: true, child_board_id: 7,
      children: [child(23, 'Pilot kickoff', 100, true)],
    },
  ],
  child_boards: [{
    id: 7, name: 'Delivery', role: 'member', enforce_wip_limits: false, enforce_wip_hard: false,
    columns: [
      { id: 100, name: 'To do', color: '#6B7280', wip_limit: null, is_done: false, card_count: 3 },
      { id: 101, name: 'Doing', color: '#3B82F6', wip_limit: null, is_done: false, card_count: 1 },
      { id: 102, name: 'Done', color: '#22C55E', wip_limit: null, is_done: true, card_count: 1 },
    ],
  }],
  next_cursor: null,
}

async function setup(page: Page, planned: 'any' | 'only') {
  // Children mode and its View options are remembered per board in localStorage (utils/childrenMode.ts).
  await page.addInitScript(([id, p]) => {
    localStorage.setItem(`board:${id}:show-mode`, 'children')
    localStorage.setItem(`board:${id}:children-options`, JSON.stringify({ showDone: false, blockedOnly: false, planned: p }))
  }, [BOARD.id, planned] as const)
  await routeAuth(page)
  await routeBoard(page, BOARD as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/\d+\/children-view\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(view) }),
  )
}

for (const width of [390, 1440]) {
  test(`planned children: lane total, row fold and end-of-lane fold at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await setup(page, 'any')
    await page.goto(`/boards/${BOARD.id}`)
    const lane = page.getByRole('region', { name: `${LANE.name} lane` })
    await expect(lane).toBeVisible({ timeout: 10_000 })
    await expect(lane).toContainText('2 in progress · 2 planned')

    if (width < 1024) {
      // The phone draws the same row fold: a toggle, with a 44px target.
      const phoneFold = lane.getByRole('button', { name: '1 planned · Show' })
      await expect(phoneFold).toHaveAttribute('aria-expanded', 'false')
      expect((await phoneFold.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await phoneFold.click()
      await expect(lane.getByRole('button', { name: '1 planned · Hide' })).toHaveAttribute('aria-expanded', 'true')
      await lane.getByRole('button', { name: '1 planned · Hide' }).click()
      await expect(lane.getByRole('button', { name: '1 planned · Show' })).toHaveAttribute('aria-expanded', 'false')
    }

    if (width >= 1024) {
      // The row's planned child folds into the first column; Show unfolds it and the same button folds it back.
      const rowFold = lane.getByRole('button', { name: '1 planned · Show' })
      await expect(rowFold).toHaveAttribute('aria-expanded', 'false')
      await expect(lane.getByRole('link', { name: /^Pricing review/ })).toHaveCount(0)
      await rowFold.click()
      await expect(lane.getByRole('button', { name: '1 planned · Hide' })).toHaveAttribute('aria-expanded', 'true')
      await expect(lane.getByRole('link', { name: 'Pricing review, To do, planned' })).toBeVisible()
    }

    // The parent with only planned work folds at the end of the lane, counted on its own.
    const endFold = lane.getByRole('button', { name: '1 parent with nothing in progress · 1 with only planned work' })
    await expect(endFold).toHaveAttribute('aria-expanded', 'false')
    await expect(lane.getByRole('button', { name: 'Hooli: pilot' })).toHaveCount(0)
    await endFold.click()
    await expect(endFold).toHaveAttribute('aria-expanded', 'true')
    await expect(lane.getByRole('button', { name: 'Hooli: pilot' })).toBeVisible()
    const box = await endFold.boundingBox()
    expect(box!.height).toBeGreaterThanOrEqual(width < 640 ? 44 : 32)
  })
}

test('Only planned unfolds the parent with only planned work, and leaves no end-of-lane fold', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page, 'only')
  await page.goto(`/boards/${BOARD.id}`)
  const lane = page.getByRole('region', { name: `${LANE.name} lane` })
  await expect(lane).toBeVisible({ timeout: 10_000 })
  await expect(lane.getByRole('button', { name: 'Hooli: pilot' })).toBeVisible()
  await expect(lane.getByRole('button', { name: /with nothing in progress/ })).toHaveCount(0)
  // Under Only planned there is no row fold either: the planned cards are the view.
  await expect(lane.getByRole('button', { name: /planned · Show/ })).toHaveCount(0)
  await expect(lane.getByRole('link', { name: 'Pilot kickoff, To do, planned' })).toBeVisible()
})
