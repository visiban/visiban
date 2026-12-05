import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #2891: Board settings → Cards, the per-board card section switches.
test.describe('Board settings → Cards (#2891)', () => {
  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
  })

  test('a switch sends the full map, the setup turns Custom, and Find a setting reaches the row', async ({ page }) => {
    const patches: unknown[] = []
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      const body = route.request().postDataJSON() as { card_sections: Record<string, boolean> }
      patches.push(body)
      const { cards: _cards, columns: _columns, swimlanes: _swimlanes, ...rest } = BOARD_FULL as unknown as Record<string, unknown>
      await route.fulfill({ json: { ...rest, card_sections: { priority: true, due_date: true, weight: true, checklist: true, child_cards: true, relations: true, pull_requests: true, dimensions: true, ...body.card_sections } } })
    })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.getByRole('button', { name: 'Settings' }).click()
    const dialog = page.getByRole('dialog', { name: 'Board settings' })
    await dialog.getByRole('tab', { name: 'Cards' }).click()
    await expect(dialog.getByText(/Choose what cards on this board can hold/)).toBeVisible()
    await expect(dialog.getByRole('radio', { name: /Everything/ })).toBeChecked()

    const weight = dialog.getByRole('switch', { name: 'Weight' })
    await expect(weight).toHaveAttribute('aria-checked', 'true')
    await weight.click()
    await expect(weight).toHaveAttribute('aria-checked', 'false')
    expect(patches).toEqual([{ card_sections: { priority: true, due_date: true, weight: false, checklist: true, child_cards: true, relations: true, pull_requests: true, dimensions: true } }])
    await expect(dialog.getByRole('radio', { name: /Custom/ })).toBeChecked()
    await expect(dialog.getByTestId('preview-hidden-values')).toContainText('Hidden on this board: Weight')

    // Child cards is a link to its own setting, not a second switch.
    await dialog.getByRole('button', { name: 'Child cards settings' }).click()
    await expect(dialog.getByRole('tab', { name: 'Rules & limits' })).toHaveAttribute('aria-selected', 'true')

    const find = dialog.getByRole('searchbox', { name: 'Find a setting' })
    await find.fill('pull merge request')
    await page.keyboard.press('Enter')
    await expect(dialog.getByRole('tab', { name: 'Cards' })).toHaveAttribute('aria-selected', 'true')
  })
})

test.describe('Board settings → Cards at 390px (#2891)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('the phone Section select offers Cards under Board', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.getByRole('button', { name: 'Settings' }).click()
    const dialog = page.getByRole('dialog', { name: 'Board settings' })
    const select = dialog.getByRole('combobox', { name: 'Section' })
    await expect(select.locator('optgroup[label="Board"] option[value="cards"]')).toHaveText('Cards')
    await select.selectOption('cards')
    await expect(dialog.getByRole('switch', { name: 'Due date' })).toBeVisible()
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(scroll).toBeLessThanOrEqual(0)
  })
})
