import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Page, type WebSocketRoute } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO, SWIMLANE, USER } from './fixtures/board'

// #1358 — the opt-in "Needs attention" line under the board toolbar.

const TITLES = [
  'Renew the platform agreement with the customer before the end of the quarter',
  'Security review of the export service',
  'Quote for the second region',
  'Follow up on the pilot',
  'Update the runbook',
]
const cards = TITLES.map((title, i) => ({
  ...CARD, id: i + 1, uid: `card00000${i + 1}a`, title, position: i,
  ...(i === 0 && { blocked_at: '2026-01-02T00:00:00Z', blocked_reason: 'waiting on legal to answer the third round of questions', is_blocked: true }),
}))
const board = { ...BOARD_FULL, cards }
const attention = {
  definition: 'd', stalled_threshold_days: 7, waiting_excluded: 1, cycle_time_percentiles: { p50: 4, p85: 8.4, p95: 20 },
  items: cards.map((c, i) => ({
    card_uid: c.uid, column_uid: COLUMN_TODO.uid, swimlane_id: SWIMLANE.id, age_days: 30 - i, blocked_days: 0, unmoved_days: 20,
    column_age_days: 20, stale_threshold_days: 14, reasons: i === 0 ? ['blocked', 'past_p85', 'stalled'] : i % 2 ? ['past_p85'] : ['stalled'], block_reason: null,
  })),
  cards: cards.map((c) => ({ uid: c.uid, id: c.id, title: c.title, archived: false, assignee: null, swimlane: { id: SWIMLANE.id, name: SWIMLANE.name } })),
  items_total: 7, sampled: true,
}

type Reply = { status: number; body: unknown }

