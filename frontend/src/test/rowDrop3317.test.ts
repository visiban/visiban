import { describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useRowDropPlan } from '../hooks/useRowDropPlan'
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

// Owner decision 1: from 320 px, a card with at most one signal keeps two values; the signal WORD drops first. Fine
// pointer only: on touch the Reassign word outranks the values (owner ruling, see GUARANTEED_TOUCH_ORDER).
describe('planRowDrop two-values guarantee (#3317)', () => {
  const plain = (cardPx: number, o: { signalCount: number; word?: boolean; reassign?: boolean; touch?: boolean; more?: boolean }) => planRowDrop({
    items: [
      ...(o.word ? [{ id: 'signalWord' as const, width: 48 }] : []),
      ...(o.reassign ? [{ id: 'reassign' as const, width: 74, shortWidth: 18 }] : []),
      { id: 'v1', width: 36 }, { id: 'v2', width: 56 }, { id: 'more', width: 16 },
    ],
    fixed: o.word ? [12, 18] : o.reassign ? [18] : [18],
    available: cardPx - 18 - (o.touch ? 64 : 0),
    gap: 6, titleFloor: 120, order: o.touch ? TOUCH_ORDER : MOUSE_ORDER,
    alwaysHidden: o.more ? 2 : 0, signalCount: o.signalCount, cardWidth: cardPx,
  })

  it('an Overdue-only card at 320 px drops the word and keeps both values (+N carries the rest)', () => {
    const plan = plain(320, { signalCount: 1, word: true, more: true })
    expect(plan.shown).toEqual(['v1', 'v2', 'more'])
    expect(plan.hiddenValueCount).toBe(2)
  })
  it('the same card at 357 px with extras still shows both values', () => {
    expect(plain(357, { signalCount: 1, word: true, more: true }).shown).toEqual(expect.arrayContaining(['v1', 'v2']))
  })
  it('a Reassign-only card at 320 px keeps both values (its word falls back to the short form first)', () => {
    const plan = plain(320, { signalCount: 1, reassign: true, more: true })
    expect(plan.shown).toEqual(expect.arrayContaining(['v1', 'v2']))
  })
  it('a plain card with 2+ values keeps two at 320 px', () => {
    expect(plain(320, { signalCount: 0, more: true }).shown).toEqual(['v1', 'v2', 'more'])
  })
  it('at 319 px the guarantee is off: value 2 drops into +N, counted', () => {
    const plan = plain(319, { signalCount: 1, word: true, more: true })
    expect(plan.shown).not.toContain('v2')
    expect(plan.hiddenValueCount).toBe(3)
  })
  it('two signals: the guarantee does not apply (the deal at 340 px keeps one value)', () => {
    expect(deal(340)).toEqual({ shown: ['signalWord', 'reassign', 'v1', 'more'], short: true, hiddenValueCount: 3 })
    const two = planRowDrop({ items: [{ id: 'signalWord', width: 48 }, { id: 'v1', width: 36 }, { id: 'v2', width: 56 }], fixed: [12, 18], available: 270, gap: 6, titleFloor: 120, order: MOUSE_ORDER, signalCount: 2, cardWidth: 320 })
    expect(two.shown).not.toContain('v2')
  })
  it('touch keeps its order: the Reassign word outranks values, the signal word still drops first', () => {
    const plan = plain(390, { signalCount: 1, reassign: true, touch: true, more: true })
    expect(plan.shown).toContain('reassign')
    expect(plan.short).toBe(false)
  })
})

// #3473: the Dense row passes no signature, and must not re-read (and reflow) on a render that changed nothing.
describe('useRowDropPlan without a signature (#3473)', () => {
  it("re-measures only when the row's markup changes", () => {
    const row = document.createElement("div");
    row.innerHTML = '<span data-drop-id="v1">Acme</span>';
    const read = vi.fn(() => ({ width: 100 }) as DOMRect);
    row.getBoundingClientRect = read;
    const ref = { current: row };
    const order: RowDropId[] = [];
    const { rerender } = renderHook(() => useRowDropPlan(ref, { enabled: true, order, titleFloorPx: 0, gapPx: 4, alwaysHidden: 0 }));
    const after = read.mock.calls.length;
    expect(after).toBeGreaterThan(0);
    rerender();
    expect(read).toHaveBeenCalledTimes(after);
    row.firstElementChild!.textContent = "Globex";
    rerender();
    expect(read.mock.calls.length).toBeGreaterThan(after);
  });
});
