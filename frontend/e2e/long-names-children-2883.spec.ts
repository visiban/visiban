import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #2883 — the card's Children tab, its Move dialog and the Children view with an unbroken board, column AND lane
// name. Every text node is measured, whatever its element, so a new line that names the board is covered too.
const LONG = 'Extraordinarilylongunbrokennamethatkeepsgoingonandonwithoutanybreaks' // 68 characters
const BOARD_NAME = `B${LONG}`
const COLUMN_NAME = `C${LONG}`
const LANE_NAME = `L${LONG}`
const LIMITED_NAME = `W${LONG}`
const TITLE = `T${LONG}`

/**
 * The text drawn past `edge` (default: the root's own right edge), as "text (px over)". Skipped: screen-reader-only
 * text, and text inside a box of its own that scrolls or clips sideways (the column button row, a truncated tile).
 */
async function textPastEdge(root: Locator, edge?: number): Promise<string[]> {
  return root.evaluate((el, given) => {
    const limit = given ?? el.getBoundingClientRect().right
    const over: string[] = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent!.trim()
      if (!text || n.parentElement!.closest('.sr-only')) continue
      let boxed = false
      for (let p = n.parentElement!; p !== el; p = p.parentElement!) if (getComputedStyle(p).overflowX !== 'visible') boxed = true
      if (boxed) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      const right = Math.max(...Array.from(range.getClientRects(), (r) => r.right))
      if (right > limit + 0.5) over.push(`${text.slice(0, 40)} (${Math.round(right - limit)}px over)`)
    }
    return over
  }, edge)
}

/**
 * The widest sideways scroll of the scroll boxes around the element. Only real scroll boxes count: the help link's
 * 44px touch target reaches 12px past the tab, into the sheet's own padding, on purpose.
 */
const sidewaysScroll = (root: Locator) => root.evaluate((el) => {
  let worst = 0
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (getComputedStyle(n).overflowX !== 'visible') worst = Math.max(worst, n.scrollWidth - n.clientWidth)
  }
  return worst
})

/** How far the box itself, not only its text, runs past the right edge of `root`. */
const past = async (box: Locator, root: Locator) => {
  const [b, r] = [(await box.boundingBox())!, (await root.boundingBox())!]
  return Math.round(b.x + b.width - (r.x + r.width))
}

const ok = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
const lane = { ...BOARD_FULL.swimlanes[0], name: LANE_NAME }
const rollup = { visible: true, total: 3, done: 0, doing: 1, todo: 2, blocked: 0, last_moved_at: null }
const PARENT = { ...CARD, title: 'Launch plan', children_rollup: rollup }
const BOARD = { ...BOARD_FULL, name: BOARD_NAME, cards_can_have_children: true, swimlanes: [lane], cards: [PARENT] }
const columns = [
  { id: 100, name: COLUMN_NAME, color: '#6B7280', wip_limit: null, is_done: false, card_count: 9 },
  { id: 101, name: LIMITED_NAME, color: '#3B82F6', wip_limit: 4, is_done: false, card_count: 4 },
  { id: 102, name: 'Done', color: '#22C55E', wip_limit: null, is_done: true, card_count: 3 },
]
const child = (id: number, column_id: number) => ({
  id, title: `${TITLE}${id}`, board_id: 7, column_id, column_name: '', swimlane_id: 1, swimlane_name: 'Lane', archived: false,
  position: id, assignee: null, blocked: false, blocked_at: null, priority: 'low', due_date: null, labels: [],
})
const childBoard = { id: 7, name: BOARD_NAME, role: 'member', enforce_wip_limits: true, enforce_wip_hard: false, columns }
const previewColumns = columns.map((c, i) => ({ ...BOARD_FULL.columns[0], id: c.id, name: c.name, position: i, is_done: c.is_done }))
const PREVIEW = {
  ...BOARD_FULL, id: 7, uid: 'board000007', name: BOARD_NAME, columns: previewColumns,
  cards: [10, 11, 20].map((id, i) => ({
    ...CARD, id, uid: `card0000${id}c`, title: `${TITLE}${id}`, column: 100, position: i,
    ...(id === 20 ? { is_blocked: true, blocked_at: new Date(Date.now() - 3 * 86_400_000).toISOString() } : {}),
  })),
}
const MOVES = {
  count: 1, offset: 0, page_size: 50,
  results: [{
    id: 1, card_uid: 'card000011c', card_title: `${TITLE}11`, from_column: 100, from_column_name: COLUMN_NAME, from_column_uid: '',
    to_column: 101, to_column_name: LIMITED_NAME, to_column_uid: '', from_swimlane: null, from_swimlane_name: '', from_swimlane_uid: '',
    to_swimlane: null, to_swimlane_name: '', to_swimlane_uid: '', moved_by: { id: 2, username: 'jordan', display_name: 'Jordan', avatar_url: '' },
    moved_at: new Date(Date.now() - 3_600_000).toISOString(), notes: '',
  }],
}

