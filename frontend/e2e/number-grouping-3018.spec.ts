import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'

// #3018 — live thousands separators while typing, with the caret held in place
// (jsdom cannot prove a real browser keeps it), paste normalization, and the
// plain number string on the wire. Covers the card field editor, the swimlane
// field editor, the filter box and its chip, and the exact swimlane rollup (#3016).

const base = {
  choices: [], show_on_card: true, show_on_row: false, is_admin_only: false, is_required: false, help_text: '',
  choice_colors: {}, threshold_direction: '', threshold_warn: null, threshold_alert: null,
  threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
}
const money = { number_prefix: '$', number_suffix: '', number_decimals: null, number_style: 'currency' }
const deal = { ...base, ...money, id: 920, uid: 'cfuid0000920', name: 'Deal value', field_type: 'number', position: 0 }
const quota = { ...base, ...money, id: 930, uid: 'sfuid0000930', name: 'Quota', field_type: 'number', position: 0 }

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

async function openBoard(page: import('@playwright/test').Page, extra: Record<string, unknown> = {}) {
  const board = {
    ...BOARD_FULL,
    cards: [{ ...CARD, custom_field_values: [] }],
    custom_field_definitions: [deal],
    swimlane_custom_field_definitions: [quota],
    swimlanes: [{ ...SWIMLANE, custom_field_values: [] }],
    ...extra,
  }
  await routeAuth(page)
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
}

test('card field editor groups while typing, keeps the caret and saves the plain number', async ({ page }) => {
  const saved: unknown[] = []
  await openBoard(page)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/`, (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    saved.push(route.request().postDataJSON().custom_field_values?.[0]?.value)
    return route.fulfill(json({ ...CARD, custom_field_values: [{ field_definition: deal.id, value: saved.at(-1) }] }))
  })
  await page.getByText(CARD.title).first().click()
  await page.getByRole('button', { name: /^Custom fields/ }).click()
  const box = page.getByRole('textbox', { name: 'Deal value ($)' })
  await box.pressSequentially('1234567')
  await expect(box).toHaveValue('1,234,567')
  // Caret after the first digit, then type one: it lands there and stays there.
  await box.evaluate((el) => (el as HTMLInputElement).setSelectionRange(1, 1))
  await box.pressSequentially('90')
  await expect(box).toHaveValue('190,234,567')
  await expect.poll(() => saved.at(-1)).toBe('190234567')
})

test('swimlane field editor normalizes a pasted amount', async ({ page }) => {
  await openBoard(page)
  await page.getByRole('button', { name: /^Actions for swimlane/ }).click({ force: true })
  await page.getByRole('menuitem', { name: 'Edit swimlane…' }).click()
  const box = page.getByRole('textbox', { name: 'Quota ($)' })
  await box.evaluate((el) => {
    const data = new DataTransfer()
    data.setData('text', '$1,234.50')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await expect(box).toHaveValue('1,234.50')
})

test('filter box groups, and its chip and the swimlane rollup show the same format', async ({ page }) => {
  const card = (id: number, value: string) => ({ ...CARD, id, title: `Deal ${id}`, custom_field_values: [{ field_definition: deal.id, value }] })
  await openBoard(page, {
    cards: [{ ...CARD, custom_field_values: [{ field_definition: deal.id, value: '1000.1' }] }, card(9001, '0.2')],
    swimlane_rollup_field: deal.id,
  })
  // #3016: an exact sum, grouped, never 1000.3000000000001.
  await expect(page.getByText('$1,000.3 open')).toBeVisible()
  await page.getByRole('button', { name: /^Filters/ }).click()
  const panel = page.getByRole('dialog', { name: 'Filters' })
  await panel.getByRole('textbox', { name: 'Search fields and values to filter' }).fill('Deal value')
  await panel.getByRole('button', { name: /Deal value/ }).first().click()
  const box = panel.getByRole('textbox', { name: 'Deal value', exact: true })
  await box.pressSequentially('1234')
  await expect(box).toHaveValue('1,234')
  // Picking an Advanced result clears the search (#3199), so one Escape closes the editor and the panel row shows
  // the grouped value; a second would close the panel, whose chip sits in the hidden filter bar.
  await page.keyboard.press('Escape')
  await expect(page.getByText('$1,234', { exact: false }).first()).toBeVisible()
})

test('the computed-value band shows 0.1 + 0.2 as 0.3', async ({ page }) => {
  const points = { ...deal, number_prefix: '', number_style: 'plain' }
  const total = {
    id: 1, uid: 'cv1', position: 0, label: 'Total', aggregate: 'sum', field: deal.id, card_scope: 'all', scope_label: null,
    scope_column_ids: [], filter_mode: 'follow', placement: 'swimlane', show_on_share_link: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  }
  // The server does the sum. The mock sends the binary-float form of 0.1 + 0.2, so the band itself must read 0.3.
  const results = [{ id: total.id, uid: total.uid, shown_only: false, lanes: [{ swimlane_id: SWIMLANE.id, value: 0.1 + 0.2, cards: 2, without_number: 0 }] }]
  const card = (id: number, value: string) => ({ ...CARD, id, title: `Deal ${id}`, custom_field_values: [{ field_definition: deal.id, value }] })
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/results/`), (route) => route.fulfill(json(results)))
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/(\\?.*)?$`), (route) => route.fulfill(json([total])))
  await openBoard(page, {
    custom_field_definitions: [points],
    cards: [{ ...CARD, custom_field_values: [{ field_definition: deal.id, value: '0.1' }] }, card(9001, '0.2')],
  })
  await expect(page.getByTestId('swimlane-value-number')).toHaveText('0.3')
})
