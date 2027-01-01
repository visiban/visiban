import { test, expect } from './fixtures/test'
import type { Page } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'

// A 160px column header on a touch screen wide enough for the desktop board (#3659): the stale count, the stale
// threshold pill and the unmet-entry marker sit on their own 44px line, so none shares a target with another, with
// the kebab or with "+". jsdom does no layout or hit-testing, so this measures boxes and elementFromPoint.
const AMOUNT = {
  id: 501, uid: 'fld0000501a', name: 'Amount', field_type: 'number', position: 0, field_set: null, choices: [], is_required: false,
}
const ENTRY = {
  entry_enforcement: 'warn',
  entry_requirements: [{ uid: 'req000000001', field_uid: AMOUNT.uid, field_set_uid: null, operator: 'gt', operand: '50000', position: 0 }],
}
const PILL = { staleness_threshold_days: 14, staleness_source: 'column', effective_staleness_threshold_days: 14 }
const POLICY = { policy: { v: 1, entry: ['a'], done: ['b'], mode: 'advisory' } }
const COLUMNS = [
  { name: 'Everything', stale: 12, ...ENTRY, ...PILL, ...POLICY, wip_limit: 5 },
  { name: 'Marker', stale: 0, ...ENTRY },
  { name: 'Stale', stale: 3 },
  { name: 'Pill and policy', stale: 0, ...PILL, ...POLICY },
  { name: 'No add', stale: 2, ...ENTRY, ...PILL, allow_card_creation: false },
  { name: 'Commitment', stale: 2, ...ENTRY, ...PILL, ...POLICY },
].map((c, i) => ({ ...COLUMN_TODO, id: 10 + i, uid: `col00000${10 + i}t`, position: i, ...c }))
const PLAIN = { ...COLUMN_DONE, id: 30, uid: 'col0000030d', position: 6 }
const CARDS = COLUMNS.flatMap((c) => Array.from({ length: Math.max(c.stale, 2) }, (_, i) => ({
  ...CARD, id: c.id * 100 + i, uid: `card00${c.id * 100 + i}x`, title: `${c.name} ${i + 1}`, column: c.id, position: i, is_stale: i < c.stale,
})))
const BOARD = {
  ...BOARD_FULL,
  columns: [...COLUMNS.map(({ stale: _stale, ...c }) => c), PLAIN],
  cards: CARDS,
  custom_field_definitions: [AMOUNT],
  custom_field_sets: [],
  commitment_column_uid: COLUMNS[5].uid,
} as unknown as typeof BOARD_FULL

const CONTROLS = {
  kebab: '[data-testid="column-actions"]',
  name: '[data-testid="column-name"]',
  commitment: '[data-testid="commitment-glyph-button"]',
  add: '[data-testid="column-add-card"]',
  stale: '[data-testid="column-stale-count-button"]',
  pill: '[data-testid="column-stale-pill"]',
  marker: 'button[data-testid="column-entry-line"]',
}

