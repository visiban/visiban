import { test, expect } from './fixtures/test'
import type { Locator, Page } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO, SWIMLANE } from './fixtures/board'

test.describe('card detail', () => {
  // Desktop Chrome is exactly 1280px wide, the anchored/docked boundary of the
  // card detail sheet (#1914). Pin a viewport that is unambiguously anchored.
  test.use({ viewport: { width: 1600, height: 900 } })

  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
    // Card detail endpoint returns the full card shape.
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CARD) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/movements/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/comments/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
    // #967: the sheet fetches the first History page (with counts) on open.
    // A test that needs entries registers its own timeline route, which wins.
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/timeline/**`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, previous: null, results: [] }) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/activity/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/checklist/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/attachments/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
    // CardRelationsSection fetches this unconditionally on mount. Without a
    // mock it falls through to the real backend at localhost:8000 (reachable
    // in this dev environment) and gets a 401, which trips the app's
    // logout-on-401 handling and bounces the whole page to the sign-in
    // screen — every test in this file failed at the dialog-visible
    // assertion until this was added, not just the ones #1401 touched.
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/relations/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
    // Block history (#1149): the block section fetches it on open, same 401 trap.
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/blocks/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
  })

  test('opens card detail when a card is clicked', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.getByText(CARD.title).first().click()
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5_000 })
    // Description should be rendered.
    await expect(page.getByText(CARD.description)).toBeVisible({ timeout: 5_000 })
  })

  // Replaces the former "shows the card description in the detail panel" test,
  // which only re-asserted what "opens card detail" above already covers.
  // This exercises the edit → PATCH payload → reopen → persisted-value flow
  // that was previously missing: the old version of this test asserted only
  // that the new title became visible, which an optimistic-only local update
  // (with no real PATCH, or the wrong PATCH body) would also satisfy.
  test('updates the card title inline, sends the correct PATCH body, and persists across reopen', async ({ page }) => {
    const updatedCard = { ...CARD, title: 'Updated title' }
    let patchRequestBody: unknown = null
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/`, async (route) => {
      if (route.request().method() === 'PATCH') {
        patchRequestBody = JSON.parse(route.request().postData() ?? '{}')
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(updatedCard) })
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CARD) })
    })

    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().click()
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5_000 })

    // Find the title field in the detail panel and update it.
    const titleField = page.locator('#card-detail-title')
    await titleField.fill('Updated title')
    await titleField.press('Enter')

    // Assert the actual PATCH payload (api/cards.ts updateCard) — only the
    // title field should be sent.
    await expect.poll(() => patchRequestBody, { timeout: 5_000 }).toEqual({ title: 'Updated title' })

    await expect(page.getByText('Updated title').first()).toBeVisible({ timeout: 5_000 })

    // Reopen the card and assert the persisted representation. CardDetail's
    // `card` prop comes from the board's in-memory card list (updated via the
    // PATCH response above, not a fresh GET /cards/{id}/ — there is no such
    // fetch on open), so this proves the server response actually landed in
    // board state rather than only in a transient local edit.
    await page.getByRole('button', { name: 'Close' }).click()
    await expect(page.locator('[role="dialog"]')).toHaveCount(0)
    await page.getByText('Updated title').first().click()
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('#card-detail-title')).toHaveValue('Updated title')
  })

  test('unified activity timeline renders a move entry', async ({ page }) => {
    // Feed a canned timeline response so the History tab has something to render.
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/timeline/**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          count: 1,
          next: null,
          results: [
            {
              kind: 'move',
              ts: '2026-04-20T09:00:00Z',
              event_type: 'card_moved',
              actor: { id: 1, username: 'testuser', display_name: 'Test User', avatar_url: '' },
              data: {
                id: 500,
                card: CARD.id,
                from_column: 1,
                from_column_name: 'To Do',
                to_column: 2,
                to_column_name: 'Done',
                user: { id: 1, username: 'testuser', display_name: 'Test User', avatar_url: '' },
                created_at: '2026-04-20T09:00:00Z',
              },
            },
          ],
        }),
      }),
    )

    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().click()
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5_000 })

    await page.getByRole('tab', { name: /^Comments and history/ }).click()

    // The timeline dot/label pair should render the move as "From → To"; scope
    // to the dialog so we don't collide with the "Done" column header on the
    // board behind the open card detail.
    const dialog = page.locator('[role="dialog"]')
    await expect(dialog.getByText('To Do → Done')).toBeVisible({ timeout: 5_000 })
  })

  test('two tabs: counts in the name, arrow keys, and Last activity jumps to Comments and history (#967, #2905)', async ({ page }) => {
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/timeline/**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          count: 3, next: null, previous: null,
          counts: { move: 2, gate: 0, comment: 1, field: 0, checklist: 0, attachment: 0, system: 0 },
          results: [{
            id: 501, kind: 'move', ts: new Date(Date.now() - 2 * 3600_000).toISOString(), event_type: 'move',
            imported_from_username: null,
            actor: { id: 1, username: 'jordan', display_name: 'Jordan', avatar_url: '' },
            data: { id: 501, from_column: 1, from_column_name: 'To Do', to_column: 2, to_column_name: 'Review' },
          }],
        }),
      }),
    )
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().click()
    const dialog = page.locator('[role="dialog"]')
    await expect(dialog).toBeVisible({ timeout: 5_000 })

    // The browser's accessible name keeps the count, separated by a comma.
    // Timeline total 3 with one comment, the thread empty: 3 - 1 + 0.
    await expect(dialog.getByRole('tab', { name: 'Comments and history, 2', exact: true })).toBeVisible()
    await expect(dialog.getByRole('tab', { name: 'Card', exact: true })).toHaveAttribute('aria-selected', 'true')

    await dialog.getByRole('tab', { name: 'Card', exact: true }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(dialog.getByRole('tab', { name: /^Comments and history/ })).toBeFocused()
    await expect(dialog.getByRole('tab', { name: /^Comments and history/ })).toHaveAttribute('aria-selected', 'true')
    await expect(dialog.getByText('No comments yet')).toBeVisible()
    await page.keyboard.press('Home')
    await expect(dialog.getByRole('tab', { name: 'Card', exact: true })).toBeFocused()

    const line = dialog.getByRole('button', { name: /^Last activity: Jordan moved to Review/ })
    await line.click()
    await expect(dialog.getByRole('tab', { name: /^Comments and history/ })).toHaveAttribute('aria-selected', 'true')
    await expect(dialog.getByRole('tabpanel').getByRole('listitem').first()).toBeFocused()
    // Three type toggles (#2905): Comments (the thread above), Moves (column and sub-column moves), Field changes.
    const show = dialog.getByRole('group', { name: 'Show' })
    await expect(show.getByRole('button')).toHaveCount(3)
    await expect(show.getByRole('button', { name: /^Moves/ })).toHaveAttribute('aria-pressed', 'true')
    await expect(show.getByRole('button', { name: /^Moves/ })).toContainText('2')
  })

  test('key facts: each fact jumps to its field and moves focus there (#1916)', async ({ page }) => {
    const card = { ...CARD, due_date: '2999-01-01', assignee: BOARD_FULL.owner }
    await routeBoard(page, { ...BOARD_FULL, cards: [card] } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().click()
    const dialog = page.locator('[role="dialog"]')
    await expect(dialog).toBeVisible({ timeout: 5_000 })

    const facts = dialog.getByRole('list', { name: 'Key facts' })
    await expect(facts.getByRole('button')).toHaveCount(3)

    // From another tab, a fact returns to Card and lands focus on the field.
    await dialog.getByRole('tab', { name: /^Comments and history/ }).click()
    await facts.getByRole('button', { name: /Go to Due date/ }).click()
    await expect(dialog.getByRole('tab', { name: 'Card', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(dialog.getByLabel('Due date', { exact: true }).first()).toBeFocused()

    await facts.getByRole('button', { name: /Go to Assignee/ }).click()
    await expect(dialog.locator('[data-fact-section="assignee"] button').first()).toBeFocused()

    // The Column fact opens the same Move popover as the Move button.
    await facts.getByRole('button', { name: /^Move card: in / }).click()
    await expect(page.locator('[data-move-popover]')).toBeVisible()
    await expect(page.locator('[data-move-popover] :focus')).toHaveCount(1)
    // A body scroll leaves the header's Move button in place, so it must not
    // dismiss the popover (#1171). On a slow runner the Assignee jump's smooth
    // scroll is still firing here; this makes that race deterministic.
    await dialog.locator('[role="tabpanel"]').evaluate((el) => {
      el.scrollTop += 50
      el.dispatchEvent(new Event('scroll'))
    })
    await expect(page.locator('[data-move-popover]')).toBeVisible()
  })

  for (const width of [320, 390, 768]) {
    test(`first screen: Pinned strip and unset-fact buttons fit at ${width}px (#2905)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      const pin = (id: number, title: string) => ({ id, url: `https://example.com/${id}`, title, description: '', pinned_at: `2026-12-0${id}T00:00:00Z`, position: id, created_by: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' })
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/references/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([pin(1, 'A rather long pinned document title for the strip'), pin(2, 'Design'), pin(3, 'Runbook')]) }),
      )
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.getByText(CARD.title).first().click()
      const dialog = page.locator('[role="dialog"]')
      await expect(dialog).toBeVisible({ timeout: 5_000 })

      const facts = dialog.getByRole('list', { name: 'Key facts' })
      await expect(facts.getByRole('button', { name: 'Assign to me' })).toBeVisible()
      const strip = dialog.getByTestId('card-pinned-strip')
      await expect(strip).toBeVisible()
      await expect(strip.getByRole('link')).toHaveCount(2)
      await expect(strip.getByRole('button', { name: '+1 more in Links and files' })).toBeVisible()
      // The strip wraps inside the sheet and never overflows its width.
      const box = await strip.boundingBox()
      const sheet = await dialog.boundingBox()
      expect(box && sheet && box.x + box.width <= sheet.x + sheet.width + 1).toBe(true)
      // Phone touch targets: the "+N more" control is at least 44px tall below 640px.
      if (width <= 640) {
        const more = await strip.getByRole('button').boundingBox()
        expect(more!.height).toBeGreaterThanOrEqual(44)
      }
    })
  }

  test('first screen: opening the Set weight hint does not shrink the body at 320x568 (#2905)', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    const board = { ...BOARD_FULL, enforce_weight_limits: true, columns: BOARD_FULL.columns.map((c) => ({ ...c, weight_limit: 20 })) } as unknown as typeof BOARD_FULL
    await routeBoard(page, board)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().click()
    const dialog = page.locator('[role="dialog"]')
    await expect(dialog).toBeVisible({ timeout: 5_000 })
    const panel = dialog.getByRole('tabpanel')
    const before = (await panel.boundingBox())!
    await dialog.getByRole('list', { name: 'Key facts' }).getByRole('button', { name: 'Set weight' }).click()
    // The hint lives inside the scrolling body, so the fixed header (and the body's height) is unchanged.
    await expect(panel.getByTestId('card-weight-prompt')).toBeVisible()
    const after = (await panel.boundingBox())!
    expect(after.height).toBeGreaterThanOrEqual(before.height - 1)
  })

  test.describe('first screen on a coarse-pointer tablet (#2905)', () => {
    test.use({ hasTouch: true, isMobile: true })
    test('first screen: Pinned strip chips and weight hint buttons are 44px at 768px', async ({ page }) => {
      await page.setViewportSize({ width: 768, height: 1024 })
      const board = { ...BOARD_FULL, enforce_weight_limits: true, columns: BOARD_FULL.columns.map((c) => ({ ...c, weight_limit: 20 })) } as unknown as typeof BOARD_FULL
      await routeBoard(page, board)
      const pin = (id: number, title: string) => ({ id, url: `https://example.com/${id}`, title, description: '', pinned_at: `2026-12-0${id}T00:00:00Z`, position: id, created_by: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' })
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/references/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([pin(1, 'Spec'), pin(2, 'Design'), pin(3, 'Runbook')]) }),
      )
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.getByText(CARD.title).first().click()
      const dialog = page.locator('[role="dialog"]')
      await expect(dialog).toBeVisible({ timeout: 5_000 })
      const strip = dialog.getByTestId('card-pinned-strip')
      await expect(strip.getByRole('link')).toHaveCount(2)
      for (const target of [...await strip.getByRole('link').all(), strip.getByRole('button', { name: '+1 more in Links and files' })]) {
        expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      }
      await dialog.getByRole('list', { name: 'Key facts' }).getByRole('button', { name: 'Set weight' }).click()
      const prompt = dialog.getByTestId('card-weight-prompt')
      await expect(prompt).toBeVisible()
      for (const target of await prompt.getByRole('button').all()) {
        expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      }
    })
  })

  test.describe('key facts row on a short window (#1916)', () => {
    // A short window is one whose anchored sheet is about 440px tall. The sheet starts below the board
    // chrome, which grew by tier 2's 49px row with the two-tier toolbar (#2763), so the window that gives
    // that sheet is 650px tall now, not 600px.
    test.use({ viewport: { width: 1366, height: 650 } })

    test('collapses to one line plus +N and leaves the body at least half the sheet', async ({ page }) => {
      const defs = [0, 1, 2, 3, 4].map((i) => ({
        id: 900 + i, uid: `cfuid0000${900 + i}`, name: `Field${i}`, field_type: 'text', choices: [], position: i, show_on_card: true,
        is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {},
        created_at: '2026-01-01T00:00:00Z',
      }))
      const long = 'x'.repeat(40)
      const card = {
        ...CARD, due_date: '2999-01-01', assignee: BOARD_FULL.owner,
        custom_field_values: defs.map((d) => ({ field_definition: d.id, value: long })),
      }
      await routeBoard(page, { ...BOARD_FULL, cards: [card], custom_field_definitions: defs } as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.getByText(CARD.title).first().click()
      const dialog = page.locator('[role="dialog"]')
      await expect(dialog).toBeVisible({ timeout: 5_000 })
      const facts = dialog.getByRole('list', { name: 'Key facts' })
      await expect(facts.locator('[data-fact-more]')).toHaveCount(1)

      // One line: every visible chip (and +N) shares one top.
      const tops = await facts.locator('li:not([hidden])').evaluateAll((els) => els.map((el) => (el as HTMLElement).offsetTop))
      // Chips differ by a pixel or two in height; a new line is a jump of a chip.
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(8)

      const dialogBox = (await dialog.boundingBox())!
      const bodyBox = (await dialog.getByRole('tabpanel').boundingBox())!
      // The Card tab's pinned composer (#3198) sits under the scrolling body: the writing area counts with it.
      const composerBox = (await dialog.getByTestId('card-tab-composer').boundingBox())!
      expect(bodyBox.height + composerBox.height).toBeGreaterThanOrEqual(dialogBox.height * 0.5)
    })
  })

  test.describe('key facts row on a phone (#1916)', () => {
    test.use({ viewport: { width: 375, height: 667 } })

    const pinned = (id: number, name: string, position: number) => ({
      id, uid: `cfuid0000${id}`, name, field_type: 'text', choices: [], position, show_on_card: true,
      is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {},
      created_at: '2026-01-01T00:00:00Z',
    })

    async function openWith(page: Page, values: string[]) {
      const defs = values.map((_, i) => pinned(900 + i, `Field${i}`, i))
      const card = {
        ...CARD, due_date: '2999-01-01', assignee: BOARD_FULL.owner,
        custom_field_values: values.map((v, i) => ({ field_definition: 900 + i, value: v })),
      }
      await routeBoard(page, { ...BOARD_FULL, cards: [card], custom_field_definitions: defs } as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.getByText(CARD.title).first().click()
      const dialog = page.locator('[role="dialog"]')
      await expect(dialog).toBeVisible({ timeout: 5_000 })
      return dialog.getByRole('list', { name: 'Key facts' })
    }

    test('an assignee, a due date and two short pinned fields all stay visible, with no +N', async ({ page }) => {
      const facts = await openWith(page, ['a', 'b'])
      await expect(facts.getByRole('button', { name: /Go to Assignee/ })).toBeVisible()
      await expect(facts.getByRole('button', { name: /Go to Due date/ })).toBeVisible()
      await expect(facts.getByRole('button', { name: /Go to Field0/ })).toBeVisible()
      await expect(facts.getByRole('button', { name: /Go to Field1/ })).toBeVisible()
      await expect(facts.locator('[data-fact-more]')).toHaveCount(0)
    })

    test('long pinned values stay as 48px rows with no +N (#2905 revises the #1916 phone rule)', async ({ page }) => {
      const long = 'x'.repeat(40)
      const facts = await openWith(page, [long, long, long, long, long])
      await expect(facts.locator('[data-fact-more]')).toHaveCount(0)
      await expect(facts.locator('li[data-fact-index][hidden]')).toHaveCount(0)
      await expect(facts.getByRole('button', { name: /Go to Due date/ })).toBeVisible()
      const first = await facts.getByRole('button', { name: /Go to Field0/ }).boundingBox()
      expect(first?.height ?? 0).toBeGreaterThanOrEqual(47.5)
    })
  })

  test('unblocking shows the outcome as a success toast that clears itself (#2060)', async ({ page }) => {
    const blockedAt = new Date(Date.now() - (3 * 86400 + 5 * 3600 + 60) * 1000).toISOString()
    const blocked = { ...CARD, is_blocked: true, blocked_at: blockedAt, blocked_reason: 'Waiting on vendor' }
    await routeBoard(page, { ...BOARD_FULL, cards: BOARD_FULL.cards.map((c) => (c.id === CARD.id ? blocked : c)) })
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(blocked) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/unblock/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...CARD, version: CARD.version + 1 }) }),
    )

    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().click()
    const dialog = page.locator('[role="dialog"]')
    await expect(dialog.getByTestId('card-blocked-banner')).toBeVisible({ timeout: 5_000 })
    await dialog.getByRole('button', { name: 'Unblock', exact: true }).click()
    await dialog.getByRole('button', { name: 'Unblock card' }).click()

    const toast = page.getByRole('region', { name: 'Notifications' }).getByTestId('unblock-toast')
    await expect(toast).toBeVisible()
    await expect(toast).toContainText(`Unblocked "${CARD.title}" after 3d 5h`)
    await expect(dialog.getByTestId('card-blocked-banner')).toHaveCount(0)
    // success: 4 s, then it leaves on its own.
    await expect(toast).toHaveCount(0, { timeout: 8_000 })
  })

  // The Move-blocked toast is outside the panel's focus trap (#1732; there is
  // no backdrop since #1914, but the trap stands), so an admin overrides a
  // limit from the Move popover itself (#1772). Keyboard-only from the failure
  // on: the override must be reachable with Tab inside the trap.
  test('admin overrides a WIP limit from the Move popover by keyboard', async ({ page }) => {
    const moveUrls: string[] = []
    await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/move\/(\?.*)?$/, (route) => {
      const url = route.request().url()
      moveUrls.push(url)
      if (url.includes('force=true')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ card: { ...CARD, column: COLUMN_DONE.id, position: 0, version: CARD.version + 1 } }),
        })
      }
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'wip_limit_exceeded', column_name: COLUMN_DONE.name, current_count: 3, wip_limit: 3 }),
      })
    })

    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().click()
    const dialog = page.locator('[role="dialog"]')
    await expect(dialog).toBeVisible({ timeout: 5_000 })

    await dialog.getByRole('button', { name: /^Move card: in / }).click()
    const popover = dialog.locator('div.fixed.w-64')
    await expect(popover.getByText('Move to')).toBeVisible()
    await popover.getByRole('combobox').filter({ hasText: COLUMN_TODO.name }).click()
    await page.getByRole('option', { name: COLUMN_DONE.name }).click()
    await popover.getByRole('button', { name: 'Move', exact: true }).click()

    await expect(popover.getByRole('alert').filter({ hasText: /\S/ })).toContainText(`"${COLUMN_DONE.name}" has reached its limit.`)
    await expect(popover.getByRole('alert').filter({ hasText: /\S/ })).toContainText('Limit 3 cards, 3 active.')
    const override = popover.getByRole('button', { name: 'Move anyway (admin override)' })
    await expect(override).toBeVisible()
    // The shared toast region mirrors the refusal behind the sheet (#2060);
    // the popover's inline alert stays the one announcement.
    const mirror = page.getByRole('region', { name: 'Notifications' }).getByTestId('move-blocked-toast')
    await expect(mirror).toContainText('WIP limit reached')

    // Nothing is auto-focused when the failure appears, and the clicked Move
    // button was disabled while its request ran, so focus has no reliable
    // keyboard starting point. Anchor it on the first popover control, then
    // keyboard only: pin the designed Tab order (Swimlane, Column, Move anyway,
    // Cancel, Move) forward, walk back to the override, and press Enter.
    const swimlaneSelect = popover.getByRole('combobox').filter({ hasText: SWIMLANE.name })
    const columnSelect = popover.getByRole('combobox').filter({ hasText: COLUMN_DONE.name })
    const cancel = popover.getByRole('button', { name: 'Cancel' })
    const moveSubmit = popover.getByRole('button', { name: 'Move', exact: true })
    await swimlaneSelect.focus()
    await expect(swimlaneSelect).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(columnSelect).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(override).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(cancel).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(moveSubmit).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(cancel).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(override).toBeFocused()
    await page.keyboard.press('Enter')

    await expect(popover).toHaveCount(0)
    expect(moveUrls).toHaveLength(2)
    expect(moveUrls[0]).not.toContain('force=true')
    expect(moveUrls[1]).toContain('force=true')
    await expect(dialog.getByTitle(COLUMN_DONE.name)).toBeVisible()
    await expect(dialog.getByRole('button', { name: /^Move card: in / })).toBeFocused()
    // The forced move cleared the refusal, so its mirror left the region.
    await expect(mirror).toHaveCount(0)
  })
})

// #1914 — the card detail sheet's placement, swap, close and focus return.
// Same column, below the first card: the anchored sheet covers the next column.
const CARD_TWO = { ...CARD, id: 2, uid: 'card000002b', title: 'Second task', position: 1 }
const TWO_CARD_BOARD = { ...BOARD_FULL, cards: [CARD, CARD_TWO] }

/** Waits for the sheet's open/swap transition, which moves its box while it runs. */
async function settled(dialog: Locator) {
  await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
  return (await dialog.boundingBox())!
}

/** Records every card move request; answers each with the card in place. */
async function recordMoves(page: Page): Promise<string[]> {
  const moves: string[] = []
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/move\/(\?.*)?$/, (route) => {
    moves.push(route.request().url())
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ card: { ...CARD_TWO, position: 0, version: 2 } }) })
  })
  return moves
}

