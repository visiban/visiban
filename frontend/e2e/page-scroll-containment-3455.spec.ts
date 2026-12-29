import type { Locator } from '@playwright/test'
import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM, BOARD_USER, CARD } from './fixtures/board'
import { openAnalytics } from './fixtures/analytics'

// #3455 — a page pane that is not positioned lets `sr-only` (position: absolute) content lay out
// against the document, which then scrolls past the app into blank space and carries the header off.
// jsdom has no layout, so this measures. Every pane gets content taller than the screen with an
// sr-only element at its end; removing `relative` from a pane fails the page that uses it.

const WIDTHS = [390, 768, 1280]
const HEIGHT = 844

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

async function overflow(page: Page) {
  return page.evaluate(() => {
    const d = document.documentElement
    return { down: d.scrollHeight - d.clientHeight, across: d.scrollWidth - d.clientWidth }
  })
}

/**
 * Absolutely positioned content (sr-only text included) that lays out outside the scroller it sits in.
 * Inside a sideways scroller such an element keeps its place in the unscrolled row, so it widens the
 * positioned page pane around it and the pane scrolls sideways.
 */
async function escapes(page: Page) {
  return page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('#root *')).flatMap((el) => {
    if (getComputedStyle(el).position !== 'absolute' || !el.offsetParent) return []
    let scroller = el.parentElement
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowX)) scroller = scroller.parentElement
    if (!scroller || scroller.contains(el.offsetParent)) return []
    return [`"${el.textContent?.slice(0, 40)}" in ${scroller.tagName}.${scroller.className}`.slice(0, 160)]
  }))
}

/** The pane shows everything it holds at this width: nothing to scroll sideways to. */
async function expectNoSidewaysPane(pane: Locator, where: string) {
  await expect.poll(() => pane.evaluate((el) => el.scrollWidth - el.clientWidth), { message: `${where}: the pane scrolls sideways` }).toBe(0)
}

/** Lengthen every page-sized scroll pane, scroll it to its end, and check the document stayed put. */
async function expectContained(page: Page, where: string) {
  const panes = await page.evaluate(() => {
    Array.from(document.querySelectorAll('[data-probe3455]')).forEach((n) => n.remove())
    const found = Array.from(document.querySelectorAll<HTMLElement>('#root *')).filter((el) => {
      const y = getComputedStyle(el).overflowY
      return (y === 'auto' || y === 'scroll') && el.clientHeight > 150 && el.clientWidth > 250
    })
    for (const pane of found) {
      const probe = document.createElement('div')
      probe.dataset.probe3455 = ''
      probe.style.cssText = 'flex:none;height:2500px;width:1px;grid-column:1/-1'
      const hidden = document.createElement('span')
      hidden.className = 'sr-only'
      hidden.textContent = 'end of pane'
      const tail = document.createElement('div')
      tail.dataset.probe3455 = ''
      tail.style.flex = 'none'
      tail.append(hidden)
      pane.append(probe, tail)
    }
    return found.map((pane) => {
      pane.scrollTop = pane.scrollHeight
      // The sr-only element must be laid out inside its own pane, even where an outer ancestor would
      // happen to hide the overflow today.
      const box = pane.querySelector<HTMLElement>(':scope > [data-probe3455] > .sr-only')!.offsetParent
      return { pane: `${pane.tagName}.${pane.className}`.slice(0, 120), scrolled: pane.scrollTop, contained: !!box && pane.contains(box) }
    })
  })
  expect(panes.length, `${where}: no scroll pane found`).toBeGreaterThan(0)
  expect(panes.some((p) => p.scrolled > 0), `${where}: nothing scrolled ${JSON.stringify(panes)}`).toBe(true)
  expect(panes.filter((p) => p.scrolled > 0 && !p.contained), `${where}: sr-only content escapes a pane`).toEqual([])
  expect(await escapes(page), `${where}: content escapes the scroller it sits in`).toEqual([])
  expect(await overflow(page), `${where}: the document scrolls`).toEqual({ down: 0, across: 0 })
  const header = (await page.locator('header').first().boundingBox())!
  expect(Math.round(header.y), `${where}: the header left the screen`).toBe(0)
}

