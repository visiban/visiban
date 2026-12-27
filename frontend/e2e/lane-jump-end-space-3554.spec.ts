import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'

// #3554 — the board scrolls until the last lane's band is under the column headers. Real geometry only.

const NAMES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot']
const LANES = NAMES.map((name, i) => ({ ...SWIMLANE, id: i + 1, uid: `lane0000${i + 1}e`, name, position: i, wip_limit: 50 }))
const cardsFor = (perLane: (lane: number) => number) => LANES.flatMap((lane, li) =>
  Array.from({ length: perLane(li) }, (_, k) => ({
    ...CARD, id: 300 + li * 20 + k, uid: `e${li}${String(k).padStart(9, '0')}`, title: `${lane.name} card ${k + 1}`, swimlane: lane.id, position: k, due_date: null,
  })),
)

async function openBoard(page: Page, lanes = LANES, cards = cardsFor(() => 3)) {
  await routeAuth(page)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_FULL, swimlanes: lanes, cards }) }),
  )
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(`${lanes[0].name} card 1`).first()).toBeVisible({ timeout: 10_000 })
}

const scroller = (page: Page) => page.locator('[data-board-scroll]')
const spaceHeight = async (page: Page) => (await page.getByTestId('board-end-space').evaluate((el) => el.getBoundingClientRect().height))
const metrics = (page: Page) => scroller(page).evaluate((el) => ({ top: el.scrollTop, view: el.clientHeight, content: el.scrollHeight }))
const scrollToEnd = (page: Page) => scroller(page).evaluate((el) => { el.scrollTop = el.scrollHeight })
/** How far a lane's band is below the bottom of the column headers. */
async function bandGap(page: Page, id: number) {
  const band = (await page.locator(`[data-board-scroll] [data-lane-row="${id}"]`).getByTestId('swimlane-band').boundingBox())!
  const header = (await page.getByTestId('board-header-row').boundingBox())!
  return Math.abs(band.y - (header.y + header.height))
}
const chevron = (page: Page, id: number) => page.locator(`[data-lane-jump-target="${id}"]`)
const LAST = LANES[LANES.length - 1].id

