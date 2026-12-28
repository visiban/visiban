import { test, expect } from './fixtures/test'
import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { openPhoneSheet, routeAuth } from './helpers'
import { BOARD_LIST_ITEM, USER } from './fixtures/board'

// #3034: the group Access tab (direct vs inherited roles). Mocked API: the viewer (user 1) is an
// admin of Infrastructure, which inherits from Engineering (a group the viewer can administer) and Acme.

const OWNER = { ...BOARD_LIST_ITEM.owner, id: 99 }
const person = (id: number, name: string) => ({ id, username: name.toLowerCase().replace(/ /g, '.'), display_name: name, avatar_url: '' })
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
const row = (over: Record<string, unknown>) => ({ joined_at: ago(30), is_inherited: false, inherited_from: null, inherited_from_group: null, inherited_role: null, ...over })
const ENG = { id: 10, name: 'Engineering' }
const ACME = { id: 9, name: 'Acme Corp' }

function group(id: number, name: string, parent: number | null, extra: Record<string, unknown> = {}) {
  return {
    id, name, parent, parent_name: null, owner: OWNER, description: '', member_preview: [], member_count: 6, board_count: 2,
    subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: true, health_status: null,
    effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null,
    health_status_note: null, health_review_days: null, health_review_due_at: null, shared_labels: [], allowed_priorities: [],
    default_board_member_role: 'member', created_at: ago(90), current_user_role: 'admin', current_user_role_source: null,
    custom_direct_count: 0, ...extra,
  }
}
const GROUPS = [group(9, 'Acme Corp', null, { can_place_boards: false }), group(10, 'Engineering', 9), group(11, 'Infrastructure', 10, { custom_direct_count: 2, subgroup_count: 2 })]
const SUBGROUPS = [group(20, 'Kubernetes clusters', 11, { custom_direct_count: 2 }), group(21, 'Observability', 11)]

const MEMBERS = (viewerRole: string) => [
  row({ id: 1, user: { ...person(USER.id, 'Test User') }, role: viewerRole }),
  row({ id: 2, user: person(2, 'Jordan Tran'), role: 'admin', inherited_role: 'member' }),
  row({ id: 3, user: person(3, 'Priya Desai'), role: 'viewer', inherited_role: 'member' }),
  row({ id: null, user: person(5, 'Sam Alvarez'), role: 'member', is_inherited: true, inherited_from: 'Engineering', inherited_from_group: ENG }),
  row({ id: null, user: person(6, 'Lee Kim'), role: 'viewer', is_inherited: true, inherited_from: 'Acme Corp', inherited_from_group: ACME }),
]

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
const REFUSAL = 'This person is an admin of Engineering, which this group inherits. A direct role here cannot be lower than admin.'

async function mock(page: Page, viewerRole: string, theme: 'light' | 'dark', navigationOnly = false) {
  await routeAuth(page)
  await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: GROUPS.length, results: GROUPS })))
  await page.route(/\/api\/v1\/groups\/11\/$/, (r) => r.fulfill(json({ ...GROUPS[2], current_user_role: viewerRole, ...(navigationOnly ? { navigation_only: true, member_count: 0, board_count: 0, subgroup_count: 0 } : {}) })))
  await page.route(/\/api\/v1\/groups\/11\/members\/$/, (r) => r.fulfill(json(MEMBERS(viewerRole))))
  await page.route(/\/api\/v1\/groups\/11\/members\/paged\/(\?.*)?$/, (r) => {
    const rows = MEMBERS(viewerRole)
    return r.fulfill(json({ count: rows.length, offset: 0, page_size: 50, results: rows }))
  })
  await page.route(/\/api\/v1\/groups\/11\/members\/\d+\/$/, (r) => r.fulfill(json({ detail: REFUSAL, code: 'below_inherited_admin' }, 400)))
  await page.route(/\/api\/v1\/groups\/11\/subgroups\/$/, (r) => r.fulfill(json(SUBGROUPS)))
  await page.route(/\/api\/v1\/groups\/11\/boards\/$/, (r) => r.fulfill(json([])))
}

async function expectTheme(page: Page, theme: 'light' | 'dark') {
  // A dark run that silently renders light would pass axe on the wrong palette.
  await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /(^|\s)dark(\s|$)/ : /^((?!\bdark\b).)*$/)
}

