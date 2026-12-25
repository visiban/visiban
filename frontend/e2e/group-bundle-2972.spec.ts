import { test, expect } from './fixtures/test'
import type { Locator, Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { routeAuth } from './helpers'
import { BOARD_LIST_ITEM, USER } from './fixtures/board'

// #2972: exporting a group as one file and importing it, on a phone. Every API call is mocked.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
const LONG = 'Customer onboarding for the North American enterprise accounts, second half of the year'
const UNBROKEN = `Averylongboardnamewithoutanyspaces${'x'.repeat(80)}`

const group = (id: number, name: string) => ({
  id, name, parent: null, parent_name: null, owner: { ...BOARD_LIST_ITEM.owner, id: 99 }, description: '', member_preview: [], member_count: 2,
  board_count: 3, subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: false, health_status: null,
  effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null,
  health_status_note: null, health_review_days: null, health_review_due_at: null, shared_labels: [], allowed_priorities: [],
  default_board_member_role: 'member', created_at: '2026-10-01T00:00:00Z', current_user_role: 'viewer', current_user_role_source: null,
  custom_direct_count: 0,
})

const BUNDLE = {
  bundle: 'visiban-group', bundle_version: 1, group: { name: 'Delivery group', description: '' },
  boards: [{ schema_version: 2, name: 'Initiatives' }, { schema_version: 2, name: UNBROKEN }], default_child_boards: [], links: [],
}

async function mock(page: Page) {
  await routeAuth(page)
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route('**/api/v1/boards/samples/', (r) => r.fulfill(json([])))
  for (const [id, name] of [[11, 'Delivery group'], [31, 'Imported: Delivery group']] as const) {
    await page.route(new RegExp(`/api/v1/groups/${id}/$`), (r) => r.fulfill(json(group(id, name))))
    await page.route(new RegExp(`/api/v1/groups/${id}/(subgroups|boards)/$`), (r) => r.fulfill(json([])))
    await page.route(new RegExp(`/api/v1/groups/${id}/members/$`), (r) => r.fulfill(json([
      { id: 1, user: { id: USER.id, username: 'test', display_name: 'Test User', avatar_url: '' }, role: 'viewer', joined_at: '2026-10-01T00:00:00Z' },
    ])))
  }
}

/** The dialog and its scroll areas fit sideways. A page-level check cannot fail: the shell hides overflow. */
async function expectNoSidewaysOverflow(dialog: Locator) {
  const over = await dialog.evaluate((el) =>
    [el, ...Array.from(el.querySelectorAll('*'))]
      .filter((n) => n === el || /auto|scroll/.test(getComputedStyle(n).overflowX))
      .filter((n) => n.scrollWidth > n.clientWidth)
      .map((n) => `${n.tagName}.${n.className}`))
  expect(over).toEqual([])
  const box = (await dialog.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(viewportWidth(dialog))
}
const viewportWidth = (l: Locator) => l.page().viewportSize()!.width

async function openExport(page: Page) {
  await mock(page)
  await page.route(/\/api\/v1\/groups\/11\/export\/(\?.*)?$/, (r) => (r.request().url().includes('estimate=true')
    ? r.fulfill(json({ max_boards: 20, boards: [{ id: 1, name: 'Restricted', included: false }, { id: 2, name: LONG, included: true }, { id: 3, name: UNBROKEN, included: true }], links_left_out: 3 }))
    : r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(BUNDLE),
      headers: { 'Content-Disposition': 'attachment; filename="delivery-group-20261221-1930.json"', 'Access-Control-Expose-Headers': 'Content-Disposition' },
    })))
  await page.goto('/groups/11')
  const trigger = page.getByRole('button', { name: 'Group actions' })
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Export group' }).click()
  const dialog = page.getByRole('dialog', { name: 'Export group' })
  await expect(dialog.getByRole('listitem')).toHaveCount(3)
  return { trigger, dialog }
}

