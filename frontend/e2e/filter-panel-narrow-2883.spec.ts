import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE, CARD } from './fixtures/board'

// #2883 — in search mode a Filter panel hit row (mark, scope tag, label, field-type badge, value)
// must stay inside the panel at 320px even with a long unbroken field name.
// This spec MEASURES, at 320, 390 and 768px, every button under "Filterable fields", "Matching values" and the
// lane-field hits for a search that matches a card field NAME, a lane field NAME and a value: no button leaves the
// panel and no descendant clips its text (scrollWidth > clientWidth). It does not guard the wrap itself: the class
// strings are pinned by WRAPPED_CLASSES in src/test/truncatedNames2747.test.ts.
const LONG = 'Extraordinarily-long-unbroken-field-name-for-a-phone'
const CARD_FIELD = {
  id: 62, uid: 'cfuid000062', name: `gold-${LONG}`, field_type: 'dropdown', choices: ['gold-standard-card-value', 'silver'], position: 0,
  show_on_card: false, show_on_row: false, is_admin_only: false, is_required: false, help_text: '', band_visibility: 'hidden',
  number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}
const LANE_FIELD = {
  id: 61, uid: 'sfuid000061', name: `gold-lane-${LONG}`, field_type: 'dropdown', choices: ['gold-standard-tier-value', 'silver'], position: 0,
  show_on_row: false, is_admin_only: false, is_required: false, help_text: '', band_visibility: 'hidden',
  number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}

for (const width of [320, 390, 768]) {
  test(`Filter panel search rows measured inside the panel at ${width}px (#2883)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    const board = {
      ...BOARD_FULL,
      custom_field_definitions: [CARD_FIELD],
      swimlane_custom_field_definitions: [LANE_FIELD],
      swimlanes: [{ ...SWIMLANE, custom_field_values: [{ field_definition: LANE_FIELD.id, value: 'gold-standard-tier-value' }] }],
    }
    await routeAuth(page)
    await routeBoard(page, board as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.getByRole('button', { name: /^Filters/ }).click()
    const panel = page.getByRole('dialog', { name: 'Filters' })
    await panel.getByRole('textbox', { name: 'Search fields and values to filter' }).fill('gold')
    const box = (await panel.boundingBox())!
    const buttons = panel.getByRole('button').filter({ hasText: /gold/i })
    await expect(buttons.first()).toBeVisible()
    // The search row, the lane-field hit and the value hit must all be present, or this proves nothing.
    await expect(panel.getByRole('button', { name: new RegExp(`gold-${LONG}`) }).first()).toBeVisible()
    await expect(panel.getByRole('button', { name: new RegExp(`gold-lane-${LONG}`) }).first()).toBeVisible()
    await expect(panel.getByRole('button', { name: /gold-standard-tier-value/ }).first()).toBeVisible()
    const n = await buttons.count()
    expect(n).toBeGreaterThanOrEqual(3)
    for (let i = 0; i < n; i++) {
      const b = buttons.nth(i)
      const hitBox = (await b.boundingBox())!
      expect(hitBox.x).toBeGreaterThanOrEqual(box.x - 1)
      expect(hitBox.x + hitBox.width).toBeLessThanOrEqual(box.x + box.width + 1)
      const clipped = await b.evaluate((el) => [el, ...Array.from(el.querySelectorAll('*'))]
        // Inline elements report clientWidth 0, and `sr-only` text is a 1px box by design: neither is measured.
        .filter((e) => e.clientWidth > 0 && !e.classList.contains('sr-only') && e.scrollWidth - e.clientWidth > 1).map((e) => `${e.tagName}.${(e as HTMLElement).className} ${e.clientWidth}/${e.scrollWidth}`))
      expect(clipped, `button ${i} clips text`).toEqual([])
    }
  })
}