async function atEveryWidth(page: Page, path: string, ready: () => Promise<unknown>) {
  await page.setViewportSize({ width: WIDTHS[0], height: HEIGHT })
  await page.goto(path)
  await ready()
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: HEIGHT })
    await ready()
    await expectContained(page, `${path} at ${width}`)
  }
}

// Admin, Groups and the board are fetched on first use (#3374), and the shell's <main> and header are there
// before them, so each page waits on something its own code renders.
const main = (page: Page) => () => expect(page.locator('main main, main').last()).toBeVisible()
const pageHeading = (page: Page, level: number) => () => expect(page.locator('main').getByRole('heading', { level }).first()).toBeVisible()

async function adminMocks(page: Page) {
  await routeAuth(page)
  await page.route('**/api/v1/auth/user/', (r) => r.fulfill(json({ ...BOARD_USER, is_site_admin: true })))
  await page.route('**/api/v1/auth/me/connected-accounts/', (r) => r.fulfill(json([])))
  await page.route('**/api/v1/auth/tokens/', (r) => r.fulfill(json([])))
  await page.route('**/api/v1/auth/tokens/policy/', (r) => r.fulfill(json({ max_lifetime_days: null })))
  await page.route('**/api/v1/admin/**', (r) => r.fulfill(json({ count: 0, offset: 0, page_size: 50, results: [], links: [] })))
  await page.route('**/api/v1/admin/invite-links/', (r) => r.fulfill(json([])))
}

