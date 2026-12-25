import type { Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #3491: a check's value is set from its chip on the card face and from its block in the card sheet, by mouse,
// keyboard and touch, without going to Custom fields. Someone who can't edit the card sees the state only.

const LEGAL = {
  id: 9, uid: 'cfuid00009', name: 'Legal', field_type: 'dropdown', choices: ['Pending', 'Approved'], position: 0,
  show_on_card: true, is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null,
  choice_colors: {}, created_at: '2026-01-01T00:00:00Z', is_dimension: true, choice_resolutions: { Approved: 'satisfied' },
}

async function open(page: Page, over: Record<string, unknown> = {}) {
  const sent: unknown[] = []
  const moves: unknown[] = []
  let card = { ...CARD, custom_field_values: [] as { field_definition: number; value: string }[], dimension_plans: [], dimension_states: [] }
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  await routeAuth(page)
  await routeBoard(page, { ...BOARD_FULL, custom_field_definitions: [LEGAL], cards: [card], ...over } as unknown as typeof BOARD_FULL)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/**`, (route) => {
    const url = route.request().url()
    if (url.includes('/timeline/')) return route.fulfill(json({ count: 0, next: null, previous: null, results: [] }))
    if (url.includes('/stage-history/')) return route.fulfill(json({ segments: [], blocked_spans: [] }))
    if (url.includes('/extensions/')) return route.fulfill(json({ sections: [] }))
    if (url.endsWith('/move/')) {
      const body = route.request().postDataJSON()
      moves.push(body)
      card = { ...card, column: body.column ?? body.column_id ?? 2, version: card.version + 1 }
      return route.fulfill(json(card))
    }
    if (!url.endsWith(`/cards/${CARD.id}/`)) return route.fulfill(json([]))
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON()
      sent.push(body)
      card = { ...card, version: card.version + 1, custom_field_values: body.custom_field_values }
    }
    return route.fulfill(json(card))
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
  return { sent, moves }
}
const pair = (value: string) => ({ custom_field_values: [{ field_definition: 9, value }] })
const list = (page: Page) => page.getByRole('listbox', { name: 'Value of Legal' })

test.describe('check value (#3491)', () => {
  test('mouse: pick from the chip; the card does not open', async ({ page }) => {
    const { sent } = await open(page)
    await page.getByRole('button', { name: 'Legal: not set' }).click()
    await list(page).getByRole('option', { name: 'Approved' }).click()
    await expect(page.getByRole('button', { name: 'Legal: done' })).toBeVisible()
    expect(sent).toEqual([pair('Approved')])
    await expect(list(page)).toBeHidden()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('keyboard: Enter opens on the current value, arrows move, Enter picks, focus returns to the chip', async ({ page }) => {
    const { sent } = await open(page)
    await page.getByRole('button', { name: 'Legal: not set' }).focus()
    await page.keyboard.press('Enter')
    await expect(list(page).getByRole('option', { name: 'Not set' })).toBeFocused()
    await page.keyboard.press('End')
    await expect(list(page).getByRole('option', { name: 'Approved' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Legal: done' })).toBeFocused()
    expect(sent).toEqual([pair('Approved')])
    // A chip ignores keys while its value is still being saved.
    await expect(page.getByRole('button', { name: 'Legal: done' })).not.toHaveAttribute('aria-busy')
    // Escape closes the list only and gives focus back; Space opens it too.
    await page.keyboard.press('Space')
    await expect(list(page).getByRole('option', { name: 'Approved' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(list(page)).toBeHidden()
    await expect(page.getByRole('button', { name: 'Legal: done' })).toBeFocused()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('a drag that starts on a chip moves the card and opens nothing', async ({ page }) => {
    const { moves } = await open(page)
    const from = (await page.getByRole('button', { name: 'Legal: not set' }).boundingBox())!
    const column = BOARD_FULL.columns[1]
    const target = (await page.getByText(column.name, { exact: true }).first().boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 4, { steps: 4 })
    await page.mouse.move(target.x + target.width / 2, from.y + from.height / 2, { steps: 12 })
    await page.mouse.up()
    await expect.poll(() => moves.length).toBe(1)
    await expect(list(page)).toBeHidden()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('read-only: a viewer sees the state on the card and in the sheet, with no control', async ({ page }) => {
    await open(page, { current_user_role: 'viewer', cards: [{ ...CARD, created_by: { ...CARD.created_by, id: 999 }, custom_field_values: [] }] })
    await expect(page.locator('li[title="Legal: not set."]')).toBeVisible()
    await expect(page.getByRole('button', { name: /^Legal/ })).toHaveCount(0)
    await page.getByText(CARD.title).first().click()
    const block = page.getByTestId('dimension-block-9')
    await expect(block.getByText('Not set', { exact: true })).toBeVisible()
    await expect(block.getByRole('combobox')).toHaveCount(0)
  })

  test('sheet: the picker in the To finish section saves and stays in place', async ({ page }) => {
    const { sent } = await open(page)
    await page.getByText(CARD.title).first().click()
    const block = page.getByTestId('dimension-block-9')
    const picker = block.getByRole('combobox', { name: 'Not set, Value of Legal' })
    // Playwright's own scroll-into-view would close the menu it opens: a menu closes when its page scrolls.
    await picker.scrollIntoViewIfNeeded()
    await expect(block.getByText('Last value change: none yet')).toBeVisible()
    await picker.click()
    await page.getByRole('option', { name: 'Approved' }).click()
    await expect(block.getByRole('combobox', { name: 'Approved, Value of Legal' })).toBeFocused()
    await expect(block.getByText('Value saved')).toBeVisible()
    await expect(block.getByTestId('dimension-chip-9')).toHaveText('Done')
    expect(sent).toEqual([pair('Approved')])
  })

  test.describe('touch, 390px', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

    test('tap a 44px chip and a 44px option; the sheet picker opens as a bottom sheet', async ({ page }) => {
      const { sent } = await open(page)
      const chip = page.getByRole('button', { name: 'Legal: not set' })
      expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await chip.tap()
      const option = list(page).getByRole('option', { name: 'Approved' })
      expect((await option.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await option.tap()
      await expect(page.getByRole('button', { name: 'Legal: done' })).toBeVisible()
      expect(sent).toEqual([pair('Approved')])

      await page.getByText(CARD.title).first().tap()
      const picker = page.getByTestId('dimension-block-9').getByRole('combobox', { name: 'Approved, Value of Legal' })
      await picker.scrollIntoViewIfNeeded()
      expect((await picker.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await picker.tap()
      await page.getByRole('dialog', { name: 'Value of Legal' }).getByRole('option', { name: 'Not set' }).tap()
      await expect.poll(() => sent.length).toBe(2)
      expect(sent[1]).toEqual(pair(''))
    })
  })
})
