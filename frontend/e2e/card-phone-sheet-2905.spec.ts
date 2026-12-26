import { test, expect, type Locator, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SITE_CONFIG } from './fixtures/board'

// The phone card sheet (#2905, spec #2893 § Phone), in a touch context: the tablist as a chip row,
// key facts as 48px rows, and the Move / Add / Comment bar under the scrolling body. The bar is a
// full-screen-sheet control (<= 640px); at 768 the sheet is not full screen and has no bar.

async function openCard(page: Page, demo = false) {
  await routeAuth(page)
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

      test('the Card tab scroll body is at least 55% of the sheet', async ({ page }) => {
        const dialog = await openCard(page, demo)
        await expect(dialog.getByTestId('card-tab-composer')).toBeVisible()
        await expect(dialog.getByTestId('card-phone-bar')).toBeVisible()
        // Wait for the sheet to slide in and the card read to settle before measuring.
        await expect(dialog.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false')
        await expect.poll(() => bodyShare(dialog)).toBeGreaterThanOrEqual(0.55)
        console.log(`#3530 body share ${width}x${height} demo=${demo}: ${(await bodyShare(dialog)).toFixed(3)}`)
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

      test('header and bottom-stack controls stay 44px', async ({ page }) => {
        const dialog = await openCard(page, demo)
        await expect(dialog.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false')
        const targets = [
          dialog.getByRole('button', { name: 'Back to board' }),
          dialog.getByRole('button', { name: 'Close' }),
          dialog.getByRole('tab').first(),
          dialog.getByTestId('card-tab-composer').getByRole('button', { name: 'Post' }),
          ...['Move', 'Add', 'Comment'].map((name) => dialog.getByTestId('card-phone-bar').getByRole('button', { name, exact: true })),
        ]
        for (const target of targets) {
          if (!(await target.count())) continue
          const b = (await target.boundingBox())!
          expect(b.height).toBeGreaterThanOrEqual(44)
        }
      })
    })
  }
}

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
