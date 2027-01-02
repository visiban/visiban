import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// #2217 — threshold marks on swimlane fields at phone width: the band value and the one behind
// "Show N more" carry the chevron and the words, a tap shows the words, and nothing overflows.
// Vitest covers the evaluation rules; this pins the real-browser layout and touch.
test.describe('Threshold marks on swimlane fields (#2217)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  const field = (id: number, name: string, band_visibility: string) => ({
    id, uid: `sfuid0002217${id}`, name, field_type: 'number', choices: [], position: id, show_on_row: false,
    is_admin_only: false, is_required: false, help_text: '', number_prefix: '$', number_suffix: '', number_decimals: null,
    number_style: 'plain', choice_colors: {}, band_visibility,
    threshold_direction: 'above', threshold_warn: 5000, threshold_alert: 6000, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null,
    created_at: '2026-01-01T00:00:00Z',
  })

  test('the phone band and its details mark a crossed value, and a tap shows the words', async ({ page }) => {
    const lane = {
      ...BOARD_FULL.swimlanes[0],
      custom_field_values: [{ field_definition: 1, value: '6500' }, { field_definition: 2, value: '5200' }, { field_definition: 3, value: '10' }],
    }
    const defs = [field(1, 'Spend', 'band'), field(2, 'Forecast', 'details'), field(3, 'Hours', 'band')]
    await routeAuth(page)
    await routeBoard(page, { ...BOARD_FULL, swimlanes: [lane], swimlane_custom_field_definitions: defs } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)

    const band = page.getByTestId('phone-lane-band')
    const marked = band.locator('[data-threshold-level="alert"]')
    await expect(marked).toHaveText('$6,500', { timeout: 10_000 })
    // Hours has not crossed anything, so it is the control: one mark on the closed band.
    await expect(band.locator('svg[data-threshold-mark]')).toHaveCount(1)
    await marked.tap()
    await expect(page.getByRole('tooltip')).toHaveText('Spend: $6,500 (Alert: at or above $6,000)')

    await band.getByRole('button', { name: /Show 1 more/ }).tap()
    const forecast = page.getByTestId('swimlane-lane-details').locator('[data-threshold-level="warn"]')
    await expect(forecast).toHaveText('$5,200')
    const box = (await band.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    for (const value of [marked, forecast]) {
      expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth || getComputedStyle(el).display === 'inline')).toBe(true)
      const v = (await value.boundingBox())!
      expect(v.x + v.width).toBeLessThanOrEqual(box.x + box.width)
    }
  })
})
