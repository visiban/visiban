import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM, CARD, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'

// #970 / #262: create a first board with example cards, see them dashed, clear them in one click, get the empty hint.

const TEMPLATE = {
  id: '1', name: 'Simple Kanban', slug: 'simple_kanban', description: 'General task tracking', icon: 'columns', lane_label: 'Team',
  lane_placeholder: 'e.g. Engineering', columns_json: [{ name: 'To Do', color: '#3B82F6', position: 0 }], sort_order: 40,
}
const EXAMPLES = [
  { ...CARD, id: 71, uid: 'exuid0000001', title: 'Move this card', column: COLUMN_TODO.id },
  { ...CARD, id: 72, uid: 'exuid0000002', title: 'Archive this card', column: COLUMN_DONE.id },
]
const WITH_EXAMPLES = { ...BOARD_FULL, cards: EXAMPLES, example_card_uids: EXAMPLES.map((c) => c.uid) } as unknown as typeof BOARD_FULL

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function setUp(page: Page) {
  const sent: { create?: Record<string, unknown>; clears: number } = { clears: 0 }
  await routeAuth(page)
  await routeBoard(page, WITH_EXAMPLES)
  await page.route('**/api/v1/boards/templates/', (route) => route.fulfill(json([TEMPLATE])))
  await page.route(/\/api\/v1\/boards\/(\?.*)?$/, (route) => {
    if (route.request().method() !== 'POST') return route.fulfill(json({ count: 0, next: null, previous: null, results: [] }))
    sent.create = route.request().postDataJSON() as Record<string, unknown>
    return route.fulfill(json({ ...BOARD_LIST_ITEM, id: BOARD_FULL.id }, 201))
  })
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
    route.fulfill(json(sent.clears > 0 ? { ...WITH_EXAMPLES, cards: [], example_card_uids: null } : WITH_EXAMPLES)))
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/clear-example-cards/`, (route) => {
    sent.clears += 1
    return route.fulfill(json({ deleted_card_uids: EXAMPLES.map((c) => c.uid), kept_card_uids: [] }))
  })
  return sent
}

for (const { name, width, height, touch } of [
  { name: 'desktop', width: 1440, height: 900, touch: false },
  { name: 'phone', width: 390, height: 844, touch: true },
  { name: 'narrow phone', width: 320, height: 640, touch: true },
] as const) {
  test.describe(`example cards on a ${name} (#970)`, () => {
    test.use({ viewport: { width, height }, hasTouch: touch })

    test('create, see the examples, clear them, get the empty-board hint', async ({ page }) => {
      const sent = await setUp(page)
      await page.goto('/')
      await page.getByRole('button', { name: 'Create a board' }).click()
      const dialog = page.getByRole('dialog', { name: 'New Board' })
      const box = dialog.getByRole('checkbox', { name: 'Add three example cards' })
      await expect(box).toBeChecked()
      await expect(dialog.getByText('Example cards need a swimlane.')).toBeVisible()
      await dialog.getByPlaceholder(/Q3 Pipeline/).fill('My first board')
      await dialog.getByRole('button', { name: 'Create Board' }).click()

      const card = page.locator('[data-card-id="71"]')
      await expect(card).toBeVisible({ timeout: 10_000 })
      expect(sent.create).toMatchObject({ name: 'My first board', template: 'simple_kanban', example_cards: true })
      await expect(card).toHaveCSS('border-top-style', 'dashed')
      await expect(card).toHaveAccessibleName(/^Example card\. /)
      await expect(page.getByTestId('board-empty-state')).toHaveCount(0)

      const strip = page.getByTestId('example-cards-strip')
      const clear = strip.getByRole('button', { name: 'Clear examples' })
      await expect(strip).toContainText('Dashed cards are examples.')
      const stripBox = (await strip.boundingBox())!
      const clearBox = (await clear.boundingBox())!
      expect(clearBox.x).toBeGreaterThanOrEqual(stripBox.x)
      expect(clearBox.x + clearBox.width).toBeLessThanOrEqual(width)
      if (touch) expect(clearBox.height).toBeGreaterThanOrEqual(43.5)

      await clear.click()
      await expect(page.getByTestId('toast-region').getByText('Example cards cleared.')).toBeVisible()
      await expect(page.getByTestId('board-empty-state')).toContainText('No cards yet')
      await expect(strip).toHaveCount(0)
      await expect(page.locator('[data-card-id]')).toHaveCount(0)
      await expect(page.locator('[data-board-scroll]')).toBeFocused()

      await page.reload()
      await expect(page.getByTestId('board-empty-state')).toBeVisible({ timeout: 10_000 })
      await expect(strip).toHaveCount(0)
      expect(sent.clears).toBe(1)
    })
  })
}
