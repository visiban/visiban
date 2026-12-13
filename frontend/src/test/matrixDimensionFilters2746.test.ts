import { describe, it, expect } from 'vitest'
import { clearDimensionKeys, matrixDimensionFilters, matrixUnappliedCardFields, toggleDimensionResolution } from '../utils/matrixDimensionFilters'
import { EMPTY_FILTER } from '../components/Board/FilterBar'

const defs = [
  { id: 11, field_type: 'dropdown', is_dimension: true },
  { id: 12, field_type: 'dropdown', is_dimension: true },
  { id: 13, field_type: 'text', is_dimension: false },
] as never

describe('matrix dimension filters (#2746)', () => {
  it('toggles a resolution on the shared entry in display order and drops the key when empty', () => {
    const a = toggleDimensionResolution(EMPTY_FILTER, 11, 'done')
    const b = toggleDimensionResolution(a, 11, 'open')
    expect(b.customFields[11]).toMatchObject({ kind: 'choice', resolutions: ['open', 'done'] })
    const c = toggleDimensionResolution(toggleDimensionResolution(b, 11, 'open'), 11, 'done')
    expect(c.customFields[11]).toEqual({ kind: 'choice', values: [] })
  })

  it('clears only the dimension keys and keeps exact choices', () => {
    const f = { ...EMPTY_FILTER, customFields: { 11: { kind: 'choice' as const, values: ['Passed'], resolutions: ['open' as const], stale: true } } }
    expect(clearDimensionKeys(f, 11).customFields[11]).toEqual({ kind: 'choice', values: ['Passed'] })
    expect(clearDimensionKeys(f, 99)).toBe(f)
    expect(clearDimensionKeys({ ...EMPTY_FILTER, customFields: { 13: { kind: 'text', query: 'x' } } }, 13).customFields[13]).toEqual({ kind: 'text', query: 'x' })
  })

  it('applies plain dimension keys and leaves exact choices, other operators and other fields unapplied', () => {
    const cf = {
      11: { kind: 'choice' as const, values: [], resolutions: ['open' as const], unassigned: true },
      12: { kind: 'choice' as const, values: ['Pending'], resolutions: ['done' as const] },
      13: { kind: 'text' as const, query: 'abc' },
    }
    expect(matrixDimensionFilters(cf, defs)).toEqual({ 11: { resolutions: ['open'], unassigned: true, stale: false } })
    expect(matrixUnappliedCardFields(cf, defs)).toBe(true)
    expect(matrixUnappliedCardFields({ 11: cf[11] }, defs)).toBe(false)
    expect(matrixUnappliedCardFields({ 11: { kind: 'choice', values: [], op: 'not_in', operands: ['x'], resolutions: ['open'] } }, defs)).toBe(true)
    expect(matrixUnappliedCardFields({}, defs)).toBe(false)
  })
})
