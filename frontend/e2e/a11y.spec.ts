import { test, expect } from './fixtures/test'
import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { routeAuth, routeBoard, openToolbarAction } from './helpers'
import { BOARD_TIMELINE_PAGE } from './fixtures/boardTimeline'
import { BOARD_FULL, BOARD_LIST_ITEM, CARD, CARD_BUSY, USER } from './fixtures/board'
import { BREAKDOWN_GROUPS, answerMetric, comparison, cycleTime, groupKeysOf, openAnalytics } from './fixtures/analytics'

// #1423 — axe-core scans of the states users actually live in, at WCAG 2.1 AA.
// A new violation fails the job. Violations that already existed when the gate
// landed are listed in BASELINE below: each entry names the state, the axe rule
// id, the exact number of offending nodes, and the OPEN issue that tracks the
// fix. The list may only shrink — an entry that no longer reproduces, or
// reproduces on fewer nodes than recorded, also fails, so fixing a violation
// forces its entry to be deleted or its count lowered. See
// docs/development/a11y-axe.md.

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

type StateName =
  | 'board view'
  | 'board view with a collapsed column'
  | 'card face'
  | 'card summary read-only'
  | 'card summary editable'
  | 'card detail dialog'
  | 'card detail sections'
  | 'card detail sections collapsed'
  | 'card comments and history'
  | 'card phone sheet'
  | 'command palette'
  | 'filter bar expanded'
  | 'settings page'
  | 'notifications panel'
  | 'movement history view'
  | 'board activity view'
  | 'member management modal'
  | 'column settings'
  | 'column settings, edited'
  | 'column settings, discard prompt'
  | 'column details'
  | 'rules and limits, stale card threshold'
  | 'column stale pill popover'
  | 'board settings, search empty'
  | 'board settings, search with results'
  | 'board settings, search with no results'
  | 'mobile navigation'
  | 'group tree'
  | 'group detail page'
  | 'analytics overview'
  | 'analytics breakdown'
  | 'analytics drill drawer'
  | 'analytics swimlanes'
  | 'analytics forecast'
  | 'summary with widgets'
  | 'summary with series panel'
  | 'welcome page'
  | 'welcome page, field errors'
  | 'welcome page, check your email'

// state -> axe rule id -> { affected nodes }, with the tracking issue as a
// SUPPRESSED-UNTIL(#N) marker on the same line. The marker is the only place the
// issue is named, so CI's suppressions-check (scripts/check-suppression-issues.sh
// scans frontend/e2e) fails once that issue closes while the entry remains.
// maxNodes is exact: more nodes is a new violation, fewer means lower the count.
const BASELINE: Partial<Record<StateName, Record<string, { maxNodes: number }>>> = {
  'board view': {
  },
  'board view with a collapsed column': {
  },
  'card detail dialog': {
  },
  'command palette': {
  },
  'filter bar expanded': {
  },
  'settings page': {
  },
  'member management modal': {
  },
  'mobile navigation': {
  },
  'group tree': {
  },
  'group detail page': {
  },
}

/**
 * Waits for finite CSS/Web animations (dialog and sheet open transitions) to finish so axe
 * measures the final colors and geometry. Infinite animations (spinners) are ignored.
 */
async function settleAnimations(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.effect?.getComputedTiming().iterations === Infinity || a.playState !== 'running'),
  )
}

