import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'

// #1456 — a swimlane's own field order: set from the keyboard in Board settings, read on the board,
// reset; and the lane's order reaching Edit swimlane from Children mode and the phone board. jsdom
// reports 0-sized rects, so a keyboard drop, touch sizes and overflow need a browser.

const FIELDS = ['Owner', 'Region', 'Budget', 'Renewal'].map((name, i) => ({
  id: i + 1, uid: `sfuid000000${i + 1}`, name, field_type: 'text', choices: [], position: i, show_on_row: false,
  is_admin_only: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null,
  choice_colors: {}, created_at: '2026-01-01T00:00:00Z', band_visibility: i < 1 ? 'band' : 'details',
}))
const LONG = 'Northwind Traders International Holdings and Subsidiaries'
const NORTH = { ...SWIMLANE, custom_field_values: [{ field_definition: 2, value: 'EMEA' }, { field_definition: 4, value: 'Q3' }] }
const SOUTH = { ...SWIMLANE, id: 9002, uid: 'laneuid09002', name: LONG, position: 1 }

interface Setup { perLane?: boolean; north?: number[]; south?: number[]; extra?: object }

/** Opens a two-lane board and records its writes: the board's flag and each lane's order. */
async function openBoard(page: Page, { perLane = false, north, south, extra = {} }: Setup = {}) {
  const board = {
    ...BOARD_FULL, ...extra, per_swimlane_field_order: perLane, swimlane_custom_field_definitions: FIELDS,
    swimlanes: [{ ...NORTH, custom_field_order: north ?? null }, { ...SOUTH, custom_field_order: south ?? null }],
  }
  const writes: unknown[] = []
  await routeAuth(page)
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/$`), (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    const data = route.request().postDataJSON() as object
    writes.push(data)
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...board, ...data }) })
  })
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/swimlanes/\\d+/$`), (route) => {
    const id = Number(route.request().url().match(/swimlanes\/(\d+)\/$/)![1])
    const data = route.request().postDataJSON() as object
    writes.push({ lane: id, ...data })
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...board.swimlanes.find((l) => l.id === id), ...data }) })
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
  return writes
}

const handles = (page: Page) => page.getByRole('button', { name: /^Drag to reorder / })
const listed = (page: Page) => handles(page).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')!.replace('Drag to reorder ', '')))
const toggle = (page: Page) => page.getByRole('switch', { name: 'Same for all swimlanes' })
const picker = (page: Page) => page.getByRole('combobox', { name: /, Field order for$/ })

test('an admin gives a lane its own order from the keyboard, sees it on the board, and resets it (#1456)', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  const writes = await openBoard(page)
  await page.keyboard.press('Control+,')
  await page.getByRole('tab', { name: /^Swimlane fields/ }).click()
  await toggle(page).click()
  await picker(page).click()
  await page.getByRole('option', { name: 'General' }).click()
  await expect(page.getByText('General uses the board order. Move a field to give this swimlane its own order.')).toBeVisible()

  const handle = page.getByRole('button', { name: 'Drag to reorder Renewal' })
  await handle.focus()
  await page.keyboard.press('Space')
  await expect(page.getByText('Field Renewal moved to position 4 of 4.')).toBeAttached()
  // dnd-kit drops an arrow pressed before its listener is ready, so this one press may repeat (#1739).
  await expect(async () => {
    await page.keyboard.press('ArrowUp')
    await expect(page.getByText('Field Renewal moved to position 3 of 4.')).toBeAttached({ timeout: 1_000 })
  }).toPass({ timeout: 15_000 })
  await page.keyboard.press('Space')
  await expect(page.getByText('Field Renewal dropped at position 3 of 4.')).toBeAttached()
  await expect(page.getByText('General has its own field order. Changes here apply only to this swimlane.')).toBeVisible()
  await expect(handle).toBeFocused()
  expect(await listed(page)).toEqual(['Owner', 'Region', 'Renewal', 'Budget'])
  expect(writes).toEqual([{ per_swimlane_field_order: true }, { lane: SWIMLANE.id, custom_field_order: [1, 2, 4, 3] }])

  // That lane's details follow it; the other lane keeps the board order.
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Show details for General/ }).click()
  await page.getByRole('button', { name: /^Show details for Northwind/ }).click()
  const details = page.getByTestId('swimlane-details')
  await expect(details.nth(0).locator('dt')).toHaveText([/Region/, /Renewal/, /Budget/])
  await expect(details.nth(0)).toContainText('3 in details · Own field order')
  await expect(details.nth(1).locator('dt')).toHaveText([/Region/, /Budget/, /Renewal/])
  await expect(details.nth(1)).not.toContainText('Own field order')

  // The lane menu opens the tab on that lane.
  await page.getByTestId('swimlane-band').first().hover()
  await page.getByRole('button', { name: 'Actions for swimlane "General"' }).click()
  await page.getByRole('menuitem', { name: 'Change field order…' }).click()
  await expect(picker(page)).toHaveText('General')
  await page.getByRole('button', { name: 'Reset to board order' }).click()
  const dialog = page.getByRole('dialog', { name: 'Reset General to the board order?' })
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Reset swimlane' }).click()
  await expect(page.getByTestId('swimlane-order-status')).toHaveText('General reset to the board order.')
  await expect(picker(page)).toBeFocused()
  expect(await listed(page)).toEqual(['Owner', 'Region', 'Budget', 'Renewal'])
  expect(writes.at(-1)).toEqual({ lane: SWIMLANE.id, custom_field_order: null })
})