async function openAccess(page: Page, theme: 'light' | 'dark') {
  await page.goto('/groups/11?tab=access')
  await expectTheme(page, theme)
  await expect(page.getByTestId('group-access-tab')).toBeVisible()
}

test('a group admin sees the Access tab', async ({ page }) => {
  await mock(page, 'admin', 'light')
  await page.goto('/groups/11')
  await page.getByRole('link', { name: 'Access' }).click()
  await expect(page.getByTestId('group-access-tab')).toBeVisible()
})

test('the tab strip is on every view it names, Settings included', async ({ page }) => {
  await mock(page, 'admin', 'light')
  await page.goto('/groups/11?tab=settings')
  const nav = page.getByRole('navigation', { name: 'Group sections' })
  await expect(nav.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
  await nav.getByRole('link', { name: 'Access' }).click()
  await expect(page.getByTestId('group-access-tab')).toBeVisible()
})

test('a non-admin has no Access tab', async ({ page }) => {
  await mock(page, 'member', 'light')
  await page.goto('/groups/11?tab=access')
  await expect(page.getByRole('heading', { name: 'Infrastructure', level: 1 })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Access' })).toHaveCount(0)
  await expect(page.getByTestId('group-access-tab')).toHaveCount(0)
})

test('inherited rows and direct raised or lowered rows read differently', async ({ page }) => {
  await mock(page, 'admin', 'light')
  await openAccess(page, 'light')
  const table = page.getByTestId('access-people-table')
  const sam = table.getByRole('row', { name: /Sam Alvarez/ })
  await expect(sam).toContainText('Inherited from Engineering')
  await expect(sam.getByRole('link', { name: 'Change on Engineering' })).toBeVisible()
  await expect(table.getByRole('row', { name: /Lee Kim/ })).toContainText('Ask an admin of Acme Corp')
  const jordan = table.getByRole('row', { name: /Jordan Tran/ })
  await expect(jordan).toContainText('Raised here from Member')
  await expect(jordan).toContainText('raises inherited role')
  const priya = table.getByRole('row', { name: /Priya Desai/ })
  await expect(priya).toContainText('Lowered here from Member')
  await expect(priya).toContainText('lowers inherited role')
})

test('Change role shows the below-inherited-admin refusal', async ({ page }) => {
  await mock(page, 'admin', 'light')
  await openAccess(page, 'light')
  await page.getByRole('button', { name: 'Change role for Jordan Tran' }).click()
  await page.getByRole('combobox', { name: /, Role for Jordan Tran$/ }).click()
  await page.getByRole('option', { name: 'Viewer', exact: true }).click()
  await page.getByRole('button', { name: 'Save role for Jordan Tran' }).click()
  await expect(page.getByTestId('group-access-tab').getByRole('alert').filter({ hasText: /\S/ })).toHaveText(REFUSAL)
})

for (const width of [390, 320]) {
  test(`at ${width}px the Role list is a bottom sheet and Escape closes it before the edit (#3463)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await mock(page, 'admin', 'light')
    await openAccess(page, 'light')
    await page.getByRole('button', { name: 'Change role for Jordan Tran' }).click()
    const role = page.getByRole('combobox', { name: /, Role for Jordan Tran$/ })
    await expect(role).toBeFocused()
    await openPhoneSheet(page, role)
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-sheet="true"]')).toHaveCount(0)
    await expect(role).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(role).toHaveCount(0)
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`axe finds no WCAG AA violations (${theme})`, async ({ page }) => {
    await mock(page, 'admin', theme)
    await openAccess(page, theme)
    await expect(page.getByTestId('access-people-table')).toContainText('Lee Kim')
    // The Avatar's cyan and teal fills are a documented contrast exception (ui-conventions/cards.md,
    // 'Exceptions, not rescoped'), not this page's markup; everything else on the page is scanned.
    const results = await new AxeBuilder({ page }).exclude('[class*="bg-palette-cyan"]').exclude('[class*="bg-palette-teal"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ') + ' ' + n.html.slice(0, 160)).join(' | ')}`)).toEqual([])
  })
}

