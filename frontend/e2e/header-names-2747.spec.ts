import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM, BOARD_USER } from './fixtures/board'

// #2747 (owner ruling 2026-12-26): a long name in a fixed-height header is revealed in full on focus or tap, the
// header keeps its height, and a name that fits adds no tab stop. The shell clips the page, so every check
// measures the element's own box.
const LONG = 'Extraordinarilylongunbrokennamethatkeepsgoingonandonpastanyphone'
const ok = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
const TOKEN = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b' // gitleaks:allow -- fake share token for a mocked route, not a credential

const group = (id: number, name: string, parent: number | null, ancestors: { id: number; name: string }[]) => ({
  id, name, parent, parent_name: null, ancestors, owner: BOARD_USER, description: '', member_preview: [], member_count: 1,
  board_count: 1, subgroup_count: 1, navigation_only: false, is_starred: false, can_place_boards: true,
  health_status: null, effective_health_status: 'on_track', health_status_source: null, health_status_changed_at: null,
  health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null,
  shared_labels: [], allowed_priorities: [], default_board_member_role: 'member', created_at: '2026-01-01T00:00:00Z',
  current_user_role: 'admin', current_user_role_source: null, custom_direct_count: 0,
})

async function openGroup(page: Page, name: string, parentName: string) {
  await routeAuth(page)
  const parent = group(1, parentName, null, [])
  const child = group(2, name, 1, [{ id: 1, name: parentName }])
  const deep = {
    ...BOARD_LIST_ITEM, id: 101, name: 'Renewals', group: 5, group_name: `${LONG}D`,
    group_detail: { id: 5, name: `${LONG}D`, ancestors: [{ id: 2, name }, { id: 3, name: `${LONG}A` }, { id: 4, name: `${LONG}B` }, { id: 6, name: `${LONG}C` }] },
  }
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(ok({ count: 2, results: [parent, child] })))
  await page.route(/\/api\/v1\/groups\/\d+\/(boards|subgroups|members|labels)\/$/, (r) => r.fulfill(ok([])))
  // A subgroup, so the page offers "Show subgroup boards".
  await page.route('**/api/v1/groups/2/subgroups/', (r) => r.fulfill(ok([group(3, 'North', 2, [])])))
  await page.route(/\/api\/v1\/groups\/\d+\/invite-links\//, (r) => r.fulfill(ok([])))
  await page.route(/\/api\/v1\/groups\/\d+\/members\/paged\//, (r) => r.fulfill(ok({ count: 0, offset: 0, page_size: 50, results: [] })))
  await page.route(/\/api\/v1\/groups\/\d+\/descendant-boards\/paged\//, (r) => r.fulfill(ok({ count: 1, offset: 0, page_size: 50, results: [deep] })))
  await page.route('**/api/v1/groups/1/', (r) => r.fulfill(ok(parent)))
  await page.route('**/api/v1/groups/2/', (r) => r.fulfill(ok(child)))
  await page.goto('/groups/2')
}

async function openShare(page: Page, name: string) {
  await routeAuth(page)
  await page.route(`**/api/share/${TOKEN}/`, (r) => r.fulfill({ json: { ...BOARD_FULL, name, cards: [] } }))
  await page.goto(`/share/${TOKEN}`)
}

/** The reveal holds the whole name, inside the viewport, with no text cut, while the header keeps its height. */
async function expectRevealed(page: Page, header: Locator, name: string, height: number) {
  const tip = page.getByRole('tooltip')
  await expect(tip).toHaveText(name)
  const box = (await tip.boundingBox())!
  const { width, height: vh } = page.viewportSize()!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(width)
  expect(box.y + box.height).toBeLessThanOrEqual(vh)
  expect(await tip.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect((await header.boundingBox())!.height).toBe(height)
}

for (const width of [320, 390, 768]) {
  test.describe(`header names at ${width}px (#2747)`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: true, isMobile: width < 600 })

    test('the page name opens by keyboard and by tap, and a tap elsewhere closes it', async ({ page }) => {
      await openGroup(page, LONG, 'Sales')
      const header = page.getByRole('banner')
      const name = header.getByRole('heading', { level: 1 }).getByText(LONG)
      await expect(name).toHaveAttribute('tabindex', '0')
      expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
      const height = (await header.boundingBox())!.height
      expect((await name.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await header.getByRole('button', { name: 'Open navigation' }).focus()
      for (let i = 0; i < 4 && !(await name.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab')
      await expect(name).toBeFocused()
      await expectRevealed(page, header, LONG, height)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('tooltip')).toHaveCount(0)
      await name.evaluate((el) => (el as HTMLElement).blur())
      await name.tap()
      await expectRevealed(page, header, LONG, height)
      // The page's own margin: mid-screen is a board row's link at 768px.
      await page.touchscreen.tap(3, 780)
      await expect(page.getByRole('tooltip')).toHaveCount(0)
      // iOS keeps the name focused after a tap on plain page, so the next tap brings no focus event.
      await name.focus()
      await expectRevealed(page, header, LONG, height)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('tooltip')).toHaveCount(0)
      await expect(name).toBeFocused()
      await name.dispatchEvent('click')
      await expectRevealed(page, header, LONG, height)
    })

    test('a name that fits is not a tab stop', async ({ page }) => {
      await openGroup(page, 'East', 'Sales')
      const name = page.getByRole('banner').getByRole('heading', { level: 1 }).getByText('East')
      await expect(name).toBeVisible()
      await expect(name).not.toHaveAttribute('tabindex')
      await expect(name).not.toHaveAttribute('title')
    })

    test('the shared board name opens by focus and by tap', async ({ page }) => {
      // Twice the length: at 768px the name has over 400px, and one LONG fits there in CI's narrower font.
      const long = LONG + LONG
      await openShare(page, long)
      const header = page.locator('header')
      const name = page.getByRole('heading', { level: 1, name: long })
      await expect(name).toHaveAttribute('tabindex', '0')
      const height = (await header.boundingBox())!.height
      await name.focus()
      await expectRevealed(page, header, long, height)
      await name.evaluate((el) => (el as HTMLElement).blur())
      await expect(page.getByRole('tooltip')).toHaveCount(0)
      await name.tap()
      await expectRevealed(page, header, long, height)
    })

    test('a subgroup board shows its whole path, inside its row', async ({ page }) => {
      await openGroup(page, 'East', 'Sales')
      await page.getByText('Show subgroup boards').click()
      const path = page.getByText(`${LONG}A / ${LONG}B / ${LONG}C / ${LONG}D`)
      await expect(path).toBeVisible()
      expect(await path.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      const box = (await path.boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(width)
    })
  })
}

test('a clipped breadcrumb link reveals its name on focus and still opens the group on a tap (#2747)', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 768, height: 800 }, hasTouch: true })
  const page = await context.newPage()
  await openGroup(page, 'East', LONG)
  const header = page.getByRole('banner')
  const link = header.getByRole('link', { name: LONG })
  await expect(link).not.toHaveAttribute('tabindex')
  const height = (await header.boundingBox())!.height
  await link.focus()
  await expectRevealed(page, header, LONG, height)
  await link.tap()
  await expect(page).toHaveURL(/\/groups\/1$/)
  await expect(header.getByRole('heading', { level: 1 })).toContainText(LONG)
  await context.close()
})

test('the board switcher reveals a clipped board name on focus, and not while its panel is open (#2747)', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 800 })
  await routeAuth(page)
  await routeBoard(page, { ...BOARD_FULL, name: LONG })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const header = page.getByRole('banner')
  const trigger = header.getByRole('button', { name: `${LONG}, switch board` })
  await expect(trigger).toBeVisible()
  const height = (await header.boundingBox())!.height
  await trigger.focus()
  await expectRevealed(page, header, LONG, height)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Switch board' })).toBeVisible()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
})