async function openChildrenTab(page: Page, empty = false) {
  await routeAuth(page)
  await routeBoard(page, PREVIEW as typeof BOARD_FULL)
  await routeBoard(page, BOARD as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) => route.fulfill(ok([])))
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/timeline\//, (route) => route.fulfill(ok({ count: 0, next: null, results: [] })))
  await page.route(/\/api\/v1\/boards\/7\/movements\/\?.*$/, (route) => route.fulfill(ok(MOVES)))
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/children\/(\?.*)?$/, (route) => route.fulfill(ok(
    { count: empty ? 0 : 3, visible: true, offset: 0, limit: 50, results: empty ? [] : [child(10, 100), child(11, 100), child(12, 101)], board: childBoard },
  )))
  await page.goto(`/boards/${BOARD.id}?card=${CARD.id}&tab=children`)
  const tab = page.getByTestId('card-children-tab')
  await expect(tab).toBeVisible({ timeout: 10_000 })
  return tab
}

// The tab's wide layout needs 880px: a large phone held sideways is the one screen whose sheet is that wide. From
// 641px up in any other shape the sheet is a 540px panel.
for (const { width, height, wide } of [
  { width: 320, height: 900, wide: false }, { width: 390, height: 900, wide: false }, { width: 1280, height: 900, wide: false },
  { width: 956, height: 440, wide: true },
]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height }, ...(wide ? { hasTouch: true, isMobile: true } : {}) })
    const addName = wide ? 'Add child' : `Add child to ${BOARD_NAME}`

    test(`the Children tab wraps unbroken board, column and lane names at ${width}px`, async ({ page }) => {
      const tab = await openChildrenTab(page)
      // Every line that names the board or the lane is on screen before anything is measured.
      const target = tab.getByText(`New children go to ${BOARD_NAME} · ${COLUMN_NAME}`)
      const add = tab.getByRole('button', { name: addName, exact: true })
      await expect(target).toBeVisible()
      await expect(add).toBeVisible()
      // Polled: the two boxes are read one after the other, so a sheet still sliding in reads a pixel apart.
      for (const box of [target, add]) await expect.poll(() => past(box, tab)).toBeLessThanOrEqual(0)
      await expect(tab.getByTestId('children-limit-line').first()).toContainText(BOARD_NAME)
      await expect(tab.getByTestId('all-children-in-lane')).toContainText(LANE_NAME)
      await expect(tab.getByText(`Enter open on ${BOARD_NAME}`).first()).toBeVisible()
      await expect(tab.getByText(/^13 other cards on /)).toContainText(BOARD_NAME)
      expect.soft(await textPastEdge(tab)).toEqual([])
      expect.soft(await sidewaysScroll(tab)).toBeLessThanOrEqual(0)

      // The preview well names the same board, columns and cards.
      await tab.getByRole('button', { name: 'Preview board' }).click()
      await expect(tab.getByTestId('preview-moves')).toBeVisible()
      await expect(tab.getByTestId('preview-blocked-list')).toBeVisible()
      expect.soft(await textPastEdge(tab)).toEqual([])
      expect.soft(await sidewaysScroll(tab)).toBeLessThanOrEqual(0)
    })

    test(`the empty Children tab wraps an unbroken board name at ${width}px`, async ({ page }) => {
      const tab = await openChildrenTab(page, true)
      const line = tab.getByText(`Children are cards on ${BOARD_NAME}`)
      const add = tab.getByRole('button', { name: addName, exact: true })
      await expect(line).toBeVisible()
      await expect(add).toBeVisible()
      // Polled: the two boxes are read one after the other, so a sheet still sliding in reads a pixel apart.
      for (const box of [line, add]) await expect.poll(() => past(box, tab)).toBeLessThanOrEqual(0)
      expect.soft(await textPastEdge(tab)).toEqual([])
      expect.soft(await sidewaysScroll(tab)).toBeLessThanOrEqual(0)
    })
  })
}

