import { test, expect, type Page } from './fixtures/test'
import { renderedContrast } from './contrast'
import { routeAuth } from './helpers'
import { BOARD_FULL, CARD, CARD_STALE } from './fixtures/board'

// Custom board fixture: include both a fresh card and a stale one so we can
// assert the overlay appears on the stale card only.
async function openBoard(page: Page, cards: unknown[]) {
  await routeAuth(page)
  const board = { ...BOARD_FULL, cards }
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(board) }),
  )
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: cards.length, results: cards }) }),
  )
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
}

test.describe('card aging indicator', () => {
  test('long-idle card renders the darkest aging stage with idle days', async ({ page }) => {
    await openBoard(page, [CARD, CARD_STALE])
    await expect(page.getByText(CARD_STALE.title).first()).toBeVisible({ timeout: 10_000 })

    // Locate the stale card's container and assert the overlay element exists.
    // CARD_STALE last moved 2026-04-01 against a 7-day threshold, so it is far
    // past 3x and sits in the darkest stage of the ramp (#1841): a
    // `div[aria-hidden="true"]` carrying `bg-stale-severe/20` (no ring since
    // #2911), inside the card root (the card's outer wrapper uses `rounded-md`).
    // The ratio only grows with the wall clock, so the stage cannot drift down.
    const staleCard = page.getByText(CARD_STALE.title).first().locator('xpath=ancestor::div[contains(@class, "rounded-md")][1]')
    const overlay = staleCard.locator('div.bg-stale-severe\\/20').first()
    await expect(overlay).toBeVisible()
    // #2911: no ring at any stage; a red outline means overdue only, and this card is not overdue.
    await expect(overlay).not.toHaveClass(/\bring-/)
    expect(await staleCard.evaluate((el) => (el as HTMLElement).style.borderColor)).toBe('')

    // The status line states the idle days, not just "Stale" (#2272).
    await expect(staleCard.getByTestId('card-status-line')).toHaveText(/^Stale(: \d+ days? in .+| \d+d)$/)

    // Regression guard: the fresh card has no aging overlay at all.
    const freshCard = page.getByText(CARD.title).first().locator('xpath=ancestor::div[contains(@class, "rounded-md")][1]')
    await expect(freshCard.locator('div.pointer-events-none.inset-0')).toHaveCount(0)
  })

  // #1844: on a tinted card the metadata row rescopes fg-tertiary (and the other
  // metadata tokens) to on-tint values via `.card-aging-meta`. jsdom cannot
  // resolve CSS custom properties, so this is the only check that the rescope
  // reaches the rendered color. The untinted card must keep plain fg-tertiary.
  for (const scheme of ['light', 'dark'] as const) {
    test(`${scheme}: tinted card metadata uses the on-tint tone, untinted keeps fg-tertiary`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await openBoard(page, [
        { ...CARD, checklist_total: 3, checklist_done: 1 },
        { ...CARD_STALE, checklist_total: 2, checklist_done: 1 },
      ])
      // The face count is an aria-hidden span (check icon + digits); match it whole so '11/2' cannot match.
      const count = (text: string) => page.locator('span[aria-hidden="true"]').filter({ hasText: new RegExp(`^${text}$`) }).first()
      await expect(count('1/2')).toBeVisible({ timeout: 10_000 })
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme)
      const rootVar = (name: string) =>
        page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name)
      const asRgb = (v: string) => `rgb(${v.split(/\s+/).join(', ')})`
      await expect(count('1/2')).toHaveCSS('color', asRgb(await rootVar('--muted-on-tint')))
      await expect(count('1/3')).toHaveCSS('color', asRgb(await rootVar('--fg-tertiary')))
    })
  }

  // #3582: a parent's opacity fades the High chip's fill and label together; computed colors do not
  // show it, so this samples pixels at the yellow (90%) and past-threshold (85%) stages.
  for (const scheme of ['light', 'dark'] as const) {
    test(`${scheme}: the High priority chip reaches 4.5:1 as painted on aging cards`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      const fiveDaysAgo = new Date(Date.now() - 5 * 86_400_000).toISOString()
      await openBoard(page, [
        { ...CARD, priority: 'high', title: 'Warning stage', column_entered_at: fiveDaysAgo, last_moved_at: fiveDaysAgo },
        { ...CARD_STALE, priority: 'high' },
      ])
      const chips = page.getByTestId('card-priority-chip')
      await expect(chips).toHaveCount(2, { timeout: 10_000 })
      await expect(page.locator('.card-aging-body.opacity-90')).toHaveCount(1)
      await expect(page.locator('.card-aging-body.opacity-85')).toHaveCount(1)
      for (const chip of await chips.all()) {
        const ratio = await renderedContrast(chip)
        console.log(`#3582 ${scheme} ${ratio.toFixed(2)}`)
        expect(ratio).toBeGreaterThanOrEqual(4.5)
      }
    })
  }
})
