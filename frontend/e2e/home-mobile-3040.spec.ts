import type { Page, Locator } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { BOARD_LIST_ITEM } from './fixtures/board'
import { routeAuth } from './helpers'

// #3040: phones and tablets are near first class on Home. Order of the sections, signals on
// phone rows and 44px hit areas wherever the pointer is coarse; a fine pointer is unchanged.

const BOARDS = Array.from({ length: 14 }, (_, i) => ({
  ...BOARD_LIST_ITEM,
  id: i + 1,
  uid: `board${String(i + 1).padStart(5, '0')}x`,
  name: `Platform operations board ${i + 1}`,
  // Boards 1-6 have auto health on; the rest are off. Live counts (#3186) do not depend on it.
  health_auto_enabled: i < 6,
  health_computed_counts: i < 6 ? { stale: 12 + i, blocked: 3, overdue: 0 } : null,
}))

/** Live counts (#3186): boards 1-6 are flagged (more than either Needs attention cap), the rest are clear. */
const COUNTS = {
  computed_at: '2026-12-16T10:42:00Z',
  results: BOARDS.map((b, i) => ({ board: b.id, stale: i < 6 ? 12 + i : 0, blocked: i < 6 ? 3 : 0 })),
}

const GROUPS = Array.from({ length: 6 }, (_, i) => ({
  id: i + 1,
  name: `Group ${i + 1}`,
  slug: `group-${i + 1}`,
  parent: null,
  parent_name: null,
  owner: BOARD_LIST_ITEM.owner,
  member_preview: [BOARD_LIST_ITEM.owner],
  member_count: 1,
  board_count: 1,
  subgroup_count: 0,
  navigation_only: false,
  // Starred, so the Your groups card's Starred list (#3029) is long enough for its Show all toggle.
  is_starred: true,
}))

const list = (results: unknown[]) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ count: results.length, next: null, previous: null, results }),
})

test.beforeEach(async ({ page }) => {
  await routeAuth(page)
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (route) => route.fulfill(list(BOARDS)))
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (route) => route.fulfill(list(GROUPS)))
  await page.route(/\/api\/v1\/boards\/attention-counts\/\?/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(COUNTS) }))
  await page.addInitScript(() => {
    localStorage.setItem('user:prefs:recent-boards:1', JSON.stringify([{ id: 1, name: 'Platform operations board 1' }]))
  })
})

async function openHome(page: Page) {
  await page.goto('/')
  await expect(page.getByRole('region', { name: 'All boards' }).getByRole('listitem')).toHaveCount(BOARDS.length)
  await expect(page.getByRole('region', { name: 'Your groups' }).getByRole('list', { name: 'Starred' }).getByRole('listitem')).toHaveCount(5)
}

const box = async (locator: Locator) => (await locator.boundingBox())!

/** Every control the issue names, keyed by a name for the failure message. */
function controls(page: Page, width: number): Record<string, Locator> {
  const banner = page.getByRole('banner')
  const row = page.getByRole('region', { name: 'All boards' }).getByRole('listitem').first()
  const found: Record<string, Locator> = {
    menu: banner.getByRole('button', { name: 'Open navigation' }),
    search: banner.getByRole('button', { name: /^Search boards and groups/ }),
    import: banner.getByRole('button', { name: 'Import' }),
    bell: banner.getByRole('button', { name: /^Notifications/ }),
    account: banner.getByRole('button', { name: /Account menu/ }),
    newGroup: page.getByRole('button', { name: 'New group', exact: true }),
    showAllAttention: page.getByRole('button', { name: 'Show all 6' }).first(),
    showAllGroups: page.getByRole('button', { name: 'Show all 6' }).last(),
    overflow: row.getByRole('button', { name: /^More actions for/ }),
    boardName: row.getByRole('button', { name: /^Platform operations board/ }),
  }
  // Below 640 New board is the floating button, outside the header.
  found.newBoard = (width >= 640 ? banner : page).getByRole('button', { name: 'New board', exact: true })
  if (width >= 640) {
    found.star = row.getByRole('button', { name: /^(Star|Unstar) / })
    found.filterPill = page.getByRole('button', { name: /^All \d+$/ })
  }
  return found
}

