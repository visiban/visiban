import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO, SWIMLANE } from './fixtures/board'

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
      body: JSON.stringify({ count: 12, offset: 0, page_size: 50, results: remaining, boards: FACETS }),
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
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, offset: 0, page_size: 50, results: [], boards: [] }) }),
    )
    await page.goto('/needs-reassignment')
    await expect(page.getByText('No cards need reassignment')).toBeVisible()
    await shoot(page, '10-needs-reassignment-empty-1440')
  })
})

// #3203 — the board wiring: the cue map reaches the card, Enter opens the card with focus on Assignee.
test.describe('Needs reassignment cue on the board (#3203)', () => {
  test('Enter on a flagged card opens it with focus on Assignee; Escape closes it and returns focus', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await routeAuth(page)
    const flagged = { ...CARD, id: 901, uid: 'n3203flag00', title: 'Flagged card', column: COLUMN_TODO.id, swimlane: SWIMLANE.id, position: 0, due_date: null, assignee: sam }
    const plain = { ...CARD, id: 902, uid: 'n3203plain0', title: 'Plain card', column: COLUMN_TODO.id, swimlane: SWIMLANE.id, position: 1, due_date: null, assignee: null }
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_FULL, cards: [flagged, plain] }) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/needs-reassignment/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 1, cards: [{ card_id: 901, reason: 'no_access' }] }) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
    for (const sub of ['extensions', 'references']) {
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/{901,902}/${sub}/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
      )
    }
    await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
      ws.send(JSON.stringify({ event: 'connected', data: {} }))
    })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const face = page.locator('[data-board-cell] [data-card-id="901"]')
    await expect(face).toBeVisible({ timeout: 10_000 })
    await expect(face.getByTestId('card-needs-reassignment')).toBeVisible()
    await face.focus()
    await page.keyboard.press('Enter')
    const assignee = page.locator('[data-fact-section="assignee"]').locator('button:not([disabled]), [role="combobox"]').first()
    await expect(page.locator('[data-fact-section="assignee"]')).toBeVisible()
    await expect(assignee).toBeFocused()
    // The request is consumed with the open: stepping away and back to the same card by another path
    // (Next, Previous) must not force focus onto Assignee again.
    await page.getByRole('button', { name: /^Next card/ }).click()
    await expect(page.getByText('Plain card').first()).toBeVisible()
    await page.getByRole('button', { name: /^Previous card/ }).click()
    // While the sheet swaps cards both sheets can be in the DOM for a beat, and a bare locator trips
    // strict mode on that transient pair. Match the flagged card's own section (its assignee is Sam).
    // Wait for the swap to settle (one section left) before the strict locator below: on a slow runner the
    // outgoing sheet lingers and both sheets can carry the flagged card's assignee for several polls.
    await expect(page.locator('[data-fact-section="assignee"]')).toHaveCount(1)
    const flaggedSection = page.locator('[data-fact-section="assignee"]').filter({ hasText: 'Sam Alvarez' })
    await expect(flaggedSection).toBeVisible()
    await expect(flaggedSection.locator('button:not([disabled]), [role="combobox"]').first()).not.toBeFocused()
    await expect(page.locator('[data-fact-section="assignee"]')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-fact-section="assignee"]')).toHaveCount(0)
    await expect(face).toBeFocused()
  })

  for (const role of ['admin', 'member'] as const) {
    test(`a link carrying the Needs reassignment filter, opened as ${role}`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      await routeAuth(page)
      const mk = (id: number, title: string, position: number) => ({ ...CARD, id, uid: `n3203lnk${id}`, title, column: COLUMN_TODO.id, swimlane: SWIMLANE.id, position, due_date: null, assignee: sam })
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_FULL, current_user_role: role, cards: [mk(911, 'Flagged link card', 0), mk(912, 'Fine link card', 1)] }) }),
      )
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/needs-reassignment/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 1, cards: [{ card_id: 911, reason: 'no_access' }] }) }),
      )
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
      )
      await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
        ws.send(JSON.stringify({ event: 'connected', data: {} }))
      })
      await page.goto(`/boards/${BOARD_FULL.id}?f_assignees=-2`)
      await expect(page.locator('[data-board-cell] [data-card-id="911"]')).toBeVisible({ timeout: 10_000 })
      if (role === 'admin') {
        await expect(page.locator('[data-board-cell] [data-card-id="912"]')).toHaveCount(0)
        await expect(page.getByText('Needs reassignment').first()).toBeVisible()
      } else {
        // Ignored for a non-admin: the board is unfiltered and no chip names the value.
        await expect(page.locator('[data-board-cell] [data-card-id="912"]')).toBeVisible()
        await expect(page.getByText('Needs reassignment')).toHaveCount(0)
      }
    })
  }
})
