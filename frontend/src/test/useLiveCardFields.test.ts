import { describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { undoRefusedPatch, useLiveCardFields } from '../components/Card/useLiveCardFields'
import type { Card } from '../types'

const card = (over: Partial<Card> = {}) =>
  ({ id: 1, version: 1, title: 'T', description: 'd', priority: 'medium', assignee: null, due_date: null, ...over }) as Card

function setup(local = card()) {
  const localCardRef = { current: local }
  const setLocalCard = vi.fn((update: unknown) => {
    localCardRef.current = (update as (c: Card) => Card)(localCardRef.current)
  })
  const titleBaselineRef = { current: local.title }
  const hook = renderHook(({ live }) => useLiveCardFields(live, localCardRef, setLocalCard, titleBaselineRef, { draft: null, setDraft: () => {} }), {
    initialProps: { live: card() },
  })
  return { hook, localCardRef, setLocalCard, titleBaselineRef }
}

describe('useLiveCardFields (#3361)', () => {
  it('follows description, assignee and due date changes made elsewhere', () => {
    const { hook, localCardRef } = setup()
    const assignee = { id: 4 } as Card['assignee']
    hook.rerender({ live: card({ version: 2, description: 'theirs', assignee, due_date: '2026-02-01' }) })
    expect(localCardRef.current).toMatchObject({ description: 'theirs', assignee, due_date: '2026-02-01' })
  })

  it('ignores an older copy and a bump that changed none of the fields', () => {
    const { hook, setLocalCard } = setup()
    hook.rerender({ live: card({ version: 0, title: 'old' }) })
    hook.rerender({ live: card({ version: 3 }) })
    expect(setLocalCard).not.toHaveBeenCalled()
  })

  it('does not let the echo of an earlier own save undo a newer local value', () => {
    const { hook, localCardRef } = setup()
    act(() => {
      hook.result.current.noteSent({ priority: 'high', assignee_id: 4, weight: 2 })
    })
    localCardRef.current = card({ priority: 'low' })
    hook.rerender({ live: card({ version: 2, priority: 'high', assignee: { id: 4 } as Card['assignee'] }) })
    expect(localCardRef.current.priority).toBe('low')
    expect(localCardRef.current.assignee).toBeNull()
  })

  it('shows the description its own save stored, when only the echo says so (#3662)', () => {
    const { hook, localCardRef } = setup()
    act(() => {
      hook.result.current.noteSent({ description: 'mine' })
    })
    // The description is not optimistic: the panel still shows the old one, and the reply never comes.
    hook.rerender({ live: card({ version: 2, description: 'mine' }) })
    expect(localCardRef.current.description).toBe('mine')
  })

  it('does not let the echo of an earlier description save undo a later one (#3662)', () => {
    const { hook, localCardRef } = setup()
    act(() => {
      hook.result.current.noteSent({ description: 'first' })
      hook.result.current.noteSent({ description: 'second' })
    })
    localCardRef.current = card({ version: 3, description: 'second' })
    hook.rerender({ live: card({ version: 2, description: 'first' }) })
    expect(localCardRef.current.description).toBe('second')
  })

  it('forgets a refused save, so the same value set by someone else is followed', () => {
    const { hook, localCardRef } = setup()
    act(() => hook.result.current.noteSent({ priority: 'high' })())
    hook.rerender({ live: card({ version: 2, priority: 'high' }) })
    expect(localCardRef.current.priority).toBe('high')
  })

  it('flags a typed title, moves the baseline to theirs, and drops the flag once saved', () => {
    const { hook, localCardRef, titleBaselineRef } = setup()
    localCardRef.current = card({ title: 'Mine' })
    hook.rerender({ live: card({ version: 2, title: 'Theirs' }) })
    expect(localCardRef.current.title).toBe('Mine')
    expect(titleBaselineRef.current).toBe('Theirs')
    expect(hook.result.current.titleChangedElsewhere).toBe(true)
    act(() => {
      hook.result.current.noteSent({ title: 'Mine' })
    })
    expect(hook.result.current.titleChangedElsewhere).toBe(false)
  })

  it('does not flag the echo of the user’s own title save', () => {
    const { hook, localCardRef } = setup()
    act(() => {
      hook.result.current.noteSent({ title: 'Mine' })
    })
    localCardRef.current = card({ title: 'Mine again' })
    hook.rerender({ live: card({ version: 2, title: 'Mine' }) })
    expect(hook.result.current.titleChangedElsewhere).toBe(false)
    expect(localCardRef.current.title).toBe('Mine again')
  })
})

describe('useLiveCardFields pending saves and further fields (#3361)', () => {
  const v = (version: number, over: Partial<Card> = {}) => ({ live: card({ version, ...over }) })

  it('does not record a save that changes nothing, so a later teammate value is followed', () => {
    const { hook, localCardRef } = setup(card({ priority: 'high' }))
    hook.rerender(v(2, { priority: 'high' }))
    act(() => {
      hook.result.current.noteSent({ priority: 'high' })
    })
    hook.rerender(v(3, { priority: 'low' }))
    hook.rerender(v(4, { priority: 'high' }))
    expect(localCardRef.current.priority).toBe('high')
  })

  it('drops coalesced entries once someone else changes the field', () => {
    const { hook, localCardRef } = setup()
    act(() => {
      hook.result.current.noteSent({ priority: 'high' })
      hook.result.current.noteSent({ priority: 'medium' })
    })
    hook.rerender(v(2, { priority: 'low' }))
    hook.rerender(v(3, { priority: 'high' }))
    expect(localCardRef.current.priority).toBe('high')
  })

  const ref = { provider: 'github' as const, ref: 'a/b#1', url: 'https://github.com/a/b/pull/1' }

  it('follows next action and external reference changes made elsewhere', () => {
    const { hook, localCardRef } = setup()
    hook.rerender(v(2, { next_action: 'Call them', external_ref: ref }))
    expect(localCardRef.current).toMatchObject({ next_action: 'Call them', external_ref: ref })
  })

  it('recognizes the echo of its own external reference by its parts', () => {
    const { hook, localCardRef } = setup()
    act(() => {
      hook.result.current.noteSent({ external_ref: { ...ref } })
    })
    localCardRef.current = card({ external_ref: null })
    hook.rerender(v(2, { external_ref: { ...ref } }))
    expect(localCardRef.current.external_ref).toBeNull()
  })
})

describe('undoRefusedPatch (#3361)', () => {
  const live = card({ version: 2, title: 'Theirs', priority: 'low', due_date: '2026-02-01', labels: [], weight: 5 })

  it('puts back only the sent fields that still show the refused value, from the live card', () => {
    const local = card({ title: 'Theirs', priority: 'urgent', due_date: '2026-02-01', weight: 3 })
    expect(undoRefusedPatch(local, live, { priority: 'urgent' })).toEqual({ priority: 'low' })
  })

  it('leaves a field that moved on since, and never the title', () => {
    const local = card({ title: 'Mine', priority: 'high' })
    expect(undoRefusedPatch(local, live, { priority: 'urgent', title: 'Mine' })).toEqual({})
  })

  it('maps assignee and label ids to the card fields', () => {
    const local = card({ assignee: { id: 4 } as Card['assignee'], labels: [{ id: 9 }] as Card['labels'] })
    expect(undoRefusedPatch(local, live, { assignee_id: 4, label_ids: [9] })).toEqual({ assignee: null, labels: [] })
  })
})