async function open(page: Page, role: 'admin' | 'member', board: object = BOARD) {
  await routeAuth(page)
  await routeBoard(page, { ...board, current_user_role: role } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD.id}`)
  await expect(page.getByTestId('board-header-row').getByRole('button', { name: 'Actions for column "Everything"' })).toBeVisible({ timeout: 10_000 })
}

/** Each header's controls: the box, and every point of it (2px steps, 2px in) that a touch would give to something else. */
async function measure(page: Page, columnName: string) {
  const header = page.locator('.group\\/col').filter({ has: page.getByRole('button', { name: `Actions for column "${columnName}"` }) })
  await header.scrollIntoViewIfNeeded()
  return header.evaluate((el, selectors) => {
    const rect = (n: Element) => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
    const controls = Object.entries(selectors).flatMap(([id, selector]) => {
      const node = el.querySelector(selector)
      if (!node) return []
      const box = rect(node)
      const lost: string[] = []
      for (let x = box.left + 2; x <= box.right - 2; x += 2) {
        for (let y = box.top + 2; y <= box.bottom - 2; y += 2) {
          const hit = document.elementFromPoint(x, y)
          // The round pill's corners are bare header. Its midlines, and every point of the others, must be its own.
          const bare = !!hit && hit.matches('[data-testid="column-touch-line"]')
          const corner = id === 'pill' && bare && Math.abs(x - box.left - box.width / 2) > 3 && Math.abs(y - box.top - box.height / 2) > 3
          if (!corner && (!hit || !node.contains(hit))) lost.push(`${Math.round(x - box.left)},${Math.round(y - box.top)}: ${hit?.closest('[data-testid]')?.getAttribute('data-testid') ?? 'nothing'}`)
        }
      }
      return [{ id, box, lost }]
    })
    return { header: rect(el), controls }
  }, CONTROLS)
}

const overlap = (a: { left: number; right: number; top: number; bottom: number }, b: typeof a) =>
  Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5

/** What each column's header holds, per role. A member has no threshold pill (#3174). */
const EXPECTED: Record<string, { admin: string[]; member: string[] }> = {
  Everything: { admin: ['kebab', 'name', 'add', 'stale', 'pill', 'marker'], member: ['kebab', 'name', 'add', 'stale', 'marker'] },
  Marker: { admin: ['kebab', 'name', 'add', 'marker'], member: ['kebab', 'name', 'add', 'marker'] },
  Stale: { admin: ['kebab', 'name', 'add', 'stale'], member: ['kebab', 'name', 'add', 'stale'] },
  'Pill and policy': { admin: ['kebab', 'name', 'add', 'pill'], member: ['kebab', 'name', 'add'] },
  'No add': { admin: ['kebab', 'name', 'stale', 'pill', 'marker'], member: ['kebab', 'name', 'stale', 'marker'] },
  Commitment: { admin: ['kebab', 'name', 'commitment', 'add', 'stale', 'pill', 'marker'], member: ['kebab', 'name', 'commitment', 'add', 'stale', 'marker'] },
}

for (const [role, extraColumns, width] of [['admin', 0, 166], ['admin', 2, 160], ['member', 2, 160]] as const) {
  test.describe(`touch column header controls, ${role}, ${7 + extraColumns} columns (#3659)`, () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 1024, height: 768 } })
    test(`each control has its own target inside its ${width}px header, and the name keeps its room`, async ({ page }) => {
      const extra = Array.from({ length: extraColumns }, (_, i) => ({ ...PLAIN, id: 40 + i, uid: `col00000${40 + i}d`, name: `Done ${i}`, position: 7 + i }))
      await open(page, role, { ...BOARD, columns: [...BOARD.columns, ...extra] })
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
      const row = page.getByTestId('board-header-row')
      expect((await row.boundingBox())!.height).toBeCloseTo(104, 0)
      expect(await row.evaluate((el) => [el, ...Array.from(el.children)].filter((n) => n.scrollHeight > n.clientHeight).length), 'nothing overflows the row').toBe(0)
      for (const [column, expected] of Object.entries(EXPECTED)) {
        const m = await measure(page, column)
        expect(Math.abs(m.header.width - width), `${column} header width`).toBeLessThanOrEqual(1)
        expect(m.controls.map((c) => c.id), `${column} controls`).toEqual(expected[role])
        for (const c of m.controls) {
          const what = `${column} ${c.id}`
          expect.soft(c.lost, `${what}: points that reach something else`).toEqual([])
          expect.soft(c.box.left, `${what} starts inside`).toBeGreaterThanOrEqual(m.header.left)
          expect.soft(c.box.right, `${what} ends inside`).toBeLessThanOrEqual(m.header.right)
          expect.soft(c.box.top, `${what} top inside`).toBeGreaterThanOrEqual(m.header.top)
          expect.soft(c.box.bottom, `${what} bottom inside`).toBeLessThanOrEqual(m.header.bottom)
          // The commitment glyph is 26px wide, the one narrower target (26 + 3 x 44 fits 160px); the name has a 32px floor (#2843).
          expect.soft(c.box.width, `${what} width`).toBeGreaterThanOrEqual(c.id === 'commitment' ? 25.5 : c.id === 'name' ? 32 : 44)
          expect.soft(c.box.height, `${what} height`).toBeGreaterThanOrEqual(43.5)
        }
        for (const [i, a] of m.controls.entries()) {
          for (const b of m.controls.slice(i + 1)) expect.soft(overlap(a.box, b.box), `${column}: ${a.id} overlaps ${b.id}`).toBe(false)
        }
      }
    })
  })
}

