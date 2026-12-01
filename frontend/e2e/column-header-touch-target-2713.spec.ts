import { test, expect, devices } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, COLUMN_DONE, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// The collapse chevron's coarse-pointer touch target (#2646, #2713).
//
// Its 44x44 target once came from a `before:` pseudo-element inset 19px past the
// button, which reached past the header's left border over the 8px column
// separator (insert column / resize) and into the previous column's padding. A tap
// on the separator collapsed the next column. The fix makes the button itself a
// 44x44 box inside the header's coarse-pointer left padding.
//
// jsdom evaluates no media query and does no hit-testing, so this is proven with
// `elementFromPoint` in a real touch context. No screenshot: it runs on every platform.
const { defaultBrowserType: _ignored, ...galaxyTab } = devices['Galaxy Tab S4']
// A wide landscape tablet, so the first three columns and their separators are on screen.
test.use({ ...galaxyTab, viewport: { width: 1280, height: 800 } })

const COLUMN_REVIEW = { ...COLUMN_DONE, id: 3, uid: 'col0000003r', name: 'Review', position: 1, is_done: false }
const BOARD = { ...BOARD_FULL, columns: [COLUMN_TODO, COLUMN_REVIEW, { ...COLUMN_DONE, position: 2 }] }

interface Probe { x: number; y: number; ok: boolean; hit: string }

