// Per-board card section switches (#2891): the Board settings → Cards section, the
// shared helpers, and the card face's "Off means" rows.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, renderHook, screen, fireEvent, waitFor, within } from '@testing-library/react'
import CardPeekPopover from '../components/Card/CardPeekPopover'
import CardSectionsSettings from '../components/Board/CardSectionsSettings'
import CardItem from '../components/Card/CardItem'
import {
  ALL_SECTIONS_ON, CardSectionsContext, dimensionsLockReason, useResolvedCardSections, matchSetup, resolveCardSections, setupPatch, CARD_SECTION_SETUPS,
} from '../components/Board/cardSections'
import { SETTINGS_INDEX, SECTION_GROUPS, SECTION_LABELS } from '../components/Board/boardSettingsSections'
import { announced, expectNoLiveRegionAncestor } from './confirmAnnouncer'
import type { Board, BoardFull, Card, CardSections, CustomFieldDefinition, Swimlane, WeightLimitItem } from '../types'
import { applyWeightLimits, getWeightLimits } from '../api/boards'
import { outcomeMessage, switchSummary } from '../components/Board/weightLimitsCopy'
import { swimlaneLimitModes } from '../utils/placementLimits'

vi.mock('../api/boards', async (orig) => ({
  ...(await orig<typeof import('../api/boards')>()),
  getWeightLimits: vi.fn(),
  applyWeightLimits: vi.fn(),
}))

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'carduid02891', column: 10, swimlane: 20, title: 'Sections card',
    description: '', priority: 'low', assignee: null, labels: [],
    due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
    created_at: '2026-10-03T00:00:00Z', updated_at: '2026-10-03T00:00:00Z',
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0,
    external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  } as Card
}

function makeBoard(overrides: Partial<BoardFull> = {}): BoardFull {
  return {
    id: 7, uid: 'board2891', name: 'Board', columns: [], swimlanes: [], cards: [], labels: [],
    custom_field_definitions: [], cards_can_have_children: false,
    card_sections: { ...ALL_SECTIONS_ON },
    ...overrides,
  } as unknown as BoardFull
}

const sw = (key: string) => screen.getByTestId(`card-section-switch-${key}`)

describe('cardSections helpers (#2891)', () => {
  it('treats a missing map, a missing key or a non-boolean as on', () => {
    expect(resolveCardSections(undefined)).toEqual(ALL_SECTIONS_ON)
    expect(resolveCardSections(null)).toEqual(ALL_SECTIONS_ON)
    expect(resolveCardSections({ weight: false })).toEqual({ ...ALL_SECTIONS_ON, weight: false })
    expect(resolveCardSections({ weight: 'no' as unknown as boolean })).toEqual(ALL_SECTIONS_ON)
  })

  it('matches setups exactly and calls anything else Custom', () => {
    for (const setup of CARD_SECTION_SETUPS) {
      expect(matchSetup({ ...ALL_SECTIONS_ON, ...setupPatch(setup) })).toBe(setup.id)
    }
    expect(matchSetup({ ...ALL_SECTIONS_ON, weight: false })).toBe('custom')
    // Child cards is its own setting and never part of a setup.
    expect(setupPatch(CARD_SECTION_SETUPS[0])).not.toHaveProperty('child_cards')
    expect(setupPatch(CARD_SECTION_SETUPS[0])).toMatchObject({ due_date: true, checklist: true, pull_requests: false })
  })

  it('indexes a Cards section entry for every row and puts Cards in the Board group', () => {
    expect(SECTION_LABELS.cards).toBe('Cards')
    expect(SECTION_GROUPS[0].sections).toEqual(['display', 'cards', 'rules'])
    const targets = SETTINGS_INDEX.filter((e) => e.section === 'cards').map((e) => e.target)
    for (const name of ['Priority', 'Due date', 'Weight', 'Checklist', 'Child cards', 'Relations', 'Pull / merge requests', 'Checks', 'Image on the card face', 'Start from a setup']) {
      expect(targets).toContain(name)
    }
  })
})

