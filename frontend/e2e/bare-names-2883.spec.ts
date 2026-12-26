import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard, openToolbarAction } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM, CARD, BOARD_USER } from './fixtures/board'
import { answerMetric, cumulativeFlow, cycleTime, dwell, openAnalytics } from './fixtures/analytics'

// #2883 — user-entered names that were bare strings in a flex box, each measured with an unbroken name. Such a string
// is an anonymous flex item as wide as its longest word, so it ran past its panel however the box was styled.
// `truncatedNames2747.test.ts` finds the shape in the source; this measures the result.
const LONG = 'Extraordinarilylongunbrokennamethatkeepsgoingonandonwithoutanybreaks'
const ok = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
const ADMIN = { ...BOARD_FULL, current_user_role: 'admin' }
const asBoard = (b: unknown) => b as typeof BOARD_FULL

/** Every text node holding the long name that runs past the nearest box that clips or scrolls it, or past the screen. */
async function past(root: Locator): Promise<string[]> {
  return root.evaluate((el, name) => {
    const over: string[] = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent!.includes(name) || n.parentElement!.closest('.sr-only')) continue
      let limit = Math.min(window.innerWidth, el.getBoundingClientRect().right)
      let ellipsis = false
      for (let p: Element | null = n.parentElement; p; p = p.parentElement) {
        const cs = getComputedStyle(p)
        if (cs.textOverflow === 'ellipsis') ellipsis = true
        if (cs.overflowX !== 'visible') limit = Math.min(limit, p.getBoundingClientRect().right)
      }
      // A row that scrolls sideways by design (a column box in the flow row, a check chip on the phone matrix).
      if (ellipsis || n.parentElement!.closest('[data-testid="flow-column-box"], [role="tablist"], [role="radiogroup"], [role="group"].overflow-x-auto, .overflow-x-auto')) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      const right = Math.max(...Array.from(range.getClientRects(), (r) => r.right))
      if (right > limit + 0.5) over.push(`${n.textContent!.trim().slice(0, 60)} ${Math.round(right - limit)}px past, in <${n.parentElement!.tagName.toLowerCase()} class="${n.parentElement!.className}">`)
    }
    return over
  }, LONG)
}

/** The name is on screen inside `root`, readable (not one letter per line), and nothing runs past its box. */
async function expectWraps(root: Locator, text: string | RegExp = LONG) {
  const name = root.getByText(text).first()
  await expect(name).toBeVisible()
  expect(await past(root)).toEqual([])
  expect((await name.boundingBox())!.width).toBeGreaterThan(50)
}

