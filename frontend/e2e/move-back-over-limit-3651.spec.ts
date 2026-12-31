import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'

// #3651: Move back on the leave warning works when the previous column is over its limit. The route answers as the
// server does: into the full column only for the move that names the movement it takes back.
const MOVEMENT_ID = 77
const SUBS = [{ id: 1, uid: 'sub000001', name: 'Doing', position: 0 }, { id: 2, uid: 'sub000002', name: 'Ready', position: 1 }]
const BOARD = {
  ...BOARD_FULL,
  enforce_wip_hard: true,
  columns: [{ ...COLUMN_TODO, wip_limit: 1, sub_columns: SUBS }, COLUMN_DONE],
  cards: [0, 1, 2].map((i) => ({
    ...CARD, id: 700 + i, uid: `moveback00${i}`, title: `Card ${i}`, column: COLUMN_TODO.id, position: i, gates_passed: 0,
  })),
} as unknown as typeof BOARD_FULL
const card = BOARD.cards[1]

const face = (page: Page, columnId: number) =>
  page.locator(`[data-board-cell][data-column-id="${columnId}"] [data-card-id="${card.id}"]`)

async function openBoard(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await routeAuth(page)
  await routeBoard(page, BOARD)
  const sent: Record<string, unknown>[] = []
  await page.route(`**/api/v1/boards/${BOARD.id}/cards/${card.id}/move/`, (route) => {
    const body = route.request().postDataJSON()
    sent.push(body)
    if (body.column_id === COLUMN_TODO.id && body.reverses_movement !== MOVEMENT_ID) {
      return route.fulfill({ status: 409, json: { code: 'wip_hard_blocked', detail: 'WIP limit enforced — move blocked.', column_name: COLUMN_TODO.name, current_count: 2, wip_limit: 1 } })
    }
    return route.fulfill({ json: {
      card: { ...card, column: body.column_id, position: body.column_id === COLUMN_TODO.id ? 1 : 0, version: (card.version ?? 0) + sent.length },
      movement: { id: MOVEMENT_ID + sent.length - 1 },
    } })
  })
  await page.goto(`/boards/${BOARD.id}`)
  await expect(face(page, COLUMN_TODO.id)).toBeVisible({ timeout: 10_000 })
  return sent
}

async function moveBack(page: Page, sent: Record<string, unknown>[]) {
  await expect(page.getByTestId('gates-open-warning')).toContainText(`Left ${COLUMN_TODO.name} in Doing, before Ready`)
  await expect(face(page, COLUMN_DONE.id)).toBeVisible()
  await page.getByRole('button', { name: 'Move back' }).click()
  await expect(face(page, COLUMN_TODO.id)).toBeVisible()
  await expect(page.getByText(`Moved back to ${COLUMN_TODO.name}: Doing.`).first()).toBeVisible()
  expect(sent).toHaveLength(2)
  expect(sent[0]).not.toHaveProperty('reverses_movement')
  expect(sent[1]).toMatchObject({ column_id: COLUMN_TODO.id, position: 1, gates_passed: 0, reverses_movement: MOVEMENT_ID })
}

test('Move back after the card menu returns the card to its full column', async ({ page }) => {
  const sent = await openBoard(page)
  await face(page, COLUMN_TODO.id).focus()
  await page.keyboard.press('v')
  await page.getByRole('menu', { name: /Move/ }).getByRole('menuitem', { name: new RegExp(`^${COLUMN_DONE.name}`) }).click()
  await moveBack(page, sent)
})

test('Move back after Move in the card peek returns the card to its full column', async ({ page }) => {
  const sent = await openBoard(page)
  await page.evaluate((id) => {
    window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [id], action: 'summary' } }))
  }, card.id)
  await page.getByTestId('card-summary').getByRole('button', { name: /^Move to/ }).click()
  const form = page.getByTestId('card-summary-move-form')
  await form.getByRole('combobox', { name: /, Column$/ }).click()
  await page.getByRole('option', { name: new RegExp(`^${COLUMN_DONE.name}`) }).click()
  await form.getByRole('button', { name: 'Move card' }).click()
  await moveBack(page, sent)
})
