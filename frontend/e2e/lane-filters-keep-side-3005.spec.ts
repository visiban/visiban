import { test, expect, type Locator, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #3005 — the Lane filters popover jumped above its trigger, then pinned to the
// viewport bottom, as rules were added. It now keeps the side it opened on: its
// anchored edge does not move, and the rule list scrolls inside the panel.
const AE_FIELD = {
  id: 7, uid: 'slf0000007x', name: 'AE', field_type: 'dropdown', choices: ['Priya', 'Sam'], position: 0,
  show_on_row: true, is_admin_only: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
  number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}
const lane = (id: number, name: string, ae: string) => ({
  ...SWIMLANE, id, uid: `swim00000${id}x`, name, position: id,
  custom_field_values: [{ field_definition: AE_FIELD.id, value: ae }],
})
const BOARD = {
  ...BOARD_FULL,
  swimlanes: [lane(1, 'Acme', 'Priya'), lane(2, 'Globex', 'Sam')],
  swimlane_custom_field_definitions: [AE_FIELD],
}
const VIEWPORT = { width: 1280, height: 560 }
const RULES = 12

/** Opens the board and returns the filter bar's Lane filters trigger (revealed by the Filters panel hand-off). */
async function barTrigger(page: Page): Promise<Locator> {
  await page.setViewportSize(VIEWPORT)
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD.id}`)
  await page.getByRole('button', { name: /^filters/i }).click()
  // #3176 — Lane filters sit behind the Advanced disclosure.
  await page.getByRole('dialog', { name: 'Filters' }).getByRole('button', { name: /^Advanced/ }).click()
  await page.getByRole('dialog', { name: 'Filters' }).getByRole('button', { name: /^Lane filters/ }).click()
  await expect(page.getByRole('dialog', { name: 'Lane filters' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Lane filters' })).toHaveCount(0)
  return page.getByRole('search', { name: 'Board filters' }).getByRole('button', { name: 'Lane filters', exact: true })
}

async function box(dialog: Locator) {
  const b = await dialog.boundingBox()
  if (!b) throw new Error('Lane filters popover has no box')
  return { top: b.y, bottom: b.y + b.height }
}

/** Adds rules until the list scrolls, checking the anchored edge after each add. */
async function addRulesKeepingEdge(dialog: Locator, edge: 'top' | 'bottom') {
  const start = (await box(dialog))[edge]
  for (let i = 1; i <= RULES; i++) {
    await dialog.getByRole('button', { name: '+ Add filter' }).click()
    await expect(dialog.locator('[data-lane-row]')).toHaveCount(i)
    const b = await box(dialog)
    expect(Math.abs(b[edge] - start), `${edge} edge after rule ${i}`).toBeLessThan(1)
    expect(b.top).toBeGreaterThanOrEqual(0)
    expect(b.bottom).toBeLessThanOrEqual(VIEWPORT.height)
    // The new row is scrolled into view inside the list; the footer stays visible.
    await expect(dialog.locator('[data-lane-row]').last()).toBeInViewport()
    await expect(dialog.getByRole('button', { name: 'Done' })).toBeInViewport()
  }
  const list = dialog.locator('.overflow-y-auto').first()
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
}

test.describe('Lane filters popover keeps its side as rules are added (#3005)', () => {
  test('opened below a trigger near the top: the top edge does not move', async ({ page }) => {
    const trigger = await barTrigger(page)
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'Lane filters' })
    await expect(dialog).toBeVisible()
    const t = await trigger.boundingBox()
    expect((await box(dialog)).top).toBeGreaterThan(t!.y + t!.height)
    await addRulesKeepingEdge(dialog, 'top')
  })

  test('opened above a trigger near the bottom: the bottom edge does not move', async ({ page }) => {
    const trigger = await barTrigger(page)
    // Stand the trigger near the viewport bottom so the popover opens above it.
    await trigger.evaluate((el, h) => {
      Object.assign((el as HTMLElement).style, { position: 'fixed', top: `${h - 50}px`, left: '24px', zIndex: '70' })
    }, VIEWPORT.height)
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'Lane filters' })
    await expect(dialog).toBeVisible()
    const t = await trigger.boundingBox()
    expect((await box(dialog)).bottom).toBeLessThan(t!.y)
    await addRulesKeepingEdge(dialog, 'bottom')
  })
})
