import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard, openToolbarAction } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM, CARD, BOARD_USER, SWIMLANE, USER } from './fixtures/board'

// #2883 — a long unbroken name beside content-sized siblings must keep a readable width on a phone, not
// stack one character per line, and the siblings that move to the next line must stay inside the row. Each test
// MEASURES both in the real page: without the wrapping, the names were 0 to 76px wide or the siblings left the row.
const LONG = 'Extraordinarilylongunbrokennamethatkeepsgoingonandon'
const field = (id: number, name: string) => ({
  id, uid: `cfuid00000${id}`, name, field_type: 'text', choices: [], position: id, show_on_card: true, show_on_row: false,
  is_admin_only: false, is_required: false, help_text: '', band_visibility: 'hidden', number_prefix: '', number_suffix: '',
  number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
})
const board = {
  ...BOARD_FULL,
  custom_field_definitions: [field(1, LONG), field(2, 'Budget owner')],
  custom_field_sets: [{ id: 1, uid: 'fsuid000001', name: `Set ${LONG}`, description: null, position: 0, default_size: 'summary', scope: 'all', swimlanes: [], field_ids: [1], created_at: '2026-01-01T00:00:00Z' }],
  swimlane_custom_field_definitions: [field(3, LONG)],
  // One long-named lane whose cards are all stale and half of them overdue too (counted under both, #3708), so the lane list shows every label.
  swimlanes: [{ ...SWIMLANE, name: LONG }, { ...SWIMLANE, id: 2, uid: 'swim000002g', name: 'Second lane', position: 1 }],
  cards: [CARD, ...Array.from({ length: 11 }, (_, i) => ({ ...CARD, id: 20 + i, uid: `card0000${20 + i}n`, title: `Lane card ${i}`, position: i + 1 }))]
    .map((c, i) => ({ ...c, due_date: i % 2 ? '2020-01-01' : null, is_stale: true, column_entered_at: '2020-01-01T00:00:00Z', last_moved_at: '2020-01-01T00:00:00Z' })),
  members: [...BOARD_FULL.members, { id: 2, user: { id: 2, username: 'long', display_name: LONG, avatar_url: '' }, role: 'member', has_all_content_access: true, is_moderator: false, joined_at: '2026-01-01T00:00:00Z' }],
}
const comment = {
  id: 5, body: 'ok', author: { ...BOARD_USER, username: LONG, display_name: LONG },
  created_at: '2026-01-01T00:00:00Z', edited_at: '2026-01-02T00:00:00Z', imported_from_username: '',
}

async function setup(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 })
  await routeAuth(page)
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/**`, (route) => {
    const url = route.request().url()
    const body = url.endsWith(`/cards/${CARD.id}/`) ? CARD
      : url.includes('/comments/') ? [comment]
        : url.includes('/timeline/') ? { count: 0, next: null, previous: null, results: [] }
          : url.includes('/extensions/') ? { sections: [] }
            : url.includes('/stage-history/') ? { segments: [], blocked_spans: [] } : []
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 15_000 })
}

// 8ch at the smallest text size here is over 50px; a name squeezed by its siblings measures under 20px.
const expectReadable = async (name: Locator, floor = 50) => {
  await expect.poll(async () => (await name.boundingBox())?.width ?? 0).toBeGreaterThan(floor)
}

/** How far, in px, anything drawn inside `row` reaches past the row's right edge. */
const spillOf = (row: Locator) => row.evaluate((el) => {
  const edge = el.getBoundingClientRect().right
  return Math.max(0, ...Array.from(el.querySelectorAll('*'), (c) => c.getBoundingClientRect().right - edge))
})

/** The name is readable and nothing beside it leaves the row. */
const expectRowFits = async (row: Locator, name: Locator, floor = 50) => {
  await expectReadable(name, floor)
  await expect.poll(() => spillOf(row)).toBeLessThanOrEqual(1)
}

