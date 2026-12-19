// #3256 — the safe-area insets while the soft keyboard is up, on the two phone sheets that are sized from the visual
// viewport and so sit on the keyboard: the Filters sheet and the parent picker. Chromium has no notch and no soft
// keyboard, so both are emulated: CDP's Emulation.setSafeAreaInsetsOverride sets env(safe-area-inset-*) (as in
// safe-area-insets-3217.spec.ts), and the keyboard is a visualViewport shorter than the layout viewport, which is all
// the app reads (useKeyboardUp, getVisibleViewport). The insets stay set while the keyboard is up: that is the worst
// case (iOS keeps reporting the home-indicator inset with the keyboard open), and what a real OS reports there is
// not something this emulation can show.
//
// Top: the status bar is not hidden by the keyboard, and the sheet's top is the visible viewport's top, which is the
// screen's top, so the header keeps exactly the top inset. Bottom: the sheet's bottom is the keyboard's top, not the
// home indicator, so its footer drops the inset and keeps only its own floor.
import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

const TOP = 47 // a notched phone's status-bar inset
const BOTTOM = 34 // the home-indicator inset
const W = 390
const H = 844
const KEYBOARD_VV = 420 // visible height with a 424px keyboard up

async function emulateNotch(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: TOP, left: 0, bottom: BOTTOM, right: 0 } })
}
const pad = (page: Page, testId: string, side: 'Top' | 'Bottom') =>
  page.getByTestId(testId).evaluate((n, s) => parseFloat(getComputedStyle(n)[`padding${s}` as 'paddingTop']), side)

async function keyboard(page: Page, visibleHeight: number | null) {
  await page.evaluate((h) => {
    const vv = window.visualViewport!
    if (h === null) delete (vv as unknown as Record<string, unknown>).height
    else Object.defineProperty(vv, 'height', { configurable: true, get: () => h })
    vv.dispatchEvent(new Event('resize'))
  }, visibleHeight)
}

test.describe('safe-area insets with the soft keyboard up (#3256)', () => {
  // useKeyboardUp counts a short visual viewport as the keyboard only on a coarse pointer.
  test.use({ viewport: { width: W, height: H }, hasTouch: true })

  test.beforeEach(async ({ page }) => {
    await emulateNotch(page)
    await routeAuth(page)
  })

  test('the Filters sheet keeps the top inset and drops the bottom inset while it sits on the keyboard', async ({ page }) => {
    await routeBoard(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.getByTestId('board-controls').getByRole('button', { name: /^Filters/ }).click()
    const sheet = page.getByTestId('filter-panel')
    await expect(page.getByTestId('filter-panel-header')).toBeVisible()

    // Keyboard down: the footer sits on the home indicator and pads it.
    expect(await pad(page, 'filter-panel-header', 'Top')).toBe(TOP)
    expect(await pad(page, 'filter-panel-footer', 'Bottom')).toBe(BOTTOM)

    await keyboard(page, KEYBOARD_VV)
    await expect.poll(async () => { const b = (await sheet.boundingBox())!; return b.y + b.height }).toBe(KEYBOARD_VV)
    const box = (await sheet.boundingBox())!
    expect(box.y).toBe(0)
    // Top: the status bar is still there, and the header pads exactly its inset, nothing more.
    expect(await pad(page, 'filter-panel-header', 'Top')).toBe(TOP)
    // Bottom: the footer's own py-2 floor (8px), not the 34px home-indicator inset above the keyboard.
    await expect.poll(() => pad(page, 'filter-panel-footer', 'Bottom')).toBe(8)
    const done = (await sheet.getByRole('button', { name: 'Done' }).boundingBox())!
    expect(box.y + box.height - (done.y + done.height)).toBeLessThanOrEqual(8)

    // Keyboard down again: the inset comes back.
    await keyboard(page, null)
    await expect.poll(() => pad(page, 'filter-panel-footer', 'Bottom')).toBe(BOTTOM)
  })

  test('the parent picker footer drops the bottom inset while it sits on the keyboard', async ({ page }) => {
    const board = { ...BOARD_FULL, current_user_role: 'admin' as const, cards_can_have_children: false, cards: [{ ...CARD, parent: null }] }
    await routeBoard(page, board)
    await page.route(`**/api/v1/boards/${board.id}/parent-boards/`, (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [{ id: 9, name: 'Roadmap', parent_name_singular: '', parent_name_plural: '' }] }) }))
    await page.route(`**/api/v1/boards/${board.id}/cards/${CARD.id}/parent-candidates/**`, (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [] }) }))
    await page.goto(`/boards/${board.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.getByText(CARD.title).first().click()
    await page.getByRole('button', { name: 'Link a parent' }).click()
    const picker = page.getByTestId('parent-picker-footer')
    await expect(picker).toBeVisible()
    expect(await pad(page, 'parent-picker-footer', 'Bottom')).toBe(BOTTOM)

    await keyboard(page, KEYBOARD_VV)
    await expect.poll(async () => { const b = (await picker.boundingBox())!; return b.y + b.height }).toBeLessThanOrEqual(KEYBOARD_VV)
    // The footer's own py-4 floor (16px), not the home-indicator inset above the keyboard.
    await expect.poll(() => pad(page, 'parent-picker-footer', 'Bottom')).toBe(16)

    await keyboard(page, null)
    await expect.poll(() => pad(page, 'parent-picker-footer', 'Bottom')).toBe(BOTTOM)
  })
})
