import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard, openToolbarAction } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM, BOARD_USER, CARD } from './fixtures/board'

// #2883 — delete confirmations and the other sites that ran an unbroken 70-character name past its box. Each is
// MEASURED: jsdom has no layout, and the shell is overflow-hidden, so a page-level scrollWidth check could not fail.
const LONG = 'Extraordinarilylongunbrokennamethatkeepsgoingonandonwithoutanybreaks12'
const ok = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
const ADMIN = { ...BOARD_FULL, current_user_role: 'admin' }
const asBoard = (b: unknown) => b as typeof BOARD_FULL
const LANE = { ...BOARD_FULL.swimlanes[0], name: LONG }
const COL = { ...BOARD_FULL.columns[0], name: LONG }
const def = (over: Record<string, unknown> = {}) => ({
  id: 21, uid: 'cfuid0000021', name: LONG, field_type: 'dropdown', choices: ['A'], position: 0, show_on_card: false,
  is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {},
  created_at: '2026-01-01T00:00:00Z', ...over,
})

/** Every line of the long name inside `root` ends inside each box that holds it, and inside the screen. */
async function fits(root: Locator) {
  await expect(root).toBeVisible()
  const found = () => root.evaluate((el, name) => {
    let over = 0, named = false
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const holder = n.parentElement!
      if (!n.textContent!.includes(name) || holder.closest('.sr-only') || !holder.getClientRects().length) continue
      let limit = window.innerWidth
      for (let p: Element | null = holder; p; p = p === el ? null : p.parentElement) {
        if (getComputedStyle(p).display !== 'inline') limit = Math.min(limit, p.getBoundingClientRect().right)
      }
      const range = document.createRange()
      range.selectNodeContents(n)
      named = true
      over = Math.max(over, Math.round(Math.max(...Array.from(range.getClientRects(), (r) => r.right)) - limit))
    }
    return { over, named }
  }, LONG)
  await expect.poll(found).toEqual({ over: 0, named: true })
}

async function open(page: Page, board: unknown, path = '') {
  await routeAuth(page)
  await routeBoard(page, asBoard(board))
  await page.goto(`/boards/${BOARD_FULL.id}${path}`)
}

async function settings(page: Page, section: RegExp) {
  await openToolbarAction(page, 'Settings')
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  if (page.viewportSize()!.width < 600) {
    await dialog.getByRole('combobox', { name: /Section/ }).click()
    await page.getByRole('listbox', { name: 'Section' }).getByRole('option', { name: section }).click()
  } else await dialog.getByRole('tab', { name: section }).click()
  return dialog
}

const group = (extra: Record<string, unknown> = {}) => ({
    id: 1, name: LONG, parent: null, parent_name: null, owner: BOARD_USER, description: '', member_preview: [], member_count: 1,
    board_count: 1, subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: true,
    health_status: null, effective_health_status: 'on_track', health_status_source: null,
    health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null,
    health_review_due_at: null, shared_labels: [], allowed_priorities: [], default_board_member_role: 'member',
    created_at: '2026-01-01T00:00:00Z', current_user_role: 'admin', current_user_role_source: null, custom_direct_count: 0,
    ...extra,
})

async function openGroup(page: Page, path: string, extra: Record<string, unknown> = {}, people?: unknown[]) {
  const own = group(extra)
  const boards = [{ ...BOARD_LIST_ITEM, id: 101, name: LONG, card_count: 12, current_user_role: 'admin', owner: BOARD_USER }]
  const members = people ?? [{ id: 1, user: BOARD_USER, role: 'admin', joined_at: '2026-01-01T00:00:00Z' }]
  await routeAuth(page)
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(ok({ count: 1, results: [own] })))
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(ok({ count: 1, next: null, previous: null, results: boards })))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => r.fulfill(ok(boards)))
  await page.route('**/api/v1/groups/1/', (r) => r.fulfill(ok(own)))
  await page.route('**/api/v1/groups/1/subgroups/', (r) => r.fulfill(ok([])))
  await page.route('**/api/v1/groups/1/descendant-boards/paged/**', (r) => r.fulfill(ok({ count: 0, offset: 0, page_size: 50, results: [] })))
  await page.route('**/api/v1/groups/1/members/', (r) => r.fulfill(ok(members)))
  await page.route('**/api/v1/groups/1/members/paged/**', (r) => r.fulfill(ok({ count: 0, offset: 0, page_size: 50, results: [] })))
  await page.route('**/api/v1/groups/1/invite-links/**', (r) => r.fulfill(ok([])))
  await page.route('**/api/v1/groups/1/labels/', (r) => r.fulfill(ok([])))
  await page.goto(path)
}

