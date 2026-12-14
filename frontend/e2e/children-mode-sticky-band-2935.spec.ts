import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// Sticky lane bands in Children mode (#2935): each lane's band pins to the top of the Children view's own
// scroller until the next lane's band pushes it off (position: sticky inside the lane's section; no scroll
// listener). Mirrors the grid's band (#2926 / #2950).
const BOARD = { ...BOARD_FULL, cards_can_have_children: true, cards: [CARD] }
// Every lane the spec scrolls to must be taller than the Children view, or the last lane cannot reach the top of the
// scroller and its band never sticks. 12 rows keeps lane B taller than the view with the one-row toolbar (#3123).
const ROWS_PER_LANE = 12

const child = (id: number, laneId: number) => ({
  id, title: `Child ${id}`, column_id: 100, swimlane_id: laneId, position: id, state: 'todo', assignee: null,
  blocked: false, blocked_at: null, blocked_reason: null, planned: false,
})
const rowsFor = (laneId: number) => Array.from({ length: ROWS_PER_LANE }, (_, i) => {
  const id = laneId * 1000 + i
  return {
    id, title: `Parent ${id}`, swimlane_id: laneId, column_id: CARD.column, column_name: 'Discovery', assignee: null,
    rollup: { visible: true, total: 1, done: 0, doing: 0, todo: 1, blocked: 0, last_moved_at: null },
    in_progress: 0, folded: false, planned: 0, planned_only: false, child_board_id: 7, children: [child(id + 500, laneId)],
  }
})
const lane = (id: number, name: string, position: number) => ({
  id, name, position, parents: ROWS_PER_LANE, child_boards: 1, total: ROWS_PER_LANE, in_progress: 0, done: 0, doing: 0,
  todo: ROWS_PER_LANE, blocked: 0, hidden: 0, folded: 0, planned: 0, planned_only: 0, last_moved_at: null,
})
const view = {
  board_total: { in_progress: 0, total: ROWS_PER_LANE * 2, blocked: 0, hidden: 0, planned: 0 },
  lanes: [lane(1, 'Alpha lane', 0), lane(2, 'Beta lane', 1)],
  rows: [...rowsFor(1), ...rowsFor(2)],
  child_boards: [{
    id: 7, name: 'Delivery', role: 'member', enforce_wip_limits: false, enforce_wip_hard: false,
    columns: [{ id: 100, name: 'To do', color: '#6B7280', wip_limit: null, is_done: false, card_count: 20 }],
  }],
  next_cursor: null,
}

test.use({ viewport: { width: 1440, height: 700 } })

test('a lane band sticks under the top of the Children view and hands off to the next lane', async ({ page }) => {
  await page.addInitScript((id) => { localStorage.setItem(`board:${id}:show-mode`, 'children') }, BOARD.id)
  await routeAuth(page)
  await routeBoard(page, BOARD as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/\d+\/children-view\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(view) }),
  )
  await page.goto(`/boards/${BOARD.id}`)
  const root = page.getByTestId('children-mode')
  const bandA = page.getByRole('group', { name: /Alpha lane/ }).first()
  const bandB = page.getByRole('group', { name: /Beta lane/ }).first()
  await expect(bandB).toBeAttached({ timeout: 10_000 })

  const tops = () => page.evaluate(() => {
    const r = document.querySelector('[data-testid="children-mode"]')!.getBoundingClientRect()
    const t = (n: string) => {
      const el = Array.from(document.querySelectorAll('[role="group"]')).find((g) => g.getAttribute('aria-label')?.includes(n))!
      const b = el.getBoundingClientRect()
      return { top: b.top - r.top, bottom: b.bottom - r.top }
    }
    return { a: t('Alpha lane'), b: t('Beta lane'), height: r.height }
  })
  const scrollTo = (selector: string, offset: number) => root.evaluate((el, [sel, off]) => {
    const section = el.querySelector(sel as string) as HTMLElement
    el.scrollTop = section.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop + (off as number)
  }, [selector, offset] as const)

  // Inside lane A: its band is pinned to the top of the view, lane B's is still below.
  await scrollTo('[data-lane-section="1"]', 200)
  await expect.poll(async () => Math.abs((await tops()).a.top)).toBeLessThanOrEqual(1)
  const mid = await tops()
  expect(mid.b.top).toBeGreaterThan(mid.a.bottom)
  await expect(bandA).toBeInViewport()

  // Inside lane B: B's band is pinned and A's has left (pushed off by B, never stacked under it).
  await scrollTo('[data-lane-section="2"]', 200)
  await expect.poll(async () => Math.abs((await tops()).b.top)).toBeLessThanOrEqual(1)
  const late = await tops()
  expect(late.a.bottom).toBeLessThanOrEqual(1)
})
