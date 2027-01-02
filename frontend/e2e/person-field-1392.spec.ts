import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #1392 — the person picker on a 320px touch screen with a long roster. Vitest
// covers selection and naming; this pins what only a real layout can show.

test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true })

const LONG_NAME = 'Alexandria Bartholomew Featherstonehaugh-Worthington the Third'
const field = {
  id: 920, uid: 'cfuid0000920', name: 'AE', field_type: 'person', choices: [], position: 0, show_on_card: true,
  is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {},
  threshold_direction: '', threshold_warn: null, threshold_alert: null,
  threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null,
  created_at: '2026-01-01T00:00:00Z',
}
const members = Array.from({ length: 24 }, (_, i) => ({
  id: 500 + i, role: 'member', is_active: true, joined_at: '2026-01-01T00:00:00Z',
  user: { id: 500 + i, username: `person${i}`, display_name: i === 0 ? LONG_NAME : `Person ${String(i).padStart(2, '0')}`, avatar_url: null },
}))

test('picks a person at 320px: rows are touch sized and nothing leaves the viewport', async ({ page }) => {
  const card = { ...CARD, custom_field_values: [{ field_definition: field.id, value: '500' }] }
  await routeAuth(page)
  await routeBoard(page, {
    ...BOARD_FULL, members: [...BOARD_FULL.members, ...members], cards: [card], custom_field_definitions: [field],
  } as unknown as typeof BOARD_FULL)
  await page.route(`**/boards/${BOARD_FULL.id}/cards/${card.id}/`, (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    const body = route.request().postDataJSON()
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...card, ...body }) })
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await page.getByText(CARD.title).first().tap()

  const trigger = page.getByRole('button', { name: `${LONG_NAME}, AE` })
  await trigger.scrollIntoViewIfNeeded()
  const box = (await trigger.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(320)
  expect(box.height).toBeGreaterThanOrEqual(44)
  await trigger.tap()

  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  // No keyboard on touch: the search box is there but not focused.
  await expect(page.getByRole('searchbox', { name: 'Search people for AE' })).not.toBeFocused()
  const menuBox = (await menu.boundingBox())!
  expect(menuBox.x).toBeGreaterThanOrEqual(0)
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(320)
  expect(menuBox.y).toBeGreaterThanOrEqual(0)
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(640)
  for (const row of [menu.getByRole('menuitemradio').first(), menu.getByRole('menuitem', { name: 'Clear' })]) {
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }

  const last = menu.getByRole('menuitemradio', { name: /Person 23/ })
  await last.scrollIntoViewIfNeeded()
  await last.tap()
  await expect(page.getByRole('button', { name: 'Person 23, AE' })).toBeVisible()
})

// The same spec's file-level `test.use` sets a touch phone; the widths below cover a small phone, a
// larger one and a tablet.
for (const [width, height] of [[320, 640], [390, 844], [768, 1024]] as const) {
  test(`filters cards to Me at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    const mine = { ...CARD, custom_field_values: [{ field_definition: field.id, value: '1' }] }
    const theirs = { ...CARD, id: CARD.id + 1000, uid: 'cardother001', title: 'Someone else owns this', custom_field_values: [{ field_definition: field.id, value: '500' }] }
    const me = { id: 499, role: 'member', is_active: true, joined_at: '2026-01-01T00:00:00Z', user: { id: 1, username: 'testuser', display_name: 'Test User', avatar_url: null } }
    await routeAuth(page)
    await routeBoard(page, {
      ...BOARD_FULL, members: [me, ...members], cards: [mine, theirs], custom_field_definitions: [field],
    } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(theirs.title)).toBeVisible()

    await page.getByRole('button', { name: /^Filters/ }).first().tap()
    const panel = page.getByTestId('filter-panel')
    await panel.getByRole('button', { name: /^Advanced/ }).tap()
    await panel.getByRole('button', { name: /^AE/ }).tap()
    const group = panel.getByRole('group', { name: 'AE', exact: true })
    const meRow = group.locator('label', { hasText: /^Me/ })
    await meRow.scrollIntoViewIfNeeded()
    const box = (await meRow.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    await group.getByRole('checkbox', { name: 'Me', exact: true }).check()

    await expect(page.getByText(theirs.title)).toBeHidden()
    await expect(page.getByText(CARD.title).first()).toBeVisible()
  })
}

// The picker's menu is portaled to document.body, and the summary closes on a press outside it.
test.describe('from the card summary', () => {
  test.use({ viewport: { width: 1280, height: 720 }, hasTouch: false, isMobile: false })

  test('picks a person and saves, with the summary open until then', async ({ page }) => {
    const card = { ...CARD, custom_field_values: [{ field_definition: field.id, value: '500' }] }
    await routeAuth(page)
    await routeBoard(page, {
      ...BOARD_FULL, members: [...BOARD_FULL.members, ...members], cards: [card], custom_field_definitions: [field],
    } as unknown as typeof BOARD_FULL)
    const saved: unknown[] = []
    await page.route(`**/boards/${BOARD_FULL.id}/cards/${card.id}/`, (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      const body = route.request().postDataJSON()
      saved.push(body)
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...card, ...body }) })
    })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.locator(`[data-card-id="${card.id}"]`).click({ modifiers: ['Shift'] })
    const summary = page.getByTestId('card-summary')
    await summary.getByRole('button', { name: `AE: ${LONG_NAME}, edit` }).click()
    await page.getByRole('button', { name: `${LONG_NAME}, AE` }).click()

    // Scrolling the long list must not dismiss the editor.
    const menu = page.getByRole('menu')
    await menu.getByRole('menuitemradio').first().hover()
    await page.mouse.wheel(0, 2000)
    const last = menu.getByRole('menuitemradio', { name: /Person 23/ })
    await expect(last).toBeInViewport()
    await expect(page.getByTestId('custom-field-quick-edit-popover')).toBeVisible()
    await last.click()
    await expect(summary).toBeVisible()
    expect(saved).toEqual([])

    await page.getByTestId('quick-edit-save').click()
    await expect(summary.getByRole('button', { name: 'AE: Person 23, edit' })).toBeVisible()
    await expect(summary).toBeVisible()
    expect(saved).toEqual([{ custom_field_values: [{ field_definition: field.id, value: '523' }] }])
  })
})
