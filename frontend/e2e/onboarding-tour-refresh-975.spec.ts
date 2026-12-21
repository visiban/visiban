import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE, USER } from './fixtures/board'

// #975 / #3261: the refreshed tour. The whole walk at desktop (mouse) and at a 390px touch phone: the step list in
// order, no keyboard hint on touch, no full-screen pan step, and one has_completed_tour PATCH at the end.

async function setUp(page: Page) {
  await routeAuth(page)
  const fresh = { ...USER, has_completed_tour: false }
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fresh) }))
  const completions: unknown[] = []
  await page.route('**/api/v1/auth/me/', (route) => {
    if (route.request().method() === 'PATCH') completions.push(route.request().postDataJSON())
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...fresh, has_completed_tour: route.request().method() === 'PATCH' }) })
  })
  // A second, empty lane: To do there is an empty cell a card can be added to (the Add a card step's target).
  const empty = { ...SWIMLANE, id: SWIMLANE.id + 900, name: 'Second lane', position: SWIMLANE.position + 1 }
  await routeBoard(page, { ...BOARD_FULL, swimlanes: [SWIMLANE, empty], current_user_role: 'admin' } as unknown as typeof BOARD_FULL)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/**`, (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.includes('/timeline/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, previous: null, results: [] }) })
    }
    if (url.pathname.endsWith(`/cards/${CARD.id}/`)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CARD) })
    if (url.pathname.endsWith('/stage-history/')) return route.fallback()
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
  })
  return completions
}

/** Walks the tour with its primary button and returns each step's counter text, title and body. */
async function walk(page: Page): Promise<{ counter: string; title: string; body: string }[]> {
  const tooltip = page.getByTestId('tour-tooltip')
  await expect(tooltip).toBeVisible({ timeout: 10_000 })
  const seen: { counter: string; title: string; body: string }[] = []
  for (let i = 0; i < 10; i++) {
    await expect(tooltip).toBeVisible()
    const counter = tooltip.getByText(/^Step \d+ of \d+$/)
    const before = (await counter.textContent()) ?? ''
    const title = (await tooltip.getByRole('heading').textContent()) ?? ''
    const body = (await tooltip.locator('p[id^="tour-body-"]').textContent()) ?? ''
    seen.push({ counter: before, title, body })
    const primary = tooltip.getByRole('button', { name: /^(Next|Open card|Done)$/ })
    const label = await primary.textContent()
    await primary.click()
    if (label === 'Done') break
    await expect(counter).not.toHaveText(before)
  }
  return seen
}

const ORDER = ['Your toolbar', 'Swimlanes group your work', 'Column menu', 'Add a card', 'Open a card', 'Add a comment', 'Filter to focus', 'Every move is recorded']

/** "Step i of n" for i = 1..n in order: a step the list counts but the board cannot show would leave a gap. */
function expectGaplessCounter(seen: { counter: string }[]) {
  const counters = seen.map((s) => s.counter)
  console.log(`tour counters: ${counters.join(' | ')}`)
  expect(counters).toEqual(seen.map((_, i) => `Step ${i + 1} of ${seen.length}`))
}

test.describe('onboarding tour refresh — desktop mouse (#975)', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('walks the 1.3 step list in order, explains Stale, and completes the tour once', async ({ page }) => {
    const completions = await setUp(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const seen = await walk(page)
    const titles = seen.map((s) => s.title)
    // An admin who can comment, with an empty cell and a card: every step, in order, numbered 1 to 8 with no gap.
    expect(titles).toEqual(ORDER)
    expectGaplessCounter(seen)
    const all = seen.map((s) => s.body).join(' ')
    expect(all).not.toMatch(/Pan the board|Hold Space/)
    expect(all).toContain('View sets how much each card shows: Comfortable, Standard, or Dense.')
    expect(seen.find((s) => s.title === 'Column menu')!.body).toBe("After the tour, point at a column's name to show its ⋮ menu. It lets you rename the column, change its settings, or delete it.")
    if (titles.includes('Filter to focus')) expect(all).toContain('Stale marks cards that have sat in one column too long.')
    await expect(page.getByTestId('onboarding-tour')).toBeHidden()
    await expect.poll(() => completions).toEqual([{ has_completed_tour: true }])
  })
})

test.describe('onboarding tour refresh — 390px touch phone (#975, #3261)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('no step names a keyboard key, and the tour completes once', async ({ page }) => {
    const completions = await setUp(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const seen = await walk(page)
    const titles = seen.map((s) => s.title)
    // A phone draws no lane header to spotlight, so the Swimlanes step is not in its list and the count has no gap.
    expect(titles).toEqual(ORDER.filter((t) => t !== 'Swimlanes group your work'))
    expectGaplessCounter(seen)
    expect(seen.find((s) => s.title === 'Add a card')!.body).toBe('After the tour, tap + Add card under a lane to add a card there.')
    for (const s of seen) {
      // "press and hold" is a touch gesture, not a key.
      expect(s.body, s.title).not.toMatch(/\bpress (?!and hold)|\bSpace\b|\bTab\b|\bEnter\b|keyboard/)
    }
    await expect(page.getByTestId('onboarding-tour')).toBeHidden()
    await expect.poll(() => completions).toEqual([{ has_completed_tour: true }])
  })
})
