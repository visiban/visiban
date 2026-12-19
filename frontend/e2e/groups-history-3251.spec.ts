import { test, expect } from './fixtures/test'
import { BOARD_LIST_ITEM } from './fixtures/board'
import AxeBuilder from '@axe-core/playwright'
import { routeAuth } from './helpers'

// #3251: a group's History tab (#3032) with mocked history: both themes, axe, 390 width, the undo
// toast and the "Move back…" path. Data as in the #3031 spec.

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
const GROUPS = [acme, eng, platform, infra, backend]
for (const g of GROUPS) {
  g.subgroup_count = GROUPS.filter((c) => c.parent === g.id).length
  g.parent_name = GROUPS.find((p) => p.id === g.parent)?.name ?? null
}

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
const ref = (g: { id: number; name: string }) => ({ id: g.id, name: g.name, visible: true })
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

function entry(id: number, extra: Record<string, unknown>) {
  return {
    id, event: 'group.moved', created_at: ago(120), source: 'web', actor: owner, group: ref(infra),
    from_parent: ref(platform), to_parent: ref(backend), subject_user: null, from_role: null, to_role: null,
    groups_moved: 2, boards_moved: 3, access_lost: 6, access_gained: 11, access_changed: 3, cards_affected: 5,
    card_assignment: 'keep_flag', undoes: null, undone_at: null, undo_deadline: null, ...extra,
  }
}
const OLDER = entry(60, { created_at: ago(60 * 24 * 3), from_parent: ref(eng), to_parent: ref(platform), groups_moved: 1, access_lost: 0, access_gained: 2, access_changed: 0, cards_affected: 0 })
const ROLE = entry(61, { event: 'group.role_changed', created_at: ago(60 * 24), subject_user: owner, from_role: 'member', to_role: 'admin', from_parent: null, to_parent: null, groups_moved: null, boards_moved: null, access_lost: null, access_gained: null, access_changed: null, cards_affected: null, card_assignment: null })
let history: Record<string, unknown>[] = []
let undoCalls = 0

test.beforeEach(async ({ page }) => {
  undoCalls = 0
  history = []
  await routeAuth(page)
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: GROUPS.length, results: GROUPS })))
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: 0, next: null, previous: null, results: [] })))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => r.fulfill(json([])))
  await page.route(/\/api\/v1\/groups\/\d+\/(members|subgroups)\/(\?.*)?$/, (r) => r.fulfill(json([])))
  await page.route(new RegExp(`/api/v1/groups/${infra.id}/$`), (r) => r.fulfill(json(infra)))
  await page.route(new RegExp(`/api/v1/groups/${infra.id}/history/(\\?.*)?$`), (r) => r.fulfill(json({ results: history, has_more: false })))
  await page.route(/\/api\/v1\/groups\/\d+\/move\/$/, (r) => r.fulfill(json({ group: { ...infra, parent: platform.id, parent_name: 'Platform' }, history_entry_id: 90, undo_expires_at: new Date(Date.now() + 10_000).toISOString(), cards_unassigned: 0 })))
  await page.route(/\/api\/v1\/groups\/\d+\/history\/\d+\/undo\/$/, (r) => {
    undoCalls += 1
    history = history.map((h) => (h.id === 70 ? { ...h, undone_at: new Date().toISOString(), undo_deadline: null } : h))
    return r.fulfill(json(entry(71, { undoes: 70, cards_affected: 0 })))
  })
  await page.route(/\/api\/v1\/groups\/\d+\/move-preview\/.*/, (r) => r.fulfill(json({
    new_path: [{ id: acme.id, name: 'Acme Corp' }, { id: eng.id, name: 'Engineering' }, { id: platform.id, name: 'Platform' }],
    moves: { groups: 1, boards: 3, direct_members: 4 }, access: { lost: 0, gained: 0, role_changed: 0, unchanged: 30 },
    cards_assigned_to_losers: 0, unassign_max: 500, subgroups_at_max_depth: 0, links_revoked: { invite: 0, share: 0 }, guard_refusal: null,
    count: 0, results: [],
  })))
})

async function noAxeViolations(page: import('@playwright/test').Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.length} ${v.nodes.map((n) => n.target.join(' ') + ' ' + (n.any[0]?.message ?? '')).join(' | ')}`)).toEqual([])
}

const SHOTS = 'test-results/3251-shots'
const liveEntry = () => entry(70, { created_at: ago(0.1), undo_deadline: new Date(Date.now() + 30_000).toISOString() })

for (const theme of ['light', 'dark'] as const) {
  for (const width of [1440, 390]) {
    test(`History tab: live undo row, older move and access change (${theme}, ${width})`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
      history = [liveEntry(), ROLE, OLDER]
      await page.setViewportSize({ width, height: 900 })
      await page.goto(`/groups/${infra.id}?tab=history`)
      const live = page.getByTestId('group-history-entry-70')
      await expect(live.getByRole('button', { name: /^Undo · \d+s$/ })).toBeVisible()
      await expect(page.getByTestId('group-history-entry-61')).toContainText('a direct Admin role')
      await page.screenshot({ path: `${SHOTS}/history-${width}-${theme}.png`, fullPage: true })
      await noAxeViolations(page)
      if (width === 390) {
        const box = await page.getByTestId('group-history-entry-60').boundingBox()
        expect(box!.x + box!.width).toBeLessThanOrEqual(390)
      }
    })
  }
}

test('Undo in the live row calls the undo endpoint and announces it', async ({ page }) => {
  history = [liveEntry(), OLDER]
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/groups/${infra.id}?tab=history`)
  await page.getByRole('button', { name: /^Undo · \d+s$/ }).click()
  await expect(page.getByText('Move undone.')).toBeVisible()
  expect(undoCalls).toBe(1)
})

test('Move back… after the window opens the confirmation with the old parent, then the undo toast', async ({ page }) => {
  history = [entry(80, { created_at: ago(30) }), OLDER]
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/groups/${infra.id}?tab=history`)
  await expect(page.getByRole('button', { name: /^Undo/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Move back…' }).click()
  // Move back… opens on the confirmation (no picker step), with the old parent as the target.
  const dialog = page.getByRole('dialog', { name: /^Move/ })
  await expect(dialog.getByTestId('move-after-path')).toHaveText('Acme Corp › Engineering › Platform › Infrastructure')
  await dialog.getByRole('button', { name: 'Move group' }).click()
  // The move's own undo toast (#3032) appears after the confirmation.
  await expect(page.getByText('Moved Infrastructure to Platform').first()).toBeVisible()
})
