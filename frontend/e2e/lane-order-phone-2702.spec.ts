import { test, expect, type Page } from './fixtures/test'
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

const PRIORITY = {
  id: 7, uid: 'slf0000007x', name: 'Priority', field_type: 'dropdown', choices: ['Critical', 'High', 'Low'], position: 0,
  show_on_row: true, is_admin_only: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
  number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}
// A second field no lane has a value for, so sorting by it raises the "No lane has a ... yet" notice.
const REGION = { ...PRIORITY, id: 8, uid: 'slf0000008x', name: 'Region', field_type: 'text', choices: [], position: 1 }
const FIELD_LANES = LANES.map((l, i) => ({ ...l, custom_field_values: [{ field_definition: PRIORITY.id, value: ['Low', 'High', 'Critical'][i] }] }))
const FIELD_BOARD = { ...BOARD, swimlanes: FIELD_LANES, swimlane_custom_field_definitions: [PRIORITY, REGION] }

async function setupFields(page: Page, query: string) {
  await routeAuth(page)
  await routeBoard(page, FIELD_BOARD as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD.id}?${query}`)
}

// #3124: on a phone the lane order is "Sort lanes by" inside the Lanes sheet (the toolbar's labeled Lanes button,
// #3126), not a row of its own. Opens the sheet and returns the sort control.
async function openSortControl(page: Page, name: RegExp) {
  await page.getByRole('navigation', { name: 'Board toolbar' }).getByRole('button', { name: /^Lanes\b/ }).click()
  const control = page.getByRole('button', { name })
  await expect(control).toBeVisible()
  return control
}

// The board itself, under the sheet: it used to stay in board order whatever the sort said (#2705).
const phoneLanes = (page: Page) =>
  page.getByTestId('phone-lane').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))

for (const width of [390, 320]) {
  test(`the lanes on a ${width}px board follow the sort, and moving one is offered only in board order (#2705)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await setupFields(page, 'lsort=f%3A7')
    await expect(page.getByTestId('phone-lane')).toHaveCount(3, { timeout: 15_000 })
    // Priority, Critical first; the board order is Acme, Globex, Initech.
    await expect.poll(() => phoneLanes(page)).toEqual(['Initech', 'Globex', 'Acme'])
    await page.getByRole('button', { name: 'Lane actions for Globex' }).click()
    await expect(page.getByRole('button', { name: 'Edit swimlane Globex' })).toBeVisible()
    await expect(page.getByTestId('phone-lane-earlier')).toHaveCount(0)
    await expect(page.getByTestId('phone-lane-later')).toHaveCount(0)

    await setupFields(page, 'view=board')
    await expect.poll(() => phoneLanes(page)).toEqual(['Acme', 'Globex', 'Initech'])
    await page.getByRole('button', { name: 'Lane actions for Globex' }).click()
    await expect(page.getByRole('button', { name: 'Move swimlane Globex earlier' })).toBeVisible()
  })
}

