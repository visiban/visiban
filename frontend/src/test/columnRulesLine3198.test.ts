import { describe, expect, it } from 'vitest'
import { columnRulesById, columnRulesLine } from '../utils/columnRulesLine'

const col = (o: Record<string, unknown> = {}) => ({ id: 1, name: 'Review', is_done: false, wip_limit: null, ...o }) as never
const board = (o: Record<string, unknown> = {}) => ({ staleness_threshold_days: 14, custom_field_definitions: [{ uid: 'f1', name: 'Design link' }, { uid: 'f2', name: 'Owner' }, { uid: 'f3', name: 'Size' }], ...o }) as never

describe('columnRulesLine (#3198)', () => {
  it('joins entry needs, WIP and staleness on one line', () => {
    expect(columnRulesLine(col({ entry_requirements: [{ field_uid: 'f1' }], wip_limit: 5 }), board())).toBe('Needs Design link · WIP limit 5 · Stale after 14 days')
  })
  it('caps the named fields', () => {
    expect(columnRulesLine(col({ entry_requirements: [{ field_uid: 'f1' }, { field_uid: 'f2' }, { field_uid: 'f3' }] }), board())).toBe('Needs Design link, Owner +1 · Stale after 14 days')
  })
  it('counts requirements it cannot name', () => {
    expect(columnRulesLine(col({ entry_requirements: [{ field_set_uid: 's' }, { field_set_uid: 't' }] }), board())).toContain('2 entry requirements ·')
  })
  it('uses the column override, singular days, and says No rules for a done column with nothing', () => {
    expect(columnRulesLine(col({ effective_staleness_threshold_days: 1 }), board())).toBe('Stale after 1 day')
    expect(columnRulesLine(col({ is_done: true }), board())).toBe('No rules')
  })
  it('has a line for every column', () => {
    const m = columnRulesById({ ...(board() as object), columns: [col({ id: 1 }), col({ id: 2, is_done: true })] } as never)
    expect([...m.keys()]).toEqual([1, 2])
  })
})
