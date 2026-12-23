import { test, expect, type Page, type Locator } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_FULL, USER } from './fixtures/board'

// #1132: end-to-end coverage for the Issue Board Lens itself (lens-toolbar.spec.ts
// covers only the toolbar layout, against a failing board fetch). The provider is
// never called: the lens board endpoint is mocked and answers from the query string,
// so the filter assertions prove the UI sends the server-side filter rather than
// narrowing the cards itself.
const LENS_CONNECTION = {
  id: 1,
  provider: 'gitlab',
  repo_slug: 'acme/widgets',
  column_dim: 'pipeline',
  swimlane_dim: 'milestone',
  created_by: { id: 1, username: 'u', display_name: 'U', avatar_url: '' },
  created_at: '',
  updated_at: '',
}

const PIPELINE_COLUMNS = [
  ['backlog', 'Backlog'],
  ['todo', 'To Do'],
  ['doing', 'Doing'],
  ['review', 'Review'],
  ['done', 'Done'],
].map(([key, label]) => ({ key, label, is_current: false }))

function issue(number: number, title: string, state: 'open' | 'closed', column: string, milestone = '1.0') {
  return {
    number,
    title,
    url: `https://gitlab.com/acme/widgets/-/issues/${number}`,
    state,
    labels: [] as { name: string; color: string }[],
    assignees: [] as { username: string; avatar_url: string | null }[],
    milestone,
    milestone_due: null,
    milestone_state: 'active',
    column_keys: [column],
    swimlane_keys: [milestone],
    has_branch: column === 'doing',
    has_open_pr: column === 'review',
    pipeline_evidence: column === 'doing' ? { branch: '2-fix-login', mr_number: null, mr_url: null, mr_closes: false } : null,
  }
}

const OPEN_ISSUES = [
  { ...issue(1, 'Write the spec', 'open', 'backlog'), labels: [{ name: 'bug', color: 'ff0000' }], assignees: [{ username: 'zed', avatar_url: null as string | null }] },
  issue(2, 'Fix the login redirect', 'open', 'doing', '2.0'),
  // Appears in two swimlanes, so the lane-count carrier renders (#2844).
  { ...issue(4, 'Shared across lanes', 'open', 'backlog'), swimlane_keys: ['1.0', '2.0'] },
]
const CLOSED_ISSUE = issue(3, 'Ship the beta', 'closed', 'done')

function lensData(issues: ReturnType<typeof issue>[], extra: Record<string, unknown> = {}) {
  const milestones = [...new Set(issues.map((i) => i.milestone))].sort()
  return {
    columns: PIPELINE_COLUMNS,
    swimlanes: milestones.map((m, n) => ({ key: m, label: m, is_current: n === 0 })),
    issues,
    fetched_at: new Date().toISOString(),
    source: { provider: 'gitlab', repo: 'acme/widgets', url: 'https://gitlab.com/acme/widgets' },
    truncated: false,
    total_count: issues.length,
    closed_limit: 50,
    closed_truncated: false,
    available_milestones: milestones,
    ...extra,
  }
}

interface Mock {
  /** Every query string the lens board endpoint was asked for, in order. */
  requests: URLSearchParams[]
  /** When true the next ?refresh=1 answers 502, as a degraded provider would with no stale copy. */
  failRefresh: boolean
}

