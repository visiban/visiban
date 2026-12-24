import { describe, it, expect } from 'vitest'
import type { Board, Group } from '../types'
import {
  COUNTS_LOADING, boardProvenanceCaption, boardSignals, countsAsOf, homeCounts, type HomeCounts, filterBoards, statusProvenance, filterCounts, greeting, isAtRisk, needsAttention, openedAgo, phoneSummary,
  lastActivityAt, recentTiles, sortBoards, stagesOverWipLimit, summarize, summaryClauses,
  SIDE_LIST_CAP, capSideList, sideListToggleLabel, stageBar,
} from '../components/Dashboard/homeModel'

const DAY = 24 * 60 * 60 * 1000
const board = (id: number, extra: Partial<Board> = {}): Board => ({
  id, name: `Board ${id}`, group: null, group_name: null, is_starred: false, updated_at: '2026-11-01T00:00:00Z',
  effective_health_status: null, health_auto_enabled: false, health_computed_counts: null, ...extra,
} as unknown as Board)
/** Live counts (#3186) for the given boards: id -> [stale, blocked]. */
const live = (entries: Record<number, [number, number]>): HomeCounts => homeCounts({
  computed_at: '2026-12-16T10:42:00Z',
  results: Object.entries(entries).map(([id, [stale, blocked]]) => ({ board: Number(id), stale, blocked })),
})
const NONE = live({})
const group = (id: number, extra: Partial<Group> = {}): Group => ({ id, name: `G${id}`, parent: null, navigation_only: false, ...extra } as unknown as Group)

describe('greeting', () => {
  const user = { first_name: 'Jane', display_name: 'Jane Doe', username: 'jdoe' }
  it('follows local time of day', () => {
    expect(greeting(user, new Date(2026, 10, 21, 8))).toBe('Good morning, Jane')
    expect(greeting(user, new Date(2026, 10, 21, 13))).toBe('Good afternoon, Jane')
    expect(greeting(user, new Date(2026, 10, 21, 20))).toBe('Good evening, Jane')
  })
  it('falls back to the display name, then the username', () => {
    expect(greeting({ ...user, first_name: '' }, new Date(2026, 10, 21, 8))).toBe('Good morning, Jane Doe')
    expect(greeting({ first_name: '', display_name: '', username: 'jdoe' }, new Date(2026, 10, 21, 8))).toBe('Good morning, jdoe')
  })
})

describe('signals (#3186)', () => {
  it('reads the live counts, whether or not the board has auto health', () => {
    expect(boardSignals(1, live({ 1: [5, 3] }))).toEqual({ stale: 5, blocked: 3 })
    expect(boardSignals(1, live({ 1: [0, 0] }))).toEqual({ stale: 0, blocked: 0 })
  })
  it('never falls back to the stored auto-health snapshot', () => {
    // The board carries snapshot counts; until the live ones load there are none to show.
    expect(boardSignals(1, COUNTS_LOADING)).toBeNull()
    expect(boardSignals(1, { status: 'error' })).toBeNull()
  })
  it('is null for a board the counts do not cover (added since, or not openable)', () => {
    expect(boardSignals(2, live({ 1: [1, 1] }))).toBeNull()
  })
})

describe('countsAsOf (#3186)', () => {
  const user = { timezone: 'UTC', time_format: '12h', date_format: 'MM/DD/YYYY' }
  it('gives the time alone when the counts are from today', () => {
    expect(countsAsOf('2026-12-16T10:42:00Z', user, new Date('2026-12-16T18:00:00Z'))).toBe('Stale and blocked counts as of 10:42 AM.')
  })
  it('puts the date first when they are not from today', () => {
    expect(countsAsOf('2026-12-15T22:05:00Z', user, new Date('2026-12-16T01:00:00Z'))).toBe('Stale and blocked counts as of 12/15/2026 10:05 PM.')
  })
  it('follows the user\'s time zone and 24-hour preference', () => {
    const berlin = { timezone: 'Europe/Berlin', time_format: '24h', date_format: 'YYYY-MM-DD' }
    expect(countsAsOf('2026-12-16T10:42:00Z', berlin, new Date('2026-12-16T12:00:00Z'))).toBe('Stale and blocked counts as of 11:42.')
  })
})

