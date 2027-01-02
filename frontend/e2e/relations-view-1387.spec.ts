import { test, expect, type Locator, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'
import { borderColor, contrastRatio, surfaceColor, textColor } from './contrast'

/**
 * #1387: Relations view in a real browser: the map and its keys, the list on phones, the four-view Show as grid, and
 * the baselines. The images are Linux/Chromium, from the CI Playwright image (ui-conventions/board-grid.md § Baseline
 * images); other platforms skip only the comparison.
 */
const SHOT = { animations: 'disabled' as const, maxDiffPixels: 300 }
const LONG = 'Supercalifragilisticexpialidociousmigrationofeverycustomerrec' // 61 characters, no spaces
const DOING = { ...COLUMN_TODO, id: 3, uid: 'col0000003g', name: 'In progress', position: 1 }
const COLUMNS = [COLUMN_TODO, DOING, { ...COLUMN_DONE, position: 2 }]

const card = (id: number, title: string, extra: object = {}) => ({ ...CARD, id, uid: `card${String(id).padStart(6, '0')}r`, title, position: id, ...extra })
const BLOCKED = { blocker_count: 1, is_blocked: true }
const CARDS = [
  card(1, 'SSO rollout for the Northwind tenant', { column: 3 }),
  card(2, 'Usage export spec', BLOCKED),
  card(3, 'Launch note', { ...BLOCKED, blocker_count: 2 }),
  card(4, 'Pricing page', { column: 2 }),
  card(5, 'Contract review', { ...BLOCKED, column: 3 }),
  card(6, 'Security questionnaire', BLOCKED),
  card(7, 'Vendor data agreement', BLOCKED),
  card(8, LONG),
  card(9, 'Partner briefing', { blocked_at: '2026-04-01T00:00:00Z', blocked_until: '2999-01-01', is_blocked: true }),
]
interface Row { id: number; relation_type: 'blocks' | 'relates_to'; from_card: number; to_card: number }
const row = (id: number, relation_type: Row['relation_type'], from_card: number, to_card: number): Row => ({ id, relation_type, from_card, to_card })
// Both types, a relation that skips a rank (1 to 3), a loop (5, 6, 7) and a pair with only Relates to.
const RELATIONS = [
  row(1, 'blocks', 1, 2), row(2, 'blocks', 2, 3), row(3, 'blocks', 1, 3), row(4, 'relates_to', 2, 4), row(5, 'relates_to', 1, 4),
  row(6, 'blocks', 5, 6), row(7, 'blocks', 6, 7), row(8, 'blocks', 7, 5), row(9, 'relates_to', 8, 9),
]
const CHECK_FIELD = {
  id: 11, uid: 'cfuid0000011', name: 'Security review', field_type: 'dropdown', choices: ['In review', 'Passed'], position: 0,
  show_on_card: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null,
  choice_colors: {}, is_dimension: true, choice_resolutions: { Passed: 'satisfied' }, created_at: '2026-01-01T00:00:00Z',
}

async function open(page: Page, opts: { theme?: 'light' | 'dark'; search?: string; board?: object; relations?: Row[]; total?: number } = {}) {
  await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), opts.theme ?? 'dark')
  await routeAuth(page)
  await routeBoard(page, { ...BOARD_FULL, columns: COLUMNS, cards: CARDS, ...opts.board } as unknown as typeof BOARD_FULL)
  const results = opts.relations ?? RELATIONS
  const total = opts.total ?? results.length
  await page.route(/\/api\/v1\/boards\/\d+\/relations\/$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results, total, truncated: total > results.length }) }))
  // After routeBoard, whose own routes would otherwise answer first.
  await routeCardRelations(page, results)
  await page.goto(`/boards/${BOARD_FULL.id}${opts.search ?? '?layout=relations'}`)
  await expect(page.getByRole('navigation', { name: 'Board toolbar' })).toBeVisible({ timeout: 10_000 })
}

async function shot(target: Page | Locator, name: string) {
  test.skip(process.platform !== 'linux', 'screenshot baselines are Linux/Chromium images generated in the CI Playwright image (board-grid.md)')
  await expect(target).toHaveScreenshot(name, SHOT)
}

/** The server's card search, over this spec's cards: titles only. */
const routeSearch = (page: Page) => page.route(/\/api\/v1\/boards\/\d+\/cards\/\?search=/, (route) => {
  const q = new URL(route.request().url()).searchParams.get('search')!.toLowerCase()
  const found = CARDS.filter((c) => c.title.toLowerCase().includes(q))
  return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'X-Total-Count': String(found.length) }, body: JSON.stringify(found) })
})