for (const width of [320, 1280]) {
  test.describe(`names in delete confirmations at ${width}px (#2883)`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('delete column', async ({ page }) => {
      await open(page, { ...ADMIN, columns: [COL, ...BOARD_FULL.columns.slice(1)] })
      await expect(page.getByText(CARD.title).first()).toBeVisible()
      if (width < 600) {
        await page.getByRole('button', { name: new RegExp(`^(Column actions|Actions).*${LONG}|${LONG}.*actions`, 'i') }).first().click()
        await page.getByTestId('phone-column-delete').click()
      } else {
        await page.getByRole('button', { name: new RegExp(`(actions|menu).*${LONG}|${LONG}.*(actions|menu)`, 'i') }).first().click({ force: true })
        await page.getByRole('menuitem', { name: /Delete column/ }).click()
      }
      await fits(page.getByRole('dialog', { name: 'Delete column?' }))
    })

    test('delete swimlane', async ({ page }) => {
      await open(page, { ...ADMIN, swimlanes: [LANE, ...BOARD_FULL.swimlanes.slice(1)], cards: [] })
      if (width < 600) {
        await page.getByRole('button', { name: /^Lane actions for / }).first().click()
        await page.getByRole('button', { name: /^Edit swimlane/ }).click()
      } else {
        await page.getByRole('button', { name: /^Actions for swimlane/ }).first().click({ force: true })
        await page.getByRole('menuitem', { name: 'Edit swimlane…' }).click()
      }
      await page.getByRole('button', { name: 'Delete swimlane' }).click()
      await fits(page.getByRole('dialog', { name: 'Delete swimlane?' }))
    })

    for (const [section, key] of [[/^Card fields/, 'custom_field_definitions'], [/^Swimlane fields/, 'swimlane_custom_field_definitions']] as const) {
      test(`delete field (${key})`, async ({ page }) => {
        await open(page, { ...ADMIN, [key]: [def({ show_on_row: false, is_admin_only: false })] })
        const dialog = await settings(page, section)
        await dialog.getByRole('button', { name: `Delete ${LONG}` }).first().click()
        await fits(page.getByRole('dialog', { name: 'Delete field?' }))
      })
    }

    test('delete board in settings', async ({ page }) => {
      await open(page, { ...ADMIN, name: LONG, owner: BOARD_USER })
      const dialog = await settings(page, /^Danger/)
      await dialog.getByText('to confirm deletion').scrollIntoViewIfNeeded()
      // The header subtitle cuts the board name by design; the panel is measured.
      await fits(dialog.locator('.overflow-y-auto').filter({ hasText: 'Permanently delete' }).last())
    })

    test('delete board on Home', async ({ page }) => {
      await routeAuth(page)
      const row = { ...BOARD_LIST_ITEM, name: LONG, current_user_role: 'admin', card_count: 3, owner: BOARD_USER }
      await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(ok(r.request().url().includes('starred=true') ? { count: 0, results: [] } : { count: 1, results: [row] })))
      await page.goto('/')
      await page.getByRole('button', { name: new RegExp(`(actions|options|more).*${LONG}|${LONG}.*(actions|options)`, 'i') }).first().click()
      await page.getByRole('menuitem', { name: 'Delete' }).click()
      await fits(page.getByRole('dialog', { name: 'Delete board?' }))
    })

    test('delete a board on the group page', async ({ page }) => {
      await openGroup(page, '/groups/1')
      await page.getByRole('button', { name: new RegExp(`(actions|options|more).*${LONG}|${LONG}.*(actions|options)`, 'i') }).first().click()
      await page.getByRole('menuitem', { name: 'Delete' }).click()
      await fits(page.getByRole('dialog', { name: 'Delete board?' }))
    })

    test('transfer and delete a group', async ({ page }) => {
      await openGroup(page, '/groups/1?tab=settings')
      if (width < 600) {
        await page.getByRole('combobox').first().click()
        await page.getByRole('option', { name: /Danger zone/ }).click()
      } else await page.getByRole('button', { name: 'Danger zone' }).click()
      await page.getByRole('button', { name: 'Transfer ownership' }).click()
      await fits(page.locator('#group-transfer-panel'))
      await page.getByRole('button', { name: 'Delete group', exact: true }).first().click()
      await fits(page.getByRole('dialog', { name: /^Delete "/ }))
    })
  })
}

// Below 600px the pinned lanes are a list: the button says "Unpin" and its accessible name carries the lane's.
for (const width of [320, 390]) {
  test(`pinned lane names leave room for Unpin at ${width}px (#2883)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    const lanes = [1, 2].map((i) => ({ ...BOARD_FULL.swimlanes[0], id: i, uid: `swim00000${i}x`, name: `${LONG}${i}`, position: i }))
    const field = def({ id: 7, uid: 'slf0000007x', name: 'Tier', show_on_row: true, is_admin_only: false })
    await open(page, { ...ADMIN, swimlanes: lanes, swimlane_custom_field_definitions: [field] }, '?lsort=f%3A7&lsort_pins=1')
    await page.getByRole('button', { name: /^Lanes/ }).click()
    await page.getByRole('button', { name: /^Sort lanes by/ }).click()
    const pins = page.getByRole('group', { name: /^Pinned to the top/ })
    await pins.scrollIntoViewIfNeeded()
    await fits(pins)
    await expect(pins.getByRole('button', { name: `Unpin ${LONG}1` })).toHaveText('Unpin')
    expect((await pins.getByRole('listitem').first().locator('span').boundingBox())!.width).toBeGreaterThan(150)
  })
}

test('matrix peek wraps unbroken check, owner and next action at 1280px (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const who = { id: 9, username: 'p', display_name: LONG, avatar_url: null }
  const d1 = def({ id: 11, choices: ['In review', 'Passed'], is_dimension: true, choice_resolutions: { Passed: 'satisfied' } })
  const d2 = { ...d1, id: 12, uid: 'cfuid0000012', position: 1 }
  const card = {
    ...CARD,
    custom_field_values: [11, 12].map((id) => ({ field_definition: id, value: 'In review' })),
    dimension_plans: [11, 12].map((id) => ({ field_id: id, owner: who, next_action: LONG, target_date: null, updated_at: '2026-12-01T00:00:00Z' })),
  }
  const dim = { value: 'In review', resolution: 'open', changed_at: '2026-12-01T00:00:00Z', owner_id: null, target_date: null, needs_attention: false, lane_rule: false, blocks_column_id: null }
  const matrix = {
    dims: [11, 12],
    rows: [{ id: CARD.id, title: CARD.title, column: BOARD_FULL.columns[0].id, swimlane: BOARD_FULL.swimlanes[0].id, assignee: null, priority: 'medium', due_date: null, is_blocked: false, column_entered_at: '2026-12-01T00:00:00Z', needs_attention: 0, sitting_days: 3, child_count: null, dimensions: { '11': dim, '12': dim } }],
    counts: { '11': { open: 1, done: 0, na: 0, unset: 0 }, '12': { open: 1, done: 0, na: 0, unset: 0 } }, groups: [], total: 1, next_cursor: null,
  }
  await page.route(/\/api\/v1\/boards\/\d+\/dimension-matrix\/\?/, (r) => r.fulfill(ok(matrix)))
  await page.route(new RegExp(`/cards/${CARD.id}/$`), (r) => r.fulfill(ok(card)))
  await open(page, { ...ADMIN, custom_field_definitions: [d1, d2], cards: [card] }, '?layout=matrix')
  await page.getByTestId('matrix-cell').first().click()
  await fits(page.locator('aside').filter({ has: page.getByRole('heading', { name: 'Checks' }) }))
})

test('a long swimlane value name wraps on a 320px phone (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  const value = { id: 1, uid: 'cv1', position: 0, label: LONG, aggregate: 'sum', field: 5, card_scope: 'all', scope_label: null, scope_column_ids: [], filter_mode: 'follow', placement: 'swimlane', group_by: 'swimlane', group_field: null, show_on_share_link: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
  await page.route(/computed-values\/results\//, (r) => r.fulfill(ok([{ id: 1, uid: 'cv1', shown_only: false, group_by: 'swimlane', groups: [], lanes: [{ swimlane_id: BOARD_FULL.swimlanes[0].id, value: 1234567, cards: 1, without_number: 0 }] }])))
  await page.route(/computed-values\/(\?.*)?$/, (r) => r.fulfill(ok([value])))
  await open(page, { ...ADMIN, custom_field_definitions: [def({ id: 5, field_type: 'number', choices: [] })] })
  await fits(page.getByTestId('phone-lane-values').first())
})

test('shared board lane label wraps in the 1280px lane panel (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await routeAuth(page)
  const share = { name: 'Public', card_scoring_enabled: false, show_wip_at_limit: false, commitment_column_id: null, columns: [{ id: 1, name: 'Doing', position: 0, color: '#3B82F6', wip_limit: null, is_done: false, column_type: 'standard', sub_columns: [] }], swimlanes: [{ id: 1, uid: 'swim00000001', name: LONG, position: 0, color: '#10B981' }], labels: [], cards: [], computed_values: [] }
  // A fake token for a mocked route, not a credential. gitleaks:allow
  await page.route('**/api/share/3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b/', (r) => r.fulfill({ json: share }))
  await page.goto('/share/3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b')
  await fits(page.locator('body'))
})

test('Access tab "Change on" link wraps an unbroken group name at 1280px (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const row = { id: 2, user: { ...BOARD_USER, id: 99 }, role: 'member', joined_at: '2026-01-01T00:00:00Z', is_inherited: true, inherited_from: LONG, inherited_from_group: { id: 2, name: LONG }, inherited_role: null }
  await openGroup(page, '/groups', { name: 'Sales' })
  const parent = group()
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(ok({ count: 2, results: [{ ...parent, name: 'Sales' }, { ...parent, id: 2, name: LONG, parent: 1 }] })))
  await page.route('**/api/v1/groups/1/members/paged/**', (r) => r.fulfill(ok({ count: 1, offset: 0, page_size: 50, results: [row] })))
  await page.goto('/groups/1?tab=access')
  await fits(page.getByTestId('group-access-tab').getByRole('cell').filter({ has: page.getByRole('link', { name: `Change on ${LONG}` }) }))
})

for (const width of [320, 390, 1280]) {
  test.describe(`card delete, popover and confirm names at ${width}px (#2883)`, () => {
    test.use({ viewport: { width, height: 800 } })
    const card = { ...CARD, title: LONG }

    test('delete card confirm', async ({ page }) => {
      await open(page, { ...ADMIN, cards: [card] })
      await page.locator(`[data-card-id="${CARD.id}"]`).first().click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Delete card…' }).or(page.getByRole('button', { name: 'Delete card…' })).click()
      await fits(page.getByRole('dialog', { name: 'Delete this card?' }))
    })

    test('custom field quick edit heading', async ({ page }) => {
      const field = def({ id: 5, field_type: 'text', choices: [], show_on_card: true })
      await open(page, { ...ADMIN, custom_field_definitions: [field], cards: [{ ...CARD, custom_field_values: [{ field_definition: 5, value: 'abc' }] }] })
      await page.getByText(CARD.title).first().click({ modifiers: ['Shift'] })
      await page.getByRole('dialog').getByRole('button', { name: /abc/ }).first().click()
      await fits(page.getByTestId('custom-field-quick-edit-popover'))
    })

    test('remove a member and a shared label', async ({ page }) => {
      const person = { id: 2, user: { ...BOARD_USER, id: 99, username: 'long', display_name: LONG }, role: 'member', joined_at: '2026-01-01T00:00:00Z', is_inherited: false }
      await openGroup(page, '/groups/1?tab=settings&section=members', { shared_labels: [{ id: 4, uid: 'lab00000004', name: LONG, color: '#3B82F6' }] }, [person])
      await page.getByRole('button', { name: `Remove ${LONG} from group` }).click()
      await fits(page.getByRole('group', { name: 'Remove' }))
      await page.goto('/groups/1?tab=settings&section=shared-labels')
      await page.getByRole('button', { name: `Remove ${LONG} from group` }).click()
      await fits(page.getByRole('group', { name: 'Remove' }))
    })
  })
}

// The checklist opens on a drag, so it is opened wide and measured after the resize.
test('policy confirm on a move wraps long column names at 320, 390 and 1280px (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const columns = BOARD_FULL.columns.map((c, i) => ({ ...c, name: `${LONG}${i}`, policy: { v: 1, mode: 'confirm', entry: ['Ready'], done: [] } }))
  await open(page, { ...ADMIN, columns })
  const from = (await page.locator(`[data-board-cell] [data-card-id="${CARD.id}"]`).boundingBox())!
  const to = (await page.locator(`[data-board-cell][data-column-id="${columns[1].id}"]`).first().boundingBox())!
  await page.mouse.move(from.x + 20, from.y + 20)
  await page.mouse.down()
  await page.mouse.move(to.x + 40, to.y + 40, { steps: 15 })
  await page.mouse.up()
  const dialog = page.getByRole('dialog', { name: /^Move “/ })
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await fits(dialog)
  }
})

