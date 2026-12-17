import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE, CARD } from './fixtures/board'

// #2883 — in search mode a Filter panel hit row (mark, scope tag, label, field-type badge, value)
// must stay inside the panel at 320px even with a long unbroken field name.
// This spec MEASURES that the rows stay inside the panel at 320, 390 and 768px; it does not guard the wrap.
// The wrap itself is pinned by WRAPPED_CLASSES in src/test/truncatedNames2747.test.ts.
const LONG = 'Extraordinarily-long-unbroken-field-name-for-a-phone'
const TIER = {
  id: 61, uid: 'sfuid000061', name: LONG, field_type: 'dropdown', choices: ['gold-standard-tier-value', 'silver'], position: 0,
  show_on_row: false, is_admin_only: false, is_required: false, help_text: '', band_visibility: 'hidden',
  number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}

for (const width of [320, 390, 768]) {
  test(`Filter panel search rows measured inside the panel at ${width}px (#2883)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    const board = {
      ...BOARD_FULL,
      swimlane_custom_field_definitions: [TIER],
      swimlanes: [{ ...SWIMLANE, custom_field_values: [{ field_definition: TIER.id, value: 'gold-standard-tier-value' }] }],
    }
    await routeAuth(page)
    await routeBoard(page, board as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.getByRole('button', { name: /^Filters/ }).click()
    const panel = page.getByRole('dialog', { name: 'Filters' })
    await panel.getByRole('textbox', { name: 'Search fields and values to filter' }).fill('gold')
    const hit = panel.getByRole('button', { name: /gold-standard-tier-value/ }).first()
    await expect(hit).toBeVisible()
    const box = await panel.boundingBox()
    const hitBox = await hit.boundingBox()
    expect(hitBox!.x).toBeGreaterThanOrEqual(box!.x - 1)
    expect(hitBox!.x + hitBox!.width).toBeLessThanOrEqual(box!.x + box!.width + 1)
    const overflow = await hit.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBeLessThanOrEqual(1)
  })
}
