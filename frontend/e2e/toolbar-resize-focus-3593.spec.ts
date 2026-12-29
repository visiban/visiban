import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'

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

// #3630 — the board grid itself is drawn anew across 600px, so every opener in it needs its new self or a stand-in.
const [todo, done] = board.columns
const gridBoard = {
  ...board,
  current_user_role: 'admin',
  swimlanes: [SWIMLANE, { ...board.swimlanes[1], health_status: 'on_track', effective_health_status: 'on_track' }],
  cards: [CARD, { ...CARD, id: CARD.id + 50, uid: 'card00000050', title: 'Card in the other column', column: done.id }],
}
async function openGrid(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 })
  await routeAuth(page)
  await routeBoard(page, gridBoard as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${board.id}`)
  await expect(page.locator(`[data-card-id="${CARD.id}"]`)).toBeVisible()
}
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name })
const laneHealth = (page: Page) => button(page, /^Health status for lane Second lane/)
const laneIcon = (page: Page) => button(page, `Set health status for lane ${SWIMLANE.name}`)
const popup = (page: Page) => page.locator('[role="menu"]:visible, [role="dialog"]:visible')

for (const [what, from, to, opener, lands] of [
  ['lane health pill', 1000, 390, laneHealth, laneHealth],
  ['lane health pill', 390, 900, laneHealth, laneHealth],
  ['unset lane health icon', 1000, 390, laneIcon, laneIcon],
  ['unset lane health icon', 390, 900, laneIcon, laneIcon],
  ['lane menu', 1000, 900, (p: Page) => button(p, `Actions for swimlane "${SWIMLANE.name}"`), (p: Page) => button(p, `Actions for swimlane "${SWIMLANE.name}"`)],
  ['lane menu', 1000, 390, (p: Page) => button(p, `Actions for swimlane "${SWIMLANE.name}"`), (p: Page) => button(p, `Lane actions for ${SWIMLANE.name}`)],
  ['menu of the column a phone shows', 1000, 390, (p: Page) => button(p, `Actions for column "${todo.name}"`), (p: Page) => button(p, `Column actions for ${todo.name}`)],
  ['menu of a column a phone does not show', 1000, 390, (p: Page) => button(p, `Actions for column "${done.name}"`), (p: Page) => p.locator(`[data-phone-column="${done.id}"]`)],
  ['Add card to a lane menu', 1000, 390, (p: Page) => p.getByTestId('column-add-card').first(), (p: Page) => p.locator(`[data-phone-column="${todo.id}"]`)],
] as const) {
  for (const inside of [true, false]) {
    test(`${what}, focus ${inside ? 'inside' : 'on its button'}, resized from ${from}px to ${to}px`, async ({ page }) => {
      await openGrid(page, from)
      await opener(page).focus()
      if (inside) {
        await page.keyboard.press('Enter')
        await expect(popup(page)).toBeVisible()
        await popup(page).locator('button, input, [role="menuitem"]').first().focus()
      }
      await page.setViewportSize({ width: to, height: 800 })
      await expect(popup(page)).toHaveCount(0)
      await expect(lands(page)).toBeFocused()
    })
  }
}

for (const [from, to, id, lands] of [
  [1000, 900, CARD.id, null], [1000, 390, CARD.id, null], [390, 900, CARD.id, null], [1000, 390, CARD.id + 50, done.id],
] as const) {
  test(`card menu of card ${id}, resized from ${from}px to ${to}px, returns focus to ${lands ? 'the tab of its column' : 'the card'}`, async ({ page }) => {
    await openGrid(page, from)
    await page.locator(`[data-card-id="${id}"]`).focus()
    await page.keyboard.press('Shift+F10')
    await expect(popup(page)).toBeVisible()
    await expect(popup(page).getByRole('menuitem').first()).toBeFocused()
    await page.setViewportSize({ width: to, height: 800 })
    await expect(popup(page)).toHaveCount(0)
    await expect(page.locator(lands ? `[data-phone-column="${lands}"]` : `[data-card-id="${id}"]`)).toBeFocused()
  })
}

// A dialog stays open across the switch; what opened it is gone by the time it closes.
for (const [what, dialog, start, lands] of [
  ['Keyboard shortcuts from Board actions', 'Keyboard shortcuts', async (page: Page) => {
    await button(page, 'Board actions').click()
    await page.getByRole('menuitem', { name: /^Keyboard shortcuts/ }).click()
  }, (p: Page) => button(p, 'Board actions')],
  ['Keyboard shortcuts from a card', 'Keyboard shortcuts', async (page: Page) => {
    await page.locator(`[data-card-id="${CARD.id}"]`).focus()
    await page.keyboard.press('?')
  }, (p: Page) => p.locator(`[data-card-id="${CARD.id}"]`)],
  ['Column settings from its menu', 'Column settings', async (page: Page) => {
    await button(page, `Actions for column "${todo.name}"`).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('menuitem', { name: 'Column settings…' }).click()
    // This dialog belongs to the column header, so the switch itself closes it.
  }, (p: Page) => button(p, `Column actions for ${todo.name}`)],
] as const) {
  test(`${what}, resized to 390px and closed, returns focus to its opener`, async ({ page }) => {
    await openGrid(page, 1000)
    await start(page)
    const box = page.getByRole('dialog', { name: dialog })
    await expect(box).toBeVisible()
    await page.setViewportSize({ width: 390, height: 800 })
    await expect(page.getByTestId('phone-board')).toBeVisible()
    if (await box.count()) await page.keyboard.press('Escape')
    await expect(box).toHaveCount(0)
    await expect(lands(page)).toBeFocused()
  })
}

// The new self can be outside the scrolled view of the new layout; focus has to be visible.
const wideColumns = Array.from({ length: 8 }, (_, i) => ({ ...todo, id: 900 + i, uid: `colwide0000${i}`, name: `Stage ${i + 1}`, position: i }))
const tallLanes = Array.from({ length: 6 }, (_, i) => ({ ...SWIMLANE, id: 700 + i, uid: `lanetall000${i}`, name: `Lane ${i + 1}`, position: i }))
const bigBoard = {
  ...gridBoard,
  columns: wideColumns,
  swimlanes: tallLanes,
  cards: tallLanes.flatMap((lane, l) => wideColumns.map((c, i) => ({
    ...CARD, id: 1000 + l * 10 + i, uid: `cardbig000${l}${i}`, title: `Card ${l + 1}-${i + 1}`, column: c.id, swimlane: lane.id,
  }))),
}
async function openBig(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 })
  await routeAuth(page)
  await routeBoard(page, bigBoard as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${board.id}`)
  await expect(page.locator('[data-card-id="1000"]')).toBeVisible()
}

test('a card in the last column, widened to 900px, is scrolled into view', async ({ page }) => {
  await openBig(page, 390)
  await page.locator(`[data-phone-column="${wideColumns[7].id}"]`).click()
  const card = page.locator('[data-card-id="1007"]')
  await card.focus()
  await page.setViewportSize({ width: 900, height: 800 })
  await expect(card).toBeFocused()
  await expect(card).toBeInViewport()
})

test('the menu button of the last lane, narrowed to 390px, is scrolled into view', async ({ page }) => {
  await openBig(page, 1000)
  await button(page, 'Actions for swimlane "Lane 6"').focus()
  await page.setViewportSize({ width: 390, height: 800 })
  const lands = button(page, 'Lane actions for Lane 6')
  await expect(lands).toBeFocused()
  await expect(lands).toBeInViewport()
})

test('focus outside the board grid is left alone when it is drawn anew', async ({ page }) => {
  await openGrid(page, 1000)
  await page.evaluate(() => { const i = document.createElement('input'); i.id = 'elsewhere'; document.body.append(i); i.focus() })
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(page.getByTestId('phone-board')).toBeVisible()
  await expect(page.locator('#elsewhere')).toBeFocused()
})
