import { test, expect } from './fixtures/test'
import { BOARD_LIST_ITEM } from './fixtures/board'
import { routeAuth } from './helpers'
import AxeBuilder from '@axe-core/playwright'

// #3029: the Groups page. A realistic tree (nesting, inherited health, direct and inherited
// admin, a navigation-only parent) so layout, wrapping and the 390px phone width are exercised.

const owner = BOARD_LIST_ITEM.owner
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
let nextId = 1
function grp(name: string, parent: number | null, extra: Record<string, unknown> = {}) {
  return {
    id: nextId++, name, parent, parent_name: null as string | null, owner, description: '', member_preview: [owner], member_count: 8,
    board_count: 3, subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: false,
    health_status: null, effective_health_status: 'on_track', health_status_source: { id: 1, name: 'Acme Corp' },
    health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null,
    health_review_due_at: null, shared_labels: [], allowed_priorities: [], default_board_member_role: 'member',
    created_at: ago(90), current_user_role: 'member', current_user_role_source: null, ...extra,
  }
}
const acme = grp('Acme Corp', null, { health_status: 'on_track', health_status_source: null, health_status_changed_at: ago(3), can_place_boards: true, current_user_role: 'admin', member_count: 142, board_count: 4, description: 'The whole company.' })
const eng = grp('Engineering', acme.id, { can_place_boards: true, current_user_role: 'admin', current_user_role_source: null, health_status: 'on_track', health_status_source: null, health_status_changed_at: ago(20) })
const platform = grp('Platform', eng.id, { can_place_boards: true, current_user_role: 'admin', current_user_role_source: { id: eng.id, name: 'Engineering' } })
const infra = grp('Infrastructure', platform.id, { health_status: 'at_risk', effective_health_status: 'at_risk', health_status_source: null, can_place_boards: true, current_user_role: 'admin', current_user_role_source: { id: eng.id, name: 'Engineering' }, is_starred: true })
const backup = grp('Backup and recovery', infra.id, { can_place_boards: true, current_user_role: 'admin', current_user_role_source: { id: eng.id, name: 'Engineering' }, board_count: 2, member_count: 3 })
const backend = grp('Backend', eng.id, { health_status: 'off_track', effective_health_status: 'off_track', health_status_source: null, can_place_boards: true, current_user_role: 'admin', is_starred: true })
const product = grp('Product', acme.id)
const design = grp('Design', product.id, { can_place_boards: true, current_user_role: 'admin', is_starred: true, board_count: 4, member_count: 12, description: 'Product design, research ops and the shared component library.' })
const research = grp('Research', product.id, { board_count: 2, member_count: 6 })
const roadmap = grp('Roadmap and planning with a deliberately long name that has to wrap on a phone', product.id, { board_count: 0, member_count: 14 })
const north = grp('Northwind Partners', null, { navigation_only: true, member_count: 0, board_count: 0, effective_health_status: null, health_status_source: null, current_user_role: null, member_preview: [] })
const joint = grp('Joint delivery', north.id)
const oss = grp('Open source community', null, { effective_health_status: null, health_status_source: null })
const GROUPS = [acme, eng, platform, infra, backup, backend, product, design, research, roadmap, north, joint, oss]
for (const g of GROUPS) {
  g.subgroup_count = GROUPS.filter((c) => c.parent === g.id).length
  g.parent_name = GROUPS.find((p) => p.id === g.parent)?.name ?? null
}

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

test.beforeEach(async ({ page }) => {
  await routeAuth(page)
  // The page listens on the selected group's channel; answer it here so the
  // dev proxy never reaches a real backend that would reject the socket.
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: GROUPS.length, results: GROUPS })))
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: 1, next: null, previous: null, results: [{ ...BOARD_LIST_ITEM, id: 101, name: 'Design reviews', group: design.id, group_name: 'Design' }] })))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => r.fulfill(json([
    { ...BOARD_LIST_ITEM, id: 101, name: 'Design reviews', card_count: 12 },
    { ...BOARD_LIST_ITEM, id: 102, name: 'Component backlog', card_count: 9 },
  ])))
})

const SHOTS = 'test-results/3029-shots'