for (const width of [320, 390, 1280]) {
  test.describe(`popover, field and column names at ${width}px (#2883)`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('stale column popover', async ({ page }) => {
      const column = { ...COL, staleness_threshold_days: 14, staleness_source: 'column', effective_staleness_threshold_days: 14 }
      const old = new Date(Date.now() - 42 * 86_400_000).toISOString()
      await open(page, { ...ADMIN, columns: [column, ...BOARD_FULL.columns.slice(1)], cards: [{ ...CARD, column_entered_at: old, last_moved_at: old, is_stale: true }] })
      await page.getByTestId('column-stale-pill').first().click()
      const popover = page.getByTestId('column-stale-popover')
      await expect(popover.getByTestId('column-stale-count')).toBeVisible()
      await expect(popover.getByRole('button', { name: `Change for ${LONG}` })).toBeVisible()
      await fits(popover)
    })

    test('columns that count in Edit swimlane', async ({ page }) => {
      await open(page, { ...ADMIN, columns: [COL, ...BOARD_FULL.columns.slice(1)] })
      if (width < 600) {
        await page.getByRole('button', { name: /^Lane actions for / }).first().click()
        await page.getByRole('button', { name: /^Edit swimlane/ }).click()
      } else {
        await page.getByRole('button', { name: /^Actions for swimlane/ }).first().click({ force: true })
        await page.getByRole('menuitem', { name: 'Edit swimlane…' }).click()
      }
      await page.getByRole('group', { name: 'Columns that count' }).scrollIntoViewIfNeeded()
      // A fieldset is as wide as its longest word, so the dialog is what gets measured.
      await fits(page.getByRole('dialog').filter({ hasText: 'Columns that count' }))
    })

    test('pin swap prompt', async ({ page }) => {
      const pinned = [31, 32, 33].map((id, i) => def({ id, uid: `cfuid00000${id}`, name: `${LONG}${i}`, position: i, show_on_card: true }))
      const next = def({ id: 34, uid: 'cfuid0000034', position: 3 })
      await open(page, { ...ADMIN, custom_field_definitions: [...pinned, next] })
      const dialog = await settings(page, /^Card fields/)
      await dialog.getByRole('button', { name: `Pin ${LONG} to card face`, exact: true }).click()
      await dialog.getByText('The card face holds').scrollIntoViewIfNeeded()
      await fits(dialog.getByText('The card face holds').locator('..'))
    })

    test('swimlane field preview', async ({ page }) => {
      const field = def({ id: 7, uid: 'slf0000007x', field_type: 'text', choices: [], show_on_row: true, is_admin_only: false })
      await open(page, { ...ADMIN, swimlanes: [LANE, ...BOARD_FULL.swimlanes.slice(1)], swimlane_custom_field_definitions: [field] })
      const dialog = await settings(page, /^Swimlane fields/)
      await dialog.getByTestId('swimlane-tier-preview').scrollIntoViewIfNeeded()
      await fits(dialog.getByTestId('swimlane-tier-preview'))
    })

    test('entry requirements column heading', async ({ page }) => {
      await open(page, { ...ADMIN, columns: [COL, ...BOARD_FULL.columns.slice(1)] })
      const dialog = await settings(page, /^Rules/)
      const editor = dialog.getByRole('group', { name: `Entering ${LONG}` })
      await editor.scrollIntoViewIfNeeded()
      await fits(editor)
    })
  })
}

