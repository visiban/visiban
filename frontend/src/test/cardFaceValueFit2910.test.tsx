import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { Card, CustomFieldDefinition } from '../types'
import { chipValueFits, CHIP_CHROME_PX, DENSE_FIELD_SHARE, fitChips, pinnedNameLegible } from '../utils/cardFaceBudget'

// #2910: a pinned-field chip never shows a fragment of its value. jsdom has no layout, so the row
// width and the text measurement are stubbed: every character is 7 px wide.
const width = vi.hoisted(() => ({ px: 0 }))
vi.mock('../hooks/useContentWidth', () => ({ useContentWidth: (_r: unknown, enabled: boolean) => (enabled ? width.px : 0) }))
vi.mock('../utils/textWidth', () => ({ measureTextPx: (text: string) => text.length * 7 }))
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, transform: null, isDragging: false }),
}))

import CardItem from '../components/Card/CardItem'
import { WeightLimitActiveContext } from '../components/Board/cardSections'

const SEVEN = 'Acme Co' // 7 characters: 49 px
const FORTY = 'A customer with a forty character name x' // 40 characters: 280 px

function makeCard(values: { field_definition: number; value: string }[]): Card {
  return {
    id: 1, uid: 'card00000001', title: 'Deal', description: '', column: 1, swimlane: 1, position: 0,
    assignee: null, labels: [], due_date: null, priority: 'medium', weight: 1, checklist_done: 0, checklist_total: 0,
    attachment_count: 0, is_stale: false, last_moved_at: null, custom_field_values: values, created_at: '', updated_at: '',
  } as unknown as Card
}
const def = (id: number, name: string, position = 0): CustomFieldDefinition =>
  ({ id, uid: `cfd00000000${id}`, name, field_type: 'text', show_on_card: true, position, choices: [], help_text: '' }) as unknown as CustomFieldDefinition

describe('chipValueFits (#2910)', () => {
  it('reserves the value plus the chip chrome against the row', () => {
    expect(chipValueFits(49, 0, 49 + CHIP_CHROME_PX + 1)).toBe(true)
    expect(chipValueFits(49, 0, 49 + CHIP_CHROME_PX)).toBe(false)
    expect(chipValueFits(49, 12, 49 + CHIP_CHROME_PX + 1)).toBe(false)
  })
  it('treats an unknown width as fitting', () => {
    expect(chipValueFits(10_000, 0, 0)).toBe(true)
  })
  it('fitChips drops an unfit chip first and lets the next one take its place', () => {
    const chips = [
      { kind: 'pinned' as const, id: 'f1', fits: false },
      { kind: 'pinned' as const, id: 'f2' },
      { kind: 'label' as const, id: 'l1' },
      { kind: 'label' as const, id: 'l2' },
    ]
    const r = fitChips(chips, 2)
    expect(r.shown.map((c) => c.id)).toEqual(['f2', 'l1'])
    expect(r.hidden).toBe(2)
  })
})

describe('pinnedNameLegible (#2923)', () => {
  it('keeps the name when two letters and an ellipsis fit, hides it below that', () => {
    expect(pinnedNameLegible(21, 21)).toBe(true)
    expect(pinnedNameLegible(20, 21)).toBe(false)
  })
  it('keeps the name when the width is unknown (no layout)', () => {
    expect(pinnedNameLegible(0, 21)).toBe(true)
    expect(pinnedNameLegible(-5, 21)).toBe(true)
  })
})

