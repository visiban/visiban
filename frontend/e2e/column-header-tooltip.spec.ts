import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { REDESIGN_BOARD } from './fixtures/redesign-board'

/**
 * The column header's tooltip (#2926): the sub-columns sentence stays on one line, and the box stays inside the
 * board's visible area at the first and last columns without widening the board scroller.
 */
const first = REDESIGN_BOARD.columns[0]
const last = REDESIGN_BOARD.columns[REDESIGN_BOARD.columns.length - 1]

// The first and last columns get every kind of line: a broken limit, sub-columns and a check.
const BOARD = {
  ...REDESIGN_BOARD,
  columns: REDESIGN_BOARD.columns.map((c) => (c.id === first.id || c.id === last.id
    ? {
        ...c,
        wip_limit: 1,
        weight_limit: 1,
        sub_columns: [
          { id: c.id * 10, uid: `tip${c.id}a`, name: 'Doing', position: 0 },
          { id: c.id * 10 + 1, uid: `tip${c.id}b`, name: 'Ready', position: 1 },
        ],
        tracks: [{ id: c.id * 10, field_id: 1, field_uid: 'tipfield', name: 'Legal', position: 0 }],
      }
    : c)),
}

async function openBoard(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript((t) => window.localStorage.setItem('user:prefs:theme', t), theme)
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as Parameters<typeof routeBoard>[1])
  await page.goto(`/boards/${BOARD.id}`)
  await expect(page.locator('[data-card-id]').first()).toBeVisible({ timeout: 15_000 })
  await page.evaluate(() => document.fonts.ready)
}

for (const view of [{ width: 1440, height: 900, hasTouch: false }, { width: 768, height: 1024, hasTouch: true }]) {
  test.describe(`column header tooltip at ${view.width}px`, () => {
    test.use({ viewport: { width: view.width, height: view.height }, hasTouch: view.hasTouch })

    // `flush`: the column's left edge is scrolled to 60px short of the scroller's right edge, so a box hung from
    // it would overhang. `under`: the scroller is scrolled so the first column's left edge is under the board's
    // left edge, so a box hung from it would start outside.
    for (const [name, column, flush, under] of [['first', first, false, 0], ['first, partly scrolled', first, false, 200], ['last', last, false, 0], ['last, partly scrolled', last, true, 0]] as const) {
      test(`fits: ${name} column`, async ({ page }, info) => {
        await openBoard(page, 'dark')
        const scroller = page.locator('[data-board-scroll]')
        const header = page.getByTestId('column-header-line').filter({ hasText: column.name })
        await header.evaluate((el, { partly, scrollLeft }) => {
          const s = el.closest('[data-board-scroll]')!
          if (partly) s.scrollLeft += el.getBoundingClientRect().left - (s.getBoundingClientRect().right - 60)
          else if (scrollLeft) s.scrollLeft = scrollLeft
          else el.scrollIntoView({ inline: 'nearest', block: 'nearest' })
        }, { partly: flush, scrollLeft: under })
        const before = await scroller.evaluate((el) => ({ width: el.scrollWidth, left: el.scrollLeft }))
        // Focus without scrolling, so a partly visible column stays partly visible.
        await header.getByTestId('column-name').evaluate((el: HTMLElement) => el.focus({ preventScroll: true }))
        const tip = page.getByTestId('column-header-tooltip')
        await expect(tip).toBeVisible()
        const got = await tip.evaluate((el) => {
          const s = el.closest('[data-board-scroll]')!
          const box = el.getBoundingClientRect()
          const area = s.getBoundingClientRect()
          const sentence = Array.from(el.querySelectorAll('span.block')).find((e) => e.textContent!.startsWith('Sub-columns'))!
          // Nothing paints over the box: sample just inside each corner.
          const covered = [[box.left + 6, box.top + 6], [box.right - 6, box.top + 6], [box.left + 6, box.bottom - 6], [box.right - 6, box.bottom - 6]]
            .filter(([x, y]) => !el.contains(document.elementFromPoint(x, y))).length
          return {
            lines: Math.round(sentence.getBoundingClientRect().height / parseFloat(getComputedStyle(sentence).lineHeight)),
            left: box.left - area.left,
            right: area.left + s.clientWidth - box.right,
            scrollWidth: s.scrollWidth,
            covered,
          }
        })
        expect(got.lines).toBe(1)
        expect(got.left).toBeGreaterThanOrEqual(0)
        expect(got.right).toBeGreaterThanOrEqual(0)
        expect(got.scrollWidth).toBe(before.width)
        expect(got.covered).toBe(0)
        await info.attach('tooltip', { body: await page.screenshot(), contentType: 'image/png' })
        if (process.env.TOOLTIP_SHOTS) await page.screenshot({ path: `${process.env.TOOLTIP_SHOTS}/column-tooltip-${view.width}-${name.replace(/\W+/g, '-')}.png` })
      })
    }

    test('light theme', async ({ page }) => {
      await openBoard(page, 'light')
      await page.getByTestId('column-name').first().focus()
      await expect(page.getByTestId('column-header-tooltip')).toBeVisible()
      if (process.env.TOOLTIP_SHOTS) await page.screenshot({ path: `${process.env.TOOLTIP_SHOTS}/column-tooltip-${view.width}-light.png` })
    })
  })
}
