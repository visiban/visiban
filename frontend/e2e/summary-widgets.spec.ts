import type { Page, Route } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { renderedContrast } from './contrast'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// #2664 — Summary widgets on the Summary tab: tables of a computed value by column, swimlane or
// dropdown choice, above the swimlane table. Mocked API with stateful definitions, so an Add in
// Board settings is what Summary then reads. Overflow is measured on element boxes against the
// viewport and the widgets section: the page itself is overflow-hidden under the app shell, so a
// page-level scrollWidth check could never fail here.

const SEATS = {
  id: 5, uid: 'cfuid00005', name: 'Seats', field_type: 'number', choices: [], position: 0, is_required: false,
  help_text: '', number_prefix: '', number_suffix: '', number_decimals: 0, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}
const REGION = {
  id: 6, uid: 'cfuid00006', name: 'Region', field_type: 'dropdown', choices: ['North', 'South'], position: 1, is_required: false,
  help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}

const card = (n: number, priority: string, region: string | null) => ({
  ...CARD, id: CARD.id + n, uid: `crd-sw-${n}`, title: `Deal ${n}`, priority, column: n % 2 ? COLUMN_DONE.id : COLUMN_TODO.id,
  custom_field_values: [{ field_definition: 5, value: String(10 * n) }, ...(region ? [{ field_definition: 6, value: region }] : [])],
})

const board = (role: string) => ({
  ...BOARD_FULL,
  current_user_role: role,
  custom_field_definitions: [SEATS, REGION],
  cards: [card(1, 'medium', 'North'), card(2, 'low', 'South'), card(3, 'medium', null)],
})

const def = (id: number, over: Record<string, unknown> = {}) => ({
  id, uid: `cv${id}`, position: id, label: `Widget ${id}`, aggregate: 'sum', field: 5, card_scope: 'all', scope_label: null,
  scope_column_ids: [], filter_mode: 'follow', placement: 'summary', group_by: 'column', group_field: null, show_on_share_link: false,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...over,
})

/** Answers a widget's read: one row per group of its grouping, with a No value row for a field grouping. */
function resultFor(d: ReturnType<typeof def>, shownOnly: boolean) {
  const groups = d.group_by === 'field'
    ? [
        { kind: 'choice', id: null, choice: 'North', value: 1, cards: 1, without_number: 0 },
        { kind: 'choice', id: null, choice: 'South', value: 1, cards: 1, without_number: 0 },
        { kind: 'none', id: null, choice: null, value: 1, cards: 1, without_number: 0 },
      ]
    : d.group_by === 'swimlane'
      ? [{ kind: 'swimlane', id: SWIMLANE.id, choice: null, value: 60, cards: 3, without_number: 0 }]
      : [
          { kind: 'column', id: COLUMN_TODO.id, choice: null, value: 20, cards: 1, without_number: 0 },
          { kind: 'column', id: COLUMN_DONE.id, choice: null, value: 40, cards: 2, without_number: 0 },
        ]
  return { id: d.id, uid: d.uid, shown_only: shownOnly && d.filter_mode === 'follow', group_by: d.group_by, lanes: [], groups }
}

type Opts = { stages?: Record<string, number>; role?: string; definitions?: ReturnType<typeof def>[]; filtered?: boolean; failResults?: number; width?: number; height?: number }

