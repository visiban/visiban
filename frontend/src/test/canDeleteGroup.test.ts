import { describe, it, expect } from 'vitest'
import type { Group } from '../types'
import { canDeleteGroup, deleteStandingPending } from '../utils/canDeleteGroup'

describe('canDeleteGroup (#2129)', () => {
  it('allows the owner', () => {
    expect(canDeleteGroup({ ownerId: 1, userId: 1, hasAllContentAccess: false, isAdminAbove: true })).toBe(true)
  })
  it('refuses a non-owner', () => {
    expect(canDeleteGroup({ ownerId: 2, userId: 1, hasAllContentAccess: false, isAdminAbove: true })).toBe(false)
  })
  it('allows all-content access', () => {
    expect(canDeleteGroup({ ownerId: 2, userId: 1, hasAllContentAccess: true, isAdminAbove: false })).toBe(true)
  })
  it('refuses when ids are missing', () => {
    expect(canDeleteGroup({ ownerId: null, userId: null, hasAllContentAccess: false, isAdminAbove: true })).toBe(false)
  })
  it('refuses an owner with no admin standing above a subgroup (#3605)', () => {
    expect(canDeleteGroup({ ownerId: 1, userId: 1, hasAllContentAccess: false, isAdminAbove: false })).toBe(false)
  })
})

describe('deleteStandingPending (#3605)', () => {
  const grp = (id: number, parent: number | null) => ({ id, parent }) as Group
  const map = (...groups: Group[]) => new Map(groups.map((g) => [g.id, g] as const))
  it('is pending only while the groups above are still loading', () => {
    expect(deleteStandingPending(grp(2, 1), map(grp(2, 1)), true)).toBe(true)
    expect(deleteStandingPending(grp(2, 1), map(grp(2, 1)), false)).toBe(false)
    expect(deleteStandingPending(grp(2, 1), map(grp(2, 1), grp(1, null)), true)).toBe(false)
    expect(deleteStandingPending(grp(2, null), map(), true)).toBe(false)
  })
})
