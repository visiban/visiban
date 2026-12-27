import { test, expect, type Locator, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SITE_CONFIG, USER } from './fixtures/board'

// #3561: a phone in landscape. The opened card fills the screen with two fixed lines (title and actions, then tabs with
// Move and Comment) and one scrolling body. Every measurement here is in a real coarse-pointer context.

const COLUMN = BOARD_FULL.columns.find((c) => c.id === CARD.column)!
const SIZES = [{ width: 667, height: 375 }, { width: 844, height: 390 }, { width: 932, height: 430 }]
const HOME_INDICATOR = 21

interface Opts { demo?: boolean; title?: string; column?: string; children?: boolean; comments?: number; insets?: boolean; role?: string }

async function openCard(page: Page, opts: Opts = {}) {
  if (opts.insets) {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 47, bottom: HOME_INDICATOR, right: 47 } })
  }
  await routeAuth(page)
  if (opts.demo) {
    await page.route('**/api/v1/auth/site-config/', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...SITE_CONFIG, demo_mode: true }) }))
  }
  const card = { ...CARD, title: opts.title ?? CARD.title, due_date: '2999-01-01', assignee: BOARD_FULL.owner, child_count: opts.children ? 2 : 0 }
  const board = {
    ...BOARD_FULL,
    current_user_role: opts.role ?? 'admin',
    cards_can_have_children: !!opts.children,
    columns: BOARD_FULL.columns.map((c) => (c.id === CARD.column && opts.column ? { ...c, name: opts.column } : c)),
    cards: [card, { ...CARD, id: 9002, uid: 'carduid09002', title: 'The next card', position: 1 }],
  }
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  if (opts.comments) {
    const list = Array.from({ length: opts.comments }, (_, i) => ({ id: 800 + i, body: `Comment ${i}`, body_format: 'plain', author: BOARD_FULL.owner, created_at: '2026-12-20T00:00:00Z', updated_at: '2026-12-20T00:00:00Z', imported_from_username: null }))
    await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/comments/(\\?.*)?$`), (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(list) }))
    // The tab's number: the moves plus the thread's own length.
    await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/timeline/`), (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, previous: null, results: [], counts: { move: 222, gate: 0, comment: opts.comments, field: 0, checklist: 0, attachment: 0, system: 0 } }) }))
  }
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await page.getByText(card.title).first().click()
  const dialog = page.getByTestId('card-detail-dialog')
  await expect(dialog).toBeVisible({ timeout: 5_000 })
  await expect(dialog.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false')
  await settle(dialog)
  return dialog
}

/** Waits out the sheet's open animation, so boxes are where they stay. */
const settle = (dialog: Locator) => dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => null))).then(() => undefined))

async function shares(dialog: Locator) {
  const sheet = (await dialog.boundingBox())!
  const body = (await dialog.getByRole('tabpanel').boundingBox())!
  const chips = dialog.getByTestId('card-section-chips')
  const chipsHeight = (await chips.count()) ? (await chips.boundingBox())!.height : 0
  return { body: body.height / sheet.height, clear: (body.height - chipsHeight - HOME_INDICATOR) / sheet.height }
}

/** At least 44px both ways, and its center and edges are its own pixels. */
async function expectTarget(name: string, target: Locator) {
  const b = (await target.boundingBox())!
  expect(b, `${name} is rendered`).toBeTruthy()
  expect(b.height, `${name} height`).toBeGreaterThanOrEqual(44)
  expect(b.width, `${name} width`).toBeGreaterThanOrEqual(44)
  const misses = await target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2
    return ([[cx, cy], [cx, r.top + 2], [cx, r.bottom - 2], [r.left + 2, cy], [r.right - 2, cy]] as const)
      .filter(([x, y]) => { const hit = document.elementFromPoint(x, y); return !hit || !(hit === el || el.contains(hit)) })
      .map(([x, y]) => `${Math.round(x)},${Math.round(y)} -> ${document.elementFromPoint(x, y)?.outerHTML.slice(0, 80)}`)
  })
  expect(misses, `${name} owns its pixels`).toEqual([])
}

const composerFocused = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[data-testid^="comment-composer-"]') && (document.activeElement as HTMLElement).isContentEditable)