/** A mouse drag of `card` onto the middle of `target` (a cell), far past dnd-kit's 5px start and the 8px no-move slop (#2920). */
async function dragOnto(page: Page, card: Locator, target: Locator) {
  const from = (await card.boundingBox())!
  const to = (await target.boundingBox())!
  await page.mouse.move(from.x + 20, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + 30, from.y + from.height / 2, { steps: 4 })
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 })
  await page.mouse.up()
}

/** The Done cell of the General lane: a drop there is a real move for a To Do card. */
const doneCell = (page: Page) => page.locator(`[data-board-cell][data-column-id="${COLUMN_DONE.id}"][data-swimlane-id="${SWIMLANE.id}"]`)

async function routeTwoCardBoard(page: Page) {
  await routeAuth(page)
  await routeBoard(page, TWO_CARD_BOARD)
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|movements|blocks)\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/timeline\//, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, results: [] }) }),
  )
}

test.describe('card detail sheet — anchored (>= 1280px)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })
  test.beforeEach(async ({ page }) => { await routeTwoCardBoard(page) })

  test('opens beside the card, swaps on another card click, closes on empty space and returns focus', async ({ page }) => {
    const moveRequests = await recordMoves(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const first = page.locator(`[data-card-id="${CARD.id}"]`)
    const second = page.locator(`[data-card-id="${CARD_TWO.id}"]`)
    await expect(first).toBeVisible({ timeout: 10_000 })
    await first.click()
    const dialog = page.getByRole('dialog', { name: /./ })
    await expect(dialog).toBeVisible()
    await expect(dialog).toHaveAttribute('data-sheet-mode', 'anchored')
    await expect(dialog).toHaveAttribute('data-sheet-side', 'right')
    await expect(page.getByRole('button', { name: 'Close' })).toBeFocused()
    await expect(first).toHaveAttribute('aria-current', 'true')
    await expect(page.getByTestId('card-sheet-notch')).toBeAttached()
    // #1946: real-browser checks jsdom cannot make. The tail paints a visible brand color, the
    // root stays overflow-visible so it can sit outside, and the inner wrapper clips with the
    // border's inner radius (anchored only).
    const tail = await page.getByTestId('card-sheet-notch').evaluate((el) => {
      const root = el.parentElement!
      const wrapper = el.nextElementSibling as HTMLElement
      return {
        fill: getComputedStyle(el).fill,
        rootOverflow: getComputedStyle(root).overflow,
        rootShadow: getComputedStyle(root).boxShadow,
        rootBorder: getComputedStyle(root).borderTopColor,
        wrapperRadius: getComputedStyle(wrapper).borderTopLeftRadius,
        wrapperOverflow: getComputedStyle(wrapper).overflow,
      }
    })
    // Right-side sheet only (asserted above): the tail sits on the sheet's left edge. The 7px SVG box
    // spans 6px outside the border box to 1px inside it; the apex is 5px outside, 1px clear of the column.
    const tailBox = (await page.getByTestId('card-sheet-notch').boundingBox())!
    const dlg = (await dialog.boundingBox())!
    expect(tailBox.x).toBeLessThan(dlg.x)
    expect(tailBox.x + tailBox.width).toBeGreaterThan(dlg.x)
    expect(Math.abs((tailBox.x + tailBox.width) - (dlg.x + 1))).toBeLessThanOrEqual(1.5)
    expect(tail.fill).not.toMatch(/none|rgba\(0, 0, 0, 0\)/)
    expect(tail.fill).toBe(tail.rootBorder)
    expect(tail.rootOverflow).toBe('visible')
    expect(tail.rootShadow).not.toBe('none')
    expect(tail.wrapperRadius).toBe('7px')
    expect(tail.wrapperOverflow).toBe('hidden')

    // 6px from the column's edge, 12px from the card's (cells pad by 6px, #2270).
    const cardBox = (await first.boundingBox())!
    const sheetBox = await settled(dialog)
    expect(Math.abs(sheetBox.x - (cardBox.x + cardBox.width + 12))).toBeLessThanOrEqual(2)
    expect(sheetBox.width).toBe(540)

    // Swap: the click on another card passes through and replaces the sheet.
    await second.click()
    await expect(page.locator('#card-detail-title')).toHaveValue(CARD_TWO.title)
    await expect(page.getByRole('dialog', { name: /./ })).toHaveCount(1)
    await expect(second).toHaveAttribute('aria-current', 'true')
    await expect(first).not.toHaveAttribute('aria-current', 'true')
    // Drag-and-drop is suspended while the sheet is open: dragging the second
    // card into the Done column sends no move and leaves it where it was. (The
    // same drag with the sheet closed does move it; see the next test.)
    await dragOnto(page, second, doneCell(page))
    await page.waitForTimeout(300)
    expect(moveRequests).toHaveLength(0)
    expect((await second.boundingBox())!.y).toBeGreaterThan((await first.boundingBox())!.y)
    await expect(page.locator('#card-detail-title')).toHaveValue(CARD_TWO.title)

    // Empty board space closes it, and the click does not also start an
    // inline "add card" underneath; focus returns to the most recent card.
    await page.mouse.click(300, 860)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByPlaceholder('Card title…')).toHaveCount(0)
    await expect(second).toBeFocused()
    await expect(second).not.toHaveAttribute('aria-current', 'true')
  })

  // Control for the drag-suspended check above: with no sheet open the very
  // same drag sends a move, so that check cannot pass vacuously. It drops into
  // another column: a drop into the own cell lands a card last, so a drag of
  // the card that already is last within its cell is no move at all (#2920).
  test('the same drag moves the card when no sheet is open', async ({ page }) => {
    const moveRequests = await recordMoves(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const first = page.locator(`[data-card-id="${CARD.id}"]`)
    const second = page.locator(`[data-card-id="${CARD_TWO.id}"]`)
    await expect(second).toBeVisible({ timeout: 10_000 })
    await dragOnto(page, second, doneCell(page))
    await expect.poll(() => moveRequests.length, { timeout: 5_000 }).toBeGreaterThan(0)
  })

  test('Escape closes one layer at a time and returns focus to the card', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const first = page.locator(`[data-card-id="${CARD.id}"]`)
    await first.click()
    const dialog = page.getByRole('dialog', { name: /./ })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: /^Move card: in / }).click()
    await expect(dialog.getByText('Move to')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog.getByText('Move to')).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(first).toBeFocused()
  })

  // #3198: move a card with Review ▾ and post a comment without leaving the Card tab.
  for (const [label, width, height] of [['1280', 1280, 900], ['390', 390, 844]] as const) {
    test(`moves with the column button and posts from the pinned composer, never leaving the Card tab at ${label}px (#3198)`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      const posted: string[] = []
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/comments/`, (route) => {
        if (route.request().method() !== 'POST') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
        posted.push(route.request().postData() ?? '')
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: 77, body: 'Ready for review', author: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', imported_from_username: null }) })
      })
      await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/move\/(\?.*)?$/, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ card: { ...CARD, column: COLUMN_DONE.id, version: 2 } }) }),
      )
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.getByText(CARD.title).first().click()
      const dialog = page.getByRole('dialog', { name: /./ })
      await expect(dialog).toBeVisible()
      const cardTab = dialog.getByRole('tab', { name: 'Card', exact: true })
      await expect(cardTab).toHaveAttribute('aria-selected', 'true')

      await dialog.getByRole('button', { name: `Move card: in ${COLUMN_TODO.name}` }).click()
      const popover = page.locator('[data-move-popover]')
      await popover.getByRole('combobox').filter({ hasText: COLUMN_TODO.name }).click()
      // The destination's rules sit under its name, described, in the choosing moment.
      await expect(page.getByRole('option', { name: COLUMN_DONE.name })).toHaveAccessibleDescription(/Stale after|No rules|WIP limit/)
      await page.getByRole('option', { name: COLUMN_DONE.name }).click()
      await popover.getByRole('button', { name: 'Move', exact: true }).click()
      await expect(dialog.getByRole('button', { name: `Move card: in ${COLUMN_DONE.name}` })).toBeVisible()

      const box = dialog.getByLabel('Add a comment')
      await box.fill('Ready for review')
      await dialog.getByRole('button', { name: 'Post' }).click()
      await expect(dialog.getByTestId('card-tab-composer-echo')).toContainText('Posted · You, just now')
      await expect(box).toHaveText('')
      expect(posted).toHaveLength(1)
      await expect(cardTab).toHaveAttribute('aria-selected', 'true')
    })
  }

  test('R reaches the pinned composer and V opens the Move list (#3198)', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().click()
    const dialog = page.getByRole('dialog', { name: /./ })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('tab', { name: 'Card', exact: true }).focus()
    const urlBefore = page.url()
    await page.keyboard.press('r')
    await expect(dialog.getByLabel('Add a comment')).toBeFocused()
    // R is the sheet's alone: no board shortcut acted behind it (no second dialog, no popover, no route change).
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expect(page.locator('[data-move-popover]')).toHaveCount(0)
    await expect(dialog.getByRole('tab', { name: 'Card', exact: true })).toHaveAttribute('aria-selected', 'true')
    expect(page.url()).toBe(urlBefore)
    await expect(dialog.getByLabel('Add a comment')).toHaveText('')
    await dialog.getByRole('tab', { name: 'Card', exact: true }).focus()
    await page.keyboard.press('v')
    await expect(page.locator('[data-move-popover]')).toBeVisible()
  })
})

test.describe('card detail sheet — docked (641-1279px)', () => {
  test.use({ viewport: { width: 1024, height: 768 } })
  test.beforeEach(async ({ page }) => { await routeTwoCardBoard(page) })

  test('docks to the right edge with a light backdrop', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const first = page.locator(`[data-card-id="${CARD.id}"]`)
    await first.click()
    const dialog = page.getByRole('dialog', { name: /./ })
    await expect(dialog).toHaveAttribute('data-sheet-mode', 'docked')
    const box = await settled(dialog)
    expect(box.x + box.width).toBe(1024)
    expect(box.width).toBe(540)
    await expect(page.getByTestId('card-detail-backdrop')).toBeVisible()
    await page.getByRole('button', { name: 'Close' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(first).toBeFocused()
  })
})

test.describe('card detail sheet — Dock to edge (#1915)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })
  test.beforeEach(async ({ page }) => { await routeTwoCardBoard(page) })

  test('docks on toggle, persists across a reload, keeps the mode on a card swap, and toggles back', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const first = page.locator(`[data-card-id="${CARD.id}"]`)
    const second = page.locator(`[data-card-id="${CARD_TWO.id}"]`)
    await first.click()
    const dialog = page.getByRole('dialog', { name: /./ })
    await expect(dialog).toHaveAttribute('data-sheet-mode', 'anchored')
    const toggle = dialog.getByRole('button', { name: 'Dock to edge' })
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    await expect(dialog).toHaveAttribute('data-sheet-mode', 'docked')
    const box = await settled(dialog)
    expect(box.x + box.width).toBe(1600)
    await expect(dialog.getByRole('button', { name: 'Open next to card' })).toHaveAttribute('aria-pressed', 'true')

    // A card swap keeps the chosen mode.
    await second.click()
    await expect(dialog).toHaveAttribute('data-sheet-mode', 'docked')

    // Persists across a reload.
    await page.reload()
    await page.locator(`[data-card-id="${CARD.id}"]`).click()
    await expect(page.getByRole('dialog', { name: /./ })).toHaveAttribute('data-sheet-mode', 'docked')

    await page.getByRole('dialog', { name: /./ }).getByRole('button', { name: 'Open next to card' }).click()
    await expect(page.getByRole('dialog', { name: /./ })).toHaveAttribute('data-sheet-mode', 'anchored')
  })

  test('focus opens on Close and Shift+Tab reaches the toggle', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.locator(`[data-card-id="${CARD.id}"]`).click()
    const dialog = page.getByRole('dialog', { name: /./ })
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(dialog.getByRole('button', { name: 'Dock to edge' })).toBeFocused()
  })

  test.describe('reduced motion', () => {
    test('toggling still docks the sheet', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.locator(`[data-card-id="${CARD.id}"]`).click()
      const dialog = page.getByRole('dialog', { name: /./ })
      await dialog.getByRole('button', { name: 'Dock to edge' }).click()
      await expect(dialog).toHaveAttribute('data-sheet-mode', 'docked')
    })
  })
})

test.describe('card detail sheet — Dock to edge hidden at <= 640px (#1915)', () => {
  test.use({ viewport: { width: 640, height: 900 } })
  test.beforeEach(async ({ page }) => { await routeTwoCardBoard(page) })

  test('has no toggle in full-screen', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.locator(`[data-card-id="${CARD.id}"]`).click()
    const dialog = page.getByRole('dialog', { name: /./ })
    await expect(dialog).toHaveAttribute('data-sheet-mode', 'fullscreen')
    await expect(dialog.getByRole('button', { name: /Dock to edge|Open next to card/ })).toHaveCount(0)
  })
})

test.describe('card detail sheet — full-screen (<= 640px)', () => {
  test.use({ viewport: { width: 600, height: 900 } })
  test.beforeEach(async ({ page }) => { await routeTwoCardBoard(page) })

  test('fills the screen with a Board back control that returns focus to the card', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const first = page.locator(`[data-card-id="${CARD.id}"]`)
    await first.click()
    const dialog = page.getByRole('dialog', { name: /./ })
    await expect(dialog).toHaveAttribute('data-sheet-mode', 'fullscreen')
    const box = await settled(dialog)
    expect(Math.round(box.width)).toBe(600)
    const back = dialog.getByRole('button', { name: 'Back to board' })
    expect((await back.boundingBox())!.height).toBe(44)
    await back.click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(first).toBeFocused()
  })
})

// #2905: jsdom cannot see layout, so the sticky chip bar and the jump offset are checked here.
test.describe('card detail sheet — section chips (#2905)', () => {
  // Anchored, and short enough that the Card tab scrolls.
  test.use({ viewport: { width: 1600, height: 640 } })
  test.beforeEach(async ({ page }) => { await routeTwoCardBoard(page) })

  test('section chips stay at the top of the body and jump to Time per stage', async ({ page }) => {
    const here = CARD.column === COLUMN_TODO.id ? COLUMN_TODO : COLUMN_DONE
    const other = here === COLUMN_TODO ? COLUMN_DONE : COLUMN_TODO
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/stage-history/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        segments: [
          { column_uid: other.uid, column_name: other.name, swimlane_id: SWIMLANE.id, swimlane_name: SWIMLANE.name, entered_at: new Date(Date.now() - 5 * 86_400_000).toISOString(), left_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), measured: true, restored: false },
          { column_uid: here.uid, column_name: here.name, swimlane_id: SWIMLANE.id, swimlane_name: SWIMLANE.name, entered_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), left_at: null, measured: true, restored: false },
        ],
        blocked_spans: [{ started_at: new Date(Date.now() - 86_400_000).toISOString(), ended_at: null }],
      }) }),
    )
    // Instant scrolling, so the boxes read below are final.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().click()
    const dialog = page.getByRole('dialog')
    const chips = dialog.getByRole('toolbar', { name: 'Jump to section' })
    // The card sheet is a lazy chunk (#3374): wait for it before the instant count() checks below.
    await expect(dialog).toBeVisible()
    // #3175: About opens alone; open the rest so the card is taller than the body and the chips show.
    for (const key of ['progress', 'links', 'connected']) {
      const toggle = dialog.getByTestId(`card-section-toggle-${key}`)
      if (await toggle.count()) await toggle.click()
    }
    await expect(chips).toBeVisible({ timeout: 5_000 })
    await expect(dialog.getByTestId('card-time-per-stage').getByRole('img', { name: 'Time per column, 2 visits. Details in the list below.' })).toBeVisible()
    const progress = chips.getByRole('button', { name: /^Progress/ })
    await progress.click()
    await expect(progress).toHaveAttribute('aria-current', 'true')
    const body = dialog.getByRole('tabpanel')
    expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    const bodyBox = (await body.boundingBox())!
    const chipBox = (await chips.boundingBox())!
    // Flush with the body's top while it scrolls (the bar cancels the body's top padding)...
    expect(Math.abs(chipBox.y - bodyBox.y)).toBeLessThanOrEqual(1)
    // ...and the jumped-to section starts below the bar, never under it.
    const sectionBox = (await dialog.locator('[data-card-section="progress"]').boundingBox())!
    expect(sectionBox.y).toBeGreaterThanOrEqual(chipBox.y + chipBox.height - 1)
  })
})

// #3338: the lane-change row names its column, so long names must wrap on a phone rather than be cut.
for (const width of [320, 390]) {
  test.describe(`Time per column, long names at ${width}px (#3338)`, () => {
    test.use({ viewport: { width, height: 844 } })
    test.beforeEach(async ({ page }) => { await routeTwoCardBoard(page) })

    test('the lane-change row wraps inside the dialog', async ({ page }) => {
      const column = 'Waiting on security questionnaire and procurement review'
      const [from, to] = ['Northwind Traders enterprise renewal', 'Internationalization_and_localization_program']
      const stay = (swimlane: string, id: number, entered: number, left: number | null) => ({
        column_uid: null, column_name: column, swimlane_id: id, swimlane_name: swimlane,
        entered_at: new Date(Date.now() - entered * 86_400_000).toISOString(),
        left_at: left === null ? null : new Date(Date.now() - left * 86_400_000).toISOString(),
        measured: true, restored: false,
      })
      const entered = stay(from, 1, 5, 2)
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/stage-history/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          segments: [entered, { ...stay(to, 2, 0, null), entered_at: entered.left_at }], blocked_spans: [],
        }) }),
      )
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.getByText(CARD.title).first().click()
      const dialog = page.getByRole('dialog')
      await dialog.getByTestId('card-section-toggle-progress').click()
      const label = dialog.getByText(`Lane change in ${column}: ${from} to ${to}`)
      await label.scrollIntoViewIfNeeded()
      await expect(label).toBeVisible()
      expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1)).toBe(true)
      const box = (await label.boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      expect(box.height).toBeGreaterThan(30)
    })
  })
}