test('at 1440 the role note and the Change on link stay on one line', async ({ page }) => {
  await mock(page, 'admin', 'light')
  await openAccess(page, 'light')
  await page.setViewportSize({ width: 1440, height: 1000 })
  const table = page.getByTestId('access-people-table')
  for (const el of [
    table.getByText('Raised here from Member'),
    table.getByText('Lowered here from Member'),
    table.getByRole('link', { name: 'Change on Engineering' }),
  ]) {
    // One 12px or 14px line is under 24px tall; a wrapped one is at least twice that.
    expect((await el.boundingBox())!.height).toBeLessThan(24)
  }
})

test('phone widths: the table stacks and nothing overflows', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await mock(page, 'admin', 'light')
  await openAccess(page, 'light')
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    const table = page.getByTestId('access-people-table')
    await expect(table.locator('tbody tr').first()).toHaveCSS('display', 'flex')
    await expect(table.locator('thead')).toHaveCSS('position', 'absolute')
    const main = page.locator('main').last()
    expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    for (const b of await table.getByRole('button', { name: /^Change role/ }).all()) {
      expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
  }
})

// Screenshots last: run as the final Playwright pass (`--grep screenshots`).
for (const theme of ['light', 'dark'] as const) {
  for (const width of [1440, 390]) {
    test(`screenshots ${width} ${theme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 })
      await mock(page, 'admin', theme)
      await openAccess(page, theme)
      await expect(page.getByTestId('access-people-table')).toContainText('Lee Kim')
      const path = testInfo.outputPath(`08-group-access-direct-vs-inherited-${width}-${theme}.png`)
      if (width === 1440) {
        await page.screenshot({ path })
      } else {
        // fullPage does not follow the scroll inside <main>: let the container grow to its content, then shoot the page.
        const h = await page.locator('main').last().evaluate((el) => el.scrollHeight)
        await page.setViewportSize({ width, height: Math.max(844, h + 60) })
        await page.screenshot({ path })
      }
    })
  }
}

// #3229: switching tabs by clicking the strip never moves the strip or the content's left edge, keeps focus on the
// pressed tab, and keeps the active tab whole inside the strip (at 320px the strip scrolls).
const historyRoute = (page: import('@playwright/test').Page) =>
  page.route(/\/api\/v1\/groups\/11\/history\/(\?.*)?$/, (r) => r.fulfill(json({ count: 0, results: [] })))
const insideStrip = async (strip: import('@playwright/test').Locator, tab: string) => {
  const s = (await strip.boundingBox())!
  const t = (await strip.getByRole('link', { name: tab }).boundingBox())!
  return { ok: t.x >= s.x - 0.5 && t.x + t.width <= s.x + s.width + 0.5, strip: [s.x, s.x + s.width], tab: [t.x, t.x + t.width] }
}
for (const width of [1440, 390, 320]) {
  test(`the tab strip and content edge stay put across all four tabs at ${width}px`, async ({ page }) => {
    await mock(page, 'admin', 'light')
    await historyRoute(page)
    await page.setViewportSize({ width, height: 900 })
    const strip = page.getByRole('navigation', { name: 'Group sections' })
    // The first content box of each view: its left edge must be the same on every tab. On Settings that is the
    // section rail (a dropdown on phones), not the h3, which sits to the right of the rail.
    const content = {
      Overview: page.getByRole('heading', { name: 'Boards' }).first(),
      Access: page.getByTestId('group-access-tab'),
      History: page.getByRole('region', { name: 'History entries' }),
      Settings: page.getByRole('navigation', { name: 'Group settings sections' }).or(page.getByRole('combobox', { name: 'Section', exact: true })),
    }
    await page.goto('/groups/11')
    await expect(content.Overview).toBeVisible()
    const stripBoxes: { y: number; x: number }[] = []
    const contentX: number[] = []
    // Every pair of views, Settings to and from each of the others included.
    for (const tab of ['Access', 'Settings', 'History', 'Settings', 'Overview', 'Settings', 'Access', 'History', 'Overview'] as const) {
      const link = strip.getByRole('link', { name: tab })
      await link.click()
      await expect(link).toHaveAttribute('aria-current', 'page')
      await expect(content[tab]).toBeVisible()
      await expect(link, `${tab} keeps focus after its click`).toBeFocused()
      const inside = await insideStrip(strip, tab)
      expect(inside.ok, `${tab} whole inside the strip ${JSON.stringify(inside)}`).toBe(true)
      const s = (await strip.boundingBox())!
      stripBoxes.push({ y: Math.round(s.y), x: Math.round(s.x) })
      contentX.push(Math.round((await content[tab].boundingBox())!.x))
    }
    expect(new Set(stripBoxes.map((v) => v.y)).size, `strip y per tab ${JSON.stringify(stripBoxes)}`).toBe(1)
    expect(new Set(stripBoxes.map((v) => v.x)).size, `strip x per tab ${JSON.stringify(stripBoxes)}`).toBe(1)
    expect(new Set(contentX).size, `content x per tab ${JSON.stringify(contentX)}`).toBe(1)
  })
}

for (const width of [1440, 390]) {
  test(`a navigation-only group's strip (Overview, Settings) and content edge stay put at ${width}px (#3270)`, async ({ page }) => {
    await mock(page, 'admin', 'light', true)
    await page.setViewportSize({ width, height: 900 })
    const strip = page.getByRole('navigation', { name: 'Group sections' })
    const content = {
      // Only the overview view renders the Subgroups heading (a navigation-only group has no Boards); the page header shows on every view.
      Overview: page.getByRole('heading', { name: 'Subgroups' }),
      Settings: page.getByRole('navigation', { name: 'Group settings sections' }).or(page.getByRole('combobox', { name: 'Section', exact: true })),
    }
    await page.goto('/groups/11')
    await expect(content.Overview).toBeVisible()
    await expect(strip.getByRole('link')).toHaveText(['Overview', 'Settings'])
    await expect(page.getByRole('button', { name: 'Back to group' })).toHaveCount(0)
    const boxes: { y: number; x: number }[] = []
    const contentX: number[] = []
    for (const tab of ['Settings', 'Overview', 'Settings', 'Overview'] as const) {
      const link = strip.getByRole('link', { name: tab })
      await link.click()
      await expect(link).toHaveAttribute('aria-current', 'page')
      await expect(content[tab]).toBeVisible()
      await expect(link, `${tab} keeps focus after its click`).toBeFocused()
      const s = (await strip.boundingBox())!
      boxes.push({ y: Math.round(s.y), x: Math.round(s.x) })
      contentX.push(Math.round((await content[tab].boundingBox())!.x))
    }
    expect(new Set(boxes.map((v) => v.y)).size, `strip y ${JSON.stringify(boxes)}`).toBe(1)
    expect(new Set(boxes.map((v) => v.x)).size, `strip x ${JSON.stringify(boxes)}`).toBe(1)
    expect(new Set(contentX).size, `content x per tab ${JSON.stringify(contentX)}`).toBe(1)
  })
}

