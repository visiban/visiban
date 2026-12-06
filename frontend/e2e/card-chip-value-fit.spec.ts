import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #2910: a pinned-field chip never shows a fragment of its value. In a 155 px column a 7-character
// value renders whole (its field name may give way), and a 40-character value that cannot fit is
// dropped into +N, whose title carries the full "Name: value". At Dense the field slot is 30% of
// the row, so a value that does not fit it is dropped from the face and spoken instead.
const base = {
  choices: [], show_on_card: true, is_required: false, help_text: '', number_decimals: null, choice_colors: {},
  threshold_direction: '', threshold_warn: null, threshold_alert: null, number_prefix: '', number_suffix: '',
  threshold_warn_days: null, threshold_alert_days: null, created_at: '2026-01-01T00:00:00Z',
}
const customer = { ...base, id: 930, uid: 'cfuid0000930', name: 'Customer', field_type: 'text', position: 0 }
const notes = { ...base, id: 931, uid: 'cfuid0000931', name: 'Notes', field_type: 'text', position: 1 }
const SEVEN = 'Acme Co'
const FORTY = 'A customer with a forty character name x'

async function openAt(page: import('@playwright/test').Page, density: 'comfortable' | 'standard' | 'dense') {
  const card = {
    ...CARD,
    custom_field_values: [{ field_definition: customer.id, value: SEVEN }, { field_definition: notes.id, value: FORTY }],
  }
  await routeAuth(page)
  await routeBoard(page, { ...BOARD_FULL, card_density: density, cards: [card], custom_field_definitions: [customer, notes] } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const cardEl = page.locator(`[data-card-id="${CARD.id}"]`).first()
  await expect(cardEl).toBeVisible({ timeout: 10_000 })
  await cardEl.evaluate((el) => {
    const s = (el as HTMLElement).style
    s.width = '155px'; s.minWidth = '155px'; s.maxWidth = '155px'
  })
  await expect.poll(async () => (await cardEl.boundingBox())?.width).toBe(155)
  return cardEl
}

const whole = (el: Element) => (el as HTMLElement).scrollWidth <= (el as HTMLElement).clientWidth

for (const density of ['comfortable', 'standard'] as const) {
  test(`${density}: a 155 px card keeps a 7-character value whole and drops a 40-character one into +N`, async ({ page }) => {
    const cardEl = await openAt(page, density)
    const seven = cardEl.getByText(SEVEN, { exact: true })
    await expect(seven).toBeVisible()
    expect(await seven.evaluate(whole), 'the value is not clipped').toBe(true)
    const cardBox = (await cardEl.boundingBox())!
    const box = (await seven.boundingBox())!
    expect(box.x + box.width, 'the value stays inside the card').toBeLessThanOrEqual(cardBox.x + cardBox.width)
    await expect(cardEl.getByText(FORTY, { exact: true })).toHaveCount(0)
    const more = cardEl.getByTestId('card-chip-overflow')
    await expect(more).toHaveAttribute('title', `Notes: ${FORTY}`)
  })
}

test('dense: the field slot never clips the value; a value too wide for 30% of the row is spoken instead', async ({ page }) => {
  const cardEl = await openAt(page, 'dense')
  const slot = cardEl.getByTestId('card-dense-field')
  if (await slot.count()) {
    const value = slot.getByText(SEVEN, { exact: true })
    expect(await value.evaluate(whole)).toBe(true)
  } else {
    await expect(cardEl.getByTestId('card-dense-field-sr')).toHaveText(`Customer: ${SEVEN}`)
  }
})

test('a wide card shows the 40-character value whole', async ({ page }) => {
  const cardEl = await openAt(page, 'comfortable')
  await cardEl.evaluate((el) => {
    const s = (el as HTMLElement).style
    s.width = '420px'; s.minWidth = '420px'; s.maxWidth = '420px'
  })
  const forty = cardEl.getByText(FORTY, { exact: true })
  await expect(forty).toBeVisible()
  expect(await forty.evaluate(whole)).toBe(true)
})
