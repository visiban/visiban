import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, USER } from './fixtures/board'

// #3558: History > Moves meets the 44px touch target All activity already has. The app shell hides
// overflow, so page-level scrollWidth checks cannot fail: this measures the view's own box.

const ROW = {
  id: 1, card_uid: 'card-uid-1', card_title: CARD.title, movement_type: 'move',
  from_column: 1, from_column_name: 'To do', from_column_uid: 'c1', to_column: 2, to_column_name: 'Done', to_column_uid: 'c2',
  from_swimlane: 1, from_swimlane_name: 'Lane', from_swimlane_uid: 's1', to_swimlane: 1, to_swimlane_name: 'Lane', to_swimlane_uid: 's1',
  moved_by: USER, moved_at: '2026-01-02T15:30:00Z', notes: '',
}

for (const width of [390, 320, 768]) {
  test.describe(`History, Moves at ${width}px with touch`, () => {
    test.use({ viewport: { width, height: 740 }, hasTouch: true, isMobile: true })

    test('date inputs, filters and pager are 44px and nothing overflows', async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page)
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/movements/**`, (route) => route.fulfill({ json: { count: 120, offset: 0, page_size: 50, results: [ROW] } }))
      await page.goto(`/boards/${BOARD_FULL.id}?view=history`)
      const view = page.getByTestId('movement-history-view')
      await expect(view.getByTestId('history-row')).toHaveCount(1)
      await page.getByLabel('Since date').fill('2026-01-01')

      expect(await view.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      const controls = [
        page.getByLabel('Since date'), page.getByLabel('Until date'),
        view.getByRole('button', { name: 'Swimlane' }), view.getByRole('button', { name: 'Column' }), view.getByRole('button', { name: 'User' }),
        view.getByRole('button', { name: 'Clear filters' }),
        view.getByRole('button', { name: '← Prev' }), view.getByRole('button', { name: 'Next →' }),
      ]
      for (const control of controls) {
        const box = (await control.boundingBox())!
        expect(box.height, String(control)).toBeGreaterThanOrEqual(44)
        expect(box.x, String(control)).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, String(control)).toBeLessThanOrEqual(width)
      }
    })
  })
}
