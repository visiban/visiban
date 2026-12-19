// #3217 — the viewport meta carries viewport-fit=cover, and every full-bleed phone surface pads past the notch and the
// home indicator. Chromium has no notch, but CDP's Emulation.setSafeAreaInsetsOverride sets env(safe-area-inset-*), so
// these measure real computed padding. Each assertion fails if the env() padding is removed from its surface.
import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

const TOP = 47 // a notched phone's status-bar inset
const BOTTOM = 34 // the home-indicator inset

async function emulateNotch(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: TOP, left: 0, bottom: BOTTOM, right: 0 } })
}
const pad = (page: Page, testId: string, side: 'Top' | 'Bottom') =>
  page.getByTestId(testId).evaluate((n, s) => parseFloat(getComputedStyle(n)[`padding${s}` as 'paddingTop']), side)

test.describe('safe-area insets under viewport-fit=cover (#3217)', () => {
  test.beforeEach(async ({ page }) => {
    await emulateNotch(page)
    await routeAuth(page)
    await routeBoard(page)
  })

  for (const [w, h] of [[390, 844], [320, 568]] as const) {
    test(`the meta opts in and the shell, drawer, Filters sheet and card sheet clear the insets at ${w}x${h}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h })
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })

      await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/)

      // App shell top bar: the first control sits below the status bar.
      const banner = page.getByRole('banner')
      expect(await banner.evaluate((n) => parseFloat(getComputedStyle(n).paddingTop))).toBeGreaterThanOrEqual(TOP)
      const menu = (await banner.getByRole('button', { name: 'Open navigation' }).boundingBox())!
      expect(menu.y).toBeGreaterThanOrEqual(TOP)

      // Phone drawer.
      await banner.getByRole('button', { name: 'Open navigation' }).click()
      const drawer = page.getByRole('dialog', { name: 'Main navigation' })
      await expect(drawer).toBeVisible()
      expect(await drawer.evaluate((n) => parseFloat(getComputedStyle(n).paddingTop))).toBeGreaterThanOrEqual(TOP)
      expect(await drawer.evaluate((n) => parseFloat(getComputedStyle(n).paddingBottom))).toBeGreaterThanOrEqual(BOTTOM)
      await page.keyboard.press('Escape')

      // Filters sheet header and footer.
      await page.getByTestId('board-controls').getByRole('button', { name: /^Filters/ }).click()
      await expect(page.getByTestId('filter-panel-header')).toBeVisible()
      expect(await pad(page, 'filter-panel-header', 'Top')).toBeGreaterThanOrEqual(TOP)
      expect(await pad(page, 'filter-panel-footer', 'Bottom')).toBeGreaterThanOrEqual(BOTTOM)
      await page.keyboard.press('Escape')

      // Full-screen card sheet: header clears the status bar, composer footer clears the indicator.
      await page.getByText(CARD.title).first().click()
      const sheet = page.getByTestId('card-detail-dialog')
      await expect(sheet).toHaveAttribute('data-sheet-mode', 'fullscreen')
      const header = sheet.locator('div.border-b').first()
      expect(await header.evaluate((n) => parseFloat(getComputedStyle(n).paddingTop))).toBeGreaterThanOrEqual(TOP)
      // max-sm:pb-[calc(0.5rem+inset)]: the composer's own 8px plus the home-indicator inset.
      await expect(page.getByTestId('card-tab-composer')).toBeVisible()
      expect(await pad(page, 'card-tab-composer', 'Bottom')).toBeGreaterThanOrEqual(8 + BOTTOM)
    })

    test(`the Column settings full-screen sheet keeps its footer padding and adds the bottom inset at ${w}x${h}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h })
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
      await page.getByTestId('phone-column-actions-toggle').click()
      await page.getByTestId('phone-column-actions').click()
      const dialog = page.getByRole('dialog', { name: 'Column settings' })
      await expect(dialog).toBeVisible()
      const spacer = dialog.getByTestId('modal-safe-area-spacer')
      expect(await spacer.evaluate((n) => n.getBoundingClientRect().height)).toBeCloseTo(BOTTOM, 0)
      // The spacer sits at the sheet's bottom edge, below whatever footer the section shows.
      const box = (await dialog.boundingBox())!
      const sb = (await spacer.boundingBox())!
      expect(Math.abs(sb.y + sb.height - (box.y + box.height))).toBeLessThanOrEqual(1)
      // Opening a section shows the footer with its own py-3 (12px) intact: the inset is not folded into it.
      await dialog.getByRole('tab', { name: 'General' }).click()
      const footer = dialog.getByTestId('column-settings-status').locator('..')
      expect(await footer.evaluate((n) => parseFloat(getComputedStyle(n).paddingBottom))).toBe(12)
    })
  }

  test('a phoneBack panel header clears the top inset and the SaveBar clears the bottom inset at 390x844', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.getByTestId('phone-column-actions-toggle').click()
    await page.getByTestId('phone-column-actions').click()
    const dialog = page.getByRole('dialog', { name: 'Column settings' })
    await expect(dialog).toBeVisible()
    const header = dialog.getByRole('heading', { name: 'Column settings' }).locator('xpath=ancestor::div[contains(@class,"border-b") or contains(@class,"justify-between")][1]')
    expect(await header.evaluate((n) => parseFloat(getComputedStyle(n).paddingTop))).toBeGreaterThanOrEqual(TOP)
    await page.keyboard.press('Escape')

    await page.goto('/settings')
    const first = page.getByLabel('First name')
    await expect(first).toBeVisible({ timeout: 10_000 })
    await first.fill('Zed3217')
    const bar = page.getByRole('status').filter({ hasText: 'unsaved profile changes' }).locator('..')
    await expect(bar).toBeVisible()
    expect(await bar.evaluate((n) => parseFloat(getComputedStyle(n).paddingBottom))).toBeGreaterThanOrEqual(BOTTOM)
  })

  test('the insets are inert (zero) when the emulation is cleared, so the floors alone apply', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, bottom: 0, right: 0 } })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    expect(await page.getByRole('banner').evaluate((n) => parseFloat(getComputedStyle(n).paddingTop))).toBeLessThan(TOP)

    // The max-sm floors alone: the card sheet's composer keeps its 8px and its header its 16px.
    await page.getByText(CARD.title).first().click()
    const sheet = page.getByTestId('card-detail-dialog')
    await expect(sheet).toHaveAttribute('data-sheet-mode', 'fullscreen')
    expect(await pad(page, 'card-tab-composer', 'Bottom')).toBe(8)
    expect(await sheet.locator('div.border-b').first().evaluate((n) => parseFloat(getComputedStyle(n).paddingTop))).toBe(16)
    await page.keyboard.press('Escape')

    // A full-screen ModalWrapper panel: the spacer collapses to 0 and the footer keeps py-3.
    await page.getByTestId('phone-column-actions-toggle').click()
    await page.getByTestId('phone-column-actions').click()
    const dialog = page.getByRole('dialog', { name: 'Column settings' })
    await expect(dialog).toBeVisible()
    expect(await dialog.getByTestId('modal-safe-area-spacer').evaluate((n) => n.getBoundingClientRect().height)).toBe(0)
    await dialog.getByRole('tab', { name: 'General' }).click()
    expect(await dialog.getByTestId('column-settings-status').locator('..').evaluate((n) => parseFloat(getComputedStyle(n).paddingBottom))).toBe(12)
  })
})
