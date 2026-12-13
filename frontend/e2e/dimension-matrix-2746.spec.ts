import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #2746: the dimension matrix: default scope, shared dimension filter chips, remembered view, group header naming.

const DIM = {
  id: 11, uid: 'cfuid0000011', name: 'Security review', field_type: 'dropdown', choices: ['In review', 'Passed'],
  position: 0, show_on_card: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
  number_decimals: null, choice_colors: {}, is_dimension: true, choice_resolutions: { Passed: 'satisfied' },
  created_at: '2026-01-01T00:00:00Z',
}
const board = { ...BOARD_FULL, custom_field_definitions: [DIM] } as unknown as typeof BOARD_FULL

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

async function setup(page: import('@playwright/test').Page, seen: string[]) {
  await routeAuth(page)
  await routeBoard(page, board)
  await page.route(/\/api\/v1\/boards\/\d+\/dimension-matrix\/\?/, (route) => {
    seen.push(new URL(route.request().url()).search)
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(matrixPage) })
  })
}

for (const [name, viewport] of [['desktop', { width: 1600, height: 900 }], ['tablet', { width: 768, height: 900 }], ['phone', { width: 390, height: 800 }], ['small phone', { width: 320, height: 640 }]] as const) {
  test.describe(`dimension matrix (#2746) ${name}`, () => {
    test.use({ viewport, hasTouch: viewport.width < 800 })

    test('opens on outstanding checks and Show everything lifts the scope', async ({ page }) => {
      const seen: string[] = []
      await setup(page, seen)
      await page.goto(`/boards/${BOARD_FULL.id}?layout=matrix`)
      await expect(page.getByTestId('dimension-matrix')).toBeVisible({ timeout: 10_000 })
      await expect(page.getByTestId('matrix-outstanding-toggle')).toHaveAttribute('aria-pressed', 'true')
      expect(seen[0]).toContain('outstanding=true')
      await page.getByRole('button', { name: 'Show everything' }).click()
      await expect.poll(() => seen[seen.length - 1]).not.toContain('outstanding')
      await expect(page.getByTestId('matrix-outstanding-toggle')).toHaveAttribute('aria-pressed', 'false')
    })

    test('the scope and view survive a reload (remembered per board)', async ({ page }) => {
      const seen: string[] = []
      await setup(page, seen)
      await page.goto(`/boards/${BOARD_FULL.id}?layout=matrix`)
      await page.getByTestId('matrix-outstanding-toggle').click()
      await expect(page.getByTestId('matrix-outstanding-toggle')).toHaveAttribute('aria-pressed', 'false')
      await page.reload()
      await expect(page.getByTestId('matrix-outstanding-toggle')).toHaveAttribute('aria-pressed', 'false')
    })
  })
}

test.describe('dimension matrix shared filter (#2746)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })

  test('a header count becomes a shared filter chip that clears the filter', async ({ page }) => {
    const seen: string[] = []
    await setup(page, seen)
    await page.goto(`/boards/${BOARD_FULL.id}?layout=matrix`)
    const header = page.getByTestId('matrix-header-11')
    await header.getByRole('button', { name: /open/ }).click()
    await expect.poll(() => seen[seen.length - 1]).toContain('seg=11%3Aopen')
    const chip = page.getByRole('button', { name: 'Remove filter Security review: open' })
    await expect(chip).toBeVisible()
    await chip.click()
    await expect.poll(() => seen[seen.length - 1]).not.toContain('seg=')
  })
})
