import type { Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { BOARD_LIST_ITEM } from './fixtures/board'
import { routeAuth } from './helpers'

// #3454: on a phone the New group dialog ran off the screen. Home's Jump back in scroller let its
// sr-only spans widen the document, and the dialog was taller than a short phone. Needs isMobile:
// a plain narrow viewport lays fixed layers out at the viewport and does not reproduce it.

const owner = BOARD_LIST_ITEM.owner
const BOARDS = Array.from({ length: 4 }, (_, i) => ({ ...BOARD_LIST_ITEM, id: i + 1, uid: `board${String(i + 1).padStart(5, '0')}x`, name: `Platform operations board ${i + 1}` }))
const COUNTS = { computed_at: '2026-12-16T10:42:00Z', results: BOARDS.map((b) => ({ board: b.id, stale: 12, blocked: 3 })) }

function group(id: number, name: string, parent: number | null) {
  return {
    id, name, slug: `group-${id}`, parent, parent_name: parent ? 'Engineering' : null, owner, description: '', member_preview: [owner],
    member_count: 1, board_count: 1, subgroup_count: parent ? 0 : 3, navigation_only: false, is_starred: false, can_place_boards: true,
    health_status: null, effective_health_status: 'on_track', health_status_source: null, health_status_changed_at: null,
    health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null,
    shared_labels: [], allowed_priorities: [], default_board_member_role: 'member', created_at: '2026-09-01T00:00:00Z',
    current_user_role: 'admin', current_user_role_source: null,
  }
}
const ENG = group(1, 'Engineering', null)
const GROUPS = [ENG, ...[2, 3, 4].map((id) => group(id, `Subgroup number ${id}`, ENG.id))]

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
const page1 = (results: unknown[]) => json({ count: results.length, next: null, previous: null, results })

test.beforeEach(async ({ page }) => {
  await routeAuth(page)
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(page1(BOARDS)))
  await page.route(/\/api\/v1\/boards\/attention-counts\/\?/, (r) => r.fulfill(json(COUNTS)))
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) =>
    r.request().method() === 'POST'
      ? r.fulfill(json(group(90, r.request().postDataJSON().name, r.request().postDataJSON().parent), 201))
      : r.fulfill(page1(GROUPS)))
  await page.route(/\/api\/v1\/groups\/1\/$/, (r) => r.fulfill(json(ENG)))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => r.fulfill(json([])))
  await page.route(/\/api\/v1\/groups\/1\/subgroups\/$/, (r) => r.fulfill(json(GROUPS.slice(1))))
  await page.route(/\/api\/v1\/groups\/1\/members\/$/, (r) => r.fulfill(json([])))
  await page.addInitScript((boards) => {
    localStorage.setItem('user:prefs:recent-boards:1', JSON.stringify(boards))
  }, BOARDS.slice(0, 3).map((b) => ({ id: b.id, name: b.name })))
})

/** The document is exactly as wide as the screen and has not been panned sideways. */
async function expectNotWidened(page: Page, width: number) {
  expect(await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    scrollX: window.scrollX,
    visualLeft: window.visualViewport!.offsetLeft,
  }))).toEqual({ scrollWidth: width, scrollX: 0, visualLeft: 0 })
}

