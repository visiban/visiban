import { describe, it, expect } from 'vitest'
import { entryRequirementsSummary } from '../utils/columnSettings'

// Column settings' read-only Requirements summary (#3115): the enforcement mode, then where it applies.
describe('entryRequirementsSummary (#3115)', () => {
  it('names the lanes a requirement applies in', () => {
    expect(entryRequirementsSummary({ mode: 'block', laneNames: ['APAC', 'EMEA'] })).toBe('Block, in APAC, EMEA')
  })

  it('says "every swimlane" when no lane is named', () => {
    expect(entryRequirementsSummary({ mode: 'warn', laneNames: [] })).toBe('Warn, every swimlane')
    expect(entryRequirementsSummary({ mode: 'hard', laneNames: [] })).toBe('Hard, every swimlane')
  })
})
