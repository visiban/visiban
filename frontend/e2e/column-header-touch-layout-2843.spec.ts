import { test, expect, devices } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'

// Touch column header layout (#2843). In a 160px column (the minimum) at a coarse pointer the header
// holds a 44px kebab (the Policy button and collapse chevron became its items), the dot, a readable
// name, the stats and a 44px "+". jsdom evaluates no media query and does no hit-testing, so the
// geometry is proven with getBoundingClientRect and elementFromPoint in a real touch context.
const { defaultBrowserType: _ignored, ...galaxyTab } = devices['Galaxy Tab S4']

const POLICY = { v: 1, entry: ['a'], done: ['b'], mode: 'advisory' }
const COL_A = { ...COLUMN_TODO, policy: POLICY, wip_limit: null }
const COL_B = { ...COLUMN_DONE, id: 3, uid: 'col0000003r', name: 'Review', position: 1, is_done: false, allow_card_creation: true, policy: POLICY, wip_limit: 5 }
const COL_C = { ...COLUMN_DONE, position: 2, allow_card_creation: true, policy: null }
// Nine default-width columns overflow the 1280px viewport, so every track sits on its 160px floor (boardGrid.ts).
const EXTRA = Array.from({ length: 6 }, (_, i) => ({ ...COLUMN_DONE, id: 20 + i, uid: `col00000${20 + i}x`, name: `Extra ${i + 1}`, position: 3 + i, is_done: false, allow_card_creation: true, policy: null }))
const BOARD = { ...BOARD_FULL, columns: [COL_A, COL_B, COL_C, ...EXTRA] } as unknown as typeof BOARD_FULL
const NAMES = [COL_A.name, COL_B.name, COL_C.name]

async function open(page: import('@playwright/test').Page, role: 'admin' | 'member') {
  await routeAuth(page)
  await routeBoard(page, { ...BOARD, current_user_role: role as 'admin' })
  await page.goto(`/boards/${BOARD.id}`)
  await expect(page.getByRole('button', { name: 'Actions for column "Done"' }).or(page.getByRole('button', { name: 'Actions for column "To Do"' })).first()).toBeAttached({ timeout: 10_000 })
}

