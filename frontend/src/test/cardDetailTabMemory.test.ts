import { describe, it, expect } from 'vitest'
import { CARD_DETAIL_TAB_LABELS, cardDetailTabsFor, getRememberedCardDetailTab, parseCardDetailTab, rememberCardDetailTab, cardCanHaveChildren } from '../components/Card/cardDetailTabMemory'
import { lastActivitySummary } from '../utils/cardTimelineLabels'

describe('card detail tab memory (#967)', () => {
  it('parses known tab values and rejects everything else', () => {
    expect(parseCardDetailTab('details')).toBe('details')
    expect(parseCardDetailTab('comments')).toBe('comments')
    expect(parseCardDetailTab('children')).toBe('children')
    // #2905: old links keep working; History folded into Comments and history, "card" names the Card tab.
    expect(parseCardDetailTab('history')).toBe('comments')
    expect(parseCardDetailTab('card')).toBe('details')
    expect(parseCardDetailTab('activity')).toBeNull()
    expect(parseCardDetailTab('toString')).toBeNull()
    expect(parseCardDetailTab('__proto__')).toBeNull()
    expect(parseCardDetailTab('')).toBeNull()
    expect(parseCardDetailTab(null)).toBeNull()
    expect(parseCardDetailTab(undefined)).toBeNull()
  })

  it('offers Children, after Details, only on a parent-tier board (#2209)', () => {
    expect(CARD_DETAIL_TAB_LABELS).toEqual({ details: 'Card', children: 'Children', comments: 'Comments and history' })
    expect(cardDetailTabsFor({ cards_can_have_children: true })).toEqual(['details', 'children', 'comments'])
    expect(cardDetailTabsFor({ cards_can_have_children: false })).toEqual(['details', 'comments'])
    expect(cardDetailTabsFor({})).toEqual(['details', 'comments'])
    // #2446: a leftover parent on a flag-off board (the server sends its rollup) keeps the Children tab.
    const rollup = { total: 2, done: 0, blocked: 0, hidden: 0 }
    expect(cardDetailTabsFor({ cards_can_have_children: false }, { children_rollup: rollup })).toEqual(['details', 'children', 'comments'])
    expect(cardDetailTabsFor({ cards_can_have_children: false }, { children_rollup: undefined })).toEqual(['details', 'comments'])
    expect(cardDetailTabsFor({ cards_can_have_children: false }, null)).toEqual(['details', 'comments'])
    expect(cardCanHaveChildren({ cards_can_have_children: true }, {})).toBe(true)
    expect(cardCanHaveChildren({}, { children_rollup: null })).toBe(false)
  })

  it('remembers the last tab in memory, never in storage', () => {
    rememberCardDetailTab('comments')
    expect(getRememberedCardDetailTab()).toBe('comments')
    expect(Object.keys(localStorage).some((k) => k.includes('tab'))).toBe(false)
    rememberCardDetailTab('details')
  })
})

describe('lastActivitySummary (#967)', () => {
  const actor = { id: 1, username: 'jordan', display_name: 'Jordan', avatar_url: '' }
  const base = { id: 1, ts: '2026-01-01T00:00:00Z', imported_from_username: null }

  it('describes a move, a creation and an activity', () => {
    expect(lastActivitySummary({ ...base, kind: 'move', actor, event_type: 'move', data: { from_column: 1, to_column_name: 'Review' } }))
      .toBe('Jordan moved to Review')
    expect(lastActivitySummary({ ...base, kind: 'move', actor, event_type: 'move', data: { from_column: null, to_column_name: 'Backlog' } }))
      .toBe('Jordan created it in Backlog')
    expect(lastActivitySummary({ ...base, kind: 'activity', actor: null, event_type: 'priority_change', data: { from_value: 'low', to_value: 'high' } }))
      .toBe('Someone: Priority: low → high')
  })
})
