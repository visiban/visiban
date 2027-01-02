import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #3489: renaming a dimension's choice from Board Settings → Card fields shows how many cards
// hold the old name and carries them in the same save. What the server does with the map is
// covered by backend/boards/tests/test_choice_renames_3489.py.

const field = {
  id: 7, uid: 'cfuid0000007', name: 'Security review', field_type: 'dropdown', choices: ['Pending', 'Approved'],
  position: 0, show_on_card: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
  number_decimals: null, number_style: 'plain', choice_colors: {}, threshold_direction: '', threshold_warn: null,
  threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
  has_values: true, is_dimension: true, choice_resolutions: { Approved: 'satisfied' }, field_set: null,
}
const board = { ...BOARD_FULL, custom_field_definitions: [field] } as unknown as typeof BOARD_FULL

for (const width of [1600, 390, 320]) {
  test(`rename a choice in use and update its cards at ${width}px (#3489)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    let sent: Record<string, unknown> | null = null
    await routeAuth(page)
    await routeBoard(page, board)
    await page.route('**/custom-fields/7/', (route) => {
      if (route.request().method() !== 'PATCH') return route.fulfill({ json: field })
      sent = route.request().postDataJSON()
      return route.fulfill({ json: { ...field, choices: sent?.choices, choice_resolutions: sent?.choice_resolutions } })
    })
    await page.route('**/custom-fields/7/choice-usage/', (route) => route.fulfill({
      json: { choices: [
        { choice: 'Pending', cards: 0, archived_cards: 0 }, { choice: 'Approved', cards: 12, archived_cards: 3 },
      ] },
    }))
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Control+,')
    const dialog = page.getByRole('dialog', { name: 'Board settings' })
    if (width < 640) {
      // On a phone the tab list is the Section picker.
      await dialog.getByRole('combobox', { name: 'Section' }).click()
      await page.getByRole('listbox', { name: 'Section' }).getByRole('option', { name: /^Card fields/ }).click()
    } else {
      await dialog.getByRole('tab', { name: /^Card fields/ }).click()
    }
    await page.getByTitle('Edit Security review').click()

    const newName = 'Signed off by the security and compliance lead'
    await page.getByRole('button', { name: 'Remove choice Approved' }).locator('xpath=..').getByRole('textbox').fill(newName)
    const line = page.getByText(`Approved → ${newName}: 12 cards and 3 archived cards`)
    await expect(line).toBeVisible()
    const update = page.getByRole('checkbox', { name: 'Update these cards to the new name' })
    await expect(update).toBeChecked()
    // The long name wraps inside the editor rather than running past the screen edge.
    const box = await line.boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(width)
    // The label is the target; 44px on a phone, like every control in Board settings (#2404).
    const target = await page.locator('label', { has: update }).boundingBox()
    expect(target!.height).toBeGreaterThanOrEqual(width < 640 ? 44 : 24)
    await update.scrollIntoViewIfNeeded()
    await update.uncheck()
    await expect(page.getByText(/will read as open until their value is updated/)).toBeVisible()
    await update.check()
    await page.getByRole('button', { name: 'Save field' }).click()

    await expect.poll(() => sent).toMatchObject({
      choices: ['Pending', newName], choice_renames: { Approved: newName }, choice_resolutions: { [newName]: 'satisfied' },
    })
  })
}
