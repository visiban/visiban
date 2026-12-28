import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'
import { BOARD_TIMELINE_PAGE } from './fixtures/boardTimeline'

// #446. The app shell hides overflow, so page-level scrollWidth checks cannot fail: these measure
// the view's own box.

for (const width of [390, 320, 768]) {
  test.describe(`History, All activity at ${width}px with touch`, () => {
    test.use({ viewport: { width, height: 740 }, hasTouch: true, isMobile: true })

    test('switches, fits, pages and opens a card', async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page)
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/movements/**`, (route) => route.fulfill({ json: { count: 0, offset: 0, page_size: 50, results: [] } }))
      const asked: string[] = []
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/timeline/**`, (route) => {
        const params = new URL(route.request().url()).searchParams
        asked.push(params.toString())
        return route.fulfill({ json: params.get('cursor')
          ? { results: [{ ...BOARD_TIMELINE_PAGE.results[0], id: 50 }], next_cursor: null }
          : BOARD_TIMELINE_PAGE })
      })
      await page.goto(`/boards/${BOARD_FULL.id}?view=history`)
      await page.getByRole('button', { name: 'All activity' }).tap()
      await expect(page).toHaveURL(/history=all/)
      const rows = page.getByTestId('timeline-entry')
      await expect(rows).toHaveCount(4)

      // Nothing scrolls sideways, and every control is a 44px target.
      const view = page.getByTestId('board-timeline-view')
      const scroller = page.getByRole('list', { name: 'Board activity' }).locator('..')
      for (const box of [view, scroller]) {
        expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      }
      const controls = [
        ...await page.getByRole('group', { name: 'History shows' }).getByRole('button').all(),
        ...await view.getByRole('button').all(),
        page.getByLabel('Since date'), page.getByLabel('Until date'),
      ]
      for (const control of controls) {
        const box = (await control.boundingBox())!
        expect(box.height, await control.innerText()).toBeGreaterThanOrEqual(44)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
      }

      await page.getByRole('button', { name: 'Load more' }).tap()
      await expect(rows).toHaveCount(5)
      expect(asked.at(-1)).toBe('cursor=CURSOR')

      await view.getByRole('button', { name: 'Action' }).tap()
      await page.getByRole('menuitem', { name: 'Blocks' }).tap()
      await expect.poll(() => asked.at(-1)).toBe('event_types=block')

      const title = rows.first().getByRole('button', { name: CARD.title })
      await title.tap()
      const sheet = page.getByRole('dialog', { name: CARD.title })
      await expect(sheet).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      // Closing the card stays in History, back on the title it was opened from.
      await expect(title).toBeFocused()
      await expect(page).toHaveURL(/view=history&history=all|history=all.*view=history/)
    })
  })
}