describe('CardSectionsSettings (#2891)', () => {
  it('renders the intro, every row as a labelled switch, and the disabled image row', () => {
    render(<CardSectionsSettings board={makeBoard()} isAdmin onUpdate={vi.fn()} />)
    expect(screen.getByText(/Choose what cards on this board can hold/)).toBeInTheDocument()
    for (const name of ['Priority', 'Due date', 'Weight', 'Checklist', 'Relations', 'Pull / merge requests', 'Checks']) {
      expect(screen.getByRole('switch', { name })).toHaveAttribute('aria-checked', 'true')
    }
    expect(screen.queryByRole('switch', { name: 'Child cards' })).toBeNull()
    expect(sw('cover-image')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('radio', { name: /Everything/ })).toBeChecked()
    expect(screen.getByText(/^Your own mix/)).toHaveClass('text-fg-tertiary') // #3586
  })

  it('sends only the toggled key and shows Custom', async () => {
    const onUpdate = vi.fn().mockResolvedValue(null)
    render(<CardSectionsSettings board={makeBoard()} isAdmin onUpdate={onUpdate} />)
    fireEvent.click(sw('weight'))
    expect(onUpdate).toHaveBeenCalledWith({ card_sections: { weight: false } })
    await waitFor(() => expect(sw('weight')).toHaveAttribute('aria-checked', 'false'))
    expect(screen.getByRole('radio', { name: /Custom/ })).toBeChecked()
  })

  it('a setup sets every setup switch', () => {
    const onUpdate = vi.fn().mockResolvedValue(null)
    render(<CardSectionsSettings board={makeBoard()} isAdmin onUpdate={onUpdate} />)
    fireEvent.click(screen.getByRole('radio', { name: /Minimal/ }))
    expect(onUpdate).toHaveBeenCalledWith({ card_sections: {
      priority: false, due_date: true, weight: false, checklist: false, relations: false, pull_requests: false, dimensions: false,
    } })
  })

  it('rolls back and shows the server error', async () => {
    const onUpdate = vi.fn().mockResolvedValue('Nope.')
    render(<CardSectionsSettings board={makeBoard()} isAdmin onUpdate={onUpdate} />)
    fireEvent.click(sw('priority'))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Nope.'))
    expect(sw('priority')).toHaveAttribute('aria-checked', 'true')
  })

  it('reads the server message from an axios-shaped error and rolls back', async () => {
    const err = Object.assign(new Error('400'), { response: { data: { card_sections: ['Checks cannot be turned off.'] } } })
    render(<CardSectionsSettings board={makeBoard()} isAdmin onUpdate={vi.fn().mockResolvedValue(err)} />)
    fireEvent.click(sw('weight'))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Checks cannot be turned off.'))
    expect(sw('weight')).toHaveAttribute('aria-checked', 'true')
  })

  it('falls back to a generic message for an error without a body', async () => {
    render(<CardSectionsSettings board={makeBoard()} isAdmin onUpdate={vi.fn().mockResolvedValue(new Error('net'))} />)
    fireEvent.click(sw('weight'))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save the card sections"))
  })

  it('sends only its own key when other sections are already off', () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined)
    render(<CardSectionsSettings board={makeBoard({ card_sections: { ...ALL_SECTIONS_ON, priority: false } as CardSections })} isAdmin onUpdate={onUpdate} />)
    fireEvent.click(sw('weight'))
    expect(onUpdate).toHaveBeenCalledWith({ card_sections: { weight: false } })
  })

  it('shows a non-admin read-only state lines, no switches or setup radios', () => {
    render(<CardSectionsSettings board={makeBoard({ card_sections: { ...ALL_SECTIONS_ON, weight: false } as CardSections })} isAdmin={false} onUpdate={vi.fn()} />)
    expect(screen.queryAllByRole('switch')).toHaveLength(0)
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
    expect(screen.getByText('Priority: shown')).toBeInTheDocument()
    expect(screen.getByText('Weight: hidden')).toBeInTheDocument()
    expect(screen.getByText('Setup: Custom')).toBeInTheDocument()
  })

  it('is read-only without a write callback, and names the matching setup', () => {
    render(<CardSectionsSettings board={makeBoard()} isAdmin />)
    expect(screen.queryAllByRole('switch')).toHaveLength(0)
    expect(screen.getByText('Setup: Everything')).toBeInTheDocument()
  })

  it('marks the selected setup with a check, not color alone', () => {
    render(<CardSectionsSettings board={makeBoard()} isAdmin onUpdate={vi.fn()} />)
    const marked = screen.getByRole('radio', { name: /Everything/ }).closest('label')!
    expect(marked.querySelector('[data-testid="active-mark"]')).not.toBeNull()
    expect(screen.getByRole('radio', { name: /Minimal/ }).closest('label')!.querySelector('[data-testid="active-mark"]')).toBeNull()
  })

  it('clicking a row name toggles its switch', () => {
    const onUpdate = vi.fn().mockResolvedValue(null)
    render(<CardSectionsSettings board={makeBoard()} isAdmin onUpdate={onUpdate} />)
    fireEvent.click(screen.getByText('Priority', { selector: 'label' }))
    expect(onUpdate).toHaveBeenCalledWith({ card_sections: { priority: false } })
  })

  it('refuses Dimensions while an entry requirement needs one to be done (#2831)', () => {
    const onUpdate = vi.fn()
    const board = makeBoard({ columns: [{ id: 1, name: 'Release', entry_requirements: [{ operator: 'satisfied' }] }] as unknown as BoardFull['columns'] })
    expect(dimensionsLockReason(board)).toMatch(/Release/)
    render(<CardSectionsSettings board={board} isAdmin onUpdate={onUpdate} />)
    expect(sw('dimensions')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('switch', { name: 'Checks' })).toHaveAccessibleDescription(/Release/)
    fireEvent.click(sw('dimensions'))
    expect(onUpdate).not.toHaveBeenCalled()
    expect(dimensionsLockReason(makeBoard())).toBeNull()
  })

  it('refuses Dimensions while a stage tracks a dimension (owner ruling 2026-12-05)', () => {
    const onUpdate = vi.fn()
    const track = { id: 9, field_definition: 3, name: 'Security', position: 0 }
    const one = makeBoard({ columns: [{ id: 1, name: 'Review', tracks: [track] }] as unknown as BoardFull['columns'] })
    expect(dimensionsLockReason(one)).toBe('Review shows a check. Remove it in Column settings first.')
    const two = makeBoard({ columns: [{ id: 1, name: 'Review', tracks: [track] }, { id: 2, name: 'QA', tracks: [track] }, { id: 3, name: 'Done', tracks: [] }] as unknown as BoardFull['columns'] })
    expect(dimensionsLockReason(two)).toBe('Review, QA show a check. Remove it in Column settings first.')
    render(<CardSectionsSettings board={one} isAdmin onUpdate={onUpdate} />)
    expect(sw('dimensions')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('switch', { name: 'Checks' })).toHaveAccessibleDescription(/Review shows a check/)
    fireEvent.click(sw('dimensions'))
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('warns how many cards keep saved values in a section that is off', () => {
    const board = makeBoard({
      card_sections: { ...ALL_SECTIONS_ON, weight: false, due_date: false } as CardSections,
      cards: [makeCard({ weight: 3 }), makeCard({ id: 2, weight: 1 }), makeCard({ id: 3, due_date: '2026-01-01' })],
    })
    render(<CardSectionsSettings board={board} isAdmin onUpdate={vi.fn()} />)
    expect(screen.getByTestId('card-section-weight-warning')).toHaveTextContent('1 card has weight values. They stay saved and show as Hidden on this board.')
    expect(screen.getByTestId('card-section-due_date-warning')).toHaveTextContent('1 card has due date values')
    expect(screen.getByTestId('preview-hidden-values')).toHaveTextContent('Hidden on this board: Due date, Weight')
  })

  it('counts saved values for every countable section that is off', () => {
    const allOff = { ...ALL_SECTIONS_ON, priority: false, due_date: false, weight: false, checklist: false, relations: false, pull_requests: false, dimensions: false } as CardSections
    const board = makeBoard({
      card_sections: allOff,
      custom_field_definitions: [{ id: 9, is_dimension: true }] as unknown as BoardFull['custom_field_definitions'],
      cards: [makeCard({
        priority: 'high', due_date: '2026-01-01', weight: 2, checklist_total: 1,
        external_ref: { provider: 'github', ref: '#4', url: 'https://github.com/a/b/pull/4' } as Card['external_ref'],
        custom_field_values: [{ field_definition: 9, value: 'Approved' }],
      })],
    })
    render(<CardSectionsSettings board={board} isAdmin onUpdate={vi.fn()} />)
    for (const key of ['priority', 'due_date', 'weight', 'checklist', 'pull_requests', 'dimensions']) {
      expect(screen.getByTestId(`card-section-${key}-warning`)).toHaveTextContent('1 card has')
    }
    expect(screen.queryByTestId('card-section-relations-warning')).toBeNull()
    expect(screen.getByRole('radio', { name: /Custom/ })).toBeChecked()
  })

  it('links Child cards to its own settings instead of a second switch', () => {
    const onOpen = vi.fn()
    render(<CardSectionsSettings board={makeBoard({ cards_can_have_children: true })} isAdmin onUpdate={vi.fn()} onOpenChildCards={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: 'Child cards settings' }))
    expect(onOpen).toHaveBeenCalled()
    expect(screen.getByTestId('preview-opened-card')).toHaveTextContent('Connected: Relations, Child cards')
  })

  // #2974: the switch is named "Checks", the section on the card is "To finish"; the row and the preview tie them.
  it('names the card section as the card does', () => {
    render(<CardSectionsSettings board={makeBoard()} isAdmin onUpdate={vi.fn()} />)
    expect(screen.getByRole('switch', { name: 'Checks' })).toBeInTheDocument()
    expect(screen.getByText(/Card: About, under To finish/)).toBeInTheDocument()
    expect(screen.getByTestId('preview-opened-card')).toHaveTextContent('About: Priority, Weight, To finish, Labels')
  })

  it('the preview checklist count keeps its words now the check mark is hidden (#2932)', () => {
    render(<CardSectionsSettings board={makeBoard()} isAdmin onUpdate={vi.fn()} />)
    expect(screen.getByTestId('preview-card-face')).toHaveTextContent('Checklist 2/5')
  })

  it('the preview drops what is off', () => {
    render(<CardSectionsSettings board={makeBoard({ card_sections: { ...ALL_SECTIONS_ON, due_date: false, dimensions: false, weight: false } as CardSections })} isAdmin onUpdate={vi.fn()} />)
    const face = screen.getByTestId('preview-card-face')
    expect(face).not.toHaveTextContent('Sign-off')
    expect(face).not.toHaveTextContent('Due Jan 15')
    expect(screen.queryByTitle('Weight: 3')).toBeNull()
    expect(screen.getByTestId('preview-opened-card')).toHaveTextContent('First screen: Nothing')
    // As the card's own "Hidden on this board" line names it, not as the switch does (#2974).
    expect(screen.getByTestId('preview-hidden-values')).toHaveTextContent('Hidden on this board: Due date, Weight, To finish')
  })

  it('the preview follows the switches', () => {
    render(<CardSectionsSettings board={makeBoard({ card_sections: { ...ALL_SECTIONS_ON, priority: false, checklist: false } as CardSections })} isAdmin onUpdate={vi.fn()} />)
    const face = screen.getByTestId('preview-card-face')
    expect(face).not.toHaveTextContent('High')
    expect(face).not.toHaveTextContent('2/5')
    // The Standard face as CardItem draws it: bare weight, a dimension chip, never a priority chip.
    expect(screen.getByTitle('Weight: 3')).toHaveTextContent('3')
    expect(face).toHaveTextContent('Sign-off')
    expect(screen.getByTestId('preview-opened-card')).toHaveTextContent('First screen: Due date')
    expect(screen.getByTestId('preview-opened-card')).toHaveTextContent('Progress: Nothing')
  })
})

