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

async function setup(page: import('@playwright/test').Page, seen: string[], total = 1) {
  await routeAuth(page)
  await routeBoard(page, board)
  await page.route(/\/api\/v1\/boards\/\d+\/dimension-matrix\/\?/, (route) => {
    seen.push(new URL(route.request().url()).search)
    const body = total === 0 ? { ...matrixPage, rows: [], counts: { '11': { open: 0, done: 0, na: 0, unset: 0 } }, total: 0 } : matrixPage
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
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

    test('an empty outstanding scope says every card is ready', async ({ page }) => {
      const seen: string[] = []
      await setup(page, seen, 0)
      await page.goto(`/boards/${BOARD_FULL.id}?layout=matrix`)
      await expect(page.getByTestId('matrix-all-ready')).toBeVisible({ timeout: 10_000 })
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

  test('the Filter bar shows the same chip, removes it, and a saved filter carries the resolution', async ({ page }) => {
    const seen: string[] = []
    await setup(page, seen)
    const store: unknown[] = []
    let posted: { state_json: { customFields?: Record<string, { resolutions?: string[] }> } } | null = null
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, async (route) => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON() as NonNullable<typeof posted>
        posted = body
        const row = { id: 21, name: 'Open checks', state_json: body.state_json, state_version: 1, created_at: '2026-04-01T00:00:00Z' }
        store.push(row)
        await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(row) })
      } else {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(store) })
      }
    })
    await page.goto(`/boards/${BOARD_FULL.id}?layout=matrix`)
    await page.getByTestId('matrix-header-11').getByRole('button', { name: /open/ }).click()
    await expect.poll(() => seen[seen.length - 1]).toContain('seg=11%3Aopen')

    await page.getByRole('button', { name: /^Filters/ }).click()
    const panel = page.getByRole('dialog', { name: 'Filters' })
    await panel.getByRole('button', { name: 'Save filter' }).click()
    await panel.getByRole('textbox', { name: 'Save current filters as:' }).fill('Open checks')
    await page.keyboard.press('Enter')
    await expect.poll(() => posted).not.toBeNull()
    expect(posted!.state_json.customFields?.['11']?.resolutions).toEqual(['open'])
    await panel.getByRole('button', { name: 'Filter bar' }).click()

    const barChip = page.getByRole('button', { name: /^Security review: open\. Enter to edit/ })
    await expect(barChip).toBeVisible()
    await barChip.focus()
    await page.keyboard.press('Delete')
    await expect.poll(() => seen[seen.length - 1]).not.toContain('seg=')
  })

  test('the header counts are 44px tall on a coarse pointer', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 768, height: 900 }, hasTouch: true })
    const page = await context.newPage()
    await setup(page, [])
    await page.goto(`/boards/${BOARD_FULL.id}?layout=matrix`)
    const box = await page.getByTestId('matrix-header-11').getByRole('button', { name: /open/ }).boundingBox()
    expect(box!.height).toBeGreaterThanOrEqual(44)
    await context.close()
  })
})

// #3285: Matrix (so Show as, with Cards the only other mode) is offered only once the board has a dimension field.
test.describe('Show as offers Matrix only with a dimension field (#3285)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })

  test('a board with no dimension field has no Show as in View, and a ?layout=matrix link opens on Cards', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, { ...BOARD_FULL, custom_field_definitions: [] } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}?layout=matrix`)
    await expect(page.getByRole('navigation', { name: 'Board toolbar' })).toBeVisible()
    // The View menu exists at this width; it just has no Show as.
    await page.locator('[data-tour-step="view-menu"]').first().click()
    // The panel is open before its absences count for anything.
    await expect(page.getByTestId('view-menu-panel')).toBeVisible()
    await expect(page.getByTestId('show-mode')).toHaveCount(0)
    await expect(page.getByTestId('dimension-matrix')).toHaveCount(0)
  })

  test('a board with a dimension field offers Matrix in Show as', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, board)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.locator('[data-tour-step="view-menu"]').click()
    await expect(page.getByTestId('show-mode')).toContainText('Matrix')
  })
})
