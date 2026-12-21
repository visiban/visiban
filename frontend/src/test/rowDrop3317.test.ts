import { describe, it, expect } from 'vitest'
import { MOUSE_ORDER, TOUCH_ORDER, planRowDrop, samePlan, type RowDropId } from '../components/Card/rowDrop'

// #3317: the Compact row's drop order. Widths model the overdue + Reassign deal from the issue: "Overdue" 48,
// "⇄ Reassign" 74 (short ⇄ 18), "$120k" 36, a "Commit" chip 56, "+3" 16; the flag (12) and the owner (18) never drop.
// The card's content width is its width less px-2 and the 1 px borders (18 px); touch also reserves pl-5 and pr-11.
const deal = (cardPx: number, order: readonly RowDropId[] = MOUSE_ORDER, touch = false) => planRowDrop({
  items: [
    { id: 'signalWord', width: 48 },
    { id: 'reassign', width: 74, shortWidth: 18 },
    { id: 'v1', width: 36 },
    { id: 'v2', width: 56 },
    { id: 'more', width: 16 },
  ],
  fixed: [12, 18],
  available: cardPx - 18 - (touch ? 64 : 0),
  gap: 6,
  titleFloor: 120,
  order,
  alwaysHidden: 2,
})

describe('planRowDrop (#3317)', () => {
  it.each([
    [340, ['signalWord', 'reassign', 'v1', 'more'], true, 3],
    [286, ['reassign', 'v1', 'more'], true, 3],
    [248, ['reassign', 'more'], true, 4],
  ] as const)('a %s px card shows %j (simulated rows from the issue)', (px, shown, short, hidden) => {
    expect(deal(px)).toEqual({ shown, short, hiddenValueCount: hidden })
  })

  it('on a phone-width touch card the Reassign word shows before any value (390 px viewport)', () => {
    expect(deal(358, TOUCH_ORDER, true)).toEqual({ shown: ['reassign', 'more'], short: false, hiddenValueCount: 4 })
  })

  it('on touch the Reassign word falls back to ⇄ only to protect the title floor', () => {
    // A narrow tablet card (about 286 px): flag, ⇄ and owner; the title keeps its 7.5rem floor.
    const plan = deal(286, TOUCH_ORDER, true)
    expect(plan.shown).toEqual(['reassign'])
    expect(plan.short).toBe(true)
  })

  it('draws everything when everything fits', () => {
    expect(deal(600)).toEqual({ shown: ['signalWord', 'reassign', 'v1', 'v2', 'more'], short: false, hiddenValueCount: 2 })
  })

  it('drops items whole, in priority order, and +N stays whenever a value is hidden', () => {
    // With the flag, ⇄ and owner fixed, the title floor (120) plus +N (16 + 6) first fits a 226 px card. A card
    // with no signal and no Reassign keeps +N from 184 px (120 + 22 + 24 + 18): the issue's "about 170 px".
    for (let px = 226; px <= 600; px += 2) {
      const plan = deal(px)
      if (plan.hiddenValueCount > 0) expect(plan.shown, `${px}px`).toContain('more')
      // A higher-priority item is never dropped while a lower one shows.
      const rank = (id: RowDropId) => MOUSE_ORDER.indexOf(id)
      const dropped = (['signalWord', 'v1', 'v2'] as const).filter((id) => !plan.shown.includes(id))
      for (const d of dropped) for (const s of plan.shown) if (s !== 'reassign' && s !== 'more') expect(rank(s), `${px}px: ${s} shown, ${d} dropped`).toBeGreaterThan(rank(d))
    }
  })

  it('a plain card keeps +N from 184 px', () => {
    const plain = (px: number) => planRowDrop({ items: [{ id: 'v1', width: 36 }, { id: 'more', width: 16 }], fixed: [18], available: px - 18, gap: 6, titleFloor: 120, order: MOUSE_ORDER, alwaysHidden: 2 })
    expect(plain(184).shown).toEqual(['more'])
    expect(plain(183).shown).toEqual([])
  })

  it('+N gives way only to the title floor, in the narrowest card', () => {
    const plan = deal(108)
    expect(plan.shown).toEqual(['reassign'])
    expect(plan.short).toBe(true)
  })

  it('0 / 1 values: no +N when nothing is hidden', () => {
    const plan = planRowDrop({ items: [{ id: 'v1', width: 36 }, { id: 'more', width: 16 }], fixed: [18], available: 300, gap: 6, titleFloor: 120, order: MOUSE_ORDER })
    expect(plan).toEqual({ shown: ['v1'], short: false, hiddenValueCount: 0 })
    expect(planRowDrop({ items: [], fixed: [18], available: 300, gap: 6, titleFloor: 120, order: MOUSE_ORDER })).toEqual({ shown: [], short: false, hiddenValueCount: 0 })
  })

  it('compares plans by value', () => {
    expect(samePlan(deal(286), deal(286))).toBe(true)
    expect(samePlan(deal(286), deal(248))).toBe(false)
    expect(samePlan(null, deal(286))).toBe(false)
    expect(samePlan(null, null)).toBe(true)
  })
})