for (const { width, height } of SIZES) {
  test.describe(`opened card at ${width}x${height} (#3561)`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true })

    for (const demo of [false, true]) {
      test(`fills the viewport and gives the body at least 55%${demo ? ', shared demo' : ''}`, async ({ page }) => {
        const dialog = await openCard(page, { demo, comments: 1 })
        await expect(dialog).toHaveAttribute('data-sheet-mode', 'fullscreen')
        expect(await dialog.boundingBox()).toEqual({ x: 0, y: 0, width, height })
        const body = dialog.getByRole('tabpanel')
        const rest = await shares(dialog)
        console.log(`#3561 body share ${width}x${height} demo=${demo}: ${rest.body.toFixed(3)}, less chips and home indicator ${rest.clear.toFixed(3)}`)
        expect(rest.body).toBeGreaterThanOrEqual(0.55)
        expect(rest.clear).toBeGreaterThanOrEqual(0.55)
        // Visible with no scrolling: who, when, and the first section.
        for (const el of [body.getByText('Assignee', { exact: true }), body.getByLabel('Due date', { exact: true }), body.getByRole('button', { name: /^About/ }).first()]) {
          await expect(el).toBeInViewport({ ratio: 1 })
        }
        // Opened, the composer still leaves the body its 55%.
        await dialog.getByTestId('card-landscape-comment').click()
        await expect.poll(() => composerFocused(page)).toBe(true)
        await expect(dialog.getByTestId('comment-composer-pinned')).toBeInViewport({ ratio: 1 })
        const open = await shares(dialog)
        console.log(`#3561 body share ${width}x${height} demo=${demo} composer open: ${open.body.toFixed(3)}`)
        expect(open.body).toBeGreaterThanOrEqual(0.55)
      })
    }

    // The worst case: the demo's extra note, a notch's side insets and the home indicator, with the composer open.
    // The 55% holds at rest and outside the demo; here it is lower until the box closes (the floors are measured).
    test('shared demo, notch insets and the composer open: the body keeps its measured floor', async ({ page }) => {
      const dialog = await openCard(page, { demo: true, insets: true, comments: 1 })
      await dialog.getByTestId('card-landscape-comment').click()
      await expect.poll(() => composerFocused(page)).toBe(true)
      await expect(dialog.getByTestId('comment-composer-pinned')).toBeInViewport({ ratio: 1 })
      const open = await shares(dialog)
      console.log(`#3561 body share ${width}x${height} demo + insets + composer open: ${open.body.toFixed(3)}`)
      expect(open.body).toBeGreaterThanOrEqual(width === 932 ? 0.55 : 0.5)
    })

    test('every fixed or sticky control is 44px and uncovered, with a long title, a long column and three-digit counts', async ({ page }) => {
      const dialog = await openCard(page, { title: 'Andean Mining Corp safety monitoring rollout for every remote site in the region', column: 'Waiting for the customer to sign the statement of work', children: true, comments: 123 })
      await expect(dialog.getByRole('tab', { name: /^Comments and history/ })).toContainText('345')
      const targets: [string, Locator][] = [
        ['title', dialog.getByLabel('Card title')],
        ['Block…', dialog.getByRole('button', { name: 'Block…' })],
        ['Previous', dialog.getByTestId('card-sheet-previous')],
        ['Next', dialog.getByTestId('card-sheet-next')],
        ['Close', dialog.getByRole('button', { name: 'Close', exact: true })],
        ['Move', dialog.getByTestId('card-move-button')],
        ['Comment', dialog.getByTestId('card-landscape-comment')],
      ]
      for (const [name, target] of targets) await expectTarget(name, target)
      const tabs = dialog.getByRole('tab')
      for (let i = 0; i < await tabs.count(); i++) {
        await tabs.nth(i).evaluate((el) => el.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'instant' }))
        await expectTarget(`tab ${i}`, tabs.nth(i))
      }
      const facts = dialog.getByRole('list', { name: 'Key facts' }).getByRole('button')
      for (let i = 0; i < await facts.count(); i++) await expectTarget(`fact ${i}`, facts.nth(i))
      const chips = dialog.getByTestId('card-section-chips').getByRole('button')
      for (let i = 0; i < await chips.count(); i++) {
        await chips.nth(i).evaluate((el) => el.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'instant' }))
        await expectTarget(`chip ${i}`, chips.nth(i))
      }
      await dialog.getByTestId('card-landscape-comment').click()
      await expectTarget('Post', dialog.getByTestId('card-tab-composer').getByRole('button', { name: 'Post' }))
      // Only one Move control, and nothing of the portrait or docked layouts.
      await expect(page.getByTestId('card-phone-bar')).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: 'Back to board' })).toHaveCount(0)
      await expect(dialog.getByTestId('card-move-button')).toHaveCount(1)
    })

    test('a 45-character title is shown in full where the line has room', async ({ page }) => {
      const dialog = await openCard(page, { title: 'Andean Mining Corp: Safety Monitoring rollout' })
      const [scroll, client] = await dialog.getByLabel('Card title').evaluate((el: HTMLInputElement) => [el.scrollWidth, el.clientWidth])
      expect(scroll).toBeLessThanOrEqual(client)
    })

    test('Archive and Delete end the body of every tab, and Move, Block, Next and Close work', async ({ page }) => {
      const dialog = await openCard(page, { children: true, comments: 2 })
      for (const name of [/^Card$/, /^Children/, /^Comments and history/]) {
        await dialog.getByRole('tab', { name }).click()
        const body = dialog.getByRole('tabpanel')
        const footer = body.getByTestId('card-sheet-footer')
        await expect(footer).toHaveCount(1)
        await expect.poll(async () => { await body.evaluate((el) => { el.scrollTop = el.scrollHeight }); return footer.getByRole('button', { name: 'Delete card' }).evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight) }).toBe(true)
        await expectTarget('Archive card', footer.getByRole('button', { name: 'Archive card' }))
        await expectTarget('Delete card', footer.getByRole('button', { name: 'Delete card' }))
      }
      await dialog.getByTestId('card-move-button').click()
      await expect(page.locator('[data-move-popover]')).toBeInViewport({ ratio: 1 })
      await page.keyboard.press('Escape')
      // From another tab, Comment lands in the thread's composer.
      await dialog.getByTestId('card-landscape-comment').click()
      await expect.poll(() => composerFocused(page)).toBe(true)
      await expect(dialog.getByTestId('comment-composer-thread')).toBeInViewport()
      await dialog.getByRole('button', { name: 'Block…' }).click()
      await expect(dialog.getByRole('tab', { name: /^Card$/ })).toHaveAttribute('aria-selected', 'true')
      await dialog.getByTestId('card-sheet-next').click()
      await expect(page.getByTestId('card-detail-dialog').getByLabel('Card title')).toHaveValue('The next card')
      await page.getByTestId('card-detail-dialog').getByRole('button', { name: 'Close', exact: true }).click()
      await expect(page.getByTestId('card-detail-dialog')).toHaveCount(0)
    })

    test('the side insets and the home indicator are padded once each, composer closed and open', async ({ page }) => {
      const dialog = await openCard(page, { insets: true, children: true })
      const pad = (l: Locator, side: 'paddingLeft' | 'paddingRight' | 'paddingBottom') => l.evaluate((el, s) => parseFloat(getComputedStyle(el)[s]), side)
      const body = dialog.getByRole('tabpanel')
      expect(await pad(dialog, 'paddingLeft')).toBe(47)
      expect(await pad(dialog, 'paddingRight')).toBe(47)
      const box = (await body.boundingBox())!
      expect([box.x, box.x + box.width]).toEqual([47, width - 47])
      expect(await pad(body, 'paddingLeft')).toBe(20)
      expect(await pad(body, 'paddingBottom')).toBe(HOME_INDICATOR)
      expect((await dialog.getByRole('button', { name: 'Close', exact: true }).boundingBox())!.x + 44).toBeLessThanOrEqual(width - 47)
      const closed = await shares(dialog)
      expect(closed.clear, 'body less chips and home indicator').toBeGreaterThanOrEqual(0.55)
      await dialog.getByTestId('card-landscape-comment').click()
      const composer = dialog.getByTestId('card-tab-composer')
      await expect.poll(() => pad(composer, 'paddingBottom')).toBe(HOME_INDICATOR)
      expect(await pad(body, 'paddingBottom')).toBe(16)
      const open = await shares(dialog)
      console.log(`#3561 body share ${width}x${height} insets composer open: ${open.body.toFixed(3)}`)
      expect(open.body).toBeGreaterThanOrEqual(0.55)
      for (const name of [/^Children/, /^Comments and history/]) {
        await dialog.getByRole('tab', { name }).click()
        expect(await pad(body, 'paddingBottom'), `${name}`).toBe(HOME_INDICATOR)
      }
    })
  })
}

