import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, USER } from './fixtures/board'

// #3127 — the one-time "Moved here" notes, first-meet messages decided by #3201's useFirstMeetMessage. Geometry
// (attached under the trigger, right-aligned on a phone) needs a real browser. Set MOVED_HERE_SHOTS_DIR to also write
// the MR's side-by-side screenshots there, light and dark.
// View's note names the Show as modes, so it needs a board that has more than Cards at every width (#3285: Matrix needs a
// dimension field, so the board allows Children).
const WITH_CHILDREN = { ...BOARD_FULL, cards_can_have_children: true }
const SHOTS = process.env.MOVED_HERE_SHOTS_DIR
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

/**
 * An account that knew the old toolbar: `/auth/me/` lists only what it dismissed (the upgrade lines are off), and the
 * dismiss endpoint records the key like the real idempotent insert. Every other spec's USER has no
 * `dismissed_notices`, so the decision fails closed and no note shows there.
 */
async function open(page: Page, theme: 'light' | 'dark', dismissed: string[] = [], board: typeof BOARD_FULL = BOARD_FULL) {
  const kept = new Set(dismissed)
  const posts: string[] = []
  await page.addInitScript((t) => { localStorage.setItem('user:prefs:theme', t) }, theme)
  await routeAuth(page)
  await routeBoard(page, board)
  const me = (route: import('@playwright/test').Route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ...USER, has_completed_tour: true, dismissed_notices: [...kept, 'upgrade_line', 'upgrade_line_admin'].sort() }),
  })
  await page.route('**/api/v1/auth/me/', me)
  await page.route('**/api/v1/auth/user/', me)
  await page.route('**/api/v1/auth/me/notices/*/dismiss/', async (route) => {
    const key = route.request().url().split('/notices/')[1].split('/')[0]
    posts.push(key)
    kept.add(key)
    await route.fulfill({ status: 204, body: '' })
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  return posts
}

/** A new visit (a tab session): the next message may show. */
async function nextVisit(page: Page) {
  await page.evaluate(() => sessionStorage.clear())
  await page.reload()
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} desktop 1440`, () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('Board actions note first, attached under the trigger; View on the next visit', async ({ page }) => {
      const posts = await open(page, theme, [], WITH_CHILDREN)
      const note = page.getByTestId('moved-here-moved_board_actions')
      await expect(note).toBeVisible({ timeout: 10_000 })
      await expect(page.getByTestId('moved-here-moved_view')).toHaveCount(0)
      const t = (await page.getByRole('button', { name: /Board actions|More/ }).first().boundingBox())!
      const n = (await note.boundingBox())!
      expect(Math.round(n.width)).toBe(280)
      expect(n.y - (t.y + t.height)).toBeGreaterThanOrEqual(7)
      expect(n.y - (t.y + t.height)).toBeLessThanOrEqual(9)
      expect(Math.abs(n.x - t.x)).toBeLessThanOrEqual(2)
      await shot(page, `board-actions-${theme}-1440`)
      await page.keyboard.press('Escape')
      await expect(note).toHaveCount(0)
      // One first-meet message per visit: View waits for the next one.
      await expect(page.getByTestId('moved-here-moved_view')).toHaveCount(0)
      expect(posts).toEqual(['moved_board_actions'])
      await nextVisit(page)
      const view = page.getByTestId('moved-here-moved_view')
      await expect(view).toBeVisible({ timeout: 10_000 })
      await shot(page, `view-${theme}-1440`)
      await view.getByRole('button', { name: 'Got it' }).click()
      await expect(view).toHaveCount(0)
      // Focus goes back to the View trigger, not to the page.
      await expect(page.getByRole('button', { name: 'View', exact: true })).toBeFocused()
      expect(posts).toEqual(['moved_board_actions', 'moved_view'])
    })
  })

  test.describe(`${theme} phone 390`, () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

    test('the note is right-aligned under the ⋮ trigger and inside the viewport', async ({ page }) => {
      await open(page, theme)
      const note = page.getByTestId('moved-here-moved_board_actions')
      await expect(note).toBeVisible({ timeout: 10_000 })
      const trigger = (await page.getByRole('button', { name: /Board actions|More/ }).first().boundingBox())!
      const n = (await note.boundingBox())!
      const parent = (await note.locator('xpath=..').boundingBox())!
      expect(Math.abs(n.x + n.width - (parent.x + parent.width))).toBeLessThanOrEqual(2)
      expect(n.x).toBeGreaterThanOrEqual(0)
      expect(n.x + n.width).toBeLessThanOrEqual(390)
      expect(n.y).toBeGreaterThan(parent.y + parent.height)
      expect(Math.abs(n.x + n.width - (trigger.x + trigger.width))).toBeLessThanOrEqual(2)
      await expect(note).not.toContainText(/Esc closes|⌘|Ctrl/)
      await shot(page, `board-actions-${theme}-390`)
    })
  })
}


// The notes stay inside the viewport at every width, whatever the trigger's position (#3127).
async function expectInside(page: Page, testId: string, width: number) {
  const note = page.getByTestId(testId)
  await expect(note).toBeVisible({ timeout: 10_000 })
  const b = (await note.boundingBox())!
  expect(b.x).toBeGreaterThanOrEqual(0)
  expect(b.x + b.width).toBeLessThanOrEqual(width)
}

for (const width of [320, 390, 640, 768]) {
  test.describe(`View note at ${width}`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width < 768 })
    test('stays inside the viewport', async ({ page }) => {
      await open(page, 'light', ['moved_board_actions'], WITH_CHILDREN)
      await expectInside(page, 'moved-here-moved_view', width)
      if (width === 390) await shot(page, 'view-light-390')
    })
    if (width === 390) {
      test('stays inside the viewport (dark)', async ({ page }) => {
        await open(page, 'dark', ['moved_board_actions'], WITH_CHILDREN)
        await expectInside(page, 'moved-here-moved_view', width)
        await shot(page, 'view-dark-390')
      })
    }
  })
}

test.describe('Board actions note at 320', () => {
  test.use({ viewport: { width: 320, height: 844 }, hasTouch: true })
  test('stays inside the viewport', async ({ page }) => {
    await open(page, 'light')
    await expectInside(page, 'moved-here-moved_board_actions', 320)
  })
})
