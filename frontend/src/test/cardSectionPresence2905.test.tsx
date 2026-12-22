import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { cardAddActions, cardSectionPresence } from '../components/Card/cardSectionPresence'
import CardHiddenValuesRow from '../components/Card/CardHiddenValuesRow'
import { hiddenCardValues } from '../components/Card/cardHiddenValues'
import { CardExtensionSectionList } from '../components/Card/CardExtensionSections'
import { CARD_EXTENSION_GROUPS, parseCardExtensionSections } from '../components/Card/parseCardExtensionSections'
import { ALL_SECTIONS_ON } from '../components/Board/cardSections'
import type { Card, CardExtensionSection } from '../types'

describe('cardSectionPresence (#2905)', () => {
  it('is unknown while loading or before the count arrives', () => {
    expect(cardSectionPresence({ loading: true, count: 0 })).toBe('unknown')
    expect(cardSectionPresence({ count: null })).toBe('unknown')
    expect(cardSectionPresence({ count: undefined })).toBe('unknown')
  })
  it('is failed whenever the read failed, even while a retry loads, never empty', () => {
    expect(cardSectionPresence({ failed: true, count: 0 })).toBe('failed')
    expect(cardSectionPresence({ failed: true, loading: true, count: null })).toBe('failed')
  })
  it('is empty at zero and present above it', () => {
    expect(cardSectionPresence({ count: 0 })).toBe('empty')
    expect(cardSectionPresence({ count: 3 })).toBe('present')
  })
})

describe('cardAddActions (#2905)', () => {
  const base = {
    canAdd: true, demoMode: false, uploadsOff: false, checklistOn: true, relationsOn: true,
    checklist: 'empty', links: 'empty', connected: 'empty',
  } as const
  it('offers every empty section to an editor, in order', () => {
    expect(cardAddActions(base)).toEqual(['checklist', 'link', 'file', 'related'])
  })
  it('offers nothing to a viewer', () => {
    expect(cardAddActions({ ...base, canAdd: false })).toEqual([])
  })
  it('drops Link, File or image and Related card in demo mode (the demo fences refuse them)', () => {
    expect(cardAddActions({ ...base, demoMode: true })).toEqual(['checklist'])
  })
  it('drops only File or image when uploads are off', () => {
    expect(cardAddActions({ ...base, uploadsOff: true })).toEqual(['checklist', 'link', 'related'])
  })
  it('skips sections switched off, unknown, failed or present', () => {
    expect(cardAddActions({ ...base, checklistOn: false, relationsOn: false })).toEqual(['link', 'file'])
    expect(cardAddActions({ ...base, checklist: 'unknown', links: 'failed', connected: 'present' })).toEqual([])
  })
})

const card = {
  id: 1, priority: 'high', due_date: '2026-12-04', weight: 3, checklist_total: 4, checklist_done: 1,
  external_ref: { provider: 'gitlab', ref: 'g/p!45', url: 'https://example.com' },
  custom_field_values: [{ field_definition: 7, value: 'Yes' }, { field_definition: 8, value: 'x' }],
} as unknown as Card

describe('Hidden on this board (#2905)', () => {
  it('lists nothing while every section is on', () => {
    expect(hiddenCardValues(card, ALL_SECTIONS_ON, new Set([7]))).toEqual([])
    const { container } = render(<CardHiddenValuesRow card={card} sections={ALL_SECTIONS_ON} dimensionIds={new Set([7])} />)
    expect(container).toBeEmptyDOMElement()
  })
  it('lists the values of switched-off sections the card holds', () => {
    const off = { ...ALL_SECTIONS_ON, priority: false, due_date: false, weight: false, checklist: false, pull_requests: false, dimensions: false, relations: false }
    expect(hiddenCardValues(card, off, new Set([7]), 'YYYY-MM-DD').map((h) => h.text)).toEqual([
      'Priority High', 'Due date 2026-12-04', 'Weight 3', 'Checklist 1/4', 'Pull / merge requests g/p!45', 'Dimensions 1 set',
    ])
  })
  it('leaves out an off section the card has no value in', () => {
    const off = { ...ALL_SECTIONS_ON, weight: false }
    expect(hiddenCardValues({ ...card, weight: 1 } as Card, off, new Set())).toEqual([])
  })
  it('gives Turn back on to a board admin only', async () => {
    const off = { ...ALL_SECTIONS_ON, weight: false }
    const { rerender } = render(<CardHiddenValuesRow card={card} sections={off} dimensionIds={new Set()} />)
    expect(screen.getByTestId('card-hidden-values')).toHaveTextContent('Hidden on this board: Weight 3')
    expect(screen.queryByRole('button', { name: 'Turn back on' })).not.toBeInTheDocument()
    const onTurnBackOn = vi.fn()
    rerender(<CardHiddenValuesRow card={card} sections={off} dimensionIds={new Set()} onTurnBackOn={onTurnBackOn} />)
    await userEvent.click(screen.getByRole('button', { name: 'Turn back on' }))
    expect(onTurnBackOn).toHaveBeenCalledTimes(1)
  })
})

describe('extension section group (#2905)', () => {
  const raw = (over: Record<string, unknown> = {}) => ({ id: 'deal', title: 'Deal', fields: [{ key: 'a', label: 'A', type: 'text', value: 'x' }], ...over })
  it('pins the group set', () => {
    expect(CARD_EXTENSION_GROUPS).toEqual(['about', 'progress', 'connected'])
  })
  it('defaults a missing or null group to about and keeps a valid one', () => {
    const out = parseCardExtensionSections({ sections: [raw(), raw({ id: 'b', group: null }), raw({ id: 'c', group: 'progress' }), raw({ id: 'd', group: 'connected' })] })
    expect(out.map((s) => s.group)).toEqual(['about', 'about', 'progress', 'connected'])
  })
  it('drops a section with an unknown group whole', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const out = parseCardExtensionSections({ sections: [raw({ group: 'sidebar' }), raw({ id: 'b', group: 1 }), raw({ id: 'ok' })] })
    expect(out.map((s) => s.id)).toEqual(['ok'])
  })
  it('renders only the requested group, and nothing when that group is empty', () => {
    const sections: CardExtensionSection[] = [
      { id: 'a', title: 'In about', group: 'about', fields: [{ key: 'k', label: 'K', type: 'text', value: 'v' }] },
      { id: 'p', title: 'In progress', group: 'progress', fields: [{ key: 'k', label: 'K', type: 'text', value: 'v' }] },
    ]
    const { container, rerender } = render(<CardExtensionSectionList sections={sections} group="progress" />)
    expect(screen.getByRole('region', { name: 'In progress' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'In about' })).not.toBeInTheDocument()
    rerender(<CardExtensionSectionList sections={sections} group="connected" />)
    expect(container).toBeEmptyDOMElement()
  })
})
