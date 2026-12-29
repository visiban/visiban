import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #3593 — a resize closes the toolbar's anchored popovers. One that held focus hands it to its opener, which must
// still be focused and drawn after the layout has followed the new width (600px swaps the toolbar).

const board = { ...BOARD_FULL, swimlanes: [SWIMLANE, { ...SWIMLANE, id: SWIMLANE.id + 1, uid: 'lane00000002a', name: 'Second lane', position: 1 }] }

async function open(page: Page) {
  await routeAuth(page)
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${board.id}`)
  await expect(page.locator('[data-board-scroll]')).toBeVisible()
}

test.use({ viewport: { width: 1000, height: 800 } })

for (const width of [900, 390]) {
  for (const inOrder of [false, true]) {
    test(`Lanes menu, focus ${inOrder ? 'in the order popover' : 'in the panel'}, resized to ${width}px`, async ({ page }) => {
      await open(page)
      const trigger = page.getByTestId('lanes-menu-trigger')
      await trigger.click()
      const menu = page.getByRole('dialog', { name: 'Lanes' })
      if (inOrder) {
        await menu.getByRole('button', { name: /^Sort lanes by:/ }).click()
        await expect(page.getByRole('dialog', { name: 'Lane order' })).toBeVisible()
        await page.getByRole('dialog', { name: 'Lane order' }).locator('button, input').first().focus()
      } else {
        await menu.getByRole('button', { name: 'Collapse all' }).focus()
      }
      await page.setViewportSize({ width, height: 800 })
      await expect(menu).toHaveCount(0)
      // The phone toolbar is drawn before focus is read.
      await expect(page.getByTestId('view-menu-trigger')).toBeVisible()
      await expect(trigger).toBeVisible()
      await expect(trigger).toBeFocused()
    })
  }
}

// Across 600px these openers are drawn anew, so focus has to follow them to the new element.
for (const [name, opener] of [
  ['View', (page: Page) => page.getByTestId('view-menu-trigger')],
  ['Filters', (page: Page) => page.getByRole('button', { name: /^Filters/ })],
  ['Board actions', (page: Page) => page.getByRole('button', { name: 'Board actions' })],
  ['Connection status', (page: Page) => page.getByTestId('connection-status')],
] as const) {
  for (const width of [900, 390]) {
    test(`${name} popover, focus inside, resized to ${width}px`, async ({ page }) => {
      await open(page)
      await opener(page).click()
      const popover = page.locator('[role="menu"], [role="dialog"]:visible')
      await popover.locator('button, input').first().focus()
      await page.setViewportSize({ width, height: 800 })
      await expect(popover).toHaveCount(0)
      await expect(opener(page)).toBeVisible()
      await expect(opener(page)).toBeFocused()
    })
  }
}

// The filter bar's own popover (the bar is opened with `f`).
for (const width of [900, 390]) {
  test(`Lane filters popover, focus inside, resized to ${width}px`, async ({ page }) => {
    await open(page)
    await page.keyboard.press('f')
    const opener = page.getByRole('button', { name: /^Lane filters/ })
    await opener.click()
    const popover = page.getByRole('dialog', { name: 'Lane filters' })
    await expect(popover.getByRole('button', { name: '+ Add filter' })).toBeFocused()
    await page.setViewportSize({ width, height: 800 })
    await expect(popover).toHaveCount(0)
    await expect(page.getByTestId('view-menu-trigger')).toBeVisible()
    await expect(opener).toBeFocused()
  })
}

// The other way: a phone sheet rotated or widened to the desktop toolbar.
for (const [name, testid] of [['Lanes', 'lanes-menu-trigger'], ['View', 'view-menu-trigger'], ['Filters', null]] as const) {
  test(`${name} sheet on a phone, focus inside, widened to 900px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await open(page)
    const opener = testid ? page.getByTestId(testid) : page.getByRole('button', { name: /^Filters/ })
    await opener.click()
    const sheet = page.locator('[role="dialog"]:visible')
    await sheet.locator('button, input').first().focus()
    await page.setViewportSize({ width: 900, height: 800 })
    await expect(sheet).toHaveCount(0)
    await expect(opener).toBeFocused()
  })
}

// The page header's own two openers. The switcher stays open at 900px, so only the 600px swap is checked.
for (const [name, opener] of [
  ['Health status', (page: Page) => page.getByRole('banner').locator('button[data-health-status]')],
  ['Board switcher', (page: Page) => page.getByRole('button', { name: /switch board$/ })],
] as const) {
  for (const [from, to] of [[1000, 390], [390, 900]]) {
    test(`${name} popover, focus inside, resized from ${from}px to ${to}px`, async ({ page }) => {
      await page.setViewportSize({ width: from, height: 800 })
      await open(page)
      await opener(page).click()
      const popover = page.locator('[role="dialog"]:visible')
      await popover.locator('button, input').first().focus()
      await page.setViewportSize({ width: to, height: 800 })
      await expect(popover).toHaveCount(0)
      await expect(opener(page)).toBeFocused()
    })
  }
}

// #3630 — popovers outside the toolbar, outside scroll, and the two header popovers a phone board redraws.
const policyBoard = { ...board, columns: board.columns.map((c, i) => (i === 0 ? { ...c, policy: { v: 1, entry: ['Scoped'], done: ['Reviewed'], mode: 'advisory' } } : c)) }

for (const width of [900, 390]) {
  test(`Column policy popover, focus inside, resized from 1000px to ${width}px`, async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, policyBoard as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${board.id}`)
    const opener = page.getByRole('button', { name: new RegExp(`^Column policy for ${board.columns[0].name}`) })
    await opener.click()
    const popover = page.getByRole('dialog', { name: /policy/i })
    await popover.focus()
    await page.setViewportSize({ width, height: 800 })
    await expect(popover).toHaveCount(0)
    await expect(opener).toBeFocused()
  })
}

test('an outside scroll returns focus from the View popover to its button', async ({ page }) => {
  await open(page)
  const opener = page.getByTestId('view-menu-trigger')
  await opener.click()
  const popover = page.getByRole('dialog', { name: 'View' })
  await popover.locator('button, input').first().focus()
  await page.locator('[data-board-scroll]').dispatchEvent('scroll')
  await expect(popover).toHaveCount(0)
  await expect(opener).toBeFocused()
})

test('resized to 390px, focus in the notifications panel lands on the bell', async ({ page }) => {
  await open(page)
  const bell = page.getByRole('button', { name: /^Notifications/ })
  await bell.click()
  const panel = page.getByRole('dialog', { name: 'Notifications' })
  await panel.focus()
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(page.getByTestId('board-header-line2')).toBeVisible()
  await expect(panel).toBeVisible()
  await expect(bell).toBeFocused()
})

test('resized to 390px, focus in the account menu lands on the navigation button', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Account menu for/ }).click()
  await expect(page.getByRole('menu', { name: 'Account menu' })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(page.getByRole('menu', { name: 'Account menu' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeFocused()
})
