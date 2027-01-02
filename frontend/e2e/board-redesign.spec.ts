import { test, expect, type Locator, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { REDESIGN_BOARD, REDESIGN_MOVEMENTS, REDESIGN_NOW } from './fixtures/redesign-board'

/**
 * Board redesign fidelity baseline (#2279). Each test captures one state of the
 * seeded sample board (`e2e/fixtures/redesign-board.ts`) and compares it with its
 * pinned `toHaveScreenshot` image; the references they were reviewed against live in
 * `docs/development/board-redesign/`. The board names the `classic` preset id on
 * purpose: that id resolves to this same board (#2279).
 *
 * Snapshots are Linux/Chromium images generated in the CI Playwright image; see
 * frontend/CLAUDE.md § Board presets for how to update them. On any other platform the
 * screenshot comparisons skip (with the reason) and the structural assertions still run.
 */
// An absolute pixel budget, not a ratio: on a 1440x2180 page a 1% ratio is about 31,000 pixels,
// enough to hide a priority badge or one card losing its aging tint. The images come from the
// same CI image that runs the comparison, so a few hundred pixels of antialiasing slack is plenty.
const SHOT = { animations: 'disabled' as const, maxDiffPixels: 300 }

const SHOT_SKIP_REASON =
  'screenshot baselines are Linux/Chromium images generated in the CI Playwright image; other platforms render fonts differently (frontend/CLAUDE.md § Board presets)'

/** `toHaveScreenshot` that skips, with a reason, off Linux. Assertions before it still run. */
async function expectShot(page: Page | Locator, name: string, options: { animations?: 'disabled' | 'allow'; maxDiffPixels?: number; fullPage?: boolean } = {}) {
  test.skip(process.platform !== 'linux', SHOT_SKIP_REASON)
  await expect(page).toHaveScreenshot(name, options)
}

async function openBoard(page: Page, theme: 'light' | 'dark', search = '') {
  await page.clock.setFixedTime(new Date(REDESIGN_NOW))
  await page.addInitScript((t) => {
    window.localStorage.setItem('user:prefs:theme', t)
  }, theme)
  await routeAuth(page)
  await routeBoard(page, REDESIGN_BOARD as unknown as Parameters<typeof routeBoard>[1])
  // The activity drawer's saved-history request (#2596) answers with no rows (an unrouted
  // request would fail and show the drawer's error row in the capture), so replay the
  // sample's moves as live `card.moved` events after the socket connects: the reference
  // shows seven.
  await page.route(new RegExp(`/api/v1/boards/${REDESIGN_BOARD.id}/movements/(\\?.*)?$`), (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, offset: 0, page_size: 50, results: [] }) }),
  )
  // Each event carries the card as it already is on the board, so the board does not change.
  // The movement id matters (#2596): the clock is frozen, so every row ties on time and the
  // drawer orders ties by id. Without it each row gets a random id and the order shuffles.
  await page.routeWebSocket(`**/ws/boards/${REDESIGN_BOARD.id}/`, (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
    setTimeout(() => {
      for (const m of REDESIGN_MOVEMENTS) {
        const card = REDESIGN_BOARD.cards.find((c) => c.uid === m.card_uid)
        ws.send(JSON.stringify({
          event: 'card.moved',
          data: { card, movement: { id: m.id, from_column_name: m.from_column_name, to_column_name: m.to_column_name, moved_by: m.moved_by } },
        }))
      }
    }, 1_000)
  })
  // The peek panel's history reads the card's own movements.
  await page.route(`**/api/v1/boards/${REDESIGN_BOARD.id}/cards/*/movements/`, (route) => {
    const id = Number(route.request().url().match(/cards\/(\d+)\/movements/)?.[1])
    const card = REDESIGN_BOARD.cards.find((c) => c.id === id)
    // The card's last move is the one that put it in its column, so the history agrees with the
    // stale banner ("In <column> for N days") and the time in each column instead of reading "3 h ago".
    const history = REDESIGN_MOVEMENTS.filter((m) => m.card_uid === card?.uid).map((m) => ({
      ...m,
      moved_at: card?.column_entered_at ?? m.moved_at,
    }))
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(history) })
  })
  // ...and its sub-column moves, from the timeline's gate group (#2365). None here, so the
  // peek history is the movements alone and the pinned peek capture is unchanged.
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/timeline\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, previous: null, results: [] }) }),
  )
  await page.goto(`/boards/${REDESIGN_BOARD.id}${search}`)
  await expect(page.locator('[data-card-id]').first()).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await page.evaluate(() => document.fonts.ready)
  // The replayed moves (above) are other people's, so each starts an arrival cue (#2892: a ring and
  // "Moved", 4s). A capture inside that window is a race; wait for the replay, then for the cues to end.
  await page.waitForTimeout(1_500)
  await expect(page.getByTestId('card-arrival')).toHaveCount(0, { timeout: 8_000 })
}

