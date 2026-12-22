import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, CARD_BUSY, COLUMN_TODO } from './fixtures/board'

/**
 * Card face visual baselines (#2922): Standard, Dense, the compact layout and a narrow column. The regenerated
 * `board-redesign` baselines are Comfortable only. Linux/Chromium images from the CI Playwright image, like
 * board-redesign (frontend/ui-conventions/board-grid.md § Baseline images); other platforms skip the comparison.
 */
const SHOT = { animations: 'disabled' as const, maxDiffPixels: 300 }
const NOW = '2026-04-22T12:00:00Z'
const DAY = 86_400_000
const ago = (d: number) => new Date(Date.parse(NOW) - d * DAY).toISOString()

const FIRST = { ...CARD, title: 'First task', created_at: ago(1), last_moved_at: ago(1) }
// Overdue, with a pinned label row and counts: the busiest face the fixtures have.
const BUSY = { ...CARD_BUSY, due_date: '2026-04-01', created_at: ago(2), last_moved_at: ago(2) }
// 45 idle days against the 7-day threshold: the 3x aging tint and its meter (no ring since #2911).
const STALE = { ...CARD, id: 4, uid: 'card000004c', title: 'Stale task', position: 2, created_at: ago(60), last_moved_at: ago(45), is_stale: true }

// #1842: the same idle days as STALE, but blocked and waiting until a date: neutral lead, no tint, no meter. Beside it, the
// day the wait has ended: a Blocked card with its stale callout.
const WAITING = { ...STALE, id: 5, uid: 'card000005c', title: 'Vendor contract', is_stale: false, is_blocked: true, blocked_at: ago(5), blocked_reason: 'Legal review', blocked_until: '2026-05-04', position: 0 }
const WAIT_ENDED = { ...WAITING, id: 6, uid: 'card000006c', title: 'Vendor data', is_stale: true, blocked_until: '2026-04-22', position: 1 }

async function open(page: Page, density: 'comfortable' | 'standard' | 'dense', opts: { compact?: boolean; theme?: 'light' | 'dark'; extraColumns?: number; cards?: { id: number }[] } = {}) {
  test.skip(process.platform !== 'linux', 'screenshot baselines are Linux/Chromium images generated in the CI Playwright image (board-grid.md)')
  await page.clock.setFixedTime(new Date(NOW))
  await page.addInitScript(({ theme, compact }) => {
    localStorage.setItem('user:prefs:theme', theme)
    if (compact) localStorage.setItem('user:prefs:card-layout', 'compact')
  }, { theme: opts.theme ?? 'light', compact: !!opts.compact })
  await routeAuth(page)
  // Extra empty columns squeeze the first one: a narrow column is a column count, not a viewport.
  const extra = Array.from({ length: opts.extraColumns ?? 0 }, (_, i) => ({ ...COLUMN_TODO, id: 20 + i, uid: `colextra${i}x`, name: `Extra ${i + 1}`, position: 5 + i }))
  await routeBoard(page, { ...BOARD_FULL, card_density: density, columns: [...BOARD_FULL.columns, ...extra], cards: opts.cards ?? [FIRST, BUSY, STALE] } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.locator(`[data-card-id="${opts.cards?.[0].id ?? BUSY.id}"]`)).toBeVisible({ timeout: 10_000 })
  await page.mouse.move(0, 0)
}

const cell = (page: Page) => page.locator('[data-board-cell]').first()

test.describe('card face baselines (#2922)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('standard', async ({ page }) => {
    await open(page, 'standard')
    await expect(cell(page)).toHaveScreenshot('card-face-standard.png', SHOT)
  })

  test('dense', async ({ page }) => {
    await open(page, 'dense')
    await expect(cell(page)).toHaveScreenshot('card-face-dense.png', SHOT)
  })

  test('compact', async ({ page }) => {
    await open(page, 'comfortable', { compact: true })
    await expect(cell(page)).toHaveScreenshot('card-face-compact.png', SHOT)
  })

  test('dense, dark', async ({ page }) => {
    await open(page, 'dense', { theme: 'dark' })
    await expect(cell(page)).toHaveScreenshot('card-face-dense-dark.png', SHOT)
  })
})

test.describe('card face baseline, narrow column (#2922)', () => {
  test.use({ viewport: { width: 1100, height: 900 } })

  test('narrow column, standard', async ({ page }) => {
    await open(page, 'standard', { extraColumns: 4 })
    expect((await cell(page).boundingBox())!.width).toBeLessThan(260)
    await expect(cell(page)).toHaveScreenshot('card-face-narrow.png', SHOT)
  })
})

test.describe('waiting card baselines (#1842)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  const cards = [WAITING, WAIT_ENDED]

  for (const density of ['comfortable', 'dense'] as const) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${density}, ${theme}`, async ({ page }) => {
        await open(page, density, { theme, cards })
        await expect(cell(page)).toHaveScreenshot(`card-face-waiting-${density}-${theme}.png`, SHOT)
      })
    }
  }

  test('compact', async ({ page }) => {
    await open(page, 'comfortable', { compact: true, cards })
    await expect(cell(page)).toHaveScreenshot('card-face-waiting-compact.png', SHOT)
  })
})

test.describe('waiting card baseline, phone (#1842)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('phone', async ({ page }) => {
    await open(page, 'comfortable', { cards: [WAITING, WAIT_ENDED] })
    await expect(page.locator(`[data-card-id="${WAITING.id}"]`)).toHaveScreenshot('card-face-waiting-phone.png', SHOT)
  })
})
