import { test, expect, type Page, type Locator } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'
import { contrastRatio, effectiveBackground, textColor } from './contrast'

// #3498 — a child card names its parent's board and column: live updates, fit with long names, and contrast.

const PARENT = {
  hidden: false as const, id: 301, title: 'Renewal', board_id: 9, board_name: 'Acme', column_id: 4, column_name: 'Proposal',
  swimlane_id: 2, swimlane_name: 'Lane', archived: false, board_parent_name_singular: '',
}
const LONG = { ...PARENT, title: 'T'.repeat(60), board_name: 'B'.repeat(60), column_name: 'C'.repeat(60), archived: true }

/** Opens the child board. `live` is what the per-card re-read and the socket use afterwards. */
async function open(page: Page, parent: typeof PARENT, theme: 'light' | 'dark' = 'light') {
  const card = { ...CARD, parent }
  const board = { ...BOARD_FULL, current_user_role: 'admin' as const, cards_can_have_children: false, cards: [card], event_cursor: 1 }
  const live = { parent: parent as typeof PARENT, send: (_: object) => {} }
  await routeAuth(page)
  await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
  await routeBoard(page, board)
  await page.route(`**/api/v1/boards/${board.id}/cards/${CARD.id}/`, (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...card, parent: live.parent }) }))
  await page.routeWebSocket(`**/ws/boards/${board.id}/`, (ws) => { live.send = (frame) => ws.send(JSON.stringify(frame)) })
  await page.goto(`/boards/${board.id}`)
  await expect(page.getByTestId('card-parent-line')).toBeVisible({ timeout: 10_000 })
  return live
}

/** The column name stays inside the box that holds it, and the box does not scroll sideways. */
async function expectColumnInside(box: Locator) {
  const column = box.getByTestId('parent-path-column')
  await column.scrollIntoViewIfNeeded()
  const [outer, inner] = [await box.boundingBox(), await column.boundingBox()]
  expect(inner!.x).toBeGreaterThanOrEqual(outer!.x - 1)
  expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width + 1)
  expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
}

const openSummary = async (page: Page) => {
  await page.locator('[data-tour-step="card"]').focus()
  await page.keyboard.press('Shift+Enter')
  const row = page.getByTestId('card-summary-parent')
  await expect(row).toBeVisible()
  return row
}

test('the parent line follows a column move and board and column renames without navigation (#3498)', async ({ page }) => {
  const live = await open(page, PARENT)
  const line = page.getByTestId('card-parent-line')
  await expect(line).toContainText('Renewal, board  · Acme, column  › Proposal')
  const url = page.url()
  for (const [change, shown] of [
    [{ column_id: 5, column_name: 'Won' }, 'Won'],
    [{ board_name: 'Globex' }, 'Globex'],
    [{ column_name: 'Closed' }, 'Closed'],
  ] as const) {
    live.parent = { ...live.parent, ...change }
    live.send({ event: 'card.parent_changed', data: { card_ids: [CARD.id] } })
    await expect(line).toContainText(shown)
  }
  expect(page.url()).toBe(url)
})

for (const width of [320, 1280]) {
  test.describe(`60-character names at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: width === 320 })
    test('wrap inside the card and the summary', async ({ page }) => {
      await open(page, LONG)
      const line = page.getByTestId('card-parent-line')
      await expectColumnInside(line)
      const lineBox = await line.boundingBox()
      console.log(`MEASURE ${width} line ${Math.round(lineBox!.width)}x${Math.round(lineBox!.height)}`)
      // Hover preview only where there is a mouse; it closes before the keyboard opens the summary.
      if (width === 1280) {
        await page.locator('[data-tour-step="card"]').hover()
        const peek = page.getByTestId('card-peek-parent')
        await expect(peek).toBeVisible()
        await expectColumnInside(peek)
        await page.mouse.move(0, 0)
        await expect(peek).toBeHidden()
      }
      await expectColumnInside(await openSummary(page))
    })
  })
}

test.describe('a card about 150px wide on touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test('keeps a readable text width, selected or not (#3498)', async ({ page }) => {
    await open(page, LONG)
    const card = page.locator('[data-tour-step="card"]')
    await card.evaluate((el) => {
      const wrap = el.parentElement as HTMLElement
      wrap.style.width = '150px'
    })
    const line = page.getByTestId('card-parent-line')
    const measure = async (label: string) => {
      const [cardBox, m] = [await card.boundingBox(), await line.evaluate((el) => {
        const s = getComputedStyle(el)
        return { content: el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), pl: s.paddingLeft, pr: s.paddingRight, height: el.clientHeight }
      })]
      console.log(`MEASURE 150 ${label} card=${Math.round(cardBox!.width)} line=${JSON.stringify(m)}`)
      return m
    }
    await expectColumnInside(line)
    expect((await measure('unselected')).content).toBeGreaterThanOrEqual(48)
    await page.getByRole('checkbox', { name: /Select/ }).first().click({ force: true })
    expect((await measure('selected')).content).toBeGreaterThanOrEqual(48)
    await expectColumnInside(line)
  })
})

for (const theme of ['light', 'dark'] as const) {
  test(`summary and hover summary parent text meets 4.5:1 (${theme})`, async ({ page }) => {
    await open(page, PARENT, theme)
    await page.locator('[data-tour-step="card"]').hover()
    const peek = page.getByTestId('card-peek-parent')
    await expect(peek).toBeVisible()
    const peekRatio = contrastRatio(await textColor(peek), await effectiveBackground(peek))
    await page.mouse.move(0, 0)
    const row = await openSummary(page)
    const value = row.locator('dd')
    const label = row.locator('dt')
    for (const [name, ratio] of [
      ['peek', peekRatio],
      ['summary value', contrastRatio(await textColor(value), await effectiveBackground(value))],
      ['summary label', contrastRatio(await textColor(label), await effectiveBackground(label))],
    ] as const) {
      console.log(`CONTRAST ${theme} ${name} ${ratio.toFixed(2)}`)
      expect(ratio, name).toBeGreaterThanOrEqual(4.5)
    }
  })
}
