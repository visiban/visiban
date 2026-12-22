import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #1842: "Waiting until" on a blocked card, on the face (Full and Compact) and in the card, down to a 320px phone.
const NOW = '2026-04-22T12:00:00Z'
const ago = (d: number) => new Date(Date.parse(NOW) - d * 86_400_000).toISOString()
const WAITING = {
  ...CARD, title: 'Vendor contract renewal for the EMEA region', created_at: ago(60), last_moved_at: ago(41), is_stale: false,
  is_blocked: true, blocked_at: ago(5), blocked_reason: 'Legal review', blocked_until: '2026-05-04',
}

async function open(page: Page, opts: { compact?: boolean; card?: Record<string, unknown>; path?: string } = {}) {
  const card = opts.card ?? WAITING
  await page.clock.setFixedTime(new Date(NOW))
  if (opts.compact) await page.addInitScript(() => localStorage.setItem('user:prefs:card-layout', 'compact'))
  await routeAuth(page)
  await routeBoard(page, { ...BOARD_FULL, card_density: 'comfortable', cards: [card] } as unknown as typeof BOARD_FULL)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/`, (route) => route.fulfill({ json: card }))
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/blocks/`, (route) => route.fulfill({ json: [] }))
  await page.goto(`/boards/${BOARD_FULL.id}${opts.path ?? ''}`)
}

for (const width of [390, 320]) {
  test.describe(`${width}px phone`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: true })

    test('Full: the waiting line is whole and inside the card', async ({ page }) => {
      await open(page)
      const card = page.locator(`[data-card-id="${CARD.id}"]`)
      const lead = card.getByTestId('card-blocked-indicator')
      await expect(lead).toHaveText('Waiting until May 4 · 41d idle')
      await expect(lead).toHaveAccessibleName('Waiting until May 4: Legal review')
      const outer = (await card.boundingBox())!
      const inner = (await lead.boundingBox())!
      expect(inner.x).toBeGreaterThanOrEqual(outer.x)
      expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width)
      expect(await lead.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    })

    test('the Change date form fits, stacks its buttons and saves', async ({ page }) => {
      const saved = { ...WAITING, version: 99, blocked_until: '2026-05-11' }
      let body: unknown = null
      await open(page, { path: `?card=${CARD.id}` })
      await page.route(`**/cards/${CARD.id}/block/until/`, (route) => { body = route.request().postDataJSON(); return route.fulfill({ json: saved }) })
      const dialog = page.getByRole('dialog')
      const banner = dialog.getByTestId('card-blocked-banner')
      await expect(banner).toContainText('Waiting until May 4 · 12 days left')
      const change = banner.getByRole('button', { name: 'Change date' })
      expect((await change.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await change.click()
      const form = dialog.getByTestId('card-change-date-form')
      await expect(form.getByLabel(/^Reason/)).toBeFocused()
      await expect(form.getByLabel('Waiting until (optional)')).toHaveValue('2026-05-04')
      const formBox = (await form.boundingBox())!
      for (const name of ['Save date', 'Cancel']) {
        const box = (await form.getByRole('button', { name }).boundingBox())!
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(Math.abs(box.width - formBox.width)).toBeLessThanOrEqual(2)
      }
      const clear = (await form.getByRole('button', { name: 'Clear waiting date' }).boundingBox())!
      expect(Math.min(clear.width, clear.height)).toBeGreaterThanOrEqual(44)
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).include('[data-testid="card-change-date-form"]').include('[data-testid="card-blocked-banner"]').analyze()
      expect(axe.violations).toEqual([])
      await form.getByLabel('Waiting until (optional)').fill('2026-05-11')
      await form.getByLabel(/^Reason/).fill('Vendor moved it')
      await form.getByRole('button', { name: 'Save date' }).click()
      await expect(banner).toContainText('Waiting until May 11 · 19 days left')
      await expect(banner).toBeFocused()
      expect(body).toEqual({ until: '2026-05-11', reason: 'Vendor moved it' })
    })
  })
}

// The phone board draws full cards only, so Compact is measured at phone card widths on a desktop board.
for (const width of [390, 320, 214]) {
  test(`Compact at ${width}px: one line, and nothing leaves the row`, async ({ page }) => {
    await open(page, { compact: true })
    const card = page.locator(`[data-card-id="${CARD.id}"]`)
    await card.evaluate((el, w) => { el.style.transition = 'none'; el.style.width = `${w}px`; el.style.minWidth = `${w}px`; el.style.maxWidth = `${w}px` }, width)
    const row = card.getByTestId('card-compact-row')
    await expect(row).toContainText('Waiting until May 4: Legal review')
    await expect(card.getByTestId('card-compact-signal-glyph')).toBeVisible()
    await expect.poll(() => row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    expect((await row.boundingBox())!.height).toBeLessThanOrEqual(36)
  })
}

test('once the date has come the card is Blocked and stale again, and the card offers a new date', async ({ page }) => {
  await open(page, { card: { ...WAITING, is_stale: true, blocked_until: '2026-04-22' }, path: `?card=${CARD.id}` })
  const banner = page.getByRole('dialog').getByTestId('card-blocked-banner')
  await expect(banner).toContainText('Wait ended Apr 22')
  await expect(banner.getByRole('button', { name: 'Set new date' })).toBeVisible()
  const face = page.locator(`[data-card-id="${CARD.id}"]`).first()
  await expect(face.getByTestId('card-blocked-indicator')).toContainText('Blocked · Legal review')
  await expect(face.getByTestId('card-stale-callout')).toContainText('Stale 41d')
})
