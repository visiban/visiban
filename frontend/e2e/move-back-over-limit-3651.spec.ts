import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'

// #3651: a card goes back into the full column it was just moved out of, with Move back on the leave warning or by
// hand. The route answers as the server does: into the full column only for the way back of the move before it.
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
    const from = sent.length > 1 ? sent[sent.length - 2].column_id : COLUMN_TODO.id
    if (body.column_id === COLUMN_TODO.id && from !== COLUMN_DONE.id) {
      return route.fulfill({ status: 409, json: { code: 'wip_hard_blocked', detail: 'WIP limit enforced — move blocked.', column_name: COLUMN_TODO.name, current_count: 2, wip_limit: 1 } })
    }
    return route.fulfill({ json: {
      card: { ...card, column: body.column_id, position: body.column_id === COLUMN_TODO.id ? 1 : 0, version: (card.version ?? 0) + sent.length },
      movement: {
        id: 76 + sent.length, movement_type: 'move', notes: body.column_id === COLUMN_TODO.id ? 'Moved back' : '',
        from_column: from, from_swimlane: card.swimlane, to_column: body.column_id, to_swimlane: card.swimlane,
      },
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
  expect(sent[1]).toMatchObject({ column_id: COLUMN_TODO.id, position: 1, gates_passed: 0 })
}

const cell = (page: Page, columnId: number) => page.locator(`[data-board-cell][data-column-id="${columnId}"]`).first()

async function pickUpAndHover(page: Page, columnId: number) {
  const from = (await face(page, columnId === COLUMN_TODO.id ? COLUMN_DONE.id : COLUMN_TODO.id).boundingBox())!
  const to = (await cell(page, columnId).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 10, { steps: 3 })
  await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 10 })
}

test('a card dragged out of its full column can be dragged back, and the column is not marked as refusing it', async ({ page }) => {
  const sent = await openBoard(page)
  await pickUpAndHover(page, COLUMN_DONE.id)
  await page.mouse.up()
  await expect(face(page, COLUMN_DONE.id)).toBeVisible()
  await expect(page.getByTestId('gates-open-warning')).toBeVisible()
  await pickUpAndHover(page, COLUMN_TODO.id)
  await expect(page.getByTestId('cell-drop-placeholder')).toBeVisible()
  await expect(page.getByTestId('cell-drop-blocked')).toHaveCount(0)
  await page.mouse.up()
  await expect(face(page, COLUMN_TODO.id)).toBeVisible()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1]).toMatchObject({ column_id: COLUMN_TODO.id })
  await expect(page.getByText('WIP limit reached')).toHaveCount(0)
})

test('the card menu moves the card back to its full column, which it does not mark', async ({ page }) => {
  const sent = await openBoard(page)
  const pick = async (from: number, name: string) => {
    await face(page, from).focus()
    await page.keyboard.press('v')
    const item = page.getByRole('menu', { name: /Move/ }).getByRole('menuitem', { name: new RegExp(`^${name}`) }).first()
    await expect(item.getByTestId('move-refusal')).toHaveCount(0)
    await item.click()
  }
  await pick(COLUMN_TODO.id, COLUMN_DONE.name)
  await expect(face(page, COLUMN_DONE.id)).toBeVisible()
  await pick(COLUMN_DONE.id, COLUMN_TODO.name)
  await expect(face(page, COLUMN_TODO.id)).toBeVisible()
  expect(sent.map((b) => b.column_id)).toEqual([COLUMN_DONE.id, COLUMN_TODO.id])
})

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
