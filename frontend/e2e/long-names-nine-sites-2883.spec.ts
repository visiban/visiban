import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard, openToolbarAction } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM, CARD, BOARD_USER } from './fixtures/board'

// #2883 — the group page heading and the nine `flex-1 min-w-0 break-words` sites, each MEASURED at 320px
// with an unbroken name: the name keeps a readable width, stays on screen, and pushes nothing out of its row.
const LONG = 'Extraordinarilylongunbrokennamethatkeepsgoingonandon'
const WIDTH = 320
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
const ok = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

/** Readable (not one character per line), inside the screen, and the row's content does not spill past it. */
async function expectFits(name: Locator, row: Locator = name.locator('xpath=..')) {
  await expect(name).toBeVisible()
  await expect.poll(async () => (await name.boundingBox())?.width ?? 0).toBeGreaterThan(50)
  await expect.poll(async () => {
    const box = await name.boundingBox()
    return box ? box.x + box.width : Infinity
  }).toBeLessThanOrEqual(WIDTH + 0.5)
  // The text itself, not just its box: a box that fits can still hold a string that runs past it.
  await expect.poll(() => name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await expect.poll(() => row.evaluate((el) => {
    const edge = el.getBoundingClientRect().right
    return Math.max(0, ...Array.from(el.querySelectorAll('*'), (c) => c.getBoundingClientRect().right - edge))
  })).toBeLessThanOrEqual(1)
}

const group = (id: number, parent: number | null, extra: Record<string, unknown> = {}) => ({
  id, name: `${LONG}${id}`, parent, parent_name: null, owner: BOARD_USER, description: '', member_preview: [], member_count: 8,
  board_count: 1, subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: true,
  health_status: null, effective_health_status: 'on_track', health_status_source: null,
  health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null,
  health_review_due_at: null, shared_labels: [], allowed_priorities: [], default_board_member_role: 'member',
  created_at: ago(90), current_user_role: 'admin', current_user_role_source: null, custom_direct_count: 2, ...extra,
})
const PARENT = group(1, null, { subgroup_count: 1 })
const CHILD = group(2, 1)

async function setupGroups(page: Page, role = 'admin') {
  await page.setViewportSize({ width: WIDTH, height: 800 })
  await routeAuth(page)
  const parent = { ...PARENT, current_user_role: role }
  const boards = [{ ...BOARD_LIST_ITEM, id: 101, name: LONG, card_count: 12 }]
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(ok({ count: 2, results: [parent, CHILD] })))
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(ok({ count: 1, next: null, previous: null, results: boards })))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => r.fulfill(ok(boards)))
  await page.route('**/api/v1/groups/1/', (r) => r.fulfill(ok(parent)))
  await page.route('**/api/v1/groups/1/subgroups/', (r) => r.fulfill(ok([CHILD])))
  await page.route('**/api/v1/groups/1/descendant-boards/paged/**', (r) => r.fulfill(ok({ count: 0, offset: 0, page_size: 50, results: [] })))
  await page.route('**/api/v1/groups/1/members/', (r) => r.fulfill(ok([{ id: 1, user: BOARD_USER, role, joined_at: ago(90) }])))
  await page.route('**/api/v1/groups/1/members/paged/**', (r) => r.fulfill(ok({ count: 1, offset: 0, page_size: 50, results: [{ id: 1, user: BOARD_USER, role, joined_at: ago(30), is_inherited: false, inherited_from: null, inherited_from_group: null, inherited_role: null }] })))
  await page.route('**/api/v1/groups/1/invite-links/**', (r) => r.fulfill(ok([])))
  await page.route('**/api/v1/groups/1/labels/', (r) => r.fulfill(ok([])))
}

// The admin's heading is the rename button; a member's is plain text. Both must wrap.
for (const role of ['admin', 'member']) {
  test(`group page heading wraps an unbroken name for a ${role} at ${WIDTH}px (#2883)`, async ({ page }) => {
    await setupGroups(page, role)
    await page.goto('/groups/1')
    const heading = page.getByRole('heading', { level: 2 })
    const name = role === 'admin' ? heading.getByRole('button') : heading.getByText(PARENT.name, { exact: true })
    await expectFits(name, page.getByTestId('group-page-header'))
  })
}

test(`Access tab subgroup names wrap at ${WIDTH}px (#2883)`, async ({ page }) => {
  await setupGroups(page)
  await page.goto('/groups/1?tab=access')
  await expectFits(page.getByTestId('group-access-tab').getByRole('link', { name: CHILD.name }))
})

test(`phone drill-down headings, detail name and board rows wrap at ${WIDTH}px (#2883)`, async ({ page }) => {
  await setupGroups(page)
  // Top level, then one level down: the two drill-down headings.
  await page.goto('/groups')
  await expect(page.getByRole('heading', { level: 2, name: 'Groups' })).toBeVisible()
  await page.getByRole('button', { name: `Open subgroups of ${PARENT.name}` }).click()
  await expectFits(page.getByRole('heading', { level: 2, name: PARENT.name }))
  // The detail panel: its name, and a board row.
  await page.goto(`/groups?in=1&group=2`)
  const detail = page.getByRole('complementary', { name: `${CHILD.name} details` })
  await expectFits(detail.getByRole('heading', { level: 3, name: CHILD.name }))
  // With a group open, the drill-down keeps the level's name above the panel.
  await expectFits(page.getByRole('heading', { level: 2, name: PARENT.name }).first())
  const crumb = detail.getByRole('navigation', { name: 'Group path' }).getByRole('button', { name: PARENT.name })
  await expectFits(crumb, detail)
  const board = detail.getByRole('link', { name: LONG })
  await expectFits(board, board.locator('xpath=..'))
})