test('turning Same for all swimlanes back on asks first, then resets every lane (#1456)', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  const writes = await openBoard(page, { perLane: true, north: [4, 3, 2, 1], south: [2, 1, 3, 4] })
  await page.keyboard.press('Control+,')
  await page.getByRole('tab', { name: /^Swimlane fields/ }).click()
  await toggle(page).click()
  const dialog = page.getByRole('dialog', { name: 'Reset 2 swimlanes to the board order?' })
  await expect(dialog.getByRole('listitem')).toHaveText(['General', LONG])
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(toggle(page)).toBeFocused()
  await expect(toggle(page)).not.toBeChecked()
  expect(writes).toEqual([])

  await toggle(page).click()
  await dialog.getByRole('button', { name: 'Reset 2 swimlanes' }).click()
  await expect(toggle(page)).toBeChecked()
  await expect(toggle(page)).toBeFocused()
  await expect(page.getByTestId('swimlane-order-status')).toHaveText('2 swimlanes reset to the board order.')
  expect(writes).toEqual([{ per_swimlane_field_order: false }])
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Show details for General/ }).click()
  await expect(page.getByTestId('swimlane-details').locator('dt')).toHaveText([/Region/, /Budget/, /Renewal/])
})

/** Edit swimlane lists its fields top to bottom in the lane's own order, Band fields included. */
async function expectEditOrder(page: Page, names: string[]) {
  const dialog = page.getByRole('dialog', { name: /Edit swimlane/i })
  await expect(dialog).toBeVisible()
  const tops: number[] = []
  for (const n of names) tops.push((await dialog.getByText(n, { exact: true }).first().boundingBox())!.y)
  expect([...new Set(tops)].sort((a, b) => a - b)).toEqual(tops)
}

test("Children mode opens Edit swimlane in the lane's own order (#1456)", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.route(/\/api\/v1\/boards\/\d+\/children-view\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      board_total: { in_progress: 0, total: 0, blocked: 0, hidden: 0, planned: 0 },
      lanes: [{ id: SWIMLANE.id, name: 'General', position: 0, parents: 1, child_boards: 0, total: 0, in_progress: 0, done: 0, doing: 0, todo: 0, blocked: 0, hidden: 0, folded: 0, planned: 0, planned_only: 0, last_moved_at: null }],
      rows: [], child_boards: [], next_cursor: null,
    }) }),
  )
  await openBoard(page, { perLane: true, north: [4, 3, 2, 1], extra: { cards_can_have_children: true } })
  await page.goto(`/boards/${BOARD_FULL.id}?show=children&lane=${SWIMLANE.id}`)
  await page.getByRole('button', { name: 'Actions for swimlane "General"' }).first().click()
  await page.getByRole('menuitem', { name: 'Edit swimlane…' }).click()
  await expectEditOrder(page, ['Renewal', 'Budget', 'Region', 'Owner'])
})