describe('summary line', () => {
  it('builds every clause and marks the at-risk one separately', () => {
    // Board 3 has auto health off: its live counts count like any other (#3186).
    const boards = [board(1, { effective_health_status: 'at_risk' }), board(2, { effective_health_status: 'off_track' }), board(3)]
    const c = summaryClauses(summarize(boards, [group(1), group(2), group(3, { navigation_only: true })], live({ 1: [4, 1], 2: [1, 1], 3: [0, 1] })))
    expect(c.lead).toBe('3 boards across 2 groups.')
    expect(c.atRisk).toBe('2 boards are at risk.')
    expect(c.signals).toBe('5 stale and 3 blocked cards.')
  })
  it('says so when nothing is stale or blocked, and never says "this week" or "auto health"', () => {
    const c = summaryClauses(summarize([board(1)], [group(1)], live({ 1: [0, 0] })))
    expect(c).toEqual({ lead: '1 board across 1 group.', atRisk: null, signals: 'No stale or blocked cards.' })
    expect(summaryClauses(summarize([board(1), board(2)], [], NONE)).lead).toBe('2 boards.')
    const one = summaryClauses(summarize([board(1, { effective_health_status: 'at_risk' })], [], live({ 1: [1, 0] })))
    expect(one.atRisk).toBe('1 board is at risk.')
    expect(one.signals).toBe('1 stale card.')
    expect(JSON.stringify(one)).not.toMatch(/this week|auto health/i)
  })
  it('leaves the counts out while they load or after they failed', () => {
    for (const counts of [COUNTS_LOADING, { status: 'error' } as HomeCounts]) {
      const s = summarize([board(1, { effective_health_status: 'at_risk' })], [], counts)
      expect(s).toMatchObject({ stale: null, blocked: null })
      expect(summaryClauses(s).signals).toBeNull()
      expect(phoneSummary(s)).toBe('1 board at risk')
    }
  })
  it('has a phone form', () => {
    expect(phoneSummary(summarize([board(1, { effective_health_status: 'at_risk' })], [], live({ 1: [4, 1] })))).toBe('1 board at risk · 4 stale, 1 blocked cards')
    expect(phoneSummary(summarize([board(1)], [], live({ 1: [0, 1] })))).toBe('1 blocked card')
    expect(phoneSummary(summarize([board(1)], [], live({ 1: [0, 0] })))).toBeNull()
  })
})

describe('filters', () => {
  const boards = [
    board(1, { is_starred: true }),
    board(2, { group: 5, effective_health_status: 'at_risk' }),
    board(3, { effective_health_status: 'on_track' }),
  ]
  it('counts and filters', () => {
    expect(filterCounts(boards)).toEqual({ all: 3, starred: 1, personal: 2, at_risk: 1 })
    expect(filterBoards(boards, 'personal').map((b) => b.id)).toEqual([1, 3])
    expect(filterBoards(boards, 'at_risk').map((b) => b.id)).toEqual([2])
    expect(filterBoards(boards, 'all')).toHaveLength(3)
  })
  it('counts off track as at risk', () => {
    expect(isAtRisk({ effective_health_status: 'off_track' })).toBe(true)
    expect(isAtRisk({ effective_health_status: 'on_track' })).toBe(false)
    expect(isAtRisk({ effective_health_status: null })).toBe(false)
  })
  it('sorts starred first, then newest update', () => {
    const sorted = sortBoards([board(1, { updated_at: '2026-11-01T00:00:00Z' }), board(2, { updated_at: '2026-11-09T00:00:00Z' }), board(3, { is_starred: true, updated_at: '2026-10-01T00:00:00Z' })])
    expect(sorted.map((b) => b.id)).toEqual([3, 2, 1])
  })
})

