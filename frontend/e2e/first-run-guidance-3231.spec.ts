import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO, USER } from './fixtures/board'

// #3231: first-run guidance for an occasional user on a touch device. The tour's move clause matches the device,
// a refused add ends with a next step that stays inside the viewport, and a parent-capable card's tab strip fits
// at 320. Measures the element itself: the app shell hides page-level overflow, so scrollWidth cannot fail.

const WIDTHS = [390, 320, 768] as const
test.use({ hasTouch: true })

async function setUp(page: Page, board: Record<string, unknown> = {}, tour = true) {
  await routeAuth(page)
  const user = { ...USER, has_completed_tour: !tour }
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(user) }))
  await page.route('**/api/v1/auth/me/', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...user, has_completed_tour: true }) }))
  await routeBoard(page, { ...BOARD_FULL, current_user_role: 'member', ...board } as unknown as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/timeline\//, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, results: [] }) }))
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/children\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, visible: true, offset: 0, limit: 50, results: [] }) }))
}

async function toCardStep(page: Page) {
  const tooltip = page.getByTestId('tour-tooltip')
  const counter = tooltip.getByText(/^Step \d+ of \d+$/)
  for (let i = 0; i < 8; i++) {
    await expect(counter).toBeVisible()
    if (await page.getByRole('heading', { name: 'Open a card' }).isVisible()) return
    const before = await counter.textContent()
    await tooltip.getByRole('button', { name: 'Next' }).click()
    await expect(counter).not.toHaveText(before ?? '')
  }
  await expect(page.getByRole('heading', { name: 'Open a card' })).toBeVisible()
}

for (const width of WIDTHS) {
  test.describe(`first-run guidance at ${width}px (#3231)`, () => {
    test.use({ viewport: { width, height: 844 } })

    test('the tour move step matches the device', async ({ page }) => {
      await setUp(page)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await toCardStep(page)
      const tip = page.getByTestId('tour-tooltip')
      if (width < 768) {
        await expect(tip).toContainText('choose Move to…')
        await expect(tip).not.toContainText('drag')
      } else {
        await expect(tip).toContainText('press and hold it')
      }
    })

    test('a full soft-WIP column refuses an add with a next step that fits', async ({ page }) => {
      await setUp(page, {}, false)
      await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/cards/(\\?.*)?$`), (route) => {
        if (route.request().method() !== 'POST') return route.fallback()
        return route.fulfill({
          status: 409, contentType: 'application/json',
          body: JSON.stringify({ code: 'wip_limit_exceeded', column_name: COLUMN_TODO.name, current_count: 3, wip_limit: 3 }),
        })
      })
      await page.goto(`/boards/${BOARD_FULL.id}`)
      // Phones add through PhoneBoard (a labeled input); wider screens through the cell's composer.
      if (width < 768) {
        await page.getByRole('button', { name: /^\+?\s*Add card/ }).first().click()
        await page.getByLabel(/New card title/).fill('One more')
      } else {
        await page.getByRole('button', { name: /^Add card to / }).first().click()
        await page.getByPlaceholder('Card title…').fill('One more')
      }
      await page.getByRole('button', { name: 'Add card', exact: true }).click()
      const hint = page.getByText(`Move a card out of "${COLUMN_TODO.name}" first, or ask a board admin to raise the limit.`)
      await expect(hint).toBeVisible()
      const box = await hint.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
    })
  })
}

test.describe('parent-capable card at 320px (#3231)', () => {
  test.use({ viewport: { width: 320, height: 700 } })
  test('the Comments tab and composer stay inside the sheet', async ({ page }) => {
    const parent = { ...CARD, children_rollup: { visible: true, total: 12, done: 2, doing: 1, todo: 8, blocked: 1, last_moved_at: null } }
    await setUp(page, { cards_can_have_children: true, cards: [parent] }, false)
    await page.goto(`/boards/${BOARD_FULL.id}?card=${CARD.id}`)
    const dialog = page.getByTestId('card-detail-dialog')
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    const sheet = (await dialog.boundingBox())!
    const tab = (await page.getByRole('tab', { name: /Comments/ }).boundingBox())!
    expect(tab.x + tab.width).toBeLessThanOrEqual(sheet.x + sheet.width + 0.5)
    // The composer lives on the Comments tab, so open it before measuring.
    await page.getByRole('tab', { name: /Comments/ }).click()
    const composer = page.locator('[data-tour-step="comment-composer"]')
    await expect(composer).toBeVisible()
    const c = (await composer.boundingBox())!
    expect(c.x + c.width).toBeLessThanOrEqual(sheet.x + sheet.width + 0.5)
  })
})
