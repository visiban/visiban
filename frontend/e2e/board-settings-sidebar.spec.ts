import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard, openToolbarAction } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #2436 / #2435: grouped Board settings sidebar, Find a setting, and Board settings / Export board (Board actions ⋮ since #3122).
test.describe('Board settings sidebar and toolbar (#2436, #2435)', () => {
  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
  })

  test('Board actions › Board settings opens Board settings; arrow keys walk the sidebar', async ({ page }) => {
    await openToolbarAction(page, 'Settings')
    const dialog = page.getByRole('dialog', { name: 'Board settings' })
    await expect(dialog).toBeVisible()
    const members = dialog.getByRole('tab', { name: /^Members/ })
    await members.focus()
    await page.keyboard.press('ArrowDown')
    await expect(dialog.getByRole('tab', { name: 'Sharing' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dialog.getByRole('tab', { name: 'Sharing' })).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('tabpanel')).toBeFocused()
  })

  test('Find a setting jumps to the Export section', async ({ page }) => {
    await page.keyboard.press('Control+,')
    const dialog = page.getByRole('dialog', { name: 'Board settings' })
    const find = dialog.getByRole('searchbox', { name: 'Find a setting' })
    await find.fill('export history')
    await page.keyboard.press('Enter')
    await expect(dialog.getByRole('tab', { name: 'Export' })).toHaveAttribute('aria-selected', 'true')
    await expect(dialog.getByRole('heading', { name: 'Export history' })).toBeVisible()
    await find.fill('zzzz')
    await expect(dialog.getByText(/No setting matches/)).toBeVisible()
  })

  test('Board actions › Export board opens the export modal', async ({ page }) => {
    await openToolbarAction(page, 'Export')
    await expect(page.getByRole('button', { name: 'Export JSON' })).toBeVisible()
  })
})

test.describe('toolbar at 390px (#2435)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  // #2907 / #3122: a phone toolbar has no Export or Settings button; Board actions ⋮ (header) holds them as 44px items.
  test('Export and Settings are 44px items in the Board actions menu, with no sideways scroll', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    const toolbar = page.getByRole('navigation', { name: 'Board toolbar' })
    await expect(toolbar.getByRole('button', { name: 'Export' })).toHaveCount(0)
    await expect(toolbar.getByRole('button', { name: 'Settings' })).toHaveCount(0)
    await page.getByRole('banner').getByRole('button', { name: 'Board actions', exact: true }).click()
    for (const name of [/^Export board/, /^Board settings/]) {
      const item = page.getByRole('menuitem', { name })
      await expect(item).toBeVisible()
      const box = await item.boundingBox()
      expect(box!.height).toBeGreaterThanOrEqual(43.5)
    }
    await page.keyboard.press('Escape')
    const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflowX).toBeLessThanOrEqual(0)
    const toolbarScroll = await toolbar.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(toolbarScroll).toBeLessThanOrEqual(0)
  })
})
