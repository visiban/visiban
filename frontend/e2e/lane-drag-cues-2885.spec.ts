import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #2885: dragging a lane with the pointer draws a labeled drop line where it will land and a dashed
// "Was Nth" outline at the slot it left. Rows stay fixed (no shifting) so both stay true.
const lane = (id: number, name: string) => ({ ...SWIMLANE, id, uid: `swim00000${id}x`, name, position: id, custom_field_values: [] })
const LANES = [lane(1, 'Acme'), lane(2, 'Globex'), lane(3, 'Initech')]
const BOARD = { ...BOARD_FULL, swimlanes: LANES }
const byIds = (ids: number[]) => ids.map((id, position) => ({ ...LANES.find((l) => l.id === id)!, position }))

async function open(page: Page) {
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  const bodies: unknown[] = []
  await page.route(`**/api/v1/boards/${BOARD.id}/swimlanes/reorder/`, async (route) => {
    const body = route.request().postDataJSON() as { order: number[] }
    bodies.push(body)
    await route.fulfill({ json: byIds(body.order) })
  })
  await page.goto(`/boards/${BOARD.id}`)
  await expect(page.getByRole('button', { name: 'Reorder Initech' })).toBeVisible()
  return bodies
}

async function center(page: Page, name: string) {
  const box = (await page.getByRole('button', { name }).boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

test.describe('lane drag cues (#2885)', () => {
  test('drag down: labeled drop line at the slot, Was 1st outline on the source, both gone after the drop', async ({ page }) => {
    const bodies = await open(page)
    const from = await center(page, 'Reorder Acme')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y + 40, { steps: 5 })
    // The outline is there from pickup; no line until the pointer is over another lane.
    await expect(page.getByTestId('lane-old-slot')).toContainText('Was 1st')
    await expect(page.getByTestId('lane-drop-line')).toHaveCount(0)
    // Lanes have collapsed to their bands: aim at Initech's handle.
    const to = await center(page, 'Reorder Initech')
    await page.mouse.move(to.x, to.y, { steps: 8 })
    await expect(page.getByTestId('lane-drop-line')).toHaveCount(1)
    await expect(page.getByTestId('lane-drop-label')).toHaveText('Drop here: 3rd of 3')
    await page.mouse.up()
    await expect(page.getByTestId('lane-drop-line')).toHaveCount(0)
    await expect(page.getByTestId('lane-old-slot')).toHaveCount(0)
    await expect.poll(() => bodies.map((b) => (b as { order: number[] }).order)).toEqual([[2, 3, 1]])
  })

  test('Escape clears the line and the outline and saves nothing', async ({ page }) => {
    const bodies = await open(page)
    const from = await center(page, 'Reorder Initech')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y - 40, { steps: 5 })
    await expect(page.getByTestId('lane-old-slot')).toContainText('Was 3rd')
    const to = await center(page, 'Reorder Acme')
    await page.mouse.move(to.x, to.y, { steps: 8 })
    await expect(page.getByTestId('lane-drop-label')).toHaveText('Drop here: 1st of 3')
    // The first slot sits right under the sticky column header (z-25): the label must not poke up under it.
    const labelBox = (await page.getByTestId('lane-drop-label').boundingBox())!
    const headerBottom = await page.evaluate(() => document.querySelector('[class*="sticky"][class*="z-[25]"]')!.getBoundingClientRect().bottom)
    expect(labelBox.y).toBeGreaterThanOrEqual(headerBottom - 0.5)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('lane-drop-line')).toHaveCount(0)
    await expect(page.getByTestId('lane-old-slot')).toHaveCount(0)
    await page.mouse.up()
    expect(bodies).toEqual([])
  })
})