test.describe('landscape phone behavior (#3561)', () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true })

  test('the composer takes no height until used, R reveals it, and an outside tap hides it again unless it holds text', async ({ page }) => {
    const dialog = await openCard(page)
    const height = async () => (await dialog.getByTestId('card-tab-composer').boundingBox())!.height
    expect(await height()).toBeLessThanOrEqual(1)
    await page.keyboard.press('r')
    await expect.poll(height).toBeGreaterThanOrEqual(44)
    await dialog.getByText('Assignee', { exact: true }).click()
    await expect.poll(height).toBeLessThanOrEqual(1)
    expect(await composerFocused(page)).toBe(false)
    await dialog.getByTestId('card-landscape-comment').click()
    await page.keyboard.type('Half a thought')
    await dialog.getByText('Assignee', { exact: true }).click()
    await expect.poll(height).toBeGreaterThanOrEqual(44)
  })

  test('with the empty comment box open at the end of the card, one tap on Delete card reaches Delete card', async ({ page }) => {
    const dialog = await openCard(page)
    const body = dialog.getByRole('tabpanel')
    await dialog.getByTestId('card-landscape-comment').click()
    await expect.poll(() => composerFocused(page)).toBe(true)
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight })
    const b = (await dialog.getByRole('button', { name: 'Delete card' }).boundingBox())!
    // Raw taps at a point: a locator would wait and re-aim if the button moved.
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2)
    await expect(page.getByRole('dialog').filter({ hasText: /delete/i }).last()).toBeVisible()
    await expect(page.getByRole('button', { name: /^(Delete|Cancel)$/ }).first()).toBeVisible()
  })

  test('with the on-screen keyboard taking half the height the layout holds and the composer stays on screen', async ({ page }) => {
    const dialog = await openCard(page)
    await dialog.getByTestId('card-landscape-comment').click()
    await page.setViewportSize({ width: 844, height: 200 })
    await expect(dialog).toHaveAttribute('data-sheet-mode', 'fullscreen')
    await expect.poll(() => composerFocused(page)).toBe(true)
    await expect(dialog.getByTestId('comment-composer-pinned')).toBeInViewport({ ratio: 1 })
  })

  test('with the on-screen keyboard taking half the height a focused description stays on screen, clear of the section chips', async ({ page }) => {
    const dialog = await openCard(page)
    const box = dialog.locator('[data-paste-target="description"]')
    await box.scrollIntoViewIfNeeded()
    await box.getByText(/./).last().click()
    const description = box.locator('[contenteditable="true"]')
    await expect(description).toBeVisible()
    await description.click()
    await page.setViewportSize({ width: 844, height: 200 })
    await expect(dialog).toHaveAttribute('data-sheet-mode', 'fullscreen')
    await page.keyboard.type('typing ')
    await expect(description).toBeFocused()
    const caret = await page.evaluate(() => {
      const r = window.getSelection()?.getRangeAt(0)
      const rect = r && (r.getClientRects()[0] ?? (r.startContainer as Element).getBoundingClientRect?.())
      return rect ? { top: rect.top, bottom: rect.bottom } : null
    })
    const chips = dialog.getByTestId('card-section-chips')
    const chipsBottom = (await chips.count()) ? (await chips.boundingBox())!.y + (await chips.boundingBox())!.height : 0
    expect(caret, 'a caret exists').not.toBeNull()
    console.log(`#3561 description caret ${caret!.top.toFixed(0)}-${caret!.bottom.toFixed(0)}, chips end ${chipsBottom.toFixed(0)}, viewport 200`)
    expect(caret!.top).toBeGreaterThanOrEqual(chipsBottom)
    expect(caret!.bottom).toBeLessThanOrEqual(200)
  })

  test('rotating keeps the card, the tab, the comment and description drafts, and the title edit', async ({ page }) => {
    const dialog = await openCard(page)
    const portrait = () => page.setViewportSize({ width: 390, height: 844 })
    const landscape = () => page.setViewportSize({ width: 844, height: 390 })
    await portrait()
    await expect(dialog.getByTestId('card-phone-bar')).toBeVisible()
    await dialog.getByTestId('comment-composer-pinned').locator('[contenteditable="true"]').click()
    await page.keyboard.type('Draft comment')
    const description = dialog.locator('[data-paste-target="description"] [contenteditable="true"]')
    await dialog.locator('[data-paste-target="description"]').scrollIntoViewIfNeeded()
    await dialog.locator('[data-paste-target="description"]').getByText(/./).last().click()
    await expect(description).toBeVisible()
    await description.click()
    await page.keyboard.type('Draft description ')
    for (const rotate of [landscape, portrait, landscape]) {
      await rotate()
      await expect(dialog.getByTestId('card-landscape-comment')).toHaveCount(rotate === landscape ? 1 : 0)
      await expect(dialog).toHaveAttribute('data-sheet-mode', 'fullscreen')
      await expect(description).toContainText('Draft description')
      await expect(dialog.getByTestId('comment-composer-pinned')).toContainText('Draft comment')
    }
    // A title edit in progress keeps its text and focus across the one input that remounts.
    const title = dialog.getByLabel('Card title')
    await title.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('Renamed while rotating')
    await portrait()
    await expect(dialog.getByTestId('card-phone-bar')).toBeVisible()
    await expect(title).toHaveValue('Renamed while rotating')
    await expect(title).toBeFocused()
  })

  test('the Comments and history tab survives a rotation', async ({ page }) => {
    const dialog = await openCard(page, { comments: 2 })
    const tab = dialog.getByRole('tab', { name: /^Comments and history/ })
    await tab.click()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await page.setViewportSize({ width: 844, height: 390 })
    await expect(tab).toHaveAttribute('aria-selected', 'true')
  })

  test('the smallest landscape phone, 640x360, gets the layout', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 360 })
    const dialog = await openCard(page, { children: true })
    await expect(dialog.getByTestId('card-landscape-comment')).toBeVisible()
    await expect(page.getByTestId('card-phone-bar')).toHaveCount(0)
    expect((await shares(dialog)).body).toBeGreaterThanOrEqual(0.55)
    expect((await dialog.boundingBox())!.width).toBe(640)
  })

  test('the onboarding tour points at a comment box that is on screen', async ({ page }) => {
    await routeAuth(page)
    const fresh = { ...USER, has_completed_tour: false }
    await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fresh) }))
    await page.route('**/api/v1/auth/me/', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fresh) }))
    await routeBoard(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const tip = page.getByTestId('tour-tooltip')
    await expect(tip).toBeVisible({ timeout: 10_000 })
    const counter = tip.getByText(/^Step \d+ of \d+$/)
    for (let i = 0; i < 8 && !(await page.getByRole('heading', { name: 'Open a card' }).isVisible()); i++) {
      const before = await counter.textContent()
      await tip.getByRole('button', { name: 'Next' }).click()
      await expect(counter).not.toHaveText(before ?? '')
    }
    await tip.getByRole('button', { name: 'Open card' }).click()
    await expect(page.getByRole('heading', { name: 'Add a comment' })).toBeVisible()
    await expect(page.locator('[data-tour-step="comment-composer"]')).toBeInViewport({ ratio: 1 })
  })
})

