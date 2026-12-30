import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'

// #3533 — scrolled sideways on a phone, the distribution segments (then inline opacity, so each was its
// own stacking context) painted over the pinned Swimlane cells. jsdom has no layout or painting, so
// this asks the browser which element is topmost at the name cell's center.

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

test('the pinned swimlane name stays on top of the distribution bars while scrolled at 390px', async ({ page }) => {
  await routeAuth(page)
  await routeBoard(page)
  const lane = (id: number, name: string) => ({
    id, name, color: '#3B82F6', total_cards: 4, blocked_cards: 0,
    stage_distribution: { [COLUMN_TODO.name]: 2, [COLUMN_DONE.name]: 2 },
    velocity_7d: 1, velocity_30d: 2, active_cards: 2, done_30d: 2, avg_cycle_days: 3,
  })
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/summary/`, (r) => r.fulfill(json({
    swimlanes: [lane(1, 'Sales Territory North'), lane(2, 'Sales Territory South')], extension_panels: [],
  })))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/boards/${BOARD_FULL.id}?view=summary`)
  const region = page.getByRole('group', { name: 'Swimlane summary table' })
  await expect(region).toBeVisible()
  // Scroll until the distribution column sits under the pinned one.
  await region.evaluate((el) => { el.scrollLeft = 200 })
  await expect.poll(() => region.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)

  // Sample the whole cell, so the check holds wherever a segment happens to slide under it.
  const { covered, overlapped } = await region.evaluate((el) => {
    const out: string[] = []
    let overlap = 0
    for (const td of Array.from(el.querySelectorAll<HTMLElement>('tbody td:first-child'))) {
      const r = td.getBoundingClientRect()
      for (const seg of Array.from(td.parentElement!.querySelectorAll<HTMLElement>('div[title*=": "]'))) {
        const s = seg.getBoundingClientRect()
        if (s.left < r.right && s.right > r.left) overlap += 1
      }
      for (let x = r.left + 4; x < r.right - 2; x += 8) {
        const top = document.elementFromPoint(x, r.top + r.height / 2)
        if (!top || !td.contains(top)) { out.push(`${td.textContent}@${Math.round(x)}`); break }
      }
    }
    return { covered: out, overlapped: overlap }
  })
  expect(overlapped, 'a segment must slide under the pinned cell for this to prove anything').toBeGreaterThan(0)
  expect(covered).toEqual([])
})