test.describe('touch column header controls beyond 160px (#3659)', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1024, height: 768 } })

  // The stale count and the pill swap to longer text as the header widens (container queries), so a width just past
  // a step is the tight one: at a 356px header (content box 300px) both show their long form.
  test('the marks stay inside the header and apart at every text step', async ({ page }) => {
    await open(page, 'admin')
    for (const width of [160, 215, 249, 300, 356, 420]) {
      const r = await page.locator('.group\\/col').filter({ has: page.getByRole('button', { name: 'Actions for column "Commitment"' }) }).evaluate((el: HTMLElement, w) => {
        el.style.width = `${w}px`
        const h = el.getBoundingClientRect()
        const boxes = Array.from(el.querySelectorAll('[data-testid="column-touch-line"] button')).map((b) => b.getBoundingClientRect())
        return { width: h.width, boxes: boxes.map((b) => ({ left: b.left - h.left, right: b.right - h.left, width: b.width, height: b.height })) }
      }, width)
      expect(r.width).toBeCloseTo(width, 0)
      expect(r.boxes).toHaveLength(4)
      r.boxes.forEach((b, i) => {
        expect(b.left, `${width}px mark ${i} starts after the one before`).toBeGreaterThanOrEqual((i === 0 ? 0 : r.boxes[i - 1].right) - 0.5)
        expect(b.right, `${width}px mark ${i} ends inside`).toBeLessThanOrEqual(r.width)
        expect(b.width, `${width}px mark ${i} width`).toBeGreaterThanOrEqual(i === 0 ? 25.5 : 44)
        expect(b.height, `${width}px mark ${i} height`).toBeGreaterThanOrEqual(43.5)
      })
    }
  })

  test('a tap on the marker, the stale count and "+" each does its own thing', async ({ page }) => {
    await open(page, 'admin')
    const header = page.locator('.group\\/col').filter({ has: page.getByRole('button', { name: 'Actions for column "Everything"' }) })
    // The marker's left edge was under the pill, and its right edge under "+".
    await header.locator('button[data-testid="column-entry-line"]').tap({ position: { x: 3, y: 22 } })
    await expect(page.getByTestId('column-entry-chip')).toContainText('Unmet entry in Everything')
    await header.getByTestId('column-stale-count-button').tap({ position: { x: 3, y: 22 } })
    await expect(page.getByTestId('column-entry-chip')).toHaveCount(0)
    await expect(page.getByTestId('column-stale-chip')).toContainText('Stale in Everything')
    await header.getByTestId('column-add-card').tap({ position: { x: 41, y: 41 } })
    await expect(page.getByPlaceholder(/card title/i).first()).toBeVisible()
  })
})

