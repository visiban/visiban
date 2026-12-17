import { test, expect } from './fixtures/test'
import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_LIST_ITEM, USER } from './fixtures/board'

// #2643 — downstream boards under their upstream board in the drawer, and the
// "Downstream of this board" section of the switcher. Neither renders without
// flows, so a11y.spec.ts never scans them; this spec does, at WCAG 2.1 AA.

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

const group = (id: number, name: string, board_count: number) => ({
  id, name, description: '', owner: USER, parent: null, parent_name: null, member_count: 1, board_count,
  subgroup_count: 0, created_at: '2026-01-01T00:00:00Z', default_board_member_role: 'member', allowed_priorities: [],
  shared_labels: [], is_starred: false, my_role: 'admin',
})
const GROUPS = [group(10, 'Revenue', 1), group(11, 'Delivery', 6)]
const board = (id: number, name: string, group: number | null, group_name: string | null) => ({
  ...BOARD_LIST_ITEM, id, uid: `board${id}`, name, group, group_name,
})
const SALES = board(1, 'Test Board', 10, 'Revenue')
const DOWNS = [2, 3, 4, 5, 6, 7].map((id) => board(id, `Delivery ${id}`, 11, 'Delivery'))
const BOARDS = [SALES, ...DOWNS]
// Board 99 is hidden from this viewer, so the server never returns its pair.
const LINKS = DOWNS.map((d) => ({ upstream: 1, downstream: d.id }))

async function mock(page: Page) {
  await routeAuth(page)
  await routeBoard(page)
  const json = (body: unknown) => (route: { fulfill: (o: object) => Promise<void> }) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, json({ count: BOARDS.length, results: BOARDS }))
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, json({ count: GROUPS.length, results: GROUPS }))
  await page.route('**/api/v1/boards/flows/', json({ links: LINKS }))
}

async function scan(page: Page, what: string, include?: string) {
  await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()))
  const builder = new AxeBuilder({ page }).withTags(WCAG_TAGS)
  const results = await (include ? builder.include(include) : builder).analyze()
  const summary = results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
  expect(results.violations.map((v) => v.id), `axe violations in ${what}:\n${summary.join('\n')}`).toEqual([])
}

test.describe('downstream boards in the nav (#2643)', () => {
  test.use({ viewport: { width: 375, height: 720 } })

  test('drawer: toggle, rows, Show all / Show fewer, axe, 44px target', async ({ page }) => {
    await mock(page)
    await page.goto('/')
    await page.getByRole('button', { name: 'Open navigation' }).click()
    const drawer = page.getByRole('dialog', { name: 'Main navigation' })
    const toggle = drawer.getByTestId('nav-downstream-toggle-1')
    await expect(toggle).toBeVisible()
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')

    const list = drawer.getByRole('list', { name: 'Downstream of Test Board' })
    await expect(list.getByRole('link')).toHaveCount(5)
    // The accessible name carries the relation, computed from content.
    await expect(list.getByRole('link', { name: /, downstream of Test Board$/ }).first()).toBeVisible()
    await scan(page, 'the drawer with a downstream list open')

    await list.getByRole('button', { name: /Show all 6/ }).click()
    await expect(list.getByRole('link')).toHaveCount(6)
    await list.getByRole('button', { name: /Show fewer/ }).click()
    await expect(list.getByRole('link')).toHaveCount(5)
  })

  // #2853: a real browser fires blur on removal, which jsdom does not; the focus
  // hand-off has to survive that.
  test('drawer: the poll marks a new row and moves focus off a removed one', async ({ page }) => {
    await page.clock.install()
    await mock(page)
    let links = LINKS.slice(0, 2)
    await page.route('**/api/v1/boards/flows/', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ links }) }))
    await page.goto('/')
    await page.getByRole('button', { name: 'Open navigation' }).click()
    const drawer = page.getByRole('dialog', { name: 'Main navigation' })
    const toggle = drawer.getByTestId('nav-downstream-toggle-1')
    await toggle.click()
    const list = drawer.getByRole('list', { name: 'Downstream of Test Board' })
    await expect(list.getByRole('link')).toHaveCount(2)
    await list.getByRole('link', { name: /^Delivery 2/ }).focus()

    links = LINKS.slice(1, 3)
    await page.clock.fastForward(30_000)
    await expect(list.getByRole('link', { name: /^Delivery 4\s*,\s*Added now/ })).toBeVisible()
    await expect(list.getByRole('link', { name: /^Delivery 2/ })).toHaveCount(0)
    await expect(toggle).toBeFocused()
    await scan(page, 'the drawer with an Added now row')
    await page.clock.fastForward(10_000)
    await expect(list.getByText('Added now')).toHaveCount(0)
  })

  test('switcher: downstream section, axe', async ({ page }) => {
    await mock(page)
    await page.goto('/boards/1')
    await page.getByRole('button', { name: 'Test Board, switch board' }).click()
    const panel = page.getByRole('dialog', { name: 'Switch board' })
    await expect(panel.getByRole('group', { name: 'Downstream of Test Board' })).toBeVisible()
    await scan(page, 'the board switcher with a downstream section', '[role="dialog"][aria-label="Switch board"], [role="dialog"][data-variant="sheet"]')
  })
})
