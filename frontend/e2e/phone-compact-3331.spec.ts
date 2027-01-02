import AxeBuilder from '@axe-core/playwright'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { measureCompact } from './rowGeometry'
import { BOARD_FULL, BOARD_USER, CARD_BUSY } from './fixtures/board'

// #3331: the phone board honors the Compact card layout: one card across, 46 px rows, everything inside the card.
const DEAL = {
  ...CARD_BUSY,
  title: 'Mumbai logistics renewal and expansion for the western region',
  due_date: '2020-01-01',
  assignee: BOARD_USER,
  blocker_count: 0, is_blocked: false, blocked_at: null,
  labels: [{ id: 901, uid: 'lbl0000901', name: 'Enterprise', color: '#3366ff' }, { id: 902, uid: 'lbl0000902', name: 'Renewal', color: '#22aa55' }],
  custom_field_values: [{ field_definition: 950, value: '120000' }, { field_definition: 951, value: 'Commit' }],
}
const FIELD_BASE = {
  uid: 'cfuid0000950', position: 0, choices: [] as string[], show_on_card: true, is_required: false, help_text: '', number_decimals: null,
  choice_colors: {}, threshold_direction: '', threshold_warn: null, threshold_alert: null, number_prefix: '', number_suffix: '',
  threshold_warn_days: null, threshold_alert_days: null, created_at: '2026-01-01T00:00:00Z', number_style: 'plain',
}
const FIELDS = [
  { ...FIELD_BASE, id: 950, name: 'Deal value', field_type: 'number', number_prefix: '$' },
  { ...FIELD_BASE, id: 951, uid: 'cfuid0000951', position: 1, name: 'Forecast', field_type: 'dropdown', choices: ['Commit', 'Best case'] },
]

for (const width of [390, 320]) {
  test.describe(`phone ${width} px, touch`, () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width, height: 800 } })

    test(`Compact rows: one across, at least 46 px, one line, inside the card, axe-clean`, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('user:prefs:card-layout', 'compact'))
      await routeAuth(page)
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/needs-reassignment/`, (route) =>
        route.fulfill({ json: { board: BOARD_FULL.id, count: 1, cards: [{ card_id: DEAL.id, reason: 'no_access' }] } }))
      // Sub-columns drawn as one list add a gate-progress line on the full faces; Compact must stay one line.
      const columns = [{ ...BOARD_FULL.columns[0], sub_columns: [{ id: 1, uid: 'sub000001', name: 'Doing', position: 0 }, { id: 2, uid: 'sub000002', name: 'Ready', position: 1 }] }, ...BOARD_FULL.columns.slice(1)]
      await routeBoard(page, { ...BOARD_FULL, columns, cards: [DEAL], custom_field_definitions: FIELDS } as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      const card = page.locator(`[data-card-id="${DEAL.id}"]`)
      const row = card.getByTestId('card-compact-row')
      await expect(row).toBeVisible({ timeout: 10_000 })
      await expect(card.getByTestId('card-gate-progress')).toHaveCount(0)
      const res = await row.evaluate(measureCompact, 0)
      expect(res.issues).toEqual([])
      expect(res.shown).toEqual(expect.arrayContaining(['card-compact-signal-glyph', 'card-compact-title', 'card-owner']))
      expect(res.shown.some((id) => id === 'card-needs-reassignment' || id === 'card-reassign-short-form')).toBe(true)
      expect(res.cardHeight).toBeGreaterThanOrEqual(46)
      // One line: the card is one row tall, not a stacked face (no second line of chips or gate progress).
      expect(res.cardHeight).toBeLessThan(64)
      const box = await card.boundingBox()
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      await page.screenshot({ path: test.info().outputPath(`phone-compact-3331-${width}.png`) })
      const results = await new AxeBuilder({ page }).include('[data-card-id]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      expect(results.violations.map((v) => v.id)).toEqual([])
    })

    test('Expanded is unchanged on a phone', async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('user:prefs:card-layout', 'expanded'))
      await routeAuth(page)
      await routeBoard(page, { ...BOARD_FULL, cards: [DEAL], custom_field_definitions: FIELDS } as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await expect(page.locator(`[data-card-id="${DEAL.id}"]`)).toBeVisible({ timeout: 10_000 })
      await expect(page.getByTestId('card-compact-row')).toHaveCount(0)
    })
  })
}