describe('needsAttention', () => {
  const now = Date.now()
  const overdue = (days: number): Partial<Board> => ({
    effective_health_status: 'at_risk', health_status: 'at_risk', health_status_origin: 'manual',
    health_status_changed_at: new Date(now - (days + 14) * DAY).toISOString(), health_review_due_at: new Date(now - 4 * DAY).toISOString(),
  } as Partial<Board>)

  it('ranks by blocked, then stale, then days overdue, and writes the meta line', () => {
    const items = needsAttention(
      [
        board(1, { name: 'Stale only' }),
        board(2, { name: 'Blocked', effective_health_status: 'at_risk' }),
        board(3, { name: 'Overdue', ...overdue(20) }),
        board(4, { name: 'Quiet' }),
        board(5, { name: 'Overdue more', ...overdue(40) }),
      ],
      [],
      live({ 1: [2, 0], 2: [5, 3], 4: [0, 0] }),
      now,
    )
    expect(items.map((i) => i.name)).toEqual(['Blocked', 'Stale only', 'Overdue more', 'Overdue'])
    expect(items[0]).toMatchObject({ meta: '5 stale, 3 blocked · At risk', severity: 'danger' })
    expect(items[1]).toMatchObject({ meta: '2 stale', severity: 'warning' })
    expect(items[2].meta).toMatch(/^Health status not reviewed in \d+ days$/)
  })

  it.each([
    ['manual', null, '2 stale · On track (set by hand)'],
    ['inherited', { id: 9, name: 'Platform', changed_at: null }, '2 stale · On track (inherited from Platform)'],
    ['inherited', null, '2 stale · On track (inherited)'],
    ['computed', null, '2 stale · On track'],
    [null, null, '2 stale · On track'],
  ])('says where a %s status beside counts came from (#3024)', (origin, source, meta) => {
    const [item] = needsAttention([board(1, { effective_health_status: 'on_track', health_status_origin: origin, health_status_source: source } as Partial<Board>)], [], live({ 1: [2, 0] }), now)
    expect(item.meta).toBe(meta)
  })

  it('adds no provenance without a status, or on a cue-only row (#3024)', () => {
    const items = needsAttention(
      [board(1, { health_status_origin: 'manual' } as Partial<Board>), board(2, { name: 'Cue', ...overdue(10) })],
      [],
      live({ 1: [2, 0] }),
      now,
    )
    expect(items.map((i) => i.meta)).toEqual(['2 stale', expect.stringMatching(/^Health status not reviewed in \d+ days$/)])
  })

  it('includes overdue groups, top-level ones too (#3029), but not navigation-only ones', () => {
    const g = (id: number, parent: number | null, extra: Record<string, unknown> = {}) => group(id, {
      parent, effective_health_status: 'at_risk', health_status: 'at_risk', health_status_source: null,
      health_status_changed_at: new Date(now - 18 * DAY).toISOString(), health_review_due_at: new Date(now - 4 * DAY).toISOString(), ...extra,
    } as Partial<Group>)
    const items = needsAttention([], [g(1, null), g(2, 1), g(3, 1, { navigation_only: true })], NONE, now)
    expect(items.map((i) => [i.kind, i.id])).toEqual([['group', 1], ['group', 2]])
  })

  it('adds the review cue after counts when a board has both', () => {
    const [item] = needsAttention([board(1, overdue(10))], [], live({ 1: [1, 0] }), now)
    expect(item.meta).toMatch(/^1 stale · At risk \(set by hand\) · not reviewed in \d+ days$/)
  })

  it('lists only review cues when the counts failed, and ignores the stored snapshot (#3186)', () => {
    const snapshot = { health_auto_enabled: true, health_computed_counts: { open: 9, overdue: 0, stale: 4, blocked: 4, flagged: 4 } } as Partial<Board>
    const items = needsAttention([board(1, snapshot), board(2, { name: 'Cue', ...overdue(10) })], [], { status: 'error' }, now)
    expect(items.map((i) => i.name)).toEqual(['Cue'])
  })
})

describe('recents', () => {
  it('formats "<N> ago" and tolerates a missing timestamp', () => {
    const now = 1_000_000_000
    expect(openedAgo(undefined, now)).toBe('')
    expect(openedAgo(now - 20_000, now)).toBe('just now')
    expect(openedAgo(now - 5 * 60_000, now)).toBe('5m ago')
    expect(openedAgo(now - 3 * 3_600_000, now)).toBe('3h ago')
    expect(openedAgo(now - 2 * 86_400_000, now)).toBe('2d ago')
  })
  it('keeps at most 3 recents that still resolve to a board', () => {
    const boards = [board(1), board(2), board(4), board(5)]
    const recents = [1, 3, 2, 4, 5].map((id) => ({ id, name: `B${id}` }))
    expect(recentTiles(recents, boards).map((t) => t.board.id)).toEqual([1, 2, 4])
  })
})

describe('side list caps and the group avatar stack (#2487)', () => {
  it('capSideList keeps the first SIDE_LIST_CAP rows until expanded', () => {
    const rows = [1, 2, 3, 4, 5, 6, 7]
    expect(capSideList(rows, false)).toEqual([1, 2, 3, 4, 5])
    expect(capSideList(rows, true)).toEqual(rows)
    expect(capSideList(rows, false, 2)).toEqual([1, 2])
    expect(SIDE_LIST_CAP).toBe(5)
  })

  it('sideListToggleLabel names the total while capped', () => {
    expect(sideListToggleLabel(7, false)).toBe('Show all 7')
    expect(sideListToggleLabel(7, true)).toBe('Show fewer')
  })


})

