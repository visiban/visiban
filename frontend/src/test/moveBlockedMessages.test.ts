import { describe, it, expect } from 'vitest'
import {
  limitBlockedMessage, limitNextStep, NEXT_STEP_HARD, NEXT_STEP_HARD_ADMIN, NEXT_STEP_SOFT_INLINE_ADMIN, NEXT_STEP_SOFT_INLINE, NEXT_STEP_SOFT_NO_OVERRIDE, type LimitRefusal,
} from '../components/Board/moveBlockedMessages'
import type { OverrideEligibility } from '../utils/forceOverride'

const base = { column_name: 'Doing', swimlane_name: 'Payouts', current_count: 3, wip_limit: 3, current_weight: 8, weight_limit: 10, card_weight: 3 }
const code = (c: string) => ({ ...base, code: c }) as unknown as LimitRefusal
const CODES = ['wip_limit_exceeded', 'wip_hard_blocked', 'weight_limit_exceeded', 'swimlane_wip_limit_exceeded', 'swimlane_wip_hard_blocked', 'swimlane_weight_limit_exceeded']
const kinds: Array<OverrideEligibility | undefined> = [
  { kind: 'none' }, { kind: 'admin' }, { kind: 'assignee' }, { kind: 'self_assigned' }, { kind: 'other_member', assigneeName: 'Ana' }, undefined,
]

describe('limitNextStep (#3231)', () => {
  for (const c of CODES) {
    const lane = c.startsWith('swimlane_')
    const name = lane ? 'Payouts' : 'Doing'
    const hard = c.endsWith('hard_blocked')
    for (const e of kinds) {
      it(`${c} / ${e?.kind ?? 'absent'}`, () => {
        const got = limitNextStep(code(c), e)
        if (hard) expect(got).toBe(e?.kind === 'admin' ? NEXT_STEP_HARD_ADMIN(name, lane) : NEXT_STEP_HARD(name))
        else if (!e) expect(got).toBe(NEXT_STEP_SOFT_INLINE(name))
        else if (e.kind === 'none') expect(got).toBe(NEXT_STEP_SOFT_NO_OVERRIDE(name))
        else expect(got).toBeNull()
        if (got) expect(got).toContain(`"${name}"`)
      })
    }
  }

  it('limitBlockedMessage ends with the same sentence the toast uses, for all six codes', () => {
    for (const c of CODES) {
      const msg = limitBlockedMessage({ response: { status: 409, data: code(c) } })!
      expect(msg.endsWith(limitNextStep(code(c))!)).toBe(true)
      expect(limitBlockedMessage({ response: { status: 409, data: code(c) } }, undefined, false)!.endsWith(limitNextStep(code(c))!)).toBe(false)
    }
  })
  it('an admin on an inline surface is pointed at the limit settings, not at "a board admin" (#3231)', () => {
    for (const c of CODES) {
      const lane = c.startsWith('swimlane_')
      const name = lane ? 'Payouts' : 'Doing'
      const got = limitNextStep(code(c), undefined, true)!
      expect(got).toBe(c.endsWith('hard_blocked') ? NEXT_STEP_HARD_ADMIN(name, lane) : NEXT_STEP_SOFT_INLINE_ADMIN(name, lane))
      expect(got).toContain(lane ? 'Edit swimlane' : 'Column settings')
      expect(got).not.toMatch(/ask/)
      const msg = limitBlockedMessage({ response: { status: 409, data: code(c) } }, undefined, true, true)!
      expect(msg.endsWith(got)).toBe(true)
      expect(limitBlockedMessage({ response: { status: 409, data: code(c) } }, undefined, true, false)!).toMatch(/ask/)
    }
  })

  it('isAdmin never changes the toast path (an eligibility is given)', () => {
    expect(limitNextStep(code('wip_limit_exceeded'), { kind: 'none' }, true)).toBe(NEXT_STEP_SOFT_NO_OVERRIDE('Doing'))
    expect(limitNextStep(code('wip_hard_blocked'), { kind: 'admin' })).toBe(NEXT_STEP_HARD_ADMIN('Doing', false))
  })
})