/** The sheet is inside the screen and docked to its bottom edge, with its header and footer on it. */
async function expectSheetOnScreen(page: Page, width: number, height: number, footer: string) {
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  const box = (await dialog.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(width)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(Math.round(box.y + box.height)).toBe(height)
  for (const name of ['Close', footer]) {
    await expect(dialog.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
  }
  await expectNotWidened(page, width)
}

const OPENERS = [
  { from: 'Home', path: '/', button: 'New group' },
  { from: 'the Groups page', path: '/groups', button: '+ New group' },
  { from: "a group's page", path: '/groups/1', button: '+ New subgroup' },
]

for (const [width, height] of [[390, 844], [390, 667], [320, 568]] as const) {
  test.describe(`phone ${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true })

    for (const { from, path, button } of OPENERS) {
      test(`New group from ${from} is a sheet inside the screen in both steps`, async ({ page }, testInfo) => {
        await page.goto(path)
        if (path === '/') await expect(page.getByRole('region', { name: 'Jump back in' })).toContainText('12 stale')
        if (path === '/groups/1') await expect(page.getByRole('button', { name: /^Subgroup number 2/ })).toBeVisible()
        await page.getByRole('button', { name: button, exact: true }).first().click()
        await expectSheetOnScreen(page, width, height, 'Create group')
        await testInfo.attach('create', { body: await page.screenshot(), contentType: 'image/png' })
        if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/create-${path.replace(/\W+/g, '-')}-${width}x${height}.png` })

        await page.getByRole('dialog').getByLabel('Name').fill('Infrastructure')
        await page.getByRole('dialog').getByRole('button', { name: 'Create group' }).click()
        const sub = page.getByRole('dialog').getByPlaceholder('Subgroup name')
        for (const name of ['One', 'Two', 'Three', 'Four', 'Five', 'Six']) {
          await sub.fill(name)
          await sub.press('Enter')
          await expect(sub).toHaveValue('')
        }
        await expectSheetOnScreen(page, width, height, 'Done')
        if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/created-${path.replace(/\W+/g, '-')}-${width}x${height}.png` })
      })
    }
  })
}

for (const width of [390, 320]) {
  test.describe(`width ${width}`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true })

    test('Home is no wider than the screen while Jump back in scrolls', async ({ page }) => {
      await page.goto('/')
      const jump = page.getByRole('region', { name: 'Jump back in' })
      await expect(jump.getByRole('button').last()).toContainText('12 stale')
      expect(await jump.getByRole('list').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
      await expectNotWidened(page, width)
    })

    test("a group's page is no wider than the screen while its subgroups scroll", async ({ page }) => {
      await page.goto('/groups/1')
      const tile = page.getByRole('button', { name: /^Subgroup number 4/ })
      await expect(tile).toBeAttached()
      expect(await tile.evaluate((el) => { const list = el.closest('ul')!; return list.scrollWidth > list.clientWidth })).toBe(true)
      await expectNotWidened(page, width)
    })
  })
}

/** Creates a group from the Groups page, leaving the dialog on its "<name> created" step. */
async function createGroup(page: Page, name: string) {
  await page.goto('/groups')
  await page.getByRole('button', { name: /^(\+ )?New group$/ }).first().click()
  await page.getByRole('dialog').getByLabel('Name').fill(name)
  await page.getByRole('dialog').getByRole('button', { name: 'Create group' }).click()
  await expect(page.getByRole('dialog', { name: `${name} created` })).toBeVisible()
}

test.describe('short phone 390x420', () => {
  test.use({ viewport: { width: 390, height: 420 }, hasTouch: true, isMobile: true })

  test('Done stays on screen while the created step scrolls', async ({ page }) => {
    await createGroup(page, 'Infrastructure')
    const dialog = page.getByRole('dialog')
    const sub = dialog.getByPlaceholder('Subgroup name')
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five', 'Six']) {
      await sub.fill(name)
      await sub.press('Enter')
      await expect(sub).toHaveValue('')
    }
    // The body really does scroll, so an unpinned Done would be below the fold.
    const body = dialog.getByRole('button', { name: 'Done', exact: true }).locator('xpath=../preceding-sibling::div[1]')
    await body.evaluate((el) => { el.scrollTop = 0 })
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await expect(dialog.getByRole('button', { name: 'Done', exact: true })).toBeInViewport({ ratio: 1 })
  })
})

test.describe('narrow phone 320x568', () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true })

  test('a long unbroken group name keeps Close on screen', async ({ page }) => {
    await createGroup(page, 'InfrastructurePlatformEngineering')
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true })).toBeInViewport({ ratio: 1 })
    await expectNotWidened(page, 320)
    expect(await page.getByRole('dialog').getByRole('heading').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
})

// #3460: the create error, subgroup focus and label, and the dialog on a short landscape screen.
for (const [width, height, touch] of [[844, 390, true], [390, 420, true], [1280, 390, false]] as const) {
  test.describe(`short ${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: touch, isMobile: touch })

    test('header and footer stay on screen, and a create error is in view', async ({ page }) => {
      await page.route(/\/api\/v1\/groups\/$/, (r) =>
        r.request().method() === 'POST' ? r.fulfill(json({ name: ['A group with this name already exists.'] }, 400)) : r.fallback())
      await page.goto('/groups')
      await page.getByRole('button', { name: /^(\+ )?New group$/ }).first().click()
      const dialog = page.getByRole('dialog')
      for (const name of ['Close', 'Cancel', 'Create group']) {
        await expect(dialog.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
      }
      await dialog.getByLabel('Name').fill('Engineering')
      await dialog.getByLabel('Name').press('Enter')
      const error = dialog.getByRole('alert').filter({ hasText: 'already exists' })
      await expect(error).toBeInViewport({ ratio: 1 })
      await expect(dialog.getByRole('button', { name: 'Create group', exact: true })).toBeInViewport({ ratio: 1 })
    })

    test('the created step keeps focus in the labeled subgroup input', async ({ page }) => {
      await createGroup(page, 'Infrastructure')
      const dialog = page.getByRole('dialog')
      const sub = dialog.getByRole('textbox', { name: 'Add Subgroups' })
      await expect(sub).toBeFocused()
      await sub.fill('One')
      await sub.press('Enter')
      await expect(sub).toHaveValue('')
      await expect(sub).toBeFocused()
      await sub.fill('Two')
      await dialog.getByRole('button', { name: '+ Add', exact: true }).click()
      await expect(sub).toHaveValue('')
      await expect(sub).toBeFocused()
      for (const name of ['Close', 'Done']) {
        await expect(dialog.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
      }
    })
  })
}