for (const role of ['admin', 'member'] as const) {
  test.describe(`touch column header layout, ${role} (#2843)`, () => {
    test.use({ ...galaxyTab, viewport: { width: 1280, height: 800 } })
    test.beforeEach(async ({ page }) => { await open(page, role) })

    test('is a coarse pointer, 160px headers, no Policy or Collapse buttons', async ({ page }) => {
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
      const widths = await page.evaluate(() => Array.from(document.querySelectorAll('.group\\/col')).slice(0, 3).map((h) => h.getBoundingClientRect().width))
      expect(widths).toHaveLength(3)
      for (const w of widths) expect(Math.abs(w - 160)).toBeLessThanOrEqual(1)
      await expect(page.getByRole('button', { name: /^Column policy for/ })).toHaveCount(0)
      await expect(page.getByRole('button', { name: /^Collapse column/ })).toHaveCount(0)
    })

    test('name stays readable and kebab / "+" are 44px targets inside their header', async ({ page }) => {
      const r = await page.evaluate((names) => {
        const own = (x: number, y: number, el: Element) => document.elementFromPoint(x, y)?.closest('button') === el
        return names.map((n) => {
          const kebab = document.querySelector(`button[aria-label='Actions for column "${n}"']`)!
          const hdr = kebab.closest('.group\\/col')!
          const h = hdr.getBoundingClientRect()
          const name = hdr.querySelector('[data-testid="column-name"]')!
          const nb = name.getBoundingClientRect()
          const nameHit = document.elementFromPoint(nb.left + nb.width / 2, nb.top + nb.height / 2)
          const k = kebab.getBoundingClientRect()
          const add = hdr.querySelector('[data-testid="column-add-card"]')!
          const a = add.getBoundingClientRect()
          const corners = (b: DOMRect, el: Element) => [[b.left + 2, b.top + 2], [b.right - 2, b.top + 2], [b.left + 2, b.bottom - 2], [b.right - 2, b.bottom - 2], [b.left + b.width / 2, b.top + b.height / 2]].every(([x, y]) => own(x, y, el))
          const meter = hdr.querySelector('[data-testid="column-meter"]')?.getBoundingClientRect()
          const stats = hdr.querySelector('[data-testid="column-stats"]')!.getBoundingClientRect()
          return {
            n, meterGap: meter ? h.right - meter.right : null, statsGap: h.right - stats.right, nameW: nb.width, nameHit: !!nameHit && name.contains(nameHit),
            kebabW: k.width, kebabH: k.height, kebabInside: k.left >= h.left + 1, kebabOwns: corners(k, kebab),
            addW: a.width, addH: a.height, addInside: a.right <= h.right - 1, addOwns: corners(a, add),
          }
        })
      }, NAMES)
      for (const c of r) {
        expect(c.nameW, `${c.n} name width`).toBeGreaterThanOrEqual(32)
        expect(c.nameHit, `${c.n} name hit`).toBe(true)
        expect(c.kebabW).toBeGreaterThanOrEqual(44)
        expect(c.kebabH).toBeGreaterThanOrEqual(44)
        expect(c.kebabInside).toBe(true)
        expect(c.kebabOwns, `${c.n} kebab owns its box`).toBe(true)
        expect(c.addW).toBeGreaterThanOrEqual(44)
        expect(c.addH).toBeGreaterThanOrEqual(44)
        expect(c.addInside).toBe(true)
        expect(c.addOwns, `${c.n} "+" owns its box`).toBe(true)
        // The header keeps its right padding: only the "+" line reaches the border (-mr-2.5), never the meter.
        if (c.meterGap !== null) expect(c.meterGap, `${c.n} meter right gap`).toBeGreaterThanOrEqual(9)
      }
    })

    test('the admin column-name button is at least 24px tall (WCAG 2.5.8) without changing the header height (#2958)', async ({ page }) => {
      test.skip(role !== 'admin', 'the name is a button only for an admin')
      const r = await page.evaluate((names) => names.map((n) => {
        const hdr = document.querySelector(`button[aria-label='Actions for column "${n}"']`)!.closest('.group\\/col')!
        const name = hdr.querySelector('button[data-testid="column-name"]')!
        const nb = name.getBoundingClientRect()
        const kebab = hdr.querySelector(`button[aria-label='Actions for column "${n}"']`)!.getBoundingClientRect()
        const add = hdr.querySelector('[data-testid="column-add-card"]')!.getBoundingClientRect()
        const line = hdr.querySelector('[data-testid="column-header-line"]')!.getBoundingClientRect()
        return { n, h: nb.height, w: nb.width, overlapKebab: nb.left < kebab.right && nb.right > kebab.left, overlapAdd: nb.left < add.right && nb.right > add.left, inLine: nb.top >= line.top - 1 && nb.bottom <= line.bottom + 1 }
      }), NAMES)
      for (const c of r) {
        expect(c.h, `${c.n} name height`).toBeGreaterThanOrEqual(24)
        expect(c.w, `${c.n} name width`).toBeGreaterThanOrEqual(32)
        expect(c.overlapKebab, `${c.n} overlaps kebab`).toBe(false)
        expect(c.overlapAdd, `${c.n} overlaps "+"`).toBe(false)
        expect(c.inLine, `${c.n} stays inside the header line`).toBe(true)
      }
    })

    test('the kebab menu items are 44px tall', async ({ page }) => {
      await page.getByRole('button', { name: 'Actions for column "To Do"' }).click()
      const items = page.getByRole('menuitem')
      // count() does not wait: on a loaded runner it ran before the menu rendered and read 0.
      await expect(items.first()).toBeVisible()
      const n = await items.count()
      expect(n).toBeGreaterThan(0)
      for (let i = 0; i < n; i++) expect((await items.nth(i).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    })

    test('every x of each column separator gap in the top 44px resolves to the separator, never a header button', async ({ page }) => {
      const misses = await page.evaluate(() => {
        const hs = Array.from(document.querySelectorAll('.group\\/col')).slice(0, 3).map((h) => h.getBoundingClientRect())
        const seps = Array.from(document.querySelectorAll('[data-testid="column-separator"]'))
        const out: string[] = []
        for (let i = 0; i < hs.length - 1; i++) {
          const sep = seps.find((s) => { const r = s.getBoundingClientRect(); return r.left >= hs[i].right - 1 && r.right <= hs[i + 1].left + 1 && r.top <= hs[i + 1].top + 1 })
          if (!sep) { out.push(`no separator ${i}`); continue }
          const r = sep.getBoundingClientRect()
          const lo = Math.max(r.left, hs[i].right) + 1
          const hi = Math.min(r.right, hs[i + 1].left) - 1
          for (let x = lo; x <= hi; x += 1) {
            for (const dy of [1, 12, 24, 43]) {
              const hit = document.elementFromPoint(x, hs[i + 1].top + dy)
              if (!hit || !sep.contains(hit)) out.push(`${i}@${x.toFixed(1)},${dy}: ${hit?.closest('button')?.getAttribute('aria-label') ?? hit?.tagName}`)
            }
          }
        }
        return out
      })
      expect(misses).toEqual([])
    })

    test('Collapse column from the kebab collapses the column', async ({ page }) => {
      await page.getByRole('button', { name: 'Actions for column "To Do"' }).click()
      await page.getByRole('menuitem', { name: 'Collapse column' }).click()
      await expect(page.getByRole('button', { name: /^Expand To Do/ })).toBeVisible()
      // #2957: the kebab unmounted with the column's header content; focus lands on that column's Expand button, not body.
      await expect(page.getByRole('button', { name: /^Expand To Do/ })).toBeFocused()
    })

    test('Column policy opens the popover anchored to the kebab; Escape returns focus', async ({ page }) => {
      const kebab = page.getByRole('button', { name: 'Actions for column "To Do"' })
      await kebab.click()
      await page.getByRole('menuitem', { name: 'Column policy' }).click()
      await expect(page.getByRole('dialog', { name: 'Column policy for To Do' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog', { name: 'Column policy for To Do' })).toHaveCount(0)
      await expect(kebab).toBeFocused()
    })
  })
}

test.describe('touch column header layout, member kebab (#2843)', () => {
  test.use({ ...galaxyTab, viewport: { width: 1280, height: 800 } })
  test('a member gets the kebab with only Collapse column on a column without a policy', async ({ page }) => {
    await open(page, 'member')
    await page.getByRole('button', { name: 'Actions for column "Done"' }).click()
    await expect(page.getByRole('menuitem')).toHaveText(['Collapse column'])
  })
})

test.describe('touch column header without "+" (#2843)', () => {
  test.use({ ...galaxyTab, viewport: { width: 1280, height: 800 } })
  test('stats keep the header padding when allow_card_creation is false', async ({ page }) => {
    const noAdd = { ...COL_A, allow_card_creation: false }
    await routeAuth(page)
    await routeBoard(page, { ...BOARD, columns: [noAdd, COL_B, COL_C, ...EXTRA], current_user_role: 'member' as 'admin' } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD.id}`)
    await expect(page.getByRole('button', { name: 'Actions for column "To Do"' })).toBeAttached({ timeout: 10_000 })
    const r = await page.evaluate(() => {
      const hdr = document.querySelector('button[aria-label=\'Actions for column "To Do"\']')!.closest('.group\\/col')!
      return {
        add: hdr.querySelector('[data-testid="column-add-card"]') !== null,
        gap: hdr.getBoundingClientRect().right - hdr.querySelector('[data-testid="column-stats"]')!.getBoundingClientRect().right,
      }
    })
    expect(r.add).toBe(false)
    expect(r.gap).toBeGreaterThanOrEqual(9)
  })
})

test.describe('touch "+" with two swimlanes is a 44px menu trigger (#2843)', () => {
  test.use({ ...galaxyTab, viewport: { width: 1280, height: 800 } })
  test('box, inset and hit-test', async ({ page }) => {
    const lane2 = { ...BOARD_FULL.swimlanes[0], id: 99, uid: 'lane0000099x', name: 'Second lane', position: 1 }
    await routeAuth(page)
    await routeBoard(page, { ...BOARD, swimlanes: [...BOARD_FULL.swimlanes, lane2], current_user_role: 'admin' } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD.id}`)
    await expect(page.getByTestId('board-header-row').getByRole('button', { name: 'Add card to Review' })).toBeAttached({ timeout: 10_000 })
    const r = await page.evaluate(() => {
      const add = document.querySelector('button[data-testid="column-add-card"][aria-label="Add card to Review"]')!
      const hdr = add.closest('.group\\/col')!.getBoundingClientRect()
      const b = add.getBoundingClientRect()
      const own = ([x, y]: number[]) => document.elementFromPoint(x, y)?.closest('button') === add
      const pts = [[b.left + 2, b.top + 2], [b.right - 2, b.top + 2], [b.left + 2, b.bottom - 2], [b.right - 2, b.bottom - 2], [b.left + b.width / 2, b.top + b.height / 2]]
      return { w: b.width, h: b.height, gap: hdr.right - b.right, haspopup: add.getAttribute('aria-haspopup'), owns: pts.every(own) }
    })
    expect(r.haspopup).not.toBeNull()
    expect(r.w).toBeGreaterThanOrEqual(44)
    expect(r.h).toBeGreaterThanOrEqual(44)
    expect(r.gap).toBeGreaterThanOrEqual(1)
    expect(r.owns).toBe(true)
  })
})

test.describe('fine pointer keeps the Policy button and chevron at 160px (#2843)', () => {
  test.use({ viewport: { width: 1280, height: 800 } })
  test('both are present', async ({ page }) => {
    await open(page, 'admin')
    await expect(page.getByRole('button', { name: /^Column policy for To Do/ })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Collapse column To Do' })).toBeAttached()
  })
})