test.describe('a tablet keeps the docked sheet (#3561)', () => {
  for (const viewport of [{ width: 768, height: 1024 }, { width: 1024, height: 768 }]) {
    test.describe(`${viewport.width}x${viewport.height}`, () => {
      test.use({ viewport, hasTouch: true, isMobile: true })
      test('docked, with the dock toggle and no landscape tab line', async ({ page }) => {
        const dialog = await openCard(page)
        await expect(dialog).toHaveAttribute('data-sheet-mode', 'docked')
        await expect(dialog.getByTestId('card-landscape-comment')).toHaveCount(0)
        await expect(dialog.getByRole('list', { name: 'Key facts' }).getByTestId('card-move-button')).toBeVisible()
      })
    })
  }
})

test.describe('a short desktop window with a mouse keeps the docked sheet (#3561)', () => {
  test.use({ viewport: { width: 844, height: 390 } })
  test('docked at 844x390', async ({ page }) => {
    const dialog = await openCard(page)
    await expect(dialog).toHaveAttribute('data-sheet-mode', 'docked')
    await expect(dialog.getByTestId('card-landscape-comment')).toHaveCount(0)
    await expect(dialog.getByRole('list', { name: 'Key facts' }).getByRole('button', { name: `Move card: in ${COLUMN.name}` })).toBeVisible()
  })
})
