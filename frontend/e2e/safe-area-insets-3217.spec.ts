// #3217 — the viewport meta carries viewport-fit=cover, and every full-bleed phone surface pads past the notch and the
// home indicator. Chromium has no notch, but CDP's Emulation.setSafeAreaInsetsOverride sets env(safe-area-inset-*), so
// these measure real computed padding. Each assertion fails if the env() padding is removed from its surface.
import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_USER, CARD, USER } from './fixtures/board'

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
      // #3530: the phone bar under the Card tab's composer owns the inset (max(8px, inset)); the composer pads its 4px floor only.
      await expect(page.getByTestId('card-tab-composer')).toBeVisible()
      expect(await pad(page, 'card-phone-bar', 'Bottom')).toBeGreaterThanOrEqual(BOTTOM)
      expect(await pad(page, 'card-tab-composer', 'Bottom')).toBeLessThan(BOTTOM)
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

  test('the card sheet body with no composer and a Settings page scroll end clear the home indicator at 390x844', async ({ page }) => {
    await routeBoard(page, { ...BOARD_FULL, cards_can_have_children: true } as typeof BOARD_FULL) // shows the Children tab
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.getByText(CARD.title).first().click()
    await expect(page.getByTestId('card-detail-dialog')).toHaveAttribute('data-sheet-mode', 'fullscreen')
    // Children has no composer below it, so the scroll body itself owns the inset.
    await page.getByRole('tab', { name: /^Children/ }).click()
    const body = page.getByRole('tabpanel', { name: 'Children' })
    expect(await body.evaluate((n) => parseFloat(getComputedStyle(n).paddingBottom))).toBeGreaterThanOrEqual(BOTTOM)
    await page.keyboard.press('Escape')

    await page.goto('/settings')
    await expect(page.getByLabel('First name')).toBeVisible({ timeout: 10_000 })
    const frame = page.locator('[data-layout] > div').first()
    expect(await frame.evaluate((n) => parseFloat(getComputedStyle(n).paddingBottom))).toBeGreaterThanOrEqual(BOTTOM)
  })

  test('on the card sheet\'s Comments and history tab the pinned Archive and Delete footer owns the inset (#3539)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.getByText(CARD.title).first().click()
    const sheet = page.getByTestId('card-detail-dialog')
    await expect(sheet).toHaveAttribute('data-sheet-mode', 'fullscreen')
    await sheet.getByRole('tab', { name: /^Comments and history/ }).click()
    const footer = sheet.getByTestId('card-sheet-footer')
    await expect(footer).toBeVisible()
    expect(await pad(page, 'card-sheet-footer', 'Bottom')).toBe(BOTTOM)
    // Padded once: the composer above keeps only its own 16px.
    const composer = sheet.getByTestId('comment-composer-thread').locator('..')
    expect(await composer.evaluate((n) => parseFloat(getComputedStyle(n).paddingBottom))).toBeLessThan(BOTTOM)
    const del = (await footer.getByRole('button', { name: 'Delete card' }).boundingBox())!
    await expect.poll(async () => { const b = (await footer.boundingBox())!; return b.y + b.height }).toBeLessThanOrEqual(844)
    expect(del.y + del.height).toBeLessThanOrEqual(844 - BOTTOM)
  })

  test('the insets are inert (zero) when the emulation is cleared, so the floors alone apply', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, bottom: 0, right: 0 } })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    expect(await page.getByRole('banner').evaluate((n) => parseFloat(getComputedStyle(n).paddingTop))).toBeLessThan(TOP)
    // The landscape side inset on #root (#3254) is 0 too, so the banner still spans the screen.
    expect((await page.getByRole('banner').boundingBox())!.x).toBe(0)

    // The max-sm floors alone: the card sheet's composer keeps its 4px (the bar below owns the inset), and its header its 8px (16px before #3530 tightened the phone header).
    await page.getByText(CARD.title).first().click()
    const sheet = page.getByTestId('card-detail-dialog')
    await expect(sheet).toHaveAttribute('data-sheet-mode', 'fullscreen')
    expect(await pad(page, 'card-tab-composer', 'Bottom')).toBe(4)
    expect(await sheet.locator('div.border-b').first().evaluate((n) => parseFloat(getComputedStyle(n).paddingTop))).toBe(8)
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

  test('the parent picker sheet fits below the top inset with its footer on screen, keyboard down and up, at 390x844', async ({ page }) => {
    // The backdrop pads the top inset and the sheet is as tall as visualViewport, so the sheet must subtract the
    // inset from that height or it runs 47px past the screen bottom and Cancel/Link are off screen.
    const board = { ...BOARD_FULL, current_user_role: 'admin' as const, cards_can_have_children: false, cards: [{ ...CARD, parent: null }] }
    await routeBoard(page, board)
    await page.route(`**/api/v1/boards/${board.id}/parent-boards/`, (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [{ id: 9, name: 'Roadmap', parent_name_singular: '', parent_name_plural: '' }] }) }))
    await page.route(`**/api/v1/boards/${board.id}/cards/${CARD.id}/parent-candidates/**`, (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [] }) }))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/boards/${board.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.getByText(CARD.title).first().click()
    await page.getByRole('button', { name: 'Link a parent' }).click()
    const picker = page.getByTestId('parent-card-picker')
    await expect(picker).toBeVisible()
    const box = (await picker.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(TOP)
    expect(box.y + box.height).toBeLessThanOrEqual(844)
    const cancel = (await picker.getByRole('button', { name: 'Cancel' }).boundingBox())!
    expect(cancel.y + cancel.height).toBeLessThanOrEqual(844 - BOTTOM)
    // The footer pads past the home indicator, its py-4 floor kept.
    expect(await pad(page, 'parent-picker-footer', 'Bottom')).toBeGreaterThanOrEqual(BOTTOM)

    // Keyboard up: only visualViewport shrinks (see card-parent-link-2441.spec.ts). The footer's inset with the keyboard up is e2e/soft-keyboard-insets-3256.spec.ts.
    await page.evaluate(() => {
      const vv = window.visualViewport!
      Object.defineProperty(vv, 'height', { configurable: true, get: () => 420 })
      vv.dispatchEvent(new Event('resize'))
    })
    await expect.poll(async () => { const b = (await picker.boundingBox())!; return b.y + b.height }).toBeLessThanOrEqual(420)
    const cancelUp = (await picker.getByRole('button', { name: 'Cancel' }).boundingBox())!
    expect(cancelUp.y + cancelUp.height).toBeLessThanOrEqual(420)
  })

  test('a sticky SaveBar and the Groups phone New group bar sit flush with the screen bottom: the frame padding below them is cancelled', async ({ page }) => {
    // Both bars pad the home-indicator inset themselves; a sticky bar cannot pass its containing block, so the shell
    // frame's own max(floor, inset) bottom padding must be cancelled or the inset doubles below the bar.
    const scrollEnd = () => page.evaluate(() => { document.querySelectorAll('main').forEach((m) => { m.scrollTop = m.scrollHeight }) })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/settings')
    await expect(page.getByLabel('First name')).toBeVisible({ timeout: 10_000 })
    await page.getByLabel('First name').fill('Zed3217')
    const bar = page.getByRole('status').filter({ hasText: 'unsaved profile changes' }).locator('..')
    await expect(bar).toBeVisible()
    await scrollEnd()
    expect(Math.round((await bar.boundingBox())!.y + (await bar.boundingBox())!.height)).toBe(844)

    const mk = (id: number, name: string) => ({
      id, name, parent: null, parent_name: null, owner: BOARD_USER, description: '', member_preview: [], member_count: 1, board_count: 0,
      subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: true, health_status: null, effective_health_status: null,
      health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null,
      health_review_due_at: null, shared_labels: [], allowed_priorities: [], default_board_member_role: 'member', created_at: '2024-01-01T00:00:00Z',
      current_user_role: 'admin', current_user_role_source: null,
    })
    const list = [mk(1, 'Acme'), mk(2, 'Design')]
    await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 2, results: list }) }))
    await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, previous: null, results: [] }) }))
    await page.routeWebSocket(/\/ws\//, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
    await page.goto('/groups')
    const newGroup = page.getByRole('button', { name: '+ New group' })
    await expect(newGroup).toBeVisible({ timeout: 10_000 })
    await scrollEnd()
    const gb = (await newGroup.locator('..').boundingBox())!
    expect(Math.round(gb.y + gb.height)).toBe(844)
  })

  test('the Admin Transfer dialog pads the bottom inset once: nothing of the body pads below its pinned footer', async ({ page }) => {
    // ModalWrapper pads a max-sm:inset-0 body by the inset and the sticky footer pads it too; scrolled to the end, the
    // body must end at the footer rather than float a second inset below it.
    const owned = [{ id: 40, uid: 'boarduid00040', name: 'Ops' }, { id: 41, uid: 'boarduid00041', name: 'Web' }]
    const user = (id: number, username: string, ownedBoards: typeof owned) => ({
      id, username, email: `${username}@example.com`, display_name: username, first_name: username, last_name: '', avatar_url: '',
      is_active: true, is_site_admin: id === 1, can_access_all_content: false, is_superuser: false, must_change_password: false,
      has_completed_tour: true, date_joined: '2024-01-01T00:00:00Z', owned_boards: ownedBoards,
    })
    await page.route('**/api/v1/auth/user/', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_USER, is_site_admin: true }) }))
    await page.route('**/api/v1/admin/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, offset: 0, page_size: 50, results: [] }) }))
    await page.route('**/api/v1/admin/users/**', (r) => r.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ count: 2, offset: 0, page_size: 50, results: [user(1, 'testuser', []), user(5, 'bob', owned)] }),
    }))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/admin?tab=users')
    await page.getByRole('button', { name: 'More actions for bob' }).click()
    await page.getByRole('dialog', { name: 'bob' }).getByRole('button', { name: /Transfer boards and deactivate…/ }).click()
    const modal = page.getByRole('dialog', { name: 'Transfer boards & deactivate' })
    await expect(modal).toBeVisible()
    await modal.evaluate((n) => { n.scrollTop = n.scrollHeight })
    const footer = modal.getByTestId('transfer-deactivate-footer')
    expect(await pad(page, 'transfer-deactivate-footer', 'Bottom')).toBeGreaterThanOrEqual(12 + BOTTOM)
    // The ModalWrapper body (footer -> content div -> body) ends where the footer ends: no second inset below it.
    const gap = await footer.evaluate((n) => n.parentElement!.parentElement!.getBoundingClientRect().bottom - n.getBoundingClientRect().bottom)
    expect(Math.abs(gap)).toBeLessThanOrEqual(1)
  })
})