describe('useResolvedCardSections (#2891 provider value)', () => {
  it('returns the same object while the server map is the same, so the context value is stable', () => {
    const map = { ...ALL_SECTIONS_ON, weight: false }
    const { result, rerender } = renderHook(({ value }) => useResolvedCardSections(value), { initialProps: { value: map } })
    const first = result.current
    rerender({ value: map })
    expect(result.current).toBe(first)
    rerender({ value: { ...map, weight: true } })
    expect(result.current).not.toBe(first)
    expect(result.current.weight).toBe(true)
  })
})

describe('CardPeekPopover reads the switches (#2891 summary)', () => {
  const rect = { top: 100, bottom: 140, left: 10, right: 210, width: 200, height: 40, x: 10, y: 100, toJSON: () => ({}) } as DOMRect
  const peek = (sections: Partial<CardSections>) => render(
    <CardSectionsContext.Provider value={resolveCardSections(sections)}>
      <CardPeekPopover
        card={makeCard({ priority: 'urgent', due_date: '2030-01-15', weight: 5, checklist_total: 4, checklist_done: 1, external_ref: { provider: 'gitlab', ref: '!77', url: 'https://gitlab.example.com/a/b/-/merge_requests/77' } as Card['external_ref'] })}
        anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}}
      />
    </CardSectionsContext.Provider>,
  )

  it('shows every section with all on', () => {
    const { container } = peek({})
    expect(screen.getByTestId('card-peek-due')).toBeInTheDocument()
    expect(container.textContent).toMatch(/urgent/i)
    expect(container.textContent).toContain('Weight 5')
    expect(container.textContent).toContain('1/4')
    expect(container.textContent).toContain('!77')
  })

  it('hides priority, due date, weight, checklist and the reference when off', () => {
    const { container } = peek({ priority: false, due_date: false, weight: false, checklist: false, pull_requests: false })
    expect(screen.queryByTestId('card-peek-due')).toBeNull()
    expect(container.textContent).not.toMatch(/urgent/i)
    expect(container.textContent).not.toContain('Weight 5')
    expect(container.textContent).not.toContain('1/4')
    expect(container.textContent).not.toContain('!77')
  })
})

