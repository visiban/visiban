import { test, expect, type Page } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #2701 — manual lane reorder from the handle: keyboard moves with announced
// results and Undo, and the prompt instead of a move while a sort is on.
const PRIORITY = {
  id: 7, uid: 'slf0000007x', name: 'Priority', field_type: 'dropdown', choices: ['Critical', 'High', 'Low'], position: 0,
  show_on_row: true, is_admin_only: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
  number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}
const lane = (id: number, name: string, priority: string | null) => ({
  ...SWIMLANE, id, uid: `swim00000${id}x`, name, position: id,
  custom_field_values: priority ? [{ field_definition: PRIORITY.id, value: priority }] : [],
})
const LANES = [lane(1, 'Acme', 'Low'), lane(2, 'Globex', null), lane(3, 'Initech', 'Critical')]
const BOARD = { ...BOARD_FULL, swimlanes: LANES, swimlane_custom_field_definitions: [PRIORITY] }
const byIds = (ids: number[]) => ids.map((id, position) => ({ ...LANES.find((l) => l.id === id)!, position }))
const laneOrder = (page: Page) =>
  page.locator('[data-swimlane-id]:not([data-board-cell])').evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-swimlane-id')))])

async function open(page: Page, query = '') {
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  const bodies: unknown[] = []
  await page.route(`**/api/v1/boards/${BOARD.id}/swimlanes/reorder/`, async (route) => {
    const body = route.request().postDataJSON() as { order: number[] }
    bodies.push(body)
    await route.fulfill({ json: byIds(body.order) })
  })
  await page.goto(`/boards/${BOARD.id}${query}`)
  await expect.poll(() => laneOrder(page)).toHaveLength(3)
  return bodies
}

test.describe('manual lane reorder', () => {
  test('Alt + arrow moves the focused lane, announces it, and Undo restores the run', async ({ page }) => {
    const bodies = await open(page)
    const handle = page.getByRole('button', { name: 'Reorder Initech' })
    await handle.focus()
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => laneOrder(page)).toEqual(['1', '3', '2'])
    await expect(page.getByRole('button', { name: 'Reorder Initech' })).toBeFocused()
    await expect(page.getByText('Initech moved up. Now 2nd of 3 lanes.')).toBeAttached()
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
    await page.keyboard.press('Alt+ArrowUp')
    await expect(page.getByText('Initech is already first.')).toBeAttached()
    await expect.poll(() => bodies.length).toBe(2)
    expect(bodies[1]).toEqual({ order: [3, 1, 2], expected_order: [1, 3, 2], board_order: { reason: 'manual' } })
    const toast = page.getByTestId('toast-region')
    await expect(toast.getByText('Lane order changed for 1 member.')).toBeVisible()
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
    expect(bodies[2]).toEqual({ order: [1, 2, 3], expected_order: [3, 1, 2], board_order: { reason: 'undo' } })
  })

  test('Space picks up, arrows move, Escape puts the lane back without saving', async ({ page }) => {
    const bodies = await open(page)
    await page.getByRole('button', { name: 'Reorder Acme' }).focus()
    await page.keyboard.press('Space')
    await expect(page.getByRole('button', { name: 'Reorder Acme' })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => laneOrder(page)).toEqual(['2', '1', '3'])
    await page.keyboard.press('Escape')
    await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
    await expect(page.getByText('Move canceled. Acme is back in 1st place.')).toBeAttached()
    expect(bodies).toEqual([])
  })

  test('Escape during a mouse drag cancels the drag and stays on the board', async ({ page }) => {
    const bodies = await open(page)
    const url = page.url()
    const box = (await page.getByRole('button', { name: 'Reorder Acme' }).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    // Past the mouse sensor's 5px activation distance.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 40, { steps: 5 })
    await expect(page.getByTestId('swimlane-drag-overlay')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('swimlane-drag-overlay')).toHaveCount(0)
    await page.mouse.up()
    // The page-level Escape (go back) must not also run.
    expect(page.url()).toBe(url)
    await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
    expect(bodies).toEqual([])
  })

  test('with a sort on, the handle offers the prompt and no lane moves', async ({ page }) => {
    const bodies = await open(page, '?lsort=f%3A7')
    await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
    await expect(page.getByRole('button', { name: 'Reorder Acme' })).toHaveAttribute('title', 'Lanes are sorted. Press for options')
    await page.getByRole('button', { name: 'Reorder Acme' }).click()
    const prompt = page.getByRole('dialog', { name: 'Move Acme' })
    await expect(prompt).toContainText("Lanes are sorted by Priority, so they can't be dragged. To move Acme:")
    if (process.env.SHOT_DIR_2701) {
      for (const scheme of ['dark', 'light'] as const) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), scheme)
        await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
        await page.screenshot({ path: `${process.env.SHOT_DIR_2701}/2701-sorted-prompt-${scheme}.png`, clip: { x: 0, y: 0, width: 1280, height: 520 } })
      }
    }
    await prompt.getByRole('button', { name: 'Turn off the sort and reorder' }).click()
    await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
    await expect(page.getByRole('button', { name: 'Reorder Acme' })).toBeFocused()
    expect(bodies).toEqual([])
  })
})
