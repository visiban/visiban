import { test, expect, type Locator, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SITE_CONFIG } from './fixtures/board'

// The phone card sheet (#2905, spec #2893 § Phone), in a touch context: the tablist as a chip row,
// key facts as 48px rows, and the Move / Add / Comment bar under the scrolling body. The bar is a
// full-screen-sheet control (<= 640px); at 768 the sheet is not full screen and has no bar.

async function openCard(page: Page, demo = false, opts: { comment?: boolean; notch?: boolean } = {}) {
  if (opts.notch) {
    // A notched phone: CDP sets env(safe-area-inset-*), as in safe-area-insets-3217.spec.ts.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, left: 0, bottom: 34, right: 0 } })
  }
  await routeAuth(page)
  if (opts.comment) {
    await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/comments/(\\?.*)?$`), (route) =>
      route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify([{ id: 801, body: 'Ship it once QA signs off', body_format: 'plain', author: BOARD_FULL.owner, created_at: '2026-12-20T00:00:00Z', updated_at: '2026-12-20T00:00:00Z', imported_from_username: null }]),
      }))
  }
  if (demo) {
    await page.route('**/api/v1/auth/site-config/', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...SITE_CONFIG, demo_mode: true }) }))
  }
  const card = { ...CARD, due_date: '2999-01-01', assignee: BOARD_FULL.owner }
  await routeBoard(page, { ...BOARD_FULL, cards: [card] } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await page.getByText(CARD.title).first().click()
  const dialog = page.locator('[role="dialog"]')
  await expect(dialog).toBeVisible({ timeout: 5_000 })
  return dialog
}

for (const width of [390, 320]) {
  test.describe(`phone card sheet at ${width}px (#2905)`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true })

    test('the tab chip row scrolls sideways and every tab stays reachable', async ({ page }) => {
      const dialog = await openCard(page)
      const list = dialog.getByTestId('card-tablist')
      expect(await list.evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto')
      const tabs = list.getByRole('tab')
      const count = await tabs.count()
      expect(count).toBeGreaterThanOrEqual(2)
      // The row never widens the sheet: once the sheet has slid in, it fits the viewport and scrolls inside itself.
      await expect.poll(async () => { const b = (await list.boundingBox())!; return b.x + b.width }).toBeLessThanOrEqual(width + 0.5)
      const last = tabs.nth(count - 1)
      await last.scrollIntoViewIfNeeded()
      await expect(last).toBeInViewport()
      await last.click()
      await expect(last).toHaveAttribute('aria-selected', 'true')
      await tabs.first().scrollIntoViewIfNeeded()
      await tabs.first().click()
      await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
    })

    test('key facts, the column (Move) fact included, are 48px rows', async ({ page }) => {
      const dialog = await openCard(page)
      const facts = dialog.getByRole('list', { name: 'Key facts' }).getByRole('button')
      const n = await facts.count()
      expect(n).toBeGreaterThan(0)
      for (let i = 0; i < n; i++) {
        const b = (await facts.nth(i).boundingBox())!
        expect(b.height, `fact ${i}`).toBeGreaterThanOrEqual(47.5)
      }
    })

    test('the bar offers Move, Add and Comment; the Add list is reachable by keyboard', async ({ page }) => {
      const dialog = await openCard(page)
      const bar = dialog.getByTestId('card-phone-bar')
      await expect(bar).toBeInViewport()
      const actions = bar.getByRole('group', { name: 'Card actions' })
      await expect(actions.getByRole('button', { name: 'Move' })).toBeVisible()
      await expect(actions.getByRole('button', { name: 'Comment' })).toBeVisible()
      const add = actions.getByRole('button', { name: 'Add' })
      await expect(add).toBeVisible({ timeout: 5_000 })
      await add.focus()
      await page.keyboard.press('Enter')
      await expect(add).toHaveAttribute('aria-expanded', 'true')
      const menu = bar.getByRole('group', { name: 'Add to this card' })
      await expect(menu).toBeVisible()
      const items = menu.getByRole('button')
      const first = items.first()
      await expect(first).toHaveText('Checklist')
      // The list sits right after Add in tab order: Add, the list's items, then Comment.
      let reached = false
      for (let i = 0; i < 3 && !reached; i++) {
        await page.keyboard.press('Tab')
        reached = await first.evaluate((el) => el === document.activeElement)
      }
      expect(reached, 'Tab from Add reaches the first Add item').toBe(true)
      const n = await items.count()
      for (let i = 1; i < n; i++) {
        await page.keyboard.press('Tab')
        await expect(items.nth(i)).toBeFocused()
      }
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
      await expect(add).toBeFocused()
    })

    test('Comment focuses the composer, and the bar stays on screen with a soft-keyboard-height viewport', async ({ page }) => {
      const dialog = await openCard(page)
      const bar = dialog.getByTestId('card-phone-bar')
      await bar.getByRole('button', { name: 'Comment' }).click()
      const inComposer = () => page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        if (!el || !el.closest('[data-testid^="comment-composer-"]')) return false
        return el.tagName === 'TEXTAREA' || el.getAttribute('contenteditable') === 'true'
      })
      await expect.poll(inComposer).toBe(true)
      // The on-screen keyboard takes about half the screen: the sheet shrinks to what is left.
      await page.setViewportSize({ width, height: 420 })
      await expect.poll(inComposer).toBe(true)
      await expect(bar).toBeInViewport()
      const b = (await bar.boundingBox())!
      expect(b.y + b.height).toBeLessThanOrEqual(420 + 0.5)
    })
  })
}

