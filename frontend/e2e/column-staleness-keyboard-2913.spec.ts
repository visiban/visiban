import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard, openToolbarAction } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'

// #2913 AC-8/AC-13: keyboard entry in Board settings → Rules & limits → Stale card threshold.
const second = { ...COLUMN_TODO, id: 9001, uid: 'col-review', name: 'Review', position: 1 }
const board = {
  ...BOARD_FULL,
  columns: [COLUMN_TODO, second, { ...COLUMN_DONE, position: 2 }],
}

test.describe('Column staleness table, keyboard entry (#2913)', () => {
  test('Enter and Down move between days fields, Tab along a row, and Save writes what changed', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, board as unknown as typeof BOARD_FULL)
    await page.route(`**/api/v1/boards/${board.id}/setting-changes/**`, (route) =>
      route.fulfill({ json: { count: 0, next: null, previous: null, results: [] } }),
    )
    const writes: { url: string; body: unknown }[] = []
    await page.route(`**/api/v1/boards/${board.id}/columns/*/`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      const body = route.request().postDataJSON() as Record<string, unknown>
      writes.push({ url: route.request().url(), body })
      const id = Number(route.request().url().split('/').filter(Boolean).pop())
      await route.fulfill({ json: { ...board.columns.find((c) => c.id === id), ...body } })
    })
    await page.goto(`/boards/${board.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await openToolbarAction(page, 'Settings')
    const dialog = page.getByRole('dialog', { name: 'Board settings' })
    await dialog.getByRole('tab', { name: 'Rules & limits' }).click()

    const boardDefault = dialog.getByRole('textbox', { name: 'Stale card threshold: Board default' })
    const todo = dialog.getByRole('textbox', { name: `Stale after, ${COLUMN_TODO.name}, days` })
    const review = dialog.getByRole('textbox', { name: 'Stale after, Review, days' })
    await boardDefault.focus()
    await page.keyboard.press('Enter')
    await expect(todo).toBeFocused()
    await page.keyboard.type('1.5')
    await page.keyboard.press('ArrowDown')
    await expect(review).toBeFocused()
    await expect(todo).toHaveAttribute('aria-invalid', 'true')
    await page.keyboard.type('30')
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('checkbox', { name: 'Never goes stale: Review' })).toBeFocused()

    // Save stays enabled; with an invalid value it writes nothing and focuses it.
    const save = dialog.getByRole('button', { name: 'Save thresholds' })
    await save.press('Enter')
    await expect(todo).toBeFocused()
    expect(writes).toEqual([])

    await todo.fill('3')
    await save.press('Enter')
    await expect(dialog.getByRole('status').filter({ hasText: 'Thresholds saved.' })).toBeVisible()
    expect(writes.map((w) => w.body)).toEqual([{ staleness_threshold_days: 3 }, { staleness_threshold_days: 30 }])
  })
})