describe('CardItem reads the switches (#2891 "Off means")', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-04T12:00:00Z'))
  })
  afterEach(() => { vi.useRealTimers() })

  const face = (card: Card, sections: Partial<CardSections>, density: 'standard' | 'dense' = 'standard') =>
    render(
      <CardSectionsContext.Provider value={resolveCardSections(sections)}>
        <CardItem card={card} density={density} />
      </CardSectionsContext.Provider>,
    ).container

  it('Checklist off hides the count', () => {
    const card = makeCard({ checklist_total: 5, checklist_done: 2 })
    expect(face(card, {}).textContent).toContain('2/5')
    expect(face(card, { checklist: false }).textContent).not.toContain('2/5')
  })

  it('Pull / merge requests off hides the reference', () => {
    const card = makeCard({ external_ref: { provider: 'gitlab', ref: '!128', url: 'https://gitlab.example.com/a/b/-/merge_requests/128' } as Card['external_ref'] })
    expect(face(card, {}).innerHTML).toContain('!128')
    expect(face(card, { pull_requests: false }).innerHTML).not.toContain('!128')
  })

  it('Priority off drops priority from the card', () => {
    const card = makeCard({ priority: 'urgent' })
    expect(face(card, {}, 'dense').innerHTML).toMatch(/Priority: urgent/i)
    expect(face(card, { priority: false }, 'dense').innerHTML).not.toMatch(/Priority: urgent/i)
  })

  it('Due date off hides a future date', () => {
    const card = makeCard({ due_date: '2026-12-20' })
    expect(face(card, {}).innerHTML).toMatch(/Due/)
    expect(face(card, { due_date: false }).innerHTML).not.toMatch(/Due /)
  })

  it('Due date off still shows Overdue, from the stored date', () => {
    const card = makeCard({ due_date: '2026-09-01' })
    expect(face(card, { due_date: false }).innerHTML).toMatch(/Overdue/i)
  })

  it('Weight off drops the weight', () => {
    const card = makeCard({ weight: 5 })
    expect(face(card, {}, 'dense').innerHTML).toContain('Weight 5')
    expect(face(card, { weight: false }, 'dense').innerHTML).not.toContain('Weight 5')
  })

  it('Dimensions off drops the dimension chips', () => {
    const defs = [{
      id: 41, name: 'Security', field_type: 'dropdown', choices: ['Pending', 'Approved'], position: 0,
      is_dimension: true, show_on_card: true, choice_resolutions: { Approved: 'satisfied' },
    }] as unknown as CustomFieldDefinition[]
    const card = makeCard({ custom_field_values: [{ field_definition: 41, value: 'Pending' }] as Card['custom_field_values'] })
    const faceWith = (sections: Partial<CardSections>) => render(
      <CardSectionsContext.Provider value={resolveCardSections(sections)}>
        <CardItem card={card} density="dense" customFieldDefinitions={defs} />
      </CardSectionsContext.Provider>,
    )
    const on = faceWith({})
    expect(on.queryByTestId('card-dimension-sr')).toHaveTextContent('Security')
    on.unmount()
    expect(faceWith({ dimensions: false }).queryByTestId('card-dimension-sr')).toBeNull()
  })

  it('Due date off keeps Overdue but never prints the date', () => {
    const card = makeCard({ due_date: '2026-09-01' })
    expect(face(card, {}).innerHTML).toMatch(/Overdue Sep 1/)
    const off = face(card, { due_date: false })
    expect(off.innerHTML).toMatch(/Overdue/)
    expect(off.innerHTML).not.toMatch(/Sep 1|2026-09-01/)
  })

  it('without a provider every section shows', () => {
    const { container } = render(<CardItem card={makeCard({ checklist_total: 3, checklist_done: 1 })} density="standard" />)
    expect(container.textContent).toContain('1/3')
  })
})


