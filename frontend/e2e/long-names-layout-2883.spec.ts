import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard, openToolbarAction } from './helpers'
import { answerMetric, comparison, cycleTime, dwell, openAnalytics } from './fixtures/analytics'
import { BOARD_FULL, BOARD_LIST_ITEM, BOARD_USER, CARD, SWIMLANE } from './fixtures/board'

// #2883: the sites that src/test/nameLayout2883.test.ts passes because of a box in another file, and the ones that
// pass fixed. That test reads classes; this one measures. Each site opens with the names below in its data.
const LONG = 'Extraordinarilylongunbrokennamethatkeepsgoingonandonwithoutanybreaks12'
const named = (n: number) => `${LONG}${n}`
const ADMIN = { ...BOARD_FULL, current_user_role: 'admin' }
const PERSON = { ...BOARD_USER, id: 9, username: named(9), display_name: LONG }
const WIDTHS = [320, 390, 1280]

/**
 * Every visible long name inside `root` ends inside each box that holds it and inside the screen. A name that is
 * cut on purpose (ellipsis, line clamp) or sits in a strip that scrolls sideways is not measured.
 * `swap` puts the long name in place of fixture names, for a page whose data is too wide to rewrite.
 * `name` is the text to measure where the field is shorter than the long name (a value label holds 24 characters).
 */
async function fits(root: Locator, swap: string[] = [], name = LONG) {
  await expect(root).toBeVisible()
  const measure = () => root.evaluate((el, { name, swap }) => {
    const over: string[] = []
    let measured = 0
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
    for (const n of nodes) for (const word of swap) if (n.data.includes(word)) n.data = n.data.replaceAll(word, name)
    for (const n of nodes) {
      const holder = n.parentElement!
      if (!n.data.includes(name) || holder.closest('.sr-only, svg, option, [aria-live]') || !holder.getClientRects().length) continue
      let limit = window.innerWidth, start = 0, skip = false, floated = false
      for (let p: Element | null = holder; p; p = p.parentElement) {
        const s = getComputedStyle(p)
        if (s.visibility === 'hidden' || s.webkitLineClamp !== 'none' || (s.textOverflow === 'ellipsis' && s.overflowX !== 'visible')) skip = true
        if (p.classList.contains('overflow-x-auto') && p.scrollWidth > p.clientWidth) skip = true
        // Above a floating menu, only a box that clips can cut the name.
        const holds = s.display !== 'inline' && s.display !== 'contents' && (!floated || s.overflowX !== 'visible')
        if (holds) {
          limit = Math.min(limit, p.getBoundingClientRect().right)
          start = Math.max(start, p.getBoundingClientRect().left)
        }
        if (s.position === 'absolute' || s.position === 'fixed') floated = true
      }
      if (skip) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      measured += 1
      const rects = Array.from(range.getClientRects())
      // A row packed to its end (`justify-end`) runs off on the left.
      const past = Math.round(Math.max(...rects.map((r) => r.right - limit), ...rects.map((r) => start - r.left)))
      if (past > 0) over.push(`${past}px <${holder.tagName.toLowerCase()} ${holder.className}>`)
    }
    return { over, measured: measured > 0 }
  }, { name, swap })
  await expect.poll(measure).toEqual({ over: [], measured: true })
}

async function fitsAt(page: Page, root: Locator, swap: string[] = [], widths = WIDTHS, name = LONG) {
  for (const width of [...widths].reverse()) {
    await page.setViewportSize({ width, height: 800 })
    await fits(root, swap, name)
  }
}

/** Opens Board settings at `section` on a wide screen; the caller then resizes. */
async function settings(page: Page, section: RegExp) {
  await openToolbarAction(page, 'Settings')
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  await dialog.getByRole('tab', { name: section }).click()
  return dialog
}

async function open(page: Page, board: unknown, path = '') {
  await routeAuth(page)
  await routeBoard(page, board as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}${path}`)
}

const def = (over: Record<string, unknown> = {}) => ({
  id: 21, uid: 'cfuid0000021', name: LONG, field_type: 'dropdown', choices: ['A', LONG], position: 0, show_on_card: false,
  is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {},
  created_at: '2026-01-01T00:00:00Z', ...over,
})

let nextId = 1
const grp = (name: string, parent: number | null, over: Record<string, unknown> = {}) => ({
  id: nextId++, name, parent, parent_name: null as string | null, owner: BOARD_USER, description: '', member_preview: [], member_count: 8,
  board_count: 3, subgroup_count: 1, navigation_only: false, is_starred: false, can_place_boards: true, health_status: null,
  effective_health_status: 'on_track', health_status_source: null, health_status_changed_at: null, health_status_changed_by: null,
  health_status_note: null, health_review_days: null, health_review_due_at: null, shared_labels: [], allowed_priorities: [],
  default_board_member_role: 'member', created_at: '2026-01-01T00:00:00Z', current_user_role: 'admin', current_user_role_source: null, ...over,
})
const top = grp(named(1), null)
const mid = grp(named(2), top.id, { parent_name: top.name, health_status_source: { id: top.id, name: top.name } })
const leaf = grp(named(3), mid.id, { parent_name: mid.name, subgroup_count: 0, health_status_source: { id: top.id, name: top.name } })
const GROUPS = [top, mid, leaf]

async function groups(page: Page) {
  await routeAuth(page)
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill({ json: { count: GROUPS.length, results: GROUPS } }))
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill({ json: { count: 0, next: null, previous: null, results: [] } }))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => r.fulfill({ json: [] }))
  await page.route(/\/api\/v1\/groups\/\d+\/(members|subgroups)\/(\?.*)?$/, (r) => r.fulfill({ json: [] }))
  await page.route(/\/api\/v1\/groups\/\d+\/$/, (r) => r.fulfill({ json: leaf }))
}

test('group history entries (#2883)', async ({ page }) => {
  await groups(page)
  const ref = (g: typeof top) => ({ id: g.id, name: g.name, visible: true })
  const entry = {
    id: 60, event: 'group.moved', created_at: '2026-12-01T00:00:00Z', source: 'web', actor: PERSON, group: ref(leaf), from_parent: ref(top), to_parent: ref(mid),
    subject_user: null, from_role: null, to_role: null, groups_moved: 1, boards_moved: 1, access_lost: 1, access_gained: 1, access_changed: 1,
    cards_affected: 1, card_assignment: 'keep_flag', undoes: null, undone_at: null, undo_deadline: null,
  }
  const role = { ...entry, id: 61, event: 'group.role_changed', subject_user: PERSON, from_role: 'member', to_role: 'admin', from_parent: null, to_parent: null }
  await page.route(/\/api\/v1\/groups\/\d+\/history\/(\?.*)?$/, (r) => r.fulfill({ json: { results: [entry, role], has_more: false } }))
  await page.goto(`/groups/${leaf.id}?tab=history`)
  await fitsAt(page, page.getByTestId('group-history-entry-60'))
  await fitsAt(page, page.getByTestId('group-history-entry-61'))
})

for (const width of [320, 390]) {
  test(`phone group path and search results at ${width}px (#2883)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await groups(page)
    await page.goto(`/groups?in=${mid.id}`)
    await fits(page.getByRole('navigation', { name: 'Group path' }))
    await page.getByRole('searchbox').or(page.getByRole('textbox')).first().fill('Extra')
    await fits(page.getByRole('list', { name: 'Matching groups' }))
  })
}

