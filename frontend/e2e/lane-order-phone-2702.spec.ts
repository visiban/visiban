import { test, expect, type Page } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #2702 — Lane order on a phone: a bottom sheet with Move up / Move down.
// Measures the view box (window.innerWidth), not page scrollWidth.
test.use({ viewport: { width: 390, height: 700 }, hasTouch: true })

const lane = (id: number, name: string) => ({ ...SWIMLANE, id, uid: `swim00000${id}x`, name, position: id })
const LANES = [lane(1, 'Acme'), lane(2, 'Globex'), lane(3, 'Initech')]
const BOARD = { ...BOARD_FULL, swimlanes: LANES }

async function setup(page: Page) {
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  const posts: number[][] = []
  await page.route(`**/api/v1/boards/${BOARD.id}/swimlanes/reorder/`, async (route) => {
    const order = route.request().postDataJSON().order as number[]
    posts.push(order)
    await route.fulfill({ json: order.map((id, position) => ({ ...LANES.find((l) => l.id === id)!, position })) })
  })
  await page.goto(`/boards/${BOARD.id}`)
  return posts
}

test.describe('lane order on a phone (#2702)', () => {
  test('opens as a sheet, moves lanes without dragging, keeps 44px targets and returns focus', async ({ page }) => {
    const posts = await setup(page)
    const control = page.getByRole('button', { name: /^Lanes: Board order/ })
    const viewWidth = await page.evaluate(() => window.innerWidth)
    expect(viewWidth).toBe(390)
    const box = await control.boundingBox()
    expect(box!.height).toBeGreaterThanOrEqual(43.5)
    expect(box!.width).toBeGreaterThan(viewWidth - 40) // full-width row

    await control.click()
    const sheet = page.getByRole('dialog', { name: 'Lane order' })
    await expect(sheet).toHaveAttribute('data-variant', 'sheet')
    const sheetBox = await sheet.boundingBox()
    expect(sheetBox!.x).toBeGreaterThanOrEqual(0)
    expect(sheetBox!.x + sheetBox!.width).toBeLessThanOrEqual(viewWidth + 0.5)

    await sheet.getByRole('button', { name: 'Reorder lanes' }).click()
    await expect(sheet.getByText('This is the board order. Moving a lane changes it for')).toBeVisible()
    const buttons = sheet.locator('[data-move], button:has-text("Back to lane order"), button:has-text("Undo"), button:has-text("Done")')
    for (const b of await buttons.all()) {
      const r = await b.boundingBox()
      expect(r!.height, await b.innerText()).toBeGreaterThanOrEqual(43.5)
      expect(r!.width).toBeGreaterThanOrEqual(43.5)
    }

    const up = sheet.getByRole('button', { name: 'Move Initech up' })
    await up.click()
    await expect.poll(() => posts.at(-1)).toEqual([1, 3, 2])
    await expect(up).toBeFocused()
    // The phone board lists one lane at a time, so the sheet's own list is where the new order shows.
    await expect.poll(() => sheet.getByRole('list', { name: 'Lanes in board order' }).locator('li > span').allInnerTexts()).toEqual(['Acme', 'Initech', 'Globex'])
    await expect(sheet.getByRole('button', { name: 'Move Acme up, already first' })).toHaveAttribute('aria-disabled', 'true')

    await sheet.getByRole('button', { name: 'Move Initech down' }).click()
    await expect.poll(() => posts.at(-1)).toEqual([1, 2, 3])

    await sheet.getByRole('button', { name: 'Done' }).click()
    await expect(sheet).toBeHidden()
    await expect(control).toBeFocused()
  })

  test('closes from the scrim and returns focus', async ({ page }) => {
    await setup(page)
    const control = page.getByRole('button', { name: /^Lanes: Board order/ })
    await control.click()
    await expect(page.getByRole('dialog', { name: 'Lane order' })).toBeVisible()
    await page.mouse.click(195, 40) // the scrim above the sheet
    await expect(page.getByRole('dialog', { name: 'Lane order' })).toBeHidden()
    await expect(control).toBeFocused()
  })

  test('keeps Done reachable on a short viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 360 })
    await setup(page)
    await page.getByRole('button', { name: /^Lanes: Board order/ }).click()
    const done = page.getByRole('dialog', { name: 'Lane order' }).getByRole('button', { name: 'Done' })
    const r = await done.boundingBox()
    expect(r!.y + r!.height).toBeLessThanOrEqual(360 + 0.5)
  })
})