describe('CardItem pinned chip value reservation (#2910)', () => {
  beforeEach(() => { width.px = 0 })

  // #2923: "Customer" ("Cu…" is 21 px) beside a 49 px value in a Dense slot: 0.3 x W - 22 (chrome and gap) - 49 is the name's room.
  it('hides a Dense field name that would shrink to one letter, and keeps the name for the reader', () => {
    width.px = 280 // slot 84, room 13: only "C…" would fit
    render(<CardItem density="dense" card={makeCard([{ field_definition: 1, value: SEVEN }])} customFieldDefinitions={[def(1, 'Customer')]} />)
    const slot = screen.getByTestId('card-dense-field')
    expect(slot).toHaveTextContent(SEVEN)
    expect(slot.querySelector('.truncate')).toBeNull()
    expect(slot.querySelector('.sr-only')).toHaveTextContent('Customer:')
  })

  it('keeps the Dense field name when two letters fit', () => {
    width.px = 380 // slot 114, room 43
    render(<CardItem density="dense" card={makeCard([{ field_definition: 1, value: SEVEN }])} customFieldDefinitions={[def(1, 'Customer')]} />)
    expect(screen.getByTestId('card-dense-field').querySelector('.truncate')).toHaveTextContent('Customer:')
  })

  // A 155 px column leaves a 117 px card content box.
  it('keeps a 7-character value whole in a 155 px column, and drops a 40-character one into +N with its full text', () => {
    width.px = 117
    render(
      <CardItem
        card={makeCard([{ field_definition: 1, value: SEVEN }, { field_definition: 2, value: FORTY }])}
        customFieldDefinitions={[def(1, 'Customer'), def(2, 'Notes', 1)]}
      />,
    )
    expect(screen.getByText(SEVEN)).toBeInTheDocument()
    expect(screen.queryByText(FORTY)).toBeNull()
    const more = screen.getByTestId('card-chip-overflow')
    expect(more).toHaveTextContent('+1')
    expect(more).toHaveAttribute('title', `Notes: ${FORTY}`)
    expect(more.querySelector('.sr-only')).toHaveTextContent(`also Notes: ${FORTY}`)
  })

  it('shows the 40-character value whole once the row is wide enough', () => {
    width.px = 320
    render(<CardItem card={makeCard([{ field_definition: 2, value: FORTY }])} customFieldDefinitions={[def(2, 'Notes')]} />)
    expect(screen.getByText(FORTY)).toBeInTheDocument()
    expect(screen.queryByTestId('card-chip-overflow')).toBeNull()
  })

  it('at Dense, measures the value against 30% of the row and speaks a dropped field', () => {
    width.px = 300 // slot: 90 px; "Acme Co" needs 49 + 18 + 1
    const { unmount } = render(
      <CardItem density="dense" card={makeCard([{ field_definition: 1, value: SEVEN }])} customFieldDefinitions={[def(1, 'Customer')]} />,
    )
    expect(screen.getByTestId('card-dense-field')).toHaveTextContent(SEVEN)
    expect(screen.queryByTestId('card-dense-field-more')).toBeNull()
    unmount()
    width.px = 117 // slot: 35 px
    expect(117 * DENSE_FIELD_SHARE).toBeLessThan(49 + CHIP_CHROME_PX)
    render(<CardItem density="dense" card={makeCard([{ field_definition: 1, value: SEVEN }])} customFieldDefinitions={[def(1, 'Customer')]} />)
    expect(screen.queryByTestId('card-dense-field')).toBeNull()
    expect(screen.getByTestId('card-dense-field-sr')).toHaveTextContent(`Customer: ${SEVEN}`)
    expect(screen.getByTestId('card-dense-field-more')).toHaveAttribute('title', `Customer: ${SEVEN}`)
    expect(screen.getByTestId('card-dense-field-more')).toHaveTextContent('+1')
    expect(screen.getByTestId('card-dense-field-more').querySelector('[aria-hidden="true"]')).toHaveTextContent('+1')
    expect(screen.getByTestId('card-dense-field-sr').closest('[aria-hidden="true"]')).toBeNull()
  })

  // The reported case: a number's face text is the compact form ("$1.3M"), its width is what is reserved.
  const amount = (over: Partial<CustomFieldDefinition> = {}) =>
    ({ ...def(3, 'Amount'), field_type: 'number', number_prefix: '$', number_suffix: '', number_decimals: null, ...over }) as unknown as CustomFieldDefinition

  it('number field: the compact face text ($1.3M) is reserved, kept whole when it fits and dropped into +N with the full value when it does not', () => {
    width.px = 117
    const { unmount } = render(<CardItem card={makeCard([{ field_definition: 3, value: '1300000' }])} customFieldDefinitions={[amount()]} />)
    expect(screen.getByText('$1.3M')).toBeInTheDocument()
    expect(screen.queryByTestId('card-chip-overflow')).toBeNull()
    unmount()
    width.px = 50 // "$1.3M" = 35 px + chrome > 50
    render(<CardItem card={makeCard([{ field_definition: 3, value: '1300000' }])} customFieldDefinitions={[amount()]} />)
    expect(screen.queryByText('$1.3M')).toBeNull()
    expect(screen.getByTestId('card-chip-overflow')).toHaveAttribute('title', expect.stringContaining('Amount: $1'))
  })

  it('number field: a short value ($4) fits where a long one does not, and text values of 7 and 40 characters keep their rules beside it', () => {
    width.px = 117
    render(
      <CardItem
        card={makeCard([{ field_definition: 3, value: '4' }, { field_definition: 1, value: SEVEN }, { field_definition: 2, value: FORTY }])}
        customFieldDefinitions={[amount(), def(1, 'Customer', 1), def(2, 'Notes', 2)]}
      />,
    )
    expect(screen.getByText('$4')).toBeInTheDocument()
    expect(screen.queryByText(FORTY)).toBeNull()
    expect(screen.getByTestId('card-chip-overflow')).toHaveAttribute('title', expect.stringContaining(`Notes: ${FORTY}`))
  })

  it('dropdown field: the 12 px dot/badge padding is part of the reservation', () => {
    const pick = { ...def(4, 'Stage'), field_type: 'dropdown', choices: ['Qualified'] } as unknown as CustomFieldDefinition
    // "Qualified" = 63 px + chrome + 12 padding
    width.px = 117
    const { unmount } = render(<CardItem card={makeCard([{ field_definition: 4, value: 'Qualified' }])} customFieldDefinitions={[pick]} />)
    expect(screen.getByText('Qualified')).toBeInTheDocument()
    unmount()
    width.px = 80
    render(<CardItem card={makeCard([{ field_definition: 4, value: 'Qualified' }])} customFieldDefinitions={[pick]} />)
    expect(screen.queryByText('Qualified')).toBeNull()
    expect(screen.getByTestId('card-chip-overflow')).toHaveAttribute('title', expect.stringContaining('Stage: Qualified'))
  })
  it('url field: the whole host is reserved, never sliced with an ellipsis; too wide drops it into +N', () => {
    const link = { ...def(5, 'Site'), field_type: 'url' } as unknown as CustomFieldDefinition
    const url = 'https://a-rather-long-company-host.example.com/path'
    const host = 'a-rather-long-company-host.example.com' // 38 chars: 266 px
    width.px = 117
    const { unmount } = render(<CardItem card={makeCard([{ field_definition: 5, value: url }])} customFieldDefinitions={[link]} />)
    expect(screen.queryByText(host)).toBeNull()
    expect(screen.getByTestId('card-chip-overflow')).toHaveAttribute('title', `Site: ${url}`)
    unmount()
    // Negative control: a row wide enough shows the host whole, with no ellipsis.
    width.px = 400
    render(<CardItem card={makeCard([{ field_definition: 5, value: url }])} customFieldDefinitions={[link]} />)
    expect(screen.getByText(host)).toBeInTheDocument()
    expect(screen.queryByText(/…/)).toBeNull()
  })

  it('multi-select field: the shown entries are reserved whole (no 6rem cut); too wide drops it into +N', () => {
    const tags = { ...def(6, 'Tags'), field_type: 'multi_select', choices: ['Infrastructure', 'Compliance'] } as unknown as CustomFieldDefinition
    const value = JSON.stringify(['Infrastructure', 'Compliance'])
    width.px = 117
    const { unmount } = render(<CardItem card={makeCard([{ field_definition: 6, value }])} customFieldDefinitions={[tags]} />)
    expect(screen.queryByText('Infrastructure')).toBeNull()
    expect(screen.getByTestId('card-chip-overflow')).toHaveAttribute('title', expect.stringContaining('Tags: '))
    unmount()
    width.px = 300
    render(<CardItem card={makeCard([{ field_definition: 6, value }])} customFieldDefinitions={[tags]} />)
    const entry = screen.getByText('Infrastructure')
    expect(entry).toBeInTheDocument()
    expect(entry).not.toHaveClass('truncate')
    expect(entry).not.toHaveClass('max-w-[6rem]')
  })
})