// Fill in and move opens from the toast of a refused drag, so it is opened wide and measured after the resize.
test('fill in and move wraps a long field name at 1280, 390 and 320px (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const field = def({ id: 501, uid: 'fld0000501a', field_type: 'number', choices: [] })
  const target = { ...BOARD_FULL.columns[1], entry_enforcement: 'block', entry_requirements: [{ uid: 'req000000001', field_uid: field.uid, field_set_uid: null, operator: 'gt', operand: '5', position: 0 }] }
  const unmet = [{ requirement_uid: 'req000000001', operator: 'gt', operand: '5', field_uid: field.uid, field_name: LONG, field_set_uid: null, field_set_name: null }]
  await page.route(/\/cards\/\d+\/move\//, (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'entry_requirements_unmet', detail: 'Entry requirements not met.', column_name: target.name, mode: 'block', unmet, also: [] }) }))
  await open(page, { ...ADMIN, columns: [BOARD_FULL.columns[0], target], custom_field_definitions: [field], custom_field_sets: [] })
  const from = (await page.locator(`[data-board-cell] [data-card-id="${CARD.id}"]`).boundingBox())!
  const to = (await page.locator(`[data-board-cell][data-column-id="${target.id}"]`).first().boundingBox())!
  await page.mouse.move(from.x + 20, from.y + 20)
  await page.mouse.down()
  await page.mouse.move(to.x + 40, to.y + 40, { steps: 15 })
  await page.mouse.up()
  await page.getByTestId('toast-region').getByRole('button', { name: 'Fill in and move' }).click()
  const dialog = page.getByRole('dialog').filter({ has: page.locator('#entry-resolve-501') })
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await fits(dialog)
  }
})