test('group detail panel names the group a status is inherited from (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await groups(page)
  await page.goto(`/groups?group=${mid.id}`)
  const panel = page.getByRole('complementary', { name: `${mid.name} details` })
  await expect(panel).toContainText(`Inherited from ${top.name}`)
  await fits(panel)
})

test('Analytics panels, column boxes and the column drawer (#2883)', async ({ page }) => {
  await openAnalytics(page)
  const names = ['To Do', 'Doing', 'Review', 'Test User', 'General']
  await fitsAt(page, page.getByTestId('flow-metrics'), names, [...WIDTHS, 800])
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByTestId('flow-column-box').nth(1).click()
  await fitsAt(page, page.getByRole('dialog').last(), names)
})

test('the Analytics color key names its field (#2883)', async ({ page }) => {
  const field = def({ id: 3, choices: ['Expedite', 'Standard'] })
  await openAnalytics(page, { board: { ...BOARD_FULL, custom_field_definitions: [field] } as unknown as typeof BOARD_FULL })
  answerMetric(page, 'cycle-time', (url) => {
    if (url.searchParams.get('group_by') !== 'custom_field') return undefined
    const groups = field.choices.map((name) => ({ key: name, name, member_keys: [name], archived: false, sample_size: 3, percentiles: cycleTime.percentiles }))
    return { ...cycleTime, grouping: { by: 'custom_field', field_id: 3, excluded: 0, excluded_percentiles: cycleTime.percentiles, groups } }
  })
  await page.getByRole('button', { name: `Break down by ${LONG}` }).click()
  const key = page.getByTestId('group-legend')
  await expect(key).toBeVisible()
  await fitsAt(page, key)
})

test('Moves table (#2883)', async ({ page }) => {
  const row = {
    id: 1, card_uid: 'card-uid-1', card_title: LONG, movement_type: 'move', from_column: 1, from_column_name: named(1), from_column_uid: 'c1',
    to_column: 2, to_column_name: named(2), to_column_uid: 'c2', from_swimlane: 1, from_swimlane_name: named(3), from_swimlane_uid: 's1',
    to_swimlane: 2, to_swimlane_name: named(4), to_swimlane_uid: 's2', moved_by: PERSON, moved_at: '2026-01-02T15:30:00Z', notes: '',
  }
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/movements/**`, (r) => r.fulfill({ json: { count: 1, offset: 0, page_size: 50, results: [row] } }))
  await open(page, BOARD_FULL, '?view=history')
  // On a phone the four columns are wider than the screen, so the table scrolls inside its own box.
  await fitsAt(page, page.getByTestId('history-row'), [], [768, 1280])
})

const DIMS = [11, 12].map((id, position) => def({ id, uid: `cfuid00000${id}`, name: named(id), position, is_dimension: true, choice_resolutions: { [LONG]: 'satisfied' } }))
const state = { value: 'A', resolution: 'open', changed_at: '2026-12-01T00:00:00Z', owner_id: 9, target_date: null, needs_attention: false, lane_rule: false, blocks_column_id: null }

test('check matrix rows, groups and the Checks menu (#2883)', async ({ page }) => {
  const row = {
    id: CARD.id, title: LONG, column: BOARD_FULL.columns[0].id, swimlane: BOARD_FULL.swimlanes[0].id, assignee: null, priority: 'medium', due_date: null,
    is_blocked: false, column_entered_at: '2026-12-01T00:00:00Z', needs_attention: 0, sitting_days: 3, child_count: null, dimensions: { 11: state, 12: state },
  }
  const counts = { 11: { open: 1, done: 0, na: 0, unset: 0 }, 12: { open: 1, done: 0, na: 0, unset: 0 } }
  await page.route(/\/dimension-matrix\/\?/, (r) => r.fulfill({ json: { dims: [11, 12], rows: [row], counts, groups: [], total: 1, next_cursor: null } }))
  await open(page, { ...ADMIN, columns: BOARD_FULL.columns.map((c, i) => ({ ...c, name: named(i) })), swimlanes: [{ ...SWIMLANE, name: LONG }], custom_field_definitions: DIMS }, '?layout=matrix')
  const matrix = page.getByTestId('dimension-matrix')
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(matrix).toBeVisible()
    if (width < 600) await fits(page.getByTestId('matrix-phone'))
    else await fits(page.getByTestId('matrix-row'))
    await page.getByRole('button', { name: /^Checks \d+ of/ }).click()
    await fits(page.getByRole('dialog', { name: 'Checks' }))
    await page.getByRole('button', { name: /^Checks \d+ of/ }).click()
  }
})

test('a phone swimlane field keeps its name and value inside the band (#2883)', async ({ page }) => {
  const field = def({ id: 7, uid: 'slf0000007x', field_type: 'text', choices: [], show_on_row: true, is_admin_only: false })
  const lane = { ...SWIMLANE, name: LONG, custom_field_values: [{ field_definition: 7, value: named(7) }] }
  await page.setViewportSize({ width: 320, height: 800 })
  await open(page, { ...ADMIN, swimlanes: [lane], swimlane_custom_field_definitions: [field] })
  await fitsAt(page, page.locator('main'), [], [320, 390])
})

test('swimlane field preview with a value (#2883)', async ({ page }) => {
  const field = def({ id: 7, uid: 'slf0000007x', field_type: 'text', choices: [], show_on_row: true, is_admin_only: false })
  const lane = { ...SWIMLANE, name: LONG, custom_field_values: [{ field_definition: 7, value: named(7) }] }
  await open(page, { ...ADMIN, swimlanes: [lane], swimlane_custom_field_definitions: [field] })
  await settings(page, /^Swimlane fields/)
  await fitsAt(page, page.getByTestId('swimlane-tier-preview'))
})

// The lane Details grid draws each value in an `inline-flex` box beside a 144px name. `min-w-0` alone did not cap
// that box: a text value ran 300px and more past its row. Text, a colored choice, a plain choice and a multi-select.
for (const width of WIDTHS) {
  test(`lane Details values stay inside their grid row at ${width}px (#2883)`, async ({ page }) => {
    const field = (id: number, over: Record<string, unknown>) => def({
      id, uid: `slf00000${id}x`, name: named(id), position: id, show_on_row: false, is_admin_only: false, band_visibility: 'details', choices: [], ...over,
    })
    const defs = [
      field(31, { field_type: 'text' }),
      field(32, { choices: [LONG], choice_colors: { [LONG]: 'blue' } }),
      field(33, { choices: [LONG] }),
      field(34, { field_type: 'multi_select', choices: [named(1), named(2)] }),
    ]
    const values = [named(7), LONG, LONG, JSON.stringify([named(1), named(2)])]
    const lane = { ...SWIMLANE, name: 'Northwind', custom_field_values: defs.map((d, i) => ({ field_definition: d.id, value: values[i] })) }
    await page.setViewportSize({ width, height: 800 })
    await open(page, { ...ADMIN, swimlanes: [lane], swimlane_custom_field_definitions: defs })
    await page.getByRole('button', { name: /^Show details for Northwind|Show \d+ more/ }).first().click()
    const details = page.getByTestId('swimlane-lane-details').first()
    await expect(details.getByText(LONG).first()).toBeVisible()
    await fits(details)
  })
}

// A legend is as wide as its content, like a chip: `break-words` and the fieldset's `min-w-0` did not hold it.
test('the last sub-column question keeps its name inside Column settings (#2883)', async ({ page }) => {
  const subs = [1, 2].map((n) => ({ id: 900 + n, uid: `sub00000000${n}`, position: n - 1, name: named(n) }))
  const column = { ...BOARD_FULL.columns[0], name: 'Doing now', sub_columns: subs }
  await page.route('**/columns/*/stage-card-counts/', (r) => r.fulfill({ json: { sub_columns: [] } }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, { ...ADMIN, columns: [column, ...BOARD_FULL.columns.slice(1)] })
  await page.getByRole('button', { name: 'Actions for column "Doing now"' }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: 'Column settings…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Column settings' })
  await dialog.getByRole('tab', { name: 'Sub-columns & checks' }).click()
  // The phone board closes this dialog when the screen narrows to it: the phone has its own way in, below.
  await fitsAt(page, dialog.getByTestId('last-sub-column-choice'), [], [768, 1280])
})

for (const width of [390, 320]) {
  test(`the last sub-column question keeps its name inside Column settings on a ${width}px phone (#2883)`, async ({ page }) => {
    const subs = [1, 2].map((n) => ({ id: 900 + n, uid: `sub00000000${n}`, position: n - 1, name: named(n) }))
    const column = { ...BOARD_FULL.columns[0], name: 'Doing now', sub_columns: subs }
    await page.route('**/columns/*/stage-card-counts/', (r) => r.fulfill({ json: { sub_columns: [] } }))
    await page.setViewportSize({ width, height: 740 })
    await open(page, { ...ADMIN, columns: [column, ...BOARD_FULL.columns.slice(1)] })
    await page.getByTestId('phone-column-actions-toggle').click()
    await page.getByTestId('phone-column-actions').click()
    const dialog = page.getByRole('dialog', { name: 'Column settings' })
    await dialog.getByRole('tab', { name: /^Sub-columns & checks/ }).click()
    await fits(dialog.getByTestId('last-sub-column-choice'))
  })
}

// A value label holds 24 characters at most (`LABEL_MAX_LENGTH`), so 24 capital Ws is the widest one there is. The
// shared board draws it in a 160px lane panel, in a column that does not stretch its children.
test('the widest value label stays inside the shared board lane panel (#2883)', async ({ page }) => {
  const label = 'W'.repeat(24)
  await routeAuth(page)
  const share = {
    name: 'Public', card_scoring_enabled: false, show_wip_at_limit: false, commitment_column_id: null,
    columns: [{ id: 1, name: 'Doing', position: 0, color: '#3B82F6', wip_limit: null, is_done: false, column_type: 'standard', sub_columns: [] }],
    swimlanes: [{ id: 1, uid: 'swim00000001', name: 'Northwind', position: 0, color: '#10B981' }], labels: [], cards: [],
    computed_values: [{ uid: 'cv0', label, aggregate: 'sum', number_format: null, lanes: [{ swimlane_id: 1, value: 1234567.89, cards: 12, without_number: 0 }] }],
  }
  // A fake token for a mocked route, not a credential. gitleaks:allow
  await page.route('**/api/share/3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b/', (r) => r.fulfill({ json: share }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/share/3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b')
  await fits(page.getByTestId('share-lane-values'), [], label)
})

