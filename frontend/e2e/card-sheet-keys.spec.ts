import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE } from './fixtures/board'

// #2905: Previous / Next card in the card sheet, by button and by Alt+↑ / Alt+↓, in board order
// (a column top to bottom, then the next column), and never from a text field.
const SECOND = { ...CARD, id: CARD.id + 100, uid: 'carduid2905b', title: 'Second card in To Do', position: CARD.position + 1 }
const THIRD = { ...CARD, id: CARD.id + 200, uid: 'carduid2905c', title: 'First card in Done', column: COLUMN_DONE.id, position: 0 }
const CARDS = [THIRD, SECOND, CARD]

test.describe('card sheet keys (#2905)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })

  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, { ...BOARD_FULL, cards: CARDS } as unknown as typeof BOARD_FULL)
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/**`, (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.includes('/timeline/')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, previous: null, results: [] }) })
      }
      const detail = CARDS.find((c) => url.pathname.endsWith(`/cards/${c.id}/`))
      if (detail) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail) })
      if (url.pathname.endsWith('/stage-history/')) return route.fallback()
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
    })
  })

  test('Previous / Next buttons and Alt+↑ / Alt+↓ step through the board; a text field keeps its keys', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('textbox', { name: 'Card title' })).toHaveValue(CARD.title)

    const previous = dialog.getByRole('button', { name: /^Previous card/ })
    await expect(previous).toHaveAccessibleName('Previous card, this is the first card')
    await expect(previous).toHaveAttribute('aria-disabled', 'true')

    await dialog.getByRole('button', { name: 'Next card', exact: true }).click()
    await expect(dialog.getByRole('textbox', { name: 'Card title' })).toHaveValue(SECOND.title)
    // Focus stays on the button that stepped, so a second press steps again instead of closing the sheet.
    await expect(dialog.getByTestId('card-sheet-next')).toBeFocused()

    // Alt+↓ goes on to the next column.
    await page.keyboard.press('Alt+ArrowDown')
    await expect(dialog.getByRole('textbox', { name: 'Card title' })).toHaveValue(THIRD.title)
    await expect(dialog.getByRole('button', { name: /^Next card/ })).toHaveAccessibleName('Next card, this is the last card')

    await expect(dialog.getByTestId('card-sheet-next')).toBeFocused()
    await page.keyboard.press('Alt+ArrowUp')
    await expect(dialog.getByRole('textbox', { name: 'Card title' })).toHaveValue(SECOND.title)

    // In the title field the keys belong to the field: the card stays.
    await dialog.getByRole('textbox', { name: 'Card title' }).focus()
    await page.keyboard.press('Alt+ArrowUp')
    await expect(dialog.getByRole('textbox', { name: 'Card title' })).toHaveValue(SECOND.title)
  })

  test('the shortcuts overlay lists the Card sheet keys', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Shift+?')
    await expect(page.getByRole('heading', { name: 'Card sheet' })).toBeVisible()
  })
})
