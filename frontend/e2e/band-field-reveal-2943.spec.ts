import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'

// #2943 — keyboard focus on a clipped Band field below the fold. Focusing it makes the browser
// scroll it into view, and that scroll must move the reveal with the pair, not close it: closing it
// left focus on the pair with nothing to read. Real scrolling, so a real browser; jsdom has none.

const def = (id: number, name: string, position: number) => ({
  id, uid: `sfuid0000${id}`, name, field_type: 'text', choices: [], position,
  show_on_row: false, is_admin_only: false, is_required: false, help_text: '', band_visibility: 'band',
  number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
})

const boardScrollTop = () => (document.querySelector('[data-board-scroll]') as HTMLElement | null)?.scrollTop ?? -1

test('focusing a clipped band field below the fold keeps its reveal open and beside it after the scroll into view', async ({ page }) => {
  const board = {
    ...BOARD_FULL, current_user_role: 'member', lane_details_cap: 6,
    swimlane_custom_field_definitions: [def(81, 'Owner', 0)],
    swimlanes: Array.from({ length: 8 }, (_, i) => ({
      ...SWIMLANE, id: SWIMLANE.id + i * 1000, uid: `lane-reveal-${i}`, name: `Lane ${i}`, position: i,
      custom_field_values: [{ field_definition: 81, value: 'Alexandra Lovelace ' + 'x'.repeat(60) }],
    })),
  }
  await page.setViewportSize({ width: 1280, height: 500 })
  await routeAuth(page)
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })

  const pair = page.getByTestId('swimlane-band').last().getByTestId('band-field')
  await expect(pair).toHaveAttribute('tabindex', '0')
  expect(await page.evaluate(boardScrollTop)).toBe(0)

  await pair.focus()
  // The focus scrolled the board; let the scroll event land (it is dispatched on the next frame).
  await expect.poll(() => page.evaluate(boardScrollTop)).toBeGreaterThan(0)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

  expect(await pair.evaluate((el) => el === document.activeElement)).toBe(true)
  const tip = page.getByTestId('band-field-tooltip')
  await expect(tip).toBeVisible()
  await expect(tip).toContainText('Owner: Alexandra Lovelace')
  await expect(pair).toHaveAttribute('aria-describedby', (await tip.getAttribute('id')) ?? '')
  // It follows the pair to where the scroll put it, inside the viewport.
  const pairBox = (await pair.boundingBox())!
  const tipBox = (await tip.boundingBox())!
  expect(Math.abs(tipBox.y - (pairBox.y + pairBox.height + 6))).toBeLessThanOrEqual(1)
  expect(tipBox.y + tipBox.height).toBeLessThanOrEqual(500)
})

// #2959 — a focused pair that leaves the board scroller (still inside the window) closes its reveal.
// The band is sticky, so it leaves when its lane ends and it slides under the sticky column headers.
test('a focused band field pushed out of the board scroller closes its reveal', async ({ page }) => {
  const board = {
    ...BOARD_FULL, current_user_role: 'member', lane_details_cap: 6,
    swimlane_custom_field_definitions: [def(81, 'Owner', 0)],
    swimlanes: Array.from({ length: 8 }, (_, i) => ({
      ...SWIMLANE, id: SWIMLANE.id + i * 1000, uid: `lane-clip-${i}`, name: `Lane ${i}`, position: i,
      custom_field_values: [{ field_definition: 81, value: 'Alexandra Lovelace ' + 'x'.repeat(60) }],
    })),
  }
  await page.setViewportSize({ width: 1280, height: 500 })
  await routeAuth(page)
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })

  const pair = page.getByTestId('swimlane-band').first().getByTestId('band-field')
  await pair.focus()
  await expect(page.getByTestId('band-field-tooltip')).toBeVisible()
  // Scroll until the lane's own bottom passes the sticky band, which then rides up under the headers.
  await page.evaluate(() => {
    const sc = document.querySelector('[data-board-scroll]') as HTMLElement
    const band = document.activeElement!.closest('[data-testid="swimlane-band"]') as HTMLElement
    const lane = band.parentElement as HTMLElement
    sc.scrollTop += lane.getBoundingClientRect().bottom - band.getBoundingClientRect().top + 8
  })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  // Still focused, and the pair is still inside the window, but the tooltip is gone.
  expect(await pair.evaluate((el) => el === document.activeElement)).toBe(true)
  const box = (await pair.boundingBox())!
  expect(box.y + box.height).toBeGreaterThan(0)
  await expect(page.getByTestId('band-field-tooltip')).toBeHidden()
})