// #3175: the Card tab opens on About with the other sections collapsed, a short card has no chip row,
// a heading is a keyboard disclosure, and the choice is remembered for the next card. Phone, tablet, desktop.
// 1440x1000, not 900: the pinned composer (#3198) makes this About-collapsed card overflow by ~54px at 900, where the chips stay (frontend/ui-conventions/card-detail.md).
for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1440, height: 1000 }]) {
  test.describe(`Card tab sections at ${viewport.width}px (#3175)`, () => {
    test.use({ viewport })
    test.beforeEach(async ({ page }) => { await routeTwoCardBoard(page) })

    test('opens on About, Enter toggles a section, chips only while the card overflows, and it is remembered', async ({ page }) => {
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.getByText(CARD.title).first().click()
      const dialog = page.getByRole('dialog')
      const chips = dialog.getByRole('toolbar', { name: 'Jump to section' })
      const about = dialog.getByTestId('card-section-toggle-about')
      const aboutBody = dialog.locator('[data-card-section-body="about"]')
      const progress = dialog.getByTestId('card-section-toggle-progress')
      await expect(aboutBody).toBeVisible({ timeout: 5_000 })
      // #3536: this card's About is taller than the rest of the body, so the chips show (a long card),
      // and the About heading under them is for screen readers only, with no invisible button.
      await expect(chips).toBeVisible()
      await expect(about).toHaveCount(0)
      await expect(dialog.getByRole('heading', { level: 3, name: 'About' })).toHaveClass('sr-only')
      await expect(dialog.getByRole('region', { name: 'About' })).toBeVisible()
      await expect(progress).toHaveAttribute('aria-expanded', 'false')
      // #3305: this card has no files, so Links and files is not a collapsed section but an Add row button.
      await expect(dialog.getByTestId('card-section-toggle-links')).toHaveCount(0)
      await expect(dialog.getByTestId('card-add-row').getByRole('button', { name: 'Link' })).toBeVisible()
      await expect(dialog.getByTestId('card-time-per-stage')).toBeHidden()
      // The heading is a level-3 heading holding the disclosure button.
      await expect(dialog.getByRole('heading', { level: 3, name: /^Progress/ }).getByRole('button')).toHaveAttribute('aria-controls', /card-section-progress-body-/)
      if (viewport.width < 640) expect((await progress.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await progress.focus()
      await page.keyboard.press('Enter')
      await expect(progress).toHaveAttribute('aria-expanded', 'true')
      await expect(dialog.getByTestId('card-time-per-stage')).toBeVisible()
      await page.keyboard.press('Space')
      await expect(progress).toHaveAttribute('aria-expanded', 'false')
      await page.keyboard.press('Enter')
      // Remembered: the next open (here after a reload) starts with Progress open.
      await page.reload()
      await page.getByText(CARD.title).first().click()
      const again = page.getByRole('dialog')
      await expect(again.getByTestId('card-section-toggle-progress')).toHaveAttribute('aria-expanded', 'true', { timeout: 5_000 })
      // A collapsed About keeps its heading, and it stays once used to reopen the section (#3536).
      await page.evaluate(() => {
        for (const k of Object.keys(localStorage)) if (k.startsWith('user:prefs:card-sections-open')) localStorage.setItem(k, '[]')
      })
      await page.reload()
      await page.getByText(CARD.title).first().click()
      const collapsed = page.getByRole('dialog')
      const heading = collapsed.getByTestId('card-section-toggle-about')
      await expect(heading).toHaveAttribute('aria-expanded', 'false', { timeout: 5_000 })
      await heading.focus()
      await page.keyboard.press('Enter')
      await expect(heading).toHaveAttribute('aria-expanded', 'true')
      await expect(collapsed.getByRole('toolbar', { name: 'Jump to section' })).toBeVisible()
      await expect(heading).toBeFocused()
      await page.keyboard.press('Space')
      await expect(heading).toHaveAttribute('aria-expanded', 'false')
    })
  })
}