test('the widest value label wraps inside a 320px phone lane (#2883)', async ({ page }) => {
  const label = 'W'.repeat(24)
  const value = { id: 1, uid: 'cv1', position: 0, label, aggregate: 'sum', field: 5, card_scope: 'all', scope_label: null, scope_column_ids: [], filter_mode: 'follow', placement: 'swimlane', group_by: 'swimlane', group_field: null, show_on_share_link: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
  await page.setViewportSize({ width: 320, height: 800 })
  await page.route(/computed-values\/results\//, (r) => r.fulfill({ json: [{ id: 1, uid: 'cv1', shown_only: false, group_by: 'swimlane', groups: [], lanes: [{ swimlane_id: BOARD_FULL.swimlanes[0].id, value: 1234567, cards: 1, without_number: 0 }] }] }))
  await page.route(/computed-values\/(\?.*)?$/, (r) => r.fulfill({ json: [value] }))
  await open(page, { ...ADMIN, custom_field_definitions: [def({ id: 5, field_type: 'number', choices: [] })] })
  await fits(page.getByTestId('phone-lane-values').first(), [], label)
})

test('the lane sort choices and the sorted-lane prompt (#2883)', async ({ page }) => {
  const field = def({ id: 7, uid: 'slf0000007x', choices: [named(1), named(2)], show_on_row: true, is_admin_only: false })
  const lanes = [1, 2].map((id) => ({ ...SWIMLANE, id, uid: `swim00000${id}x`, name: named(id), position: id }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, { ...ADMIN, swimlanes: lanes, swimlane_custom_field_definitions: [field] }, '?lsort=f%3A7')
  await page.getByRole('button', { name: `Reorder ${named(1)}` }).focus()
  await page.keyboard.press('Alt+ArrowDown')
  await fits(page.getByText(/^Lanes are sorted by/).locator('..'))
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Lanes/ }).first().click()
  const sort = page.getByRole('button', { name: /^Sort lanes by/ })
  if (await sort.count()) await sort.click()
  await fits(page.getByRole('group', { name: 'Direction' }))
})

test('remove-member prompt in Board settings (#2883)', async ({ page }) => {
  const member = { ...BOARD_FULL.members[0], id: 99, role: 'member', user: PERSON }
  await open(page, { ...ADMIN, members: [...BOARD_FULL.members, member] })
  const dialog = await settings(page, /^Members/)
  await dialog.getByRole('button', { name: new RegExp(`^Remove (direct )?board role for ${LONG}`) }).click()
  await fitsAt(page, dialog.getByText('from this board?').first())
})

test('entry requirements copy (#2883)', async ({ page }) => {
  const column = {
    ...BOARD_FULL.columns[1], name: LONG, is_done: false, entry_enforcement: 'warn',
    entry_requirements: [{ uid: 'req000000001', field_uid: DIMS[0].uid, field_set_uid: null, operator: 'filled', operand: null, position: 0 }],
  }
  const lane = { ...SWIMLANE, name: LONG, not_applicable_field_ids: [11] }
  await open(page, { ...ADMIN, columns: [BOARD_FULL.columns[0], column], swimlanes: [lane], custom_field_definitions: DIMS, custom_field_sets: [] })
  // Picking a column asks for a count of the cards it would refuse; the copy measured here does not wait for it.
  await page.route('**/entry-requirements-preview/', (r) => r.fulfill({ status: 503, json: {} }))
  const dialog = await settings(page, /^Rules/)
  await dialog.getByRole('radio', { name: new RegExp(LONG) }).check({ force: true })
  await expect(dialog.getByText('Cards created directly in')).toBeVisible()
  await fitsAt(page, dialog.getByText('Cards created directly in'))
})

test('webhook people and the child-board "Change on" link (#2883)', async ({ page }) => {
  const hook = {
    id: 9, board: BOARD_FULL.id, name: LONG, url_display: 'hooks.example.com/…/abcd', url_host: 'hooks.example.com', event_types: [], enabled: true,
    disabled_reason: null, disabled_at: null, last_delivered_event_id: 0, consecutive_failures: 0, failing_since: null, next_attempt_at: null,
    last_attempt_at: null, last_success_at: null, last_error_code: '', last_status_code: null, created_by: PERSON, configured_by: { ...PERSON, id: 10 },
    created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z', configured_at: null, secret_rotated_at: null, previous_secret_expires_at: null,
  }
  const base = `**/api/v1/boards/${BOARD_FULL.id}`
  await page.route(`${base}/webhooks/status/`, (r) => r.fulfill({ json: {
    enabled: true, dispatcher_last_run_at: new Date().toISOString(), dispatcher_stale: false, subscribable_event_types: ['card.moved'], disable_after_failures: 20, test_timeout_seconds: 10,
  } }))
  await page.route(`${base}/webhooks/`, (r) => r.fulfill({ json: [hook] }))
  await page.route(`${base}/children-setting-blockers/`, (r) => r.fulfill({ json: { child_cards: 0, parent_cards: 0, default_of: [{ hidden: false, id: 12, name: LONG, can_change: true }] } }))
  await page.route(`${base}/default-child-board-options/`, (r) => r.fulfill({ json: { boards: [] } }))
  await open(page, { ...ADMIN, cards_can_have_children: false }, '?settings=webhooks')
  await page.getByRole('button', { name: /^Manage webhook/ }).click()
  await fitsAt(page, page.getByText('Created by').locator('..'))
  await page.goto(`/boards/${BOARD_FULL.id}?settings=rules`)
  await fitsAt(page, page.getByRole('link', { name: `Change on ${LONG}` }))
})

test('card check rows, label chip and suggested link title (#2883)', async ({ page }) => {
  const card = {
    ...CARD, title: LONG, labels: [{ id: 1, uid: 'label000001b', name: LONG, color: '#EF4444' }],
    custom_field_values: [{ field_definition: 11, value: LONG }, { field_definition: 12, value: 'A' }],
  }
  await page.route(new RegExp(`/cards/${CARD.id}/$`), (r) => r.fulfill({ json: card }))
  await page.route(/\/cards\/\d+\/activities\/(\?.*)?$/, (r) => r.fulfill({ json: [] }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, { ...ADMIN, custom_field_definitions: DIMS, cards: [card] })
  await fits(page.locator(`[data-card-id="${CARD.id}"]`).first())
  await page.goto(`/boards/${BOARD_FULL.id}?card=${CARD.id}`)
  const chip = page.getByTestId('dimension-chip-11')
  await expect(chip).toBeVisible()
  await fitsAt(page, chip.locator('..'))
})

test('board invite owners in Admin (#2883)', async ({ page }) => {
  await routeAuth(page)
  await page.route('**/api/v1/auth/user/', (r) => r.fulfill({ json: { ...BOARD_USER, is_site_admin: true } }))
  await page.route('**/api/v1/admin/**', (r) => r.fulfill({ json: { count: 0, offset: 0, page_size: 50, results: [] } }))
  const invite = {
    id: 100, board_id: BOARD_LIST_ITEM.id, board_name: LONG, role: 'member', delivery: 'link', status: 'pending', prefix: 'vbnb_0000', expires_at: '2027-01-05T12:00:00Z',
    created_at: '2026-12-01T12:00:00Z', created_by_username: LONG, single_use: false, use_count: 0, can_register: true,
  }
  await page.route('**/api/v1/admin/board-invite-links/**', (r) => r.fulfill({ json: { count: 1, offset: 0, page_size: 50, results: [invite] } }))
  await page.goto('/admin?tab=board_invites')
  await expect(page.getByText(LONG).first()).toBeVisible()
  // At 1280px the table scrolls sideways on purpose, so the phone cards are what is measured.
  await fitsAt(page, page.getByTestId('board-invite-card'), [], [320, 390])
})

test('swimlane exceptions in Column settings, and copying a field set (#2883)', async ({ page }) => {
  const lane = { ...SWIMLANE, name: LONG, not_applicable_field_ids: [11] }
  const track = { field_id: 11, field_uid: DIMS[0].uid, name: DIMS[0].name, position: 0 }
  const set = { id: 3, uid: 'fset0000003', name: named(3), position: 0, field_ids: [11, 12], column_ids: [], swimlane_ids: [], all_columns: true, all_swimlanes: true, fields: [11, 12], columns: [], swimlanes: [] }
  const column = { ...BOARD_FULL.columns[0], name: LONG, tracks: [track] }
  const board = { ...ADMIN, columns: [column, ...BOARD_FULL.columns.slice(1)], swimlanes: [lane], custom_field_definitions: DIMS, custom_field_sets: [set] }
  await page.route('**/columns/*/stage-card-counts/', (r) => r.fulfill({ json: { sub_columns: [] } }))
  await page.route(/\/api\/v1\/boards\/12\/(custom-)?field-sets\/$/, (r) => r.fulfill({ json: [set] }))
  await page.route(/\/api\/v1\/boards\/12\/custom-fields\/$/, (r) => r.fulfill({ json: DIMS }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, board)
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill({ json: { count: 1, next: null, previous: null, results: [{ ...BOARD_LIST_ITEM, id: 12, name: LONG, current_user_role: 'admin' }] } }))
  await page.getByRole('button', { name: `Actions for column "${LONG}"` }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: 'Column settings…' }).click()
  const columnDialog = page.getByRole('dialog', { name: 'Column settings' })
  await columnDialog.getByRole('tab', { name: 'Sub-columns & checks' }).click()
  await fitsAt(page, columnDialog.getByText('is not applicable').first(), [], [768, 1280])
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const dialog = await settings(page, /^Field sets/)
  await dialog.getByRole('button', { name: 'Copy from another board' }).click()
  const copy = page.getByRole('dialog', { name: 'Copy a field set' })
  await copy.getByLabel(/, Board$/).click()
  await page.getByRole('option', { name: new RegExp(LONG) }).click()
  await copy.getByLabel(/, Field set$/).click()
  await page.getByRole('option', { name: new RegExp(LONG) }).click()
  await fitsAt(page, copy.getByRole('list', { name: 'Preview' }))
})

test('the child board preview (#2883)', async ({ page }) => {
  const rollup = { visible: true, total: 1, done: 0, doing: 1, todo: 0, blocked: 1, last_moved_at: '2026-12-01T00:00:00Z' }
  const parent = { ...BOARD_FULL, cards_can_have_children: true, cards: [{ ...CARD, children_rollup: rollup }] }
  const columns = BOARD_FULL.columns.map((c, i) => ({ ...c, name: named(i) }))
  const blocked = { ...CARD, id: 20, uid: 'card000020c', title: LONG, column: columns[0].id, is_blocked: true, blocked_at: '2026-12-01T00:00:00Z' }
  const row = {
    id: 20, title: LONG, board_id: 7, column_id: columns[0].id, column_name: '', swimlane_id: 1, swimlane_name: LONG, archived: false, position: 1,
    assignee: null, blocked: true, blocked_at: '2026-12-01T00:00:00Z', priority: 'low', due_date: null, labels: [],
  }
  const move = {
    id: 1, card_uid: 'card000020c', card_title: LONG, from_column: 1, from_column_name: named(0), from_column_uid: '', to_column: 2, to_column_name: named(1), to_column_uid: '',
    from_swimlane: null, from_swimlane_name: '', from_swimlane_uid: '', to_swimlane: null, to_swimlane_name: '', to_swimlane_uid: '', moved_by: PERSON,
    moved_at: '2026-12-01T00:00:00Z', notes: '',
  }
  await page.route(/\/cards\/\d+\/(comments|attachments|checklist|relations|activity|activities|blocks|movements)\/(\?.*)?$/, (r) => r.fulfill({ json: [] }))
  await page.route(/\/cards\/\d+\/timeline\//, (r) => r.fulfill({ json: { count: 0, next: null, results: [] } }))
  await page.route(/\/cards\/\d+\/children\/(\?.*)?$/, (r) => r.fulfill({ json: { count: 1, visible: true, offset: 0, limit: 50, results: [row], board: {
    id: 7, name: LONG, role: 'member', enforce_wip_limits: false, enforce_wip_hard: false,
    columns: columns.map((c) => ({ id: c.id, name: c.name, color: c.color, wip_limit: null, is_done: c.is_done, card_count: 1 })),
  } } }))
  await page.route(/\/boards\/7\/movements\/\?.*$/, (r) => r.fulfill({ json: { count: 1, offset: 0, page_size: 50, results: [move] } }))
  await open(page, parent, `?card=${CARD.id}&tab=children`)
  await page.route('**/api/v1/boards/7/full/', (r) => r.fulfill({ json: { ...BOARD_FULL, id: 7, uid: 'board000007', name: LONG, columns, cards: [blocked] } }))
  const tab = page.getByRole('tabpanel', { name: /Children/ }).or(page.getByRole('dialog').first())
  await page.getByRole('button', { name: 'Preview board' }).click()
  await expect(tab.getByText(/moved|→/).first()).toBeVisible()
  await fitsAt(page, tab.first())
})

test('a group lifted in Organize names itself inside its drag chip (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await groups(page)
  await page.goto('/groups')
  await page.getByRole('button', { name: 'Organize' }).click()
  const grip = page.locator(`[aria-label="Move ${named(3)} (hold to drag)"]`)
  const box = (await grip.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(350)
  await page.mouse.move(box.x + 30, box.y + 20, { steps: 4 })
  await fits(page.getByTestId('organize-banner'))
  // The chip hangs out of a wrapper the size of the grip, so it is measured against itself; it is tilted by one degree.
  const chip = page.locator('.-rotate-1').filter({ hasText: named(3) })
  const size = await chip.evaluate((el) => ({ past: el.scrollWidth - el.clientWidth, width: el.clientWidth, right: el.getBoundingClientRect().right - window.innerWidth }))
  expect(size.past).toBeLessThanOrEqual(0)
  expect(size.width).toBeLessThanOrEqual(384)
  expect(size.right).toBeLessThanOrEqual(0)
  await page.mouse.up()
})

/** Ordinary words of up to 14 letters that are cut across two lines: the other way a box can be too narrow. */
async function cutWords(root: Locator, skip = '') {
  return root.evaluate((el, skip) => {
    const cut: string[] = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      // A text that holds the long name is not made of ordinary words; `fits` measures it.
      if (n.parentElement!.closest('.sr-only') || (skip && n.data.includes(skip))) continue
      for (const word of n.data.matchAll(/[A-Za-z]{2,14}/g)) {
        const range = document.createRange()
        range.setStart(n, word.index)
        range.setEnd(n, word.index + word[0].length)
        if (new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top))).size > 1) cut.push(word[0])
      }
    }
    return cut
  }, skip)
}

