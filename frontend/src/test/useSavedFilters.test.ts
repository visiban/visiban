import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { useSavedFilters } from '../hooks/useSavedFilters'
import { EMPTY_FILTER } from '../components/Board/FilterBar'
import type { FilterState } from '../components/Board/FilterBar'
import type { SavedFilter } from '../types'

// Mock the API module so tests do not hit the network.
vi.mock('../api/savedFilters', () => ({
  listSavedFilters: vi.fn(),
  createSavedFilter: vi.fn(),
  deleteSavedFilter: vi.fn(),
}))

import * as savedFiltersApi from '../api/savedFilters'

const makeFilter = (id: number, name: string): SavedFilter => ({
  id,
  name,
  state_json: { search: 'bug', assigneeIds: [], labelIds: [], priorities: ['high'], dueDate: null },
  state_version: 1,
  created_at: '2026-03-25T10:00:00Z',
})

describe('useSavedFilters', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('loads saved filters on mount', async () => {
    const filters = [makeFilter(1, 'Alpha'), makeFilter(2, 'Beta')]
    vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue(filters)

    const { result } = renderHook(() => useSavedFilters(1))

    expect(result.current.loading).toBe(true)
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.savedFilters).toEqual(filters)
    expect(result.current.error).toBeNull()
  })

  it('reports loaded only after a successful fetch (#3199)', async () => {
    vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([makeFilter(1, 'Alpha')])
    const ok = renderHook(() => useSavedFilters(1))
    expect(ok.result.current.loaded).toBe(false)
    await waitFor(() => expect(ok.result.current.loaded).toBe(true))

    vi.mocked(savedFiltersApi.listSavedFilters).mockRejectedValue(new Error('Network error'))
    const bad = renderHook(() => useSavedFilters(2))
    await waitFor(() => expect(bad.result.current.error).not.toBeNull())
    expect(bad.result.current.loaded).toBe(false)
  })

  it('sets error when load fails', async () => {
    vi.mocked(savedFiltersApi.listSavedFilters).mockRejectedValue(new Error('Network error'))

    const { result } = renderHook(() => useSavedFilters(1))

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.savedFilters).toEqual([])
    expect(result.current.error).toBeTruthy()
  })

  it('empty state when no saved filters exist', async () => {
    vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])

    const { result } = renderHook(() => useSavedFilters(1))
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.savedFilters).toEqual([])
  })

  it('saveFilter adds the new filter to the list', async () => {
    vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
    const newFilter = makeFilter(10, 'My preset')
    vi.mocked(savedFiltersApi.createSavedFilter).mockResolvedValue(newFilter)

    const { result } = renderHook(() => useSavedFilters(1))
    await waitFor(() => expect(result.current.loading).toBe(false))

    const filters: FilterState = { ...EMPTY_FILTER, search: 'hello' }
    await act(async () => {
      const outcome = await result.current.saveFilter('My preset', filters)
      expect(outcome.error).toBeUndefined()
    })

    expect(result.current.savedFilters).toHaveLength(1)
    expect(result.current.savedFilters[0].name).toBe('My preset')
  })

  it('saveFilter normalizes an inactive number range so the serializer accepts it (#2357)', async () => {
    vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
    vi.mocked(savedFiltersApi.createSavedFilter).mockResolvedValue(makeFilter(11, 'Ranges'))
    const { result } = renderHook(() => useSavedFilters(1))
    await waitFor(() => expect(result.current.loading).toBe(false))

    const active = { kind: 'number' as const, equals: '', op: 'between' as const, min: '3', max: '' }
    const filters: FilterState = {
      ...EMPTY_FILTER,
      customFields: {
        7: active,
        8: { kind: 'number', equals: '', op: 'between', min: '', max: '' },
        9: { kind: 'number', equals: '', op: 'between', min: ' ', max: '' },
        10: { kind: 'number', equals: '5' },
      },
    }
    await act(async () => { await result.current.saveFilter('Ranges', filters) })

    const sent = vi.mocked(savedFiltersApi.createSavedFilter).mock.calls[0][1].state_json as {
      customFields: Record<string, { op?: string; min?: string; max?: string; equals: string }>
    }
    expect(sent.customFields['7']).toEqual(active)
    for (const id of ['8', '9']) {
      expect(sent.customFields[id]).toEqual({ kind: 'number', equals: '' })
    }
    expect(sent.customFields['10']).toEqual({ kind: 'number', equals: '5' })
    // Serializer rule: no "between" entry without a non-blank bound.
    for (const e of Object.values(sent.customFields)) {
      if (e.op === 'between') expect((e.min ?? '').trim() || (e.max ?? '').trim()).toBeTruthy()
    }
    // Live editor state is not mutated.
    expect(filters.customFields[8]).toEqual({ kind: 'number', equals: '', op: 'between', min: '', max: '' })
  })

  it('saveFilter returns error when API rejects', async () => {
    vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
    vi.mocked(savedFiltersApi.createSavedFilter).mockRejectedValue({
      response: { data: { detail: 'A saved filter with this name already exists on this board.' } },
    })

    const { result } = renderHook(() => useSavedFilters(1))
    await waitFor(() => expect(result.current.loading).toBe(false))

    await act(async () => {
      const outcome = await result.current.saveFilter('Dupe', EMPTY_FILTER)
      expect(outcome.error).toContain('already exists')
    })

    // List should be unchanged on failure
    expect(result.current.savedFilters).toHaveLength(0)
  })

  it('removeFilter removes the filter from the list immediately', async () => {
    const existing = [makeFilter(1, 'Alpha'), makeFilter(2, 'Beta')]
    vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue(existing)
    vi.mocked(savedFiltersApi.deleteSavedFilter).mockResolvedValue(undefined as never)

    const { result } = renderHook(() => useSavedFilters(1))
    await waitFor(() => expect(result.current.loading).toBe(false))

    await act(async () => {
      await result.current.removeFilter(1)
    })

    expect(result.current.savedFilters).toHaveLength(1)
    expect(result.current.savedFilters[0].id).toBe(2)
  })

  describe('hydrateFilter', () => {
    it('loads a saved Match any join, and ignores any other value (#1309)', async () => {
      vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
      const { result } = renderHook(() => useSavedFilters(1))
      await waitFor(() => expect(result.current.loading).toBe(false))
      const any = makeFilter(1, 'Any')
      any.state_json = { cardJoin: 'or' }
      expect(result.current.hydrateFilter(any).cardJoin).toBe('or')
      const junk = makeFilter(2, 'Junk')
      junk.state_json = { cardJoin: 'xor' }
      expect(result.current.hydrateFilter(junk)).not.toHaveProperty('cardJoin')
    })

    it('loads a saved labels-match-any, and an old filter without it keeps match all (#3048)', async () => {
      vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
      const { result } = renderHook(() => useSavedFilters(1))
      await waitFor(() => expect(result.current.loading).toBe(false))
      const any = makeFilter(1, 'Any')
      any.state_json = { labelIds: [1, 2], labelJoin: 'or' }
      expect(result.current.hydrateFilter(any).labelJoin).toBe('or')
      const old = makeFilter(2, 'Old')
      old.state_json = { labelIds: [1, 2] }
      expect(result.current.hydrateFilter(old)).not.toHaveProperty('labelJoin')
      const junk = makeFilter(3, 'Junk')
      junk.state_json = { labelIds: [1, 2], labelJoin: 'any' }
      expect(result.current.hydrateFilter(junk)).not.toHaveProperty('labelJoin')
    })

    it('reads a Custom due range, drops a malformed bound, and omits it from an old filter without one (#2742)', async () => {
      vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
      const { result } = renderHook(() => useSavedFilters(1))
      await waitFor(() => expect(result.current.loading).toBe(false))
      const ranged = makeFilter(1, 'March')
      ranged.state_json = { dueRange: { from: '2026-03-01', to: '2026-03-31' } }
      expect(result.current.hydrateFilter(ranged)).toMatchObject({ dueDate: null, dueRange: { from: '2026-03-01', to: '2026-03-31' } })
      const half = makeFilter(2, 'Half')
      half.state_json = { dueRange: { from: '2026-03-01', to: 'next week' } }
      expect(result.current.hydrateFilter(half).dueRange).toEqual({ from: '2026-03-01' })
      const bad = makeFilter(3, 'Bad')
      bad.state_json = { dueRange: 'March' }
      expect(result.current.hydrateFilter(bad)).not.toHaveProperty('dueRange')
      const old = makeFilter(4, 'Old')
      old.state_json = { dueDate: 'overdue' }
      const fs = result.current.hydrateFilter(old)
      expect(fs.dueDate).toBe('overdue')
      expect(fs).not.toHaveProperty('dueRange')
    })

    it('reads sub-column and track-state filters, and omits them when absent or malformed (#2367)', async () => {
      vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
      const { result } = renderHook(() => useSavedFilters(1))
      await waitFor(() => expect(result.current.loading).toBe(false))
      const withStage = makeFilter(1, 'Stages')
      withStage.state_json = { subColumnIds: [3, 'x', 4], trackStates: ['open', 'bogus'] }
      expect(result.current.hydrateFilter(withStage)).toMatchObject({ subColumnIds: [3, 4], trackStates: ['open'] })
      const bad = makeFilter(2, 'Bad')
      bad.state_json = { subColumnIds: 'nope', trackStates: 5 }
      const fs = result.current.hydrateFilter(bad)
      expect(fs).not.toHaveProperty('subColumnIds')
      expect(fs).not.toHaveProperty('trackStates')
    })

    it('reads the parent filter and omits it when absent or malformed (#2209)', async () => {
      vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
      const { result } = renderHook(() => useSavedFilters(1))
      await waitFor(() => expect(result.current.loading).toBe(false))
      const hydrate = (v: unknown) => {
        const f = makeFilter(1, 'Parent')
        f.state_json = { parentFilter: v }
        return result.current.hydrateFilter(f)
      }
      expect(hydrate(5).parentFilter).toBe(5)
      expect(hydrate('none').parentFilter).toBe('none')
      expect(hydrate('x')).not.toHaveProperty('parentFilter')
      expect(hydrate(0)).not.toHaveProperty('parentFilter')
    })

    it('converts a SavedFilter back to a valid FilterState', async () => {
      vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
      const { result } = renderHook(() => useSavedFilters(1))
      await waitFor(() => expect(result.current.loading).toBe(false))

      const sf = makeFilter(1, 'Test')
      const fs = result.current.hydrateFilter(sf)

      expect(fs.search).toBe('bug')
      expect(fs.priorities).toEqual(['high'])
      expect(fs.assigneeIds).toEqual([])
      expect(fs.labelIds).toEqual([])
      expect(fs.dueDate).toBeNull()
    })

    it('falls back to EMPTY_FILTER values for corrupt state_json fields', async () => {
      vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
      const { result } = renderHook(() => useSavedFilters(1))
      await waitFor(() => expect(result.current.loading).toBe(false))

      const corrupt: SavedFilter = {
        id: 1,
        name: 'Corrupt',
        state_json: {
          search: 123,         // wrong type
          assigneeIds: 'nope', // wrong type
          priorities: null,    // wrong type
          dueDate: 'badval',   // invalid value
        } as unknown as Record<string, unknown>,
        state_version: 1,
        created_at: '2026-01-01T00:00:00Z',
      }

      const fs = result.current.hydrateFilter(corrupt)

      expect(fs.search).toBe(EMPTY_FILTER.search)
      expect(fs.assigneeIds).toEqual(EMPTY_FILTER.assigneeIds)
      expect(fs.priorities).toEqual(EMPTY_FILTER.priorities)
      expect(fs.dueDate).toBe(EMPTY_FILTER.dueDate)
    })

    it('preserves all valid dueDate values', async () => {
      vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
      const { result } = renderHook(() => useSavedFilters(1))
      await waitFor(() => expect(result.current.loading).toBe(false))

      const validDueDates: FilterState['dueDate'][] = ['overdue', 'today', 'this_week', 'none', null]
      for (const dueDate of validDueDates) {
        const sf: SavedFilter = {
          id: 1,
          name: 'DueTest',
          state_json: { dueDate } as Record<string, unknown>,
          state_version: 1,
          created_at: '2026-01-01T00:00:00Z',
        }
        const fs = result.current.hydrateFilter(sf)
        expect(fs.dueDate).toBe(dueDate)
      }
    })

    it('hydrates payloads from a newer client (unknown higher version) via the v1 reader', async () => {
      // A mixed-version deploy — the user logs into an older client but a
      // newer client already wrote a v2 payload. Shared v1 keys must still
      // load rather than silently resetting to EMPTY_FILTER.
      vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
      const { result } = renderHook(() => useSavedFilters(1))
      await waitFor(() => expect(result.current.loading).toBe(false))

      const future: SavedFilter = {
        id: 1,
        name: 'From future client',
        state_json: { search: 'ship', priorities: ['urgent'] },
        state_version: 99,
        created_at: '2026-04-17T00:00:00Z',
      }

      const fs = result.current.hydrateFilter(future)

      expect(fs.search).toBe('ship')
      expect(fs.priorities).toEqual(['urgent'])
    })

    // #2205
    it('restores a saved laneFilter and drops a malformed one', async () => {
      vi.mocked(savedFiltersApi.listSavedFilters).mockResolvedValue([])
      const { result } = renderHook(() => useSavedFilters(1))
      await waitFor(() => expect(result.current.loading).toBe(false))
      const laneFilter = { items: [{ kind: 'rule', id: 1, join: 'and', field: 7, op: 'is', value: 'Priya' }] }
      const good = { ...makeFilter(1, 'Lanes'), state_json: { laneFilter } }
      expect(result.current.hydrateFilter(good).laneFilter).toEqual(laneFilter)
      const bad = { ...makeFilter(2, 'Bad'), state_json: { laneFilter: { items: 'x' } } }
      expect(result.current.hydrateFilter(bad)).not.toHaveProperty('laneFilter')
      expect(result.current.hydrateFilter(makeFilter(3, 'Old'))).not.toHaveProperty('laneFilter')
    })
  })
})
