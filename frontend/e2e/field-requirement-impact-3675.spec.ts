import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #3675: removing a choice a column's entry requirement needs asks before it saves, and deleting
// the field names the column. The API half is backend/boards/tests/test_field_change_requirements_3675.py.

const field = {
  id: 7, uid: 'cfuid0000007', name: 'Regions', field_type: 'multi_select', choices: ['EMEA', 'AMER', 'APAC'],
  position: 0, show_on_card: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
  number_decimals: null, number_style: 'plain', choice_colors: {}, threshold_direction: '', threshold_warn: null,
  threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
  has_values: true, is_dimension: false, choice_resolutions: {}, field_set: null,
}
const name = 'Proposal and commercial review with the customer'
const board = {
  ...BOARD_FULL,
  custom_field_definitions: [field],
  columns: BOARD_FULL.columns.map((c, i) => (i === 1 ? {
    ...c, name, entry_enforcement: 'hard',
    entry_requirements: [{ uid: 'r1', field_uid: field.uid, field_set_uid: null, operator: 'min_count', operand: '3', position: 0 }],
  } : c)),
} as unknown as typeof BOARD_FULL

for (const width of [1600, 320]) {
  test(`a field a column requires warns before a save or delete at ${width}px (#3675)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    let sent: Record<string, unknown> | null = null
    await routeAuth(page)
    await routeBoard(page, board)
    await page.route('**/custom-fields/7/', (route) => {
      if (route.request().method() !== 'PATCH') return route.fulfill({ json: field })
      sent = route.request().postDataJSON()
      return route.fulfill({ json: { ...field, choices: sent?.choices, entry_requirement_warnings: [] } })
    })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Control+,')
    const dialog = page.getByRole('dialog', { name: 'Board settings' })
    if (width < 640) {
      await dialog.getByRole('combobox', { name: 'Section' }).click()
      await page.getByRole('listbox', { name: 'Section' }).getByRole('option', { name: /^Card fields/ }).click()
    } else {
      await dialog.getByRole('tab', { name: /^Card fields/ }).click()
    }
    await page.getByTitle('Edit Regions').click()

    await page.getByRole('button', { name: 'Delete field' }).click()
    const del = page.getByRole('dialog', { name: 'Delete field?' })
    await expect(del.getByText(`the entry requirement that uses it on ${name}.`)).toBeVisible()
    // A landscape phone (568x320): the dialog fits, the buttons stay on screen and the text scrolls.
    await page.setViewportSize({ width: 568, height: 320 })
    const fit = (await del.boundingBox())!
    expect(fit.y).toBeGreaterThanOrEqual(0)
    expect(fit.y + fit.height).toBeLessThanOrEqual(320)
    await expect(del.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 })
    await expect(del.getByRole('button', { name: 'Delete', exact: true })).toBeInViewport({ ratio: 1 })
    expect(await del.getByTestId('delete-field-body').evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await page.setViewportSize({ width, height: 900 })
    await del.getByRole('button', { name: 'Cancel' }).click()

    await page.getByRole('button', { name: 'Remove choice APAC' }).click()
    await page.getByRole('button', { name: 'Save field' }).click()
    const confirm = page.getByRole('group', { name: 'Save field' })
    await expect(confirm.getByText(`${name} (needs at least 3 choices, and the field will have 2)`)).toBeVisible()
    const box = await confirm.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(width)
    // Escape closes the confirm only, and nothing was sent.
    await page.keyboard.press('Escape')
    await expect(confirm).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Save field' })).toBeFocused()
    expect(sent).toBeNull()

    await page.getByRole('button', { name: 'Save field' }).click()
    await confirm.getByRole('button', { name: 'Save field' }).click()
    await expect.poll(() => sent).toMatchObject({ choices: ['EMEA', 'AMER'] })
  })
}
