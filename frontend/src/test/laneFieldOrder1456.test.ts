import { describe, it, expect } from 'vitest'
import { laneFieldOrder, laneHasOwnFieldOrder, laneTierFields } from '../utils/laneBand'
import type { LaneTier, Swimlane, SwimlaneCustomFieldDefinition } from '../types'

const def = (id: number, position: number, band_visibility: LaneTier | null = null, extra: Partial<SwimlaneCustomFieldDefinition> = {}) =>
  ({ id, name: `F${id}`, field_type: 'text', position, is_admin_only: false, band_visibility, ...extra }) as SwimlaneCustomFieldDefinition
const lane = (custom_field_order: number[] | null | undefined, values: number[] = []) =>
  ({ id: 1, name: 'North', custom_field_order, custom_field_values: values.map((id) => ({ field_definition: id, value: `v${id}` })) }) as unknown as Swimlane
const ids = (fields: { def: { id: number } }[]) => fields.map((f) => f.def.id)

describe('laneFieldOrder (#1456)', () => {
  // Array order is not board order here, so a result that only copies the input fails.
  const defs = [def(3, 2), def(1, 0), def(4, 3), def(2, 1)]
  const order = (own: number[] | null | undefined, enabled = true) => laneFieldOrder(lane(own), defs, enabled).map((d) => d.id)

  it('is the board order without an own order, or with the board setting off', () => {
    expect(order(null)).toEqual([1, 2, 3, 4])
    expect(order(undefined)).toEqual([1, 2, 3, 4])
    expect(order([])).toEqual([1, 2, 3, 4])
    expect(order([4, 3, 2, 1], false)).toEqual([1, 2, 3, 4])
  })

  it('lists the lane\'s own order first, then fields it does not name in board order', () => {
    expect(order([4, 1, 3, 2])).toEqual([4, 1, 3, 2])
    expect(order([4, 2])).toEqual([4, 2, 1, 3])
  })

  it('ignores ids of deleted fields, and an order of only those is no order', () => {
    expect(order([99, 4, 98, 1])).toEqual([4, 1, 2, 3])
    expect(order([99, 98])).toEqual([1, 2, 3, 4])
    expect(laneHasOwnFieldOrder(lane([99, 98]), defs, true)).toBe(false)
    expect(laneHasOwnFieldOrder(lane([99, 1]), defs, true)).toBe(true)
  })

  it('has no own order with the setting off, with none stored, or before the fields load', () => {
    expect(laneHasOwnFieldOrder(lane([2, 1]), defs, false)).toBe(false)
    expect(laneHasOwnFieldOrder(lane(null), defs, true)).toBe(false)
    expect(laneHasOwnFieldOrder(lane([2, 1]), undefined, true)).toBe(false)
    expect(laneFieldOrder(lane([2, 1]), undefined, true)).toEqual([])
  })

  it('does not reorder the caller\'s array', () => {
    order([4, 1])
    expect(defs.map((d) => d.id)).toEqual([3, 1, 4, 2])
  })
})

describe('laneTierFields with an own order (#1456)', () => {
  const tiered = [def(1, 0, 'band'), def(2, 1, 'band'), def(3, 2, 'band'), def(4, 3, 'details'), def(5, 4, 'details'), def(6, 5, 'hidden'), def(7, 6, 'hidden')]
  const own = lane([7, 6, 5, 4, 3, 2, 1], [1, 2, 3])

  it('sorts Details and Hidden, never the band; overflowing Band fields stay first in board order', () => {
    const out = laneTierFields(own, tiered, true, 6, 1, true)
    expect(ids(out.band)).toEqual([1])
    expect(ids(out.details)).toEqual([2, 3, 5, 4])
    expect(ids(out.hidden)).toEqual([7, 6])
  })

  it('ignores the order with the setting off or left out', () => {
    for (const out of [laneTierFields(own, tiered, true, 6, 1, false), laneTierFields(own, tiered, true, 6, 1)]) {
      expect(ids(out.details)).toEqual([2, 3, 4, 5])
      expect(ids(out.hidden)).toEqual([6, 7])
    }
  })

  it('leaves the tiers of a board with none set to board order', () => {
    // By position 1 and 2 are Band; an own order that puts 4 first must not promote it.
    const unset = [def(1, 0), def(2, 1), def(3, 2), def(4, 3)]
    const out = laneTierFields(lane([4, 3, 2, 1], [1, 2, 3, 4]), unset, true, 6, 2, true)
    expect(ids(out.band)).toEqual([1, 2])
    expect(ids(out.details)).toEqual([4, 3])
  })

  it('keeps an admin-only field from a non-admin wherever the order puts it', () => {
    const defs = [def(1, 0, 'details'), def(2, 1, 'details', { is_admin_only: true }), def(3, 2, 'details')]
    expect(ids(laneTierFields(lane([2, 3, 1]), defs, false, 6, 2, true).details)).toEqual([3, 1])
    expect(ids(laneTierFields(lane([2, 3, 1]), defs, true, 6, 2, true).details)).toEqual([2, 3, 1])
  })
})
