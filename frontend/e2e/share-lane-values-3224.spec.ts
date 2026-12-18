import { test, expect } from './fixtures/test'
import { routeAuth } from './helpers'

// #3224 — swimlane values on the public share page. Eight opted-in values (one with a 24-character
// label and a long formatted number) must stay inside the 160px label panel on desktop and inside the
// lane header card on a phone, at 1440, 768, 390 and 320 wide, with +N closed and open. The page reads
// the share payload only: no request may reach the authenticated computed-values endpoint.

const TOKEN = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b' // gitleaks:allow -- fake share token for a mocked route, not a credential

const LABELS = ['Seats total', 'Average deal', 'Renewal value this year', 'Smallest deal', 'Open seats', 'Deals counted', 'Pipeline sum', 'Upsell total']
const AGGREGATES = ['sum', 'average', 'max', 'min', 'sum', 'count', 'sum', 'sum'] as const

const LANES = [0, 1].map((i) => ({
  id: 10 + i, uid: `lane${i}`, name: i === 0 ? 'Enterprise accounts' : 'Self-serve', position: i,
  color: '#3B82F6', is_collapsed: false, created_at: '',
}))

const BOARD = {
  uid: 'shareuid3224',
  name: 'Shared revenue board',
  columns: [
    { id: 1, uid: 'col1', name: 'Todo', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: false, is_done: false },
    { id: 2, uid: 'col2', name: 'Done', position: 1, color: '#10B981', wip_limit: null, weight_limit: null, allow_card_creation: false, is_done: true },
  ],
  swimlanes: LANES,
  labels: [],
  cards: LANES.map((lane, i) => ({
    uid: `card${i}`, column: 1, swimlane: lane.id, title: `Deal ${i + 1}`, priority: 'medium', assignee: null,
    labels: [], due_date: null, weight: null, position: 0, last_moved_at: null, checklist_total: 0,
    checklist_done: 0, is_stale: false, blocker_count: 0,
  })),
  computed_values: LABELS.map((label, i) => ({
    uid: `cv${i}`, label, aggregate: AGGREGATES[i],
    number_format: AGGREGATES[i] === 'count' ? null : { number_prefix: '$', number_suffix: ' USD', number_decimals: 2 },
    lanes: LANES.map((lane) => ({ swimlane_id: lane.id, value: AGGREGATES[i] === 'count' ? 12 : 1234567.89 + i, cards: 12, without_number: 1 })),
  })),
}

const WIDTHS = [1440, 768, 390, 320]

for (const width of WIDTHS) {
  test(`share lane values stay inside their lane at ${width}px`, async ({ page }) => {
    const valueRequests: string[] = []
    page.on('request', (r) => { if (r.url().includes('/computed-values/')) valueRequests.push(r.url()) })
    // Signed in on purpose: a visitor's session must not widen what the share page shows (#3224 R13).
    await routeAuth(page)
    await page.route(`**/api/share/${TOKEN}/`, (route) => route.fulfill({ json: BOARD }))
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/share/${TOKEN}`)

    const lane = LANES[0].name
    const group = page.getByRole('group', { name: `Swimlane values for ${lane}` })
    await expect(group).toBeVisible()
    // +N closed: two values and the pill.
    await expect(group.getByTestId('swimlane-value')).toHaveCount(2)
    await group.getByRole('button', { name: `Show 6 more values for ${lane}` }).click()
    await expect(group.getByTestId('swimlane-value')).toHaveCount(8)
    await expect(group).toContainText('Renewal value this year')

    const phone = (await group.getAttribute('data-testid')) === 'phone-lane-values'
    // The container the values must fit: the label panel on desktop, the lane header card on a phone.
    const container = phone
      ? page.getByRole('region', { name: lane }).locator('> div').first()
      : group.locator('xpath=..')
    const box = await container.boundingBox()
    expect(box).not.toBeNull()
    if (!phone) expect(Math.round(box!.width)).toBeLessThanOrEqual(160)
    for (const value of await group.getByTestId('swimlane-value').all()) {
      const v = await value.boundingBox()
      expect(v!.x).toBeGreaterThanOrEqual(box!.x - 0.5)
      expect(v!.x + v!.width).toBeLessThanOrEqual(box!.x + box!.width + 0.5)
    }
    // No horizontal overflow inside the values group either.
    const overflow = await group.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
    expect(valueRequests).toEqual([])
  })
}
