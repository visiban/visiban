import type { Locator } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { BOARD_LIST_ITEM } from './fixtures/board'
import { routeAuth } from './helpers'
import AxeBuilder from '@axe-core/playwright'

// #3030: create groups in place and the New group dialog's parent picker. Data as in the Groups page spec.
// (#3029 original note: the Groups page. A realistic tree (nesting, inherited health, direct and inherited
// admin, a navigation-only parent) so layout, wrapping and the 390px phone width are exercised.)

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

let created: Record<string, unknown>[] = []
let nextCreated = 500
test.beforeEach(async ({ page }) => {
  created = []
  await routeAuth(page)
  // The page listens on the selected group's channel; answer it here so the
  // dev proxy never reaches a real backend that would reject the socket.
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON() as { name: string; parent: number | null }
      const made = grp(body.name, body.parent, { id: nextCreated++, can_place_boards: true, current_user_role: 'admin', board_count: 0, member_count: 1, effective_health_status: null, health_status_source: null })
      created.push(made)
      return r.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(made) })
    }
    return r.fulfill(json({ count: GROUPS.length, results: GROUPS }))
  })
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: 1, next: null, previous: null, results: [{ ...BOARD_LIST_ITEM, id: 101, name: 'Design reviews', group: design.id, group_name: 'Design' }] })))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => r.fulfill(json([
    { ...BOARD_LIST_ITEM, id: 101, name: 'Design reviews', card_count: 12 },
    { ...BOARD_LIST_ITEM, id: 102, name: 'Component backlog', card_count: 9 },
  ])))
})


async function noAxeViolations(page: import('@playwright/test').Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.length} ${v.nodes.map((n) => n.target.join(' ') + ' ' + (n.any[0]?.message ?? '')).join(' | ')}`)).toEqual([])
}

const SHOTS = 'test-results/3030-shots'

for (const theme of ['light', 'dark'] as const) {
  test(`inline add: Enter, Tab, Esc (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/groups')
    const tree = page.getByRole('tree', { name: 'Groups' })
    const row = tree.getByRole('treeitem', { name: /^Platform/ })
    await row.click()
    await row.hover()
    await page.getByRole('button', { name: 'Add subgroup to Platform' }).click()
    const box = page.getByRole('textbox', { name: 'New subgroup name, under Platform' })
    await expect(box).toBeFocused()
    await box.fill('CI tooling')
    await page.keyboard.press('Enter')
    await expect(tree.getByRole('treeitem', { name: /CI tooling/ })).toContainText('Created')
    await box.fill('Local environments')
    await page.keyboard.press('Enter')
    await expect(tree.getByRole('treeitem', { name: /Local environments/ })).toContainText('Created')
    await box.fill('Release tool')
    await page.screenshot({ path: `${SHOTS}/03-inline-add-${theme}.png` })
    // #3250: the open new-name row must sit in the tree as a treeitem.
    await noAxeViolations(page)
    // Tab indents under the group just created, here a second level of the same chain.
    await page.keyboard.press('Enter')
    await expect(tree.getByRole('treeitem', { name: /Release tool/ })).toContainText('Created')
    await page.keyboard.press('Tab')
    const nested = page.getByRole('textbox', { name: 'New subgroup name, under Release tool' })
    await expect(nested).toBeFocused()
    expect(created.map((c) => c.parent)).toEqual([platform.id, platform.id, platform.id])
    await nested.fill('Pipelines')
    await page.keyboard.press('Enter')
    await expect(tree.getByRole('treeitem', { name: /Pipelines/ })).toContainText('Level 5 of 6')
    await page.keyboard.press('Tab')
    // Pipelines is level 5, so the next row is level 6: the limit is named and Tab stays.
    await expect(page.getByText('Level 6 of 6 · limit')).toBeVisible()
    await page.screenshot({ path: `${SHOTS}/03-inline-add-limit-${theme}.png` })
    await noAxeViolations(page)
    await page.keyboard.press('Tab')
    await expect(page.getByRole('textbox', { name: /New subgroup name/ })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('textbox', { name: /New subgroup name/ })).toHaveCount(0)
  })

  test(`New group dialog with the parent picker (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/groups')
    const tree = page.getByRole('tree', { name: 'Groups' })
    await tree.getByRole('treeitem', { name: /^Platform/ }).click()
    await page.getByRole('button', { name: 'New group', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'New group' })
    await expect(dialog.getByRole('button', { name: /Top level/ })).toHaveAttribute('aria-pressed', 'false')
    await dialog.getByLabel('Name').fill('Reliability')
    await expect(dialog.getByRole('treeitem', { name: /Northwind Partners/ })).toContainText('Not an admin here')
    await dialog.getByRole('searchbox', { name: 'Search parent groups' }).fill('plat')
    await expect(dialog).toContainText('Level 4 of 6')
    // Create fades in once the form is valid; let that transition finish before the shot.
    await expect(dialog.getByRole('button', { name: 'Create group' })).toBeEnabled()
    await expect.poll(() => dialog.getByRole('button', { name: 'Create group' }).evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
    await page.screenshot({ path: `${SHOTS}/05-new-group-dialog-${theme}.png` })
    await dialog.getByRole('button', { name: 'Create group' }).click()
    await expect.poll(() => created[0]).toMatchObject({ name: 'Reliability', parent: platform.id })
  })
}

test('New group dialog on a phone: picker rows and footer stay inside 390px with 44px targets', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/groups')
  // On a phone the header button is gone; the drill-down's bottom bar ("+ New group") opens the dialog (#3035).
  await page.getByRole('button', { name: '+ New group', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New group' })
  await expect(dialog).toBeVisible()
  const box = await dialog.boundingBox()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  for (const item of await dialog.getByRole('treeitem').all()) {
    expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  // Chromium may round a 44px box to 43.5.
  const touch = async (loc: Locator) => {
    const b = (await loc.boundingBox())!
    expect(b.height).toBeGreaterThanOrEqual(43.5)
    expect(b.width).toBeGreaterThanOrEqual(43.5)
  }
  await touch(dialog.getByRole('searchbox', { name: 'Search parent groups' }))
  await touch(dialog.getByRole('button', { name: /Top level/ }))
  const chevrons = dialog.locator('[role="tree"] button[aria-hidden="true"]')
  expect(await chevrons.count()).toBeGreaterThan(0)
  for (const c of await chevrons.all()) await touch(c)
  // A parent row's chevron overlaps its padding (-mx-3) at 44px, so its name must still start where a
  // leaf sibling's name does; without the negative margin the names stagger by the chevron's growth.
  const nameX = async (re: RegExp) => (await dialog.getByRole('treeitem', { name: re }).first().locator('.break-words').first().boundingBox())!.x
  const parentX = await nameX(/Acme Corp/)
  const leafX = await nameX(/Open source community/)
  expect(Math.abs(parentX - leafX)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: `${SHOTS}/05-new-group-dialog-phone.png` })
})