for (const [width, height] of [[390, 844], [768, 1024]] as const) {
  test.describe(`touch at ${width}px`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true })

    test('lists Needs attention above All boards, capped at three', async ({ page }) => {
      await openHome(page)
      const tops: number[] = []
      for (const name of ['Jump back in', 'My cards', 'Needs attention', 'All boards', 'Your groups']) {
        tops.push((await box(page.getByRole('region', { name }))).y)
      }
      expect((await box(page.getByRole('heading', { name: /^Good / }))).y).toBeLessThan(tops[0])
      expect(tops).toEqual([...tops].sort((a, b) => a - b))
      await expect(page.getByRole('region', { name: 'Needs attention' }).getByRole('listitem')).toHaveCount(3)
    })

    test('gives every control a 44px hit area', async ({ page }) => {
      await openHome(page)
      for (const [name, control] of Object.entries(controls(page, width))) {
        const size = await box(control)
        expect.soft(size.width, `${name} width`).toBeGreaterThanOrEqual(44)
        expect.soft(size.height, `${name} height`).toBeGreaterThanOrEqual(44)
      }
    })

    test('gives the header panels 44px rows', async ({ page }) => {
      await openHome(page)
      const banner = page.getByRole('banner')
      await banner.getByRole('button', { name: /^Notifications/ }).tap()
      expect((await box(page.getByRole('button', { name: 'Mark all read' }))).height).toBeGreaterThanOrEqual(44)
      await banner.getByRole('button', { name: /Account menu/ }).tap()
      for (const item of [page.getByRole('menuitem').first(), page.getByRole('menuitemradio').first()]) {
        expect((await box(item)).height).toBeGreaterThanOrEqual(44)
      }
    })

    test('opens the notifications panel clear of the bell', async ({ page }) => {
      await openHome(page)
      const bell = page.getByRole('banner').getByRole('button', { name: /^Notifications/ })
      await bell.tap()
      const panel = page.getByRole('button', { name: 'Mark all read' })
      const bellBox = await box(bell)
      expect((await box(panel)).y).toBeGreaterThanOrEqual(bellBox.y + bellBox.height)
    })
  })
}

test.describe('phone rows', () => {
  test.use({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true })

  test('show the live stale and blocked counts on every row, auto health or not (#3186)', async ({ page }) => {
    await openHome(page)
    const rows = page.getByRole('region', { name: 'All boards' }).getByRole('listitem')
    await expect(rows.filter({ hasText: 'Platform operations board 1' }).first()).toContainText('12 stale')
    await expect(rows.filter({ hasText: 'Platform operations board 14' })).toContainText('0 stale')
    await expect(page.getByText(/no data/)).toHaveCount(0)
    // One freshness line for the page; the phone keeps it short.
    await expect(page.getByTestId('counts-freshness')).toContainText(/^Stale and blocked counts as of /)
    await expect(page.getByText('Auto health statuses update once a day.')).toBeHidden()
  })
})

