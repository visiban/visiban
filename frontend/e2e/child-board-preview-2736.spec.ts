import { test, expect, type Page } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// The Children tab's "Preview board" well (#2736, option D): expand fetches the child board's /full/ and one page
// of movements (archive events excluded) once, Esc collapses it and returns focus to the toggle, and Open board (or O in the well) is the
// only navigation. Every state is pinned in Vitest (childBoardPreview2736.test.tsx); this covers the real page.
const PARENT_CARD = {
  ...CARD, title: 'Launch plan',
  children_rollup: { visible: true, total: 2, done: 1, doing: 1, todo: 0, blocked: 0, last_moved_at: new Date(Date.now() - 2 * 3_600_000).toISOString() },
}
const PARENT_BOARD = { ...BOARD_FULL, cards_can_have_children: true, cards: [PARENT_CARD] }
const [first, ...rest] = BOARD_FULL.columns
const done = rest[rest.length - 1] ?? first
const CHILD_BOARD = {
  ...BOARD_FULL, id: 7, uid: 'board000007', name: 'Delivery',
  columns: BOARD_FULL.columns.map((c) => (c.id === done.id ? { ...c, is_done: true } : { ...c, is_done: false })),
  cards: [
    { ...CARD, id: 10, uid: 'card000010c', title: 'Pen-test scoping call', column: first.id },
    { ...CARD, id: 11, uid: 'card000011c', title: 'Contract', column: done.id },
    { ...CARD, id: 20, uid: 'card000020c', title: 'Firewall review', column: first.id, blocked_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), is_blocked: true },
  ],
}
const childRow = (id: number, title: string, column_id: number) => ({
  id, title, board_id: 7, column_id, column_name: '', swimlane_id: 1, swimlane_name: 'Lane', archived: false,
  position: id, assignee: null, blocked: false, blocked_at: null, priority: 'low', due_date: null, labels: [],
})
const CHILDREN = {
  count: 2, visible: true, offset: 0, limit: 50,
  results: [childRow(10, 'Pen-test scoping call', first.id), childRow(11, 'Contract', done.id)],
  board: {
    id: 7, name: 'Delivery', role: 'member', enforce_wip_limits: false, enforce_wip_hard: false,
    columns: CHILD_BOARD.columns.map((c) => ({ id: c.id, name: c.name, color: c.color, wip_limit: c.wip_limit, is_done: c.is_done, card_count: 1 })),
  },
}
const MOVES = {
  count: 1, offset: 0, page_size: 50,
  results: [{
    id: 1, card_uid: 'card000011c', card_title: 'Contract', from_column: first.id, from_column_name: first.name, from_column_uid: '',
    to_column: done.id, to_column_name: done.name, to_column_uid: '', from_swimlane: null, from_swimlane_name: '', from_swimlane_uid: '',
    to_swimlane: null, to_swimlane_name: '', to_swimlane_uid: '', moved_by: { id: 2, username: 'jordan', display_name: 'Jordan', avatar_url: '' },
    moved_at: new Date(Date.now() - 3_600_000).toISOString(), notes: '',
  }],
}

// The same measure as card-children-tab.spec.ts (copied there and in parent-filter-surfaces.spec.ts too).
/**
 * Lowest WCAG contrast ratio among the visible text in `root`: each element with its own text node, its
 * computed color against the first opaque background up the tree. Colors are normalized through a canvas,
 * so any CSS color syntax resolves.
 */
async function lowestContrast(root: import('@playwright/test').Locator) {
  return root.evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d')!
    const rgba = (c: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1)
      const d = ctx.getImageData(0, 0, 1, 1).data
      return [d[0], d[1], d[2], d[3] / 255]
    }
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const bgOf = (n: Element | null): number[] => {
      for (let e = n; e; e = e.parentElement) {
        const c = rgba(getComputedStyle(e).backgroundColor)
        if (c[3] > 0.95) return c
      }
      return rgba(getComputedStyle(document.body).backgroundColor)
    }
    let worst = { ratio: 21, text: '' }
    for (const e of [el, ...Array.from(el.querySelectorAll('*'))]) {
      const own = Array.from(e.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim())
      if (!own) continue
      const cs = getComputedStyle(e)
      if (cs.visibility === 'hidden' || cs.display === 'none' || (e as HTMLElement).offsetParent === null && cs.position !== 'fixed') continue
      if (e.closest('.sr-only,[aria-hidden="true"]')) continue
      if ((e as HTMLButtonElement).disabled || e.closest('[aria-disabled="true"]')) continue
      const fg = rgba(cs.color)
      const bg = bgOf(e)
      const mixed = fg.slice(0, 3).map((v, i) => v * fg[3] + bg[i] * (1 - fg[3]))
      const [a, b] = [lum(mixed), lum(bg)].sort((x, y) => y - x)
      const ratio = (a + 0.05) / (b + 0.05)
      if (ratio < worst.ratio) worst = { ratio, text: e.textContent!.trim().slice(0, 40) }
    }
    return worst
  })
}