// ---------------------------------------------------------------------------
// #2894: turning Weight off on a board with weight limits
// ---------------------------------------------------------------------------

const ITEMS: WeightLimitItem[] = [
  { kind: 'column', uid: 'colready', name: 'Ready', weight_limit: 12, wip_limit: null, average_weight: 2, average_source: 'own', proposed_wip_limit: 6, keeps_wip_limit: false, card_count_enforced: true, card_count_hard: false },
  { kind: 'column', uid: 'coldoing', name: 'In progress', weight_limit: 8, wip_limit: 4, average_weight: 2, average_source: 'own', proposed_wip_limit: 4, keeps_wip_limit: true, card_count_enforced: true, card_count_hard: false },
  { kind: 'swimlane', uid: 'laneplat', name: 'Platform', weight_limit: 20, wip_limit: null, average_weight: 1.7, average_source: 'board', proposed_wip_limit: 12, keeps_wip_limit: false, card_count_enforced: true, card_count_hard: false },
]

function limitedBoard(overrides: Partial<BoardFull> = {}): BoardFull {
  return makeBoard({
    enforce_wip_limits: true, enforce_wip_hard: false, enforce_weight_limits: true,
    columns: [
      { id: 1, uid: 'colready', name: 'Ready', weight_limit: 12, wip_limit: null },
      { id: 2, uid: 'coldoing', name: 'In progress', weight_limit: 8, wip_limit: 4 },
    ],
    swimlanes: [{ id: 3, uid: 'laneplat', name: 'Platform', weight_limit: 20, wip_limit: null, limit_enforcement: null }],
    ...overrides,
  } as unknown as Partial<BoardFull>)
}