test('the card face says how long a card has been in a column (#2883)', async ({ page }) => {
  const old = new Date(Date.now() - 40 * 86_400_000).toISOString()
  const card = { ...CARD, is_stale: true, last_moved_at: old, updated_at: old, created_at: old, column_entered_at: old }
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, { ...ADMIN, columns: BOARD_FULL.columns.map((c, i) => ({ ...c, name: named(i) })), cards: [card] })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    const status = page.getByTestId('card-status-line').first()
    await expect(status).toContainText(`days in ${LONG}`)
    await fits(status)
  }
  // A desktop card says "Stale 40d" and names no column.
})

test('the column chip on a parent in the Children view (#2883)', async ({ page }) => {
  const parent = { ...CARD, title: 'Launch plan' }
  const lane = BOARD_FULL.swimlanes[0]
  const view = {
    board_total: { in_progress: 1, total: 1, blocked: 0, hidden: 0, planned: 0 },
    lanes: [{ id: lane.id, name: lane.name, position: 0, parents: 1, child_boards: 1, total: 1, in_progress: 1, done: 0, doing: 1, todo: 0, blocked: 0, hidden: 0, folded: 0, planned: 0, planned_only: 0, last_moved_at: null }],
    rows: [{
      id: parent.id, title: parent.title, swimlane_id: lane.id, column_id: parent.column, column_name: LONG, assignee: null, in_progress: 1, folded: false, planned: 0,
      rollup: { visible: true, total: 1, done: 0, doing: 1, todo: 0, blocked: 0, last_moved_at: null }, planned_only: false, child_board_id: 7,
      children: [{ id: 20, title: 'Spec', column_id: 100, swimlane_id: 1, position: 0, state: 'doing', assignee: null, blocked: false, blocked_at: null, blocked_reason: null, planned: false }],
    }],
    child_boards: [{ id: 7, name: 'Delivery', role: 'member', enforce_wip_limits: false, enforce_wip_hard: false, columns: [{ id: 100, name: 'Doing', color: '#6B7280', wip_limit: null, is_done: false, card_count: 1 }] }],
    next_cursor: null,
  }
  await page.route(/\/api\/v1\/boards\/\d+\/children-view\/(\?.*)?$/, (r) => r.fulfill({ json: view }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, { ...ADMIN, cards_can_have_children: true, cards: [parent] }, '?show=children')
  // A phone shows one column at a time and draws no chip.
  await fitsAt(page, page.getByRole('rowheader').filter({ hasText: 'Launch plan' }), [], [768, 1280])
})

test('the card peek: a crossed threshold and the last activity (#2883)', async ({ page }) => {
  const spend = def({
    id: 910, uid: 'cfuid0000910', field_type: 'number', choices: [], show_on_card: true, number_prefix: '$', threshold_direction: 'above', threshold_warn: 5000, threshold_alert: 6000,
    threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null,
  })
  const card = { ...CARD, created_by: PERSON, last_moved_at: '2026-12-01T00:00:00Z', custom_field_values: [{ field_definition: 910, value: '6500' }] }
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, { ...ADMIN, cards: [card], custom_field_definitions: [spend] })
  await page.getByText(CARD.title).first().hover()
  const peek = page.locator('[data-card-peek]')
  await expect(peek.getByTestId('card-peek-thresholds')).toContainText(LONG)
  await expect(peek).toContainText(`by @${LONG}`)
  await fits(peek)
})

