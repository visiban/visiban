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
  threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
}
const customer = { ...base, id: 930, uid: 'cfuid0000930', name: 'Customer', field_type: 'text', position: 0 }
const notes = { ...base, id: 931, uid: 'cfuid0000931', name: 'Notes', field_type: 'text', position: 1 }
const SEVEN = 'Acme Co'
const FORTY = 'A customer with a forty character name x'

async function openAt(page: import('@playwright/test').Page, density: 'comfortable' | 'standard' | 'dense', opts: { width?: number; overdue?: boolean; plannedColumn?: string } = {}) {
  const width = opts.width ?? 155
  const card = {
    ...CARD,
    ...(opts.overdue ? { due_date: '2020-01-01' } : {}),
    ...(opts.plannedColumn ? { planned: true, due_date: null, parent: { hidden: false, column_name: opts.plannedColumn }, needed_at_column: 5, needed_at_column_name: opts.plannedColumn } : {}),
    custom_field_values: [{ field_definition: customer.id, value: SEVEN }, { field_definition: notes.id, value: FORTY }],
  }
  await routeAuth(page)
  await routeBoard(page, { ...BOARD_FULL, card_density: density, cards: [card], custom_field_definitions: [customer, notes] } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const cardEl = page.locator(`[data-card-id="${CARD.id}"]`).first()
  await expect(cardEl).toBeVisible({ timeout: 10_000 })
  await cardEl.evaluate((el, w) => {
    const s = (el as HTMLElement).style
    s.width = `${w}px`; s.minWidth = `${w}px`; s.maxWidth = `${w}px`
  }, width)
  await expect.poll(async () => (await cardEl.boundingBox())?.width).toBe(width)
  // The card paints for about one frame at the old fit after a resize (ResizeObserver, then a later-task
  // state update): wait two animation frames so the geometry checks read the settled face.
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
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

// The VISIBLE value is not clipped: the value's box ends inside its slot and the chip around it
// (which is what clips) has nothing hidden. A fragment fails both checks.
async function expectDenseValueUnclipped(cardEl: import('@playwright/test').Locator) {
  const slot = cardEl.getByTestId('card-dense-field')
  const value = slot.getByText(SEVEN, { exact: true })
  await expect(value).toBeVisible()
  const slotBox = (await slot.boundingBox())!
  const valueBox = (await value.boundingBox())!
  expect(valueBox.x + valueBox.width, 'the value ends inside its slot').toBeLessThanOrEqual(slotBox.x + slotBox.width + 0.5)
  const chipClipped = await slot.evaluate((el) => {
    const chip = el.firstElementChild as HTMLElement
    return chip.scrollWidth > chip.clientWidth || el.scrollWidth > el.clientWidth
  })
  expect(chipClipped, 'neither the chip nor the slot hides part of the value').toBe(false)
}

test('dense: a value too wide for the slot is dropped and spoken, never clipped', async ({ page }) => {
  const cardEl = await openAt(page, 'dense')
  await expect(cardEl.getByTestId('card-dense-field')).toHaveCount(0)
  await expect(cardEl.getByTestId('card-dense-field-sr')).toHaveText(`Customer: ${SEVEN}`)
  const more = cardEl.getByTestId('card-dense-field-more')
  await expect(more).toHaveText(/\+1/)
  await expect(more).toHaveAttribute('title', `Customer: ${SEVEN}`)
})

for (const overdue of [false, true]) {
  for (const width of [280, 420]) {
    test(`dense ${width} px${overdue ? ' with an Overdue lead' : ''}: the value is whole in the slot or the chip is absent and the word is spoken`, async ({ page }) => {
      const cardEl = await openAt(page, 'dense', { width, overdue })
      const slot = cardEl.getByTestId('card-dense-field')
      if (await slot.count()) {
        await expectDenseValueUnclipped(cardEl)
      } else {
        await expect(cardEl.getByTestId('card-dense-field-sr')).toHaveText(`Customer: ${SEVEN}`)
      }
    })
  }
}

test('dense 420 px: a 7-character value has room, so it is drawn whole (not silently dropped)', async ({ page }) => {
  const cardEl = await openAt(page, 'dense', { width: 420 })
  await expectDenseValueUnclipped(cardEl)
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

// A planned lead is `min-w-0 truncate`: it shrinks itself, so its measured box under-counts what the
// field slot must clear. A long column name must not let the slot clip the value (#2910).
for (const width of [280, 420]) {
  test(`dense ${width} px with a long planned lead: the value is whole in the slot or absent and spoken`, async ({ page }) => {
    const cardEl = await openAt(page, 'dense', { width, plannedColumn: 'Proposal review and executive sign off stage' })
    await expect(cardEl.getByTestId('card-status-line')).toBeVisible()
    const slot = cardEl.getByTestId('card-dense-field')
    if (await slot.count()) {
      await expectDenseValueUnclipped(cardEl)
    } else {
      await expect(cardEl.getByTestId('card-dense-field-sr')).toHaveText(`Customer: ${SEVEN}`)
    }
  })
}