for (const width of [320, 390]) {
  test(`comment author name keeps its width at ${width}px (#2883)`, async ({ page }) => {
    await setup(page, width)
    await page.getByText(CARD.title).first().click()
    await page.getByRole('dialog').getByRole('tab', { name: /Comments|Activity/ }).first().click()
    const row = page.locator('[data-comment-id="5"]')
    await expect(row).toBeVisible()
    await expectReadable(row.locator(`span[title="${LONG}"]`))
  })

  test(`Board settings card field names keep their width at ${width}px (#2883)`, async ({ page }) => {
    await setup(page, width)
    await openToolbarAction(page, 'Settings')
    const dialog = page.getByRole('dialog', { name: 'Board settings' })
    const pick = async (section: RegExp) => {
      await dialog.getByRole('combobox', { name: /Section/ }).click()
      await page.getByRole('listbox', { name: 'Section' }).getByRole('option', { name: section }).click()
    }
    for (const section of [/^Card fields/, /^Swimlane fields/]) {
      await pick(section)
      const name = dialog.locator(`span.flex-1[title="${LONG}"]`).first()
      await expectRowFits(name.locator('xpath=..'), name)
    }
    // Expanding the field set shows its member list: the name sits beside the move and Remove buttons.
    await pick(/^Field sets/)
    await dialog.locator(`button[aria-expanded][title^="Set ${LONG}"]`).click()
    const member = dialog.getByRole('listitem').filter({ has: page.locator(`span[title="${LONG}"]`) }).last()
    await expectRowFits(member, member.locator(`span[title="${LONG}"]`).filter({ hasText: 'Text' }).last())
  })

  test(`Board settings member names keep their width at ${width}px (#2883)`, async ({ page }) => {
    await setup(page, width)
    await openToolbarAction(page, 'Settings')
    const dialog = page.getByRole('dialog', { name: 'Board settings' })
    await dialog.getByRole('combobox', { name: /Section/ }).click()
    await page.getByRole('listbox', { name: 'Section' }).getByRole('option', { name: /^Members/ }).click()
    const name = dialog.locator('p.break-words').filter({ hasText: LONG })
    await expect(dialog.getByText('Full access', { exact: true })).toBeVisible()
    await expectRowFits(name.locator('xpath=../../..'), name)
  })
}

// The Lanes menu is 320px wide on a desktop and a full-width sheet on a phone: a lane can carry five labels after its name.
for (const width of [320, 390, 1440]) {
  test(`Go to lane names keep their width beside the lane labels at ${width}px (#2883)`, async ({ page }) => {
    await setup(page, width)
    await page.getByRole('button', { name: 'Lanes', exact: true }).click()
    const option = page.getByRole('dialog', { name: 'Lanes' }).getByRole('option', { name: new RegExp(LONG) })
    for (const label of ['6 overdue', '12 stale', '12 cards', 'Current']) await expect(option).toContainText(label)
    await expectRowFits(option, option.locator('span.break-words'))
  })
}

// Group pages: the three rows the audit found squeezing a name beside content-sized siblings.
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
const group = (id: number, parent: number | null, extra: Record<string, unknown> = {}) => ({
  id, name: `${LONG}${id}`, parent, parent_name: null, owner: BOARD_USER, description: '', member_preview: [], member_count: 8,
  board_count: 3, subgroup_count: 1, navigation_only: false, is_starred: false, can_place_boards: true,
  health_status: null, effective_health_status: 'on_track', health_status_source: null,
  health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null,
  health_review_due_at: null, shared_labels: [], allowed_priorities: [], default_board_member_role: 'member',
  created_at: ago(90), current_user_role: 'admin', current_user_role_source: null, ...extra,
})
// A chain six levels deep with an off-track leaf, so every ancestor carries a rollup and the deep rows a level label.
const CHAIN = [1, 2, 3, 4, 5, 6].map((id) => group(id, id === 1 ? null : id - 1, id === 6 ? { health_status: 'off_track', effective_health_status: 'off_track', subgroup_count: 0 } : {}))
const ok = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

async function setupGroups(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 })
  await routeAuth(page)
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(ok({ count: CHAIN.length, results: CHAIN })))
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(ok({ count: 0, next: null, previous: null, results: [] })))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => r.fulfill(ok([])))
}

test('Groups tree names stay readable beside the detail panel at 1024px (#2883)', async ({ page }) => {
  await setupGroups(page, 1024)
  await page.goto('/groups')
  const tree = page.getByRole('tree', { name: 'Groups' })
  await expect(tree.getByRole('treeitem')).toHaveCount(CHAIN.length)
  for (const g of CHAIN) {
    const row = tree.locator(`[data-group-row="${g.id}"]`)
    const name = row.locator('span.break-words').first()
    await expectReadable(name)
    // The name and its labels stay inside the Group column, clear of the Health cell.
    await expect.poll(() => spillOf(row.locator(':scope > *').first())).toBeLessThanOrEqual(1)
  }
})

