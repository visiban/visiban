import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'

// #2927 — board chrome phase 2: the tabs collapse into `● Board ▾` on real scrolling, past 120px, and come back
// under 8px. Since #3122/#3123 only the tabs fold: Live, Activity and Board actions ⋮ live in the header row, which
// never collapses, and Board ▾ takes the tabs' own spot (inline in the toolbar row, or the first spot of the row when
// the give-way order had put the tabs on their own line, which then collapses with them). Runs on a 55-lane, 440-card board, so the same board measures scroll frame cost.

const LANE_COUNT = 55
const PER_LANE = 8
const LANES = Array.from({ length: LANE_COUNT }, (_, i) => ({
  ...SWIMLANE, id: i + 1, uid: `lane${String(i + 1).padStart(6, '0')}x`, name: `Lane ${i + 1}`, position: i, wip_limit: 50,
}))
const CARDS = LANES.flatMap((lane, li) =>
  Array.from({ length: PER_LANE }, (_, k) => ({
    ...CARD, id: 1000 + li * PER_LANE + k, uid: `c${String(li).padStart(3, '0')}${String(k).padStart(7, '0')}`,
    title: `${lane.name} card ${k + 1}`, swimlane: lane.id, position: k, due_date: null,
  })),
)

async function openBoard(page: Page, opts: { offline?: boolean } = {}) {
  await routeAuth(page)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_FULL, swimlanes: LANES, cards: CARDS }) }),
  )
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  // The latest board socket, so a test can drop the connection mid-session; later connects stay offline.
  let socket: { close: () => Promise<void> } | null = null
  let dropped = false
  await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
    if (opts.offline || dropped) { ws.close(); return }
    socket = ws
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText('Lane 1 card 1').first()).toBeVisible({ timeout: 10_000 })
  return { dropSocket: async () => { dropped = true; await socket?.close() } }
}

const tabsRow = (page: Page) => page.getByTestId('board-tabs-row')
/** The tabs are on screen and reachable: drawn, with no aria-hidden (or inert) ancestor. */
const tabsReachable = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="board-toolbar"]'))
  .some((el) => !el.closest('[aria-hidden="true"],[inert]') && el.getBoundingClientRect().height > 1))
const expectTabsShown = async (page: Page) => { await expect.poll(() => tabsReachable(page)).toBe(true); await expect(boardMenu(page)).toHaveCount(0) }
const expectTabsFolded = async (page: Page) => { await expect(boardMenu(page)).toBeVisible(); await expect.poll(() => tabsReachable(page)).toBe(false) }
const focusInHidden = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[aria-hidden="true"],[inert]'))
const focusInTabs = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[data-testid="board-toolbar"]'))
const scroller = (page: Page) => page.locator('[data-board-scroll]')
const boardMenu = (page: Page) => page.getByRole('button', { name: 'Board menu' })