// The body is what is left between the fixed header, tabs, bar and footer. It was 63px at 375x667.
test.describe('phone card body height (#2905)', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true })

  test('the Card tab keeps a usable scroll body, with the key facts inside it', async ({ page }) => {
    const dialog = await openCard(page)
    const body = dialog.getByRole('tabpanel')
    await expect.poll(async () => (await body.boundingBox())!.height).toBeGreaterThanOrEqual(220)
    await expect(body.getByRole('list', { name: 'Key facts' })).toBeVisible()
    await expect(dialog.getByTestId('card-tab-composer')).toBeVisible()
  })

  test("the bar's Move opens on screen after the card is scrolled past its key facts", async ({ page }) => {
    const dialog = await openCard(page)
    const body = dialog.getByRole('tabpanel')
    await expect.poll(() => body.evaluate((el) => { el.scrollTop = el.scrollHeight; return el.scrollTop })).toBeGreaterThan(200)
    await dialog.getByTestId('card-phone-bar').getByRole('button', { name: 'Move' }).click()
    const popover = page.locator('[data-move-popover]')
    await expect(popover).toBeVisible()
    await expect(popover).toBeInViewport()
    expect((await popover.boundingBox())!.y).toBeGreaterThanOrEqual(0)
  })
})

// #3530: on a phone the Card tab's scroll body gets most of the sheet, in the shared demo too. The fixed
// chrome (header, chip row, composer, bar, footer) was about 63% of the sheet on a 390x844 phone.
async function bodyShare(dialog: Locator) {
  const sheet = (await dialog.boundingBox())!
  const body = (await dialog.getByRole('tabpanel').boundingBox())!
  return body.height / sheet.height
}

