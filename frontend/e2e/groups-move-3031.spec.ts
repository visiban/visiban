import { test, expect } from './fixtures/test'
import { BOARD_LIST_ITEM } from './fixtures/board'
import { routeAuth } from './helpers'

// #3031: Move to… (the `M` keyboard path), the access-impact confirmation, and the
// undo toast with ⌘Z / Ctrl+Z (#3032's toast, mounted here). Data as in the #3030 spec.

const owner = BOARD_LIST_ITEM.owner
let nextId = 1
function grp(name: string, parent: number | null, extra: Record<string, unknown> = {}) {
  return {
    id: nextId++, name, parent, parent_name: null as string | null, owner, description: '', member_preview: [owner], member_count: 8,
    board_count: 3, subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: true,
    health_status: null, effective_health_status: 'on_track', health_status_source: null,
    health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null,
    health_review_due_at: null, shared_labels: [], allowed_priorities: [], default_board_member_role: 'member',
    created_at: new Date().toISOString(), current_user_role: 'admin', current_user_role_source: null, ...extra,
  }
}
const acme = grp('Acme Corp', null)
const eng = grp('Engineering', acme.id)
const platform = grp('Platform', eng.id)
const infra = grp('Infrastructure', platform.id)
const backend = grp('Backend', eng.id)
const north = grp('Northwind Partners', null, { navigation_only: true, can_place_boards: false, current_user_role: null, member_preview: [] })
const ops = grp('Operations', null)
const runbooks = grp('Runbooks', ops.id)
const GROUPS = [acme, eng, platform, infra, backend, north, ops, runbooks]
for (const g of GROUPS) {
  g.subgroup_count = GROUPS.filter((c) => c.parent === g.id).length
  g.parent_name = GROUPS.find((p) => p.id === g.parent)?.name ?? null
}

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
const PREVIEW = {
  new_path: [{ id: acme.id, name: 'Acme Corp' }, { id: eng.id, name: 'Engineering' }, { id: backend.id, name: 'Backend' }],
  moves: { groups: 1, boards: 3, direct_members: 4 },
  access: { lost: 6, gained: 11, role_changed: 3, unchanged: 21 },
  cards_assigned_to_losers: 5,
  unassign_max: 500,
  subgroups_at_max_depth: 0,
  links_revoked: { invite: 0, share: 0 },
  guard_refusal: null,
}

let moveBodies: unknown[] = []
let undoCalls = 0
test.beforeEach(async ({ page }) => {
  moveBodies = []
  undoCalls = 0
  await routeAuth(page)
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: GROUPS.length, results: GROUPS })))
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: 0, next: null, previous: null, results: [] })))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => r.fulfill(json([])))
  await page.route(/\/api\/v1\/groups\/\d+\/move-preview\/people\/.*/, (r) => r.fulfill(json({
    count: 6, results: ['Ana', 'Ben', 'Cai'].map((n, i) => ({ id: 900 + i, username: n.toLowerCase(), display_name: n })),
  })))
  await page.route(/\/api\/v1\/groups\/\d+\/move-preview\/\?.*/, (r) => r.fulfill(json(PREVIEW)))
  await page.route(/\/api\/v1\/groups\/\d+\/move\/$/, (r) => {
    moveBodies.push(r.request().postDataJSON())
    return r.fulfill(json({ group: { ...infra, parent: backend.id, parent_name: 'Backend' }, history_entry_id: 77, undo_expires_at: new Date(Date.now() + 10_000).toISOString(), cards_unassigned: 0 }))
  })
  await page.route(/\/api\/v1\/groups\/\d+\/history\/77\/undo\/$/, (r) => {
    undoCalls += 1
    return r.fulfill(json({ id: 78, group: { id: infra.id, name: infra.name }, undoes: 77 }))
  })
  await page.route(new RegExp(`/api/v1/groups/${infra.id}/$`), (r) => r.fulfill(json(infra)))
})

async function openMove(page: import('@playwright/test').Page) {
  await page.goto('/groups')
  const row = page.getByRole('tree', { name: 'Groups' }).getByRole('treeitem', { name: /^Infrastructure/ })
  await row.click()
  await page.keyboard.press('m')
  return page.getByRole('dialog', { name: 'Move Infrastructure to…' })
}