async function setup(page: Page): Promise<Mock> {
  const mock: Mock = { requests: [], failRefresh: false }
  await routeAuth(page)
  const lensUser = { ...USER, git_lens_enabled: true }
  for (const path of ['auth/user', 'auth/me']) {
    await page.route(`**/api/v1/${path}/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(lensUser) }),
    )
  }
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(BOARD_FULL) }),
  )
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  await page.route(`**/api/v1/git-lens/connections/${BOARD_FULL.id}/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(LENS_CONNECTION) }),
  )
  await page.route(`**/api/v1/git-lens/board/${BOARD_FULL.id}/**`, (route) => {
    const params = new URL(route.request().url()).searchParams
    mock.requests.push(params)
    if (params.get('refresh') === '1' && mock.failRefresh) {
      return route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'lens_error', detail: 'Could not fetch issues from the provider.' }),
      })
    }
    // Server-side filtering is the server's job; this mock plays that part.
    const milestone = params.get('milestone')
    const inMilestone = (list: ReturnType<typeof issue>[]) =>
      milestone ? list.filter((i) => i.milestone === milestone) : list
    let body
    if (params.get('state') === 'open') body = lensData(inMilestone(OPEN_ISSUES), { closed_limit: null })
    else if (params.get('closed_limit') === '0') body = lensData(inMilestone(OPEN_ISSUES), { closed_limit: 0 })
    else body = lensData(inMilestone([...OPEN_ISSUES, CLOSED_ISSUE]))
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
  return mock
}

const card = (page: Page, number: number, title: string) =>
  page.getByRole('button', { name: `Open issue #${number}: ${title} (opens in new tab)` })

