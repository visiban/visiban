import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// #3139 — arrow keys between board cards and V for Move to…. Scrolling past the sticky column header
// and lane band, and the focus ring, are geometry, so they run in a real browser.

const NAMES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot']
// Charlie has a contact email, so its band offers Details (a sticky panel under the band).
const LANES = NAMES.map((name, i) => ({
  ...SWIMLANE, id: i + 1, uid: `lane0000${i + 1}n`, name, position: i, wip_limit: 50,
  contact_email: name === 'Charlie' ? 'charlie-team@example.com' : '',
}))
// Three cards in To Do per lane; one in Done, except Bravo, whose Done cell is empty.
const CARDS = LANES.flatMap((lane, li) => [
  ...Array.from({ length: 3 }, (_, k) => ({
    ...CARD, id: 500 + li * 10 + k, uid: `n${li}${String(k).padStart(9, '0')}`, title: `${lane.name} todo ${k + 1}`,
    column: COLUMN_TODO.id, swimlane: lane.id, position: k, due_date: null,
  })),
  ...(lane.name === 'Bravo' ? [] : [{
    ...CARD, id: 500 + li * 10 + 5, uid: `n${li}d00000000`, title: `${lane.name} done`,
    column: COLUMN_DONE.id, swimlane: lane.id, position: 0, due_date: null,
  }]),
])
const idOf = (title: string) => CARDS.find((c) => c.title === title)!.id
const face = (page: Page, title: string) => page.locator(`[data-board-cell] [data-card-id="${idOf(title)}"]`)

async function openBoard(page: Page, opts: { compact?: boolean } = {}) {
  await routeAuth(page)
  if (opts.compact) await page.addInitScript(() => localStorage.setItem('user:prefs:card-layout', 'compact'))
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_FULL, swimlanes: LANES, cards: CARDS }) }),
  )
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(face(page, 'Alpha todo 1')).toBeVisible({ timeout: 10_000 })
}

/** The focused card is in view, shows its ring, and no sticky header or band paints over the ring. */
async function ringState(page: Page, title: string) {
  return face(page, title).evaluate((el) => {
    const scroller = el.closest('[data-board-scroll]')!
    const r = el.getBoundingClientRect()
    const s = scroller.getBoundingClientRect()
    const sticky = (n: Element | null) => {
      for (let e = n; e && e !== scroller; e = e.parentElement) if (getComputedStyle(e).position === 'sticky') return true
      return false
    }
    const probes = [[r.left + r.width / 2, r.top - 3], [r.left + r.width / 2, r.bottom + 3], [r.left + 8, r.top - 3], [r.right - 8, r.top - 3]]
    return {
      visible: el.matches(':focus-visible'),
      shadow: getComputedStyle(el).boxShadow,
      covered: probes.some(([x, y]) => sticky(document.elementFromPoint(x, y))),
      inView: r.top >= s.top && r.bottom <= s.bottom,
    }
  })
}

