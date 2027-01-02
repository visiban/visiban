import type { Page, Route } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// #3014 — the number format presets end to end, in a real browser: the Preset
// choice and its live preview in both field editors and what Save sends; a
// legacy `%`-suffix field that still renders exactly as before; and a Summary
// widget whose server sum arrives as a binary float yet shows no noise. The
// typing, paste, filter-chip, rollup and band halves are in number-grouping-3018.

const base = {
  choices: [], show_on_card: true, show_on_row: false, is_admin_only: false, is_required: false, help_text: '',
  choice_colors: {}, threshold_direction: '', threshold_warn: null, threshold_alert: null,
  threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
}
const plain = { number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' }
const deal = { ...base, ...plain, id: 940, uid: 'cfuid0000940', name: 'Deal value', field_type: 'number', position: 0 }
// A field made before presets: a free-form `%` suffix, stored as `plain` and never migrated.
const legacyRate = { ...base, ...plain, number_suffix: '%', id: 941, uid: 'cfuid0000941', name: 'Win rate', field_type: 'number', position: 1 }
const quota = { ...base, ...plain, id: 950, uid: 'sfuid0000950', name: 'Quota', field_type: 'number', position: 0 }

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function openBoard(page: Page, extra: Record<string, unknown> = {}, path = '') {
  const board = {
    ...BOARD_FULL,
    current_user_role: 'admin',
    cards: [{ ...CARD, custom_field_values: [{ field_definition: legacyRate.id, value: '25' }] }],
    custom_field_definitions: [deal, legacyRate],
    swimlane_custom_field_definitions: [quota],
    swimlanes: [{ ...SWIMLANE, custom_field_values: [] }],
    ...extra,
  }
  await routeAuth(page)
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}${path}`)
}

/** Captures the PATCH a field editor's Save sends, answering with the merged definition. */
function capturePatch(page: Page, urlPart: string, def: Record<string, unknown>) {
  const sent: Record<string, unknown>[] = []
  return page.route(`**/${urlPart}/${def.id}/`, (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    const body = route.request().postDataJSON() as Record<string, unknown>
    sent.push(body)
    return json(route, { ...def, ...body })
  }).then(() => sent)
}

test('card field editor: Currency with 0 or 2 places and Percent preview, and Save sends the preset', async ({ page }) => {
  await openBoard(page)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
  const sent = await capturePatch(page, 'custom-fields', deal)
  await page.keyboard.press('Control+,')
  await page.getByRole('tab', { name: /^Card fields/ }).click()
  await page.getByRole('button', { name: `Edit ${deal.name}` }).click()

  const preset = page.getByRole('group', { name: 'Preset' })
  await expect(preset.getByRole('radio', { name: 'Number' })).toBeChecked()
  await preset.getByText('Percent', { exact: true }).click()
  await expect(page.getByText('Preview: 12.5 shows as 12.5%')).toBeVisible()

  await preset.getByText('Currency (USD)', { exact: true }).click()
  const amounts = page.getByRole('group', { name: 'Amounts' })
  await amounts.getByText('Whole dollars', { exact: true }).click()
  // 1234.5 at 0 places rounds half away from zero.
  await expect(page.getByText('Preview: $1,235')).toBeVisible()
  await amounts.getByText('Dollars and cents', { exact: true }).click()
  await expect(page.getByText('Preview: $1,234.50')).toBeVisible()

  await page.getByRole('button', { name: 'Save field' }).click()
  await expect.poll(() => sent.at(-1)).toMatchObject({
    number_style: 'currency', number_prefix: '$', number_suffix: '', number_decimals: 2,
  })
})

test('swimlane field editor offers the same presets and sends Percent as a % suffix', async ({ page }) => {
  await openBoard(page)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
  const sent = await capturePatch(page, 'swimlane-custom-fields', quota)
  await page.keyboard.press('Control+,')
  await page.getByRole('tab', { name: /^Swimlane fields/ }).click()
  await page.getByRole('button', { name: `Edit ${quota.name}` }).click()

  const preset = page.getByRole('group', { name: 'Preset' })
  for (const name of ['Number', 'Percent', 'Currency (USD)']) await expect(preset.getByRole('radio', { name })).toBeAttached()
  await preset.getByText('Percent', { exact: true }).click()
  await expect(page.getByText('Preview: 12.5 shows as 12.5%')).toBeVisible()
  await page.getByRole('button', { name: 'Save field' }).click()
  await expect.poll(() => sent.at(-1)).toMatchObject({ number_style: 'percent', number_prefix: '', number_suffix: '%' })
})

test('a legacy %-suffix field renders as before and opens as Number with its suffix', async ({ page }) => {
  await openBoard(page)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
  // Stored "25", shown 25% on the card face: no rescale, no preset needed.
  await expect(page.getByText('25%').first()).toBeVisible()
  await page.keyboard.press('Control+,')
  await page.getByRole('tab', { name: /^Card fields/ }).click()
  await page.getByRole('button', { name: `Edit ${legacyRate.name}` }).click()
  await expect(page.getByRole('group', { name: 'Preset' }).getByRole('radio', { name: 'Number' })).toBeChecked()
  await expect(page.getByLabel('Suffix')).toHaveValue('%')
})

test('a Summary widget shows a float-noisy server sum exactly', async ({ page }) => {
  const money = { ...deal, number_prefix: '$', number_decimals: 2, number_style: 'currency' }
  const widget = {
    id: 7, uid: 'cv7', position: 0, label: 'Pipeline', aggregate: 'sum', field: money.id, card_scope: 'all', scope_label: null,
    scope_column_ids: [], filter_mode: 'follow', placement: 'summary', group_by: 'column', group_field: null, show_on_share_link: false,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  }
  // Each group is what JSON can carry for an exact decimal; the widget's Total adds them in the browser.
  const result = {
    id: widget.id, uid: widget.uid, shown_only: false, group_by: 'column', lanes: [],
    groups: [
      { kind: 'column', id: COLUMN_TODO.id, choice: null, value: 0.1, cards: 1, without_number: 0 },
      { kind: 'column', id: COLUMN_DONE.id, choice: null, value: 0.2, cards: 1, without_number: 0 },
    ],
  }
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/summary/`, (route) => json(route, {
    swimlanes: [{ id: SWIMLANE.id, name: SWIMLANE.name, color: '#6B7280', total_cards: 2, stage_distribution: {}, velocity_7d: 0, velocity_30d: 0, active_cards: 2, done_30d: 0, avg_cycle_days: null, blocked_cards: 0 }],
    extension_panels: [],
  }))
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/results/`), (route) =>
    json(route, new URL(route.request().url()).searchParams.get('placement') === 'summary' ? [result] : []))
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/(\\?.*)?$`), (route) => json(route, [widget]))
  await openBoard(page, { custom_field_definitions: [money] }, '?view=summary')

  const table = page.locator(`[data-summary-widget="${widget.id}"]`)
  await expect(table.getByText('$0.10')).toBeVisible({ timeout: 10_000 })
  await expect(table.getByText('$0.20')).toBeVisible()
  // 0.1 + 0.2 in binary floats is 0.30000000000000004; the Total row must read $0.30.
  await expect(table.getByRole('row', { name: /^Total\b/ })).toContainText('$0.30')
  await expect(table).not.toContainText('0.3000')
})