for (const width of [320, 390]) {
  test(`group page board name keeps its width beside a stale-review pill at ${width}px (#2883)`, async ({ page }) => {
    await setupGroups(page, width)
    const g = CHAIN[0]
    const stale = { ...BOARD_LIST_ITEM, id: 101, name: LONG, health_status: 'on_track', effective_health_status: 'on_track', health_status_source: null, health_status_changed_at: ago(18), health_review_days: 7, health_review_due_at: ago(11) }
    await page.route('**/api/v1/groups/1/', (r) => r.fulfill(ok(g)))
    await page.route('**/api/v1/groups/1/subgroups/', (r) => r.fulfill(ok([CHAIN[1]])))
    await page.route('**/api/v1/groups/1/descendant-boards/paged/**', (r) => r.fulfill(ok({ count: 1, offset: 0, page_size: 50, results: [{ ...stale, id: 102, group: 2, group_name: CHAIN[1].name, group_detail: { ancestors: [{ id: 1, name: CHAIN[0].name }] } }] })))
    await page.route('**/api/v1/groups/1/boards/', (r) => r.fulfill(ok([stale])))
    await page.route('**/api/v1/groups/1/members/', (r) => r.fulfill(ok([{ id: 1, user: BOARD_USER, role: 'admin', joined_at: ago(90) }])))
    await page.route('**/api/v1/groups/1/invite-links/**', (r) => r.fulfill(ok([])))
    await page.route('**/api/v1/groups/1/labels/', (r) => r.fulfill(ok([])))
    await page.goto('/groups/1')
    const row = page.locator('[data-board-id="101"]')
    await expect(page.getByText(/Not reviewed in/).first()).toBeVisible()
    const name = row.locator('span.break-words').first()
    await expectReadable(name)
    await page.getByRole('switch', { name: 'Show subgroup boards' }).or(page.getByText('Show subgroup boards')).first().click()
    const nested = page.locator('[data-subgroup-board-id="102"]')
    await expectReadable(nested.locator('span.break-words').first())
    // The row button keeps its content inside itself, clear of the health pill beside it.
    await expect.poll(() => spillOf(nested)).toBeLessThanOrEqual(1)
  })

  test(`parent picker names keep their width beside the disabled reason at ${width}px (#2883)`, async ({ page }) => {
    await setupGroups(page, 1024)
    await page.goto('/groups')
    await page.getByRole('tree', { name: 'Groups' }).locator('[data-group-row="1"]').click()
    await page.keyboard.press('m')
    await page.setViewportSize({ width, height: 800 })
    const dialog = page.getByRole('dialog')
    // Nothing under the moving group is selectable, so its rows start closed: a search opens them.
    await dialog.getByRole('searchbox').or(dialog.getByRole('textbox')).first().fill('keepsgoing')
    // Depth 2 and the deepest row, both inside the moving group.
    for (const id of [3, 6]) {
      const row = dialog.locator(`[data-picker-row="${id}"]`)
      await expect(row).toContainText('Inside the moving group')
      const name = row.locator('span.break-words').first()
      await expectReadable(name)
    }
  })
}

// The command palette's group rows: the name beside the health pill, the review cue and the board count.
const cued = { health_status: 'on_track', effective_health_status: 'on_track', health_status_changed_at: ago(18), health_review_days: 7, health_review_due_at: ago(11) }
for (const width of [320, 390, 768]) {
  test(`command palette group names keep their width at ${width}px (#2883)`, async ({ page }) => {
    await setupGroups(page, width)
    await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(ok({ count: 1, results: [group(1, null, cued)] })))
    await page.goto('/groups')
    await expect(page.getByText(LONG).first()).toBeVisible()
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Command palette search' }).fill('keepsgoing')
    const option = page.getByRole('listbox', { name: 'Results' }).getByRole('option', { name: new RegExp(LONG) })
    await expect(option).toContainText('Not reviewed in')
    await expectRowFits(option, option.locator('span.break-words').first())
  })

  test(`subgroup card names and health pills stay inside the card at ${width}px (#2883)`, async ({ page }) => {
    await setupGroups(page, width)
    await page.route('**/api/v1/groups/1/', (r) => r.fulfill(ok(CHAIN[0])))
    await page.route('**/api/v1/groups/1/subgroups/', (r) => r.fulfill(ok([group(2, 1, cued), group(3, 1, cued)])))
    await page.route('**/api/v1/groups/1/boards/', (r) => r.fulfill(ok([])))
    await page.route('**/api/v1/groups/1/members/', (r) => r.fulfill(ok([])))
    await page.route('**/api/v1/groups/1/invite-links/**', (r) => r.fulfill(ok([])))
    await page.route('**/api/v1/groups/1/labels/', (r) => r.fulfill(ok([])))
    await page.goto('/groups/1')
    const card = page.locator('li > button').filter({ hasText: `${LONG}2` })
    await expect(card).toContainText('Not reviewed in')
    await expectRowFits(card, card.locator('span.break-words').first())
  })
}