for (const theme of ['light', 'dark'] as const) {
  test(`M opens Move to…, confirms with the access impact, and ⌘Z undoes (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
    await page.setViewportSize({ width: 1440, height: 900 })
    const dialog = await openMove(page)
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Review move' })).toBeDisabled()
    const picker = dialog.getByRole('tree', { name: 'New parent' })
    // Invalid targets stay listed, disabled, with their reason in words.
    await expect(picker.getByRole('treeitem', { name: /^Platform/ })).toHaveAttribute('aria-disabled', 'true')
    await expect(picker.getByRole('treeitem', { name: /^Platform/ })).toHaveAccessibleDescription('Already its parent')
    await picker.getByRole('treeitem', { name: /^Backend/ }).click()
    await dialog.getByRole('button', { name: 'Review move' }).click()

    const confirm = page.getByRole('dialog', { name: 'Move “Infrastructure” to Backend?' })
    await expect(confirm.getByTestId('move-after-path')).toHaveText('Acme Corp › Engineering › Backend › Infrastructure')
    await expect(confirm.getByText(/people lose access/)).toBeVisible()
    await confirm.getByRole('button', { name: /^See who/ }).first().click()
    await expect(confirm.getByText('and 3 more')).toBeVisible()
    await expect(confirm.getByRole('radio', { name: /Keep assignments and flag them/ })).toBeChecked()
    await expect(confirm.getByText('Logged in the audit trail. You can undo for 10 seconds.')).toBeVisible()
    await page.screenshot({ path: `test-results/3031-shots/04-confirm-${theme}.png` })
    await confirm.getByRole('button', { name: 'Move group' }).click()

    await expect(confirm).toBeHidden()
    expect(moveBodies).toEqual([{ parent: backend.id, card_assignment: 'keep_flag' }])
    await expect(page.getByText('Moved Infrastructure to Backend').first()).toBeVisible()
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.getByText('Moved Infrastructure back').first()).toBeVisible()
    expect(undoCalls).toBe(1)
  })
}

test('⌘Z in a text field is left to the field, not the move undo', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const dialog = await openMove(page)
  await dialog.getByRole('tree', { name: 'New parent' }).getByRole('treeitem', { name: /^Backend/ }).click()
  await dialog.getByRole('button', { name: 'Review move' }).click()
  await page.getByRole('dialog', { name: 'Move “Infrastructure” to Backend?' }).getByRole('button', { name: 'Move group' }).click()
  await expect(page.getByText('Moved Infrastructure to Backend').first()).toBeVisible()
  const search = page.getByPlaceholder(/Search/).first()
  await search.focus()
  await page.keyboard.press('ControlOrMeta+z')
  await page.waitForTimeout(300)
  expect(undoCalls).toBe(0)
  // The toast's own button still undoes inside the window.
  await page.getByRole('button', { name: /^Undo/ }).click()
  await expect(page.getByText('Moved Infrastructure back').first()).toBeVisible()
  expect(undoCalls).toBe(1)
})

// Phone in both themes (artboard 6): the build shots the owner compares side by side.
for (const theme of ['light', 'dark'] as const) {
  test(`phone: Move… opens the picker as a bottom sheet with 44 px controls (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/groups?in=${platform.id}&group=${infra.id}`)
    await page.getByRole('button', { name: 'Move…' }).click()
    const sheet = page.getByRole('dialog', { name: 'Move Infrastructure to…' })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByPlaceholder('Search groups')).toBeVisible()
    const review = sheet.getByRole('button', { name: 'Review move' })
    expect((await review.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await page.screenshot({ path: `test-results/3031-shots/06-phone-sheet-${theme}.png` })
  })
}

// Organize mode (#3031 AC1-3, 2b, artboard 3): hold the grip 250 ms, drop on a row or the Top level zone.
async function center(locator: import('@playwright/test').Locator) {
  const b = (await locator.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
async function lift(page: import('@playwright/test').Page, name: string) {
  await page.getByRole('button', { name: 'Organize' }).click()
  const grip = page.locator(`[aria-label="Move ${name} (hold to drag)"]`)
  const g = await center(grip)
  await page.mouse.move(g.x, g.y)
  await page.mouse.down()
  await page.waitForTimeout(350)
  await page.mouse.move(g.x + 10, g.y + 10, { steps: 4 })
}

for (const theme of ['light', 'dark'] as const) {
  test(`organize: hold, drag over targets with reasons, drop opens the confirmation (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/groups')
    const tree = page.getByRole('tree', { name: 'Groups' })
    await lift(page, 'Infrastructure')
    await expect(page.getByTestId('top-level-drop')).toContainText('Drop here to make it a top-level group')
    await expect(page.getByTestId('organize-banner')).toHaveText('Moving “Infrastructure” · Esc cancels')
    await expect(tree.getByRole('treeitem', { name: /^Platform/ })).toContainText('Already its parent')
    await expect(tree.getByRole('treeitem', { name: /^Northwind/ })).toContainText('Not an admin here')
    const target = await center(tree.getByRole('treeitem', { name: /^Backend/ }))
    await page.mouse.move(target.x, target.y, { steps: 8 })
    await expect(tree.getByRole('treeitem', { name: /^Backend/ })).toContainText('Drop to move here')
    await page.screenshot({ path: `test-results/3031-shots/03-organize-drag-${theme}.png` })
    await page.mouse.up()
    const confirm = page.getByRole('dialog', { name: 'Move “Infrastructure” to Backend?' })
    await expect(confirm.getByTestId('move-after-path')).toHaveText('Acme Corp › Engineering › Backend › Infrastructure')
    expect(moveBodies).toEqual([])
  })
}

test('organize: a click on the grip does not lift; Esc cancels a drag; the grip says Hold to move', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/groups')
  await page.getByRole('button', { name: 'Organize' }).click()
  const grip = page.locator('[aria-label="Move Infrastructure (hold to drag)"]')
  await grip.hover()
  await expect(page.getByRole('tooltip')).toHaveText('Hold to move')
  await grip.click()
  await expect(page.getByTestId('top-level-drop')).toHaveCount(0)
  await page.getByRole('button', { name: 'Organize' }).click()
  await lift(page, 'Infrastructure')
  await expect(page.getByTestId('top-level-drop')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('top-level-drop')).toHaveCount(0)
  await page.mouse.up()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('organize: a collapsed group opens after a 600 ms hover; the Top level zone accepts a drop', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/groups')
  const tree = page.getByRole('tree', { name: 'Groups' })
  const opsRow = tree.getByRole('treeitem', { name: /^Operations/ })
  if ((await opsRow.getAttribute('aria-expanded')) === 'true') {
    await opsRow.click()
    await page.keyboard.press('ArrowLeft')
  }
  await expect(opsRow).toHaveAttribute('aria-expanded', 'false')
  await lift(page, 'Infrastructure')
  const o = await center(opsRow)
  await page.mouse.move(o.x, o.y, { steps: 8 })
  await expect(opsRow).toHaveAttribute('aria-expanded', 'true', { timeout: 2000 })
  await expect(tree.getByRole('treeitem', { name: /^Runbooks/ })).toBeVisible()
  const top = await center(page.getByTestId('top-level-drop'))
  await page.mouse.move(top.x, top.y, { steps: 8 })
  await expect(page.getByTestId('top-level-drop')).toContainText('Drop to move here')
  await page.mouse.up()
  await expect(page.getByRole('dialog', { name: 'Move “Infrastructure” to the top level?' })).toBeVisible()
})

test('organize: the banner names Organize mode, then the lifted group and its levels (artboard 3)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/groups')
  await lift(page, 'Platform')
  await expect(page.getByTestId('organize-banner')).toHaveText('Moving “Platform” (2 levels with its subgroups) · Esc cancels')
  await expect(page.locator('body')).toContainText('+ 1 level of subgroups')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(page.getByTestId('organize-banner')).toHaveText('Organize mode · you can create, move and restructure groups you administer')
})
