import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard, openToolbarAction } from './helpers'
import { BOARD_FULL, CARD, USER } from './fixtures/board'
import { contrastRatio, effectiveBackground, surfaceColor, textColor } from './contrast'

// #2448 — child-board settings (Rules > Child cards) and the Add child chooser:
// router navigation from "Change on X", the blockers-read failure line, the
// chooser Retry; verified at desktop and 390px, light and dark, with the text
// and link contrast measured (4.5:1, #2206 rule 8).

const ADMIN_BOARD = { ...BOARD_FULL, current_user_role: 'admin' as const, cards_can_have_children: false }
const OTHER_BOARD = { ...BOARD_FULL, id: 12, name: 'Pipeline', current_user_role: 'admin' as const, cards_can_have_children: true }

async function openRules(page: Page, theme: 'light' | 'dark', blockers: 'ok' | 'default-of' | 'fail' | 'parents', board = ADMIN_BOARD) {
  await routeAuth(page)
  await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
  await routeBoard(page, board)
  await page.route(`**/api/v1/boards/${ADMIN_BOARD.id}/children-setting-blockers/`, (route) => {
    if (blockers === 'fail') return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' })
    const body = blockers === 'default-of'
      ? { child_cards: 0, parent_cards: 0, default_of: [{ hidden: false, id: 12, name: 'Pipeline', can_change: true }] }
      : { child_cards: 0, parent_cards: blockers === 'parents' ? 3 : 0, default_of: [] }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.route(`**/api/v1/boards/${ADMIN_BOARD.id}/default-child-board-options/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ boards: [] }) }))
  await page.goto(`/boards/${ADMIN_BOARD.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
  await openToolbarAction(page, 'Settings')
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  // Phone: a Section select replaces the sidebar tabs.
  if (page.viewportSize()!.width < 640) {
    await dialog.getByRole('combobox', { name: /Section/ }).click()
    await page.getByRole('listbox', { name: 'Section' }).getByRole('option', { name: 'Rules & limits', exact: true }).click()
  }
  else await dialog.getByRole('tab', { name: /^Rules & limits/ }).click()
  return dialog
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`child board settings (${theme})`, () => {
    test('a failed blockers read explains itself on the switch', async ({ page }) => {
      const dialog = await openRules(page, theme, 'fail')
      const note = dialog.getByTestId('children-blockers-unavailable')
      await expect(note).toContainText("Couldn't check whether this can change")
      const ratio = contrastRatio(await textColor(note), await surfaceColor(note))
      // eslint-disable-next-line no-console
      console.log(`CONTRAST ${theme} blockers-unavailable ${ratio.toFixed(2)}`)
      expect(ratio).toBeGreaterThanOrEqual(4.5)
    })

    test('"Change on X" navigates in the router (no page load) and opens that board\'s Rules', async ({ page }) => {
      const dialog = await openRules(page, theme, 'default-of')
      const link = dialog.getByRole('link', { name: 'Change on Pipeline' })
      await expect(link).toHaveAttribute('href', '/boards/12?settings=rules')
      const ratio = contrastRatio(await textColor(link), await surfaceColor(link))
      // eslint-disable-next-line no-console
      console.log(`CONTRAST ${theme} change-link ${ratio.toFixed(2)}`)
      expect(ratio).toBeGreaterThanOrEqual(4.5)
      await routeBoard(page, OTHER_BOARD)
      await page.route(`**/api/v1/boards/12/children-setting-blockers/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ child_cards: 0, parent_cards: 0, default_of: [] }) }))
      await page.route(`**/api/v1/boards/12/default-child-board-options/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ boards: [] }) }))
      await page.evaluate(() => { (window as unknown as { __spa: number }).__spa = 1 })
      await link.click()
      await expect(page).toHaveURL(/\/boards\/12/)
      await expect(page.getByRole('dialog', { name: 'Board settings' }).getByRole('tab', { name: /^Rules & limits/ })).toHaveAttribute('aria-selected', 'true')
      // A full page load would have reset the window.
      expect(await page.evaluate(() => (window as unknown as { __spa?: number }).__spa)).toBe(1)
    })
  })
}

