import type { Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import AxeBuilder from '@axe-core/playwright'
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
    // The bars survive the resize: every one still sits at the commitment column's new left edge.
    const demoAfter = await headerCard(page, 'Demo')
    const linesAfter = await barLines(page)
    expect(linesAfter.length).toBe(lines.length)
    for (const line of linesAfter) {
      expect(Math.abs(centerX(line) - (demoAfter.x - 4))).toBeLessThanOrEqual(0.75)
    }
  })
})

// The glyph button and popover (#2931): real focus movement and the name row's height, which
// jsdom cannot measure.
test.describe('commitment point glyph button and popover (#2931)', () => {
  test.use({ viewport: { width: 1400, height: 900 } })

  const GLYPH = 'About the commitment point'

  /** The name row's height, per column. */
  async function nameRowHeights(page: Page): Promise<number[]> {
    return page.getByTestId('column-header-line').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))
  }

  test('the glyph adds no height to the name row', async ({ page }) => {
    await open(page, null)
    const without = await nameRowHeights(page)
    await expect(page.getByRole('button', { name: GLYPH })).toHaveCount(0)
    await page.close()
    const page2 = await page.context().newPage()
    await open(page2, DEMO.uid)
    const glyph = page2.getByRole('button', { name: GLYPH })
    await expect(glyph).toHaveCount(1)
    const box = (await glyph.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(24)
    expect(box.height).toBeGreaterThanOrEqual(24)
    expect(await nameRowHeights(page2)).toEqual(without)
    // The header row itself keeps its height too.
    const headerRow = (await page2.getByTestId('board-header-row').boundingBox())!
    expect(headerRow.height).toBeLessThanOrEqual(56)
  })

  test('keyboard: Tab reaches the glyph, Enter opens, Escape and Close return focus', async ({ page }) => {
    await open(page, DEMO.uid)
    const glyph = page.getByRole('button', { name: GLYPH })
    // Tab order after the Demo name: the admin kebab (anchored at the end of the name), then the glyph.
    await page.getByRole('button', { name: /^Demo ?, commitment point\. Cycle time and age start here\.$/ }).focus()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Actions for column "Demo"' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(glyph).toBeFocused()
    await expect(page.getByRole('tooltip').filter({ hasText: 'Commitment point: cycle time and age start here' })).toBeVisible()

    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Commitment point' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toBeFocused()
    await expect(dialog.getByText('Cycle time and age start when a card reaches Demo or a later column.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Change in board settings' })).toBeVisible()
    // Anchored under the glyph, 300px wide.
    const g = (await glyph.boundingBox())!
    const d = (await dialog.boundingBox())!
    expect(d.y).toBeGreaterThanOrEqual(g.y + g.height - 1)
    expect(Math.round(d.width)).toBe(300)
    const axe = await new AxeBuilder({ page }).include('[data-testid="commitment-popover"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect(axe.violations.map((v) => v.id)).toEqual([])

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(glyph).toBeFocused()

    await page.keyboard.press('Space')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(glyph).toBeFocused()
  })

  test('"Change in board settings" opens Rules & limits on the commitment select', async ({ page }) => {
    await open(page, DEMO.uid)
    await page.getByRole('button', { name: GLYPH }).click()
    await page.getByRole('button', { name: 'Change in board settings' }).click()
    await expect(page.getByRole('dialog', { name: 'Commitment point' })).toHaveCount(0)
    await expect(page.getByLabel(/Cycle time starts at/)).toBeVisible()
  })

  test('a collapsed commitment column: the glyph in the status slot opens the popover; Expand still expands', async ({ page }) => {
    await open(page, DEMO.uid, { collapsedColumnIds: [DEMO.id] })
    const strip = page.getByTestId('collapsed-column-header')
    const glyph = strip.getByRole('button', { name: GLYPH })
    await expect(glyph).toBeVisible()
    const s = (await strip.boundingBox())!
    const g = (await glyph.boundingBox())!
    // The whole 24px target is inside the strip (which clips its overflow).
    expect(g.width).toBeGreaterThanOrEqual(24)
    expect(g.height).toBeGreaterThanOrEqual(24)
    expect(g.x).toBeGreaterThanOrEqual(s.x)
    expect(g.x + g.width).toBeLessThanOrEqual(s.x + s.width + 0.5)
    await glyph.click()
    await expect(page.getByRole('dialog', { name: 'Commitment point' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(glyph).toBeFocused()
    // The glyph covers the strip's middle, so click Expand near its top (any spot off the glyph expands).
    await strip.getByRole('button', { name: /^Expand Demo/ }).click({ position: { x: 20, y: 4 } })
    await expect(page.getByTestId('collapsed-column-header')).toHaveCount(0)
    await expect(page.getByRole('button', { name: GLYPH })).toBeVisible()
  })
})
