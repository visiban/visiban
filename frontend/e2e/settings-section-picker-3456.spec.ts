import { test, expect, type Locator, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_USER } from './fixtures/board'

// #3456 — the Section picker (and Site admin's User status and Expires after) is the app's dropdown,
// not a native <select> whose option list the OS sizes: 14px options, 44px on phones, on screen at
// every width below md, focus back on the trigger after a choice. jsdom has no layout.

const H = 844

async function openAdmin(page: Page, width: number, tab: string) {
  await page.setViewportSize({ width, height: H })
  await routeAuth(page)
  await page.route('**/api/v1/auth/user/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_USER, is_site_admin: true }) }),
  )
  await page.route('**/api/v1/admin/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, offset: 0, page_size: 50, results: [] }) }),
  )
  // The invite list is a bare array, unlike the paged admin lists.
  await page.route('**/api/v1/admin/invite-links/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  )
  await page.goto(`/admin?tab=${tab}`)
}

/** Opens `trigger`, checks every option and the menu box, then closes with Escape. */
async function checkMenu(page: Page, trigger: Locator, width: number, triggerHeight = 44) {
  await trigger.click()
  const list = page.getByRole('listbox')
  await expect(list).toBeVisible()
  const options = list.getByRole('option')
  const sizes = await options.evaluateAll((els) =>
    els.map((el) => ({ font: parseFloat(getComputedStyle(el).fontSize), height: el.getBoundingClientRect().height })),
  )
  expect(sizes.length).toBeGreaterThan(1)
  for (const s of sizes) {
    expect(s.font).toBeGreaterThanOrEqual(14)
    // 44px is the phone floor (below `sm`); from 640 the dropdown is an ordinary menu.
    if (width < 640) expect(s.height).toBeGreaterThanOrEqual(44)
  }
  const panel = list.locator('..')
  await expect(panel).toBeInViewport({ ratio: 1 })
  const box = (await panel.boundingBox())!
  test.info().annotations.push({
    type: 'measure',
    description: `${width}px font ${sizes[0].font} option ${sizes[0].height} menu x=${box.x} y=${box.y} w=${box.width} h=${box.height}`,
  })
  expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(triggerHeight)
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)
  await expect(trigger).toBeFocused()
}

test.describe('Settings section picker (#3456)', () => {
  for (const width of [320, 390, 700]) {
    test(`at ${width}px the menu is readable, on screen, and returns focus`, async ({ page }) => {
      await openAdmin(page, width, 'users')
      const section = page.getByRole('combobox', { name: 'Section', exact: true })
      await expect(section).toHaveText('Users (0)')
      await checkMenu(page, section, width)
      // Keyboard: open, type to jump, Enter.
      await section.press('ArrowDown')
      await page.keyboard.type('inv')
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(/tab=invite_links/)
      await expect(section).toContainText('Invite links')
      await expect(section).toBeFocused()

      await page.getByRole('button', { name: 'New link' }).click()
      const expires = page.getByRole('combobox', { name: 'Expires after' })
      await expect(expires).toBeFocused()
      // A form field, so from `sm` it keeps the 36px desktop height on a fine pointer.
      await checkMenu(page, expires, width, width < 640 ? 44 : 36)
    })
  }

  for (const width of [320, 390]) {
    test(`at ${width}px User status is the same dropdown`, async ({ page }) => {
      await openAdmin(page, width, 'users')
      const status = page.getByRole('combobox', { name: /User status$/ })
      await checkMenu(page, status, width)
      await status.click()
      await page.getByRole('option', { name: /^Deactivated/ }).click()
      await expect(status).toContainText('Deactivated')
      await expect(status).toBeFocused()
    })
  }

  test.describe('on a touch screen wider than a phone', () => {
    test.use({ hasTouch: true, isMobile: true })

    test('at 700px every option is at least 44px', async ({ page }) => {
      await openAdmin(page, 700, 'users')
      await page.getByRole('combobox', { name: 'Section', exact: true }).tap()
      const options = page.getByRole('listbox', { name: 'Section' }).getByRole('option')
      await expect(options.first()).toBeVisible()
      const heights = await options.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))
      expect(heights.length).toBeGreaterThan(1)
      for (const height of heights) expect(height).toBeGreaterThanOrEqual(44)
    })
  })
})