for (const width of [320, 390, 880]) {
  test(`the Move dialog wraps an unbroken column name and keeps a 44px Close button at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const tab = await openChildrenTab(page)
    await tab.getByRole('button', { name: `Move ${TITLE}10` }).click()
    const dialog = page.getByRole('dialog', { name: `Move ${TITLE}10` })
    await expect(dialog.getByText(`${COLUMN_NAME} · current`)).toBeVisible()
    await expect(dialog.getByRole('radio', { name: new RegExp(`^${LIMITED_NAME}`) })).toBeDisabled()
    // The dialog's 1rem padding is the content edge.
    const box = (await dialog.boundingBox())!
    expect.soft(await textPastEdge(dialog, box.x + box.width - 16)).toEqual([])
    const close = (await dialog.getByRole('button', { name: 'Close move' }).boundingBox())!
    expect.soft(close.width).toBeGreaterThanOrEqual(44)
    expect.soft(close.height).toBeGreaterThanOrEqual(44)
  })
}

// Longer than the desktop band's one line at 700px, where the shorter name still fits.
const BAND_LANE_NAME = `L${LONG}${LONG}`
const childrenView = {
  board_total: { in_progress: 3, total: 3, blocked: 0, hidden: 0, planned: 0 },
  lanes: [{
    id: lane.id, name: BAND_LANE_NAME, position: 0, parents: 1, child_boards: 1, total: 3, in_progress: 3, done: 0, doing: 1, todo: 2,
    blocked: 0, hidden: 0, folded: 0, planned: 0, planned_only: 0, last_moved_at: null,
  }],
  rows: [{
    id: PARENT.id, title: `${TITLE}1`, swimlane_id: lane.id, column_id: PARENT.column, column_name: COLUMN_NAME, assignee: null,
    rollup, in_progress: 3, folded: false, planned: 0, planned_only: false, child_board_id: 7,
    children: [10, 11].map((id, i) => ({
      id, title: `${TITLE}${id}`, column_id: 100 + i, swimlane_id: 1, position: 0, state: 'todo', assignee: null,
      blocked: false, blocked_at: null, blocked_reason: null, planned: false,
    })),
  }],
  child_boards: [childBoard],
  next_cursor: null,
}

for (const width of [320, 700, 1024]) {
  test(`the Children view column head and lane band wrap unbroken names at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await routeAuth(page)
    await routeBoard(page, BOARD as typeof BOARD_FULL)
    await page.route(/\/api\/v1\/boards\/\d+\/children-view\/(\?.*)?$/, (route) => route.fulfill(ok(childrenView)))
    await page.goto(`/boards/${BOARD.id}?show=children`)
    const heads = page.getByTestId('children-mode').getByTestId('children-column-head')
    await expect(heads.first()).toContainText(`of 9 on ${BOARD_NAME}`, { timeout: 10_000 })
    const band = page.getByTestId('children-mode').getByRole('group', { name: new RegExp(BAND_LANE_NAME) }).first()
    await expect(band.getByRole('heading', { name: new RegExp(BAND_LANE_NAME) })).toBeVisible()
    expect.soft(await textPastEdge(band)).toEqual([])
    // Each head against its own edge: at 1024px a neighbor starts there, on a phone the screen ends there.
    for (const head of await heads.all()) expect.soft(await textPastEdge(head)).toEqual([])
    if (width === 320) expect.soft(await textPastEdge(page.getByTestId('children-mode'), width)).toEqual([])
    else expect.soft(await textPastEdge(heads.first().locator('xpath=preceding-sibling::div[1]'))).toEqual([])
  })
}
