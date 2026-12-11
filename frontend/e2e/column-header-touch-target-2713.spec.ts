import { test, expect, devices } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'

// The coarse-pointer header target in the left padding slot (#2646, #2713). Since #2843 that slot holds the
// column kebab (the chevron became its Collapse column item); the geometry rule is unchanged.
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
    await expect(page.getByRole('button', { name: 'Actions for column "Done"' })).toBeAttached({ timeout: 10_000 })
  })

  test('the context is a coarse pointer, so the coarse-only classes apply', async ({ page }) => {
    // Without this, every assertion below could pass against the fine-pointer layout.
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
  })

  test('a separator wins every point of its gap in the top 44px, never a header button', async ({ page }) => {
    const result = await page.evaluate((names) => {
      const describe = (el: Element | null) => {
        if (!el) return 'null'
        const label = el.closest('button')?.getAttribute('aria-label')
        return `${el.tagName.toLowerCase()}.${String(el.getAttribute('class') ?? '').slice(0, 60)}${label ? ` in "${label}"` : ''}`
      }
      const headers = names.map((n) => {
        const btn = document.querySelector(`button[aria-label='Actions for column "${n}"']`)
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
        // The previous column's right padding belongs to that column, never to the next one's kebab.
        for (const dx of [1, 4, 8]) {
          for (const dy of [1, 16, 32, 43]) {
            const x = left.right - dx
            const y = right.top + dy
            const hit = document.elementFromPoint(x, y)
            const label = hit?.closest('button')?.getAttribute('aria-label') ?? ''
            probes.push({ x, y, ok: !label.includes(`"${names[i + 1]}"`), hit: describe(hit) })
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

  test('the kebab target is at least 44x44, inside its header, and leaves the dot and "+" their taps', async ({ page }) => {
    const result = await page.evaluate((name) => {
      const btn = document.querySelector(`button[aria-label='Actions for column "${name}"']`)!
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
        // The kebab must not reach the "+" at all.
        clearOfAdd: b.right <= a.left,
      }
    }, COLUMN_TODO.name)

    expect(result.width).toBeGreaterThanOrEqual(44)
    expect(result.height).toBeGreaterThanOrEqual(44)
    expect(result.inside, 'the kebab box stays inside its header').toBe(true)
    expect(result.misses, 'edge probes that missed the kebab').toEqual([])
    expect(result.dotWins, 'the color dot keeps its taps').toBe(true)
    expect(result.addWins, 'the "+" keeps its taps').toBe(true)
    expect(result.clearOfAdd).toBe(true)
  })

  // #3025: the trailing Add column button sits in its own track; it never covers the last separator
  // or spills onto the last column header, and a tap on the separator's center reaches the separator.
  test('the Add column button does not cover the last separator or the last header (#3025)', async ({ page }) => {
    const r = await page.evaluate(() => {
      const seps = Array.from(document.querySelectorAll('[data-testid="board-header-row"] [data-testid="column-separator"]'))
      const sep = seps[seps.length - 1].getBoundingClientRect()
      const btn = document.querySelector('[data-testid="add-column-end"]')!.getBoundingClientRect()
      const hit = document.elementFromPoint(sep.left + sep.width / 2, sep.top + sep.height / 2)
      const lastHeader = document.querySelector('button[aria-label=\'Actions for column "Done"\']')!.closest('.group\\/col')!.getBoundingClientRect()
      return { sepHit: !!hit?.closest('[data-testid="column-separator"]'), btnLeft: btn.left, sepRight: sep.right, headerRight: lastHeader.right, btnW: btn.width }
    })
    expect(r.sepHit).toBe(true)
    expect(r.btnLeft).toBeGreaterThanOrEqual(r.sepRight - 1)
    expect(r.btnLeft).toBeGreaterThanOrEqual(r.headerRight)
    expect(r.btnW).toBeGreaterThanOrEqual(44)
  })
})