async function openCard(page: Page, board: unknown, checklist: unknown[] = []) {
  await routeAuth(page)
  await routeBoard(page, asBoard(board))
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/**`, (route) => {
    const url = route.request().url()
    const body = url.endsWith(`/cards/${CARD.id}/`) ? CARD
      : url.includes('/checklist/') ? checklist
        : url.includes('/timeline/') ? { count: 0, next: null, previous: null, results: [] }
          : url.includes('/children/') ? { count: 0, visible: true, offset: 0, limit: 50, results: [] }
            : url.includes('/child-board-options/') ? { boards: [{ id: 12, name: LONG, can_set_default: true }], default: null, fixed_board: null }
              : url.includes('/extensions/') ? { sections: [] }
                : url.includes('/stage-history/') ? { segments: [], blocked_spans: [] } : []
    return route.fulfill(ok(body))
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await page.getByText(CARD.title).first().click()
  return page.getByRole('dialog').first()
}

async function openWidgets(page: Page, widgets: unknown[]) {
  await routeAuth(page)
  await routeBoard(page, asBoard({ ...ADMIN, columns: BOARD_FULL.columns.map((c, i) => ({ ...c, name: `${LONG}${i}` })) }))
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/summary/`), (r) => r.fulfill(ok({ swimlanes: [], extension_panels: [] })))
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/results/`), (r) => r.fulfill(ok([])))
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/(\\?.*)?$`), (r) => r.fulfill(ok(widgets)))
  await page.goto(`/boards/${BOARD_FULL.id}`)
}

async function openSettings(page: Page, section: RegExp) {
  await openToolbarAction(page, 'Settings')
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  await dialog.getByRole('combobox', { name: /Section/ }).click()
  await page.getByRole('listbox', { name: 'Section' }).getByRole('option', { name: section }).click()
  return dialog
}

const DIM = {
  id: 11, uid: 'cfuid0000011', name: LONG, field_type: 'dropdown', choices: ['In review', 'Passed'], position: 0, show_on_card: false,
  is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {}, is_dimension: true,
  choice_resolutions: { Passed: 'satisfied' }, created_at: '2026-01-01T00:00:00Z',
}
const MATRIX = {
  dims: [11],
  rows: [{
    id: CARD.id, title: CARD.title, column: BOARD_FULL.columns[0].id, swimlane: BOARD_FULL.swimlanes[0].id, assignee: null, priority: 'medium',
    due_date: null, is_blocked: false, column_entered_at: '2026-12-01T00:00:00Z', needs_attention: 0, sitting_days: 3, child_count: null,
    dimensions: { '11': { value: 'In review', resolution: 'open', changed_at: '2026-12-01T00:00:00Z', owner_id: null, target_date: null, needs_attention: false, lane_rule: false, blocks_column_id: null } },
  }],
  counts: { '11': { open: 1, done: 0, na: 0, unset: 0 } }, groups: [], total: 1, next_cursor: null,
}

for (const width of [320, 390]) {
  test.describe(`bare names at ${width}px (#2883)`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('card label chips', async ({ page }) => {
      const dialog = await openCard(page, { ...ADMIN, labels: [{ id: 1, name: LONG, color: '#3B82F6' }] })
      const chip = dialog.getByRole('button', { name: LONG }).first()
      await chip.scrollIntoViewIfNeeded()
      await expectWraps(dialog)
    })

    test('a label on the card face', async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, asBoard({ ...BOARD_FULL, cards: [{ ...CARD, labels: [{ id: 1, name: LONG, color: '#3B82F6' }] }] }))
      await page.goto(`/boards/${BOARD_FULL.id}`)
      const face = page.locator(`[data-card-id="${CARD.id}"]`)
      await expect(face).toBeVisible()
      expect(await past(face)).toEqual([])
    })

    test('card summary column strip and sub-columns', async ({ page }) => {
      const subs = [0, 1].map((i) => ({ id: 60 + i, uid: `subuid00000${i}`, name: `${LONG}${i}`, position: i }))
      const columns = BOARD_FULL.columns.map((c, i) => ({ ...c, name: `${LONG}c${i}`, ...(i === 0 ? { sub_columns: subs } : {}) }))
      await routeAuth(page)
      await routeBoard(page, asBoard({ ...BOARD_FULL, columns }))
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.getByText(CARD.title).first().click({ modifiers: ['Shift'] })
      await expectWraps(page.getByTestId('card-summary-strip'))
    })

    test('checklist assignee picker', async ({ page }) => {
      const members = [{ ...BOARD_FULL.members[0], user: { ...BOARD_USER, id: 77, username: LONG, display_name: LONG } }]
      const dialog = await openCard(page, { ...ADMIN, members }, [{ id: 5, text: 'Step one', is_checked: false, position: 0, assignee: null, due_date: null, created_by: BOARD_USER }])
      await dialog.getByRole('button', { name: 'Progress (0/1)' }).click()
      await dialog.getByRole('button', { name: /Assign Step one/ }).click()
      await expectWraps(page.getByRole('list', { name: 'Assignee for Step one' }))
    })

    test('Add child default checkbox', async ({ page }) => {
      await openCard(page, { ...ADMIN, name: LONG, cards_can_have_children: true })
      await page.getByRole('tab', { name: /^Children/ }).click()
      await page.getByRole('button', { name: /^Add child/ }).first().click()
      const dialog = page.getByRole('dialog', { name: /^Add child/ })
      await dialog.getByRole('combobox', { name: 'Board for the child card' }).click()
      await page.getByRole('listbox').getByRole('option', { name: LONG }).click()
      await expectWraps(dialog.locator('label', { hasText: 'as the default for' }))
    })

    test('new board template columns', async ({ page }) => {
      await routeAuth(page)
      const template = { id: 'b7', slug: 'sales', name: 'Sales', description: 'Deals', icon: 'sales', lane_label: '', lane_placeholder: '', columns_json: [{ name: LONG, color: '#3B82F6' }], sort_order: 0 }
      await page.route('**/api/v1/boards/templates/', (r) => r.fulfill(ok([template])))
      await page.goto('/')
      await page.getByRole('button', { name: /New board/ }).first().click()
      const dialog = page.getByRole('dialog')
      await dialog.locator('input[name="template"]').first().check({ force: true })
      await expectWraps(dialog)
    })

    test('subgroups added in New group', async ({ page }) => {
      await routeAuth(page)
      let id = 50
      await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.request().method() === 'POST'
        ? r.fulfill({ ...ok({ id: ++id, name: r.request().postDataJSON().name, parent: null }), status: 201 })
        : r.fulfill(ok({ count: 0, results: [] })))
      await page.goto('/groups')
      await page.getByRole('button', { name: '+ Create your first group' }).click()
      const dialog = page.getByRole('dialog', { name: 'New group' })
      await dialog.getByRole('textbox', { name: /name/i }).first().fill('Sales')
      await dialog.getByRole('button', { name: /^(Create|Next)/ }).first().click()
      await page.getByPlaceholder('Subgroup name').fill(LONG)
      await page.getByRole('button', { name: '+ Add', exact: true }).click()
      await expectWraps(page.getByRole('dialog'))
    })

    test('shared board check chips', async ({ page }) => {
      await routeAuth(page)
      const columns = [{ ...BOARD_FULL.columns[0], tracks: [{ id: 1, uid: 'track0000001', name: LONG, position: 0 }] }]
      // A fake token for a mocked route, not a credential. gitleaks:allow
      await page.route('**/api/share/3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b/', (r) => r.fulfill({ json: { ...BOARD_FULL, name: 'Public', columns, cards: [], computed_values: [] } }))
      await page.goto('/share/3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b')
      const chips = page.getByTestId('share-track-chips').first()
      await expect(chips).toBeVisible()
      expect(await past(chips)).toEqual([])
    })

    test('field set swimlane menu', async ({ page }) => {
      await routeAuth(page)
      const set = { id: 1, uid: 'fsuid000001', name: 'Terms', description: null, position: 0, default_size: 'summary', scope: 'swimlanes', swimlanes: [], field_ids: [], created_at: '2026-01-01T00:00:00Z' }
      await routeBoard(page, asBoard({ ...ADMIN, custom_field_sets: [set], swimlanes: [{ ...BOARD_FULL.swimlanes[0], name: LONG }] }))
      await page.goto(`/boards/${BOARD_FULL.id}`)
      const dialog = await openSettings(page, /^Field sets/)
      await dialog.getByRole('button', { name: /^Terms/ }).click()
      // The menu closes when its panel scrolls, so the button is brought into view before the click.
      const menu = dialog.getByRole('button', { name: /^Swimlanes/ })
      await menu.scrollIntoViewIfNeeded()
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      await menu.click()
      const option = page.getByRole('checkbox', { name: LONG })
      await expect(option).toBeVisible()
      await expectWraps(page.locator('label').filter({ has: option }))
    })

    test('computed value column choices', async ({ page }) => {
      await openWidgets(page, [])
      const dialog = await openSettings(page, /^Summary widgets/)
      await dialog.getByRole('button', { name: /Add/ }).first().click()
      await dialog.getByLabel(/^Cards included/).click()
      await page.getByRole('option', { name: 'Cards in chosen columns' }).click()
      const group = dialog.getByRole('group', { name: 'Columns to include' })
      await group.scrollIntoViewIfNeeded()
      await expectWraps(group, `${LONG}0`)
    })

    test('check matrix list, picker and filter chip', async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, asBoard({ ...ADMIN, custom_field_definitions: [DIM] }))
      await page.route(/\/api\/v1\/boards\/\d+\/dimension-matrix\/\?/, (r) => r.fulfill(ok(MATRIX)))
      await page.goto(`/boards/${BOARD_FULL.id}?layout=matrix&seg=11%3Aopen`)
      const matrix = page.getByTestId('dimension-matrix')
      await expect(matrix.getByText(CARD.title)).toBeVisible()
      await page.getByRole('button', { name: /^Checks \d+ of/ }).click()
      await expect(page.getByRole('dialog', { name: 'Checks' })).toBeVisible()
      expect(await past(page.getByRole('dialog', { name: 'Checks' }))).toEqual([])
      expect(await past(matrix)).toEqual([])
    })

    test('board switcher section heading', async ({ page }) => {
      await routeAuth(page)
      const board = { ...BOARD_FULL, group: 5, group_name: LONG }
      await routeBoard(page, asBoard(board))
      const rows = [{ ...BOARD_LIST_ITEM, id: board.id, group: 5, group_name: LONG }, { ...BOARD_LIST_ITEM, id: 777, name: 'Other', group: 5, group_name: LONG }]
      await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(ok(r.request().url().includes('starred=true') ? { count: 0, results: [] } : { count: rows.length, results: rows })))
      await page.goto(`/boards/${board.id}`)
      await page.getByRole('button', { name: /switch board$/ }).click()
      await expectWraps(page.getByRole('listbox', { name: 'Boards' }))
    })

    test('health history setter name', async ({ page }) => {
      await routeAuth(page)
      const who = { id: 9, username: 'p', display_name: LONG, avatar_url: null }
      const lane = { ...BOARD_FULL.swimlanes[0], health_status: 'at_risk', effective_health_status: 'at_risk', health_status_origin: 'manual', health_status_changed_at: '2026-12-01T00:00:00Z', health_status_changed_by: who, health_status_note: 'x' }
      await routeBoard(page, asBoard({ ...ADMIN, swimlanes: [lane, ...BOARD_FULL.swimlanes.slice(1)] }))
      await page.route(/health-history\/$/, (r) => r.fulfill(ok({ count: 1, results: [{ id: 1, kind: 'manual', from_status: 'on_track', to_status: 'at_risk', changed_by: who, changed_at: '2026-12-01T00:00:00Z', note: 'n', reason: '' }] })))
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.getByRole('button', { name: /At risk/ }).first().click()
      const dialog = page.getByRole('dialog').first()
      await dialog.getByRole('button', { name: /History/ }).click()
      const row = dialog.getByRole('listitem').filter({ hasText: LONG }).last()
      await row.scrollIntoViewIfNeeded()
      await expectWraps(row)
      expect(await past(dialog)).toEqual([])
      // The whole row, not only the name: nothing in the popover scrolls sideways.
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    })

    test('time bar legend', async ({ page }) => {
      await openAnalytics(page)
      const renamed = (body: unknown) => () => JSON.parse(JSON.stringify(body).replaceAll('"Doing"', `"${LONG}"`))
      answerMetric(page, 'cumulative-flow', renamed(cumulativeFlow))
      answerMetric(page, 'cycle-time', renamed(cycleTime))
      answerMetric(page, 'dwell', renamed(dwell))
      await page.reload()
      const legend = page.getByRole('list', { name: 'Time bar legend' })
      await expect(legend).toContainText(LONG)
      await legend.scrollIntoViewIfNeeded()
      expect(await past(page.getByTestId('analytics-page'))).toEqual([])
      expect(await past(legend)).toEqual([])
    })
  })
}

test('lane pin chips at 768px, where the chips replace the list (#2883)', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 })
  await routeAuth(page)
  const lanes = [1, 2].map((i) => ({ ...BOARD_FULL.swimlanes[0], id: i, uid: `swim00000${i}x`, name: `${LONG}${i}`, position: i }))
  // The pins belong to a sort, so the board opens sorted by a lane field.
  const field = { ...DIM, id: 7, uid: 'slf0000007x', name: 'Tier', is_dimension: false, choice_resolutions: {}, show_on_row: true, is_admin_only: false }
  await routeBoard(page, asBoard({ ...ADMIN, swimlanes: lanes, swimlane_custom_field_definitions: [field] }))
  await page.goto(`/boards/${BOARD_FULL.id}?lsort=f%3A7`)
  await page.getByRole('button', { name: /^Lanes/ }).click()
  await page.getByRole('button', { name: /^Sort lanes by/ }).click()
  const pins = page.getByRole('group', { name: /^Pinned to the top/ })
  await pins.scrollIntoViewIfNeeded()
  await expectWraps(pins, `${LONG}1`)
})