test('the first-run welcome (#2883)', async ({ page }) => {
  await routeAuth(page)
  await page.route('**/api/v1/auth/user/', (r) => r.fulfill({ json: { ...BOARD_USER, first_name: LONG, display_name: LONG } }))
  await page.route('**/api/v1/auth/me/', (r) => r.fulfill({ json: { ...BOARD_USER, first_name: LONG, display_name: LONG } }))
  const none = { count: 0, next: null, previous: null, results: [] }
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill({ json: none }))
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill({ json: none }))
  await page.goto('/')
  await expect(page.getByTestId('first-run')).toContainText(`Welcome to Visiban, ${LONG}`)
  await fitsAt(page, page.getByTestId('first-run'))
})

test('board templates keep ordinary words whole and long names inside (#2883)', async ({ page }) => {
  await routeAuth(page)
  const template = (slug: string, name: string) => ({
    id: slug, slug, name, description: 'Track the work from request to done', icon: slug, lane_label: '', lane_placeholder: '', columns_json: [{ name: 'To Do', color: '#3B82F6' }], sort_order: 0,
  })
  const templates = [template('engineering', 'Engineering'), template('operations', 'Operations'), template('sales', 'Sales'), template('marketing', 'Marketing Campaign'), template('custom', LONG)]
  await page.route('**/api/v1/boards/templates/', (r) => r.fulfill({ json: templates }))
  await page.goto('/')
  await page.getByRole('button', { name: /New board/ }).first().click()
  const dialog = page.getByRole('dialog')
  await fitsAt(page, dialog)
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 })
    await expect(dialog.getByText('Engineering')).toBeVisible()
    expect((await cutWords(dialog)).filter((word) => !LONG.includes(word)), `${width}px`).toEqual([])
  }
})

