import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #3052: the detailed lane health popover (note, Confirm status, History, the
// compact review cue) on desktop and phone, and #3053: the collapsed lane's
// review cue must not overflow at narrow widths.
const DAY = 86_400_000
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
const PRIYA = { id: 1, username: 'priya', display_name: 'Priya', avatar_url: null }

const pinnedLane = {
  ...SWIMLANE,
  id: 1,
  uid: 'swim000001g',
  name: 'Alpha',
  position: 0,
  health_status: 'at_risk',
  effective_health_status: 'at_risk',
  health_status_origin: 'manual',
  health_status_changed_at: ago(18),
  health_status_changed_by: PRIYA,
  health_status_note: 'Vendor slipped the API delivery',
  health_review_due_at: ago(1),
}
const board = { ...BOARD_FULL, swimlanes: [pinnedLane], cards: [] } as unknown as typeof BOARD_FULL

async function routeLaneHealth(page: Page): Promise<{ posts: unknown[] }> {
  const seen = { posts: [] as unknown[] }
  await page.route(`**/api/v1/boards/${board.id}/swimlanes/1/health-history/`, (route) =>
    route.fulfill({
      json: {
        has_more: false,
        results: [
          { from_status: 'on_track', to_status: 'at_risk', changed_by: PRIYA, changed_at: ago(18), note: 'Vendor slipped', kind: 'manual', reason: null },
          { from_status: null, to_status: 'on_track', changed_by: PRIYA, changed_at: ago(40), note: null, kind: 'manual', reason: null },
        ],
      },
    }),
  )
  await page.route(`**/api/v1/boards/${board.id}/swimlanes/1/health-status/`, (route) => {
    seen.posts.push(route.request().postDataJSON())
    return route.fulfill({
      json: { ...pinnedLane, health_status_changed_at: new Date().toISOString(), health_review_due_at: null },
    })
  })
  return seen
}

async function openLanePopover(page: Page) {
  await routeAuth(page)
  await routeBoard(page, board)
  const seen = await routeLaneHealth(page)
  await page.goto(`/boards/${board.id}`)
  await page.getByRole('button', { name: /^Health status for lane Alpha: / }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Health status for lane Alpha' })
  await expect(dialog).toBeVisible({ timeout: 10_000 })
  return { dialog, seen }
}

async function exerciseDetailedPopover(page: Page) {
  const { dialog, seen } = await openLanePopover(page)
  await expect(dialog.getByTestId('health-review-cue-text')).toContainText('Not reviewed in 18 days')
  await expect(dialog.getByTestId('health-review-cue-text')).toContainText('Confirm or change the status to clear this.')
  await expect(dialog).toContainText('Vendor slipped the API delivery')
  await expect(dialog).toContainText('Shown here and in the history.')
  // History lists the newest row first.
  await dialog.getByRole('button', { name: /History/ }).click()
  await expect(dialog.getByText('Vendor slipped', { exact: true })).toBeVisible()
  await dialog.getByRole('textbox', { name: 'Note (optional)' }).fill('Checked with the vendor')
  await dialog.getByRole('button', { name: 'Confirm status' }).click()
  await expect.poll(() => seen.posts.length).toBe(1)
  expect(seen.posts[0]).toEqual({ status: 'at_risk', note: 'Checked with the vendor' })
}

test.describe('lane health popover on desktop (#3052)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })
  test('shows the cue, note, history and confirms with a note', async ({ page }) => {
    await exerciseDetailedPopover(page)
  })
})

test.describe('lane health popover on a phone (#3052)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test('shows the cue, note, history and confirms with a note', async ({ page }) => {
    await exerciseDetailedPopover(page)
  })
})

// #3053: the lane cue is always the compact "Nd" form; a collapsed lane band
// must still fit its width at phone and tablet widths.
for (const width of [320, 390, 768]) {
  test.describe(`collapsed lane review cue at ${width}px (#3053)`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: width < 768 })
    test('does not overflow horizontally', async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, board)
      await page.addInitScript(
        ({ boardId }) => {
          window.localStorage.setItem(`board:${boardId}:view-prefs`, JSON.stringify({ collapsedSwimlaneIds: [1] }))
        },
        { boardId: board.id },
      )
      await page.goto(`/boards/${board.id}`)
      const cue = page.locator('[data-health-review-cue]').first()
      await expect(cue).toBeAttached({ timeout: 10_000 })
      const overflow = await page.evaluate(() => {
        const out: string[] = []
        for (const el of document.querySelectorAll<HTMLElement>('[data-health-review-cue]')) {
          // The band is the nearest ancestor with a clipping or bounded width.
          const band = el.closest<HTMLElement>('[data-testid="swimlane-band"], [data-testid^="phone-lane"]')
          if (!band) { out.push('no lane band around the cue'); continue }
          const r = el.getBoundingClientRect()
          const b = band.getBoundingClientRect()
          if (r.right > b.right + 1 || r.right > window.innerWidth + 1) out.push(`cue ${r.right} > band ${b.right} / vw ${window.innerWidth}`)
          if (band.scrollWidth > band.clientWidth + 1) out.push(`band scrollWidth ${band.scrollWidth} > ${band.clientWidth}`)
        }
        return out
      })
      expect(overflow).toEqual([])
    })
  })
}