test.describe('?settings=rules deep link', () => {
  // A fresh page load (not the in-app navigation above, where the Rules tab is
  // already selected) must itself open Board settings on Rules & limits.
  test('a fresh load of /boards/12?settings=rules opens the Rules tab and strips the param', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, OTHER_BOARD)
    await page.route(`**/api/v1/boards/12/children-setting-blockers/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ child_cards: 0, parent_cards: 0, default_of: [] }) }))
    await page.route(`**/api/v1/boards/12/default-child-board-options/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ boards: [] }) }))
    await page.goto('/boards/12?settings=rules')
    const dialog = page.getByRole('dialog', { name: 'Board settings' })
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    await expect(dialog.getByRole('tab', { name: /^Rules & limits/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page).not.toHaveURL(/settings=/)
  })
})

test.describe('child board settings at 390px', () => {
  test.use({ viewport: { width: 390, height: 844 } })
  test('the reason link is a 44px target and the page does not scroll sideways', async ({ page }) => {
    const dialog = await openRules(page, 'light', 'default-of')
    const link = dialog.getByRole('link', { name: 'Change on Pipeline' })
    await expect(link).toBeVisible()
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  test('the blocked-reasons group is readable in dark at 390px', async ({ page }) => {
    const dialog = await openRules(page, 'dark', 'default-of')
    const link = dialog.getByRole('link', { name: 'Change on Pipeline' })
    await expect(link).toBeVisible()
    const ratio = contrastRatio(await textColor(link), await surfaceColor(link))
    expect(ratio).toBeGreaterThanOrEqual(4.5)
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  test('a failed blockers read stays readable at 390px', async ({ page }) => {
    const dialog = await openRules(page, 'dark', 'fail')
    await expect(dialog.getByTestId('children-blockers-unavailable')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  // #2446: the turn-off confirm (#2208 spec, canvas 2f c) keeps both 44px buttons on one row, focus on Turn off.
  for (const theme of ['light', 'dark'] as const) {
    test(`the turn-off confirm fits at 390px (${theme})`, async ({ page }) => {
      const dialog = await openRules(page, theme, 'parents', { ...ADMIN_BOARD, cards_can_have_children: true })
      // Let the blockers read land so the body carries the count (the confirm opens without it too).
      await expect(dialog.getByTestId('children-status')).toHaveText(/^On\./)
      await page.waitForLoadState('networkidle')
      await dialog.getByTestId('children-switch').click()
      const group = dialog.getByRole('group', { name: /^Turn off children on / })
      await expect(group).toBeVisible()
      const keep = group.getByRole('button', { name: 'Keep it on' })
      const off = group.getByRole('button', { name: 'Turn off' })
      await expect(off).toBeFocused()
      const [k, o] = [(await keep.boundingBox())!, (await off.boundingBox())!]
      expect(k.height).toBeGreaterThanOrEqual(43.5)
      expect(o.height).toBeGreaterThanOrEqual(43.5)
      expect(Math.abs(k.y - o.y)).toBeLessThan(1)
      expect(k.x + k.width).toBeLessThanOrEqual(o.x)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    })
  }
})

for (const theme of ['light', 'dark'] as const) for (const size of [{ name: 'desktop', width: 1280, height: 800 }, { name: '390px', width: 390, height: 844 }]) {
  test.describe(`Add child chooser (${theme}, ${size.name})`, () => {
    test.use({ viewport: { width: size.width, height: size.height } })
    test('a failed boards read shows Retry, which recovers', async ({ page }) => {
      const board = { ...BOARD_FULL, current_user_role: 'admin' as const, cards_can_have_children: true }
      await routeAuth(page)
      await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
      await routeBoard(page, board)
      await page.route(`**/api/v1/boards/${board.id}/cards/${CARD.id}/children/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, visible: true, offset: 0, limit: 50, results: [] }) }))
      // Fail by state, not by read count: how many reads the Children tab makes before the dialog opens
      // differs between `vite dev` (StrictMode double-invokes effects) and the production build CI serves.
      let failing = false
      await page.route(`**/api/v1/boards/${board.id}/cards/${CARD.id}/child-board-options/`, (route) => {
        if (failing) return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' })
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ boards: [{ id: 12, name: 'Pipeline' }], default: { id: 12, name: 'Pipeline' }, fixed_board: null }) })
      })
      await page.goto(`/boards/${board.id}`)
      await page.getByText(CARD.title).first().click()
      await page.getByRole('tab', { name: /^Children/ }).click()
      failing = true
      await page.getByRole('button', { name: /^Add child/ }).first().click()
      const dialog = page.getByRole('dialog', { name: /^Add child/ })
      await expect(dialog.getByRole('alert').filter({ hasText: /\S/ })).toContainText("Couldn't load the boards")
      const retry = dialog.getByRole('button', { name: 'Retry' })
      if (size.width < 640) expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
      const alert = dialog.getByRole('alert').filter({ hasText: /\S/ })
      const ratios = {
        alert: contrastRatio(await textColor(alert), await effectiveBackground(alert)),
        retry: contrastRatio(await textColor(retry), await effectiveBackground(retry)),
      }
      // eslint-disable-next-line no-console
      console.log(`CONTRAST ${theme} ${size.name} add-child-retry ${JSON.stringify(ratios)}`)
      for (const [name, r] of Object.entries(ratios)) expect(r, name).toBeGreaterThanOrEqual(4.5)
      failing = false
      await retry.click()
      // Retry unmounts on click; focus goes to the dialog heading, not <body>.
      await expect(dialog.getByRole('heading', { level: 2 })).toBeFocused()
      await expect(dialog.getByLabel('Title')).toBeVisible()
    })
  })
}

// #3492: the checklist's pointer opens the switch and is gone once it is on, so closing Settings must not drop
// focus to <body>. Real card sheet, real Settings.
test('turning child cards on from a card\'s checklist returns focus to the checklist heading', async ({ page }) => {
  await routeAuth(page)
  await routeBoard(page, ADMIN_BOARD)
  const me = JSON.stringify({ ...USER, has_completed_tour: true, dismissed_notices: ['moved_board_actions', 'moved_view', 'upgrade_line', 'upgrade_line_admin'] })
  for (const path of ['me', 'user']) {
    await page.route(`**/api/v1/auth/${path}/`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: me }))
  }
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|relations|activity|movements|blocks)\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await page.route(`**/api/v1/boards/${ADMIN_BOARD.id}/cards/${CARD.id}/checklist/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 1, text: 'Order badges', is_checked: false, position: 0, created_by: null, assignee: null, due_date: null }]) }))
  await page.route(`**/api/v1/boards/${ADMIN_BOARD.id}/children-setting-blockers/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ child_cards: 0, parent_cards: 0, default_of: [] }) }))
  await page.route(`**/api/v1/boards/${ADMIN_BOARD.id}/default-child-board-options/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ boards: [] }) }))
  await page.route(`**/api/v1/boards/${ADMIN_BOARD.id}/`, (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...ADMIN_BOARD, ...route.request().postDataJSON() }) })
  })
  await page.goto(`/boards/${ADMIN_BOARD.id}`)
  await page.getByText(CARD.title).first().click()
  // Progress, which holds the checklist, starts collapsed.
  await page.getByRole('heading', { level: 3, name: /^Progress/ }).getByRole('button').click()
  const pointer = page.getByTestId('child-cards-pointer')
  await pointer.getByRole('button', { name: 'Set up child cards' }).click()
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  const childSwitch = dialog.getByTestId('children-switch')
  await childSwitch.click()
  await expect(childSwitch).toHaveAttribute('aria-checked', 'true')
  await expect(pointer).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('[data-card-checklist-toggle]')).toBeFocused()
})
