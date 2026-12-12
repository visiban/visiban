import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'

// #3033 — the Needs reassignment queue (artboard 10). jsdom has no layout, so the phone
// stacking, touch targets and sideways scroll are measured here; screenshots for the MR's
// design-vs-build comparison go to SHOT_DIR (untracked).

const SHOT_DIR = process.env.SHOT_DIR ?? 'test-results/3033-shots'

const u = (id: number, display_name: string) => ({ id, username: display_name.split(' ')[0].toLowerCase(), display_name, avatar_url: '' })
const sam = u(21, 'Sam Alvarez')
const omar = u(22, 'Omar Haddad')
const lee = u(23, 'Lee Kim')
const ana = u(24, 'Ana Ortiz')
const B1 = { id: 7, name: 'Cluster upgrades 2026' }
const B2 = { id: 8, name: 'Incident follow-ups' }
const B3 = { id: 9, name: 'On-call rotation' }

const ROWS = [
  { card: { id: 101, title: 'Upgrade control plane to 1.31' }, board: B1, assignee: sam, reason: 'no_access' },
  { card: { id: 102, title: 'Drain legacy node pool' }, board: B1, assignee: sam, reason: 'no_access' },
  { card: { id: 201, title: 'Postmortem: failed etcd restore' }, board: B2, assignee: omar, reason: 'no_access' },
  { card: { id: 202, title: 'Add alert for disk pressure' }, board: B2, assignee: omar, reason: 'view_only' },
  { card: { id: 301, title: 'Weekend on-call handoff notes' }, board: B3, assignee: lee, reason: 'no_access' },
  { card: { id: 103, title: 'Renew cluster certificates' }, board: B1, assignee: ana, reason: 'no_access' },
]
const FACETS = [{ ...B1, count: 5 }, { ...B2, count: 4 }, { ...B3, count: 3 }]

const roster = [
  { id: 1, user: u(31, 'Priya Shah'), role: 'member' },
  { id: 2, user: u(32, 'Diego Ruiz'), role: 'admin' },
  { id: 3, user: u(33, 'Vic Viewer'), role: 'viewer' },
]

async function open(page: Page, width: number, height: number, rows = ROWS) {
  await page.setViewportSize({ width, height })
  await routeAuth(page)
  let remaining = [...rows]
  await page.route(/\/api\/v1\/needs-reassignment\/(\?.*)?$/, (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ count: 12, page: 1, page_size: 50, results: remaining, boards: FACETS }),
    }),
  )
  await page.route('**/api/v1/needs-reassignment/assign/', async (route) => {
    const body = route.request().postDataJSON() as { card_ids: number[]; assignee_id: number | null }
    remaining = remaining.filter((r) => !body.card_ids.includes(r.card.id))
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ results: body.card_ids.map((card_id) => ({ card_id, status: 'assigned', code: null })) }),
    })
  })
  await page.route(/\/api\/v1\/boards\/\d+\/full\/$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ members: roster }) }),
  )
  await page.goto('/needs-reassignment')
  await expect(page.getByRole('heading', { name: 'Needs reassignment', level: 2 })).toBeVisible()
  await expect(page.getByTestId('needs-reassignment-row')).toHaveCount(rows.length)
}

async function shoot(page: Page, name: string) {
  // Buttons and chips animate color and opacity; a shot mid-transition shows the wrong state.
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' })
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      document.documentElement.setAttribute('data-theme', t)
      document.documentElement.classList.toggle('dark', t === 'dark')
    }, theme)
    await page.screenshot({ path: `${SHOT_DIR}/${name}-${theme}.png` })
  }
}

test.describe('Needs reassignment queue (#3033)', () => {
  test('desktop matches the artboard regions and reassigns a row', async ({ page }) => {
    await open(page, 1440, 800)
    await expect(page.getByTestId('needs-reassignment-count')).toHaveText('12 cards')
    await expect(page.getByRole('button', { name: 'Assign all to…' })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'All 12' })).toHaveAttribute('aria-pressed', 'true')
    for (const h of ['Card', 'Board', 'Was assigned to']) await expect(page.getByRole('columnheader', { name: h, exact: true })).toBeVisible()
    // One row per line at desktop width: the Reassign button sits on the title's line.
    const row = page.getByTestId('needs-reassignment-row').first()
    const title = (await row.getByText('Upgrade control plane to 1.31').boundingBox())!
    const btn = (await row.getByRole('button', { name: /^Reassign / }).boundingBox())!
    expect(Math.abs(title.y + title.height / 2 - (btn.y + btn.height / 2))).toBeLessThan(6)
    await shoot(page, '10-needs-reassignment-1440')

    await row.getByRole('button', { name: /^Reassign / }).click()
    const dialog = page.getByRole('dialog', { name: 'Reassign “Upgrade control plane to 1.31”' })
    await expect(dialog.getByRole('button', { name: 'Priya Shah' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Vic Viewer' })).toHaveCount(0)
    const posted = page.waitForRequest('**/api/v1/needs-reassignment/assign/')
    await dialog.getByRole('button', { name: 'Diego Ruiz' }).click()
    expect((await posted).postDataJSON()).toEqual({ card_ids: [101], assignee_id: 32 })
    await expect(page.getByText('Reassigned 1 card.')).toBeVisible()
    await expect(page.getByTestId('needs-reassignment-row')).toHaveCount(5)
  })

  for (const width of [390, 320, 768]) {
    test(`stacks rows at ${width}px with 44px touch targets and no sideways scroll`, async ({ page }) => {
      await open(page, width, 844)
      const main = page.locator('main main')
      expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      const row = page.getByTestId('needs-reassignment-row').first()
      const btn = row.getByRole('button', { name: /^Reassign / })
      const box = (await btn.boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(44)
      const cb = (await row.getByTestId('needs-reassignment-select').boundingBox())!
      expect(Math.min(cb.width, cb.height)).toBeGreaterThanOrEqual(44)
      {
        // Stacked: the button sits below the title, not beside it.
        const title = (await row.getByText('Upgrade control plane to 1.31').boundingBox())!
        expect(box.y).toBeGreaterThan(title.y + title.height)
      }
      await shoot(page, `10-needs-reassignment-${width}`)
    })
  }

  test('empty queue', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await routeAuth(page)
    await page.route(/\/api\/v1\/needs-reassignment\/(\?.*)?$/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, page: 1, page_size: 50, results: [], boards: [] }) }),
    )
    await page.goto('/needs-reassignment')
    await expect(page.getByText('No cards need reassignment')).toBeVisible()
    await shoot(page, '10-needs-reassignment-empty-1440')
  })
})