async function setup(page: Page) {
  await routeAuth(page)
  await routeBoard(page, PARENT_BOARD as typeof BOARD_FULL)
  await routeBoard(page, CHILD_BOARD as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  )
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/timeline\//, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, results: [] }) }),
  )
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/children\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CHILDREN) }),
  )
  const counts = { full: 0, movements: 0 }
  page.on('request', (r) => {
    if (/\/api\/v1\/boards\/7\/full\/$/.test(r.url())) counts.full += 1
    if (/\/api\/v1\/boards\/7\/movements\/\?/.test(r.url())) counts.movements += 1
  })
  await page.route(/\/api\/v1\/boards\/7\/movements\/\?.*$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOVES) }),
  )
  return counts
}

for (const width of [880, 390]) {
  test(`preview well: expand, Esc and Open board at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const counts = await setup(page)
    await page.goto(`/boards/${PARENT_BOARD.id}?card=${CARD.id}&tab=children`)
    const tab = page.getByTestId('card-children-tab')
    await expect(tab).toBeVisible({ timeout: 10_000 })
    await expect(tab.getByTestId('child-board-group-header')).toContainText('1 of 2 done · moved 2h ago')
    expect(counts.full, 'nothing fetched before the click').toBe(0)

    const toggle = tab.getByRole('button', { name: 'Preview board' })
    if (width <= 640) expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await toggle.focus()
    await page.keyboard.press('Enter')
    const well = tab.getByRole('region', { name: 'Preview of Delivery' })
    await expect(well).toContainText('Whole board · Preview of Delivery')
    await expect(well).toContainText('1 of 3 done · 33%')
    await expect(well).toContainText('Firewall review')
    await expect(well.getByTestId('preview-moves')).toContainText('Contract')
    await expect(well.getByTestId('preview-moves')).toContainText('Jordan')
    expect(counts.full).toBe(1)
    expect(counts.movements).toBe(1)
    const box = await well.boundingBox()
    const tabBox = await tab.boundingBox()
    expect(box!.width, 'the well is full width').toBeGreaterThan(tabBox!.width - 4)
    expect(await tab.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme)
      const worst = await lowestContrast(tab)
      console.log(`contrast-2736 ${width} ${scheme} ${worst.ratio.toFixed(2)} "${worst.text}"`)
      expect(worst.ratio, `lowest contrast ${worst.ratio.toFixed(2)} on "${worst.text}" (${width}px ${scheme})`).toBeGreaterThanOrEqual(4.5)
    }

    // Esc inside the well collapses it and returns focus to the toggle; the card sheet stays open.
    await well.getByRole('button', { name: 'Refresh' }).focus()
    await page.keyboard.press('Escape')
    await expect(well).toHaveCount(0)
    await expect(tab.getByRole('button', { name: 'Preview board' })).toBeFocused()
    await expect(tab).toBeVisible()

    // Re-expanding reuses the read; O inside the well opens the board.
    await page.keyboard.press('Enter')
    await expect(well).toContainText('1 of 3 done')
    expect(counts.full).toBe(1)
    await well.getByRole('link', { name: /Open board/ }).focus()
    await page.keyboard.press('o')
    await expect(page).toHaveURL(/\/boards\/7(\?|$)/)
  })
}

test('preview well: Open board button navigates to the child board', async ({ page }) => {
  await setup(page)
  await page.goto(`/boards/${PARENT_BOARD.id}?card=${CARD.id}&tab=children`)
  const tab = page.getByTestId('card-children-tab')
  await tab.getByRole('button', { name: 'Preview board' }).click({ timeout: 10_000 })
  const well = tab.getByRole('region', { name: 'Preview of Delivery' })
  await expect(well).toContainText('1 of 3 done')
  await well.getByRole('link', { name: /Open board/ }).click()
  await expect(page).toHaveURL(/\/boards\/7(\?|$)/)
})