test('who changed the board order first (#2883)', async ({ page }) => {
  const field = def({ id: 7, uid: 'slf0000007x', choices: ['A', 'B'], show_on_row: true, is_admin_only: false })
  const lanes = [1, 2].map((id) => ({ ...SWIMLANE, id, uid: `swim00000${id}x`, name: `Lane ${id}`, position: id, custom_field_values: [{ field_definition: 7, value: id === 1 ? 'B' : 'A' }] }))
  await page.route('**/swimlanes/reorder/', (r) => r.fulfill({ status: 409, json: { code: 'board_order_changed', detail: 'x', changed_by: LONG, swimlanes: lanes } }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, { ...ADMIN, swimlanes: lanes, swimlane_custom_field_definitions: [field] }, '?lsort=f%3A7')
  await page.getByRole('button', { name: /^Lanes \(only you\): Sorted by/ }).click()
  await page.getByRole('button', { name: /^Sort lanes by: / }).click()
  await page.getByRole('button', { name: 'Save as board order…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Save this as the board order?' })
  await dialog.getByRole('button', { name: 'Save board order' }).click()
  await expect(dialog.getByRole('alert')).toContainText(`${LONG} changed the board order`)
  await fitsAt(page, dialog)
})

test('settings rows and prompts keep ordinary words whole on a phone (#2883)', async ({ page }) => {
  const member = { ...BOARD_FULL.members[0], id: 99, role: 'member', user: { ...BOARD_USER, id: 9, username: 'morgan', display_name: 'Morgan Reyes' } }
  await open(page, { ...ADMIN, members: [...BOARD_FULL.members, member] }, '?settings=rules')
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  const whole = async (root: Locator) => {
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 800 })
      await expect(root).toBeVisible()
      await expect.poll(() => cutWords(root), `${width}px`).toEqual([])
    }
  }
  await whole(dialog.getByRole('region', { name: 'Flow metrics' }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await dialog.getByRole('tab', { name: /^Members/ }).click()
  await dialog.getByRole('button', { name: /^Remove (direct )?board role for Morgan Reyes/ }).click()
  await whole(dialog.getByText('from this board?').first().locator('..'))
})

