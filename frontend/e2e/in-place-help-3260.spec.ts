import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #3260: a member reads what a lane, a sub-column and a check are where the words appear, at phone and tablet
// widths with touch. Below 600px the phone board replaces the grid, so both ways to Column details are driven.
const COLUMN = BOARD_FULL.columns[0]
const BOARD = {
  ...BOARD_FULL,
  current_user_role: 'member',
  columns: BOARD_FULL.columns.map((c) => (c.id === COLUMN.id
    ? {
        ...c,
        sub_columns: [{ id: 901, uid: 'sub000000001', position: 0, name: 'Doing' }, { id: 902, uid: 'sub000000002', position: 1, name: 'Review' }],
        tracks: [{ id: 1, field_id: 4, field_uid: 'fld000000001', name: 'Legal sign-off', position: 0 }],
      }
    : c)),
} as unknown as typeof BOARD_FULL
const LANES = 'A swimlane, or lane, is a row that groups cards, for example by customer or project.'
const SUB_COLUMNS = 'Sub-columns are steps inside this column, from left to right.'
const CHECKS = 'Checks are things every card here needs settled. Each one is open, done, or not applicable.'

async function check(page: Page, name: string, width: number) {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'))
  const dialog = page.getByRole('dialog', { name })
  const poking = await dialog.evaluate((el, w) => Array.from(el.querySelectorAll('p, dt, dd, a'))
    .filter((n) => !n.closest('.sr-only') && n.getBoundingClientRect().right > w + 0.5).map((n) => n.textContent), width)
  expect(poking).toEqual([])
  const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

for (const width of [320, 390, 768]) {
  test.describe(`in-place help for a member at ${width}px`, () => {
    test.use({ viewport: { width, height: width === 768 ? 1024 : 740 }, hasTouch: true })

    test.beforeEach(async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, BOARD)
      await page.goto(`/boards/${BOARD.id}`)
      await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    })

    test('the Lanes menu says what a lane is', async ({ page }) => {
      await page.getByTestId('lanes-menu-trigger').tap()
      const dialog = page.getByRole('dialog', { name: 'Lanes' })
      await expect(dialog.getByText(LANES)).toBeInViewport({ ratio: 1 })
      await check(page, 'Lanes', width)
    })

    test('Column details says what sub-columns and checks are', async ({ page }) => {
      if (width < 600) await page.getByTestId('phone-column-details').tap()
      else {
        await page.getByRole('button', { name: `Actions for column "${COLUMN.name}"` }).tap({ force: true })
        await page.getByRole('menuitem', { name: 'Column details' }).tap()
      }
      const dialog = page.getByRole('dialog', { name: 'Column details' })
      await dialog.getByRole('tab', { name: 'Sub-columns & checks' }).tap()
      await expect(dialog.getByText(SUB_COLUMNS)).toBeInViewport({ ratio: 1 })
      await expect(dialog.getByText(CHECKS)).toBeInViewport({ ratio: 1 })
      const link = dialog.getByRole('link', { name: 'Learn more about sub-columns, opens docs' })
      await expect(link).toBeInViewport({ ratio: 1 })
      if (width < 600) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await check(page, 'Column details', width)
    })
  })
}