/** A real wheel over the board, the way a mouse or trackpad scrolls it. */
async function wheel(page: Page, dy: number) {
  const b = (await scroller(page).boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.wheel(0, dy)
}

test.describe('tabs row collapse (#2927)', () => {
  test('collapses past 120px of wheel scrolling, hides the row from focus, and expands near the top', async ({ page }) => {
    await openBoard(page)
    await expectTabsShown(page)
    await wheel(page, 60)
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(30)
    await expect(boardMenu(page)).toHaveCount(0) // Flow-2: nothing changes yet

    await wheel(page, 400)
    await expectTabsFolded(page)
    // A tabs line the give-way order split off (step 4 and up) is hidden from focus and gives its height to the
    // board; below step 4 there is no such line, Board ▾ replaces the tabs in the row. Step 4 itself, with the
    // compensation, is the dedicated test below.
    if (Number(await page.getByTestId('board-controls').getAttribute('data-give-way')) >= 4) {
      await expect(tabsRow(page)).toHaveAttribute('aria-hidden', 'true')
      await expect(tabsRow(page)).toHaveAttribute('inert', '')
      await expect.poll(async () => (await tabsRow(page).boundingBox())!.height).toBeLessThan(1)
    } else {
      await expect(tabsRow(page)).toHaveCount(0)
    }
    await expect(page.getByRole('note')).toHaveText('Board tabs moved here')
    // Board ▾ is the first control of the toolbar row, in the tabs' spot.
    await expect(page.getByTestId('board-controls').getByRole('button').first()).toHaveAccessibleName('Board menu')

    // Focus never lands on a hidden control or a folded tab.
    await page.getByTestId('board-controls').getByRole('button').first().focus()
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab')
      expect(await focusInHidden(page)).toBe(false)
      expect(await focusInTabs(page)).toBe(false)
    }

    // Tabbing onto the column headers scrolled the board back to the top by focus, which by design does not
    // expand the row (the row stays collapsed, as the loop above asserted). A real wheel does.
    await wheel(page, 300)
    await expectTabsFolded(page)
    await wheel(page, -20_000)
    await expectTabsShown(page)
  })

  // #3123: at give-way step 4 the tabs are a line of their own above the row, and that line is what collapses. The
  // collapse must keep step 4 (no content-key change) and give the line's height back through the scrollTop
  // compensation, so the cards do not jump. The width that reaches step 4 depends on the fonts, so it is searched for.
  test('at give-way step 4 the tabs line collapses with scrollTop compensation: the cards do not jump (#3123)', async ({ page }) => {
    await openBoard(page)
    const controls = page.getByTestId('board-controls')
    let width = 0
    for (let w = 1280; w >= 640; w -= 10) {
      await page.setViewportSize({ width: w, height: 900 })
      await expect.poll(() => controls.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 || el.getAttribute('data-give-way') === '5')).toBe(true)
      if ((await controls.getAttribute('data-give-way')) === '4') { width = w; break }
    }
    expect(width, 'a viewport width that reaches give-way step 4').toBeGreaterThan(0)
    await expect(tabsRow(page)).toBeVisible()
    const lineHeight = (await tabsRow(page).boundingBox())!.height
    expect(lineHeight).toBeGreaterThan(20)
    // A real wheel marks the input, then the scroll lands at a known offset; the card's y is read in the same task,
    // before the collapse can commit.
    await wheel(page, 10)
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0) // the wheel has landed
    const yBefore = await scroller(page).evaluate((el) => {
      el.scrollTop = 400
      const card = Array.from(el.querySelectorAll('*')).find((e) => e.childElementCount === 0 && e.textContent === 'Lane 4 card 1')!
      return card.getBoundingClientRect().y
    })
    await expectTabsFolded(page)
    await expect.poll(async () => (await tabsRow(page).boundingBox())!.height).toBeLessThan(1)
    await expect(controls).toHaveAttribute('data-give-way', '4')
    const yAfter = await scroller(page).evaluate((el) => {
      const card = Array.from(el.querySelectorAll('*')).find((e) => e.childElementCount === 0 && e.textContent === 'Lane 4 card 1')!
      return card.getBoundingClientRect().y
    })
    expect(Math.abs(yAfter - yBefore), `the card moved ${yAfter - yBefore}px across a ${lineHeight}px collapse`).toBeLessThanOrEqual(2)
  })

  test('a scroll with no wheel, touch or scrollbar input (focus, scrollIntoView) never collapses it', async ({ page }) => {
    await openBoard(page)
    await scroller(page).evaluate((el) => { el.scrollTop = 900 })
    await page.getByText('Lane 30 card 1').first().scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    await expectTabsShown(page)
  })

  test('the Board menu lists the tabs and Show board tabs, no board actions (#3123); Show board tabs brings the row back with focus on the tab', async ({ page }) => {
    await openBoard(page)
    await wheel(page, 600)
    await boardMenu(page).click()
    const menu = page.getByRole('menu', { name: 'Board' })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitemradio', { name: /Board/ })).toHaveAttribute('aria-checked', 'true')
    for (const name of [/Summary/, /Analytics/]) await expect(menu.getByRole('menuitemradio', { name })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Show board tabs' })).toBeVisible()
    // #3122: the board-wide actions stay in the header row, which never collapses, so the menu repeats none of them.
    for (const name of [/^Activity/, /^Full history/, /^Keyboard shortcuts/, /^Export/, /Settings/, /^Add column/]) await expect(menu.getByRole('menuitem', { name })).toHaveCount(0)
    await expect(page.getByRole('banner').getByRole('button', { name: 'Board actions', exact: true })).toBeVisible()
    await expect(menu.getByTestId('overflow-menu-footer')).toHaveText('Live: connected')
    await expect(page.getByRole('note')).toHaveCount(0) // opening the menu clears the first-collapse hint

    await menu.getByRole('menuitem', { name: 'Show board tabs' }).click()
    await expectTabsShown(page)
    await expect(page.getByRole('navigation', { name: 'Board toolbar' }).locator('[aria-current="page"]')).toBeFocused()
    // Held open: the next wheel does not collapse it again until the board is back near the top.
    await wheel(page, 300)
    await page.waitForTimeout(250)
    await expect(boardMenu(page)).toHaveCount(0)

    // Once per session: back to the top, collapse again, no hint.
    await wheel(page, -20_000)
    await wheel(page, 600)
    await expect(boardMenu(page)).toBeVisible()
    await expect(page.getByRole('note')).toHaveCount(0)
  })

  // #3123 — Board ▾ takes the tabs' spot, not the end slot (#3025 put it there), so the admin's "+ Column" stays at
  // the end of the row while the tabs are folded, and the Board menu has no Add column copy.
  test('+ Column stays in the row and opens the add-column dialog while the tabs are folded (#3123)', async ({ page }) => {
    await openBoard(page)
    await expect(page.getByTestId('toolbar-add-column')).toBeVisible()
    await wheel(page, 600)
    await expect(boardMenu(page)).toBeVisible()
    const add = page.getByRole('button', { name: 'Add column', exact: true })
    await expect(add).toBeVisible()
    expect((await add.boundingBox())!.x).toBeGreaterThan((await boardMenu(page).boundingBox())!.x)
    await add.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByPlaceholder('e.g. In Progress')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Add Column', exact: true })).toBeVisible()
  })

  // Board ▾ unmounts whenever the row comes back. Focus on it, or in its open menu, goes to the current tab, never to
  // <body>, including when nothing the user did on the menu brought the row back.
  const currentTab = (page: Page) => page.getByRole('navigation', { name: 'Board toolbar' }).locator('[aria-current="page"]')

  test('focus on Board ▾ goes to the current tab when a wheel back to the top expands the row', async ({ page }) => {
    await openBoard(page)
    await wheel(page, 600)
    await boardMenu(page).focus()
    await expect(boardMenu(page)).toBeFocused()
    await wheel(page, -20_000)
    await expectTabsShown(page)
    await expect(currentTab(page)).toBeFocused()
  })

  test('focus in the open Board menu goes to the current tab when the connection drops and forces the row open', async ({ page }) => {
    const { dropSocket } = await openBoard(page)
    await wheel(page, 600)
    await boardMenu(page).click()
    const item = page.getByRole('menu', { name: 'Board' }).getByRole('menuitem', { name: 'Show board tabs' })
    await item.focus()
    await expect(item).toBeFocused()
    await dropSocket()
    await expectTabsShown(page)
    await expect(currentTab(page)).toBeFocused()
  })

  // #3122: Board actions ⋮ lives in the header row, which never collapses, so `.` opens it at once while the tabs are
  // folded, with no expand first. It stays open: `.` lands while the row is still folding, and the scrollTop
  // compensation frames that follow are not outside scrolls (utils/compensatingScroll; this flaked 4 in 12 before).
  for (const motion of ['no-preference', 'reduce'] as const) {
    test(`\`.\` opens Board actions in the header while the tabs are folded (reduced motion: ${motion})`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: motion })
      await openBoard(page)
      await wheel(page, 600)
      await expect(boardMenu(page)).toBeVisible()
      await page.keyboard.press('.')
      const menu = page.getByRole('menu', { name: 'Board actions' })
      await expect(menu).toBeVisible()
      await page.waitForTimeout(400)
      await expect(menu).toBeVisible()
      await expect(page.getByRole('banner').getByRole('button', { name: 'Board actions', exact: true })).toHaveAttribute('aria-expanded', 'true')
    })
  }

  test('a degraded connection always shows the tabs row', async ({ page }) => {
    await openBoard(page, { offline: true })
    await expect(page.getByText(/Offline/).first()).toBeVisible({ timeout: 15_000 })
    await wheel(page, 800)
    await page.waitForTimeout(300)
    await expectTabsShown(page)
  })

  test('keyboard focus in the row holds it open while scrolling, a mouse click in it does not', async ({ page }) => {
    await openBoard(page)
    // Tab from the top of the page until focus is in the tabs row (keyboard focus, so :focus-visible).
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press('Tab')
      if (await focusInTabs(page)) break
    }
    expect(await focusInTabs(page)).toBe(true)
    await wheel(page, 600)
    await page.waitForTimeout(500)
    await expectTabsShown(page)

    // A mouse click on a tab leaves focus in the row without a focus ring: scrolling collapses it.
    await page.getByRole('navigation', { name: 'Board toolbar' }).locator('[aria-current="page"]').click()
    await wheel(page, 300)
    await expectTabsFolded(page)
  })

  test('phones never collapse', async ({ page }) => {
    await openBoard(page)
    await page.setViewportSize({ width: 390, height: 800 })
    await scroller(page).dispatchEvent('touchmove')
    await scroller(page).evaluate((el) => { el.dispatchEvent(new Event('wheel')); el.scrollTop = 900 })
    await page.waitForTimeout(250)
    expect(await scroller(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(120)
    // Tier 2 is not rendered on a phone, so a missing Board menu proves nothing: the row itself must stay reachable.
    await expectTabsShown(page)
  })

  for (const mode of ['collapse on', 'baseline: forced expanded (offline)'] as const) {
    test(`perf: scroll frame cost on 55 lanes / 440 cards with sticky bands, ${mode}`, async ({ page }) => {
      await openBoard(page, { offline: mode !== 'collapse on' })
      const b = (await scroller(page).boundingBox())!
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
      await page.evaluate(() => {
        const w = window as unknown as { __frames: number[]; __long: number }
        w.__frames = []
        w.__long = 0
        new PerformanceObserver((l) => { w.__long += l.getEntries().length }).observe({ type: 'longtask', buffered: false })
        let last = performance.now()
        const tick = (t: number) => { w.__frames.push(t - last); last = t; if (w.__frames.length < 2000) requestAnimationFrame(tick) }
        requestAnimationFrame(tick)
      })
      // Down past the threshold and back up, twice: two collapses and two expands under a continuous wheel.
      for (let round = 0; round < 2; round++) {
        for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 120)
        for (let i = 0; i < 22; i++) await page.mouse.wheel(0, -120)
      }
      const { frames, long } = await page.evaluate(() => {
        const w = window as unknown as { __frames: number[]; __long: number }
        return { frames: w.__frames.slice(1), long: w.__long }
      })
      const sorted = [...frames].sort((a, c) => a - c)
      const p = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
      const report = `${mode}: frames=${frames.length} p50=${p(0.5).toFixed(1)}ms p95=${p(0.95).toFixed(1)}ms max=${sorted[sorted.length - 1].toFixed(1)}ms longtasks=${long}`
      test.info().annotations.push({ type: 'perf-2927', description: report })
      console.log(`[perf-2927] ${report}`)
      expect(frames.length).toBeGreaterThan(10)
    })
  }

  // Regenerates the docs screenshots (docs/features/images/board-tabs-*.png) from the mocked board above.
  // Run with CAPTURE_2927_DOCS=1; skipped otherwise so a normal run writes nothing.
  test('docs screenshots: expanded, collapsed, menu open', async ({ page }) => {
    test.skip(!process.env.CAPTURE_2927_DOCS, 'set CAPTURE_2927_DOCS=1 to regenerate the docs screenshots')
    const dir = '../docs/features/images'
    await openBoard(page)
    await page.screenshot({ path: `${dir}/board-tabs-expanded.png`, clip: { x: 0, y: 0, width: 1440, height: 260 } })
    await wheel(page, 500)
    await expect(boardMenu(page)).toBeVisible()
    await page.screenshot({ path: `${dir}/board-tabs-collapsed.png`, clip: { x: 0, y: 0, width: 1440, height: 260 } })
    await boardMenu(page).click()
    await expect(page.getByRole('menu')).toBeVisible()
    await page.screenshot({ path: `${dir}/board-tabs-menu.png`, clip: { x: 0, y: 0, width: 1440, height: 560 } })
  })
})