test.describe('page scroll containment (#3455)', () => {
  // The two cases that failed as reported: no injected content.
  for (const tab of ['general', 'email']) {
    test(`Site admin ${tab} does not scroll the document as rendered`, async ({ page }) => {
      await adminMocks(page)
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: HEIGHT })
        await page.goto(`/admin?tab=${tab}`)
        await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible()
        await expect.poll(() => overflow(page), { message: `${tab} at ${width}` }).toEqual({ down: 0, across: 0 })
      }
    })
  }

  for (const tab of ['general', 'email', 'users', 'invite_links', 'board_invites', 'legacy_tokens']) {
    test(`Site admin ${tab}`, async ({ page }) => {
      await adminMocks(page)
      await atEveryWidth(page, `/admin?tab=${tab}`, pageHeading(page, 2))
    })
  }

  for (const tab of ['profile', 'security', 'access-tokens', 'notifications', 'appearance', 'behavior', 'about']) {
    test(`user settings ${tab}`, async ({ page }) => {
      await adminMocks(page)
      await atEveryWidth(page, `/settings?tab=${tab}`, () => expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible())
    })
  }

  test('Home', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
    await atEveryWidth(page, '/', main(page))
  })

  test('Groups, a group page on every tab, and Needs reassignment', async ({ page }) => {
    const group = {
      id: 11, name: 'Infrastructure', parent: null, parent_name: null, owner: BOARD_LIST_ITEM.owner, description: '',
      member_preview: [], member_count: 0, board_count: 0, subgroup_count: 0, navigation_only: false, is_starred: false,
      can_place_boards: true, health_status: null, effective_health_status: null, health_status_source: null,
      health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null,
      health_review_due_at: null, shared_labels: [], allowed_priorities: [], default_board_member_role: 'member',
      created_at: '2026-01-01T00:00:00Z', current_user_role: 'admin', current_user_role_source: null, custom_direct_count: 0,
    }
    await routeAuth(page)
    await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
    await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: 1, results: [group] })))
    await page.route(/\/api\/v1\/groups\/11\/$/, (r) => r.fulfill(json(group)))
    await page.route(/\/api\/v1\/groups\/11\/(members|subgroups|boards|invite-links)\/(\?.*)?$/, (r) => r.fulfill(json([])))
    await page.route(/\/api\/v1\/groups\/11\/members\/paged\/(\?.*)?$/, (r) => r.fulfill(json({ count: 0, offset: 0, page_size: 50, results: [] })))
    await page.route(/\/api\/v1\/groups\/11\/history\/(\?.*)?$/, (r) => r.fulfill(json({ results: [], has_more: false })))
    await page.route(/\/api\/v1\/needs-reassignment\/(\?.*)?$/, (r) => r.fulfill(json({ count: 0, offset: 0, page_size: 50, results: [], boards: [] })))

    await atEveryWidth(page, '/groups', pageHeading(page, 1))
    const title = () => expect(page.getByRole('heading', { name: 'Infrastructure', level: 1 })).toBeVisible()
    for (const query of ['', '?tab=access', '?tab=history', '?tab=settings', '?tab=settings&section=invite-links', '?tab=settings&section=danger-zone']) {
      await atEveryWidth(page, `/groups/11${query}`, title)
    }
    const subgroup = (id: number) => ({
      ...group, id, name: `Subgroup ${id}`, parent: 11, parent_name: group.name, health_status: 'at_risk', effective_health_status: 'at_risk',
      health_status_source: null, health_status_changed_at: '2026-01-01T00:00:00Z', health_review_days: 7, health_review_due_at: '2026-01-08T00:00:00Z',
    })
    await page.route(/\/api\/v1\/groups\/11\/subgroups\/(\?.*)?$/, (r) => r.fulfill(json([12, 13, 14].map(subgroup))))
    await page.setViewportSize({ width: WIDTHS[0], height: HEIGHT })
    await page.goto('/groups/11')
    await expect(page.getByRole('button', { name: /Subgroup 14/ }).last()).toBeAttached()
    await expectNoSidewaysPane(page.locator('main').last(), 'group with subgroups')
    await expectContained(page, 'group with subgroups')

    await atEveryWidth(page, '/needs-reassignment', () => expect(page.getByRole('heading', { name: 'Needs reassignment', level: 2 })).toBeVisible())
  })

  for (const view of ['board', 'summary', 'history']) {
    test(`board ${view}`, async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page)
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/summary/`, (r) => r.fulfill(json({ swimlanes: [], extension_panels: [] })))
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/movements/**`, (r) => r.fulfill(json({
        count: 1, offset: 0, page_size: 50,
        results: [{
          id: 1, card_uid: CARD.uid, card_title: CARD.title, from_column: 1, from_column_name: 'Todo', from_column_uid: 'c1',
          to_column: 2, to_column_name: 'Done', to_column_uid: 'c2', from_swimlane: null, from_swimlane_name: '', from_swimlane_uid: '',
          to_swimlane: null, to_swimlane_name: '', to_swimlane_uid: '', moved_by: null, moved_at: '2026-12-01T00:00:00Z', notes: '',
        }],
      })))
      const shown = {
        board: page.getByText(CARD.title).first(),
        summary: page.getByRole('group', { name: 'Swimlane summary table' }),
        history: page.getByRole('table', { name: 'Movement history' }),
      }[view]!
      await atEveryWidth(page, `/boards/${BOARD_FULL.id}?view=${view}`, () => expect(shown).toBeVisible())
    })
  }

  test('board analytics', async ({ page }) => {
    await openAnalytics(page)
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: HEIGHT })
      await expect(page.getByTestId('flow-column-box').first()).toBeVisible()
      await expectNoSidewaysPane(page.getByTestId('analytics-page'), `analytics at ${width}`)
      await expectContained(page, `analytics at ${width}`)
    }
  })

  // Rows that scroll sideways inside a page pane, with sr-only text in the part that is off screen.
  test('Home with a row of recent boards', async ({ page }) => {
    const boards = [1, 2, 3].map((id) => ({ ...BOARD_LIST_ITEM, id, uid: `board0000${id}x`, name: `Board ${id}` }))
    await routeAuth(page)
    await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: 3, next: null, previous: null, results: boards })))
    await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: 0, next: null, previous: null, results: [] })))
    await page.route(/\/api\/v1\/boards\/attention-counts\/\?/, (r) => r.fulfill(json({
      computed_at: '2026-12-16T10:42:00Z', results: boards.map((b) => ({ board: b.id, stale: 4, blocked: 2 })),
    })))
    await page.addInitScript((recent) => localStorage.setItem('user:prefs:recent-boards:1', recent), JSON.stringify(boards.map(({ id, name }) => ({ id, name }))))
    const tiles = page.getByRole('region', { name: 'Jump back in' })
    await page.setViewportSize({ width: WIDTHS[0], height: HEIGHT })
    await page.goto('/')
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: HEIGHT })
      await expect(tiles.getByText('4 stale')).toHaveCount(3)
      await expectNoSidewaysPane(page.locator('main').last(), `Home at ${width}`)
      await expectContained(page, `Home tiles at ${width}`)
    }
  })

  test('shared board', async ({ page }) => {
    const token = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b' // gitleaks:allow -- fake share token for a mocked route
    await routeAuth(page)
    await page.route(`**/api/share/${token}/`, (r) => r.fulfill(json({
      uid: 'shareuid3455', name: 'Shared board', labels: [], computed_values: [],
      columns: [{ id: 1, uid: 'col1', name: 'Todo', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: false, is_done: false }],
      swimlanes: [{ id: 10, uid: 'lane0', name: 'Lane', position: 0, color: '#3B82F6', is_collapsed: false, created_at: '' }],
      cards: [{
        uid: 'card0', column: 1, swimlane: 10, title: CARD.title, priority: 'medium', assignee: null, labels: [], due_date: null,
        weight: null, position: 0, last_moved_at: null, checklist_total: 0, checklist_done: 0, is_stale: false, blocker_count: 0,
      }],
    })))
    // The phone board replaces the grid after a resize; wait for that swap before probing.
    const layoutSettled = (width: number) => expect(page.getByTestId('share-phone-board')).toHaveCount(width < 640 ? 1 : 0)
    await atEveryWidth(page, `/share/${token}`, async () => {
      await expect(page.getByText(CARD.title).first()).toBeVisible()
      await layoutSettled(page.viewportSize()!.width)
    })

    // The document no longer scrolls, so each pane scrolls from the keyboard.
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: HEIGHT })
      await layoutSettled(width)
      const pane = page.getByRole('region', { name: 'Board', exact: true })
      await expect(pane).toHaveAttribute('tabindex', '0')
      await expectContained(page, `share keyboard at ${width}`)
      await pane.evaluate((n) => { n.scrollTop = 0 })
      await pane.focus()
      await page.keyboard.press('PageDown')
      await expect.poll(() => pane.evaluate((n) => n.scrollTop)).toBeGreaterThan(0)
    }
    // Print keeps every row: the pane's full height becomes page height.
    await page.emulateMedia({ media: 'print' })
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(2500)
  })

  test('shared board with no columns, on a phone', async ({ page }) => {
    const token = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b' // gitleaks:allow -- fake share token for a mocked route
    await routeAuth(page)
    await page.route(`**/api/share/${token}/`, (r) => r.fulfill(json({
      uid: 'shareuid3455', name: 'Empty board', labels: [], computed_values: [], columns: [], swimlanes: [], cards: [],
    })))
    await page.setViewportSize({ width: WIDTHS[0], height: HEIGHT })
    await page.goto(`/share/${token}`)
    const summary = page.getByTestId('share-board-summary')
    await expect(summary).toBeVisible()
    expect(await overflow(page)).toEqual({ down: 0, across: 0 })
    const box = (await summary.boundingBox())!
    const header = (await page.locator('header').first().boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(WIDTHS[0])
    expect(box.y).toBeGreaterThanOrEqual(header.y + header.height)
  })
})