test.describe('column header chevron touch target (#2713)', () => {
  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, BOARD)
    await page.goto(`/boards/${BOARD.id}`)
    await expect(page.getByRole('button', { name: 'Collapse column Done' })).toBeAttached({ timeout: 10_000 })
  })

  test('the context is a coarse pointer, so the coarse-only classes apply', async ({ page }) => {
    // Without this, every assertion below could pass against the fine-pointer layout.
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
  })

  test('a separator wins every point of its gap in the top 44px, never a Collapse column button', async ({ page }) => {
    const result = await page.evaluate((names) => {
      const describe = (el: Element | null) => {
        if (!el) return 'null'
        const label = el.closest('button')?.getAttribute('aria-label')
        return `${el.tagName.toLowerCase()}.${String(el.getAttribute('class') ?? '').slice(0, 60)}${label ? ` in "${label}"` : ''}`
      }
      const headers = names.map((n) => {
        const btn = document.querySelector(`button[aria-label="Collapse column ${n}"]`)
        const hdr = btn?.closest('.group\\/col')
        if (!hdr) throw new Error(`no header for ${n}`)
        return hdr.getBoundingClientRect()
      })
      const seps = Array.from(document.querySelectorAll('[data-testid="column-separator"]'))
      const gaps: { sepCount: number; width: number; probes: Probe[]; dbg?: number[] }[] = []
      for (let i = 0; i < headers.length - 1; i++) {
        const left = headers[i]
        const right = headers[i + 1]
        // The separator in this header row's gap: between the two headers, and level with their tops.
        const sep = seps.find((s) => {
          const r = s.getBoundingClientRect()
          return r.left >= left.right - 1 && r.right <= right.left + 1 && r.top <= right.top + 1 && r.bottom >= right.top + 44
        })
        const probes: Probe[] = []
        if (!sep) { gaps.push({ sepCount: 0, width: 0, probes }); continue }
        const r = sep.getBoundingClientRect()
        // The gap between the two headers' border boxes, 1px in from each: grid tracks are
        // fractional and a header hit-tests its own border a fraction of a pixel wide of its
        // getBoundingClientRect (seen at 0.4px on this 2.25x device), and that border is the header's.
        const gapLeft = Math.max(r.left, left.right) + 1
        const gapRight = Math.min(r.right, right.left) - 1
        for (const fx of [0, 0.25, 0.5, 0.75, 1]) {
          for (const dy of [1, 8, 16, 24, 32, 43]) {
            const x = gapLeft + fx * (gapRight - gapLeft)
            const y = right.top + dy
            const hit = document.elementFromPoint(x, y)
            probes.push({ x, y, ok: !!hit && sep.contains(hit), hit: describe(hit) })
          }
        }
        // The previous column's right padding belongs to that column, never to the next one's chevron.
        for (const dx of [1, 4, 8]) {
          for (const dy of [1, 16, 32, 43]) {
            const x = left.right - dx
            const y = right.top + dy
            const hit = document.elementFromPoint(x, y)
            const label = hit?.closest('button')?.getAttribute('aria-label') ?? ''
            probes.push({ x, y, ok: !label.startsWith(`Collapse column ${names[i + 1]}`), hit: describe(hit) })
          }
        }
        gaps.push({ sepCount: 1, width: gapRight - gapLeft, probes, dbg: [r.left, r.right, left.right, right.left, right.top] })
      }
      return gaps
    }, [COLUMN_TODO.name, COLUMN_REVIEW.name, COLUMN_DONE.name])

    expect(result).toHaveLength(2)
    for (const gap of result) {
      expect(gap.sepCount, 'a separator sits between each pair of headers').toBe(1)
      expect(gap.width).toBeGreaterThan(0)
      expect(gap.probes.filter((p) => !p.ok), `probes that missed the separator ${JSON.stringify(gap.dbg)}`).toEqual([])
    }
  })

  test('the chevron target is at least 44x44, inside its header, and leaves the dot and "+" their taps', async ({ page }) => {
    const result = await page.evaluate((name) => {
      const btn = document.querySelector(`button[aria-label="Collapse column ${name}"]`)!
      const hdr = btn.closest('.group\\/col')!
      const b = btn.getBoundingClientRect()
      const h = hdr.getBoundingClientRect()
      const owner = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('button') ?? null
      // Edge midpoints 1px in, the center, and the corners 2px in: the button is `rounded` (4px),
      // and hit-testing follows border-radius, so a 1px-in corner point falls outside the curve.
      const cx = b.left + b.width / 2
      const cy = b.top + b.height / 2
      const points = [
        [b.left + 1, cy], [b.right - 1, cy], [cx, b.top + 1], [cx, b.bottom - 1], [cx, cy],
        [b.left + 2, b.top + 2], [b.right - 2, b.top + 2], [b.left + 2, b.bottom - 2], [b.right - 2, b.bottom - 2],
      ]
      const misses = points
        .map(([x, y]) => ({ x, y, ok: owner(x, y) === btn, hit: String(document.elementFromPoint(x, y)?.getAttribute('class') ?? '').slice(0, 60) }))
        .filter((p) => !p.ok)
      const dot = hdr.querySelector('.color-dot')!.getBoundingClientRect()
      const dotHit = document.elementFromPoint(dot.left + dot.width / 2, dot.top + dot.height / 2)
      const add = hdr.querySelector('[data-testid="column-add-card"]')!
      const a = add.getBoundingClientRect()
      return {
        width: b.width,
        height: b.height,
        box: [b.left, b.top, b.right, b.bottom],
        header: [h.left, h.top, h.right, h.bottom],
        inside: b.left >= h.left && b.top >= h.top && b.right <= h.right && b.bottom <= h.bottom,
        misses,
        dotWins: !!dotHit?.classList.contains('color-dot'),
        addWins: owner(a.left + a.width / 2, a.top + a.height / 2) === add,
        // The chevron must not reach the "+" at all.
        clearOfAdd: b.right <= a.left,
      }
    }, COLUMN_TODO.name)

    expect(result.width).toBeGreaterThanOrEqual(44)
    expect(result.height).toBeGreaterThanOrEqual(44)
    expect(result.inside, 'the chevron box stays inside its header').toBe(true)
    expect(result.misses, 'edge probes that missed the chevron').toEqual([])
    expect(result.dotWins, 'the color dot keeps its taps').toBe(true)
    expect(result.addWins, 'the "+" keeps its taps').toBe(true)
    expect(result.clearOfAdd).toBe(true)
  })
})