async function open(page: Page, { on = true, theme = 'light', cards: drawn = cards, respond = (n: number): Reply | Promise<Reply> => { void n; return { status: 200, body: attention } } } = {}) {
  let requests = 0
  await page.addInitScript(([id, isOn, t]) => {
    localStorage.setItem('user:prefs:theme', t as string)
    if (isOn && !sessionStorage.getItem('seeded')) localStorage.setItem(`board:${id}:attention-strip`, 'on')
    sessionStorage.setItem('seeded', '1')
  }, [board.id, on, theme] as const)
  // The account carries the theme too, or its sync puts 'system' back over the stored one.
  await routeAuth(page)
  await page.route(/\/api\/v1\/auth\/(user|me)\/$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...USER, theme }) }))
  await routeBoard(page, { ...board, cards: drawn } as unknown as typeof BOARD_FULL)
  let socket: WebSocketRoute | undefined
  await page.routeWebSocket(`**/ws/boards/${board.id}/`, (ws) => {
    socket = ws
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
  await page.route(/\/metrics\/attention\//, async (route) => {
    requests += 1
    const { status, body } = await respond(requests)
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.goto(`/boards/${board.id}`)
  await expect(page.locator('[data-board-scroll]')).toBeVisible()
  return { requests: () => requests, send: (event: string, data: object) => socket!.send(JSON.stringify({ event, data })) }
}
const strip = (page: Page) => page.getByRole('group', { name: 'Needs attention' })
const boardTop = async (page: Page) => (await page.locator('[data-board-scroll]').boundingBox())!.y
const landmarks = (page: Page) => page.evaluate(() => document.querySelectorAll('nav,main,header,aside,footer,[role="navigation"],[role="region"],[role="banner"],[role="complementary"],section[aria-label],section[aria-labelledby]').length)

for (const [width, shown] of [[1280, 3], [768, 2], [390, 0], [320, 0]] as const) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width < 1000 })

    test('is off until View turns it on, takes one fixed line and adds no landmark', async ({ page }) => {
      const { requests } = await open(page, { on: false })
      await expect(page.locator('[data-card-id="1"]').first()).toBeVisible()
      await expect(strip(page)).toHaveCount(0)
      expect(requests()).toBe(0)
      const [top, marks] = [await boardTop(page), await landmarks(page)]

      await page.getByTestId('view-menu-trigger').click()
      await page.getByRole('checkbox', { name: 'Show what needs attention' }).check()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('attention-all')).toBeVisible()
      expect(await landmarks(page)).toBe(marks)
      const line = (await strip(page).boundingBox())!.height
      expect(await boardTop(page) - top).toBeCloseTo(line, 0)
      await expect(page.locator('[data-testid="attention-item"]:visible')).toHaveCount(shown)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

      await page.getByTestId('view-menu-trigger').click()
      await page.getByRole('checkbox', { name: 'Show what needs attention' }).uncheck()
      await page.keyboard.press('Escape')
      await expect(strip(page)).toHaveCount(0)
      expect(await boardTop(page)).toBeCloseTo(top, 0)
      expect(requests()).toBe(1)
    })

    test('the list floats over the board, fits the screen and opens a card that gives focus back', async ({ page }) => {
      await open(page)
      const all = page.getByTestId('attention-all')
      await expect(all).toContainText('7')
      const top = await boardTop(page)
      await all.click()
      const list = page.getByRole('dialog', { name: 'Needs attention' })
      await expect(list.getByTestId('attention-row')).toHaveCount(5)
      await expect(list.getByText('Showing 5 of 7.')).toBeVisible()
      expect(await boardTop(page)).toBeCloseTo(top, 0)
      const box = (await list.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      expect(box.y + box.height).toBeLessThanOrEqual(844.5)
      await list.getByTestId('attention-row').nth(1).click()
      await expect(list).toHaveCount(0)
      const sheet = page.getByRole('dialog', { name: TITLES[1] })
      await expect(sheet).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
      await expect(all).toBeFocused()
    })

    for (const theme of ['light', 'dark'] as const) {
      test(`passes axe closed and open, ${theme}`, async ({ page }) => {
        await open(page, { theme })
        await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/)
        const all = page.getByTestId('attention-all')
        await expect(all).toContainText('7')
        const scan = async (include: string) =>
          (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).include(include).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
        expect(await scan('[data-testid="attention-strip"]')).toEqual([])
        await all.click()
        await expect(page.getByTestId('attention-panel')).toBeVisible()
        expect(await scan('[data-testid="attention-panel"]')).toEqual([])
      })
    }
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`dimmed rows of cards that have left pass axe, ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 844 })
    // The first card finished and the second is gone since the list was made.
    await open(page, { theme, cards: cards.filter((c) => c.id !== 2).map((c) => (c.id === 1 ? { ...c, column: COLUMN_DONE.id } : c)) })
    await expect(page.getByTestId('attention-item').nth(0)).toContainText('Now in Done')
    await expect(page.getByTestId('attention-item').nth(1)).toContainText('No longer on the board')
    await page.getByTestId('attention-all').click()
    await expect(page.getByTestId('attention-panel')).toBeVisible()
    for (const include of ['[data-testid="attention-strip"]', '[data-testid="attention-panel"]']) {
      expect((await new AxeBuilder({ page }).withRules(['color-contrast']).include(include).analyze()).violations.flatMap((v) => v.nodes.map((n) => n.html))).toEqual([])
    }
  })
}

test.describe('touch targets', () => {
  for (const width of [768, 390, 320]) {
    test(`are at least 44px tall at ${width}px`, async ({ browser }) => {
      // A phone or tablet, not a narrow desktop window: `isMobile` is what makes the pointer coarse.
      const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true })
      const page = await context.newPage()
      await open(page)
      await expect(page.getByTestId('attention-all')).toContainText('7')
      const small = (root: string) => page.locator(`${root} button:visible`).evaluateAll((els) =>
        els.map((el) => ({ name: el.textContent, h: el.getBoundingClientRect().height })).filter(({ h }) => h < 43.5))
      expect(await small('[data-testid="attention-strip"]')).toEqual([])
      await page.getByTestId('attention-all').tap()
      await expect(page.getByTestId('attention-panel')).toBeVisible()
      expect(await small('[data-testid="attention-panel"]')).toEqual([])
      await context.close()
    })
  }
})

test('every state keeps the same height', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 })
  let answerFirst: (reply: Reply) => void = () => {}
  const first = new Promise<Reply>((resolve) => { answerFirst = resolve })
  const failed = { status: 500, body: {} }
  const { send } = await open(page, {
    respond: (n) => n === 1 ? first : n === 2 ? { status: 200, body: { ...attention, items: [], cards: [], items_total: 0 } } : failed,
  })
  const keepsHeight = async (text: string) => {
    await expect(strip(page)).toContainText(text)
    expect((await strip(page).boundingBox())!.height).toBeCloseTo(41, 0)
  }
  await keepsHeight('Checking cards…')
  answerFirst(failed)
  await keepsHeight("Couldn't load this list.")
  await strip(page).getByRole('button', { name: 'Retry' }).click()
  await keepsHeight('Nothing needs attention.')
  send('card.deleted', { card_uid: cards[4].uid })
  await keepsHeight('Cards changed')
  await strip(page).getByRole('button', { name: 'Update' }).click()
  await keepsHeight("Couldn't update. Showing")
})

test('a refusal is remembered and waits for a press', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 })
  const { requests } = await open(page, { respond: () => ({ status: 503, body: { code: 'analytics_timeout' } }) })
  await expect(strip(page)).toContainText('This took longer than the server allows. Ask your administrator.')
  await expect(strip(page).getByRole('button')).toHaveCount(0)
  // Leaving the Board tab and coming back shows the stored refusal; it does not ask again.
  await page.keyboard.press('a')
  await expect(strip(page)).toHaveCount(0)
  await page.keyboard.press('b')
  await expect(strip(page)).toContainText('This took longer than the server allows.')
  expect(requests()).toBe(1)
})

test('keyboard: Tab goes from View to the items to "All 7", and Escape closes only the list', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 })
  await open(page)
  await expect(page.getByTestId('attention-item')).toHaveCount(3)
  await page.getByTestId('view-menu-trigger').focus()
  const order: string[] = []
  for (let i = 0; i < 12 && order[order.length - 1] !== 'attention-all'; i++) {
    await page.keyboard.press('Tab')
    const id = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '')
    if (id.startsWith('attention-')) order.push(id)
  }
  expect(order).toEqual(['attention-item', 'attention-item', 'attention-item', 'attention-all'])
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('attention-row').first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('attention-panel')).toHaveCount(0)
  await expect(page.getByTestId('attention-all')).toBeFocused()
  await expect(strip(page)).toBeVisible()
})

// #3593 — a resize closes the list; focus inside it goes to All N, drawn anew below 600px.
for (const width of [900, 390]) {
  test(`a resize to ${width}px with focus in the list leaves it on All N`, async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 844 })
    await open(page)
    const all = page.getByTestId('attention-all')
    await all.click()
    await page.getByRole('button', { name: 'Open in Analytics' }).focus()
    await page.setViewportSize({ width, height: 844 })
    await expect(page.getByRole('dialog', { name: 'Needs attention' })).toHaveCount(0)
    await expect(all).toBeFocused()
  })
}
