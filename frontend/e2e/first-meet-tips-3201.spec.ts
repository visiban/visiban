import { test, expect } from './fixtures/test'
import type { Browser, Page, Route } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, USER } from './fixtures/board'

// #3201 — first-meet tips: a dismissal is stored on the account (survives a reload and shows in a second browser
// context), two tabs dismissing at once both succeed, and the tip fits at 390, 768 and 1280. A stateful stand-in
// for /auth/me/ and the dismiss endpoint plays the server shared by every context.
const STAGE = BOARD_FULL.columns[0] // the first column: a phone shows it first
const BOARD = {
  ...BOARD_FULL,
  current_user_role: 'member',
  columns: BOARD_FULL.columns.map((c, i) => (i === 0
    ? { ...c, sub_columns: [{ id: 901, uid: 'sc-ready', position: 0, name: 'Ready' }, { id: 902, uid: 'sc-doing', position: 1, name: 'Doing' }] }
    : c)),
}
const TIP = `${STAGE.name} has steps inside it: Ready and Doing. Move a card between them the same way you move it between columns.`

function server() {
  const dismissed = new Set<string>()
  const posts: string[] = []
  const open = async (browser: Browser, viewport = { width: 1280, height: 800 }) => {
    const context = await browser.newContext({ viewport })
    const page = await context.newPage()
    await routeAuth(page)
    await routeBoard(page, BOARD as typeof BOARD_FULL)
    const me = async (route: Route) => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ...USER, has_completed_tour: true, advanced_filters_open: false, dismissed_notices: [...dismissed, 'moved_board_actions', 'moved_view', 'upgrade_line', 'upgrade_line_admin'].sort() }),
    })
    await page.route('**/api/v1/auth/me/', me)
    await page.route('**/api/v1/auth/user/', me)
    await page.route('**/api/v1/auth/me/notices/*/dismiss/', async (route) => {
      const key = route.request().url().split('/notices/')[1].split('/')[0]
      posts.push(key)
      dismissed.add(key) // idempotent, like the real ON CONFLICT DO NOTHING insert
      await route.fulfill({ status: 204, body: '' })
    })
    await page.goto(`/boards/${BOARD.id}`)
    return { context, page }
  }
  return { open, posts, dismissed }
}

const tip = (page: Page) => page.getByTestId('first-meet-tip')

test.describe('First-meet tips (#3201)', () => {
  test('a dismissal survives a reload and holds in a second browser context', async ({ browser }) => {
    const s = server()
    const first = await s.open(browser)
    await expect(tip(first.page)).toHaveText(new RegExp(TIP.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    await tip(first.page).focus()
    await first.page.keyboard.press('Escape')
    await expect(tip(first.page)).toHaveCount(0)
    await expect.poll(() => s.posts).toEqual(['tip_sub_columns'])
    // A new visit (new tab session) after a reload still shows nothing: the dismissal is on the account.
    await first.page.evaluate(() => sessionStorage.clear())
    await first.page.reload()
    await expect(first.page.getByTestId('column-name').first()).toBeVisible()
    await expect(tip(first.page)).toHaveCount(0)
    const second = await s.open(browser)
    await expect(second.page.getByTestId('column-name').first()).toBeVisible()
    await expect(tip(second.page)).toHaveCount(0)
    await first.context.close()
    await second.context.close()
  })

  test('two tabs dismissing at once both succeed', async ({ browser }) => {
    const s = server()
    const a = await s.open(browser)
    const b = await s.open(browser)
    await expect(tip(a.page)).toBeVisible()
    await expect(tip(b.page)).toBeVisible()
    await Promise.all([
      a.page.getByRole('button', { name: 'Dismiss tip' }).click(),
      b.page.getByRole('button', { name: 'Dismiss tip' }).click(),
    ])
    await expect(tip(a.page)).toHaveCount(0)
    await expect(tip(b.page)).toHaveCount(0)
    await expect.poll(() => s.posts.length).toBe(2)
    expect([...s.dismissed]).toEqual(['tip_sub_columns'])
    await a.context.close()
    await b.context.close()
  })

  for (const width of [390, 768, 1280]) {
    test(`the tip fits its header at ${width}px`, async ({ browser }) => {
      const s = server()
      const { context, page } = await s.open(browser, { width, height: 844 })
      const note = tip(page)
      await note.scrollIntoViewIfNeeded()
      await expect(note).toBeVisible()
      const box = await note.boundingBox()
      expect(box).not.toBeNull()
      // Wraps inside its column rather than overflowing it, and its Dismiss is a usable target.
      const dismiss = await page.getByRole('button', { name: 'Dismiss tip' }).boundingBox()
      expect(dismiss!.x + dismiss!.width).toBeLessThanOrEqual(box!.x + box!.width + 1)
      expect(dismiss!.height).toBeGreaterThanOrEqual(width < 640 ? 44 : 24)
      // Not clipped: every ancestor that clips (overflow other than visible) must contain the tip's whole box,
      // and so must the viewport. A tip cut by an ancestor `overflow-hidden`, or running off screen, fails here.
      const clipped = await note.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const out: string[] = []
        for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
          const cs = getComputedStyle(p)
          if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
          const pr = p.getBoundingClientRect()
          if (r.left < pr.left - 1 || r.right > pr.right + 1 || r.top < pr.top - 1 || r.bottom > pr.bottom + 1) out.push(`${p.tagName}.${String(p.className).slice(0, 60)}`)
        }
        if (r.left < -1 || r.right > window.innerWidth + 1) out.push('viewport')
        return out
      })
      expect(clipped).toEqual([])
      await context.close()
    })
  }
})
