import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #2371 acceptance "every state in light and dark, at 390px" (delivery check row 19): the planned card-face
// status-line states from the issue's §2 table that the other planned specs do not render on the child board.
// (Children-tab + Move warning: planned-children-2550; filter row: planned-children-2550; Add child sheet,
// inactive-date helper, rollup, "Planned for a later column": planned-children-flow-2552.)
// Every line: the exact text, the status kind, contrast >= 4.5:1, no overflow off the 390px screen.
const base = { ...CARD, parent: { hidden: false, column_name: 'Proposal' }, needed_at_column: 5, needed_at_column_name: 'Proposal' }
const STATES = [
  { id: 41, title: 'S Planned', text: 'Planned for Proposal', kind: 'planned', f: { planned: true, due_date: null } },
  { id: 42, title: 'S Planned dated', text: 'Planned for Proposal · Dec 4, counts once needed', kind: 'planned', f: { planned: true, due_date: '2099-12-04' } },
  { id: 43, title: 'S Passed', text: 'Dec 4 passed while planned', kind: 'planned-passed', f: { planned: true, due_date: '2020-12-04' } },
  { id: 47, title: 'S Planned hidden parent', text: 'Planned for a later column', kind: 'planned', f: { planned: true, due_date: null, needed_at_column: null, needed_at_column_name: null, parent: { hidden: true } } },
  { id: 44, title: 'S Needed now', text: 'Needed now: parent is in Proposal', kind: 'needed-now', f: { planned: false, needed_now: true, needed_now_reason: 'parent', due_date: null } },
  { id: 45, title: 'S Needed hidden', text: 'Needed now: the parent moved on', kind: 'needed-now', f: { planned: false, needed_now: true, needed_now_reason: 'parent', due_date: null, parent: { hidden: true } } },
  { id: 46, title: 'S Pulled overdue', text: 'Overdue Dec 4', kind: 'overdue', f: { planned: false, due_date: '2020-12-04' } },
]
const cards = STATES.map((s, i) => ({ ...base, id: s.id, uid: `card0000${s.id}s`, title: s.title, position: i + 1, ...s.f }))
const BOARD = { ...BOARD_FULL, cards: [{ ...CARD, id: 40, uid: 'card000040s', title: 'S Anchor' }, ...cards] }

const contrast = (el: Element) => {
  const ctx = document.createElement('canvas').getContext('2d')!
  const rgb = (c: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)) }
  const lum = (v: number[]) => v.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }).reduce((a, x, i) => a + x * [0.2126, 0.7152, 0.0722][i], 0)
  let bg = el as Element | null
  while (bg && getComputedStyle(bg).backgroundColor.match(/rgba\(.*, 0\)|transparent/)) bg = bg.parentElement
  const [a, b] = [lum(rgb(getComputedStyle(el).color)), lum(rgb(getComputedStyle(bg ?? document.body).backgroundColor))]
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

for (const scheme of ['light', 'dark'] as const) {
  test(`planned card-face states at 390px, ${scheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: scheme })
    await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), scheme)
    await routeAuth(page)
    await routeBoard(page, BOARD as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD.id}`)
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme)
    await expect(page.getByText('S Anchor').first()).toBeVisible({ timeout: 10_000 })
    for (const s of STATES) {
      const card = page.locator(`[data-card-id="${s.id}"]`).first()
      await card.scrollIntoViewIfNeeded()
      const line = card.getByTestId('card-status-line')
      await expect(line, s.title).toHaveText(s.text)
      await expect(line, s.title).toHaveAttribute('data-status-kind', s.kind)
      const ratio = await line.evaluate(contrast)
      expect(ratio, `${s.title} contrast ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5)
      if (s.kind === 'overdue') {
        // Urgency owns the border: the pulled overdue card draws the danger border, a calm card does not.
        const border = (el: Element) => getComputedStyle(el).borderTopColor
        const calm = await page.locator('[data-card-id="41"]').first().evaluate(border)
        const overdue = await card.evaluate(border)
        expect(overdue, `${s.title} danger border`).not.toBe(calm)
        const danger = await page.evaluate(() => { const d = document.createElement('i'); d.style.color = 'rgb(var(--danger-emphasis))'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c })
        expect(overdue, `${s.title} border is the danger token`).toBe(danger)
      }
      const box = (await line.boundingBox())!
      expect(box.x + box.width, `${s.title} stays on screen`).toBeLessThanOrEqual(390)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  })
}