async function scan(page: Page, state: StateName, include?: string): Promise<void> {
  await settleAnimations(page)
  const builder = new AxeBuilder({ page }).withTags(WCAG_TAGS)
  // A state that is one surface over the page (a full-screen sheet) can scope the scan to it.
  if (include) builder.include(include)
  const results = await builder.analyze()
  const baseline = BASELINE[state] ?? {}
  const found = new Set(results.violations.map((v) => v.id))

  // New = rule not baselined, or a baselined rule with more nodes than recorded.
  const fresh = results.violations.filter((v) => !(v.id in baseline) || v.nodes.length > baseline[v.id].maxNodes)
  const summary = fresh.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.help}\n  ${v.helpUrl}\n` +
      v.nodes.map((n) => `  - ${n.target.join(' ')}`).join('\n'),
  )
  expect(fresh.map((v) => v.id), `New axe violations in "${state}":\n${summary.join('\n')}`).toEqual([])

  const stale = Object.keys(baseline).filter((id) => !found.has(id))
  expect(
    stale,
    `Baseline entries no longer reproduce in "${state}" — delete them from BASELINE: ${stale.join(', ')}`,
  ).toEqual([])

  // Shrunk = a baselined rule now on fewer nodes than recorded, so the baseline
  // ratchets down per node, not only when a whole rule disappears.
  const shrunk = results.violations
    .filter((v) => v.id in baseline && v.nodes.length < baseline[v.id].maxNodes)
    .map((v) => `lower maxNodes for ${v.id} in "${state}" to ${v.nodes.length}`)
  expect(shrunk, shrunk.join('\n')).toEqual([])
}

async function mockCardEndpoints(page: Page): Promise<void> {
  const base = `**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}`
  const json = (body: unknown) => (route: import('@playwright/test').Route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route(`${base}/`, json(CARD))
  await page.route(`${base}/movements/`, json([]))
  // Two visits, a lane change and an open block, so every kind of Time per stage row is scanned (#1388).
  await page.route(`${base}/stage-history/`, json({
    segments: [
      { column_uid: null, column_name: 'Gone', swimlane_id: 1, swimlane_name: 'East', entered_at: '2026-01-01T00:00:00Z', left_at: '2026-01-04T00:00:00Z', measured: true, restored: false },
      { column_uid: null, column_name: 'Gone', swimlane_id: 2, swimlane_name: 'West', entered_at: '2026-01-04T00:00:00Z', left_at: '2026-01-06T00:00:00Z', measured: true, restored: false },
      { column_uid: null, column_name: 'Here', swimlane_id: 2, swimlane_name: 'West', entered_at: '2026-01-06T00:00:00Z', left_at: null, measured: true, restored: false },
    ],
    blocked_spans: [{ started_at: '2026-01-07T00:00:00Z', ended_at: null }],
  }))
  await page.route(`${base}/comments/`, json([]))
  await page.route(`${base}/timeline/**`, json({ count: 0, next: null, previous: null, results: [] }))
  await page.route(`${base}/activity/`, json([]))
  await page.route(`${base}/checklist/`, json([]))
  await page.route(`${base}/attachments/`, json([]))
  await page.route(`${base}/relations/`, json([]))
  await page.route(`${base}/blocks/`, json([]))
}

const HISTORY_ROWS = [1, 2].map((id) => ({
  id, card_uid: 'card-uid-1', card_title: CARD.title, movement_type: 'move',
  from_column: 1, from_column_name: 'Waiting on the customer to sign', from_column_uid: 'c1', to_column: 2, to_column_name: 'Ready for implementation review', to_column_uid: 'c2',
  from_swimlane: 1, from_swimlane_name: 'Northwind Traders renewal', from_swimlane_uid: 's1', to_swimlane: 1, to_swimlane_name: 'Northwind Traders renewal', to_swimlane_uid: 's1',
  moved_by: USER, moved_at: '2026-01-02T15:30:00Z', notes: 'Signed by legal',
}))

async function openBoard(page: Page): Promise<void> {
  await routeAuth(page)
  await routeBoard(page)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
}

/** A group as the list and retrieve endpoints send it; health set so the status pill is scanned too. */
function group(id: number, name: string, parent: number | null, over: Record<string, unknown> = {}) {
  return {
    id, name, description: `${name} work`, owner: USER, parent, parent_name: parent ? 'Engineering' : null,
    member_count: 1, member_preview: [USER], board_count: 1, subgroup_count: parent ? 0 : 1,
    created_at: '2026-01-01T00:00:00Z', default_board_member_role: 'member', allowed_priorities: [],
    shared_labels: [], is_starred: false, navigation_only: false, can_place_boards: true,
    health_status: 'at_risk', effective_health_status: 'at_risk', health_status_source: null,
    health_status_changed_at: null, health_status_changed_by: null, health_status_note: null,
    health_review_days: null, health_review_due_at: null, ancestors: [], ...over,
  }
}

const PARENT_GROUP = group(7, 'Engineering', null)
const CHILD_GROUP = group(8, 'Platform', 7)

