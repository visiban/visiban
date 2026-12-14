import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #3075 (and #3048): the rest of the Filter panel reaches the dimension matrix as endpoint params, one case per
// filter family; the filters it cannot apply stay in its "Not applied in Matrix" note with a reason.

const DIM = {
  id: 11, uid: 'cfuid0000011', name: 'Security review', field_type: 'dropdown', choices: ['In review', 'Passed'],
  position: 0, show_on_card: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
  number_decimals: null, choice_colors: {}, is_dimension: true, choice_resolutions: { Passed: 'satisfied' },
  created_at: '2026-01-01T00:00:00Z',
}
const LABELS = [{ id: 901, name: 'Bug', color: '#dc2626' }, { id: 902, name: 'UI', color: '#2563eb' }]
const board = { ...BOARD_FULL, labels: LABELS, custom_field_definitions: [DIM] } as unknown as typeof BOARD_FULL

const matrixPage = {
  dims: [11],
  rows: [{
    id: CARD.id, title: CARD.title, column: BOARD_FULL.columns[0].id, swimlane: BOARD_FULL.swimlanes[0].id, assignee: null,
    priority: 'medium', due_date: null, is_blocked: false, column_entered_at: '2026-12-01T00:00:00Z', needs_attention: 0,
    sitting_days: 3, child_count: null,
    dimensions: { '11': { value: 'In review', resolution: 'open', changed_at: '2026-12-01T00:00:00Z', owner_id: null, target_date: null, needs_attention: false, lane_rule: false, blocks_column_id: null } },
  }],
  counts: { '11': { open: 1, done: 0, na: 0, unset: 0 } },
  groups: [], total: 1, next_cursor: null,
}

const lanes = (names: string[]) => ({ ...board, swimlanes: names.map((name, i) => ({ ...BOARD_FULL.swimlanes[0], id: i + 1, uid: `lane${String(i).padStart(8, '0')}`, name, position: i })) }) as unknown as typeof BOARD_FULL
const laneRule = (rule: object) => `&f_lanes=${encodeURIComponent(`1.${JSON.stringify([rule])}`)}`

async function open(page: import('@playwright/test').Page, query: string, stored?: Record<string, unknown>, served = board) {
  const seen: string[] = []
  await routeAuth(page)
  await routeBoard(page, served)
  if (stored) {
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [`board:${BOARD_FULL.id}:filters`, JSON.stringify(stored)] as const)
  }
  await page.route(/\/api\/v1\/boards\/\d+\/dimension-matrix\/\?/, (route) => {
    seen.push(new URL(route.request().url()).search)
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(matrixPage) })
  })
  await page.goto(`/boards/${BOARD_FULL.id}?layout=matrix${query}`)
  await expect(page.getByTestId('dimension-matrix')).toBeVisible({ timeout: 10_000 })
  await expect.poll(() => seen.length).toBeGreaterThan(0)
  return seen
}

test.describe('dimension matrix applies the Filter panel (#3075)', () => {
  test('due date: a preset and a Custom range', async ({ page }) => {
    const preset = await open(page, '&f_due=overdue')
    expect(preset.at(-1)).toContain('due=overdue')
    // The panel keeps a preset and a Custom range mutually exclusive, so the range is its own link.
    const range = await open(page, '&f_due_from=2026-03-01&f_due_to=2026-03-31')
    expect(range.at(-1)).toContain('due_from=2026-03-01&due_to=2026-03-31')
    await expect(page.getByTestId('matrix-ignored-filters')).toHaveCount(0)
  })

  test('blocked only', async ({ page }) => {
    const seen = await open(page, '&f_blocked=1')
    expect(seen.at(-1)).toContain('blocked=true')
  })

  test('labels: All by default, Any with f_label_join (#3048)', async ({ page }) => {
    const all = await open(page, '&f_labels=901,902')
    expect(all.at(-1)).toContain('label_match=all')
    const any = await open(page, '&f_labels=901,902&f_label_join=or')
    expect(any.at(-1)).toContain('label=901%2C902')
    expect(any.at(-1)).not.toContain('label_match')
  })

  test('match any joins the card filters with or', async ({ page }) => {
    const seen = await open(page, '&f_labels=901&f_priorities=high&f_join=or')
    expect(seen.at(-1)).toContain('join=or')
    await expect(page.getByTestId('matrix-ignored-filters')).toHaveCount(0)
  })

  test('planned, from the stored filters', async ({ page }) => {
    const seen = await open(page, '', { plannedFilter: 'only' })
    expect(seen.at(-1)).toContain('planned=only')
  })

  test('lane filter: the lanes it keeps, and the focused lane although it fails the rules', async ({ page }) => {
    const served = lanes(['Alpha', 'Beta', 'Gamma'])
    const rule = laneRule({ f: 'name', o: 'not_contains', v: 'mm' })
    const seen = await open(page, rule, undefined, served)
    expect(new URLSearchParams(seen.at(-1)).get('lane')).toBe('1,2')
    await expect(page.getByTestId('matrix-ignored-filters')).toHaveCount(0)
    const focused = await open(page, `${rule}&focus=3`, undefined, served)
    await expect.poll(() => new URLSearchParams(focused.at(-1)).get('lane')).toBe('1,2,3')
  })

  test('lane filter keeping more than 100 lanes is left to the note', async ({ page }) => {
    const served = lanes(Array.from({ length: 102 }, (_, i) => `Lane ${i}`))
    const seen = await open(page, laneRule({ f: 'name', o: 'not_contains', v: 'zzz' }), undefined, served)
    expect(new URLSearchParams(seen.at(-1)).has('lane')).toBe(false)
    await expect(page.getByTestId('matrix-ignored-filters')).toContainText('lane filter (keeps more than 100 lanes)')
    await expect(page.getByTestId('matrix-ignored-filters')).toContainText('Results may include cards these would hide.')
  })

  test('a filter it cannot apply stays in the note with its reason', async ({ page }) => {
    await open(page, '', { entryFilter: 'unmet' })
    await expect(page.getByTestId('matrix-ignored-filters')).toContainText('entry requirements (works only in Cards)')
  })
})