test(`Access tab inherited badge and "Change on" link wrap at ${WIDTH}px (#2883)`, async ({ page }) => {
  await setupGroups(page)
  const row = { id: 2, user: { ...BOARD_USER, id: 99 }, role: 'member', joined_at: ago(30), is_inherited: true, inherited_from: CHILD.name, inherited_from_group: { id: CHILD.id, name: CHILD.name }, inherited_role: null }
  await page.route('**/api/v1/groups/1/members/paged/**', (r) => r.fulfill(ok({ count: 1, offset: 0, page_size: 50, results: [row] })))
  await page.goto('/groups/1?tab=access')
  const tab = page.getByTestId('group-access-tab')
  await expectFits(tab.getByText(`Inherited from ${CHILD.name}`, { exact: true }))
  await expectFits(tab.getByRole('link', { name: `Change on ${CHILD.name}` }))
})

test(`Shared labels chip wraps an unbroken label at ${WIDTH}px (#2883)`, async ({ page }) => {
  await setupGroups(page)
  await page.route('**/api/v1/groups/1/', (r) => r.fulfill(ok({ ...PARENT, shared_labels: [{ id: 1, name: LONG, color: '#3B82F6' }] })))
  await page.goto('/groups/1?tab=settings&section=shared-labels')
  const list = page.getByRole('list', { name: 'Shared labels' })
  await expectFits(list.getByText(LONG, { exact: true }), list.getByRole('listitem'))
})

const lane = BOARD_FULL.swimlanes[0]
const relation = (id: number, archived: boolean) => ({
  id, direction: 'blocks', created_at: ago(1),
  card: { id: 500 + id, uid: `rel0000000${id}`, title: `${LONG}${id}`, column: CARD.column, swimlane: lane.id, archived },
})

test(`card relation rows and the card picker wrap at ${WIDTH}px (#2883)`, async ({ page }) => {
  await page.setViewportSize({ width: WIDTH, height: 800 })
  await routeAuth(page)
  const other = { ...CARD, id: 40, uid: 'card00004040', title: `${LONG}picker`, position: 1 }
  await routeBoard(page, { ...BOARD_FULL, cards: [CARD, other] } as unknown as typeof BOARD_FULL)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/**`, (route) => {
    const url = route.request().url()
    const body = url.endsWith(`/cards/${CARD.id}/`) ? CARD
      : url.includes('/relations/') ? [relation(1, true)]
        : url.includes('/timeline/') ? { count: 0, next: null, previous: null, results: [] }
          : url.includes('/extensions/') ? { sections: [] }
            : url.includes('/stage-history/') ? { segments: [], blocked_spans: [] } : []
    return route.fulfill(ok(body))
  })
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/?search=*`, (r) => r.fulfill(ok([other])))
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await page.getByText(CARD.title).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByTestId('card-section-toggle-connected').click()
  const archived = dialog.getByText(`${LONG}1`, { exact: true })
  await archived.scrollIntoViewIfNeeded()
  await expectFits(archived)
  await dialog.getByRole('button', { name: '+ Add relation' }).click()
  await dialog.getByRole('combobox').or(dialog.getByRole('textbox', { name: /card/i })).last().fill('keepsgoing')
  const option = page.getByRole('option', { name: new RegExp(`${LONG}picker`) })
  await option.scrollIntoViewIfNeeded()
  await expectFits(option.locator('span.break-words').first(), option)
})

// The read-only `<p>` form of this row has no sibling and no route to it (Board settings is admin-only).
test(`field set names wrap at ${WIDTH}px (#2883)`, async ({ page }) => {
  await page.setViewportSize({ width: WIDTH, height: 800 })
  await routeAuth(page)
  const set = (id: number, position: number) => ({ id, uid: `fsuid00000${id}`, name: `${LONG}${id}`, description: null, position, default_size: 'summary', scope: 'all', swimlanes: [], field_ids: [], created_at: ago(1) })
  await routeBoard(page, { ...BOARD_FULL, custom_field_sets: [set(1, 0), set(2, 1)] } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await openToolbarAction(page, 'Settings')
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  await dialog.getByRole('combobox', { name: /Section/ }).click()
  await page.getByRole('listbox', { name: 'Section' }).getByRole('option', { name: /^Field sets/ }).click()
  const name = dialog.locator('span.break-words').filter({ hasText: `${LONG}1` }).first()
  await expectFits(name, name.locator('xpath=../..'))
})

test(`share page lane heading wraps at ${WIDTH}px (#2883)`, async ({ page }) => {
  await page.setViewportSize({ width: WIDTH, height: 800 })
  await routeAuth(page)
  const share = {
    name: 'Public', card_scoring_enabled: false, show_wip_at_limit: false, commitment_column_id: null,
    columns: [{ id: 1, name: 'Doing', position: 0, color: '#3B82F6', wip_limit: null, is_done: false, column_type: 'standard', sub_columns: [] }],
    swimlanes: [{ id: 1, uid: 'swim00000001', name: LONG, position: 0, color: '#10B981' }],
    labels: [], cards: [], computed_values: [],
  }
  // A fake token for a mocked route, not a credential. gitleaks:allow
  await page.route('**/api/share/3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b/', (r) => r.fulfill({ json: share }))
  await page.goto('/share/3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b')
  await expectFits(page.getByRole('heading', { level: 2, name: LONG }))
})