/** Routes for a parent group with one subgroup, whose boards run to a second page (#1779's Load more). */
async function mockGroups(page: Page): Promise<void> {
  // Without this the group socket reaches a running backend, whose 4001 signs the page out.
  await page.routeWebSocket('**/ws/groups/7/', (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await routeAuth(page)
  const json = (body: unknown) => (route: import('@playwright/test').Route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  const board = (id: number, name: string, g: typeof PARENT_GROUP) =>
    ({ ...BOARD_LIST_ITEM, id, uid: `board0000${id}x`, name, group: g.id, group_name: g.name })
  const own = board(1, 'Roadmap', PARENT_GROUP)
  const nested = board(2, 'Platform backlog', CHILD_GROUP)
  await page.route(/\/api\/v1\/groups\/(\?.*)?$/, json({ count: 2, next: null, previous: null, results: [PARENT_GROUP, CHILD_GROUP] }))
  await page.route('**/api/v1/groups/7/', json(PARENT_GROUP))
  await page.route('**/api/v1/groups/7/subgroups/', json([CHILD_GROUP]))
  await page.route('**/api/v1/groups/7/boards/', json([own]))
  await page.route('**/api/v1/groups/7/members/', json([{ id: 1, user: USER, role: 'admin', joined_at: '2026-01-01T00:00:00Z' }]))
  await page.route('**/api/v1/groups/7/descendant-boards/paged/**', json({ count: 3, offset: 0, page_size: 50, results: [own, nested] }))
  await page.route('**/api/v1/groups/7/invite-links/**', json([]))
  await page.route('**/api/v1/groups/7/labels/', json([]))
}

test.describe('a11y: axe-core WCAG 2.1 AA scans (#1423)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })

  test('board view', async ({ page }) => {
    await openBoard(page)
    await scan(page, 'board view')
  })

  // #2922: the card face and both summary modes, light and dark. The face carries the aging tint, an overdue border
  // and a label chip row, so a contrast regression in any of them fails here. The arrival cue's word is NOT scanned:
  // openFace sends no socket move, so it never renders here (card-face.spec.ts drives the cue).
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`card face, ${theme}`, () => {
      const FACE_CARDS = [
        CARD,
        { ...CARD_BUSY, due_date: '2020-01-01', is_stale: true, last_moved_at: new Date(Date.now() - 40 * 86_400_000).toISOString() },
      ]
      async function openFace(page: Page, role?: 'viewer'): Promise<void> {
        await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
        await routeAuth(page)
        await routeBoard(page, { ...BOARD_FULL, cards: FACE_CARDS, ...(role ? { current_user_role: role } : {}) } as typeof BOARD_FULL)
        await mockCardEndpoints(page)
        await page.goto(`/boards/${BOARD_FULL.id}`)
        await expect(page.getByText(CARD_BUSY.title).first()).toBeVisible({ timeout: 10_000 })
      }

      test('card face', async ({ page }) => {
        await openFace(page)
        await scan(page, 'card face')
      })

      test('card summary read-only', async ({ page }) => {
        // A viewer, so canEdit is false and the scan covers the read-only summary, not the admin one.
        await openFace(page, 'viewer')
        await page.locator(`[data-card-id="${CARD_BUSY.id}"]`).click({ modifiers: ['Shift'] })
        await expect(page.getByTestId('card-summary')).toBeVisible()
        await scan(page, 'card summary read-only')
      })

      test('card summary editable', async ({ page }) => {
        await openFace(page)
        await page.locator(`[data-card-id="${CARD_BUSY.id}"]`).click({ button: 'right' })
        await page.getByRole('menuitem', { name: /Summary/ }).click()
        await expect(page.getByTestId('card-summary')).toBeVisible()
        await scan(page, 'card summary editable')
      })

      // #2905: the Card tab's section chips and Time per stage, in both themes.
      test('card detail sections', async ({ page }) => {
        await openFace(page)
        await page.getByText(CARD.title).first().click()
        const dialog = page.getByRole('dialog')
        // #3175: About opens alone; scan the collapsed headings, then open every section (the chips follow).
        await expect(dialog.getByTestId('card-section-toggle-progress')).toHaveAttribute('aria-expanded', 'false', { timeout: 5_000 })
        await scan(page, 'card detail sections collapsed')
        for (const key of ['progress', 'links', 'connected']) {
          const toggle = dialog.getByTestId(`card-section-toggle-${key}`)
          if (await toggle.count()) await toggle.click()
        }
        // #3305: an empty Links and files or Connected has no toggle; the Add row opens it, so those sections are scanned too.
        for (const name of ['Link', 'Related card']) {
          const add = dialog.getByTestId('card-add-row').getByRole('button', { name, exact: true })
          if (await add.count()) await add.click()
        }
        await expect(dialog.getByRole('toolbar', { name: 'Jump to section' })).toBeVisible({ timeout: 5_000 })
        await expect(dialog.getByTestId('card-time-per-stage').getByRole('img')).toBeVisible()
        await scan(page, 'card detail sections')
      })

      // #2905: the Comments and history tab with its three History toggles, all on and with two off.
      test('card comments and history', async ({ page }) => {
        await openFace(page)
        await page.getByText(CARD.title).first().click()
        const dialog = page.getByRole('dialog')
        await dialog.getByRole('tab', { name: /^Comments and history/ }).click()
        const show = dialog.getByRole('group', { name: 'Show' })
        await expect(show.getByRole('button')).toHaveCount(3, { timeout: 5_000 })
        await expect(dialog.getByRole('button', { name: "Open the board's full history" })).toBeVisible()
        await scan(page, 'card comments and history')
        await show.getByRole('button', { name: /^Comments/ }).click()
        await show.getByRole('button', { name: /^Moves/ }).click()
        await expect(show.getByRole('button', { name: /^Field changes/ })).toHaveAttribute('aria-disabled', 'true')
        await scan(page, 'card comments and history')
      })

      // #2905: the phone sheet (390px) with its tab chip row, 48px key facts and the Move / Add / Comment bar.
      test('card phone sheet', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await openFace(page)
        await page.getByText(CARD.title).first().click()
        const bar = page.getByTestId('card-phone-bar')
        await expect(bar).toBeVisible({ timeout: 5_000 })
        await expect(page.getByTestId('card-tablist')).toBeVisible()
        await scan(page, 'card phone sheet')
        const add = bar.getByRole('button', { name: 'Add' })
        await expect(add).toBeVisible()
        await add.click()
        await expect(bar.getByRole('group', { name: 'Add to this card' })).toBeVisible()
        await scan(page, 'card phone sheet')
      })
    })
  }

  // #3115: Column settings, every section, light and dark, with a WIP limit and guidance set so their rows render.
  for (const theme of ['light', 'dark'] as const) {
    test(`column settings, ${theme}`, async ({ page }) => {
      const policy = { v: 1, entry: ['Has an owner'], done: ['Reviewed'], mode: 'advisory' }
      await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
      await routeAuth(page)
      await routeBoard(page, {
        ...BOARD_FULL,
        columns: BOARD_FULL.columns.map((c, i) => (i === 0 ? { ...c, policy, wip_limit: 4 } : c)),
      } as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
      await page.getByText(BOARD_FULL.columns[0].name).first().dblclick()
      const dialog = page.getByRole('dialog', { name: 'Column settings' })
      for (const name of ['General', 'Limits & aging', 'Entering this column', 'Completion', 'Sub-columns & checks']) {
        await dialog.getByRole('tab', { name }).click()
        await expect(dialog.getByRole('tabpanel', { name })).toBeVisible()
        await scan(page, 'column settings')
      }
      // The draft states: the "Edited" chip on a rail entry, then the discard prompt over it.
      await dialog.getByRole('tab', { name: 'General' }).click()
      await dialog.getByLabel('Name *').fill('Renamed column')
      await expect(dialog.getByTestId('column-settings-edited-general')).toBeVisible()
      await scan(page, 'column settings, edited')
      await page.keyboard.press('Escape')
      await expect(dialog.getByTestId('column-settings-discard')).toBeVisible()
      await scan(page, 'column settings, discard prompt')
    })

    test(`column details for a member, ${theme}`, async ({ page }) => {
      const policy = { v: 1, entry: ['Has an owner'], done: ['Reviewed'], mode: 'advisory' }
      await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
      await routeAuth(page)
      await routeBoard(page, {
        ...BOARD_FULL,
        current_user_role: 'member',
        // Two sub-columns keep the member's Stage section: it is left out of a plain column (#3289).
        columns: BOARD_FULL.columns.map((c, i) => (i === 0
          ? {
              ...c, policy, wip_limit: 4,
              sub_columns: [
                { id: 901, uid: 'sub000000001', position: 0, name: 'Doing' },
                { id: 902, uid: 'sub000000002', position: 1, name: 'Review' },
              ],
            }
          : c)),
      } as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
      await page.getByRole('button', { name: `Actions for column "${BOARD_FULL.columns[0].name}"` }).click({ force: true })
      await page.getByRole('menuitem', { name: 'Column details' }).click()
      const dialog = page.getByRole('dialog', { name: 'Column details' })
      for (const name of ['General', 'Limits & aging', 'Entering this column', 'Completion', 'Sub-columns & checks']) {
        await dialog.getByRole('tab', { name }).click()
        await expect(dialog.getByRole('tabpanel', { name })).toBeVisible()
        await scan(page, 'column details')
      }
    })
  }

  // #3060: the per-column staleness surfaces the scans above never reached: the Rules & limits "Stale card threshold"
  // section (days fields, Never checkboxes, Uses column, Stale now counts) and the open header pill popover.
  for (const theme of ['light', 'dark'] as const) {
    {
      test(`stale card threshold and pill popover, ${theme}`, async ({ page }) => {
        const custom = (i: number, name: string, extra: object) => ({ ...BOARD_FULL.columns[0], id: 9200 + i, uid: `col-a${i}`, name, position: i, ...extra })
        const columns = [
          custom(0, 'Backlog', { never_stale: true, staleness_threshold_days: null, staleness_source: 'never', effective_staleness_threshold_days: null }),
          custom(1, 'Lead', { staleness_source: 'board', effective_staleness_threshold_days: 7 }),
          custom(2, 'Commit', { id: BOARD_FULL.columns[0].id, uid: BOARD_FULL.columns[0].uid, staleness_threshold_days: 14, staleness_source: 'column', effective_staleness_threshold_days: 14 }),
          { ...BOARD_FULL.columns[1], position: 3 },
        ]
        await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
        await routeAuth(page)
        await routeBoard(page, // BOARD_FULL omits these booleans, and an undefined Toggle value renders no aria-checked (a fixture gap, not a bug).
        { ...BOARD_FULL, columns, show_wip_at_limit: false, always_show_column_rules: false, allow_assignee_override: false, health_auto_enabled: false, cards_can_have_children: false } as unknown as typeof BOARD_FULL)
        await page.route(`**/api/v1/boards/${BOARD_FULL.id}/setting-changes/**`, (route) =>
          route.fulfill({ json: { count: 0, next: null, previous: null, results: [] } }),
        )
        await page.goto(`/boards/${BOARD_FULL.id}`)
        await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })

        // The popover first, then close it before the dialog opens.
        await page.getByTestId('column-stale-pill').nth(1).click()
        await expect(page.getByTestId('column-stale-popover')).toBeVisible()
        await scan(page, 'column stale pill popover')
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('column-stale-popover')).toHaveCount(0)

        await openToolbarAction(page, 'Settings')
        const dialog = page.getByRole('dialog', { name: 'Board settings' })
        await dialog.getByRole('tab', { name: 'Rules & limits' }).click()
        await dialog.getByText('Stale card threshold', { exact: true }).first().scrollIntoViewIfNeeded()
        await expect(dialog.getByRole('textbox', { name: 'Stale after, Commit, days' })).toBeVisible()
        await scan(page, 'rules and limits, stale card threshold')
      })
    }
  }

  // #2839 — the collapsed strip holds the admin drag handle; it must not sit inside a role="button".
  test('board view with a collapsed column', async ({ page }) => {
    await openBoard(page)
    await page.getByRole('button', { name: /^Collapse column / }).first().click({ force: true })
    await expect(page.getByRole('button', { name: /^Expand / }).first()).toBeVisible()
    await expect(page.locator('[data-column-drag-handle]').first()).toBeVisible()
    await scan(page, 'board view with a collapsed column')
  })

  test('card detail dialog', async ({ page }) => {
    await mockCardEndpoints(page)
    await openBoard(page)
    await page.getByText(CARD.title).first().click()
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByText(CARD.description)).toBeVisible({ timeout: 5_000 })
    await scan(page, 'card detail dialog')
  })

  test('command palette', async ({ page }) => {
    await openBoard(page)
    await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+k`)
    await expect(page.getByRole('combobox', { name: 'Command palette search' })).toBeVisible()
    await scan(page, 'command palette')
  })

  test('filter bar expanded', async ({ page }) => {
    await openBoard(page)
    await page.keyboard.press('f')
    await expect(page.getByRole('button', { name: '+ Filter' })).toBeVisible()
    await scan(page, 'filter bar expanded')
  })

  test('notifications panel', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
    await page.route('**/api/v1/notifications/', (route) => route.fulfill({ json: [
      { id: 1, verb: 'commented', actor: USER, card_id: CARD.id, card_title: CARD.title, board_id: BOARD_FULL.id, read: false, created_at: '2026-01-02T00:00:00Z' },
    ] }))
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByRole('button', { name: /^Notifications/ }).click()
    await expect(page.getByText(CARD.title).last()).toBeVisible()
    await scan(page, 'notifications panel')
  })

  test('movement history view', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/movements/**`, (route) => route.fulfill({ json: { count: 2, offset: 0, page_size: 50, results: HISTORY_ROWS } }))
    await page.goto(`/boards/${BOARD_FULL.id}?view=history`)
    await page.getByTestId('history-row').first().click()
    await expect(page.getByRole('button', { name: 'Close panel' })).toBeVisible()
    await scan(page, 'movement history view')
  })

  // #446: History's other list, with a linked, an archived and a deleted card.
  test('board activity view', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/timeline/**`, (route) => route.fulfill({ json: BOARD_TIMELINE_PAGE }))
    await page.goto(`/boards/${BOARD_FULL.id}?view=history&history=all`)
    await expect(page.getByTestId('timeline-entry').first()).toBeVisible()
    await scan(page, 'board activity view')
  })

  test('settings page', async ({ page }) => {
    await routeAuth(page)
    await page.goto('/settings')
    await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 10_000 })
    await scan(page, 'settings page')
  })

  // #1318: the Welcome step of a first provider sign-in, light and dark: the form, its field errors (with the
  // "Sign in to that account" action under one) and the check-your-email card.
  for (const theme of ['light', 'dark'] as const) {
    test(`welcome page (${theme})`, async ({ page }) => {
      await routeAuth(page)
      await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
      await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 401 }))
      const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
      let submits = 0
      await page.route('**/api/v1/auth/social-signup/', (route) => {
        if (route.request().method() === 'GET') {
          return route.fulfill(json(200, {
            signup_id: 's', provider: 'gitlab', name: 'Maya Reyes', username: 'maya', email: 'maya@example.com', email_verification: 'mandatory',
          }))
        }
        submits += 1
        return route.fulfill(submits === 1
          ? json(400, { username: ['A user with that username already exists.'], email: ['User is already registered with this e-mail address.'] })
          : json(201, { status: 'verify_email' }))
      })
      await page.goto('/welcome')
      const create = page.getByRole('button', { name: 'Create account' })
      await expect(create).toBeVisible({ timeout: 10_000 })
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(theme === 'dark')
      await scan(page, 'welcome page')
      await create.click()
      await expect(page.getByRole('button', { name: 'Sign in to that account' })).toBeVisible()
      await scan(page, 'welcome page, field errors')
      await create.click()
      await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
      await scan(page, 'welcome page, check your email')
    })
  }

  // The app's group tree is the nav drawer's nested Groups list; there is no /groups index route.
  test('group tree', async ({ page }) => {
    await mockGroups(page)
    await page.goto('/groups/7')
    await expect(page.getByRole('heading', { level: 1, name: /Engineering/ })).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('[')
    const drawer = page.getByRole('dialog')
    await expect(drawer.getByRole('link', { name: /Platform/ }).first()).toBeVisible()
    await scan(page, 'group tree')
  })

  test('group detail page', async ({ page }) => {
    await mockGroups(page)
    await page.goto('/groups/7')
    await expect(page.getByText('Roadmap').first()).toBeVisible({ timeout: 10_000 })
    await page.getByRole('switch', { name: /subgroup/i }).click()
    // The paged subtree list with its footer.
    await expect(page.getByRole('button', { name: 'Load more' })).toBeVisible()
    await expect(page.getByText('Platform backlog').first()).toBeVisible()
    await scan(page, 'group detail page')
  })

  // #2664 — Summary widgets above the swimlane table, with a board filter on so the notice, its
  // Clear filter button and the "of shown" / "whole board" suffixes are scanned too.
  test('summary with widgets', async ({ page }) => {
    const region = { id: 6, uid: 'cfuid00006', name: 'Region', field_type: 'dropdown', choices: ['North', 'South'], position: 0, is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z' }
    const widget = (id: number, label: string, over: Record<string, unknown>) => ({
      id, uid: `cv${id}`, position: id, label, aggregate: 'count', field: null, card_scope: 'all', scope_label: null, scope_column_ids: [],
      filter_mode: 'follow', placement: 'summary', group_by: 'column', group_field: null, show_on_share_link: false, created_at: '', updated_at: '', ...over,
    })
    const widgets = [widget(1, 'Cards by column', {}), widget(2, 'Cards by Region', { group_by: 'field', group_field: 6, filter_mode: 'whole_lane' })]
    const json = (body: unknown) => (route: import('@playwright/test').Route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    await page.addInitScript((id) => {
      localStorage.setItem(`board:${id}:filters`, JSON.stringify({
        search: '', assigneeIds: [], labelIds: [], priorities: ['urgent'], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [],
      }))
    }, BOARD_FULL.id)
    await routeAuth(page)
    await routeBoard(page, { ...BOARD_FULL, custom_field_definitions: [region] } as unknown as typeof BOARD_FULL)
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/summary/`, json({ swimlanes: [], extension_panels: [] }))
    await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/results/`), json([
      { id: 1, uid: 'cv1', shown_only: true, group_by: 'column', lanes: [], groups: BOARD_FULL.columns.map((c, i) => ({ kind: 'column', id: c.id, choice: null, value: i, cards: i, without_number: 0 })) },
      { id: 2, uid: 'cv2', shown_only: false, group_by: 'field', lanes: [], groups: [
        { kind: 'choice', id: null, choice: 'North', value: 2, cards: 2, without_number: 0 },
        { kind: 'other', id: null, choice: null, value: 1, cards: 1, without_number: 0 },
        { kind: 'none', id: null, choice: null, value: null, cards: 0, without_number: 0 },
      ] },
    ]))
    await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/(\\?.*)?$`), json(widgets))
    await page.goto(`/boards/${BOARD_FULL.id}?view=summary`)
    await expect(page.getByRole('table', { name: /Cards by Region/ }).getByRole('row').filter({ hasText: 'North' })).toContainText('2', { timeout: 10_000 })
    await expect(page.getByTestId('summary-filter-notice')).toBeVisible()
    await scan(page, 'summary with widgets')
  })

  // #3145 — a `series` extension panel (#1774): direct labels on a wide frame, legend only on a phone,
  // and no sideways scroll at either phone width.
  for (const [width, direct] of [[1600, true], [390, false], [320, false]] as const) {
    test(`summary with series panel, ${width}px`, async ({ page }) => {
      const panel = {
        id: 'trend', type: 'series', title: 'Weekly trend',
        data: {
          labels: ['Week 1', 'Week 2', 'Week 3', 'Week 4'],
          series: [{ label: 'Completed', values: [3, 5, 4, 8] }, { label: 'Started', values: [6, 4, 7, 5] }],
        },
      }
      await page.setViewportSize({ width, height: 900 })
      await routeAuth(page)
      await routeBoard(page)
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/summary/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ swimlanes: [], extension_panels: [panel] }) }))
      await page.goto(`/boards/${BOARD_FULL.id}?view=summary`)

      const chart = page.getByRole('img', { name: /Weekly trend/ })
      await expect(chart).toBeVisible({ timeout: 10_000 })
      await expect(page.getByRole('list', { name: 'Weekly trend legend' }).getByRole('listitem')).toHaveCount(2)
      await expect(chart.locator('text', { hasText: 'Completed' })).toHaveCount(direct ? 1 : 0)
      // The app shell is overflow-hidden, so a page-level scrollWidth check cannot fail: measure the
      // chart against the panel that holds it, and every scrolling ancestor of the panel.
      await expect.poll(() => chart.evaluate((svg) => {
        const host = svg.closest('[role="group"]') as HTMLElement
        const overflows: string[] = []
        if (svg.getBoundingClientRect().right > host.getBoundingClientRect().right) overflows.push('chart')
        for (let el: HTMLElement | null = host; el; el = el.parentElement) {
          if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') overflows.push(el.className)
        }
        if (host.getBoundingClientRect().right > window.innerWidth) overflows.push('panel past viewport')
        return overflows
      })).toEqual([])
      await scan(page, 'summary with series panel')
    })
  }

  // #3145 — a swimlane name breaks only between words, while a 60-character unbroken one is capped.
  for (const width of [320, 390, 768]) {
    test(`summary swimlane names, ${width}px`, async ({ page }) => {
      const long = 'x'.repeat(60)
      const names = ['Platform Engineering', 'Customer Onboarding', long]
      const swimlanes = names.map((name, i) => ({
        id: i + 1, name, color: '#3B82F6', total_cards: 12, blocked_cards: 1, stage_distribution: { 'To Do': 12 },
        velocity_7d: 3, velocity_30d: 14, active_cards: 5, done_30d: 14, avg_cycle_days: 4.5,
      }))
      await page.setViewportSize({ width, height: 900 })
      await routeAuth(page)
      await routeBoard(page)
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/summary/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ swimlanes }) }))
      await page.goto(`/boards/${BOARD_FULL.id}?view=summary`)

      for (const name of names) {
        const button = page.getByRole('button', { name: `Show ${name} on the board` })
        await expect(button).toBeVisible({ timeout: 10_000 })
        const { broken, boxWidth, cellWidth } = await button.evaluate((el) => {
          const text = el.firstChild as Text
          // A word split across lines has more than one client rect.
          const broken = [...text.data.matchAll(/\S+/g)].filter((m) => {
            const range = document.createRange()
            range.setStart(text, m.index)
            range.setEnd(text, m.index + m[0].length)
            return range.getClientRects().length > 1
          }).map((m) => m[0])
          return { broken, boxWidth: el.getBoundingClientRect().width, cellWidth: el.closest('td')!.getBoundingClientRect().width }
        })
        expect(broken).toEqual(name === long ? [long] : [])
        expect(boxWidth).toBeLessThanOrEqual(width * 0.45 + 1)
        expect(cellWidth).toBeLessThan(width * 0.65)
      }
    })
  }

  test('member management modal', async ({ page }) => {
    await openBoard(page)
    await page.keyboard.press('Control+,')
    await expect(page.getByRole('tab', { name: /^Members/ })).toHaveAttribute('aria-selected', 'true')
    await scan(page, 'member management modal')
  })

  // #2942: the "Find a setting" box carries aria-controls / aria-activedescendant, which a Vitest case and code reading
  // were the only cover for. One scan per state of its results list.
  test.describe('board settings search', () => {
    async function openSettings(page: Page) {
      await openBoard(page)
      await openToolbarAction(page, 'Settings')
      const dialog = page.getByRole('dialog', { name: 'Board settings' })
      await expect(dialog).toBeVisible()
      return dialog.getByRole('searchbox', { name: 'Find a setting' })
    }

    test('board settings, search empty', async ({ page }) => {
      const find = await openSettings(page)
      await expect(find).toHaveValue('')
      await scan(page, 'board settings, search empty')
    })

    test('board settings, search with results', async ({ page }) => {
      const find = await openSettings(page)
      await find.fill('pull merge request')
      await expect(page.getByRole('dialog', { name: 'Board settings' }).getByRole('option').first()).toBeVisible()
      await scan(page, 'board settings, search with results')
    })

    test('board settings, search with no results', async ({ page }) => {
      const find = await openSettings(page)
      await find.fill('zzzqqq')
      await expect(page.getByRole('dialog', { name: 'Board settings' }).getByText(/No setting matches/)).toBeVisible()
      await scan(page, 'board settings, search with no results')
    })
  })

  // The Analytics tab (#2787): the Overview, a breakdown's colors and legend, the drawer and the Swimlanes view.
  test.describe('analytics', () => {
    // Tall enough that the whole page is on screen: axe skips the visible-text rules for clipped content.
    test.use({ viewport: { width: 1280, height: 2600 } })

    test('analytics overview', async ({ page }) => {
      await openAnalytics(page)
      await expect(page.getByTestId('analytics-attention')).toBeVisible()
      await scan(page, 'analytics overview')
    })

    test('analytics breakdown', async ({ page }) => {
      await openAnalytics(page)
      answerMetric(page, 'cycle-time', (url) => url.searchParams.get('group_by') === 'swimlane'
        ? {
            ...cycleTime,
            samples: cycleTime.samples.map((s, n) => ({ ...s, group_keys: groupKeysOf(n) })),
            grouping: { by: 'swimlane', field_id: null, excluded: 0, groups: BREAKDOWN_GROUPS.map((g) => ({ ...g, sample_size: 12, percentiles: cycleTime.percentiles })) },
          }
        : undefined)
      await page.getByRole('button', { name: 'Break down by swimlane' }).click()
      await expect(page.getByTestId('group-legend')).toBeVisible()
      await scan(page, 'analytics breakdown')
    })

    test('analytics drill drawer', async ({ page }) => {
      await openAnalytics(page)
      await page.getByTestId('flow-wip-age').locator('[role="button"][tabindex="0"]').press('Enter')
      await expect(page.getByRole('dialog')).toBeVisible()
      await scan(page, 'analytics drill drawer')
    })

    test('analytics swimlanes', async ({ page }) => {
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/metrics/swimlanes/**`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(comparison) }))
      await openAnalytics(page, { query: '&a_tab=swimlanes' })
      await expect(page.getByTestId('swimlane-row').first()).toBeVisible()
      await scan(page, 'analytics swimlanes')
    })

    test('analytics forecast', async ({ page }) => {
      await openAnalytics(page)
      const panel = page.getByTestId('throughput-forecast')
      await panel.getByRole('button', { name: 'Show dates' }).click()
      await expect(panel.getByTestId('forecast-spread')).toBeVisible()
      await scan(page, 'analytics forecast')
    })
  })

  // #3306: the phone board's column tabs name themselves "To Do, 1 card" while showing "To Do 1";
  // axe label-content-name-mismatch (WCAG 2.5.3) needs the visible text, in order, inside the name.
  for (const theme of ['light', 'dark'] as const) {
    test(`phone board column tabs keep their visible text in the name, ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
      await openBoard(page)
      await expect(page.getByTestId('phone-column-switcher')).toBeVisible()
      await settleAnimations(page)
      const results = await new AxeBuilder({ page }).include('[data-testid="phone-column-switcher"]').withRules(['label-content-name-mismatch']).analyze()
      expect(results.violations.map((v) => v.nodes.map((n) => n.target.join(' ')))).toEqual([])
    })
  }

  test.describe('narrow viewport', () => {
    test.use({ viewport: { width: 375, height: 720 } })

    test('mobile navigation', async ({ page }) => {
      await routeAuth(page)
      await page.goto('/')
      const hamburger = page.getByRole('button', { name: 'Open navigation' })
      await hamburger.click()
      await expect(page.getByRole('button', { name: 'Close navigation' })).toBeVisible()
      await scan(page, 'mobile navigation')
    })
  })
})

// #3308: the dimension matrix's column Sort button shows "Sort" / "Age ↓" / "State ↓"; its name must start with that text
// (axe label-content-name-mismatch, WCAG 2.5.3). Below 640px the matrix is a list with no column headers, so no Sort button.
test.describe('a11y: dimension matrix sort button (#3308)', () => {
  const DIM = {
    id: 11, uid: 'cfuid0000011', name: 'Security review', field_type: 'dropdown', choices: ['In review', 'Passed'],
    position: 0, show_on_card: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
    number_decimals: null, choice_colors: {}, is_dimension: true, choice_resolutions: { Passed: 'satisfied' },
    created_at: '2026-01-01T00:00:00Z',
  }
  const matrixPage = {
    dims: [11],
    rows: [{
      id: CARD.id, title: CARD.title, column: BOARD_FULL.columns[0].id, swimlane: BOARD_FULL.swimlanes[0].id, assignee: null,
      priority: 'medium', due_date: null, is_blocked: false, column_entered_at: '2026-12-01T00:00:00Z', needs_attention: 0,
      sitting_days: 3, child_count: null,
      dimensions: { '11': { value: 'In review', resolution: 'open', changed_at: '2026-12-01T00:00:00Z', owner_id: null, target_date: null, needs_attention: false, lane_rule: false, blocks_column_id: null } },
    }],
    counts: { '11': { open: 1, done: 0, na: 0, unset: 0 } },
    groups: [], total: 1, next_cursor: null,
  }
  for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['narrow', { width: 700, height: 800 }]] as const) {
    test(`matrix sort button keeps its visible text in the name, ${name}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await routeAuth(page)
      await routeBoard(page, { ...BOARD_FULL, custom_field_definitions: [DIM] } as unknown as typeof BOARD_FULL)
      await page.route(/\/api\/v1\/boards\/\d+\/dimension-matrix\/\?/, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(matrixPage) }))
      await page.goto(`/boards/${BOARD_FULL.id}?layout=matrix`)
      const header = page.getByTestId('matrix-header-11')
      await expect(header).toBeVisible({ timeout: 10_000 })
      await settleAnimations(page)
      const sort = header.locator('button[title^="Sort"]')
      // A non-default view (grouping off) is what shows the "Reset view" button, so the scan covers it.
      await page.getByRole('button', { name: 'Column, Group' }).click()
      await page.getByRole('menuitemradio', { name: 'None' }).click()
      await expect(page.getByRole('button', { name: /^Reset view/ })).toBeVisible()
      for (const label of ['Sort', 'Age ↓', 'State ↓']) {
        await expect(sort).toHaveText(label)
        // Experimental rule: withRules enables it explicitly. The toolbar is scanned too so the "Reset view" button
        // (shown once the sort is not the default) is covered.
        const results = await new AxeBuilder({ page })
          .include('[data-testid="matrix-header-11"]')
          .include('[role="toolbar"][aria-label="Matrix options"]')
          .withRules(['label-content-name-mismatch']).analyze()
        expect(results.violations.map((v) => v.nodes.map((n) => n.target.join(' ')))).toEqual([])
        await sort.click()
      }
    })
  }
  // #3313: each cell's name contains its visible text (state, age, owner initials), so the whole grid is scanned.
  for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['narrow', { width: 700, height: 800 }]] as const) {
    test(`matrix grid keeps its visible text in the names, ${name}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await routeAuth(page)
      await routeBoard(page, { ...BOARD_FULL, custom_field_definitions: [DIM] } as unknown as typeof BOARD_FULL)
      await page.route(/\/api\/v1\/boards\/\d+\/dimension-matrix\/\?/, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(matrixPage) }))
      await page.goto(`/boards/${BOARD_FULL.id}?layout=matrix`)
      await expect(page.getByTestId('matrix-cell').first()).toBeVisible({ timeout: 30_000 })
      await settleAnimations(page)
      const results = await new AxeBuilder({ page }).include('[role="grid"]').withRules(['label-content-name-mismatch']).analyze()
      expect(results.violations.map((v) => v.nodes.map((n) => n.target.join(' ')))).toEqual([])
    })
  }
})

// #1387: Relations view, map and list. A node's name is its visible text and its relations are the description, so the
// label-content-name-mismatch rule (experimental, enabled by hand) is part of the scan.
test.describe('a11y: Relations view (#1387)', () => {
  const cards = ['SSO rollout', 'Usage export', 'Pricing page'].map((title, i) => ({
    ...CARD, id: 61 + i, uid: `card00006${i}r`, title, position: i, blocker_count: i === 2 ? 0 : 1, is_blocked: i !== 2,
  }))
  const relations = {
    results: [
      { id: 1, relation_type: 'blocks', from_card: 61, to_card: 62 },
      { id: 2, relation_type: 'blocks', from_card: 62, to_card: 61 },
      { id: 3, relation_type: 'relates_to', from_card: 61, to_card: 63 },
    ],
    total: 3, truncated: false,
  }
  for (const theme of ['dark', 'light'] as const) {
    test(`map and list, ${theme}`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
      await routeAuth(page)
      await routeBoard(page, { ...BOARD_FULL, cards } as unknown as typeof BOARD_FULL)
      await page.route(/\/api\/v1\/boards\/\d+\/relations\/$/, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(relations) }))
      await page.goto(`/boards/${BOARD_FULL.id}?layout=relations`)
      const scan = async () => {
        await settleAnimations(page)
        const include = () => new AxeBuilder({ page }).include('[data-testid="relations-view"]')
        const results = await include().analyze()
        const names = await include().withRules(['label-content-name-mismatch']).analyze()
        expect([...results.violations, ...names.violations].map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
      }
      await expect(page.getByTestId('relations-scroll')).toBeVisible({ timeout: 10_000 })
      await page.getByRole('button', { name: 'SSO rollout' }).focus()
      await scan()
      await page.getByRole('button', { name: 'List', exact: true }).click()
      await expect(page.getByTestId('relations-list')).toBeVisible()
      await scan()
    })
  }
})