test.describe('Room under the last lane (#3554)', () => {
  test('the end of the scroll puts the last band under the headers, expanded or collapsed, and J / K reach every lane', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openBoard(page)
    await scrollToEnd(page)
    await expect.poll(() => bandGap(page, LAST)).toBeLessThanOrEqual(3)

    await chevron(page, LAST).click()
    await expect(chevron(page, LAST)).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(async () => { await scrollToEnd(page); return bandGap(page, LAST) }).toBeLessThanOrEqual(3)
    const collapsed = await spaceHeight(page)
    await chevron(page, LAST).click()
    await expect.poll(() => spaceHeight(page)).toBeLessThan(collapsed)

    await scroller(page).evaluate((el) => { el.scrollTop = 0 })
    await scroller(page).focus()
    for (const lane of LANES.slice(1)) {
      await page.keyboard.press('j')
      await expect(chevron(page, lane.id)).toBeFocused()
      await expect.poll(() => bandGap(page, lane.id)).toBeLessThanOrEqual(3)
    }
    await page.keyboard.press('k')
    await expect.poll(() => bandGap(page, LANES[4].id)).toBeLessThanOrEqual(3)
  })

  test('a board that fits gains no scroll, and resizing the window updates the space', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openBoard(page)
    await expect.poll(() => spaceHeight(page)).toBeGreaterThan(0)
    const small = await spaceHeight(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect.poll(() => spaceHeight(page)).toBeGreaterThan(small)
    await page.setViewportSize({ width: 1440, height: 2400 })
    await expect.poll(() => spaceHeight(page)).toBe(0)
    const fits = await metrics(page)
    expect(fits.content).toBeLessThanOrEqual(fits.view)
  })

  test('content that grows on a scrolled board that now fits does not move it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openBoard(page)
    await scrollToEnd(page)
    await expect.poll(() => bandGap(page, LAST)).toBeLessThanOrEqual(3)
    const top = (await metrics(page)).top
    // Tall enough that the content fits; the space is kept because the board is scrolled.
    await page.setViewportSize({ width: 1440, height: 2106 })
    await expect.poll(async () => (await metrics(page)).view).toBeGreaterThan(1500)
    await expect.poll(() => spaceHeight(page)).toBeGreaterThan(1000)
    expect((await metrics(page)).top).toBe(top)
    // Lane 1 gets a little taller, as when another user adds to it.
    await page.locator('[data-board-scroll] [data-lane-row="1"]').evaluate(async (el: HTMLElement) => {
      el.style.paddingBottom = '6px'
      // Two frames: the ResizeObserver has run by then.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    })
    // Not back to the top. Scroll anchoring may add the growth, so the last band is what has not moved.
    expect((await metrics(page)).top).toBeGreaterThanOrEqual(top)
    expect(await bandGap(page, LAST)).toBeLessThanOrEqual(3)
    expect(await spaceHeight(page)).toBeGreaterThan(1000)
  })

  test('collapsing every lane from the end leaves no space and no scroll', async ({ page }) => {
    // Tall enough that the collapsed board fits, the collapsed-lanes strip included.
    await page.setViewportSize({ width: 1440, height: 1000 })
    await openBoard(page)
    await scrollToEnd(page)
    await page.getByRole('button', { name: 'Lanes', exact: true }).click()
    await page.getByRole('dialog', { name: 'Lanes' }).getByRole('button', { name: /^Collapse all/ }).click()
    await expect.poll(async () => (await metrics(page)).top).toBe(0)
    expect(await spaceHeight(page)).toBe(0)
  })

  test('a last lane taller than the view gets no space and its bottom is reachable', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 600 })
    await openBoard(page, LANES, cardsFor((li) => (li === 5 ? 12 : 1)))
    expect(await spaceHeight(page)).toBe(0)
    await scrollToEnd(page)
    await expect(page.getByTestId('add-swimlane-after-last')).toBeInViewport()
  })

  test('with the last lane hidden by View, the lane now drawn last reaches the headers', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await page.addInitScript(([key, id]) => localStorage.setItem(key as string, JSON.stringify({ hiddenSwimlaneIds: [id] })), [`board:${BOARD_FULL.id}:view-prefs`, LAST] as const)
    await openBoard(page)
    await expect(page.locator(`[data-board-scroll] [data-lane-row="${LAST}"]`)).toHaveCount(0)
    await scrollToEnd(page)
    await expect.poll(() => bandGap(page, LANES[4].id)).toBeLessThanOrEqual(3)
  })

  test('a board that overflows by a few pixels settles when the tabs row folds', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openBoard(page)
    const content = await page.getByTestId('board-end-space').evaluate((el) => {
      const s = el.closest('[data-board-scroll]')!
      return el.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop
    })
    const chrome = 800 - (await metrics(page)).view
    await page.setViewportSize({ width: 1440, height: Math.round(chrome + content) - 2 })
    // The view is now about 2px short of the content, so the space is all but a full view.
    await expect.poll(async () => { const m = await metrics(page); return m.content - m.view }).toBeGreaterThan(200)
    const before = await metrics(page)
    await scroller(page).hover()
    await page.mouse.wheel(0, 200)
    // The tabs row folds and gives back only a few pixels, but enough for the view to hold all the content:
    // the case where the board stops overflowing. It must stay where the user put it.
    await expect.poll(async () => (await metrics(page)).view).toBeGreaterThan(content)
    const samples = await scroller(page).evaluate(async (el) => {
      const seen: string[] = []
      const end = performance.now() + 800
      while (performance.now() < end) {
        await new Promise((r) => requestAnimationFrame(r))
        seen.push(`${el.clientHeight}:${el.scrollTop}`)
      }
      return seen
    })
    const settled = samples.slice(samples.length / 2)
    expect(new Set(settled).size).toBe(1)
    expect((await metrics(page)).top).toBeGreaterThan(120)
    // With the row folded the last lane still reaches the headers.
    await scrollToEnd(page)
    await expect.poll(() => bandGap(page, LAST)).toBeLessThanOrEqual(3)
    // Back at the top the row returns and nothing loops.
    await page.mouse.wheel(0, -3000)
    await expect.poll(async () => (await metrics(page)).view).toBe(before.view)
    expect((await metrics(page)).top).toBe(0)
  })

  test('a card held at the bottom edge never scrolls the last lane away, and the drop lands', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    const moves: unknown[] = []
    const cards = cardsFor(() => 3)
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/*/move/`, async (route) => {
      moves.push(route.request().postDataJSON())
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ card: { ...cards[cards.length - 3], column: BOARD_FULL.columns[1].id, position: 0, version: 2 } }) })
    })
    await openBoard(page, LANES, cards)
    // Short of the end, so holding the card at the bottom edge has somewhere to auto-scroll.
    await scrollToEnd(page)
    await scroller(page).evaluate((el) => { el.scrollTop -= 150 })
    expect(await bandGap(page, LAST)).toBeGreaterThan(100)
    const card = (await page.getByText('Foxtrot card 1', { exact: true }).boundingBox())!
    const view = (await scroller(page).boundingBox())!
    await page.mouse.move(card.x + 10, card.y + 5)
    await page.mouse.down()
    await page.mouse.move(card.x + 30, card.y + 30, { steps: 5 })
    await page.mouse.move(card.x + 30, view.y + view.height - 4, { steps: 10 })
    await expect.poll(() => bandGap(page, LAST)).toBeLessThanOrEqual(3)
    // Still held: it must not carry on past the end.
    await page.waitForTimeout(800)
    expect(await bandGap(page, LAST)).toBeLessThanOrEqual(3)
    const cell = (await page.locator(`[data-board-cell][data-column-id="${BOARD_FULL.columns[1].id}"]`).last().boundingBox())!
    await page.mouse.move(cell.x + cell.width / 2, cell.y + cell.height / 2, { steps: 10 })
    await page.mouse.up()
    await expect.poll(() => moves.length).toBe(1)
    expect(moves[0]).toMatchObject({ column_id: BOARD_FULL.columns[1].id, swimlane_id: LAST })
  })

  test('the phone layout has no spacer', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openBoard(page)
    await expect(page.getByTestId('board-end-space')).toHaveCount(0)
  })
})
