import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE, USER } from './fixtures/board'

// #2219 — a "Low or high" band and a fixed-date threshold, set up in Board settings and then drawn on the
// board, on a desktop and on a 320px touch screen. Vitest covers the evaluation and every error row; this pins
// the real-browser wiring, the native date input, and the layout.

const OFF = {
  threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null,
  threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null,
  threshold_warn_date: null, threshold_alert_date: null,
}
const base = {
  choices: [], is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain',
  choice_colors: {}, ...OFF, created_at: '2026-01-01T00:00:00Z',
}
const margin = { ...base, id: 960, uid: 'cfuid0000960', name: 'Margin', field_type: 'number', position: 0, show_on_card: true }
const renewal = { ...base, id: 970, uid: 'sfuid0000970', name: 'Renewal', field_type: 'date', position: 0, show_on_row: true, is_admin_only: false, band_visibility: 'band' }

async function openBoard(page: Page) {
  const sent: Record<string, unknown>[] = []
  for (const [part, def] of [['custom-fields', margin], ['swimlane-custom-fields', renewal]] as const) {
    await page.route(`**/boards/*/${part}/${def.id}/`, (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      const body = route.request().postDataJSON() as Record<string, unknown>
      sent.push(body)
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...def, ...body }) })
    })
  }
  await routeAuth(page)
  // Not the default format, so a surface that is not handed the viewer's own shows the wrong date.
  for (const path of ['user', 'me']) {
    await page.route(`**/api/v1/auth/${path}/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...USER, date_format: 'DD/MM/YYYY' }) }))
  }
  await routeBoard(page, {
    ...BOARD_FULL,
    current_user_role: 'admin',
    cards: [{ ...CARD, custom_field_values: [{ field_definition: margin.id, value: '5' }] }],
    custom_field_definitions: [margin],
    swimlane_custom_field_definitions: [renewal],
    swimlanes: [{ ...SWIMLANE, custom_field_values: [{ field_definition: renewal.id, value: '2027-03-31' }] }],
  } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
  await expect(page.locator('svg[data-threshold-mark]')).toHaveCount(0)
  await page.keyboard.press('Control+,')
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  // Settings is a lazy chunk, which a cold dev server builds on first use.
  await expect(dialog).toBeVisible({ timeout: 15_000 })
  return { dialog, sent }
}

async function editField(dialog: Locator, section: 'Card fields' | 'Swimlane fields', field: string) {
  const picker = dialog.getByRole('combobox', { name: /Section/ })
  if (await picker.count()) {
    await picker.click()
    await dialog.page().getByRole('listbox', { name: 'Section' }).getByRole('option', { name: new RegExp(`^${section}`) }).first().click()
  } else await dialog.getByRole('tab', { name: new RegExp(`^${section}`) }).click()
  await dialog.getByRole('button', { name: `Edit ${field}` }).click()
  return dialog.getByRole('group', { name: 'Thresholds' })
}

/** The help slot holds the legend and the error in one cell, so its height must not change between them. */
const slotHeight = (block: Locator) => block.locator('p').evaluate((el) => el.getBoundingClientRect().height)

/** Nothing in the settings panel scrolls sideways, and every threshold control is a 44px target. */
async function expectPhoneLayout(dialog: Locator, block: Locator) {
  // The page itself is overflow-hidden, so only the panel's own scroll box can show an overflow.
  const panel = await dialog.locator('#board-settings-panel').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
  expect(panel.scroll).toBeLessThanOrEqual(panel.client)
  const box = (await dialog.locator('#board-settings-panel').boundingBox())!
  const controls = await block.locator('label:has(input[type="radio"]), input:not([type="radio"]), button').evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect()
    return { name: el.tagName + (el.getAttribute('aria-label') ?? el.textContent ?? ''), button: el.tagName === 'BUTTON', left: r.left, right: r.right, width: r.width, height: r.height }
  }))
  expect(controls.length).toBeGreaterThan(5)
  for (const c of controls) {
    expect(c.height, c.name).toBeGreaterThanOrEqual(44)
    if (c.button) expect(c.width, c.name).toBeGreaterThanOrEqual(44)
    expect(c.left, c.name).toBeGreaterThanOrEqual(box.x)
    expect(c.right, c.name).toBeLessThanOrEqual(box.x + box.width)
  }
}

for (const phone of [false, true]) {
  test.describe(phone ? 'at 320px with touch' : 'on a desktop', () => {
    if (phone) test.use({ viewport: { width: 320, height: 700 }, hasTouch: true })

    test('a Low or high band on a card field', async ({ page }) => {
      const { dialog, sent } = await openBoard(page)
      const block = await editField(dialog, 'Card fields', margin.name)
      await block.getByText('Low or high', { exact: true }).click()
      await expect(block.getByRole('alert')).toHaveText('Enter at least one low and one high threshold.')
      const before = await slotHeight(block)
      await block.getByLabel('Alert at or below').fill('5')
      await block.getByLabel('Warn at or below').fill('10')
      await expect(block.getByRole('alert')).toHaveText('Enter a high threshold, or choose Below.')
      await block.getByLabel('Warn at or above').fill('80')
      await block.getByLabel('Alert at or above').fill('90')
      await expect(block.getByTestId('threshold-legend')).toBeVisible()
      await expect(block.getByTestId('threshold-legend').locator('svg')).toHaveCount(4)
      expect(await slotHeight(block)).toBe(before)

      const tops = await Promise.all(['Alert at or below', 'Warn at or below', 'Warn at or above', 'Alert at or above']
        .map(async (l) => (await block.getByLabel(l).boundingBox())!.y))
      if (phone) {
        // All four stack, in number-line order.
        expect([...tops].sort((a, b) => a - b)).toEqual(tops)
        expect(new Set(tops).size).toBe(4)
        await expectPhoneLayout(dialog, block)
      } else {
        expect(tops[0]).toBe(tops[1])
        expect(tops[2]).toBe(tops[3])
        expect(tops[2]).toBeGreaterThan(tops[0])
      }

      await dialog.getByRole('button', { name: 'Save field' }).click()
      await expect.poll(() => sent.at(-1)).toMatchObject({
        ...OFF, threshold_direction: 'band', threshold_low_alert: 5, threshold_low_warn: 10, threshold_high_warn: 80, threshold_high_alert: 90,
      })
      await page.keyboard.press('Escape')
      const chip = page.locator('[data-threshold-level="alert"]').first()
      await expect(chip).toHaveAttribute('title', 'Margin: 5 (Alert: at or below 5)')
      // The card is on the low side, so the chevron points left.
      await expect(chip.locator('svg[data-threshold-mark="alert"] g')).toHaveAttribute('transform', /scale\(-1 1\)/)
    })

    test('a fixed date on a swimlane field', async ({ page }) => {
      const { dialog, sent } = await openBoard(page)
      const block = await editField(dialog, 'Swimlane fields', renewal.name)
      await block.getByText('On or after', { exact: true }).click()
      await block.getByText('Fixed date', { exact: true }).click()
      await block.getByLabel('Warn on or after').fill('2027-03-15')
      await block.getByLabel('Alert on or after').fill('2027-03-01')
      await block.getByLabel('Alert on or after').blur()
      await expect(block.getByRole('alert')).toHaveText('The alert date must be after the warning date.')
      const before = await slotHeight(block)
      await block.getByRole('button', { name: 'Clear alert date' }).click()
      await expect(block.getByLabel('Alert on or after')).toBeFocused()
      await block.getByLabel('Alert on or after').fill('2027-03-31')
      await expect(block.getByText('31/03/2027', { exact: true })).toBeVisible()
      await expect(block.getByTestId('threshold-legend')).toContainText("Compares each swimlane's date with the dates set here, not with today.")
      expect(await slotHeight(block)).toBe(before)
      if (phone) await expectPhoneLayout(dialog, block)

      await dialog.getByRole('button', { name: 'Save field' }).click()
      await expect.poll(() => sent.at(-1)).toMatchObject({
        ...OFF, threshold_direction: 'above', threshold_warn_date: '2027-03-15', threshold_alert_date: '2027-03-31',
      })
      await page.keyboard.press('Escape')
      const band = page.getByTestId(phone ? 'phone-lane-band' : 'swimlane-band-fields').first()
      await expect(band.locator('[data-threshold-level="alert"]')).toHaveText('31/03/2027')
      await expect(band).toContainText('Alert: on or after 31/03/2027')
      await expect(band.locator('svg[data-threshold-mark="alert"] g')).not.toHaveAttribute('transform', /.*/)
    })
  })
}