async function noAxeViolations(page: import('@playwright/test').Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.length} ${v.nodes.map((n) => n.target.join(' ') + ' ' + (n.any[0]?.message ?? '')).join(' | ')}`)).toEqual([])
}

for (const theme of ['light', 'dark'] as const) {
  test(`browse, search and keyboard (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto('/groups')
    const tree = page.getByRole('tree', { name: 'Groups' })
    await expect(tree.getByRole('treeitem')).toHaveCount(GROUPS.length)
    await tree.getByRole('treeitem', { name: /^Design/ }).click()
    await expect(page.getByRole('complementary', { name: 'Design details' })).toContainText('Design reviews')
    await page.screenshot({ path: `${SHOTS}/01-browse-${theme}.png` })
    // #3249: the selected row's Admin chip is the tinted-on-tinted case.
    await noAxeViolations(page)

    // Keyboard: one tab stop, arrows move the selection, Left goes to the parent.
    await tree.getByRole('treeitem', { name: /^Design/ }).focus()
    await page.keyboard.press('ArrowLeft')
    await expect(tree.getByRole('treeitem', { name: /^Product/ })).toBeFocused()
    await expect(tree.getByRole('treeitem', { name: /^Product/ })).toHaveAttribute('aria-selected', 'true')

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.keyboard.press('/')
    await page.keyboard.type('back')
    await expect(page.getByRole('status').filter({ hasText: 'matches' })).toHaveText('2 matches in 6 rows')
    await tree.getByRole('treeitem', { name: /^Backup and recovery/ }).click()
    await page.screenshot({ path: `${SHOTS}/02-search-${theme}.png` })

    // Phone width: the page drills one level at a time (the phone drill-down is covered in
    // groups-phone-3035.spec.ts); nothing overflows the page horizontally.
    await page.getByRole('searchbox', { name: 'Search groups' }).fill('')
    await page.setViewportSize({ width: 390, height: 844 })
    // The wide pick wrote its parent level to ?in, so the phone detail is headed by that level.
    await expect(page.getByRole('heading', { level: 2, name: 'Infrastructure' })).toBeVisible()
    const main = page.locator('main').last()
    expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    await page.screenshot({ path: `${SHOTS}/browse-390-${theme}.png`, fullPage: true })
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`command palette lists a matching group (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/groups')
    await expect(page.getByRole('tree', { name: 'Groups' }).getByRole('treeitem')).toHaveCount(GROUPS.length)
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('infra')
    const results = page.getByRole('listbox', { name: 'Results' })
    await expect(results.getByRole('option', { name: /Infrastructure/ })).toBeVisible()
    await page.screenshot({ path: `${SHOTS}/07-palette-${theme}.png` })
    // #3249: the active option's muted path text.
    await noAxeViolations(page)
  })

  // #3249: the active option's board sublabel (muted text on the hover tint).
  test(`command palette board result active (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/groups')
    await expect(page.getByRole('tree', { name: 'Groups' }).getByRole('treeitem')).toHaveCount(GROUPS.length)
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('design reviews')
    const results = page.getByRole('listbox', { name: 'Results' })
    const board = results.getByRole('option', { name: /Design reviews/ })
    await expect(board).toBeVisible()
    await board.hover()
    await expect(board).toHaveAttribute('aria-selected', 'true')
    await noAxeViolations(page)
  })

  // #3249: a level 5 row shows "Level 5 of 6"; selected, it sits on the primary tint.
  test(`deep selected group row (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto('/groups')
    const tree = page.getByRole('tree', { name: 'Groups' })
    await tree.getByRole('treeitem', { name: /^Backup and recovery/ }).click()
    await expect(tree.getByRole('treeitem', { name: /^Backup and recovery/ })).toContainText('Level 5 of 6')
    await noAxeViolations(page)
  })

  test(`Home: Your groups card with Starred and Recent (${theme})`, async ({ page }) => {
    await page.addInitScript(([t, recent]) => {
      localStorage.setItem('user:prefs:theme', t)
      localStorage.setItem('user:prefs:recent-groups:1', recent)
    }, [theme, JSON.stringify([infra.id, design.id, joint.id])] as const)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const card = page.getByRole('region', { name: 'Your groups' })
    const starred = card.getByRole('list', { name: 'Starred' })
    await expect(starred.getByRole('link')).toHaveText(['Backendin Engineering3 boards · Off track', 'Designin Product4 boards', 'Infrastructurein Platform3 boards · At risk'])
    await expect(card.getByRole('list', { name: 'Recent' }).getByRole('link')).toHaveText([/^Infrastructure/, /^Design/, /^Joint delivery.*in Northwind Partners/])
    await expect(card.getByText(`${GROUPS.length} groups you can see`)).toBeVisible()
    await expect(card.getByRole('link', { name: 'Browse all groups' })).toHaveAttribute('href', '/groups')
    await card.screenshot({ path: `${SHOTS}/11-home-${theme}.png` })

    // Phone widths: 44px rows and nothing overflowing the card.
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await card.scrollIntoViewIfNeeded()
      expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      for (const link of await card.getByRole('link').all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await card.screenshot({ path: `${SHOTS}/11-home-${width}-${theme}.png` })
    }
  })
}