for (const width of [320, 640]) {
  test.describe(`touch at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true })

    test('keeps every control inside the screen', async ({ page }) => {
      await openHome(page)
      // The shell clips overflow, so a page scrollWidth check cannot fail: measure each box.
      const outside = await page.locator('header[role="banner"], main').evaluateAll((roots) => roots
        .flatMap((root) => Array.from(root.querySelectorAll('button, a, select, li, li span')))
        // Jump back in is a sideways scroller on phones, by design.
        .filter((el) => !el.closest('[aria-labelledby="home-jump-heading"]'))
        .map((el) => ({ name: el.getAttribute('aria-label') ?? el.textContent ?? '', box: el.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 1 && (box.left < -0.5 || box.right > window.innerWidth + 0.5))
        .map(({ name }) => name))
      expect(outside).toEqual([])
      const search = page.getByRole('banner').getByRole('button', { name: /^Search boards and groups/ })
      expect((await box(search)).width).toBeGreaterThanOrEqual(44)
    })
  })
}

test.describe('fine pointer at 1280px', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('keeps the desktop sizes and the side column', async ({ page }) => {
    await openHome(page)
    const found = controls(page, 1280)
    // The page heading has no New group from lg: it sits in the Your groups card.
    const heights: Record<string, number> = { menu: 36, search: 38, import: 36, newBoard: 36, bell: 24, account: 32, newGroup: 36, showAllAttention: 36, showAllGroups: 36, overflow: 36, star: 36, filterPill: 34 }
    found.showAllAttention = page.getByRole('region', { name: 'Needs attention' }).getByRole('button', { name: 'Show all 6' })
    for (const [name, height] of Object.entries(heights)) {
      expect.soft((await box(found[name])).height, `${name} height`).toBe(height)
    }
    for (const [name, width] of Object.entries({ bell: 24, account: 32, overflow: 36, star: 36 })) {
      expect.soft((await box(found[name])).width, `${name} width`).toBe(width)
    }
    const boards = await box(page.getByRole('region', { name: 'All boards' }))
    const attention = await box(page.getByRole('region', { name: 'Needs attention' }))
    expect(attention.x).toBeGreaterThanOrEqual(boards.x + boards.width)
    await expect(page.getByRole('region', { name: 'Needs attention' }).getByRole('listitem')).toHaveCount(5)
    await expect(page.getByText('Auto health statuses update once a day.')).toBeVisible()
  })
})

// #3028: a manual status beside counts says so as visible text, without widening the column or
// overflowing the view at any width.
for (const width of [1280, 768, 390, 320]) {
  test(`provenance caption fits at ${width}px`, async ({ page }) => {
    const boards = BOARDS.map((b, i) => (i === 0 ? { ...b, effective_health_status: 'on_track', health_status_origin: 'manual' } : b))
    await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (route) => route.fulfill(list(boards)))
    await page.setViewportSize({ width, height: 900 })
    await openHome(page)
    const rows = page.getByRole('region', { name: 'All boards' }).getByRole('listitem')
    const caption = rows.first().getByText('set by hand')
    await expect(caption).toBeVisible()
    await expect(rows.nth(1).getByText('set by hand')).toHaveCount(0)
    const tile = page.getByRole('region', { name: 'Jump back in' }).getByRole('button').first()
    await expect(tile.getByText('set by hand')).toBeVisible()
    const view = page.viewportSize()!.width
    for (const el of [caption, tile.getByText('set by hand')]) {
      const b = await box(el)
      expect(b.x).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width).toBeLessThanOrEqual(view)
    }
    if (width >= 1280) expect((await box(caption)).width).toBeLessThanOrEqual(144)
  })
}

// #3028: a long group name wraps inside the status column; it never widens it, squeezes the name
// column or overflows the row. The baseline is the SAME board loaded with a computed origin (no
// caption), so the caption is the only difference: comparing against a different board measured
// font-dependent differences between the boards instead (red in CI at 390px, green locally).
for (const width of [1280, 1024, 768, 640, 390, 320]) {
  test(`long inherited caption keeps the row intact at ${width}px`, async ({ page }) => {
    const source = { id: 9, name: 'Platform Engineering Leadership Group', changed_at: null }
    const serve = (origin: 'computed' | 'inherited') => {
      const boards = BOARDS.map((b, i) => (i === 0
        ? {
            ...b,
            effective_health_status: 'on_track',
            health_status_origin: origin,
            ...(origin === 'inherited' ? { health_status_source: source } : {}),
          }
        : b))
      return page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (route) => route.fulfill(list(boards)))
    }
    await page.setViewportSize({ width, height: 900 })
    const firstRow = () => page.getByRole('region', { name: 'All boards' }).getByRole('listitem').first()
    const measure = async () => {
      const row = firstRow()
      const name = await box(row.getByRole('button', { name: /^Platform operations board 1/ }))
      const column = await box(row.getByText(/^Updated /).locator('xpath=..'))
      return { name: name.width, column: column.width }
    }

    await serve('computed')
    await openHome(page)
    await expect(firstRow().getByText(/inherited from|set by hand/)).toHaveCount(0)
    const plain = await measure()

    await serve('inherited')
    await openHome(page)
    const row = firstRow()
    const caption = row.getByText(/inherited from/)
    await expect(caption).toBeVisible()
    expect((await box(caption)).height).toBeGreaterThanOrEqual(12)
    const withCaption = await measure()
    expect(Math.abs(withCaption.column - plain.column)).toBeLessThanOrEqual(1)
    expect(withCaption.name).toBeGreaterThanOrEqual(plain.name - 1)
    expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
}
