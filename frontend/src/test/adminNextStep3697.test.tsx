/** #3697: a refused move never tells a board admin to ask a board admin; members keep their wording. */
import { describe, it, expect } from 'vitest'
import {
  ENTRY_NEXT_STEP_HARD, ENTRY_NEXT_STEP_HARD_ADMIN, entryNextStep, limitNextStep, type LimitRefusal,
} from '../components/Board/moveBlockedMessages'
import { overrideEligibility } from '../utils/forceOverride'
import type { BoardOrSiteRole } from '../types'

const refusal = (code: string) => ({
  code, column_name: 'Doing', swimlane_name: 'East', class_name: 'Expedite', wip_limit: 1, current_count: 1,
}) as unknown as LimitRefusal

const eligibilityFor = (role: BoardOrSiteRole | undefined) =>
  overrideEligibility({ role, userId: 1, allowAssigneeOverride: true, card: { assignee: null, assigned_by: null } })

const HARD_ADMIN: [string, string][] = [
  ['wip_hard_blocked', 'To unblock, move a card out of "Doing", or raise the limit in Column settings.'],
  ['swimlane_wip_hard_blocked', 'To unblock, move a card out of "East", or raise the limit in Edit swimlane.'],
  ['class_wip_hard_blocked', 'To unblock, move a card with class "Expedite" out of "Doing", or raise the limit in Column settings.'],
]

describe('next step for a board admin (#3697)', () => {
  it.each(['admin', 'site_admin'] as const)('%s is told what they can do in Hard mode', (role) => {
    for (const [code, line] of HARD_ADMIN) expect(limitNextStep(refusal(code), eligibilityFor(role))).toBe(line)
    expect(entryNextStep('hard', eligibilityFor(role))).toBe(ENTRY_NEXT_STEP_HARD_ADMIN)
    expect(ENTRY_NEXT_STEP_HARD_ADMIN).not.toMatch(/board admin|ask/)
  })

  it.each(['member', 'viewer', undefined] as const)('%s keeps the member wording', (role) => {
    for (const [code] of HARD_ADMIN) expect(limitNextStep(refusal(code), eligibilityFor(role))).toMatch(/or ask an admin to raise the (WIP|class) limit\.$/)
    expect(entryNextStep('hard', eligibilityFor(role))).toBe(ENTRY_NEXT_STEP_HARD)
  })

  // Weight limits have no Hard mode: an admin has Move anyway and gets no "ask" line.
  it.each(['weight_limit_exceeded', 'swimlane_weight_limit_exceeded'])('%s says nothing about asking to an admin', (code) => {
    expect(limitNextStep(refusal(code), eligibilityFor('admin'))).toBeNull()
  })
})
