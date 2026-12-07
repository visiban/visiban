import type { Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, COLUMN_DONE, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// The commitment point's edge bar (#2931): a 2px --primary bar in the separator left of the
// commitment column, 4px out from its edge, on the header and every lane row, stopping at lane
// bands. jsdom has no layout, so the geometry and the hit-testing (the bar never takes the
// pointer from the separator's resize / insert) are proven here. No screenshot: the board's
// visual baselines (board-redesign.spec.ts) carry no commitment column on purpose.
//
// The board's own fixture sets `commitment_column_uid`; the shared redesign fixture does not.

const DISCOVERY = {
  ...COLUMN_TODO, id: 3, uid: 'col0000003g', name: 'Discovery', position: 1, color: '#10B981',
  // A gated stage (#1102): one track, two sub-columns, a dashed divider between them.
  sub_columns: [{ id: 31, uid: 'sub000031a', name: 'Doing', position: 0 }, { id: 32, uid: 'sub000032b', name: 'Review', position: 1 }],
  tracks: [],
}
const DEMO = { ...COLUMN_TODO, id: 4, uid: 'col0000004m', name: 'Demo', position: 2, color: '#F59E0B' }
const DONE = { ...COLUMN_DONE, position: 3 }
const LANE_B = { ...SWIMLANE, id: 2, uid: 'swim000002b', name: 'Second', position: 1 }

function boardWith(commitmentUid: string | null) {
  return {
    ...BOARD_FULL,
    columns: [{ ...COLUMN_TODO, sub_columns: [], tracks: [] }, DISCOVERY, { ...DEMO, sub_columns: [], tracks: [] }, { ...DONE, sub_columns: [], tracks: [] }],
    swimlanes: [SWIMLANE, LANE_B],
    commitment_column_uid: commitmentUid,
  }
}

async function open(page: Page, commitmentUid: string | null, prefs?: Record<string, unknown>) {
  const board = boardWith(commitmentUid)
  if (prefs) {
    await page.addInitScript(([key, value]) => { localStorage.setItem(key, value) }, [`board:${board.id}:view-prefs`, JSON.stringify(prefs)] as const)
  }
  await routeAuth(page)
  await routeBoard(page, board)
  await page.goto(`/boards/${board.id}`)
  await expect(page.getByTestId('board-header-row')).toBeVisible({ timeout: 10_000 })
}

interface Box { x: number; y: number; width: number; height: number }

/** Every bar's visible 2px line, as boxes. */
async function barLines(page: Page): Promise<Box[]> {
  return page.getByTestId('commitment-bar').evaluateAll((els) => els.map((el) => {
    const r = (el.firstElementChild as HTMLElement).getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }))
}

/** The header card of a column, found from its collapse chevron. */
async function headerCard(page: Page, name: string): Promise<Box> {
  const box = await page.locator(`button[aria-label="Collapse column ${name}"]`).evaluate((btn) => {
    const r = btn.closest('.group\\/col')!.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  })
  return box
}

const centerX = (b: Box) => b.x + b.width / 2

test.describe('commitment point edge bar (#2931)', () => {
  test.use({ viewport: { width: 1400, height: 900 } })

  test('no commitment point draws no bar', async ({ page }) => {
    await open(page, null)
    await expect(page.getByTestId('commitment-bar')).toHaveCount(0)
  })

  test('a done column draws no bar', async ({ page }) => {
    await open(page, DONE.uid)
    await expect(page.getByTestId('commitment-bar')).toHaveCount(0)
  })

  test('a middle column: a 2px bar 4px left of the column, on the header and every lane, stopping at bands', async ({ page }) => {
    await open(page, DEMO.uid)
    // Header + two expanded lanes.
    await expect(page.getByTestId('commitment-bar')).toHaveCount(3)
    const lines = await barLines(page)
    const card = await headerCard(page, 'Demo')
    for (const line of lines) {
      expect(line.width).toBeCloseTo(2, 1)
      // Centered 4px out from the column's left edge.
      expect(Math.abs(centerX(line) - (card.x - 4))).toBeLessThanOrEqual(0.75)
    }
    // The header bar spans the header card, border edge to border edge.
    const head = lines.find((l) => l.y < card.y + card.height)!
    expect(Math.abs(head.y - card.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(head.y + head.height - (card.y + card.height))).toBeLessThanOrEqual(1)
    // The lane bars span their lane's cells, and never enter a lane band.
    const cells = await page.locator('[data-board-cell][data-column-id="4"]').evaluateAll((els) => els.map((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }))
    expect(cells).toHaveLength(2)
    for (const cell of cells) {
      const line = lines.find((l) => l.y <= cell.y + 1 && l.y + l.height >= cell.y + cell.height - 1)
      expect(line, `a bar alongside the cell at y=${cell.y}`).toBeTruthy()
    }
    const bands = await page.getByTestId('swimlane-band').evaluateAll((els) => els.map((el) => {
      const r = el.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom }
    }))
    expect(bands).toHaveLength(2)
    for (const band of bands) {
      for (const line of lines) {
        const overlap = Math.min(band.bottom, line.y + line.height) - Math.max(band.top, line.y)
        expect(overlap, 'a bar never crosses a lane band').toBeLessThanOrEqual(0.5)
      }
    }
  })

  test('the first column: the same 4px offset, in the board gutter', async ({ page }) => {
    await open(page, COLUMN_TODO.uid)
    await expect(page.getByTestId('commitment-bar')).toHaveCount(3)
    const lines = await barLines(page)
    const card = await headerCard(page, 'To Do')
    const grid = await page.getByTestId('board-grid').boundingBox()
    for (const line of lines) {
      expect(line.width).toBeCloseTo(2, 1)
      expect(Math.abs(centerX(line) - (card.x - 4))).toBeLessThanOrEqual(0.75)
      expect(line.x).toBeGreaterThanOrEqual(grid!.x)
    }
  })

  test('a split stage: one bar per row, at the stage\'s outer left edge, never between sub-columns', async ({ page }) => {
    await open(page, DISCOVERY.uid)
    await expect(page.getByTestId('commitment-bar')).toHaveCount(3)
    const lines = await barLines(page)
    const card = await headerCard(page, 'Discovery')
    for (const line of lines) {
      expect(Math.abs(centerX(line) - (card.x - 4))).toBeLessThanOrEqual(0.75)
      // Outside the stage: nothing drawn inside its header's x-range.
      expect(line.x + line.width).toBeLessThanOrEqual(card.x)
    }
  })

  test('a collapsed lane strip and a collapsed commitment column keep the bar', async ({ page }) => {
    await open(page, DEMO.uid, { collapsedSwimlaneIds: [LANE_B.id], collapsedColumnIds: [DEMO.id] })
    await expect(page.getByTestId('swimlane-collapsed-strip')).toHaveCount(1)
    // Header stub + expanded lane + collapsed strip.
    await expect(page.getByTestId('commitment-bar')).toHaveCount(3)
    const strip = await page.getByTestId('swimlane-collapsed-strip').boundingBox()
    const lines = await barLines(page)
    expect(lines.some((l) => l.y >= strip!.y - 1 && l.y + l.height <= strip!.y + strip!.height + 1)).toBe(true)
  })

  test('a hidden commitment column draws no bar', async ({ page }) => {
    await open(page, DEMO.uid, { hiddenColumnIds: [DEMO.id] })
    await expect(page.getByTestId('commitment-bar')).toHaveCount(0)
  })

  test('the separator, not the bar, takes the pointer: the "+" sits above it and a drag still resizes', async ({ page }) => {
    await open(page, DEMO.uid)
    const lines = await barLines(page)
    for (const line of lines) {
      const owner = await page.evaluate(([x, y]) => {
        const hit = document.elementFromPoint(x, y)
        if (!hit) return 'null'
        if (hit.closest('[data-testid="commitment-bar"]')) return 'bar'
        // The header's ColumnSeparator, or a lane row's separator (the cell's preceding sibling).
        return hit.closest('[data-testid="column-separator"]') || hit.closest('.cursor-col-resize, .cursor-pointer') ? 'separator' : hit.tagName
      }, [centerX(line), line.y + line.height / 2] as const)
      expect(owner).toBe('separator')
    }
    // Hover over the bar in the header: the admin "+" appears, layered above the bar.
    const head = lines[0]
    await page.mouse.move(centerX(head), head.y + head.height / 2)
    const z = await page.getByTestId('commitment-bar').first().evaluate((bar) => {
      const plus = bar.parentElement!.querySelector('.z-\\[2\\]')
      return { bar: getComputedStyle(bar).zIndex, plus: plus ? getComputedStyle(plus).zIndex : null, text: plus?.textContent ?? null }
    })
    expect(z).toEqual({ bar: '1', plus: '2', text: '+' })
    // A drag from the bar resizes Discovery, the column to its left.
    const before = await headerCard(page, 'Discovery')
    await page.mouse.down()
    await page.mouse.move(centerX(head) + 60, head.y + head.height / 2, { steps: 6 })
    await page.mouse.up()
    const after = await headerCard(page, 'Discovery')
    expect(after.width).toBeGreaterThan(before.width + 20)
  })
})