// Home: the All boards rows, and the Move board picker opened from one of them.
const homeBoard = {
  ...BOARD_LIST_ITEM, name: LONG, ...cued, health_status: 'off_track', effective_health_status: 'off_track',
  stage_counts: ['Backlog', 'Building', 'Done'].map((name, i) => ({ uid: `stage00000${i}`, name, color: '#6B7280', is_done: i === 2, card_count: 12 })),
}
async function setupHome(page: Page, width: number, groups: unknown[] = []) {
  await page.setViewportSize({ width, height: 900 })
  await routeAuth(page)
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(ok({ count: 1, next: null, previous: null, results: [homeBoard] })))
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(ok({ count: groups.length, results: groups })))
  await page.route(/\/api\/v1\/boards\/attention-counts\/\?/, (r) => r.fulfill(ok({ computed_at: ago(0), results: [{ board: 1, stale: 12, blocked: 3 }] })))
  await page.goto('/')
  const row = page.getByRole('region', { name: 'All boards' }).getByRole('listitem')
  await expect(row).toContainText('12 stale')
  return row
}

for (const width of [320, 390, 640, 768, 1024, 1280]) {
  test(`Home board names keep their width beside the row's columns at ${width}px (#2883)`, async ({ page }) => {
    const row = await setupHome(page, width)
    // From 640px the row has room for a name of about 20 characters; a phone keeps the 8-character floor.
    await expectRowFits(row, row.locator('span.break-words').first(), width < 640 ? 50 : 180)
  })
}

for (const width of [320, 390, 1440]) {
  test(`Move board names keep their width at every depth at ${width}px (#2883)`, async ({ page }) => {
    // Only the deepest group accepts the board, so the tree starts open and each other row says why it does not.
    const row = await setupHome(page, width, CHAIN.map((g) => ({ ...g, can_place_boards: g.id === 6 })))
    await row.getByRole('button', { name: /^More actions/ }).click()
    await page.getByRole('menuitem', { name: 'Move to group' }).click()
    const list = page.getByRole('radiogroup', { name: 'Destination group' })
    // The board's own name, in the line above the tree, wraps inside the dialog.
    await expect.poll(() => spillOf(page.getByRole('dialog', { name: 'Move board' }))).toBeLessThanOrEqual(1)
    for (const g of CHAIN) {
      const radio = list.getByRole('radio', { name: g.name })
      if (g.id !== 6) await expect(radio).toContainText('Group admins only')
      await expectRowFits(radio, radio.getByTitle(g.name))
    }
    await expect.poll(() => list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  })
}

// The lens lane label: its panel is resizable, 120px at the least and 200px by default.
for (const panel of [120, 160, 200]) {
  test(`lens lane names keep their width in a ${panel}px panel (#2883)`, async ({ page }) => {
    await setup(page, 1024)
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [`board:${BOARD_FULL.id}:lens-view-prefs`, JSON.stringify({ sidebarWidth: panel, columnWidths: {} })])
    for (const path of ['auth/user', 'auth/me']) await page.route(`**/api/v1/${path}/`, (r) => r.fulfill(ok({ ...USER, git_lens_enabled: true })))
    await page.route(`**/api/v1/git-lens/connections/${BOARD_FULL.id}/`, (r) => r.fulfill(ok({
      id: 1, provider: 'gitlab', repo_slug: 'acme/widgets', column_dim: 'pipeline', swimlane_dim: 'milestone', created_by: BOARD_USER, created_at: '', updated_at: '',
    })))
    await page.route(`**/api/v1/git-lens/board/${BOARD_FULL.id}/**`, (r) => r.fulfill(ok({
      columns: [{ key: 'todo', label: 'To Do', is_current: false }], swimlanes: [{ key: 'm1', label: LONG, is_current: true }],
      issues: [{
        number: 1, title: 'Lens issue', url: 'https://gitlab.com/acme/widgets/-/issues/1', state: 'open', labels: [], assignees: [], milestone: 'm1', milestone_due: null,
        milestone_state: 'active', column_keys: ['todo'], swimlane_keys: ['m1'], has_branch: false, has_open_pr: false, pipeline_evidence: null,
      }],
      fetched_at: ago(0), source: { provider: 'gitlab', repo: 'acme/widgets', url: 'https://gitlab.com/acme/widgets' }, truncated: false, total_count: 1,
      closed_limit: 50, closed_truncated: false, available_milestones: ['m1'],
    })))
    await page.goto(`/boards/${BOARD_FULL.id}?view=board`)
    await page.getByRole('button', { name: 'Lens', exact: true }).click()
    const name = page.locator(`span[title="${LONG}"]`)
    const label = page.locator('div.sticky.left-0').filter({ has: name }).last()
    await expect(label.getByText('Current', { exact: true })).toBeVisible()
    await expectRowFits(label, name)
    // The pill stays clear of the two buttons beside it.
    const pill = (await label.getByText('Current', { exact: true }).boundingBox())!
    const focus = (await label.getByRole('button', { name: /^Focus on/ }).boundingBox())!
    expect(pill.x + pill.width <= focus.x + 1 || pill.y >= focus.y + focus.height).toBe(true)
  })
}