// A phone held sideways gets the desktop grid in about 217px of height, so the touch line folds away with the first
// 49px of scroll and only line 1 stays stuck: the cards keep the height they had before the line existed.
for (const viewport of [{ width: 667, height: 375 }, { width: 844, height: 390 }]) {
  test.describe(`touch line on a phone held sideways, ${viewport.width}x${viewport.height} (#3659)`, () => {
    test.use({ hasTouch: true, isMobile: true, viewport })

    const geometry = (page: Page) => page.evaluate(() => {
      const scroller = document.querySelector('[data-board-scroll]')!
      const s = scroller.getBoundingClientRect()
      const row = document.querySelector('[data-testid="board-header-row"]')!.getBoundingClientRect()
      const band = document.querySelector('[data-lane-row] [data-lane-jump-target]')!.closest('.sticky')!.getBoundingClientRect()
      return { top: s.top, view: scroller.clientHeight, headerBottom: row.bottom - s.top, bandTop: band.top - s.top, cardSpace: scroller.clientHeight - (band.bottom - s.top) }
    })
    const scrollTo = (page: Page, top: number) => page.locator('[data-board-scroll]').evaluate((el, y) => new Promise((done) => {
      el.scrollTop = y
      requestAnimationFrame(() => requestAnimationFrame(done))
    }), top)
    /** Every control of a header, each on its own target inside the header. */
    const check = async (page: Page, column: string, expected: string[], stuckTop?: number) => {
      const m = await measure(page, column)
      expect(m.controls.map((c) => c.id), `${column} controls`).toEqual(EXPECTED[column].admin)
      const shown = m.controls.filter((c) => expected.includes(c.id))
      for (const c of shown) {
        expect.soft(c.lost, `${column} ${c.id}: points that reach something else`).toEqual([])
        expect.soft(c.box.top, `${column} ${c.id} top`).toBeGreaterThanOrEqual(stuckTop ?? m.header.top)
        expect.soft(c.box.bottom, `${column} ${c.id} bottom`).toBeLessThanOrEqual(m.header.bottom)
        expect.soft(c.box.left, `${column} ${c.id} left`).toBeGreaterThanOrEqual(m.header.left)
        expect.soft(c.box.right, `${column} ${c.id} right`).toBeLessThanOrEqual(m.header.right)
        expect.soft(c.box.width, `${column} ${c.id} width`).toBeGreaterThanOrEqual(c.id === 'commitment' ? 25.5 : c.id === 'name' ? 32 : 44)
        expect.soft(c.box.height, `${column} ${c.id} height`).toBeGreaterThanOrEqual(43.5)
      }
      for (const [i, a] of shown.entries()) for (const b of shown.slice(i + 1)) expect.soft(overlap(a.box, b.box), `${column}: ${a.id} overlaps ${b.id}`).toBe(false)
    }

    test('every mark has its target at the top of the board, and scrolling gives the line back to the cards', async ({ page }) => {
      await open(page, 'admin')
      const rest = await geometry(page)
      expect(rest.headerBottom).toBeCloseTo(109, 0)
      for (const [column, expected] of Object.entries(EXPECTED)) await check(page, column, expected.admin)

      await scrollTo(page, 120)
      const stuck = await geometry(page)
      // 60px of header and a 46px band that starts on the header's border: what it was before the touch line.
      expect(stuck.headerBottom).toBeCloseTo(60, 0)
      expect(stuck.bandTop).toBeCloseTo(59, 0)
      expect(stuck.cardSpace).toBeGreaterThanOrEqual(stuck.view - 106)
      const marksBottom = await page.getByTestId('column-touch-line').evaluateAll((els) => Math.max(...els.map((el) => el.getBoundingClientRect().bottom)))
      expect(marksBottom, 'no sliver of a mark is left showing').toBeLessThanOrEqual(stuck.top + 0.5)
      for (const column of Object.keys(EXPECTED)) await check(page, column, ['kebab', 'name', 'add'], stuck.top)

      await scrollTo(page, 0)
      await page.locator('.group\\/col').filter({ has: page.getByRole('button', { name: 'Actions for column "Everything"' }) }).getByTestId('column-stale-count-button').tap()
      await expect(page.getByTestId('column-stale-chip')).toContainText('Stale in Everything')
    })

    test('keyboard focus on a mark that scrolled away brings the line back', async ({ page }) => {
      await open(page, 'admin')
      await scrollTo(page, 120)
      const header = page.locator('.group\\/col').filter({ has: page.getByRole('button', { name: 'Actions for column "Stale"' }) })
      await header.getByTestId('column-add-card').focus()
      await page.keyboard.press('Tab')
      const mark = header.getByTestId('column-stale-count-button')
      await expect(mark).toBeFocused()
      const top = await page.locator('[data-board-scroll]').evaluate((el) => el.getBoundingClientRect().top)
      expect((await mark.boundingBox())!.y).toBeGreaterThanOrEqual(top)
    })
  })
}
