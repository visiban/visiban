import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #2699 — "Save as board order": an admin saves the sorted order as the shared
// order in one request, the sort turns off without moving a lane, and Undo puts
// the previous order and the sort back.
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

const SHOTS = process.env.SHOT_DIR_2699

test.describe('save as board order', () => {
  test('saves the sorted order once, turns the sort off, and Undo restores order and sort', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
    const bodies: unknown[] = []
    await page.route(`**/api/v1/boards/${BOARD.id}/swimlanes/reorder/`, async (route) => {
      const body = route.request().postDataJSON() as { order: number[] }
      bodies.push(body)
      await route.fulfill({ json: byIds(body.order) })
    })

    await page.goto(`/boards/${BOARD.id}?lsort=f%3A7`)
    await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
    await page.getByRole('button', { name: /^Lanes \(only you\): Sorted by Priority/ }).click()
    await page.getByRole('button', { name: /^Sort lanes by: / }).click()
    await page.getByRole('button', { name: 'Save as board order…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Save this as the board order?' })
    await expect(dialog.getByRole('button', { name: 'Save board order' })).toBeFocused()
    await expect(dialog.getByRole('list', { name: 'New board order' }).getByRole('listitem')).toHaveText([
      /1\s*Initech\s*Up 2/, /2\s*Acme\s*Down 1/, /3\s*Globex\s*No priority\s*Down 1/,
    ])
    if (SHOTS) {
      for (const scheme of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme: scheme })
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), scheme)
        await dialog.screenshot({ path: `${SHOTS}/2699-dialog-${scheme}.png` })
      }
    }

    await dialog.getByRole('button', { name: 'Save board order' }).click()
    await expect(dialog).toBeHidden()
    // #3124: the Lanes menu closed under the modal, so focus returns to its trigger, which reads Lanes again.
    await expect(page.getByTestId('lanes-menu-trigger')).toBeFocused()
    await expect(page.getByTestId('lanes-menu-trigger')).toHaveText('Lanes')
    await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
    expect(bodies).toEqual([{ order: [3, 1, 2], expected_order: [1, 2, 3], board_order: { reason: 'sort', sort_field: 'Priority', card_filters: [] } }])
    const toast = page.getByTestId('toast-region').getByText('Board order saved for 1 member.')
    await expect(toast).toBeVisible()
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/2699-saved-toast.png` })

    await page.getByTestId('toast-region').getByRole('button', { name: 'Undo' }).click()
    await expect(page.getByTestId('toast-region').getByText('Board order restored.')).toBeVisible()
    await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
    await expect(page.getByRole('button', { name: /^Lanes \(only you\): Sorted by Priority/ })).toBeVisible()
    expect(bodies[1]).toEqual({ order: [1, 2, 3], expected_order: [3, 1, 2], board_order: { reason: 'undo' } })
  })

  test('a conflict keeps the dialog open and names who changed the order', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
    await page.route(`**/api/v1/boards/${BOARD.id}/swimlanes/reorder/`, (route) => route.fulfill({
      status: 409, json: { code: 'board_order_changed', detail: 'x', changed_by: 'Dana Okafor', swimlanes: byIds([2, 3, 1]) },
    }))
    await page.goto(`/boards/${BOARD.id}?lsort=f%3A7`)
    await page.getByRole('button', { name: /^Lanes \(only you\): Sorted by Priority/ }).click()
    await page.getByRole('button', { name: /^Sort lanes by: / }).click()
    await page.getByRole('button', { name: 'Save as board order…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Save this as the board order?' })
    await dialog.getByRole('button', { name: 'Save board order' }).click()
    await expect(dialog.getByRole('alert').filter({ hasText: /\S/ })).toHaveText("Dana Okafor changed the board order a moment ago. The preview now starts from Dana Okafor's order.")
    await expect(dialog.getByRole('list', { name: 'New board order' }).getByRole('listitem').first()).toContainText('Up 1')
    if (SHOTS) await dialog.screenshot({ path: `${SHOTS}/2699-conflict-dark.png` })
  })

  test('after a reload, Activity lists the saved change and an admin restores the earlier order', async ({ page }) => {
    await routeAuth(page)
    // Now: Initech, Acme, Globex, plus Hooli created since the change. The change replaced [2, 1, 9, 3]; lane 9 is gone.
    const hooli = lane(4, 'Hooli', null)
    const now = [{ ...LANES[2], position: 0 }, { ...LANES[0], position: 1 }, { ...LANES[1], position: 2 }, { ...hooli, position: 3 }]
    await routeBoard(page, { ...BOARD, swimlanes: now } as unknown as typeof BOARD_FULL)
    await page.route(/\/api\/v1\/boards\/\d+\/movements\/(\?.*)?$/, (route) =>
      route.fulfill({ json: { count: 0, results: [], offset: 0, page_size: 50 } }))
    await page.route(/\/api\/v1\/boards\/\d+\/events\/(\?.*)?$/, (route) => route.fulfill({ json: {
      // Nothing is newer than the board's `event_cursor`: the load-time replay gets an empty page.
      results: new URL(route.request().url()).searchParams.has('after') ? [] : [{
        id: 41, event: 'swimlane.reordered', actor_id: 2, created_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        actor: { id: 2, username: 'jdiaz', display_name: 'Jordan Diaz', avatar_url: '' },
        data: { swimlanes: [], board_order: { reason: 'sort', sort_field: 'Priority', card_filters: [], lanes_moved: 4, previous_order: [2, 1, 9, 3], actor_name: 'Jordan Diaz' } },
      }],
      next_cursor: null, next: null,
    } }))
    const bodies: unknown[] = []
    await page.route(`**/api/v1/boards/${BOARD.id}/swimlanes/reorder/`, async (route) => {
      const body = route.request().postDataJSON() as { order: number[] }
      bodies.push(body)
      await route.fulfill({ json: body.order.map((id, position) => ({ ...(id === 4 ? hooli : LANES.find((l) => l.id === id)!), position })) })
    })

    await page.goto(`/boards/${BOARD.id}`)
    await page.getByRole('button', { name: 'Activity', exact: true }).click()
    const drawer = page.getByRole('complementary', { name: 'Activity' })
    await expect(drawer.getByText('changed the board order: sorted by Priority, 4 lanes moved.')).toBeVisible()
    if (SHOTS) {
      for (const scheme of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme: scheme })
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), scheme)
        await drawer.screenshot({ path: `${SHOTS}/2699-activity-restore-${scheme}.png` })
      }
    }
    const restore = drawer.getByRole('button', { name: 'Restore previous board order' })
    await restore.click()
    const dialog = page.getByRole('dialog', { name: 'Save this as the board order?' })
    await expect(dialog.getByRole('list', { name: 'New board order' }).getByRole('listitem')).toHaveText([
      /1\s*Globex\s*Up 2/, /2\s*Acme\s*Stays 2nd/, /3\s*Initech\s*Down 2/, /4\s*Hooli\s*Stays 4th/,
    ])
    if (SHOTS) await dialog.screenshot({ path: `${SHOTS}/2699-restore-dialog-light.png` })
    await dialog.getByRole('button', { name: 'Save board order' }).click()
    await expect(dialog).toBeHidden()
    await expect(restore).toBeFocused()
    expect(bodies).toEqual([{ order: [2, 1, 3, 4], expected_order: [3, 1, 2, 4], board_order: { reason: 'restore' } }])
    await expect(page.getByTestId('toast-region').getByText('Board order restored.')).toBeVisible()
    await expect.poll(() => laneOrder(page)).toEqual(['2', '1', '3', '4'])
  })
})