// The "+" Add card button's coarse-pointer target (#2725): the same rules as the chevron's.
const SECOND_LANE = { ...SWIMLANE, id: 99, uid: 'swim000099z', name: 'Platform', position: 1 }
for (const [label, swimlanes] of [['one lane', [SWIMLANE]], ['a lane menu', [SWIMLANE, SECOND_LANE]]] as const) {
  test.describe(`column header "+" touch target with ${label} (#2725)`, () => {
    test.beforeEach(async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, { ...BOARD, swimlanes: [...swimlanes] })
      await page.goto(`/boards/${BOARD.id}`)
      await expect(page.getByTestId('column-add-card').first()).toBeVisible({ timeout: 10_000 })
    })

    test('is at least 44x44, inside its header, clear of the separator, the kebab and the chevron', async ({ page }) => {
      const result = await page.evaluate((name) => {
        const add = document.querySelector('[data-testid="column-add-card"]')!
        const hdr = add.closest('.group\\/col')!
        const a = add.getBoundingClientRect()
        const h = hdr.getBoundingClientRect()
        const cx = a.left + a.width / 2
        const cy = a.top + a.height / 2
        const points = [
          [a.left + 1, cy], [a.right - 1, cy], [cx, a.top + 1], [cx, a.bottom - 1], [cx, cy],
          [a.left + 2, a.top + 2], [a.right - 2, a.top + 2], [a.left + 2, a.bottom - 2], [a.right - 2, a.bottom - 2],
        ]
        const misses = points.filter(([x, y]) => document.elementFromPoint(x, y)?.closest('button') !== add)
        const kebab = hdr.querySelector(`button[aria-label='Actions for column "${name}"']`)!.getBoundingClientRect()
        const chevron = hdr.querySelector(`button[aria-label="Collapse column ${name}"]`)!.getBoundingClientRect()
        const seps = Array.from(document.querySelectorAll('[data-testid="column-separator"]')).map((s) => s.getBoundingClientRect())
        return {
          width: a.width,
          height: a.height,
          inside: a.left >= h.left && a.top >= h.top && a.right <= h.right && a.bottom <= h.bottom,
          misses,
          clearOfKebab: kebab.right <= a.left + 0.5,
          clearOfChevron: chevron.right <= a.left,
          overlappedSeparators: seps.filter((s) => s.left < a.right && s.right > a.left && s.top < a.bottom && s.bottom > a.top).length,
        }
      }, COLUMN_TODO.name)

      expect(result.width).toBeGreaterThanOrEqual(44)
      expect(result.height).toBeGreaterThanOrEqual(44)
      expect(result.inside, 'the "+" box stays inside its header').toBe(true)
      expect(result.misses, 'edge probes that missed the "+"').toEqual([])
      expect(result.clearOfKebab, 'the admin kebab does not overlap the "+"').toBe(true)
      expect(result.clearOfChevron).toBe(true)
      expect(result.overlappedSeparators).toBe(0)
    })

    test('stays inside a 160px column that has a policy, without growing the header row', async ({ page }) => {
      const policy = { v: 1, entry: ['Estimated'], done: [], mode: 'advisory' }
      const columns = Array.from({ length: 9 }, (_, i) => ({ ...COLUMN_TODO, id: i + 1, uid: `col00000n0${i}`, name: `Stage number ${i}`, position: i, policy }))
      await routeBoard(page, { ...BOARD, columns, cards: [], swimlanes: [...swimlanes] } as unknown as typeof BOARD)
      await page.reload()
      await expect(page.getByTestId('column-add-card').first()).toBeVisible({ timeout: 10_000 })
      const result = await page.evaluate(() => {
        const add = document.querySelector('[data-testid="column-add-card"]')!
        const hdr = add.closest('.group\\/col')!
        const a = add.getBoundingClientRect()
        const h = hdr.getBoundingClientRect()
        const row = hdr.querySelector('.color-dot')!.parentElement!.getBoundingClientRect()
        return { headerWidth: h.width, rowHeight: row.height, width: a.width, inside: a.left >= h.left && a.right <= h.right }
      })
      expect(result.headerWidth).toBeLessThanOrEqual(162)
      expect(result.width).toBeGreaterThanOrEqual(44)
      expect(result.inside, 'the "+" box stays inside its header').toBe(true)
      expect(result.rowHeight).toBeLessThanOrEqual(30)
    })
  })
}