describe('stage bar (#2483)', () => {
  const st = (name: string, card_count: number) => ({ uid: name, name, color: '#112233', card_count })

  it('is null when the server sends no stage_counts (older server) or the board has no columns', () => {
    expect(stageBar({})).toBeNull()
    expect(stageBar({ stage_counts: [] })).toBeNull()
  })

  it('draws only stages with cards, names the first and last stage, and labels every stage', () => {
    const m = stageBar({ stage_counts: [st('Backlog', 0), st('Doing', 3), st('Review', 0), st('Done', 1)] })!
    expect(m.segments.map((s) => s.name)).toEqual(['Doing', 'Done'])
    expect(m.total).toBe(4)
    expect(m.first).toBe('Backlog')
    expect(m.last).toBe('Done')
    expect(m.label).toBe('Cards by column: Backlog 0, Doing 3, Review 0, Done 1')
  })

  it('names a single stage once', () => {
    const m = stageBar({ stage_counts: [st('Todo', 2)] })!
    expect(m.first).toBe('Todo')
    expect(m.last).toBeNull()
  })

  it('keeps the ends on a board with no cards yet', () => {
    const m = stageBar({ stage_counts: [st('Todo', 0), st('Done', 0)] })!
    expect(m.segments).toEqual([])
    expect(m.total).toBe(0)
    expect([m.first, m.last]).toEqual(['Todo', 'Done'])
  })
})

describe('status provenance caption (#3028)', () => {
  const src = { id: 9, name: 'Platform', changed_at: null }
  const withOrigin = (extra: Partial<Board>) => board(1, { effective_health_status: 'on_track', ...extra } as Partial<Board>)

  it.each([
    ['manual', null, 'set by hand'],
    ['inherited', src, 'inherited from Platform'],
    ['inherited', null, 'inherited'],
    ['computed', null, ''],
    [null, null, ''],
  ])('says %s in bare words', (origin, source, words) => {
    const b = withOrigin({ health_status_origin: origin, health_status_source: source } as Partial<Board>)
    expect(statusProvenance(b)).toBe(words)
    expect(boardProvenanceCaption(b)).toBe(words)
  })

  it('stays off with no status, even for a manual origin', () => {
    const manual = { health_status_origin: 'manual' } as Partial<Board>
    expect(boardProvenanceCaption(board(1, { effective_health_status: null, ...manual } as Partial<Board>))).toBe('')
  })

  it('shows for a status on a board without auto health: counts no longer gate it (#3186)', () => {
    expect(boardProvenanceCaption(board(1, { effective_health_status: 'on_track', health_status_origin: 'manual' } as Partial<Board>))).toBe('set by hand')
  })
})

describe('columns over WIP limit (#471)', () => {
  const st = (card_count: number, wip_limit?: number | null) => ({ uid: 'u', name: 'n', color: '#112233', card_count, wip_limit })

  it.each([
    ['under', [st(2, 3)], 0],
    ['at the limit', [st(3, 3)], 0],
    ['over', [st(4, 3)], 1],
    ['a limit of 0, which is no limit', [st(4, 0)], 0],
    ['a null limit', [st(4, null)], 0],
    ['a server that sends no limit', [st(4)], 0],
    ['several stages', [st(4, 3), st(3, 3), st(9, 1)], 2],
    ['no columns', [], 0],
  ])('%s', (_name, stage_counts, over) => {
    expect(stagesOverWipLimit({ stage_counts })).toBe(over)
  })

  it('is 0 when the server sends no stage_counts', () => {
    expect(stagesOverWipLimit({})).toBe(0)
  })
})

describe('last activity (#471)', () => {
  it('prefers last_activity_at and falls back to updated_at when it is missing or null', () => {
    const updated_at = '2026-11-01T00:00:00Z'
    expect(lastActivityAt({ updated_at, last_activity_at: '2026-12-01T00:00:00Z' })).toBe('2026-12-01T00:00:00Z')
    expect(lastActivityAt({ updated_at, last_activity_at: null })).toBe(updated_at)
    expect(lastActivityAt({ updated_at })).toBe(updated_at)
  })

  it('sorts by it, so the order matches the "Updated" times', () => {
    const sorted = sortBoards([
      board(1, { updated_at: '2026-11-09T00:00:00Z' }),
      board(2, { updated_at: '2026-11-01T00:00:00Z', last_activity_at: '2026-12-01T00:00:00Z' }),
    ])
    expect(sorted.map((b) => b.id)).toEqual([2, 1])
  })
})
