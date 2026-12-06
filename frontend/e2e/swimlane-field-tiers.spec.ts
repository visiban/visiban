import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'

// #2439 — a lane field set to Hidden sits under "Hidden on band" in the lane details,
// for a non-admin as well as an admin.
const def = (id: number, name: string, position: number, band_visibility: string) => ({
  id, uid: `sfuid0000${id}`, name, field_type: 'text', choices: [], position,
  show_on_row: false, is_admin_only: false, is_required: false, help_text: '', band_visibility,
  number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
})

for (const role of ['admin', 'member'] as const) {
  test(`a Hidden lane field is listed under Hidden on band for a ${role} (#2439)`, async ({ page }) => {
    const board = {
      ...BOARD_FULL,
      current_user_role: role,
      lane_details_cap: 6,
      swimlane_custom_field_definitions: [def(71, 'Owner', 0, 'band'), def(72, 'Region', 1, 'details'), def(73, 'Budget code', 2, 'hidden')],
      swimlanes: [{ ...SWIMLANE, custom_field_values: [
        { field_definition: 71, value: 'Ada' }, { field_definition: 72, value: 'EMEA' }, { field_definition: 73, value: 'B-42' },
      ] }],
    }
    await routeAuth(page)
    await routeBoard(page, board as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })

    // #2926: the band is one line; every lane field, Band tier included, is behind Details.
    await expect(page.getByText('Ada')).toHaveCount(0)
    await expect(page.getByText('B-42')).toHaveCount(0)

    await page.getByRole('button', { name: /^Show details for General/ }).click()
    await expect(page.getByTestId('swimlane-details').getByText('Ada')).toBeVisible()
    const hidden = page.getByRole('region', { name: 'Hidden on band' })
    await expect(hidden).toBeVisible()
    await expect(hidden.getByText('Budget code')).toBeVisible()
    await expect(hidden.getByText('B-42')).toBeVisible()
  })
}

// #2926 — the band is one fixed-height line however long the lane name and however many Band fields
// it has (this replaces the #2663 band-slot and wrapping checks); Details shows the fields in full.
test('a long lane name keeps the band one 38px line; Details shows the Band fields in full (#2926)', async ({ page }) => {
  const names = ['Primary account owner', 'Sales operating region']
  const values = ['Alexandra Lovelace', 'Europe and Africa']
  const board = {
    ...BOARD_FULL,
    current_user_role: 'admin',
    lane_details_cap: 6,
    enforce_wip_limits: true,
    swimlane_custom_field_definitions: names.map((name, i) => def(81 + i, name, i, 'band')),
    swimlanes: [{
      ...SWIMLANE,
      name: 'Northern Hemisphere Strategic Enterprise Accounts and Partnerships',
      health_status: 'at_risk', effective_health_status: 'at_risk', wip_limit: 1,
      custom_field_values: values.map((value, i) => ({ field_definition: 81 + i, value })),
    }],
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await routeAuth(page)
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })

  const band = page.getByTestId('swimlane-band')
  expect(Math.round((await band.boundingBox())!.height)).toBe(38)
  await expect(band.getByTestId('swimlane-band-stats')).toBeAttached()
  await band.getByTestId('swimlane-fields-toggle').click()
  const details = page.getByTestId('swimlane-details')
  for (const text of [...names, ...values]) {
    const el = details.getByText(text, { exact: true })
    await expect(el).toBeVisible()
    expect(await el.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  }
})
