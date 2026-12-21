import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard, openToolbarAction } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM, CARD, BOARD_USER } from './fixtures/board'

// #2883 — a long unbroken name beside content-sized siblings must keep a readable width on a phone, not
// stack one character per line. MEASURES the comment author and the Board settings card field and field set names at 320px
// and 390px: before the fix they measured under 30px (mostly 0px).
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
          : url.includes('/extensions/') ? { sections: [] } : []
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 15_000 })
}

// 8ch at the smallest text size here is over 50px; a name squeezed by its siblings measures under 20px.
const expectReadable = async (name: Locator) => {
  await expect.poll(async () => (await name.boundingBox())?.width ?? 0).toBeGreaterThan(50)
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
    const select = dialog.getByLabel('Section')
    const pick = async (section: RegExp) => select.selectOption((await select.locator('option').filter({ hasText: section }).getAttribute('value'))!)
    await pick(/^Card fields/)
    await expectReadable(dialog.locator(`span[title="${LONG}"]`).first())
    // Expanding the field set shows its member list: the name sits beside the move and Remove buttons.
    await pick(/^Field sets/)
    await dialog.locator(`button[aria-expanded][title^="Set ${LONG}"]`).click()
    await expectReadable(dialog.getByRole('listitem').locator(`span[title="${LONG}"]`).filter({ hasText: 'Text' }).last())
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
    const spill = await row.evaluate((el) => {
      const cell = el.firstElementChild as HTMLElement
      const edge = cell.getBoundingClientRect().right
      return Math.max(0, ...Array.from(cell.querySelectorAll('*')).map((c) => c.getBoundingClientRect().right - edge))
    })
    console.log('tree', g.id, (await name.boundingBox())?.width, spill)
    expect(spill).toBeLessThanOrEqual(1)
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
    console.log('board', width, (await name.boundingBox())?.width)
    await page.getByRole('switch', { name: 'Show subgroup boards' }).or(page.getByText('Show subgroup boards')).first().click()
    const nested = page.locator('[data-subgroup-board-id="102"]')
    await expectReadable(nested.locator('span.break-words').first())
    // The row button keeps its content inside itself, clear of the health pill beside it.
    const spill = await nested.evaluate((el) => {
      const edge = el.getBoundingClientRect().right
      return Math.max(0, ...Array.from(el.querySelectorAll('*'), (c) => c.getBoundingClientRect().right - edge))
    })
    console.log('subgroup board', width, (await nested.locator('span.break-words').first().boundingBox())?.width, spill)
    expect(spill).toBeLessThanOrEqual(1)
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
      console.log('picker', width, id, (await name.boundingBox())?.width)
    }
  })
}
