import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import ColumnHeader from '../components/Board/ColumnHeader'
import { canOverride, overrideEligibility } from '../utils/forceOverride'
import { placementVerdict, trippedLimitLabel, trippedLimitSentence } from '../utils/placementLimits'
import { entryWarnSentence } from '../utils/entryRequirements'
import type { Card, Column, CustomFieldDefinition, CustomFieldSet, Swimlane } from '../types'

// #2656: entry requirements on the board — card face line, header, drag verdict.
vi.mock('@dnd-kit/core', async (orig) => ({
  ...(await orig<typeof import('@dnd-kit/core')>()),
  useDraggable: () => ({ attributes: { role: 'group', tabIndex: 0 }, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))
vi.mock('../api/boards', () => ({ updateColumn: vi.fn() }))

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'carduid00001', column: 2, swimlane: 100, title: 'Deal', description: '',
    assignee: null, labels: [], position: 0, priority: 'none', due_date: null, weight: 1,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', last_moved_at: null,
    custom_field_values: [], version: 1, gates_passed: 0, archived_at: null,
    ...overrides,
  } as Card
}

const amount = { id: 1, uid: 'amt', name: 'Amount', field_type: 'number', field_set: null } as CustomFieldDefinition
const scopedAmount = { ...amount, field_set: 10 } as CustomFieldDefinition
const dealSet = { id: 10, uid: 'deal', name: 'Deal', scope: 'swimlanes', swimlanes: [100, 200] } as unknown as CustomFieldSet

const proposal = (over: Partial<Column> = {}): Column => ({
  id: 2, uid: 'c2', name: 'Proposal', position: 1, color: '#3B82F6', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null, entry_enforcement: 'block',
  entry_requirements: [
    { uid: 'r1', field_uid: 'amt', field_set_uid: null, operator: 'gt', operand: '50000', position: 0 },
    { uid: 'r2', field_uid: 'amt', field_set_uid: null, operator: 'lt', operand: '10', position: 1 },
  ],
  ...over,
})
const discovery: Column = { ...proposal({ entry_enforcement: null, entry_requirements: [] }), id: 1, uid: 'c1', name: 'Discovery', position: 0 }
const lanes = [
  { id: 100, name: 'Enterprise', position: 0, not_applicable_field_ids: [] },
  { id: 200, name: 'Mid-market', position: 1, not_applicable_field_ids: [] },
  { id: 300, name: 'SMB', position: 2, not_applicable_field_ids: [] },
] as unknown as Swimlane[]

describe('card face line', () => {
  it('shows "N requirements unmet" after the status, in warning-on-tint, and in the name', () => {
    // A freshly moved card: no aging tint, so the untinted warning tone.
    const now = new Date().toISOString()
    render(<CardItem card={makeCard({ last_moved_at: now, column_entered_at: now } as Partial<Card>)} entryUnmet={2} />)
    const line = screen.getByTestId('card-entry-unmet')
    expect(line).toHaveTextContent('2 requirements unmet')
    expect(line.className).toContain('text-warning-on-tint')
    expect(line.className).not.toMatch(/danger/)
    expect(screen.getByTestId('card-status-row')).toContainElement(line)
    expect(screen.getByRole('group', { name: /2 requirements unmet/ })).toBeInTheDocument()
  })

  it.each([
    ['stale', 20.5],
    ['stale2x', 30.5],
    ['stale3x', 45.5],
  ] as const)('on a %s card the stale lead wins and the unmet entry is a spoken secondary (#2892)', (_stage, idle) => {
    // One lead signal (#2892): Stale outranks the unmet entry requirement, which drops to a glyph and is
    // spoken as "Also has unmet entry requirements"; the lead line carries the stage tone.
    const at = new Date(Date.now() - idle * 86_400_000).toISOString()
    render(
      <CardItem
        card={makeCard({ last_moved_at: at, column_entered_at: at, is_stale: true } as Partial<Card>)}
        entryUnmet={2} staleness_threshold_days={14} stale_warning_pct={50}
      />,
    )
    expect(screen.queryByTestId('card-entry-unmet')).not.toBeInTheDocument()
    expect(screen.getByTestId('card-status-line')).toHaveTextContent(/Stale/)
    expect(screen.getByTestId('card-secondary-sr')).toHaveTextContent('Also has unmet entry requirements')
  })

  it('singular, and "Overridden · N unmet" when entry_override_at is set', () => {
    const { rerender } = render(<CardItem card={makeCard()} entryUnmet={1} />)
    expect(screen.getByTestId('card-entry-unmet')).toHaveTextContent('1 requirement unmet')
    rerender(<CardItem card={makeCard({ entry_override_at: '2026-11-27T10:00:00Z' })} entryUnmet={2} />)
    expect(screen.getByTestId('card-entry-unmet')).toHaveTextContent('Overridden · 2 unmet')
    expect(screen.getByTestId('card-entry-unmet')).toHaveAttribute('data-overridden', 'true')
  })

  it('dense shows the short form with the words kept for assistive tech', () => {
    render(<CardItem card={makeCard({ entry_override_at: '2026-11-27T10:00:00Z' })} entryUnmet={2} density="dense" />)
    const line = screen.getByTestId('card-entry-unmet')
    expect(line).toHaveTextContent('Overridden, Entry requirements: 2 unmet')
  })

  it('standard density shows it as the lead in the attention row (#2892)', () => {
    render(<CardItem card={makeCard()} entryUnmet={3} density="standard" />)
    expect(screen.getByTestId('card-entry-unmet')).toHaveTextContent('3 requirements unmet')
    expect(screen.getByTestId('card-status-row')).toContainElement(screen.getByTestId('card-entry-unmet'))
  })

  it('hidden at 0 and on the compact layout', () => {
    const { rerender } = render(<CardItem card={makeCard()} entryUnmet={0} />)
    expect(screen.queryByTestId('card-entry-unmet')).not.toBeInTheDocument()
    rerender(<CardItem card={makeCard()} entryUnmet={2} compact />)
    expect(screen.queryByTestId('card-entry-unmet')).not.toBeInTheDocument()
  })
})

function renderHeader(over: Partial<React.ComponentProps<typeof ColumnHeader>> = {}) {
  render(
    <ColumnHeader
      column={proposal()} cards={[makeCard({ id: 1 }), makeCard({ id: 2, custom_field_values: [{ field_definition: 1, value: '5' }] })]}
      boardId={1} isAdmin onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed={false}
      onToggleCollapse={vi.fn()} swimlanes={lanes} customFieldDefinitions={[amount]} customFieldSets={[]}
      {...over}
    />,
  )
}

describe('column header', () => {
  it('#3652: the marker is a button only while cards are unmet, and its click stays on the marker', () => {
    const show = vi.fn()
    const parentClick = vi.fn()
    const parentDouble = vi.fn()
    const view = (entryUnmet: number) => (
      <div role="presentation" onClick={parentClick} onDoubleClick={parentDouble}>
        <ColumnHeader column={proposal()} cards={[]} boardId={1} isAdmin={false} onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed={false}
          onToggleCollapse={vi.fn()} swimlanes={lanes} customFieldDefinitions={[amount]} customFieldSets={[]} showColumnRules entryUnmet={entryUnmet} onShowColumnUnmet={show} />
      </div>
    )
    const { rerender } = render(view(1))
    const one = screen.getByRole('button', { name: "1 card in Proposal doesn't meet entry requirements. Show it" })
    expect(one).toHaveAttribute('data-testid', 'column-entry-line')
    fireEvent.mouseEnter(screen.getByTestId('column-header-line'))
    expect(screen.getByRole('tooltip')).toHaveTextContent("1 card doesn't meet them. Select the marker to show it")
    fireEvent.click(one)
    fireEvent.doubleClick(one)
    expect(show).toHaveBeenCalledTimes(1)
    expect(parentClick).not.toHaveBeenCalled()
    expect(parentDouble).not.toHaveBeenCalled()
    rerender(view(3))
    expect(screen.getByRole('button', { name: "3 cards in Proposal don't meet entry requirements. Show them" })).toBeInTheDocument()
    rerender(view(0))
    const plain = screen.getByTestId('column-entry-line')
    expect(plain.tagName).toBe('SPAN')
    expect(plain).toHaveAttribute('aria-hidden', 'true')
  })

  it('adds "N unmet" to the count line and an "Entry: Block" line with the mode marker', () => {
    renderHeader()
    // Card 1 fails both; card 2 (5) fails "more than 50000": both unmet.
    // #2926: a marker with a count pill on the one header line; the words move to the tooltip and the sentence.
    expect(screen.getByTestId('column-entry-unmet').textContent).toBe('2')
    expect(screen.getByTestId('column-entry-unmet').className).toContain('text-warning-on-tint')
    // #3613: a count the user reads is never under the 12px minimum.
    expect(screen.getByTestId('column-entry-unmet').className).toContain('text-xs')
    const line = screen.getByTestId('column-entry-line')
    expect(line).toHaveAttribute('data-entry-mode', 'block')
    expect(line.querySelector('[data-status-icon="lock"]')).not.toBeNull()
    const stats = screen.getByTestId('column-stats')
    expect(stats).toHaveTextContent('Entry requirements: Block, every swimlane')
    expect(screen.getByTestId('column-stat-sentence')).toHaveTextContent("2 cards don't meet entry requirements")
    fireEvent.mouseEnter(screen.getByTestId('column-header-line'))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Entry: Block')
    expect(screen.getByRole('tooltip')).toHaveTextContent("2 cards don't meet them")
  })

  it('names the lanes the field set shows in', () => {
    renderHeader({ customFieldDefinitions: [scopedAmount], customFieldSets: [dealSet] })
    expect(screen.getByTestId('column-stats')).toHaveTextContent('in Enterprise, Mid-market')
    fireEvent.mouseEnter(screen.getByTestId('column-header-line'))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Entry: Block · Enterprise, Mid-market')
  })

  it('no line and no count when the column evaluates nothing', () => {
    renderHeader({ column: proposal({ entry_enforcement: null }) })
    expect(screen.queryByTestId('column-entry-line')).not.toBeInTheDocument()
    expect(screen.queryByTestId('column-entry-unmet')).not.toBeInTheDocument()
  })

  it('a met card is not counted', () => {
    renderHeader({ column: proposal({ entry_requirements: [proposal().entry_requirements![0]] }), cards: [makeCard({ custom_field_values: [{ field_definition: 1, value: '60000' }] })] })
    expect(screen.queryByTestId('column-entry-unmet')).not.toBeInTheDocument()
    expect(screen.getByTestId('column-entry-line')).toBeInTheDocument()
  })

  it.each([['warn', 'warning'], ['block', 'lock'], ['hard', 'blocked']] as const)('collapsed strip shows the %s glyph %s (ux-review)', (mode, glyph) => {
    renderHeader({ collapsed: true, column: proposal({ entry_enforcement: mode }) })
    const mark = screen.getByTestId('collapsed-entry-glyph')
    expect(mark.querySelector(`[data-status-icon="${glyph}"]`)).not.toBeNull()
  })

  it('#2926 — the stats never truncate or wrap: the name gives way in a narrow column', () => {
    renderHeader({ column: proposal({ wip_limit: 1, weight_limit: 1 }) })
    const stats = screen.getByTestId('column-stats')
    expect(stats.className).toContain('shrink-0')
    expect(stats.className).not.toMatch(/\bflex-wrap\b|truncate/)
    expect(stats).toContainElement(screen.getByTestId('column-entry-unmet'))
  })

  it('takes the count BoardView derived and does not re-evaluate the cards (perf-check)', () => {
    renderHeader({ entryUnmet: 7 })
    expect(screen.getByTestId('column-entry-unmet').textContent).toBe('7')
  })

  it('collapsed strip: a glyph and the mode and count in the accessible name', () => {
    renderHeader({ collapsed: true, column: proposal({ entry_enforcement: 'hard' }) })
    expect(screen.getByTestId('collapsed-entry-glyph')).toHaveAttribute('data-entry-mode', 'hard')
    expect(screen.getByRole('button', { name: /Expand Proposal, entry requirements: Hard, 2 unmet/ })).toBeInTheDocument()
  })

  it('#2926 — collapsed strip: the entry state is in the tooltip, and an over-limit ⚠ takes the one glyph slot', () => {
    renderHeader({ collapsed: true, column: proposal({ entry_enforcement: 'hard', wip_limit: 1 }) })
    const expand = screen.getByRole('button', { name: /Expand Proposal, over WIP limit .*entry requirements: Hard, 2 unmet/ })
    expect(expand.getAttribute('title')).toMatch(/Over WIP limit .* · Entry requirements: Hard, 2 unmet$/)
    expect(document.querySelector('[data-status-icon="warning"]')).not.toBeNull()
    expect(screen.queryByTestId('collapsed-entry-glyph')).not.toBeInTheDocument()
  })
})

describe('drag verdict', () => {
  const flags = { enforce_wip_limits: true, enforce_wip_hard: false, enforce_weight_limits: false } as never
  const ctx = { customFieldDefinitions: [amount], customFieldSets: [] }
  const moving = makeCard({ id: 9, column: 1 })
  const verdict = (column: Column, over: { card?: Card; cards?: Card[]; entry?: typeof ctx | undefined } = {}) =>
    placementVerdict({
      flags, columns: [discovery, column], cards: over.cards ?? [], card: over.card ?? moving, column,
      lane: lanes[0], entry: 'entry' in over ? over.entry : ctx,
    })

  it('Block: an entry verdict for a forward move, with label and sentence', () => {
    const [t] = verdict(proposal())
    expect(t).toMatchObject({ kind: 'entry', mode: 'block', name: 'Proposal', current: 2, limit: 2 })
    expect(trippedLimitLabel(t)).toBe('2 entry requirements unmet · Proposal')
    expect(trippedLimitSentence(t)).toBe('Column "Proposal" has 2 entry requirements this card doesn\'t meet. Admins can override.')
    expect(trippedLimitSentence(t, true)).toBe('Column "Proposal" has 2 entry requirements this card doesn\'t meet. Admins can override.')
    expect(trippedLimitSentence(t, true, true)).toBe('Column "Proposal" has 2 entry requirements this card doesn\'t meet. You can override.')
  })

  it('override wording follows the viewer: admin and eligible assignee hear "You can override."', () => {
    const [t] = verdict(proposal())
    const card = { assignee: { id: 7, username: 'a', display_name: 'A' }, assigned_by: 9 } as never
    const hears = (role: 'admin' | 'site_admin' | 'member', userId: number, sw: boolean) =>
      trippedLimitSentence(t, sw, canOverride(overrideEligibility({ role, userId, allowAssigneeOverride: sw, card })))
    expect(hears('admin', 1, false)).toMatch(/You can override\.$/)
    expect(hears('site_admin', 1, false)).toMatch(/You can override\.$/)
    expect(hears('member', 2, true)).toMatch(/Admins can override\.$/)
    expect(hears('member', 7, false)).toMatch(/Admins can override\.$/)
    expect(hears('member', 7, true)).toMatch(/You can override\.$/)
    const [h] = verdict(proposal({ entry_enforcement: 'hard' }))
    expect(trippedLimitSentence(h, true, true)).toMatch(/No one can override\.$/)
  })

  it('Hard: "No one can override."; singular label', () => {
    const [t] = verdict(proposal({ entry_enforcement: 'hard', entry_requirements: [proposal().entry_requirements![0]] }))
    expect(t.mode).toBe('hard')
    expect(trippedLimitLabel(t)).toBe('1 entry requirement unmet · Proposal')
    expect(trippedLimitSentence(t)).toMatch(/No one can override\.$/)
  })

  it('no verdict for Warn, a backward move, a move within the column, or without the entry context', () => {
    expect(verdict(proposal({ entry_enforcement: 'warn' }))).toEqual([])
    const back = { ...discovery, entry_enforcement: 'block' as const, entry_requirements: proposal().entry_requirements }
    expect(placementVerdict({ flags, columns: [back, proposal()], cards: [], card: makeCard({ column: 2 }), column: back, lane: lanes[0], entry: ctx })).toEqual([])
    expect(verdict(proposal(), { card: makeCard({ column: 2 }) })).toEqual([])
    expect(verdict(proposal(), { entry: undefined })).toEqual([])
    expect(verdict(proposal(), { card: makeCard({ id: 9, column: 1, custom_field_values: [{ field_definition: 1, value: '5' }] }) })).toHaveLength(1)
  })

  it('order: entry before WIP within one mode; hard before soft', () => {
    const full = [makeCard({ id: 3, column: 2 })]
    const withWip = proposal({ wip_limit: 1 })
    expect(verdict(withWip, { cards: full }).map((t) => t.kind)).toEqual(['entry', 'wip'])
    const hardFlags = { enforce_wip_limits: true, enforce_wip_hard: true, enforce_weight_limits: false } as never
    const out = placementVerdict({ flags: hardFlags, columns: [discovery, withWip], cards: full, card: moving, column: withWip, lane: lanes[0], entry: ctx })
    expect(out.map((t) => `${t.kind}:${t.mode}`)).toEqual(['wip:hard', 'entry:block'])
  })

  it('Warn live-region sentence says the move will be flagged', () => {
    expect(entryWarnSentence('Proposal', 2)).toBe('Column "Proposal" has 2 entry requirements this card doesn\'t meet. The move will be flagged.')
    expect(entryWarnSentence('Proposal', 1)).toContain('1 entry requirement this')
    expect(entryWarnSentence('Proposal', 0)).toBe('')
  })
})

describe('Entry requirements filter', () => {
  it('sanitizes, matches, labels and chips', async () => {
    const { sanitizeEntryFilter, matchesEntryFilter, entryFilterLabel, entryFilterChipLabel } = await import('../utils/entryFilter')
    expect(sanitizeEntryFilter('unmet')).toBe('unmet')
    expect(sanitizeEntryFilter('overridden')).toBe('overridden')
    expect(sanitizeEntryFilter('bogus')).toBeUndefined()
    expect(sanitizeEntryFilter(1)).toBeUndefined()
    const counts = new Map([[1, 2], [2, 1]])
    const a = { id: 1, entry_override_at: null }
    const b = { id: 2, entry_override_at: '2026-11-27T10:00:00Z' }
    const c = { id: 3, entry_override_at: '2026-11-27T10:00:00Z' }
    expect([a, b, c].filter((x) => matchesEntryFilter(x, 'unmet', counts)).map((x) => x.id)).toEqual([1, 2])
    expect([a, b, c].filter((x) => matchesEntryFilter(x, 'overridden', counts)).map((x) => x.id)).toEqual([2])
    expect(matchesEntryFilter(a, undefined, undefined)).toBe(true)
    // Deny on absent input (#1075): an active filter without counts matches nothing.
    expect(matchesEntryFilter(a, 'unmet', undefined)).toBe(false)
    expect(entryFilterLabel(undefined)).toBeNull()
    expect(entryFilterLabel('unmet')).toBe('Unmet entry requirements')
    expect(entryFilterLabel('overridden')).toBe('Overridden')
    expect(entryFilterChipLabel('unmet')).toBe('Entry: unmet')
    expect(entryFilterChipLabel('overridden')).toBe('Entry: overridden')
  })

  it('filterCards applies it and counts it as active', async () => {
    const { filterCards, hasActiveClientFilters } = await import('../utils/filterCards')
    const { EMPTY_FILTER, countActiveFilters } = await import('../components/Board/FilterBar')
    const cards = [makeCard({ id: 1 }), makeCard({ id: 2 })]
    const f = { ...EMPTY_FILTER, entryFilter: 'unmet' as const }
    expect(hasActiveClientFilters(f)).toBe(true)
    expect(countActiveFilters(f)).toBe(1)
    expect(filterCards(cards, f, null, undefined, undefined, undefined, undefined, undefined, new Map([[2, 1]]))).toEqual([2])
    expect(filterCards(cards, f)).toEqual([])
  })

  it('chip dismisses back to Any', async () => {
    const { buildFilterChips } = await import('../components/Board/filterChips')
    const { EMPTY_FILTER } = await import('../components/Board/FilterBar')
    const onChange = vi.fn()
    const board = { columns: [], swimlanes: [], cards: [], labels: [], members: [], custom_field_definitions: [], swimlane_custom_field_definitions: [] } as never
    const chips = buildFilterChips(board, { ...EMPTY_FILTER, entryFilter: 'overridden' }, onChange, 'MM/DD/YYYY')
    const chip = chips.find((x) => x.key === 'entry')!
    expect(chip.label).toBe('Entry: overridden')
    chip.onDismiss()
    expect(onChange.mock.calls[0][0]).not.toHaveProperty('entryFilter')
  })
})