// The Dense fit re-measures when an input outside the card changes what the row draws (#2910): turning a
// weight limit on adds the weight item without `card` changing, so the other-items width must grow.
describe('Dense re-measure on context changes (#2910)', () => {
  it('re-measures the other items when the weight limit turns on, and drops a value that no longer fits', () => {
    // Items report 5 px, the weight 100 px: the slot cap is min(30% of the row, 60% of the row - the others).
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.dataset.testid === 'card-weight' ? 100 : 5 })
    width.px = 300
    const card = { ...makeCard([{ field_definition: 1, value: SEVEN }]), weight: 5 } as Card
    const tree = (limit: boolean) => (
      <WeightLimitActiveContext.Provider value={limit}>
        <CardItem density="dense" card={card} customFieldDefinitions={[def(1, 'Customer')]} />
      </WeightLimitActiveContext.Provider>
    )
    const { rerender } = render(tree(false))
    expect(screen.getByTestId('card-dense-field')).toHaveTextContent(SEVEN)
    expect(screen.queryByTestId('card-dense-field-more')).toBeNull()
    rerender(tree(true))
    expect(screen.queryByTestId('card-dense-field')).toBeNull()
    expect(screen.getByTestId('card-dense-field-sr')).toHaveTextContent(`Customer: ${SEVEN}`)
    expect(screen.getByTestId('card-dense-field-more')).toHaveAttribute('title', `Customer: ${SEVEN}`)
    expect(screen.getByTestId('card-dense-field-more')).toHaveTextContent('+1')
    expect(screen.getByTestId('card-dense-field-more').querySelector('[aria-hidden="true"]')).toHaveTextContent('+1')
    expect(screen.getByTestId('card-dense-field-sr').closest('[aria-hidden="true"]')).toBeNull()
    spy.mockRestore()
  })

  // #2924: nothing re-measures a card with no pinned value, so a cap left from before the value was cleared would cut
  // the "not set" chip instead of letting the row swap it for the `+1`.
  it('drops the slot cap when the value is cleared on a live card', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(5)
    width.px = 300
    const tree = (values: Parameters<typeof makeCard>[0]) => <CardItem density="dense" card={makeCard(values)} customFieldDefinitions={[def(1, 'Customer')]} />
    const { rerender, container } = render(tree([{ field_definition: 1, value: SEVEN }]))
    expect(container.querySelector('[data-drop-id="v1"]')!.getAttribute('style')).toMatch(/60cqw/)
    rerender(tree([]))
    expect(container.querySelector('[data-drop-id="v1"]')!.getAttribute('style') ?? '').not.toMatch(/60cqw/)
    spy.mockRestore()
  })

  it('settles: a stable row does not re-measure forever', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(5)
    width.px = 300
    render(<CardItem density="dense" card={makeCard([{ field_definition: 1, value: SEVEN }])} customFieldDefinitions={[def(1, 'Customer')]} />)
    expect(screen.getByTestId('card-dense-field')).toHaveTextContent(SEVEN)
    // #2924: the slot is capped at the room the value was fitted in (the owner, 5 px, and its 4 px gap are the others),
    // so a long name ellipsizes instead of costing the value its place. Widths themselves are pinned in the e2e.
    expect(screen.getByTestId('card-dense-field').getAttribute('style')).toMatch(/60cqw - 9px/)
    spy.mockRestore()
  })
})