test('at 320px a Settings deep link and the header Group settings shortcut show the Settings tab whole', async ({ page }) => {
  await mock(page, 'admin', 'light')
  await page.setViewportSize({ width: 320, height: 800 })
  const strip = page.getByRole('navigation', { name: 'Group sections' })
  await page.goto('/groups/11?tab=settings')
  await expect(strip.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
  let inside = await insideStrip(strip, 'Settings')
  expect(inside.ok, `deep link ${JSON.stringify(inside)}`).toBe(true)
  // Back to Overview from the strip, then open Settings from outside the strip (the header's phone menu).
  await strip.getByRole('link', { name: 'Overview' }).click()
  await expect(strip.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page')
  inside = await insideStrip(strip, 'Overview')
  expect(inside.ok, `overview ${JSON.stringify(inside)}`).toBe(true)
  await page.getByRole('button', { name: 'Group actions' }).click()
  await page.getByRole('menuitem', { name: 'Group settings' }).click()
  await expect(strip.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
  inside = await insideStrip(strip, 'Settings')
  expect(inside.ok, `header shortcut ${JSON.stringify(inside)}`).toBe(true)
})

test('the Access tab carries the shared header and the top-bar actions', async ({ page }) => {
  await mock(page, 'admin', 'light')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/groups/11?tab=access')
  const header = page.getByTestId('group-page-header')
  await expect(header).toContainText('Infrastructure')
  await expect(header.getByRole('button', { name: 'Invite' })).toBeVisible()
  await expect(header.getByRole('button', { name: 'Group settings' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'New board' })).toBeVisible()
})