/** Each card's own Relations section, from the same rows as the board's. */
const routeCardRelations = (page: Page, rows: Row[]) => page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/relations\/$/, (route) => {
  const id = Number(/cards\/(\d+)/.exec(route.request().url())![1])
  const body = rows.filter((r) => r.from_card === id || r.to_card === id).map((r) => {
    const other = CARDS.find((c) => c.id === (r.from_card === id ? r.to_card : r.from_card))!
    const direction = r.relation_type === 'relates_to' ? 'relates_to' : r.from_card === id ? 'blocks' : 'blocked_by'
    return { id: r.id, relation_type: r.relation_type, direction, card: { id: other.id, uid: other.uid, title: other.title, column: other.column, archived: false }, created_at: '2026-01-01T00:00:00Z' }
  })
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
})

/** The card sheet's Connected section opens collapsed on a card whose sections were never touched. */
async function openConnected(page: Page, title: string) {
  const heading = page.getByRole('dialog', { name: title }).getByRole('button', { name: /^Connected \(/ })
  await heading.scrollIntoViewIfNeeded()
  if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click()
}

const map = (page: Page) => page.getByTestId('relations-scroll')
const node = (page: Page, name: string | RegExp) => map(page).getByRole('button', { name })
const overflows = (el: Locator) => el.evaluate((n) => n.scrollWidth > n.clientWidth)

test.describe('map, 1280', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('opens from View and with M; a card opens and gives focus back', async ({ page }) => {
    await open(page, { search: '' })
    await page.getByTestId('view-menu-trigger').click()
    await page.getByTestId('show-mode').getByRole('button', { name: 'Relations' }).click()
    await expect(map(page)).toBeVisible()
    await expect(page).toHaveURL(/layout=relations/)
    await page.keyboard.press('Escape')
    await page.keyboard.press('m')
    await expect(map(page)).toHaveCount(0)
    await page.keyboard.press('m')
    await expect(page.getByTestId('relations-count')).toHaveText('9 relations between 9 cards')
    await node(page, /^Usage export spec/).click()
    const sheet = page.getByRole('dialog', { name: 'Usage export spec' })
    // By name: the sheet's title is an editable field, which hasText does not read.
    await expect(sheet).toBeVisible({ timeout: 15_000 })
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(node(page, /^Usage export spec/)).toBeFocused()
  })

  test('a long title shows in full on keyboard focus', async ({ page }) => {
    await open(page)
    await node(page, /^SSO/).focus()
    await page.keyboard.press('End')
    await page.keyboard.press('ArrowLeft')
    await expect(node(page, new RegExp(`^${LONG}`))).toBeFocused()
    await expect(page.getByRole('tooltip')).toHaveText(LONG)
  })

  for (const theme of ['dark', 'light'] as const) {
    test(`borders, lines and Blocked read clearly, ${theme}`, async ({ page }) => {
      await open(page, { theme })
      const blocked = node(page, /^Usage export spec/)
      const canvas = await surfaceColor(map(page))
      expect(contrastRatio(await borderColor(blocked), canvas)).toBeGreaterThanOrEqual(3)
      expect(contrastRatio(await textColor(blocked.getByText('Blocked', { exact: true })), await surfaceColor(blocked))).toBeGreaterThanOrEqual(4.5)
      const line = map(page).locator('[data-relation-edge="6"] path').first()
      expect(contrastRatio(await line.evaluate((n) => getComputedStyle(n).stroke), canvas)).toBeGreaterThanOrEqual(3)
      await node(page, /^SSO/).focus()
      await page.mouse.move(0, 0)
      await shot(page.getByTestId('relations-view'), `relations-map-${theme}.png`)
    })
  }

  test('no relations is an empty state, not an error', async ({ page }) => {
    await open(page, { relations: [] })
    await expect(page.getByTestId('relations-empty')).toContainText('No relations on this board')
    await expect(page.getByTestId('relations-view').getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Back to Cards view' }).click()
    await expect(page.locator('[data-card-id="1"]')).toBeVisible()
  })

  for (const theme of ['dark', 'light'] as const) {
    test(`a filter keeps whole groups, marks the rest in words and clears from the empty state, ${theme} (#3550)`, async ({ page }) => {
      await routeSearch(page)
      await open(page, { theme })
      await page.keyboard.press('/')
      const search = page.getByRole('search').getByRole('textbox').first()
      await expect(search).toBeFocused()
      // Launch note (3) is blocked by 1 and 2, and 4 relates to both: four cards stay, one matches.
      await search.fill('launch')
      await expect(page.getByTestId('relations-matched')).toHaveText('1 of 9 related cards matches filters')
      await expect(page.getByTestId('relations-count')).toHaveText('5 relations between 4 cards')
      await expect(map(page).getByText("Doesn't match filters", { exact: true })).toHaveCount(3)
      const marked = node(page, /^Usage export spec.*Doesn't match filters$/)
      const ground = await surfaceColor(marked)
      for (const text of ['Usage export spec', 'Blocked']) {
        expect(contrastRatio(await textColor(marked.getByText(text, { exact: true }).first()), ground)).toBeGreaterThanOrEqual(4.5)
      }
      expect(contrastRatio(await borderColor(marked), await surfaceColor(map(page)))).toBeGreaterThanOrEqual(3)
      await search.fill('nothing like this')
      await expect(page.getByTestId('relations-no-match')).toBeVisible()
      await page.getByTestId('relations-no-match').getByRole('button', { name: 'Clear filters' }).click()
      await expect(page.getByTestId('relations-count')).toHaveText('9 relations between 9 cards')
      await expect(page.getByRole('button', { name: /^Filters/ })).toBeFocused()
    })
  }

  test('a card on a board with only Relates to links opens the view at itself, and Back leaves the board (#3551)', async ({ page }) => {
    const only = [row(1, 'relates_to', 1, 4), row(2, 'relates_to', 8, 9)]
    await open(page, { search: '?card=9', relations: only, board: { cards: CARDS.map((c) => ({ ...c, blocker_count: 0, is_blocked: false })) } })
    const sheet = page.getByRole('dialog', { name: 'Partner briefing' })
    await openConnected(page, 'Partner briefing')
    await sheet.getByRole('button', { name: 'Show in Relations view' }).click()
    await expect(sheet).toHaveCount(0)
    await expect(node(page, /^Partner briefing/)).toBeFocused()
    await expect(node(page, /^Partner briefing/)).toBeInViewport()
    await expect(page).toHaveURL(/layout=relations/)
    await page.keyboard.press('ArrowLeft')
    await expect(node(page, new RegExp(`^${LONG}`))).toBeFocused()
    await page.goBack()
    await expect(page).toHaveURL('about:blank')
  })

  test('from the map, the link focuses the card it was pressed on, not the one that opened the sheet (#3551)', async ({ page }) => {
    await open(page)
    await node(page, /^Usage export spec/).click()
    await openConnected(page, 'Usage export spec')
    await page.getByRole('dialog', { name: 'Usage export spec' }).getByRole('button', { name: 'Pricing page', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'Pricing page' })
    await openConnected(page, 'Pricing page')
    await sheet.getByRole('button', { name: 'Show in Relations view' }).click()
    await expect(sheet).toHaveCount(0)
    await expect(node(page, /^Pricing page/)).toBeFocused()
  })

  test('the mark and the Loop chip fit side by side (#3550)', async ({ page }) => {
    await routeSearch(page)
    await open(page, { search: '?layout=relations&f_search=contract' })
    const both = node(page, /^Security questionnaire.*Doesn't match filters Loop$/)
    await expect(both).toBeVisible()
    expect(await overflows(both.getByText("Doesn't match filters", { exact: true }))).toBe(false)
    const [loop, mark] = [await both.getByText('Loop', { exact: true }).boundingBox(), await both.getByText("Doesn't match filters", { exact: true }).boundingBox()]
    expect(mark!.x + mark!.width).toBeLessThanOrEqual(loop!.x)
  })

  test('500 of 812 relations still draw, say so, and take the arrow keys', async ({ page }) => {
    const cards = Array.from({ length: 320 }, (_, i) => card(i + 1, `Card ${i + 1}`))
    const relations = Array.from({ length: 500 }, (_, i) => row(i + 1, i % 3 === 0 ? 'relates_to' : 'blocks', (i % 300) + 1, ((i * 7) % 300) + 2 + (((i * 7) % 300) + 2 === (i % 300) + 1 ? 1 : 0)))
    await open(page, { board: { cards }, relations, total: 812 })
    await expect(page.getByTestId('relations-truncated')).toHaveText('Showing 500 of 812 relations: Blocks first, then the newest. The left-to-right order and some loops may be incomplete.')
    await expect(map(page).locator('[data-relation-edge]')).toHaveCount(500)
    const first = map(page).locator('[data-relation-card]').first()
    await first.focus()
    await page.keyboard.press('ArrowRight')
    await expect(first).not.toBeFocused()
    await expect(map(page).locator('[data-relation-card]:focus')).toBeInViewport()
    expect(await overflows(page.getByTestId('relations-view'))).toBe(false)
  })
})

test.describe('map, 768 touch', () => {
  test.use({ viewport: { width: 768, height: 900 }, hasTouch: true, isMobile: true })

  test('scrolls inside its own region, and one tap opens a card', async ({ page }) => {
    await open(page)
    await expect(map(page)).toBeVisible()
    expect(await overflows(map(page))).toBe(true)
    expect(await overflows(page.getByTestId('relations-view'))).toBe(false)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    for (const b of await page.getByRole('group', { name: 'Show relations as' }).getByRole('button').all()) {
      expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    await node(page, /^Usage export spec/).tap()
    await expect(page.getByRole('dialog', { name: 'Usage export spec' })).toBeVisible({ timeout: 15_000 })
  })
})

for (const width of [390, 320]) {
  test.describe(`list, ${width} touch`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true })

    test('is the only form, with full-size targets and whole names', async ({ page }) => {
      await open(page)
      const list = page.getByTestId('relations-list')
      await expect(list).toBeVisible()
      await expect(map(page)).toHaveCount(0)
      await expect(page.getByRole('group', { name: 'Show relations as' })).toHaveCount(0)
      const heights = await list.getByRole('button').evaluateAll((all) => all.map((b) => b.getBoundingClientRect().height))
      expect(heights.length).toBeGreaterThan(20)
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(44)
      const long = list.getByRole('heading', { name: new RegExp(LONG) }).getByRole('button')
      expect(await overflows(long)).toBe(false)
      expect((await long.boundingBox())!.height).toBeGreaterThan(60)
      expect(await overflows(list)).toBe(false)
      if (width === 390) await shot(page.getByTestId('relations-view'), 'relations-list-phone.png')
    })

    test('a card opens the list at itself, with a full-size target (#3551)', async ({ page }) => {
      await open(page, { search: '?card=9' })
      await openConnected(page, 'Partner briefing')
      const link = page.getByRole('button', { name: 'Show in Relations view' })
      await link.scrollIntoViewIfNeeded()
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await link.tap()
      const target = page.getByTestId('relations-list').getByRole('heading', { name: /^Partner briefing/ }).getByRole('button')
      await expect(target).toBeFocused()
      await expect(target).toBeInViewport()
    })

    test('filters apply to the list, from the Filters sheet button (#3550)', async ({ page }) => {
      await open(page, { search: '?layout=relations&f_blocked=1' })
      await expect(page.getByTestId('board-controls').getByRole('button', { name: 'Filters, 1 active' })).toBeVisible()
      await expect(page.getByTestId('relations-matched')).toHaveText('6 of 9 related cards match filters')
      const list = page.getByTestId('relations-list')
      await expect(list.getByRole('heading', { name: /^SSO rollout.*Doesn't match filters$/ })).toBeVisible()
      expect(await overflows(list)).toBe(false)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    })

    test('the View sheet fits four views', async ({ page }) => {
      await open(page, { board: { cards_can_have_children: true, custom_field_definitions: [CHECK_FIELD] } })
      await page.getByTestId('view-menu-trigger').click()
      const buttons = page.getByTestId('show-mode').getByRole('button')
      await expect(buttons).toHaveText(['Cards', 'Children', 'Matrix', 'Relations'])
      const boxes = await Promise.all((await buttons.all()).map(async (b) => {
        expect(await overflows(b)).toBe(false)
        return (await b.boundingBox())!
      }))
      for (const b of boxes) expect(b.height).toBeGreaterThanOrEqual(44)
      expect(boxes[1].y).toBe(boxes[0].y)
      expect(boxes[3].y).toBe(boxes[2].y)
      expect(boxes[3].y).toBeGreaterThan(boxes[1].y)
      if (width === 320) await shot(page.getByTestId('view-menu-panel'), 'view-menu-four-views-phone.png')
    })
  })
}