test.describe('board redesign baseline', () => {
  // Each reference is dark or light as drawn: board-light is light; board-dark, collapsed,
  // peek, activity, menus, states and phone are dark. The captures follow them.
  test.describe('desktop 1440', () => {
    // 2180 tall like the references, so the lower lanes (APAC, EMEA) are in the baseline.
    test.use({ viewport: { width: 1440, height: 2180 } })

    for (const theme of ['light', 'dark'] as const) {
      test(`board ${theme}`, async ({ page }) => {
        await openBoard(page, theme, '?preset=classic')
        await expectShot(page, `board-${theme}.png`, { ...SHOT, fullPage: true })
      })
    }

    // #3174: the stale count must not eat the name. At 1440 the headers are about 160px, and before the
    // compact count "Prospect" drew as "Pr…" and "Qualified" (stale cards and over its WIP limit) kept no
    // letter. Not a screenshot: it measures, so it runs on every platform.
    test('a column name keeps six readable characters beside the stale count and a WIP warning', async ({ page }) => {
      await openBoard(page, 'light', '?preset=classic')
      // Each header box that shows a stale count, wherever in the box the count sits.
      const headers = page.locator('div:has(> [data-testid="column-header-line"])').filter({ has: page.getByTestId('column-stale-count-button') })
      await expect(headers.first()).toBeVisible()
      // The case the owner named: Qualified carries a stale count and a WIP warning at once.
      const qualified = headers.filter({ has: page.getByTestId('column-name').filter({ hasText: /^Qualified$/ }) })
      await expect(qualified.getByTestId('column-count').locator('svg')).toHaveCount(1)
      const rows = await headers.evaluateAll((boxes) => boxes.map((box) => {
        const name = box.querySelector<HTMLElement>('[data-testid="column-name"]')!
        const ctx = document.createElement('canvas').getContext('2d')!
        const cs = getComputedStyle(name)
        ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
        const text = name.childNodes[0]?.textContent ?? ''
        // The width six characters and an ellipsis need, or the whole name when it is six or fewer.
        const need = text.length > 6 ? ctx.measureText(`${text.slice(0, 6)}…`).width : ctx.measureText(text).width
        return { text, width: name.getBoundingClientRect().width, need, header: box.getBoundingClientRect().width }
      }))
      // The 160px headers (a split stage is wider and keeps the count on its first line).
      const narrow = rows.filter((r) => r.header < 200)
      expect(narrow.map((r) => r.text)).toEqual(expect.arrayContaining(['Prospect', 'Qualified', 'Proposal Sent']))
      for (const r of narrow) {
        expect(r.width, `${r.text}: ${r.width.toFixed(1)}px, needs ${r.need.toFixed(1)}px`).toBeGreaterThanOrEqual(r.need - 0.5)
      }
    })
  })

  test.describe('desktop 1440 states', () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('a ?preset=classic link loads the redesigned board', async ({ page }) => {
      await openBoard(page, 'light', '?preset=classic')
      await expect(page.getByRole('button', { name: /^Classic, Preset/ })).toHaveCount(0) // picker lives in the View menu
      await expect(page.getByTestId('board-header-row')).toBeVisible()
      await expect(page.locator('[data-card-id]').first()).toBeVisible()
    })

    test('collapsed lanes', async ({ page }) => {
      await openBoard(page, 'dark')
      // #3124: Collapse all lives in the Lanes menu; Escape closes it before the shot.
      await page.getByTestId('lanes-menu-trigger').click()
      await page.getByRole('dialog', { name: 'Lanes' }).getByRole('button', { name: 'Collapse all' }).click()
      await expect(page.getByRole('dialog', { name: 'Lanes' }).getByRole('button', { name: 'Expand all' })).toBeEnabled()
      await page.keyboard.press('Escape')
      await expectShot(page, 'board-collapsed.png', SHOT)
    })

    // #2411: measured, so it runs on every platform.
    for (const count of [2, 3, 4]) {
      test(`a collapsed lane keeps the expanded cell's dividers, ${count} sub-columns (#2411)`, async ({ page }) => {
        const split = REDESIGN_BOARD.columns.find((c) => c.sub_columns.length > 0)!
        const names = [...split.sub_columns.map((s) => s.name), 'Third', 'Fourth'].slice(0, count)
        const board = {
          ...REDESIGN_BOARD,
          columns: REDESIGN_BOARD.columns.map((c) => c.id === split.id
            ? { ...c, sub_columns: names.map((name, i) => ({ id: 900 + i, uid: `split${i}`, name, position: i })) }
            : c),
        }
        await openBoard(page, 'dark')
        await routeBoard(page, board as unknown as Parameters<typeof routeBoard>[1])
        await page.reload()
        const lefts = async (locator: Locator) => locator.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x))
        const expanded: number[][] = []
        for (const name of names.slice(1)) {
          const subs = page.getByRole('group', { name: `${split.name}: ${name}`, exact: true })
          await expect(subs).toHaveCount(REDESIGN_BOARD.swimlanes.length)
          expanded.push(await lefts(subs))
        }
        await page.getByTestId('lanes-menu-trigger').click()
        await page.getByRole('dialog', { name: 'Lanes' }).getByRole('button', { name: 'Collapse all' }).click()
        await page.keyboard.press('Escape')
        // The header's own padding puts its dividers up to 2.5px off the cells' at three or more.
        const header = await lefts(page.getByTestId('column-sub-count'))
        expect(header).toHaveLength(count)
        const strips = page.getByTestId(`swimlane-strip-cell-${split.id}`)
        await expect(strips).toHaveCount(REDESIGN_BOARD.swimlanes.length)
        for (let i = 1; i < count; i++) {
          const dividers = await lefts(strips.getByTestId('swimlane-strip-sub-divider'))
          const own = dividers.filter((_, j) => j % (count - 1) === i - 1)
          expect(own).toHaveLength(REDESIGN_BOARD.swimlanes.length)
          own.forEach((x, lane) => {
            expect(Math.abs(x - expanded[i - 1][lane])).toBeLessThanOrEqual(0.5)
            expect(Math.abs(x - header[i])).toBeLessThanOrEqual(count === 2 ? 0.5 : 3)
            expect(x).toBe(own[0])
          })
        }
      })
    }

    test('hover peek is a non-modal dialog, not a panel (#2920)', async ({ page }) => {
      await openBoard(page, 'dark')
      const card = page.locator('[data-card-id]').first()
      const hoveredId = Number(await card.getAttribute('data-card-id'))
      const hovered = REDESIGN_BOARD.cards.find((c) => c.id === hoveredId)!
      await card.hover()
      // The peek (a non-modal dialog since #2920) is portaled, so tie it to the hovered card by its title, not just any tooltip.
      await expect(page.getByRole('dialog', { name: /^Card summary/ }).filter({ hasText: hovered.title })).toBeVisible({ timeout: 3_000 })
    })

    test('peek panel', async ({ page }) => {
      await openBoard(page, 'dark')
      // Shift+click opens the read-only peek panel the reference draws (#2358).
      await page.locator('[data-card-id]').first().click({ modifiers: ['Shift'] })
      await expect(page.getByRole('dialog', { name: /./ }).first()).toBeVisible()
      await expect(page.getByRole('button', { name: 'Close summary' })).toBeVisible()
      await page.mouse.move(0, 0)
      await expectShot(page, 'board-peek.png', SHOT)
    })

    test('activity drawer', async ({ page }) => {
      await openBoard(page, 'dark')
      await page.getByRole('button', { name: 'Activity', exact: true }).click()
      await expect(page.getByRole('complementary', { name: 'Activity' })).toBeVisible()
      await expect(page.getByRole('complementary', { name: 'Activity' }).getByText(REDESIGN_MOVEMENTS[0].card_title)).toBeVisible()
      await page.mouse.move(720, 890) // off the toolbar, so no tooltip draws over the board
      await expectShot(page, 'board-activity.png', SHOT)
    })

    test('view menu', async ({ page }) => {
      await openBoard(page, 'dark')
      await page.getByRole('button', { name: /^View/ }).first().click()
      await expect(page.getByText('Preset', { exact: true }).first()).toBeVisible()
      await expectShot(page, 'board-menu-view.png', SHOT)
    })

    test('empty board state', async ({ page }) => {
      await page.addInitScript(() => {
        window.localStorage.setItem('user:prefs:theme', 'dark')
      })
      await page.clock.setFixedTime(new Date(REDESIGN_NOW))
      await routeAuth(page)
      await routeBoard(page, { ...REDESIGN_BOARD, cards: [] } as unknown as Parameters<typeof routeBoard>[1])
      await page.goto(`/boards/${REDESIGN_BOARD.id}`)
      await expect(page.getByTestId('board-empty-state')).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await expectShot(page, 'board-state-empty.png', SHOT)
    })

    // Menus (#2394): the Filter panel and the ... menu, the two reference menus the View menu shot
    // does not cover. Opened one at a time (the reference draws all three side by side).
    test('filter menu', async ({ page }) => {
      // The reference opens the panel over two active filters (Label: Renewal and a second row), so
      // the capture carries the count badge, the highlighted rows and the chip row (#2450). The
      // second filter is Overdue rather than the reference's APAC lane rule: a lane rule travels
      // as a compact JSON URL param, and the panel's selected-row treatment is the same.
      const renewal = REDESIGN_BOARD.labels.find((l) => l.name === 'Renewal')!
      await openBoard(page, 'dark', `?f_labels=${renewal.id}&f_due=overdue`)
      await page.getByRole('button', { name: /^Filter/ }).first().click()
      await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible()
      await page.mouse.move(0, 0)
      await expectShot(page, 'board-menu-filter.png', SHOT)
    })

    // Column header reveals (#2450, #2389): the chevron and kebab appear on hover and focus without moving
    // anything. The structural assertions run on every platform; the captures only on Linux.
    function firstHeader(page: Page) {
      return page.getByTestId('column-add-card').first().locator('xpath=ancestor::div[contains(@class,"group/col")][1]')
    }

    test('column header hover reveals the kebab without moving "+"', async ({ page }) => {
      await openBoard(page, 'dark')
      const header = firstHeader(page)
      const add = header.getByTestId('column-add-card')
      const name = header.locator('button.truncate').first()
      await expect(add).toBeVisible()
      await page.mouse.move(0, 0)
      const kebab = header.getByRole('button', { name: /^Actions for column/ })
      await expect(kebab).toHaveCount(1)
      const before = await add.boundingBox()
      const nameBefore = await name.boundingBox()
      expect(Number(await kebab.evaluate((el) => getComputedStyle(el.closest('div.absolute') as HTMLElement).opacity))).toBe(0)
      await header.hover()
      await expect.poll(async () => Number(await kebab.evaluate((el) => getComputedStyle(el.closest('div.absolute') as HTMLElement).opacity))).toBe(1)
      expect((await add.boundingBox())!.x).toBe(before!.x)
      expect((await name.boundingBox())!.width).toBe(nameBefore!.width)
    })

    test('column header kebab stays visible while its menu is open and the pointer is off the header (#2646)', async ({ page }) => {
      await openBoard(page, 'dark')
      const header = firstHeader(page)
      const kebab = header.getByRole('button', { name: /^Actions for column/ })
      await header.hover()
      await kebab.click()
      await expect(kebab).toHaveAttribute('aria-expanded', 'true')
      await page.mouse.move(0, 0)
      await expect.poll(async () => Number(await kebab.evaluate((el) => getComputedStyle(el.closest('div.absolute') as HTMLElement).opacity))).toBe(1)
    })

    test('column header stats share the name line (#2926)', async ({ page }) => {
      await openBoard(page, 'dark')
      const header = firstHeader(page)
      const nameBox = (await header.locator('button.truncate, span.truncate').first().boundingBox())!
      const countBox = (await header.getByTestId('column-count').boundingBox())!
      expect(Math.abs((countBox.y + countBox.height / 2) - (nameBox.y + nameBox.height / 2))).toBeLessThanOrEqual(2)
      expect(countBox.x).toBeGreaterThan(nameBox.x)
    })

    test('column header hover', async ({ page }) => {
      await openBoard(page, 'dark')
      await firstHeader(page).hover()
      await expect(firstHeader(page).getByRole('button', { name: 'Collapse column' })).toBeVisible()
      await expectShot(page, 'board-header-hover.png', SHOT)
    })

    test('column header keyboard focus shows the chevron', async ({ page }) => {
      await openBoard(page, 'dark')
      await page.mouse.move(0, 0)
      const header = firstHeader(page)
      const chevron = header.getByRole('button', { name: 'Collapse column' })
      // The name button is the next tab stop after the chevron; focusing it is focus-within the header.
      await header.locator('button.truncate').first().focus()
      await expect.poll(async () => Number(await chevron.evaluate((el) => getComputedStyle(el).opacity))).toBe(1)
      // The chevron must not overlap the color dot (#2450).
      const c = (await chevron.boundingBox())!
      const d = (await header.locator('.color-dot').boundingBox())!
      expect(c.x + c.width).toBeLessThanOrEqual(d.x)
      await expectShot(page, 'board-header-chevron-focus.png', SHOT)
    })

    // #2763 supersedes #2450's menu item: the menu is Full history + Keyboard shortcuts only.
    test('overflow menu', async ({ page }) => {
      await openBoard(page, 'dark')
      await page.getByRole('button', { name: 'Board actions' }).click()
      await expect(page.getByRole('menu')).toBeVisible()
      await page.mouse.move(0, 0)
      await expectShot(page, 'board-menu-more.png', SHOT)
    })
  })

  // Board states (#2394): loading, filter matches nothing, offline, load error and view only. The
  // empty state is `board-state-empty.png` above. Each is held in place by a request or socket that
  // never answers, or by a fixed URL param, so the frame is stable. components.png is not captured
  // here because it is a component sheet, not a board state. The Stage settings panel is pinned
  // below (#2278): dark against stages-settings.png; light checked against light tokens, with no
  // light reference (owner-accepted 2026-12-13, `Stages.dc.html` has no light variant).
  // Known remaining divergence from the reference (#2450, #2389 landed): the offline banner stays amber
  // while reconnecting on purpose (#2342, danger only once failed), and the Filter panel's second active
  // filter is Overdue, not the reference's APAC lane rule. Column names truncate on one line with the
  // collapse chevron shown on hover or focus, as the reference draws them. Known baseline limit: bold lead-ins
  // ("View only.", "The board didn't load.", the no-match line) and font-semibold column names render at regular
  // weight, because the CI image's `system-ui` resolves to WenQuanYi Zen Hei, which has no bold face
  // (`fc-match 'system-ui:bold'`). Bold is asserted by unit tests; the baselines cannot show it.
  test.describe('desktop 1440 board states', () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    async function prime(page: Page) {
      await page.clock.setFixedTime(new Date(REDESIGN_NOW))
      await page.addInitScript(() => {
        window.localStorage.setItem('user:prefs:theme', 'dark')
      })
      await routeAuth(page)
    }

    test('loading skeleton', async ({ page }) => {
      await prime(page)
      await routeBoard(page, REDESIGN_BOARD as unknown as Parameters<typeof routeBoard>[1])
      // Held: the board request is never answered, so the skeleton stays.
      await page.route(`**/api/v1/boards/${REDESIGN_BOARD.id}/full/`, () => new Promise(() => {}))
      await page.goto(`/boards/${REDESIGN_BOARD.id}`)
      await expect(page.getByTestId('board-skeleton')).toBeVisible({ timeout: 15_000 })
      await expectShot(page, 'board-state-loading.png', SHOT)
    })

    test('filter matches nothing', async ({ page }) => {
      await prime(page)
      await routeBoard(page, { ...REDESIGN_BOARD, cards: REDESIGN_BOARD.cards.map((c) => ({ ...c, due_date: null })) } as unknown as Parameters<typeof routeBoard>[1])
      await page.goto(`/boards/${REDESIGN_BOARD.id}?show=due_soon`)
      await expect(page.getByTestId('board-no-match')).toContainText('No cards are due soon', { timeout: 15_000 })
      await page.evaluate(() => document.fonts.ready)
      await expectShot(page, 'board-state-no-match.png', SHOT)
    })

    test('offline', async ({ page }) => {
      await prime(page)
      await routeBoard(page, REDESIGN_BOARD as unknown as Parameters<typeof routeBoard>[1])
      // Every connection closes abnormally, so the status stays "reconnecting" (the retry never lands).
      await page.routeWebSocket(`**/ws/boards/${REDESIGN_BOARD.id}/`, (ws) => { ws.close({ code: 1006 }) })
      await page.goto(`/boards/${REDESIGN_BOARD.id}`)
      await expect(page.getByTestId('board-offline-banner')).toBeVisible({ timeout: 15_000 })
      await page.evaluate(() => document.fonts.ready)
      await expectShot(page, 'board-state-offline.png', SHOT)
    })

    test('load error', async ({ page }) => {
      await prime(page)
      await routeBoard(page, REDESIGN_BOARD as unknown as Parameters<typeof routeBoard>[1])
      await page.route(`**/api/v1/boards/${REDESIGN_BOARD.id}/full/`, (route) =>
        route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }),
      )
      await page.goto(`/boards/${REDESIGN_BOARD.id}`)
      await expect(page.getByTestId('board-load-error')).toBeVisible({ timeout: 15_000 })
      await expectShot(page, 'board-state-error.png', SHOT)
    })

    test('view only', async ({ page }) => {
      await prime(page)
      await routeBoard(page, { ...REDESIGN_BOARD, current_user_role: 'viewer' } as unknown as Parameters<typeof routeBoard>[1])
      await page.goto(`/boards/${REDESIGN_BOARD.id}`)
      await expect(page.getByTestId('board-view-only')).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('[data-card-id]').first()).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await expectShot(page, 'board-state-view-only.png', SHOT)
    })
  })

  // Stage settings (#2278): the Column settings dialog's Stage section (#3115), opened from the column menu.
  test.describe('desktop 1440 stage settings', () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    for (const theme of ['dark', 'light'] as const) {
      test(`stage settings ${theme}`, async ({ page }) => {
        await openBoard(page, theme)
        // The panel's "N cards will move" summary reads per-sub-column counts; none to report here.
        await page.route(`**/api/v1/boards/${REDESIGN_BOARD.id}/columns/*/stage-card-counts/`, (route) =>
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sub_columns: [] }) }),
        )
        // The kebab is revealed on hover and the column name overlaps it at this width, so open it by keyboard.
        const kebab = page.getByRole('button', { name: 'Actions for column "Discovery"' })
        await kebab.focus()
        await page.keyboard.press('Enter')
        await page.getByRole('menuitem', { name: 'Column settings…' }).click()
        const dialog = page.getByRole('dialog', { name: 'Column settings' })
        await expect(dialog).toBeVisible()
        await dialog.getByRole('tab', { name: 'Sub-columns & checks' }).click()
        await expect(dialog.getByText(/sub-column/i).first()).toBeVisible()
        await page.mouse.move(0, 0)
        // The header tooltip the kebab's hover left open must not sit behind the dialog.
        await expect(page.getByTestId('column-header-tooltip')).toBeHidden()
        await page.evaluate(() => document.fonts.ready)
        // The dialog body scrolls (a fixed 640px at most): pin the top, then the bottom (tracks and swimlane exceptions).
        await expectShot(dialog, `stage-settings-${theme}.png`, SHOT)
        await dialog.getByRole('tabpanel', { name: 'Sub-columns & checks' }).evaluate((el) => { el.scrollTop = el.scrollHeight })
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))))
        await expectShot(dialog, `stage-settings-${theme}-tracks.png`, SHOT)
      })
    }
  })

  test.describe('phone 390', () => {
    test.use({ viewport: { width: 390, height: 844 } })

    test('board phone', async ({ page }) => {
      await openBoard(page, 'dark')
      // The reference shows the gated stage (Discovery) with its sub-column control.
      await page.getByRole('tab', { name: /^Discovery,/ }).click()
      await expect(page.getByTestId('phone-sub-column-switcher')).toBeVisible()
      await expectShot(page, 'board-phone.png', { ...SHOT, fullPage: true })
    })
  })
})