test.describe('lane order on a phone (#2702)', () => {
  test('keeps focus on the pressed Move down button, even at the edge', async ({ page }) => {
    await setup(page)
    await (await openSortControl(page, /^Sort lanes by: Board order/)).click()
    const sheet = page.getByRole('dialog', { name: 'Lane order' })
    await sheet.getByRole('button', { name: 'Reorder lanes' }).click()
    await sheet.getByRole('button', { name: 'Move Acme down' }).click()
    await expect(sheet.getByRole('button', { name: 'Move Acme down' })).toBeFocused()
    await sheet.getByRole('button', { name: 'Move Acme down' }).click()
    const edge = sheet.getByRole('button', { name: 'Move Acme down' })
    await expect(edge).toHaveAttribute('aria-disabled', 'true')
    await expect(edge).toBeFocused()
  })

  test('Close returns focus to the Lanes control', async ({ page }) => {
    await setup(page)
    const control = await openSortControl(page, /^Sort lanes by: Board order/)
    await control.click()
    await page.getByRole('dialog', { name: 'Lane order' }).getByRole('button', { name: 'Close' }).click()
    await expect(page.getByRole('dialog', { name: 'Lane order' })).toBeHidden()
    await expect(control).toBeFocused()
  })

  test('every sort-mode control in the sheet is at least 44px at 390px', async ({ page }) => {
    await setupFields(page, 'lsort=f%3A7')
    await (await openSortControl(page, /^Sort lanes by: Sorted by Priority/)).click()
    const sheet = page.getByRole('dialog', { name: 'Lane order' })
    await expect(sheet).toBeVisible()
    const select = sheet.locator('select[data-sort-field-select]')
    await expect(select).toBeVisible()
    await expect(sheet.getByRole('radio', { name: /Board order/ })).toBeHidden() // the radio list is sm and up only
    const targets = [
      select,
      ...(await sheet.locator('label:visible:has(input[type=radio])').all()),
      sheet.getByRole('button', { name: /Pin a lane/ }).first(),
      sheet.getByRole('button', { name: 'Reorder lanes' }),
      sheet.getByRole('button', { name: 'Close' }),
      sheet.getByRole('button', { name: 'Done' }),
      page.getByRole('button', { name: 'Clear sort' }),
    ]
    for (const t of targets) {
      const r = await t.boundingBox()
      expect(r, String(t)).not.toBeNull()
      expect(r!.height, String(t)).toBeGreaterThanOrEqual(43.5)
    }
    // The native select applies the same sort as the desktop list.
    await select.selectOption('__board__')
    await expect(page).not.toHaveURL(/lsort/)
  })

  // #3124: in the Lanes menu the status lines and their "N more" button render under the toolbar (statusHost).
  test('shows at most one status line above the first lane with a sort on and a lane hidden by lane filters; "N more" opens the rest', async ({ page }) => {
    const rules = [{ f: PRIORITY.id, o: 'is', v: 'Low' }]
    await setupFields(page, `lsort=f%3A8&f_lanes=${encodeURIComponent(`1.${JSON.stringify(rules)}`)}`)
    // #3124: the sort's status lines stay under the toolbar while the Lanes menu that holds the control is closed.
    await expect(page.getByRole('navigation', { name: 'Board toolbar' }).getByRole('button', { name: /^Lanes \(only you\)/ })).toBeVisible()
    const visibleLines = () => page.locator('[data-status-line]').evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.height > 2 && r.width > 2 }).length)
    await expect.poll(visibleLines).toBe(1)
    const more = page.getByRole('button', { name: /more status message/ })
    await expect(more).toBeVisible()
    await more.click()
    await expect.poll(visibleLines).toBe(2)
    await page.getByRole('button', { name: /^Show less/ }).click()
    await expect.poll(visibleLines).toBe(1)
  })

  test('opens as a sheet, moves lanes without dragging, keeps 44px targets and returns focus', async ({ page }) => {
    const posts = await setup(page)
    const control = await openSortControl(page, /^Sort lanes by: Board order/)
    const viewWidth = await page.evaluate(() => window.innerWidth)
    expect(viewWidth).toBe(390)
    const box = await control.boundingBox()
    expect(box!.height).toBeGreaterThanOrEqual(43.5)
    // #3124: the control spans the Lanes sheet's width (the old Lanes row beside Go to lane is gone).
    expect(box!.width).toBeGreaterThanOrEqual(300)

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
    await expect(sheet.getByRole('button', { name: 'Move Acme up' })).toHaveAttribute('aria-disabled', 'true')

    await sheet.getByRole('button', { name: 'Move Initech down' }).click()
    await expect.poll(() => posts.at(-1)).toEqual([1, 2, 3])

    await sheet.getByRole('button', { name: 'Done' }).click()
    await expect(sheet).toBeHidden()
    await expect(control).toBeFocused()
  })

  test('closes from the scrim and returns focus', async ({ page }) => {
    await setup(page)
    const control = await openSortControl(page, /^Sort lanes by: Board order/)
    await control.click()
    await expect(page.getByRole('dialog', { name: 'Lane order' })).toBeVisible()
    await page.mouse.click(195, 40) // the scrim above the sheet
    await expect(page.getByRole('dialog', { name: 'Lane order' })).toBeHidden()
    await expect(control).toBeFocused()
  })

  test('keeps Done reachable on a short viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 360 })
    await setup(page)
    await (await openSortControl(page, /^Sort lanes by: Board order/)).click()
    const done = page.getByRole('dialog', { name: 'Lane order' }).getByRole('button', { name: 'Done' })
    const r = await done.boundingBox()
    expect(r!.y + r!.height).toBeLessThanOrEqual(360 + 0.5)
  })
})