describe('Weight off with weight limits (#2894)', () => {
  beforeEach(() => {
    vi.mocked(getWeightLimits).mockReset().mockResolvedValue({ limits: ITEMS, active: true, restorable: false })
    vi.mocked(applyWeightLimits).mockReset()
  })

  it('turns weight off directly when no weight limit is enforced', async () => {
    const onUpdate = vi.fn().mockResolvedValue(null)
    const board = limitedBoard({ enforce_weight_limits: false })
    render(<CardSectionsSettings board={board} isAdmin onUpdate={onUpdate} />)
    fireEvent.click(sw('weight'))
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ card_sections: { weight: false } }))
    expect(getWeightLimits).not.toHaveBeenCalled()
    expect(screen.queryByRole('group', { name: 'This board limits work by weight' })).toBeNull()
  })

  it('shows the inline choice with the copy, and the primary takes focus', async () => {
    const onUpdate = vi.fn().mockResolvedValue(null)
    render(<CardSectionsSettings board={limitedBoard()} isAdmin onUpdate={onUpdate} />)
    fireEvent.click(sw('weight'))
    const group = await screen.findByRole('group', { name: 'This board limits work by weight' })
    expect(group).toHaveTextContent('Switch to card counts: Ready 12 → 6 cards (current average weight 2), In progress 8 → keeps its 4 cards, Platform lane 20 → 12 cards (no weighted cards here; board average weight 1.7). The weight limits are kept, unused, and come back if weight is turned on again.')
    expect(group).toHaveTextContent('Remove: the 3 weight limits are deleted and cannot be restored. Card weights are kept either way.')
    const primary = screen.getByRole('button', { name: 'Switch these limits to card counts' })
    await waitFor(() => expect(primary).toHaveFocus())
    expect(primary).toHaveAccessibleDescription(/^Switch to card counts: Ready 12/)
    expect(screen.getByRole('button', { name: 'Remove these limits' })).toHaveAccessibleDescription(/^Remove: the 3 weight limits/)
    expect(screen.getByRole('button', { name: 'Keep weight on' })).toBeInTheDocument()
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('switches to card counts, merges the board and reports the outcome', async () => {
    const onMerge = vi.fn()
    vi.mocked(applyWeightLimits).mockResolvedValue({
      action: 'card_counts', limits: ITEMS,
      board: { enforce_weight_limits: false, weight_limits_suspended: true, card_sections: { ...ALL_SECTIONS_ON, weight: false } } as unknown as Board,
    })
    render(<CardSectionsSettings board={limitedBoard()} isAdmin onUpdate={vi.fn()} onMergeBoardFields={onMerge} />)
    fireEvent.click(sw('weight'))
    fireEvent.click(await screen.findByRole('button', { name: 'Switch these limits to card counts' }))
    expect(await screen.findByTestId('weight-limits-status')).toHaveTextContent('Weight is off. Ready, In progress and the Platform lane now limit by card count (6, 4 and 12).')
    expect(applyWeightLimits).toHaveBeenCalledWith(7, 'card_counts')
    const patch = onMerge.mock.calls[0][0]
    expect(patch).toMatchObject({ enforce_weight_limits: false, weight_limits_suspended: true })
    expect(patch.columns.map((c: { wip_limit: number | null }) => c.wip_limit)).toEqual([6, 4])
    expect(patch.swimlanes[0].wip_limit).toBe(12)
    expect(sw('weight')).toHaveAttribute('aria-checked', 'false')
    await waitFor(() => expect(sw('weight')).toHaveFocus())
  })

  it('removes the limits', async () => {
    const onMerge = vi.fn()
    vi.mocked(applyWeightLimits).mockResolvedValue({
      action: 'remove', limits: ITEMS,
      board: { enforce_weight_limits: true, weight_limits_suspended: false, card_sections: { ...ALL_SECTIONS_ON, weight: false } } as unknown as Board,
    })
    render(<CardSectionsSettings board={limitedBoard()} isAdmin onUpdate={vi.fn()} onMergeBoardFields={onMerge} />)
    fireEvent.click(sw('weight'))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove these limits' }))
    expect(await screen.findByTestId('weight-limits-status')).toHaveTextContent('Weight is off. Those 3 limits were removed; other limits are unchanged.')
    expect(onMerge.mock.calls[0][0].columns.map((c: { weight_limit: number | null }) => c.weight_limit)).toEqual([null, null])
  })

  it('Keep weight on and Escape change nothing and return focus to the switch', async () => {
    const onUpdate = vi.fn().mockResolvedValue(null)
    render(<CardSectionsSettings board={limitedBoard()} isAdmin onUpdate={onUpdate} />)
    fireEvent.click(sw('weight'))
    fireEvent.click(await screen.findByRole('button', { name: 'Keep weight on' }))
    expect(await screen.findByTestId('weight-limits-status')).toHaveTextContent('Weight stays on.')
    await waitFor(() => expect(announced()).toBe('Weight stays on. The weight limits are unchanged.'))
    // The announcer speaks the outcome; the visible line is no second live region (#2232).
    expectNoLiveRegionAncestor(screen.getByTestId('weight-limits-status'))
    fireEvent.click(sw('weight'))
    await screen.findByRole('group', { name: 'This board limits work by weight' })
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('group', { name: 'This board limits work by weight' })).toBeNull())
    await waitFor(() => expect(sw('weight')).toHaveFocus())
    expect(onUpdate).not.toHaveBeenCalled()
    expect(applyWeightLimits).not.toHaveBeenCalled()
    expect(sw('weight')).toHaveAttribute('aria-checked', 'true')
  })

  it('asks for a lane with its own enforcement even with board weight enforcement off', async () => {
    const board = limitedBoard({
      enforce_weight_limits: false,
      swimlanes: [{ id: 3, uid: 'laneplat', name: 'Platform', weight_limit: 20, wip_limit: null, limit_enforcement: 'block' }] as unknown as Swimlane[],
    })
    render(<CardSectionsSettings board={board} isAdmin onUpdate={vi.fn()} />)
    fireEvent.click(sw('weight'))
    expect(await screen.findByRole('group', { name: 'This board limits work by weight' })).toBeInTheDocument()
  })

  it('says so when the limits cannot be loaded, and keeps weight on', async () => {
    vi.mocked(getWeightLimits).mockRejectedValue(new Error('net'))
    const onUpdate = vi.fn()
    render(<CardSectionsSettings board={limitedBoard()} isAdmin onUpdate={onUpdate} />)
    fireEvent.click(sw('weight'))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Failed to load the weight limits. Please try again.'))
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('applies the rest of a setup and asks about weight', async () => {
    const onUpdate = vi.fn().mockResolvedValue(null)
    render(<CardSectionsSettings board={limitedBoard()} isAdmin onUpdate={onUpdate} />)
    const setup = CARD_SECTION_SETUPS.find((x) => !x.on.includes('weight'))!
    fireEvent.click(screen.getByRole('radio', { name: (n) => n.includes(setup.name) }))
    await screen.findByRole('group', { name: 'This board limits work by weight' })
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate.mock.calls[0][0].card_sections).not.toHaveProperty('weight')
  })

  describe('turning weight back on after a switch', () => {
    const switched = () => limitedBoard({
      enforce_weight_limits: false, weight_limits_suspended: true,
      card_sections: { ...ALL_SECTIONS_ON, weight: false },
    })

    beforeEach(() => {
      vi.mocked(getWeightLimits).mockResolvedValue({ limits: ITEMS, active: false, restorable: true })
    })

    it('offers to restore and restores', async () => {
      vi.mocked(applyWeightLimits).mockResolvedValue({
        action: 'restore', limits: ITEMS,
        board: { enforce_weight_limits: true, weight_limits_suspended: false, card_sections: { ...ALL_SECTIONS_ON } } as unknown as Board,
      })
      render(<CardSectionsSettings board={switched()} isAdmin onUpdate={vi.fn()} onMergeBoardFields={vi.fn()} />)
      fireEvent.click(sw('weight'))
      await screen.findByRole('group', { name: 'Restore the 3 weight limits?' })
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
      expect(await screen.findByTestId('weight-limits-status')).toHaveTextContent('Weight is on. The 3 weight limits are back.')
      expect(applyWeightLimits).toHaveBeenCalledWith(7, 'restore')
    })

    it('Keep card counts turns weight on only', async () => {
      const onUpdate = vi.fn().mockResolvedValue(null)
      render(<CardSectionsSettings board={switched()} isAdmin onUpdate={onUpdate} />)
      fireEvent.click(sw('weight'))
      const keep = await screen.findByRole('button', { name: 'Keep card counts' })
      await waitFor(() => expect(announced()).toBe('Restore the 3 weight limits?'))
      const group = screen.getByTestId('weight-restore-prompt')
      expect(within(group).getByRole('alert')).toBeEmptyDOMElement()
      expectNoLiveRegionAncestor(within(group).getByText('Restore the 3 weight limits?'))
      fireEvent.click(keep)
      await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ card_sections: { weight: true } }))
      expect(await screen.findByTestId('weight-limits-status')).toHaveTextContent('Weight is on. The limits stay as card counts.')
      expect(applyWeightLimits).not.toHaveBeenCalled()
    })

    it('Keep card counts keeps the prompt open with the error when the save fails', async () => {
      const onUpdate = vi.fn().mockResolvedValue('Board is gone.')
      render(<CardSectionsSettings board={switched()} isAdmin onUpdate={onUpdate} />)
      fireEvent.click(sw('weight'))
      fireEvent.click(await screen.findByRole('button', { name: 'Keep card counts' }))
      const group = screen.getByRole('group', { name: 'Restore the 3 weight limits?' })
      const slot = within(group).getByRole('alert')
      await waitFor(() => expect(slot).toHaveTextContent('Board is gone.'))
      expect(screen.queryByTestId('weight-limits-status')).toBeNull()
      expect(sw('weight')).toHaveAttribute('aria-checked', 'false')
    })

    it('never offers a restore to a board merely configured with weight enforcement off', async () => {
      const onUpdate = vi.fn().mockResolvedValue(null)
      const board = limitedBoard({ enforce_weight_limits: false, card_sections: { ...ALL_SECTIONS_ON, weight: false } })
      render(<CardSectionsSettings board={board} isAdmin onUpdate={onUpdate} />)
      fireEvent.click(sw('weight'))
      await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ card_sections: { weight: true } }))
      expect(getWeightLimits).not.toHaveBeenCalled()
    })
  })

  it('swallows Escape and repeat clicks while the request runs, and says so on failure', async () => {
    let reject: (e: Error) => void = () => {}
    vi.mocked(applyWeightLimits).mockImplementation(() => new Promise((_, r) => { reject = r }))
    render(<CardSectionsSettings board={limitedBoard()} isAdmin onUpdate={vi.fn()} />)
    fireEvent.click(sw('weight'))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove these limits' }))
    const running = await screen.findByRole('button', { name: 'Removing…' })
    expect(running).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Switch these limits to card counts' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep weight on' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('group', { name: 'This board limits work by weight' })).toBeInTheDocument()
    expect(applyWeightLimits).toHaveBeenCalledTimes(1)
    // The failure slot is mounted with the prompt, empty; the same element then takes the text (#2232).
    const slot = within(screen.getByTestId('weight-off-prompt')).getByRole('alert')
    expect(slot).toBeEmptyDOMElement()
    await waitFor(() => expect(announced()).toBe('This board limits work by weight.'))
    expectNoLiveRegionAncestor(screen.getByText('This board limits work by weight'))
    reject(new Error('500'))
    await waitFor(() => expect(slot).toHaveTextContent('Failed to change the weight limits. Please try again.'))
    expect(screen.getByRole('button', { name: 'Remove these limits' })).toHaveAttribute('aria-disabled', 'false')
    // A retry empties the slot, so an identical second failure is announced again.
    fireEvent.click(screen.getByRole('button', { name: 'Remove these limits' }))
    await waitFor(() => expect(slot).toBeEmptyDOMElement())
    reject(new Error('500'))
    await waitFor(() => expect(slot).toHaveTextContent('Failed to change the weight limits. Please try again.'))
    // Dismissing the choice does not carry the failure over to the section.
    fireEvent.click(screen.getByRole('button', { name: 'Keep weight on' }))
    expect(screen.queryByText('Failed to change the weight limits. Please try again.')).toBeNull()
  })

  it('copy helpers handle one limit and the no-weight fallback', () => {
    const one: WeightLimitItem = { ...ITEMS[0], average_weight: null, average_source: 'none', proposed_wip_limit: 12 }
    expect(switchSummary([one])).toContain('Ready 12 → 12 cards (no weighted cards; one card per weight point)')
    expect(outcomeMessage('remove', [one])).toBe('Weight is off. That limit was removed; other limits are unchanged.')
    expect(outcomeMessage('card_counts', [one])).toBe('Weight is off. Ready now limits by card count (12).')
    expect(outcomeMessage('restore', [one])).toBe('Weight is on. The 1 weight limit is back.')
  })

  // The switch never changes WIP enforcement (#2894 ruling): the copy must say
  // when a card count is informational (WIP limits off) or hard (no admin override).
  const OFF = ITEMS.map((l) => ({ ...l, card_count_enforced: false }))

  it('paragraph A and the status line say the card counts are informational when WIP limits are off', async () => {
    vi.mocked(getWeightLimits).mockResolvedValue({ limits: OFF, active: true, restorable: false })
    vi.mocked(applyWeightLimits).mockResolvedValue({ action: 'card_counts', limits: OFF, board: limitedBoard() as unknown as Board })
    render(<CardSectionsSettings board={limitedBoard({ enforce_wip_limits: false })} isAdmin onUpdate={vi.fn()} onMergeBoardFields={vi.fn()} />)
    fireEvent.click(sw('weight'))
    const group = await screen.findByRole('group', { name: 'This board limits work by weight' })
    expect(group).toHaveTextContent('Ready 12 → 6 cards (current average weight 2; not enforced while WIP limits are off), In progress 8 → keeps its 4 cards (not enforced while WIP limits are off)')
    expect(group).toHaveTextContent('WIP limits are off on this board, so a card count marked not enforced is informational: it refuses no move.')
    fireEvent.click(screen.getByRole('button', { name: 'Switch these limits to card counts' }))
    expect(await screen.findByTestId('weight-limits-status')).toHaveTextContent('Weight is off. Ready, In progress and the Platform lane now have card counts (6, 4 and 12), but WIP limits are off on this board, so nothing enforces them.')
  })

  it('the status line separates enforced and informational card counts, and names the hard ones', () => {
    const mixed: WeightLimitItem[] = [
      { ...ITEMS[0], card_count_enforced: false },
      { ...ITEMS[2], card_count_enforced: true, card_count_hard: true },
    ]
    expect(outcomeMessage('card_counts', mixed)).toBe(
      'Weight is off. The Platform lane now limits by card count (12). Ready now has a card count (6), but WIP limits are off on this board, so nothing enforces it. The card count of the Platform lane is hard: an admin cannot override it.',
    )
    const summary = switchSummary(mixed)
    expect(summary).toContain('Platform lane 20 → 12 cards (no weighted cards here; board average weight 1.7; hard: an admin cannot override it)')
    expect(summary).toContain('it refuses no move.')
    expect(summary).toContain('A hard card count refuses a move even for an admin, where a weight limit can be overridden.')
    // All enforced, none hard: the plain sentence, no caveat.
    expect(switchSummary([ITEMS[0]])).not.toMatch(/not enforced|hard/)
  })

  it('a hard-WIP board: paragraph A and the status line say an admin cannot override the card counts', async () => {
    const hard = ITEMS.map((l) => ({ ...l, card_count_hard: true }))
    vi.mocked(getWeightLimits).mockResolvedValue({ limits: hard, active: true, restorable: false })
    vi.mocked(applyWeightLimits).mockResolvedValue({ action: 'card_counts', limits: hard, board: limitedBoard() as unknown as Board })
    render(<CardSectionsSettings board={limitedBoard({ enforce_wip_hard: true })} isAdmin onUpdate={vi.fn()} onMergeBoardFields={vi.fn()} />)
    fireEvent.click(sw('weight'))
    const group = await screen.findByRole('group', { name: 'This board limits work by weight' })
    expect(group).toHaveTextContent('In progress 8 → keeps its 4 cards (hard: an admin cannot override it)')
    fireEvent.click(screen.getByRole('button', { name: 'Switch these limits to card counts' }))
    expect(await screen.findByTestId('weight-limits-status')).toHaveTextContent('Weight is off. Ready, In progress and the Platform lane now limit by card count (6, 4 and 12). The card counts of Ready, In progress and the Platform lane are hard: an admin cannot override them.')
  })

  it('swimlaneLimitModes turns a lane-chosen weight mode off while suspended (mirrors the server)', () => {
    const lane = { limit_enforcement: 'hard' } as Swimlane
    const flags = { enforce_wip_limits: true, enforce_wip_hard: false, enforce_weight_limits: false }
    expect(swimlaneLimitModes(flags, lane)).toEqual({ wip: 'hard', weight: 'block' })
    expect(swimlaneLimitModes({ ...flags, weight_limits_suspended: true }, lane)).toEqual({ wip: 'hard', weight: null })
    expect(swimlaneLimitModes({ ...flags, weight_limits_suspended: true }, { limit_enforcement: 'block' } as Swimlane)).toEqual({ wip: 'block', weight: null })
    // A stale marker under an enforcing board switches nothing off.
    expect(swimlaneLimitModes({ ...flags, enforce_weight_limits: true, weight_limits_suspended: true }, lane)).toEqual({ wip: 'hard', weight: 'block' })
  })
})