// #3254 — landscape on a notched phone: the notch sits over the left or right edge and the viewport is wider than
// max-sm, so the phone-only padding never applies. #root pads both side insets once for every in-flow surface; a
// position: fixed surface pads its own edge.
test.describe('landscape left and right safe-area insets (#3254)', () => {
  const SIDE = 47 // iOS reports the notch inset on both sides in landscape
  const LAND_BOTTOM = 21
  const [W, H] = [844, 390]

  test.beforeEach(async ({ page }) => {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: SIDE, bottom: LAND_BOTTOM, right: SIDE } })
    await page.setViewportSize({ width: W, height: H })
    await routeAuth(page)
  })

  test(`the menu button, the board columns and the docked card panel clear both side insets at ${W}x${H}`, async ({ page }) => {
    await routeBoard(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })

    const banner = page.getByRole('banner')
    const menu = (await banner.getByRole('button', { name: 'Open navigation' }).boundingBox())!
    expect(menu.x).toBeGreaterThanOrEqual(SIDE)
    const bar = (await banner.boundingBox())!
    expect(bar.x + bar.width).toBeLessThanOrEqual(W - SIDE + 0.5)

    const scroller = (await page.locator('[data-board-scroll]').boundingBox())!
    expect(scroller.x).toBeGreaterThanOrEqual(SIDE)
    expect(scroller.x + scroller.width).toBeLessThanOrEqual(W - SIDE + 0.5)

    // The docked card panel is fixed to the right edge, so #root's padding does not reach it: it pads that edge itself.
    await page.getByText(CARD.title).first().click()
    const sheet = page.getByTestId('card-detail-dialog')
    await expect(sheet).toHaveAttribute('data-sheet-mode', 'docked')
    expect(await sheet.evaluate((n) => parseFloat(getComputedStyle(n).paddingRight))).toBeGreaterThanOrEqual(SIDE)
    const close = (await sheet.getByRole('button', { name: /^Close/ }).first().boundingBox())!
    expect(close.x + close.width).toBeLessThanOrEqual(W - SIDE)
  })

  test(`the public share-link header clears both side insets at ${W}x${H}`, async ({ page }) => {
    const token = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f3254' // gitleaks:allow -- fake share token for a mocked route, not a credential
    const board = {
      uid: 'shareuid3254', name: 'Shared landscape board', swimlanes: [], labels: [], cards: [], computed_values: [],
      columns: [{ id: 1, uid: 'col1', name: 'Todo', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: false, is_done: false }],
    }
    await page.route(`**/api/share/${token}/`, (route) => route.fulfill({ json: board }))
    await page.goto(`/share/${token}`)
    const header = page.getByTestId('share-board-page').locator('header').first()
    await expect(header).toContainText('Shared landscape board')
    const box = (await header.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(SIDE)
    expect(box.x + box.width).toBeLessThanOrEqual(W - SIDE + 0.5)
  })

  test('the toast region clears both side insets at 812x375, under its 820px full-width breakpoint', async ({ page }) => {
    await page.setViewportSize({ width: 812, height: 375 })
    const blocked = { ...CARD, is_blocked: true, blocked_at: new Date(Date.now() - 3 * 86400 * 1000).toISOString(), blocked_reason: 'Waiting' }
    await routeBoard(page, { ...BOARD_FULL, cards: BOARD_FULL.cards.map((c) => (c.id === CARD.id ? blocked : c)) })
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(blocked) }))
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/unblock/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...CARD, version: CARD.version + 1 }) }))
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().click()
    const dialog = page.locator('[role="dialog"]')
    await expect(dialog.getByTestId('card-blocked-banner')).toBeVisible({ timeout: 5_000 })
    await dialog.getByRole('button', { name: 'Unblock', exact: true }).click()
    await dialog.getByRole('button', { name: 'Unblock card' }).click()
    // A fixed region is placed against the viewport, so the notch would cover its edge (and an Undo button) unless it pads itself.
    const region = page.getByTestId('toast-region')
    await expect(region).toBeVisible()
    // At 812 the 28rem cap centers the stack well inside the insets, so the box alone cannot prove the rule; the
    // region's own left and right offsets must be at least the insets (they decide where it sits once it is wider).
    const [l, r] = await region.evaluate((n) => [parseFloat(getComputedStyle(n).left), parseFloat(getComputedStyle(n).right)])
    expect(l).toBeGreaterThanOrEqual(SIDE)
    expect(r).toBeGreaterThanOrEqual(SIDE)
  })

  test(`a centered modal backdrop pads both side insets at ${W}x${H}`, async ({ page }) => {
    await routeBoard(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Shift+?')
    const backdrop = page.getByRole('dialog').first().locator('xpath=ancestor::div[@role="presentation"][1]')
    await expect(backdrop).toBeVisible()
    const [l, r] = await backdrop.evaluate((n) => [parseFloat(getComputedStyle(n).paddingLeft), parseFloat(getComputedStyle(n).paddingRight)])
    expect(l).toBeGreaterThanOrEqual(SIDE)
    expect(r).toBeGreaterThanOrEqual(SIDE)
  })
})