async function openImport(page: Page, answer: Parameters<Page['route']>[1]) {
  await mock(page)
  const posts: string[] = []
  await page.route(/\/api\/v1\/(groups|boards)\/import\/$/, (route, request) => {
    if (request.method() === 'POST') posts.push(new URL(request.url()).pathname)
    return answer(route, request)
  })
  await page.goto('/')
  await page.getByRole('button', { name: /^Import/ }).first().click()
  await page.locator('input[type="file"]').setInputFiles({ name: `${'delivery-group-'.repeat(6)}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(BUNDLE)) })
  const dialog = page.getByRole('dialog', { name: 'Import Group' })
  await expect(dialog.getByText('Delivery group · 2 boards')).toBeVisible()
  return { dialog, posts }
}

test('a viewer exports the group: the list, the download, and focus back on the menu', async ({ page }) => {
  const { trigger, dialog } = await openExport(page)
  await expect(dialog.getByText('2 of 3 boards will be saved in one JSON file, with the parent/child links between them.')).toBeVisible()
  await expect(dialog.getByText('3 parent/child links to cards on boards outside this file will be left out.')).toBeVisible()
  await expect(dialog.getByRole('listitem').last()).toContainText('RestrictedLeft out: its export restriction does not include your role')
  await expectNoSidewaysOverflow(dialog)
  // A bottom sheet: on the bottom edge, full width.
  const box = (await dialog.boundingBox())!
  expect(Math.round(box.y + box.height)).toBe(844)
  expect(box.width).toBe(390)
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').withTags(WCAG_TAGS).analyze()).violations).toEqual([])

  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Export' }).click()
  expect((await download).suggestedFilename()).toBe('delivery-group-20261221-1930.json')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('Group exported').first()).toBeVisible()
  await expect(trigger).toBeFocused()
})

test('importing a group export from Home sends it once, as a group, and opens the new group', async ({ page }) => {
  const { dialog, posts } = await openImport(page, (r) => r.fulfill(json({
    group: group(31, 'Imported: Delivery group'),
    boards: [{ id: 88, name: 'Initiatives' }, { id: 89, name: 'Delivery' }],
    import_summary: {
      skipped: { cards: 0, comments: 0, checklist_items: 0, label_refs: 0, movements: 0, activities: 0, parent_links: 0, default_child_boards: 0 },
      links_imported: 5, warnings: [],
      notices: ['The export restriction was reset to the default.', 'Members were not imported. Add people to the group to give them access to its boards.'],
      files: { imported: 0, skipped: 0, unsupported: 0, bytes: 0, references_skipped: 0 },
    },
  }, 201)))
  await expectNoSidewaysOverflow(dialog)
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').withTags(WCAG_TAGS).analyze()).violations).toEqual([])

  await dialog.getByRole('button', { name: 'Import group' }).click()
  await expect(page).toHaveURL(/\/groups\/31$/)
  await expect(page.getByRole('heading', { level: 2, name: 'Imported: Delivery group' })).toBeFocused()
  await expect(page.getByTestId('import-notice')).toContainText('Group imported with 2 boards and 5 parent/child links.')
  await expect(page.getByTestId('import-notice')).toContainText('Members were not imported.')
  expect(posts).toEqual(['/api/v1/groups/import/'])
})

test('a refused import names the board, in view beside the buttons', async ({ page }) => {
  const { dialog, posts } = await openImport(page, (r) => r.fulfill(json({ detail: 'Board at index 0: more than 5000 cards.', code: 'limit_exceeded' }, 400)))
  await dialog.getByRole('button', { name: 'Import group' }).click()
  await expect(dialog.getByRole('status').last()).toContainText('"Initiatives": more than 5000 cards.')
  await expect(dialog.getByRole('status').last()).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByRole('button', { name: 'Import group' })).toBeInViewport({ ratio: 1 })
  expect(posts).toEqual(['/api/v1/groups/import/'])
})

test.describe('at 320px', () => {
  test.use({ viewport: { width: 320, height: 640 } })

  test('the export dialog fits', async ({ page }) => {
    const { dialog } = await openExport(page)
    await expectNoSidewaysOverflow(dialog)
    await expect(dialog.getByRole('button', { name: 'Export' })).toBeInViewport({ ratio: 1 })
  })

  test('the import dialog fits, with its error showing', async ({ page }) => {
    const { dialog } = await openImport(page, (r) => r.fulfill(json({ detail: `Board at index 1: ${'too many cards '.repeat(4)}`, code: 'limit_exceeded' }, 400)))
    await expectNoSidewaysOverflow(dialog)
    await dialog.getByRole('button', { name: 'Import group' }).click()
    await expect(dialog.getByRole('status').last()).toContainText(UNBROKEN)
    await expectNoSidewaysOverflow(dialog)
    await expect(dialog.getByRole('button', { name: 'Import group' })).toBeInViewport({ ratio: 1 })
  })
})