for (const { width, height } of [{ width: 390, height: 844 }, { width: 360, height: 740 }]) {
  for (const demo of [false, true]) {
    test.describe(`phone card sheet space at ${width}x${height}${demo ? ', shared demo' : ''} (#3530)`, () => {
      test.use({ viewport: { width, height }, hasTouch: true, isMobile: true })

      for (const variant of [{ name: 'no comments', comment: false }, { name: 'one comment (echo line shown)', comment: true }]) {
      test(`the Card tab scroll body is at least 55% of the sheet, ${variant.name}`, async ({ page }) => {
        const dialog = await openCard(page, demo, { comment: variant.comment })
        await expect(dialog.getByTestId('card-tab-composer')).toBeVisible()
        if (variant.comment) await expect(dialog.getByTestId('card-tab-composer-echo')).toBeVisible()
        await expect(dialog.getByTestId('card-phone-bar')).toBeVisible()
        // Wait for the sheet to slide in and the card read to settle before measuring.
        await expect(dialog.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false')
        await expect.poll(() => bodyShare(dialog)).toBeGreaterThanOrEqual(0.55)
        console.log(`#3530 body share ${width}x${height} demo=${demo} ${variant.name}: ${(await bodyShare(dialog)).toFixed(3)}`)
        if (demo) {
          // The composer's demo note takes no row while the box is empty, and shows once it has focus.
          const composer = dialog.getByTestId('comment-composer-pinned')
          const note = composer.getByText("This is a shared demo — comments aren't saved here.")
          expect((await note.boundingBox())!.height).toBeLessThanOrEqual(1)
          await composer.locator('[contenteditable="true"]').focus()
          await expect.poll(async () => (await note.boundingBox())!.height).toBeGreaterThan(10)
          await expect(note).toBeInViewport()
        }
      })
      }

      if (!demo) {
      // The echo line's "All N comments" button stays a 44px hit area without growing the pinned row.
      test('the Card tab scroll body is at least 55% of the sheet right after posting a comment, and "All N comments" is a clear 44px target', async ({ page }) => {
        const dialog = await openCard(page, false)
        await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/comments/(\\?.*)?$`), (route) =>
          route.request().method() === 'POST'
            ? route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: 802, body: 'Looks good', body_format: 'plain', author: BOARD_FULL.owner, created_at: '2026-12-21T00:00:00Z', updated_at: '2026-12-21T00:00:00Z', imported_from_username: null }) })
            : route.fallback())
        await expect(dialog.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false')
        const composer = dialog.getByTestId('comment-composer-pinned')
        await composer.locator('[contenteditable="true"]').click()
        await page.keyboard.type('Looks good')
        await dialog.getByTestId('card-tab-composer').getByRole('button', { name: 'Post' }).click()
        const echo = dialog.getByTestId('card-tab-composer-echo')
        await expect(echo).toContainText('Posted')
        const all = echo.getByRole('button', { name: /^All \d+ comments?$|^All comments$/ })
        await expect(all).toBeVisible()
        await expect.poll(() => bodyShare(dialog)).toBeGreaterThanOrEqual(0.55)
        console.log(`#3530 body share ${width}x${height} just posted: ${(await bodyShare(dialog)).toFixed(3)}`)
        const b = (await all.boundingBox())!
        expect(b.height, 'All N comments height').toBeGreaterThanOrEqual(44)
        for (const y of [b.y + 2, b.y + b.height - 2]) {
          const hit = await all.evaluate((el, pt) => {
            const r = el.getBoundingClientRect()
            const top = document.elementFromPoint(r.left + r.width / 2, pt)
            return !!top && (top === el || el.contains(top))
          }, y)
          expect(hit, `All N comments owns its pixel at y=${Math.round(y)}`).toBe(true)
        }
      })
      }

      test('header and bottom-stack controls stay 44px and are not covered by a neighbor', async ({ page }) => {
        const dialog = await openCard(page, demo)
        await expect(dialog.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false')
        const bar = dialog.getByTestId('card-phone-bar')
        const targets: [string, Locator][] = [
          ['Back to board', dialog.getByRole('button', { name: 'Back to board' })],
          ['Close', dialog.getByRole('button', { name: 'Close' })],
          // The shared demo offers no Block… (nothing there writes), so it is a target everywhere else.
          ...(demo ? [] : [['Block…', dialog.getByRole('button', { name: /^Block/ })] as [string, Locator]]),
          ['first tab', dialog.getByRole('tab').first()],
          ['Post', dialog.getByTestId('card-tab-composer').getByRole('button', { name: 'Post' })],
          ...['Move', 'Add', 'Comment'].map((name): [string, Locator] => [name, bar.getByRole('button', { name, exact: true })]),
        ]
        // The breadcrumb buttons, when the card has any (a card with a parent or a board trail).
        // The breadcrumb row is a plain div (no navigation landmark): find its two buttons by the fixture's names.
        const crumbs = dialog.getByRole('button', { name: new RegExp(`^(${BOARD_FULL.swimlanes[0].name}|${BOARD_FULL.columns.find((c) => c.id === CARD.column)!.name})$`) })
        expect(await crumbs.count(), 'swimlane and column breadcrumb buttons').toBe(2)
        for (let i = 0; i < 2; i++) targets.push([`breadcrumb ${i}`, crumbs.nth(i)])
        for (const [name, target] of targets) {
          expect(await target.count(), `${name} is present`).toBeGreaterThan(0)
          const b = (await target.first().boundingBox())!
          expect(b.height, `${name} height`).toBeGreaterThanOrEqual(44)
          // Hit-test the top and bottom 2px: a later-painting neighbor (the title input) must not take them.
          for (const y of [b.y + 2, b.y + b.height - 2]) {
            const hit = await target.first().evaluate((el, pt) => {
              const r = el.getBoundingClientRect()
              const top = document.elementFromPoint(r.left + r.width / 2, pt)
              return !!top && (top === el || el.contains(top))
            }, y)
            expect(hit, `${name} owns its pixel at y=${Math.round(y)}`).toBe(true)
          }
        }
      })
    })
  }
}

// #3530: on a notched phone the home-indicator inset is padded once, by the bar; a second pad in the composer
// above it took the body under 55% of the sheet.
// The 55% is asserted with insets at 390x844 only. At 360x740 a notched phone with a comment gets
// about 49%, which is accepted (#3538, owner ruling 2026-12-30).
test.describe('phone card sheet with a home-indicator inset (#3530)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  for (const demo of [false, true]) {
  for (const comment of [false, true]) {
    const label = `${comment ? ', one comment' : ''}${demo ? ', shared demo' : ''}`
    test(`the Card tab body is at least 55% of the sheet and the inset is padded once${label}`, async ({ page }) => {
      const dialog = await openCard(page, demo, { notch: true, comment })
      await expect(dialog.getByTestId('card-tab-composer')).toBeVisible()
      // #3538: the echo line stays; the room comes from the pinned stack's spacing.
      if (comment) await expect(dialog.getByTestId('card-tab-composer-echo')).toBeVisible()
      await expect(dialog.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false')
      await expect.poll(() => bodyShare(dialog)).toBeGreaterThanOrEqual(0.55)
      console.log(`#3538 body share notched 390x844 demo=${demo} comment=${comment}: ${(await bodyShare(dialog)).toFixed(3)}`)
      const composerPad = await dialog.getByTestId('card-tab-composer').evaluate((n) => parseFloat(getComputedStyle(n).paddingBottom))
      const barPad = await dialog.getByTestId('card-phone-bar').evaluate((n) => parseFloat(getComputedStyle(n).paddingBottom))
      expect(composerPad).toBeLessThan(34)
      expect(barPad).toBeGreaterThanOrEqual(34)
    })
  }
  }
})

test.describe('tablet card sheet at 768px (#2905)', () => {
  test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true })

  test('no Move / Add / Comment bar', async ({ page }) => {
    const dialog = await openCard(page)
    await expect(dialog.getByRole('tab').first()).toBeVisible()
    await expect(page.getByTestId('card-phone-bar')).toHaveCount(0)
    // #3530: at sm and up Archive and Delete stay pinned under the body.
    await expect(dialog.getByTestId('card-sheet-footer')).toBeVisible()
    await expect(dialog.getByRole('tabpanel').getByTestId('card-sheet-footer')).toHaveCount(0)
  })
})