// A long value beside a description (the commitment column, the default child board): the description keeps its
// words whole and the value stays inside the row.
test('settings descriptions keep their words whole beside a long value (#2883)', async ({ page }) => {
  const columns = BOARD_FULL.columns.map((c, i) => ({ ...c, name: named(i + 1) }))
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/default-child-board-options/`, (r) => r.fulfill({ json: { boards: [{ id: 12, name: LONG }] } }))
  const lanes = [{ ...SWIMLANE, name: LONG }]
  const labels = [{ id: 1, uid: 'label000001b', name: LONG, color: '#EF4444' }]
  const fields = [def({ id: 5 })]
  await open(page, { ...ADMIN, columns, swimlanes: lanes, labels, custom_field_definitions: fields, commitment_column_id: columns[0].id, cards_can_have_children: true, default_child_board: 12 }, '?settings=rules')
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  await expect(dialog.getByRole('region', { name: 'Flow metrics' })).toBeVisible()
  const panel = dialog.getByRole('tabpanel')
  const tabs = await dialog.getByRole('tab').allTextContents()
  expect(tabs.length).toBeGreaterThan(4)
  for (const [i, tab] of tabs.entries()) {
    await page.setViewportSize({ width: 1400, height: 800 })
    await dialog.getByRole('tab').nth(i).click()
    for (const width of [1400, 1280, 768]) {
      await page.setViewportSize({ width, height: 800 })
      await expect.poll(() => cutWords(panel, LONG), `${tab} at ${width}px`).toEqual([])
    }
  }
  // The select clips its own label (opening it lists the boards), so its box is what must stay in the panel.
  await dialog.getByRole('tab', { name: /^Rules/ }).first().click()
  const select = dialog.getByRole('combobox', { name: 'Where new child cards go' })
  for (const width of [1400, 1280, 768]) {
    await page.setViewportSize({ width, height: 800 })
    await expect.poll(async () => {
      const [inner, outer] = [await select.boundingBox(), await panel.boundingBox()]
      return inner && outer ? Math.max(0, Math.round(inner.x + inner.width - outer.x - outer.width), Math.round(outer.x - inner.x)) : -1
    }, `the select at ${width}px`).toBe(0)
  }
})

// The sites #2883's notes still listed as unmeasured.

test('the Analytics Swimlanes tab (#2883)', async ({ page }) => {
  await page.route(/\/metrics\/swimlanes\//, (r) => r.fulfill({ json: comparison }))
  await openAnalytics(page, { query: '&a_tab=swimlanes' })
  const tab = page.getByTestId('analytics-page')
  await expect(tab.getByText('A very long swimlane name').first()).toBeVisible()
  await fitsAt(page, tab, ['A very long swimlane name that must not widen the page'])
})

test('the column drawer\'s sub-column table (#2883)', async ({ page }) => {
  await openAnalytics(page)
  const sub = (n: number) => ({ sub_column_uid: `sub${n}`, name: named(n), is_wait: n === 2, current_count: 1, start_count: 1, end_count: 2, percentiles: { p50: 1, p85: 2, p95: 3 } })
  answerMetric(page, 'dwell', () => ({ ...dwell, columns: dwell.columns.map((c) => ({ ...c, sub_columns: [sub(1), sub(2)] })) }))
  await page.reload()
  await page.getByTestId('flow-column-box').nth(1).click()
  const inside = page.getByRole('dialog').last().getByRole('region', { name: /^Inside / })
  await fitsAt(page, inside)
  // The whole drawer too: the line under the table names the column.
  await page.setViewportSize({ width: 1280, height: 800 })
  await fitsAt(page, page.getByRole('dialog').last(), ['To Do', 'Doing', 'Review', 'Test User', 'General'])
})

const CLASS = def({ id: 501, uid: 'fld0000501c', name: named(5), choices: [named(1), named(2)] })
const CLASSED = {
  ...ADMIN, custom_field_definitions: [CLASS], custom_field_sets: [], class_of_service_field: CLASS.id, enforce_wip_limits: true,
  columns: [{ ...BOARD_FULL.columns[0], name: LONG, class_wip_limits: { field: CLASS.id, limits: { [named(1)]: 1, [named(2)]: 3 } } }, ...BOARD_FULL.columns.slice(1)],
}

test('class limit rows in Column settings and the policy popover (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, CLASSED)
  await page.getByRole('button', { name: new RegExp(`^Column policy for ${LONG}`) }).click()
  await fits(page.getByRole('dialog').last(), [], named(1))
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: `Actions for column "${LONG}"` }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: 'Column settings…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Column settings' })
  await dialog.getByRole('tab', { name: /^Limits & aging/ }).click()
  await fits(dialog.getByRole('group', { name: 'Class limits' }))
})

for (const width of [390, 320]) {
  test(`class limit rows on a ${width}px phone (#2883)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 })
    await open(page, CLASSED)
    await page.getByTestId('phone-column-policy').click()
    await fits(page.getByRole('dialog').last(), [], named(1))
    await page.keyboard.press('Escape')
    await page.getByTestId('phone-column-actions-toggle').click()
    await page.getByTestId('phone-column-actions').click()
    const dialog = page.getByRole('dialog', { name: 'Column settings' })
    await dialog.getByRole('tab', { name: /^Limits & aging/ }).click()
    await fits(dialog.getByRole('group', { name: 'Class limits' }))
  })
}

test('the entry requirements count of cards that do not meet them (#2883)', async ({ page }) => {
  const column = {
    ...BOARD_FULL.columns[1], name: named(1), is_done: false, entry_enforcement: 'warn',
    entry_requirements: [{ uid: 'req000000001', field_uid: DIMS[0].uid, field_set_uid: null, operator: 'filled', operand: null, position: 0 }],
  }
  await open(page, { ...ADMIN, columns: [{ ...BOARD_FULL.columns[0], name: LONG }, column], custom_field_definitions: DIMS, custom_field_sets: [] })
  await page.route('**/entry-requirements-preview/', (r) => r.fulfill({ json: { source_column: { id: 1, name: LONG }, cards: 3, newly_blocked: 3 } }))
  const dialog = await settings(page, /^Rules/)
  await dialog.getByRole('radio', { name: new RegExp(named(1)) }).check({ force: true })
  await dialog.getByRole('radio', { name: /^Block/ }).check({ force: true })
  const count = dialog.getByText('not meet these requirements today').first()
  // The line is a live region, which `fits` skips as screen-reader text; this one is on screen.
  await count.evaluate((el) => el.closest('[aria-live]')!.removeAttribute('aria-live'))
  await fitsAt(page, count)
})

test('the class field and commitment point selects in Board settings (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const total = def({ id: 502, uid: 'fld0000502r', name: named(6), field_type: 'number', choices: [] })
  await open(page, { ...CLASSED, custom_field_definitions: [CLASS, total], swimlane_rollup_field: total.id, commitment_column_uid: BOARD_FULL.columns[0].uid })
  await openToolbarAction(page, 'Settings')
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  await dialog.getByRole('tab', { name: /^Rules/ }).click()
  // A select may cut its value, since opening it lists every option in full; the trigger itself has to stay in its section.
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    for (const id of ['commitment-column-select', 'class-of-service-field-select', 'swimlane-rollup-field-select']) {
      const trigger = dialog.locator(`#${id}`)
      await expect(trigger).toContainText(LONG)
      const section = trigger.locator('xpath=ancestor::section[1]')
      await expect.poll(async () => {
        const [t, s] = [await trigger.boundingBox(), await section.boundingBox()]
        return Math.max(0, Math.round(t!.x + t!.width - Math.min(s!.x + s!.width, width)))
      }, { message: `${id} at ${width}px` }).toBe(0)
    }
  }
})