/** Opens Summary with stateful widget mocks; returns the live definition list and the read counter. */
async function openSummary(page: Page, { stages = {}, role = 'admin', definitions = [], filtered = false, failResults = 0, width = 1440, height = 900 }: Opts = {}) {
  await page.setViewportSize({ width, height })
  if (filtered) {
    // Priority: medium, so 2 of 3 cards are shown.
    await page.addInitScript((id) => {
      localStorage.setItem(`board:${id}:filters`, JSON.stringify({
        search: '', assigneeIds: [], labelIds: [], priorities: ['medium'], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [],
      }))
    }, BOARD_FULL.id)
  }
  const state = { definitions: [...definitions], resultReads: 0, failuresLeft: failResults }
  const b = board(role)
  await routeAuth(page)
  await routeBoard(page, b as unknown as typeof BOARD_FULL)
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/summary/`, (route) => json(route, {
    swimlanes: [{ id: SWIMLANE.id, name: SWIMLANE.name, color: '#6B7280', total_cards: 3, stage_distribution: stages, velocity_7d: 0, velocity_30d: 0, active_cards: 3, done_30d: 0, avg_cycle_days: null, blocked_cards: 0 }],
    extension_panels: [],
  }))
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/results/`), (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('placement') !== 'summary') return json(route, [])
    state.resultReads += 1
    if (state.failuresLeft > 0) { state.failuresLeft -= 1; return json(route, { detail: 'boom' }, 500) }
    const shownOnly = route.request().method() === 'POST' || url.searchParams.has('cards') || url.searchParams.has('hidden')
    return json(route, state.definitions.map((d) => resultFor(d, shownOnly)))
  })
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/(\\?.*)?$`), (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>
      const created = def(100 + state.definitions.length, { ...body, position: state.definitions.length })
      state.definitions.push(created)
      return json(route, created, 201)
    }
    return json(route, state.definitions)
  })
  await page.goto(`/boards/${BOARD_FULL.id}?view=summary`)
  return state
}

/** The furthest right any widget content reaches past the viewport or the widgets section. */
async function widgetOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const section = document.querySelector<HTMLElement>('[data-testid="summary-widgets"]')!
    const s = section.getBoundingClientRect()
    let worst = s.right - document.documentElement.clientWidth
    for (const el of Array.from(section.querySelectorAll<HTMLElement>('[data-summary-widget], h2, h3, button'))) {
      const r = el.getBoundingClientRect()
      worst = Math.max(worst, r.right - s.right, r.right - document.documentElement.clientWidth)
    }
    const notice = document.querySelector<HTMLElement>('[data-testid="summary-filter-notice"]')
    if (notice) worst = Math.max(worst, notice.getBoundingClientRect().right - document.documentElement.clientWidth)
    return worst
  })
}

test('an admin adds a widget grouped by a dropdown field, and Summary shows it with a No value row', async ({ page }) => {
  await openSummary(page)
  await page.getByRole('button', { name: 'Add a widget' }).click()
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  const form = dialog.getByRole('form', { name: 'Add a Summary widget' })
  await expect(form).toBeVisible()
  await form.getByText('Count', { exact: true }).click()
  await form.getByText('Dropdown field', { exact: true }).click()
  await form.getByRole('combobox', { name: 'Dropdown field to group by' }).click()
  await page.getByRole('option', { name: 'Region' }).click()
  await form.getByLabel('Label on Summary').fill('Deals by Region')
  const created = page.waitForRequest((r) => r.method() === 'POST' && /computed-values\/$/.test(r.url()))
  await form.getByRole('button', { name: 'Save widget' }).click()
  expect((await created).postDataJSON()).toMatchObject({ placement: 'summary', group_by: 'field', group_field: 6, aggregate: 'count' })
  // The new widget is listed in settings before the dialog closes.
  await expect(dialog.getByText('Deals by Region')).toBeVisible()
  await dialog.getByRole('button', { name: /^Close/ }).first().click()
  await expect(dialog).toBeHidden()
  const table = page.getByRole('table', { name: /Deals by Region/ })
  await expect(table).toBeVisible({ timeout: 10_000 })
  const rows = table.getByRole('row')
  await expect(rows.filter({ hasText: 'North' })).toHaveCount(1)
  // No value is the last group row, before the total.
  await expect(rows.nth(-2)).toContainText('No value')
})

test('with a board filter on, Summary says so; Clear filter lands on the heading and Undo restores it', async ({ page }) => {
  await openSummary(page, { definitions: [def(1, { label: 'Seats total' }), def(2, { label: 'Seats overall', filter_mode: 'whole_lane' })], filtered: true })
  const notice = page.getByTestId('summary-filter-notice')
  await expect(notice).toContainText('Board filter on: 2 of 3 cards shown.', { timeout: 10_000 })
  await expect(page.locator('[data-summary-widget="1"] h3')).toContainText('of shown')
  await expect(page.locator('[data-summary-widget="2"] h3')).toContainText('whole board')
  await notice.getByRole('button', { name: 'Clear filter' }).click()
  await expect(notice).toBeHidden()
  await expect(page.getByRole('heading', { level: 2, name: 'Summary widgets' })).toBeFocused()
  await expect(page.locator('[data-summary-widget="1"] h3')).not.toContainText('of shown')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByTestId('summary-filter-notice')).toContainText('Board filter on: 2 of 3 cards shown.')
})

test('a viewer sees the tables and no Edit widgets', async ({ page }) => {
  await openSummary(page, { role: 'viewer', definitions: [def(1, { label: 'Seats total' })] })
  await expect(page.getByRole('table', { name: /Seats total/ })).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('button', { name: 'Edit widgets' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add a widget' })).toHaveCount(0)
  // A viewer has no Board settings entry point; the section's read-only state for members and
  // viewers is covered in boardSettingsSummaryWidgets2664.test.tsx.
  await page.getByRole('button', { name: 'Board actions' }).click()
  await expect(page.getByRole('menuitem', { name: /^Board settings/ })).toHaveCount(0)
})

test('a viewer with no widgets sees nothing; an admin sees the note with Add a widget', async ({ page }) => {
  await openSummary(page, { role: 'viewer' })
  // The swimlane table has loaded, so the widgets' slot has had its chance to render.
  await expect(page.getByText(SWIMLANE.name).first()).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText('Column Distribution')).toBeVisible()
  await expect(page.getByTestId('summary-widgets')).toHaveCount(0)
  await expect(page.getByText('No Summary widgets yet.', { exact: false })).toHaveCount(0)
})

test('the admin empty state is a note with Add a widget', async ({ page }) => {
  await openSummary(page)
  await expect(page.getByRole('note').filter({ hasText: 'No Summary widgets yet.' })).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('button', { name: 'Add a widget' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'Summary widgets' })).toHaveCount(0)
})

test('a failed read shows one notice; Retry reads again and the values land', async ({ page }) => {
  const state = await openSummary(page, { definitions: [def(1, { label: 'Seats total' }), def(2, { label: 'Seats by lane', group_by: 'swimlane' })], failResults: 1 })
  const failed = page.getByTestId('summary-widgets-failed')
  await expect(failed).toContainText("Summary widgets didn't load. The swimlane table is up to date.", { timeout: 10_000 })
  await expect(page.locator('[data-summary-widget]')).toHaveCount(0)
  const reads = state.resultReads
  await failed.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByRole('table', { name: /Seats total/ })).toBeVisible()
  await expect(page.getByRole('table', { name: /Seats total/ }).getByRole('row').filter({ hasText: COLUMN_TODO.name })).toContainText('20')
  await expect(failed).toBeHidden()
  expect(state.resultReads).toBe(reads + 1)
})

test('at 360px the widgets stack in one column, Clear filter is 44px tall, and nothing runs past the screen', async ({ page }) => {
  await openSummary(page, { definitions: [def(1, { label: 'Seats total by column, a long label that has to wrap' }), def(2, { label: 'Seats by lane', group_by: 'swimlane' })], filtered: true, width: 360, height: 800 })
  // Loaded content, not placeholders.
  await expect(page.getByRole('table', { name: /Seats by lane/ }).getByRole('row').filter({ hasText: SWIMLANE.name })).toContainText('60', { timeout: 10_000 })
  const clear = page.getByRole('button', { name: 'Clear filter' })
  expect((await clear.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  const first = (await page.locator('[data-summary-widget="1"]').boundingBox())!
  const second = (await page.locator('[data-summary-widget="2"]').boundingBox())!
  expect(Math.abs(first.x - second.x)).toBeLessThanOrEqual(1)
  expect(second.y).toBeGreaterThanOrEqual(first.y + first.height - 1)
  expect(await widgetOverflow(page)).toBeLessThanOrEqual(0.5)
  // Proof the measurement can fail: a widget forced wider than the screen is caught.
  await page.locator('[data-summary-widget="1"]').evaluate((el) => { (el as HTMLElement).style.minWidth = '600px' })
  expect(await widgetOverflow(page)).toBeGreaterThan(0.5)
})

test('at 320px a table wider than its widget scrolls in its own box, never the Summary pane (#3455)', async ({ page }) => {
  await openSummary(page, { role: 'viewer', definitions: [def(1)], width: 320, height: 800 })
  await expect(page.locator('[data-summary-widget="1"]')).toBeVisible()
  // A long total widens the Value column; the missing value beside it is a dash with sr-only text.
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/results/`), (route) => {
    const result = resultFor(def(1), false)
    const groups = result.groups.map((g, i) => ({ ...g, value: i === 0 ? 1e18 : null }))
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ ...result, groups }]) })
  })
  await page.reload()
  const table = page.locator('[data-summary-widget="1"] table')
  await expect(table.getByText('no values')).toBeAttached()
  const box = table.locator('..')
  expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0)
  const pane = await box.evaluate((el) => {
    let up = el.parentElement!
    while (!/auto|scroll/.test(getComputedStyle(up).overflowY)) up = up.parentElement!
    return up.scrollWidth - up.clientWidth
  })
  expect(pane).toBe(0)
})

// #3581: the initials are the only visible name of a segment. Sampled from pixels, on a hovered row too.
for (const scheme of ['light', 'dark'] as const) {
  test(`${scheme}: column distribution initials reach 4.5:1 as painted`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await openSummary(page, { stages: { [COLUMN_TODO.name]: 1, [COLUMN_DONE.name]: 2 } })
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme)
    for (const hover of [false, true]) {
      for (const [name, count] of [[COLUMN_TODO.name, 1], [COLUMN_DONE.name, 2]] as const) {
        const segment = page.getByTitle(`${name}: ${count}`)
        if (hover) await segment.hover()
        const ratio = await renderedContrast(segment)
        console.log(`#3581 ${scheme} ${name} hover=${hover} ${ratio.toFixed(2)}`)
        expect(ratio).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
}