async function openLens(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/boards/${BOARD_FULL.id}?view=board`, { timeout: 60_000 })
  const tab = page.getByRole('button', { name: 'Lens', exact: true })
  await expect(tab).toBeVisible({ timeout: 30_000 })
  await tab.click()
  await expect(card(page, 1, 'Write the spec')).toBeVisible()
}

async function showFilters(page: Page) {
  await page.getByRole('button', { name: /^Filters/ }).click()
  await expect(page.getByRole('search', { name: 'Lens filters' })).toBeVisible()
}

test.describe('Issue Board Lens', () => {
  test('renders the derived pipeline columns with the provider issues in them', async ({ page }) => {
    await setup(page)
    await openLens(page)
    for (const label of ['Backlog', 'To Do', 'Doing', 'Review', 'Done']) {
      await expect(page.getByRole('separator', { name: `Resize ${label} column` })).toBeAttached()
    }
    await expect(card(page, 2, 'Fix the login redirect')).toBeVisible()
    await expect(card(page, 3, 'Ship the beta')).toBeVisible()
    await expect(page.getByText('Read-only lens ·')).toBeVisible()
  })

  // #3378: a column drag is painted live onto the header and every lane cell, and the width is
  // saved once, after release (deferred and coalesced), not on every mousemove.
  test('a column resize drag widens the column live and saves the width once, after release', async ({ page }) => {
    await setup(page)
    await openLens(page)
    const key = `board:${BOARD_FULL.id}:lens-view-prefs`
    const handle = page.getByRole('separator', { name: 'Resize Doing column' })
    const header = handle.locator('xpath=..')
    const before = (await header.boundingBox())!.width
    const box = (await handle.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 60, y, { steps: 6 })
    await page.mouse.move(x + 120, y, { steps: 6 })
    await expect.poll(async () => (await header.boundingBox())!.width).toBeGreaterThan(before + 100)
    expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBeNull()
    await page.mouse.up()
    await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), key)).not.toBeNull()
    const saved = JSON.parse((await page.evaluate((k) => localStorage.getItem(k), key))!)
    const widths = Object.values(saved.columnWidths as Record<string, number>)
    expect(widths).toHaveLength(1)
    expect(widths[0]).toBeGreaterThan(before + 100)
    // The width stays after release: the commit renders what the drag painted.
    expect(Math.round((await header.boundingBox())!.width)).toBe(Math.round(widths[0]))
  })

  test('card-face tooltips show on hover despite the stretched open button (#2844)', async ({ page }) => {
    await setup(page)
    await openLens(page)
    // Every lifted carrier (label, milestone, branch, lane-count, avatar, title, number) must be
    // the hit target at its center, not the stretched button.
    const reachable = (loc: Locator) =>
      loc.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        return hit !== null && el.contains(hit)
      })
    const carriers = page.locator('[title]:not(a):not(button)')
    const n = await carriers.count()
    const seen = { milestone: 0, branch: 0, label: 0, assignee: 0, lanes: 0 }
    for (let i = 0; i < n; i++) {
      const c = carriers.nth(i)
      if (!(await c.isVisible())) continue
      const t = (await c.getAttribute('title')) ?? ''
      if (t.startsWith('Milestone: ')) seen.milestone++
      else if (t.startsWith('Linked branch: ')) seen.branch++
      else if (t === 'bug') seen.label++
      else if (t === 'zed') seen.assignee++
      else if (t.startsWith('This issue appears')) seen.lanes++
      else continue
      expect(await reachable(c), `title="${t}" is reachable`).toBe(true)
    }
    for (const [kind, count] of Object.entries(seen)) {
      expect(count, `${kind} carrier rendered`).toBeGreaterThan(0)
    }
    // Title and number carry no title attribute, so select them by text.
    const title = page.getByText('Write the spec', { exact: true })
    const number = page.getByText('#1', { exact: true })
    await expect(title).toBeVisible()
    await expect(number).toBeVisible()
    expect(await reachable(title), 'title text is reachable').toBe(true)
    expect(await reachable(number), 'issue number is reachable').toBe(true)
  })

  test('a State filter is sent to the server and narrows the cards to its answer', async ({ page }) => {
    const mock = await setup(page)
    await openLens(page)
    await showFilters(page)
    await page.getByRole('button', { name: /State: All/ }).click()
    await page.getByRole('menuitem', { name: 'State: Open' }).click()
    await expect(card(page, 3, 'Ship the beta')).toHaveCount(0)
    await expect(card(page, 1, 'Write the spec')).toBeVisible()
    expect(mock.requests.at(-1)?.get('state')).toBe('open')
    await expect(page).toHaveURL(/[?&]state=open/)
  })

  test('a Milestone filter is sent to the server and narrows the cards to its answer', async ({ page }) => {
    const mock = await setup(page)
    await openLens(page)
    await expect(card(page, 2, 'Fix the login redirect')).toBeVisible()
    await showFilters(page)
    await page.getByLabel('Filter by milestone').fill('1.0')
    await expect.poll(() => mock.requests.at(-1)?.get('milestone')).toBe('1.0')
    await expect(card(page, 2, 'Fix the login redirect')).toHaveCount(0)
    await expect(card(page, 1, 'Write the spec')).toBeVisible()
    await expect(card(page, 3, 'Ship the beta')).toBeVisible()
    await expect(page).toHaveURL(/[?&]milestone=1\.0/)
  })

  test('the Closed filter hides closed issues at the server and the banner says so (#1581)', async ({ page }) => {
    const mock = await setup(page)
    await openLens(page)
    // The API's own default is the pre-#1581 all-states read (the 1.x contract),
    // so the web app always asks for its 50 explicitly.
    expect(mock.requests[0].get('closed_limit')).toBe('50')
    await expect(page).not.toHaveURL(/closed_limit=/)
    await showFilters(page)
    await page.getByRole('button', { name: /Closed: Last 50/ }).click()
    await page.getByRole('menuitem', { name: 'Closed: Hidden' }).click()
    await expect(card(page, 3, 'Ship the beta')).toHaveCount(0)
    expect(mock.requests.at(-1)?.get('closed_limit')).toBe('0')
    await expect(page.getByTestId('lens-closed-note')).toHaveText('Closed issues hidden')
    await expect(page).toHaveURL(/[?&]closed_limit=0/)
  })

  test('a failed refresh keeps the last good board on screen', async ({ page }) => {
    const mock = await setup(page)
    await openLens(page)
    mock.failRefresh = true
    await page.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect.poll(() => mock.requests.some((p) => p.get('refresh') === '1')).toBe(true)
    // The degraded provider never replaces the board with the error state.
    await expect(page.getByText('Could not load the lens')).toHaveCount(0)
    await expect(card(page, 1, 'Write the spec')).toBeVisible()
    await expect(card(page, 3, 'Ship the beta')).toBeVisible()
  })
})