test('the board switcher popover (#2883)', async ({ page }) => {
  const board = { ...BOARD_FULL, group: 5, group_name: named(5) }
  const rows = [{ ...BOARD_LIST_ITEM, id: board.id, name: LONG, group: 5, group_name: named(5) }, { ...BOARD_LIST_ITEM, id: 777, name: named(7), group: 6, group_name: named(6) }]
  await routeAuth(page)
  await routeBoard(page, board as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill({ json: { count: rows.length, next: null, previous: null, results: rows } }))
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto(`/boards/${board.id}`)
    await page.getByRole('button', { name: /switch board$/i }).click()
    await fits(page.getByRole('listbox', { name: 'Boards' }))
  }
})

for (const width of [390, 320]) {
  test(`swimlane exceptions inside Column settings on a ${width}px phone (#2883)`, async ({ page }) => {
    const lane = { ...SWIMLANE, name: LONG, not_applicable_field_ids: [11] }
    const column = { ...BOARD_FULL.columns[0], name: LONG, tracks: [{ field_id: 11, field_uid: DIMS[0].uid, name: DIMS[0].name, position: 0 }] }
    await page.route('**/columns/*/stage-card-counts/', (r) => r.fulfill({ json: { sub_columns: [] } }))
    await page.setViewportSize({ width, height: 740 })
    await open(page, { ...ADMIN, columns: [column, ...BOARD_FULL.columns.slice(1)], swimlanes: [lane], custom_field_definitions: DIMS })
    await page.getByTestId('phone-column-actions-toggle').click()
    await page.getByTestId('phone-column-actions').click()
    const dialog = page.getByRole('dialog', { name: 'Column settings' })
    await dialog.getByRole('tab', { name: /^Sub-columns & checks/ }).click()
    await fits(dialog.getByText('is not applicable').first())
  })
}

for (const width of [320, 390]) {
  test(`phone drill-down empty level names its group at ${width}px (#2883)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await groups(page)
    await page.goto(`/groups?in=${leaf.id}`)
    await fits(page.getByText(/^No subgroups in/))
  })
}

test('the rules a member reads in Board settings name the class and rollup fields (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const total = def({ id: 502, uid: 'fld0000502r', name: named(6), field_type: 'number', choices: [] })
  await open(page, { ...CLASSED, current_user_role: 'member', custom_field_definitions: [CLASS, total], swimlane_rollup_field: total.id })
  await expect(page.locator('[data-board-scroll]')).toBeVisible()
  // A member has no Board settings item in the menu; the command palette opens it with this event.
  await page.evaluate(() => window.dispatchEvent(new Event('visiban:open-settings')))
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  await dialog.getByRole('tab', { name: /^Rules/ }).click()
  await fitsAt(page, dialog.getByText(`Class of service: ${named(5)}`))
  await fitsAt(page, dialog.getByText(`Swimlane rollup: ${named(6)}`))
  // The member's read-only column policy list names each column.
  await fitsAt(page, dialog.getByRole('listitem').filter({ hasText: LONG }).first())
})

// The nav drawer and Settings were wrapped by the first #2883 passes and only pinned by their classes.
for (const width of WIDTHS) {
  test(`nav drawer boards, downstream board and group at ${width}px (#2883)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await routeAuth(page)
    const group = { ...top, id: 5, name: named(5) }
    const boards = [
      { ...BOARD_LIST_ITEM, name: LONG, group: 5, group_name: group.name, is_starred: true },
      { ...BOARD_LIST_ITEM, id: 777, name: named(7), group: 5, group_name: group.name, is_starred: false },
    ]
    await page.route('**/api/v1/auth/user/', (r) => r.fulfill({ json: PERSON }))
    await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill({ json: { count: 2, next: null, previous: null, results: r.request().url().includes('starred=true') ? [boards[0]] : boards } }))
    await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill({ json: { count: 1, results: [group] } }))
    await page.route('**/api/v1/boards/flows/', (r) => r.fulfill({ json: { links: [{ upstream: boards[0].id, downstream: 777 }] } }))
    await page.goto('/')
    await page.getByRole('button', { name: 'Open navigation' }).click()
    const drawer = page.getByRole('dialog', { name: 'Main navigation' })
    await drawer.getByRole('button', { name: new RegExp(`downstream board of ${LONG}`) }).first().click()
    await expect(drawer.getByText(named(7)).first()).toBeVisible()
    // The starred and grouped rows and the group row are all on screen too.
    for (const name of [LONG, named(5)]) await expect(drawer.getByText(name, { exact: true }).first()).toBeVisible()
    await fits(drawer)
  })

  test(`Settings profile name, access token and connected account at ${width}px (#2883)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await routeAuth(page)
    const me = { ...BOARD_USER, display_name: LONG, username: named(9), email: `${LONG}@example.com` }
    await page.route(/\/api\/v1\/auth\/(user|me)\/$/, (r) => r.fulfill({ json: me }))
    await page.route('**/api/v1/auth/providers/', (r) => r.fulfill({ json: { google: true, github: false, gitlab: false, oidc: false, oidc_name: null } }))
    await page.route('**/api/v1/auth/me/connected-accounts/', (r) => r.fulfill({ json: [{ provider: 'google', connected: true, email: me.email, connected_at: '2026-12-01T00:00:00Z' }] }))
    const token = { id: 1, name: LONG, prefix: 'vbn_0000', scopes: ['read'], created_at: '2026-12-01T00:00:00Z', last_used_at: null, expires_at: null }
    await page.route('**/api/v1/auth/tokens/', (r) => r.fulfill({ json: [token] }))
    await page.route('**/api/v1/auth/tokens/policy/', (r) => r.fulfill({ json: { max_lifetime_days: null, default_lifetime_days: null, hard_max_lifetime_days: 365, max_tokens: 10 } }))
    await page.goto('/settings')
    await fits(page.getByText(`@${named(9)}`).locator('..'))
    await page.goto('/settings?tab=security')
    await fits(page.getByTestId('connected-account-google'))
    await page.goto('/settings?tab=access-tokens')
    await fits(page.getByTestId('token-row-1'))
    await page.getByRole('button', { name: `Revoke ${LONG}` }).click()
    await expect(page.getByTestId('confirm-revoke-1')).toBeVisible()
    await fits(page.locator('#main-content'))
  })
}

for (const width of WIDTHS) {
  test(`filter bar menu rows at ${width}px (#2883)`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width, height: 800 })
    await open(page, { ...ADMIN, custom_field_definitions: [def()] })
    await expect(page.getByText(CARD.title).first()).toBeVisible()
    await page.keyboard.press('f')
    const add = page.getByRole('search', { name: 'Board filters' }).getByRole('button', { name: '+ Custom fields' })
    await add.scrollIntoViewIfNeeded()
    // A menu closes when its panel scrolls, so the scroll settles before the click.
    await add.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    await add.click()
    const box = page.getByRole('checkbox', { name: LONG })
    await expect(box).toBeVisible()
    await fits(page.locator('label').filter({ has: box }))
  })
}