test.describe('arrow keys between board cards (#3139)', () => {
  test('↓ walks down a column into the next lanes; the card lands in view, ring visible, clear of the sticky header and band', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 640 })
    await openBoard(page)
    await face(page, 'Alpha todo 1').focus()
    for (const next of ['Alpha todo 2', 'Alpha todo 3', 'Bravo todo 1', 'Bravo todo 2', 'Bravo todo 3', 'Charlie todo 1', 'Charlie todo 2', 'Charlie todo 3', 'Delta todo 1']) {
      await page.keyboard.press('ArrowDown')
      await expect(face(page, next)).toBeFocused()
    }
    const down = await ringState(page, 'Delta todo 1')
    expect(down).toEqual({ visible: true, shadow: expect.not.stringMatching(/^none$/), covered: false, inView: true })
    // The focus ring itself paints: the card's own shadow also reads as "not none" (#3576).
    await expect(face(page, 'Delta todo 1')).toHaveCSS('box-shadow', /rgb\(59, 130, 246\) 0px 0px 0px 4px/)
    // Back up across a lane boundary with the band stuck at the top.
    await page.keyboard.press('ArrowUp')
    await expect(face(page, 'Charlie todo 3')).toBeFocused()
    await page.keyboard.press('Home')
    await expect(face(page, 'Charlie todo 1')).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(face(page, 'Bravo todo 3')).toBeFocused()
    expect(await ringState(page, 'Bravo todo 3')).toMatchObject({ visible: true, covered: false, inView: true })
  })

  test('↑ into a lane whose Details panel is open lands the card below the panel, not under it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 520 })
    await openBoard(page)
    const lane = page.locator('[data-lane-row="3"]')
    await lane.getByTestId('swimlane-fields-toggle').click()
    const details = lane.getByTestId('swimlane-details')
    await expect(details).toBeVisible()
    // From the next lane up into Charlie: the card scrolls to the top edge, where the band and panel stick.
    await face(page, 'Delta todo 1').focus()
    await page.keyboard.press('ArrowUp')
    await expect(face(page, 'Charlie todo 3')).toBeFocused()
    await page.keyboard.press('Home')
    await expect(face(page, 'Charlie todo 1')).toBeFocused()
    expect(await ringState(page, 'Charlie todo 1')).toMatchObject({ visible: true, covered: false, inView: true })
    const card = (await face(page, 'Charlie todo 1').boundingBox())!
    const panel = (await details.boundingBox())!
    expect(card.y).toBeGreaterThanOrEqual(panel.y + panel.height)
  })

  test('← → stay in the lane, skip an empty cell and stop at the edge without scrolling the board', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openBoard(page)
    await face(page, 'Alpha todo 3').focus()
    await page.keyboard.press('ArrowRight')
    await expect(face(page, 'Alpha done')).toBeFocused() // index clamped to Done's one card
    await page.keyboard.press('ArrowLeft')
    await expect(face(page, 'Alpha todo 1')).toBeFocused()
    // Bravo has nothing in Done: → stays put, and the key is claimed (the scroller does not move).
    await face(page, 'Bravo todo 2').focus()
    const before = await page.locator('[data-board-scroll]').evaluate((el) => [el.scrollLeft, el.scrollTop])
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowLeft')
    await expect(face(page, 'Bravo todo 2')).toBeFocused()
    expect(await page.locator('[data-board-scroll]').evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual(before)
    // The last card of the last lane stops ↓.
    await face(page, 'Foxtrot todo 3').focus()
    await page.keyboard.press('ArrowDown')
    await expect(face(page, 'Foxtrot todo 3')).toBeFocused()
  })

  test('in the compact layout (two cards a row) the arrows follow the screen', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openBoard(page, { compact: true })
    await face(page, 'Alpha todo 1').focus()
    // → takes the card beside it first, ↓ the one below it.
    await page.keyboard.press('ArrowRight')
    await expect(face(page, 'Alpha todo 2')).toBeFocused()
    const [a, b] = await Promise.all([face(page, 'Alpha todo 1').boundingBox(), face(page, 'Alpha todo 2').boundingBox()])
    expect(Math.abs(a!.y - b!.y)).toBeLessThan(2) // really side by side
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowDown')
    await expect(face(page, 'Alpha todo 3')).toBeFocused()
    await page.keyboard.press('Home')
    await page.keyboard.press('End')
    expect(await ringState(page, 'Alpha todo 3')).toMatchObject({ visible: true, covered: false, inView: true })
  })

  test('V opens Move to… on the focused card; a move keeps focus on the card in its new column', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const moved = { ...CARDS.find((c) => c.title === 'Bravo todo 2')! }
    const moves: unknown[] = []
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${moved.id}/move/`, async (route) => {
      moves.push(route.request().postDataJSON())
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ card: { ...moved, column: COLUMN_DONE.id, position: 0, version: 2 } }) })
    })
    await openBoard(page)
    await face(page, 'Bravo todo 2').focus()
    await page.keyboard.press('v')
    const sub = page.getByRole('menu', { name: /Move/ })
    await expect(sub).toBeVisible()
    await expect(sub.getByRole('menuitem').first()).toBeFocused()
    // One Escape closes the whole menu it opened at Move, back on the card.
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(face(page, 'Bravo todo 2')).toBeFocused()

    await page.keyboard.press('v')
    await sub.getByRole('menuitem', { name: /^Done/ }).click()
    await expect.poll(() => moves.length).toBe(1)
    // Focus followed the card into Done, so the arrows keep working from there.
    await expect(face(page, 'Bravo todo 2')).toBeFocused()
    await expect(page.locator(`[data-board-cell][data-column-id="${COLUMN_DONE.id}"] [data-card-id="${moved.id}"]`)).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(face(page, 'Bravo todo 1')).toBeFocused()
  })

  test('V and the arrows type into the search box instead', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openBoard(page)
    await face(page, 'Alpha todo 1').focus()
    await page.keyboard.press('/')
    const search = page.getByRole('search', { name: 'Board filters' }).locator('input:focus')
    await expect(search).toHaveCount(1)
    await page.keyboard.type('vv')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.type('x')
    await expect(search).toHaveValue('vxv')
    await expect(page.getByRole('menu')).toHaveCount(0)
  })
})