for (const width of [320, 390, 768]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`touch at ${width}px, ${colorScheme} (#1456)`, () => {
      test.use({ viewport: { width, height: 844 }, hasTouch: true, colorScheme })

      test('lane order controls are 44px and on screen, and a field drags by press and hold', async ({ page }) => {
        const writes = await openBoard(page, { perLane: true, north: [4, 3, 2, 1], south: [2, 1, 3, 4] })
        if (width < 640) {
          await page.getByRole('button', { name: `Lane actions for ${LONG}` }).click()
          await page.getByRole('button', { name: `Field order for ${LONG}` }).click()
        } else {
          await page.getByRole('button', { name: `Actions for swimlane "${LONG}"` }).click()
          await page.getByRole('menuitem', { name: 'Change field order…' }).click()
        }
        const settings = page.getByRole('dialog', { name: 'Board settings' })
        await expect(picker(page)).toHaveText(LONG)
        const reset = settings.getByRole('button', { name: 'Reset to board order' })
        const note = (await settings.getByTestId('swimlane-order-lane-note').boundingBox())!
        const boxes = {
          toggle: (await toggle(page).boundingBox())!, picker: (await picker(page).boundingBox())!,
          reset: (await reset.boundingBox())!, handle: (await handles(page).first().boundingBox())!,
        }
        for (const [name, box] of Object.entries(boxes)) {
          expect(box.height, name).toBeGreaterThanOrEqual(43.5)
          expect(box.x, name).toBeGreaterThanOrEqual(0)
          expect(box.x + box.width, name).toBeLessThanOrEqual(width)
        }
        if (width < 640) {
          expect(Math.abs(boxes.picker.width - note.width)).toBeLessThanOrEqual(1)
          expect(boxes.reset.width).toBeGreaterThan(note.width - 30)
        } else {
          expect(Math.round(boxes.picker.width)).toBe(288)
        }
        // No scroll box in the panel scrolls sideways, with the long lane name shown.
        const wide = await settings.evaluate((el) => Array.from(el.querySelectorAll('*')).filter((n) =>
          /auto|scroll/.test(getComputedStyle(n).overflowX) && n.scrollWidth > n.clientWidth + 1).map((n) => n.className))
        expect(wide).toEqual([])
        await expect(handles(page).first()).toHaveCSS('opacity', '1')
        await page.screenshot({ path: test.info().outputPath(`lane-${width}-${colorScheme}.png`) })

        // Press and hold the third row's handle, then move it up until it passes the second.
        const from = page.getByRole('button', { name: 'Drag to reorder Budget' })
        await from.evaluate((el) => el.scrollIntoView({ block: 'center' }))
        const a = (await from.boundingBox())!
        const y0 = a.y + a.height / 2
        const at = (y: number) => [{ x: a.x + a.width / 2, y, id: 1 }]
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(y0) })
        await expect(page.getByText('Field Budget moved to position 3 of 4.')).toBeAttached()
        const second = page.getByText('Field Budget moved to position 2 of 4.')
        for (let dy = 8; dy <= 200 && (await second.count()) === 0; dy += 8) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(y0 - dy) })
        await expect(second).toBeAttached()
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await expect.poll(() => writes.at(-1)).toEqual({ lane: SOUTH.id, custom_field_order: [2, 3, 1, 4] })

        await reset.click()
        const dialog = page.getByRole('dialog', { name: `Reset ${LONG} to the board order?` })
        for (const name of ['Cancel', 'Reset swimlane']) expect((await dialog.getByRole('button', { name }).boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
        const box = (await dialog.boundingBox())!
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
        await page.screenshot({ path: test.info().outputPath(`dialog-${width}-${colorScheme}.png`) })
      })
    })
  }
}

test.describe('phone board (#1456)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("lane details and Edit swimlane follow the lane's own order", async ({ page }) => {
    await openBoard(page, { perLane: true, north: [4, 3, 2, 1] })
    await page.getByRole('button', { name: /^Show \d+ more/ }).first().click()
    await expect(page.locator('dl').first().locator('dt')).toHaveText([/Renewal/, /Budget/, /Region/])
    await expect(page.getByText('3 in details · Own field order')).toBeVisible()
    await page.getByRole('button', { name: 'Lane actions for General' }).click()
    await page.getByRole('button', { name: 'Edit swimlane General' }).click()
    await expectEditOrder(page, ['Renewal', 'Budget', 'Region', 'Owner'])
  })
})
