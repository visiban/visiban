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

    // #2940: the Band field is inline on the one-line band; Details and Hidden are behind Details.
    await expect(page.getByTestId('swimlane-band').getByTestId('swimlane-band-fields').getByText('Ada')).toBeVisible()
    await expect(page.getByText('B-42')).toHaveCount(0)

    await page.getByRole('button', { name: /^Show details for General/ }).click()
    await expect(page.getByTestId('swimlane-details').getByText('EMEA')).toBeVisible()
    await expect(page.getByTestId('swimlane-details').getByText('Ada')).toHaveCount(0)
    const hidden = page.getByRole('region', { name: 'Hidden on band' })
    await expect(hidden).toBeVisible()
    await expect(hidden.getByText('Budget code')).toBeVisible()
    await expect(hidden.getByText('B-42')).toBeVisible()
  })
}

// #2940 — a short lane name reads in full on the band, with or without Band fields, for the admin's
// rename button and the member's plain name. The `swimlane-name` span's `p-0.5 -m-0.5` (focus ring room)
// once met `max-w-full` inside the tooltip wrapper, which is only as wide as the text: the span's border
// box was capped at the text width and its content came out 4px short, so "North America" read "North Ame…".
for (const role of ['admin', 'member'] as const) {
  for (const withBand of [true, false]) {
    test(`a short lane name is not truncated for a ${role}, ${withBand ? 'with' : 'without'} Band fields (#2940)`, async ({ page }) => {
      const board = {
        ...BOARD_FULL,
        current_user_role: role,
        lane_details_cap: 6,
        swimlane_custom_field_definitions: withBand ? [def(91, 'Regional VP', 0, 'band')] : [],
        swimlanes: [{ ...SWIMLANE, name: 'North America', custom_field_values: withBand ? [{ field_definition: 91, value: 'Avery Brooks' }] : [] }],
      }
      await page.setViewportSize({ width: 1440, height: 900 })
      await routeAuth(page)
      await routeBoard(page, board as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })

      const band = page.getByTestId('swimlane-band')
      if (withBand) await expect(band.getByTestId('swimlane-band-fields')).toContainText('Avery Brooks')
      const name = band.getByTestId('swimlane-name')
      // The element that truncates: the rename button for an admin, the name span for everyone else.
      const clipper = role === 'admin' ? name.getByRole('button', { name: /North America/ }) : name
      const { scroll, client } = await clipper.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
      expect(scroll).toBeLessThanOrEqual(client)
      expect(Math.round((await band.boundingBox())!.height)).toBe(38)
    })
  }
}

// #2940 — the band stays one fixed-height line however long the lane name and the Band values are: the
// Band fields sit inline and truncate inside the band, and a field past the fit is first in Details.
test('a long lane name and long Band values keep the band one 38px line; overflow fields are first in Details (#2940)', async ({ page }) => {
  const names = ['Primary account owner', 'Sales operating region', 'Third band field']
  const values = ['Alexandra Lovelace ' + 'x'.repeat(120), 'Europe and Africa', 'Overflow value']
  const board = {
    ...BOARD_FULL,
    current_user_role: 'admin',
    lane_details_cap: 6,
    enforce_wip_limits: true,
    swimlane_custom_field_definitions: names.map((name, i) => def(81 + i, name, i, 'band')),
    swimlanes: [{
      ...SWIMLANE,
      // Wider than the whole 1280px band on its own, so the name must truncate.
      name: 'Northern Hemisphere Strategic Enterprise Accounts and Partnerships' + ', Channel Resellers and Alliances'.repeat(6),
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
  // 1280px fits two Band fields; the third is not on the band.
  const fields = band.getByTestId('swimlane-band-fields')
  await expect(fields).toContainText('Europe and Africa')
  await expect(fields).not.toContainText('Overflow value')
  const box = (await fields.boundingBox())!
  const bandBox = (await band.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(bandBox.x + bandBox.width)
  // The fields group gave up its free space first and sits at its min-w-24 floor; only then does the name shrink.
  expect(Math.round(box.width)).toBe(96)
  // The long name still truncates (#2926), and focusing it shows the full name in the tooltip.
  const renameButton = band.getByTestId('swimlane-name').getByRole('button', { name: /Northern Hemisphere/ })
  const { scroll, client } = await renameButton.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
  expect(scroll).toBeGreaterThan(client)
  await renameButton.focus()
  await expect(band.getByTestId('swimlane-name-tooltip')).toHaveText(board.swimlanes[0].name)
  await band.getByTestId('swimlane-fields-toggle').click()
  await expect(page.getByTestId('swimlane-details')).toContainText('Overflow value')
  await expect(page.getByTestId('swimlane-details')).not.toContainText('Europe and Africa')
  expect(Math.round((await band.boundingBox())!.height)).toBe(38)
})

// #3078 — the Band fields follow the lane menu. Focus, Copy link and the menu are invisible at rest but
// keep their space (#2353), so there is a gap after the name; hovering reveals them and nothing moves.
test('Band fields follow the reserved lane controls and do not shift on hover (#3078)', async ({ page }) => {
  const board = {
    ...BOARD_FULL,
    current_user_role: 'admin',
    swimlane_custom_field_definitions: [def(95, 'Regional VP', 0, 'band')],
    swimlanes: [{ ...SWIMLANE, custom_field_values: [{ field_definition: 95, value: 'Avery Brooks' }] }],
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await routeAuth(page)
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })

  const band = page.getByTestId('swimlane-band')
  const fields = band.getByTestId('swimlane-band-fields')
  const menu = band.getByRole('button', { name: /^Actions for swimlane/ })
  const copy = band.getByTestId('lane-copy-link')
  await expect(copy).toHaveCSS('opacity', '0')
  const before = (await fields.boundingBox())!.x
  const menuBox = (await menu.boundingBox())!
  // One 12px band gap (less the group's -0.5 ring inset) after the menu, not a fixed column.
  expect(before - (menuBox.x + menuBox.width)).toBeLessThanOrEqual(16)
  await band.hover()
  await expect(copy).toHaveCSS('opacity', '1')
  expect((await fields.boundingBox())!.x).toBe(before)
})