// #3255 — the onboarding tour's tooltip is placed in JavaScript and its full-screen step card is centered in a fixed
// backdrop; both must stay inside the safe area, in portrait (notch and home indicator) and landscape (side notches).
test.describe('the onboarding tour stays inside the safe area (#3255)', () => {
  async function freshUser(page: Page) {
    await routeAuth(page)
    const fresh = { ...USER, has_completed_tour: false }
    await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fresh) }))
    await page.route('**/api/v1/auth/me/', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...fresh, has_completed_tour: route.request().method() === 'PATCH' }) }))
    await routeBoard(page)
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/**`, (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.includes('/timeline/')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, previous: null, results: [] }) })
      if (url.pathname.endsWith(`/cards/${CARD.id}/`)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CARD) })
      if (url.pathname.endsWith('/stage-history/')) return route.fallback()
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
    })
  }

  const CASES = [
    { name: 'portrait', w: 390, h: 844, insets: { top: TOP, right: 0, bottom: BOTTOM, left: 0 } },
    { name: 'landscape', w: 844, h: 390, insets: { top: 0, right: 47, bottom: 21, left: 47 } },
  ] as const

  for (const c of CASES) {
    test(`every tour step sits inside the insets, ${c.name} ${c.w}x${c.h}`, async ({ page }) => {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: c.insets })
      await page.setViewportSize({ width: c.w, height: c.h })
      await freshUser(page)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      const inside = async (box: { x: number; y: number; width: number; height: number }, what: string) => {
        expect(box.y, `${what} top`).toBeGreaterThanOrEqual(c.insets.top)
        expect(box.y + box.height, `${what} bottom`).toBeLessThanOrEqual(c.h - c.insets.bottom + 0.5)
        expect(box.x, `${what} left`).toBeGreaterThanOrEqual(c.insets.left)
        expect(box.x + box.width, `${what} right`).toBeLessThanOrEqual(c.w - c.insets.right + 0.5)
      }
      const tooltip = page.getByTestId('tour-tooltip')
      // #975: every step is a spotlight tooltip (the full-screen pan step left the tour).
      await expect(tooltip).toBeVisible({ timeout: 10_000 })
      let steps = 0
      for (let i = 0; i < 12; i++) {
        await expect(tooltip).toBeVisible()
        const counter = tooltip.getByText(/^Step \d+ of \d+$/)
        const before = await counter.textContent()
        await inside((await tooltip.boundingBox())!, `tooltip at ${before}`)
        steps++
        const primary = tooltip.getByRole('button', { name: /^(Next|Open card|Done)$/ })
        const label = await primary.textContent()
        await primary.click()
        if (label === 'Done') break
        await expect(counter).not.toHaveText(before ?? '')
      }
      expect(steps).toBeGreaterThanOrEqual(4)
    })
  }
})
