import { describe, it, expect } from 'vitest'
import { reappliedRequirementLine, requirementsReappliedByTrackRemoval } from '../utils/stageSettings'
import type { Column, CustomFieldDefinition, CustomFieldSet, Swimlane } from '../types'

// #2836: removing a field's last stage track deletes its lane exceptions
// (#2832), so a Block or Hard "is satisfied" requirement applies there again.
const col = (over: Partial<Column>): Column => ({
  id: 1, uid: 'c', name: 'Col', position: 0, color: '#000', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null, tracks: [], entry_requirements: [],
  entry_enforcement: null, ...over,
})
const legal = { id: 1, field_id: 41, field_uid: 'f41', name: 'Legal', position: 0 }
const satisfied = (fieldUid: string) => ({
  uid: `r-${fieldUid}`, field_uid: fieldUid, field_set_uid: null, operator: 'satisfied' as const, operand: null, position: 0,
})
const build = col({ id: 1, name: 'Build', position: 0, tracks: [legal] })
const ship = col({ id: 2, name: 'Ship', position: 1, entry_enforcement: 'block', entry_requirements: [satisfied('f41')] })
const release = col({ id: 3, name: 'Release', position: 2, entry_enforcement: 'hard', entry_requirements: [satisfied('f41')] })
const lanes = [
  { id: 8, name: 'EMEA', position: 1, not_applicable_field_ids: [41] },
  { id: 7, name: 'APAC', position: 0, not_applicable_field_ids: [41] },
  { id: 9, name: 'US', position: 2, not_applicable_field_ids: [] },
] as unknown as Swimlane[]

const run = (over: Partial<Parameters<typeof requirementsReappliedByTrackRemoval>[0]> = {}) =>
  requirementsReappliedByTrackRemoval({ column: build, columns: [build, ship, release], swimlanes: lanes, keptFieldIds: new Set(), ...over })

describe('requirementsReappliedByTrackRemoval (#2836)', () => {
  it('names the marked lanes and the Block or Hard stages, in board order', () => {
    expect(run()).toEqual([{ fieldId: 41, fieldName: 'Legal', lanes: ['APAC', 'EMEA'], stages: ['Ship', 'Release'] }])
  })

  it('says nothing while the track is kept', () => {
    expect(run({ keptFieldIds: new Set([41]) })).toEqual([])
  })

  it('says nothing while another stage still tracks the field', () => {
    const other = { ...ship, tracks: [{ ...legal, id: 2 }] }
    expect(run({ columns: [build, other, release] })).toEqual([])
  })

  it('says nothing when no lane is marked not applicable', () => {
    expect(run({ swimlanes: lanes.map((l) => ({ ...l, not_applicable_field_ids: undefined })) })).toEqual([])
  })

  it('skips Warn and turned-off requirements, and other fields', () => {
    const warn = { ...ship, entry_enforcement: 'warn' as const }
    const off = { ...release, entry_enforcement: null }
    expect(run({ columns: [build, warn, off] })).toEqual([])
    const other = { ...ship, entry_requirements: [satisfied('f99')] }
    expect(run({ columns: [build, other] })).toEqual([])
  })

  it("counts the saved stage's own requirement, but not a deleted column's", () => {
    const self = { ...build, entry_enforcement: 'block' as const, entry_requirements: [satisfied('f41')] }
    expect(run({ column: self, columns: [self] })[0].stages).toEqual(['Build'])
    expect(run({ column: self, columns: [self], deleting: true })).toEqual([])
  })

  it('uses the live field name when given', () => {
    expect(run({ fieldName: () => 'Legal review' })[0].fieldName).toBe('Legal review')
    expect(run({ fieldName: () => undefined })[0].fieldName).toBe('Legal')
  })
})

describe('requirementsReappliedByTrackRemoval: field-set lane scope (#2836)', () => {
  const defs = [{ id: 41, uid: 'f41', field_set: 5 }] as unknown as CustomFieldDefinition[]
  const setOf = (swimlanes: number[]) => [{ id: 5, uid: 's5', scope: 'swimlanes', swimlanes }] as unknown as CustomFieldSet[]

  it('says nothing when the field set excludes every marked lane', () => {
    expect(run({ definitions: defs, fieldSets: setOf([9]) })).toEqual([])
  })

  it('still warns for a marked lane inside the set, naming only those lanes', () => {
    expect(run({ definitions: defs, fieldSets: setOf([7, 9]) })).toEqual([
      { fieldId: 41, fieldName: 'Legal', lanes: ['APAC'], stages: ['Ship', 'Release'] },
    ])
  })

  it('treats an all-lanes set like an ungrouped field', () => {
    const all = [{ id: 5, uid: 's5', scope: 'all', swimlanes: [] }] as unknown as CustomFieldSet[]
    expect(run({ definitions: defs, fieldSets: all })[0].lanes).toEqual(['APAC', 'EMEA'])
  })
})

describe('reappliedRequirementLine (#2836)', () => {
  it('reads in the singular for one lane and one stage', () => {
    expect(reappliedRequirementLine({ fieldId: 41, fieldName: 'Legal', lanes: ['APAC'], stages: ['Ship'] })).toBe(
      'No stage will track Legal, so its "not applicable" mark on swimlane APAC will be removed. '
      + 'The entry requirements on Ship that need Legal done will then apply to cards in that swimlane.',
    )
  })

  it('lists several lanes and stages', () => {
    expect(reappliedRequirementLine({ fieldId: 41, fieldName: 'Legal', lanes: ['APAC', 'EMEA', 'US'], stages: ['Ship', 'Release'] })).toBe(
      'No stage will track Legal, so its "not applicable" marks on swimlanes APAC, EMEA and US will be removed. '
      + 'The entry requirements on Ship and Release that need Legal done will then apply to cards in those swimlanes.',
    )
  })
})
