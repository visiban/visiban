import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import ColumnHeader from '../components/Board/ColumnHeader'
import ColumnFilterChip from '../components/Board/ColumnFilterChip'
import { useEscapeStack } from '../hooks/useEscapeStack'
import BoardViewMenu from '../components/Board/BoardViewMenu'
import { staleCountLabel, staleCountsByColumn, staleHiddenLine } from '../utils/columnStaleCount'
import { useColumnRulesSwitch } from '../hooks/useColumnRulesSwitch'
import { updateQuietDefaultsPrefs } from '../api/auth'
import type { Card, Column, CustomFieldDefinition, Swimlane, User } from '../types'

// #3174 quiet defaults: what a column header shows, and to whom.
vi.mock('../api/boards', () => ({ updateColumn: vi.fn() }))
vi.mock('../api/auth', () => ({ updateQuietDefaultsPrefs: vi.fn() }))

const card = (over: Partial<Card> = {}): Card => ({
  id: 1, uid: 'carduid00001', column: 2, swimlane: 100, title: 'Deal', description: '', assignee: null, labels: [],
  position: 0, priority: 'none', due_date: null, weight: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  last_moved_at: null, custom_field_values: [], version: 1, gates_passed: 0, archived_at: null, is_stale: false, ...over,
} as Card)
const amount = { id: 1, uid: 'amt', name: 'Amount', field_type: 'number', field_set: null } as CustomFieldDefinition
const lanes = [{ id: 100, name: 'Enterprise', position: 0, not_applicable_field_ids: [] }] as unknown as Swimlane[]
const review = (over: Partial<Column> = {}): Column => ({
  id: 2, uid: 'c2', name: 'Review', position: 1, color: '#3B82F6', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null, entry_enforcement: 'block',
  entry_requirements: [{ uid: 'r1', field_uid: 'amt', field_set_uid: null, operator: 'gt', operand: '1', position: 0 }],
  staleness_source: 'column', effective_staleness_threshold_days: 14, ...over,
} as Column)
// The card meets the requirement, so nothing is unmet: the bare rule.
const met = card({ custom_field_values: [{ field_definition: 1, value: '5' }] } as Partial<Card>)

function header(over: Partial<React.ComponentProps<typeof ColumnHeader>> = {}) {
  return render(
    <ColumnHeader
      column={review()} cards={[met]} boardId={1} isAdmin={false} onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()}
      collapsed={false} onToggleCollapse={vi.fn()} swimlanes={lanes} customFieldDefinitions={[amount]} customFieldSets={[]}
      boardStalenessDays={7}
      {...over}
    />,
  )
}

describe('column header rules, by role (#3174)', () => {
  it('a reader with Show column rules off sees no threshold pill and no bare entry marker', () => {
    header()
    expect(screen.queryByTestId('column-stale-pill')).not.toBeInTheDocument()
    expect(screen.queryByTestId('column-entry-line')).not.toBeInTheDocument()
  })

  // #3174: the tooltip carries the entry rule only where the marker is (admin, Show column rules, or cards failing it).
  it.each([
    ['a reader with nothing unmet and the switch off', {}, false],
    ['a reader with a card failing it', { cards: [card()] }, true],
    ['a reader with Show column rules on', { showColumnRules: true }, true],
    ['an admin', { isAdmin: true }, true],
  ] as const)('the column-name tooltip names the entry rule for %s: %s', (_who, over, shown) => {
    header(over as Partial<React.ComponentProps<typeof ColumnHeader>>)
    fireEvent.mouseEnter(screen.getByTestId('column-header-line'))
    const tip = screen.getByTestId('column-header-tooltip')
    if (shown) expect(tip).toHaveTextContent('Entry: Block')
    else expect(tip).not.toHaveTextContent('Entry:')
  })

  it('a reader still sees the entry marker while cards in the column fail it', () => {
    header({ cards: [card()] })
    expect(screen.getByTestId('column-entry-unmet')).toHaveTextContent('1')
    expect(screen.queryByTestId('column-stale-pill')).not.toBeInTheDocument()
  })

  it('a reader with Show column rules on sees the pill and the bare marker', () => {
    header({ showColumnRules: true })
    expect(screen.getByTestId('column-stale-pill')).toBeInTheDocument()
    expect(screen.getByTestId('column-entry-line')).toBeInTheDocument()
  })

  it('an admin keeps the pill and the always-on marker, whatever the switch says', () => {
    header({ isAdmin: true, showColumnRules: false })
    expect(screen.getByTestId('column-stale-pill')).toBeInTheDocument()
    expect(screen.getByTestId('column-entry-line')).toBeInTheDocument()
  })

  it('collapsed: the bare entry glyph is quiet for a reader, the stale count takes the slot and the name', () => {
    header({ collapsed: true, staleCount: { total: 3, shown: 3 } })
    expect(screen.queryByTestId('collapsed-entry-glyph')).not.toBeInTheDocument()
    expect(screen.getByTestId('collapsed-stale-count')).toHaveTextContent('3')
    expect(screen.getByRole('button', { name: /^Expand Review, 3 stale cards/ })).toBeInTheDocument()
  })

  it('collapsed: a refusing entry glyph wins the slot; the stale count stays in the name', () => {
    header({ collapsed: true, cards: [card()], staleCount: { total: 1, shown: 1 } })
    expect(screen.getByTestId('collapsed-entry-glyph')).toBeInTheDocument()
    expect(screen.queryByTestId('collapsed-stale-count')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /entry requirements: Block, 1 unmet, 1 stale card/ })).toBeInTheDocument()
  })
})

describe('column stale count (#3174)', () => {
  it('reads every role the amber count; selecting it shows the column\'s stale cards', () => {
    const show = vi.fn()
    header({ staleCount: { total: 3, shown: 1 }, onShowColumnStale: show })
    const button = screen.getByTestId('column-stale-count-button')
    expect(button).toHaveAccessibleName('3 stale cards, 1 shown in Review. Show them')
    expect(button.className).toContain('text-warning-on-tint')
    fireEvent.click(button)
    expect(show).toHaveBeenCalled()
  })

  // The owner's layout call: on line 1 of a 160px header the count left "Prospect" as "Pr…" and "Qualified" no
  // letter. A header with no sub-column line draws the count on its own line instead (the width itself is
  // measured in e2e/board-redesign.spec.ts, which jsdom cannot lay out).
  it('sits on its own line under the name, not on the name\'s line, in a header with no sub-column line', () => {
    header({ staleCount: { total: 3, shown: 3 } })
    const button = screen.getByTestId('column-stale-count-button')
    expect(screen.getByTestId('column-stale-line')).toContainElement(button)
    expect(screen.getByTestId('column-header-line')).not.toContainElement(button)
  })

  it('stays on the name\'s line in a split stage (its second line holds the sub-columns); a coarse pointer has the touch line (#3659)', () => {
    const split = review({ sub_columns: [{ id: 1, uid: 's1', name: 'Doing', position: 0 }, { id: 2, uid: 's2', name: 'Done', position: 1 }] } as Partial<Column>)
    const { unmount } = header({ column: split, staleCount: { total: 3, shown: 3 } })
    expect(screen.getByTestId('column-header-line')).toContainElement(screen.getByTestId('column-stale-count-button'))
    expect(screen.queryByTestId('column-stale-line')).not.toBeInTheDocument()
    unmount()
    const matchMedia = window.matchMedia
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === '(pointer: coarse)', media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia
    try {
      header({ column: split, staleCount: { total: 3, shown: 3 } })
      expect(screen.getByTestId('column-touch-line')).toContainElement(screen.getByTestId('column-stale-count-button'))
      expect(screen.queryByTestId('column-stale-line')).not.toBeInTheDocument()
    } finally {
      window.matchMedia = matchMedia
    }
  })

  it('is absent while the column holds no stale card', () => {
    header()
    expect(screen.queryByTestId('column-stale-count-button')).not.toBeInTheDocument()
  })

  it('the popover says how many the filters hide', () => {
    header({ isAdmin: true, staleCount: { total: 3, shown: 1 } })
    fireEvent.click(screen.getByTestId('column-stale-pill'))
    expect(screen.getByTestId('column-stale-count')).toHaveTextContent('3 cards in Review are stale now.')
    expect(screen.getByTestId('column-stale-hidden')).toHaveTextContent('2 are hidden by your filters.')
  })

  it('counts the server is_stale per column: never a done column, never an archived card', () => {
    const cols = [{ id: 1, is_done: false }, { id: 2, is_done: false }, { id: 3, is_done: true }]
    const cards = [
      card({ id: 1, column: 1, is_stale: true }), card({ id: 2, column: 1, is_stale: true }), card({ id: 3, column: 1 }),
      card({ id: 4, column: 3, is_stale: true }), card({ id: 5, column: 2, is_stale: true, archived_at: '2026-01-01T00:00:00Z' }),
    ]
    expect(staleCountsByColumn(cards, cols, null)).toEqual(new Map([[1, { total: 2, shown: 2 }]]))
    expect(staleCountsByColumn(cards, cols, new Set([2]))).toEqual(new Map([[1, { total: 2, shown: 1 }]]))
    expect(staleCountLabel({ total: 1, shown: 1 })).toBe('1 stale card')
    expect(staleCountLabel({ total: 3, shown: 3 })).toBe('3 stale cards')
    expect(staleHiddenLine({ total: 3, shown: 3 })).toBeNull()
    expect(staleHiddenLine({ total: 3, shown: 2 })).toBe('1 is hidden by your filters.')
  })

  it('the quick filter chip clears with its x and with Escape, not with an Escape a field took', () => {
    const clear = vi.fn()
    render(<><input aria-label="Search" /><ColumnFilterChip kind="stale" columnName="Review" onClear={clear} /></>)
    expect(screen.getByTestId('column-stale-chip')).toHaveTextContent('Stale in Review')
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter: stale cards in Review' }))
    expect(clear).toHaveBeenCalledTimes(1)
    screen.getByRole('textbox', { name: 'Search' }).focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(clear).toHaveBeenCalledTimes(1)
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(clear).toHaveBeenCalledTimes(2)
  })
})

describe('View › Show column rules (#3174)', () => {
  const menu = (columnRules?: React.ComponentProps<typeof BoardViewMenu>['columnRules']) => {
    render(
      <BoardViewMenu
        columnRules={columnRules} presetPicker={<span />} overlayPicker={<span />} density="standard" onDensityChange={vi.fn()}
        cardLayout="expanded" onCardLayoutChange={vi.fn()} allColumnsCollapsed={false} allColumnsExpanded onCollapseColumns={vi.fn()}
        onExpandColumns={vi.fn()} showArchived={false} onToggleArchived={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
  }

  it('is the first item, so View, Enter, Space toggles it', async () => {
    const onChange = vi.fn()
    menu({ checked: false, locked: false, onChange })
    const box = screen.getByRole('checkbox', { name: 'Show column rules' })
    await waitFor(() => expect(box).toHaveFocus())
    fireEvent.click(box)
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('reads on and locked when the board always shows column rules', () => {
    const onLocked = vi.fn()
    menu({ checked: false, locked: true, onChange: onLocked })
    const box = screen.getByRole('checkbox', { name: 'Show column rules' })
    expect(box).toBeChecked()
    // aria-disabled, so it stays reachable by keyboard; a click does not change it.
    expect(box).not.toBeDisabled()
    expect(box).toHaveAttribute('aria-disabled', 'true')
    expect(box).toHaveAccessibleDescription('This board always shows column rules.')
    fireEvent.click(box)
    expect(box).toBeChecked()
    expect(onLocked).not.toHaveBeenCalled()
  })

  it('is not offered when omitted (board admins)', () => {
    menu(undefined)
    expect(screen.queryByRole('checkbox', { name: 'Show column rules' })).not.toBeInTheDocument()
  })
})

describe('useColumnRulesSwitch (#3174)', () => {
  const user = { id: 7, show_column_rules: null } as unknown as User
  beforeEach(() => vi.mocked(updateQuietDefaultsPrefs).mockReset())

  it('admins always see the rules and get no switch', () => {
    const { result } = renderHook(() => useColumnRulesSwitch({ isAdmin: true, boardLock: false, currentUser: user, demoMode: false }))
    expect(result.current).toEqual({ show: true, switchProps: undefined })
  })

  it('a reader follows the board lock, then their own switch, and saves it on the account', async () => {
    vi.mocked(updateQuietDefaultsPrefs).mockResolvedValue({ ...user, show_column_rules: true })
    const onUserUpdated = vi.fn()
    const { result, rerender } = renderHook(({ lock }) => useColumnRulesSwitch({ isAdmin: false, boardLock: lock, currentUser: user, demoMode: false, onUserUpdated }), { initialProps: { lock: false } })
    expect(result.current.show).toBe(false)
    expect(result.current.switchProps).toMatchObject({ checked: false, locked: false })
    await act(async () => { result.current.switchProps!.onChange(true) })
    expect(updateQuietDefaultsPrefs).toHaveBeenCalledWith({ show_column_rules: true })
    expect(onUserUpdated).toHaveBeenCalledWith(expect.objectContaining({ show_column_rules: true }))
    rerender({ lock: true })
    expect(result.current.switchProps?.locked).toBe(true)
  })

  it('in the demo the switch stays local', async () => {
    const { result } = renderHook(() => useColumnRulesSwitch({ isAdmin: false, boardLock: undefined, currentUser: user, demoMode: true }))
    act(() => result.current.switchProps!.onChange(true))
    expect(result.current.show).toBe(true)
    expect(updateQuietDefaultsPrefs).not.toHaveBeenCalled()
  })
})

describe('Rules & limits › Always show column rules (#3174)', () => {
  it('saves the lock, puts the box back on a failed save, and is read-only for others', async () => {
    const { default: BoardColumnRulesLock } = await import('../components/Board/BoardColumnRulesLock')
    const save = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('nope'))
    const { rerender } = render(<BoardColumnRulesLock checked={false} isAdmin onChange={save} />)
    const box = screen.getByRole('checkbox', { name: 'Always show column rules on this board' })
    expect(box).toHaveAccessibleDescription(/What decides this: this board's lock if set, otherwise each person's own switch\./)
    // Off: members are not told they can't hide the rules.
    expect(box).not.toHaveAccessibleDescription(/can't hide/)
    expect(box).toHaveAccessibleDescription(/^Off, each person chooses with View › Show column rules \(in Cards view\)\./)
    // Below 640px the switch lives in Board actions, so the sentence names that instead.
    const orig = window.matchMedia
    window.matchMedia = ((q: string) => ({ matches: /max-width: (599|639)px/.test(q), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
    try {
      const phone = render(<BoardColumnRulesLock checked={false} isAdmin onChange={save} />)
      expect(phone.container.querySelector('input[type=checkbox]') as HTMLElement).toHaveAccessibleDescription(/^Off, each person chooses with Board actions › Show column rules \(on the Board tab, in Cards view\)\./)
      phone.unmount()
    } finally {
      window.matchMedia = orig
    }
    // 600-639px: the app scope is phone but the board toolbar is not, so View still holds the switch (#3253).
    window.matchMedia = ((q: string) => ({ matches: q === '(max-width: 639px)', media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
    try {
      const mid = render(<BoardColumnRulesLock checked={false} isAdmin onChange={save} />)
      expect(mid.container.querySelector('input[type=checkbox]') as HTMLElement).toHaveAccessibleDescription(/^Off, each person chooses with View › Show column rules \(in Cards view\)\./)
      mid.unmount()
    } finally {
      window.matchMedia = orig
    }
    await act(async () => { fireEvent.click(box) })
    expect(save).toHaveBeenCalledWith(true)
    await act(async () => { fireEvent.click(box) })
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save. Try again.")
    expect(box).not.toBeChecked()
    rerender(<BoardColumnRulesLock checked isAdmin={false} onChange={save} />)
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.getByTestId('board-column-rules-lock-value')).toHaveTextContent('Always show column rules on this board: On')
    // On: the read-only text says members can't hide them.
    expect(screen.getByTestId('board-column-rules-lock')).toHaveTextContent("Members can't hide them here.")
    rerender(<BoardColumnRulesLock checked={false} isAdmin={false} onChange={save} />)
    expect(screen.getByTestId('board-column-rules-lock')).not.toHaveTextContent("can't hide")
  })

  it('names the lock in the hint only while it is on', async () => {
    const { default: BoardColumnRulesLock } = await import('../components/Board/BoardColumnRulesLock')
    render(<BoardColumnRulesLock checked isAdmin onChange={vi.fn()} />)
    expect(screen.getByRole('checkbox')).toHaveAccessibleDescription(/^Members can't hide them here\. What decides this/)
  })

  it('keeps focus while saving: aria-disabled, not disabled, and a second change is ignored', async () => {
    const { default: BoardColumnRulesLock } = await import('../components/Board/BoardColumnRulesLock')
    let resolve: () => void = () => {}
    const save = vi.fn(() => new Promise<void>((r) => { resolve = r }))
    render(<BoardColumnRulesLock checked={false} isAdmin onChange={save} />)
    const box = screen.getByRole('checkbox')
    box.focus()
    await act(async () => { fireEvent.click(box) })
    expect(box).not.toBeDisabled()
    expect(box).toHaveAttribute('aria-disabled', 'true')
    expect(box).toHaveFocus()
    await act(async () => { fireEvent.click(box) })
    expect(save).toHaveBeenCalledTimes(1)
    await act(async () => { resolve() })
    expect(box).not.toHaveAttribute('aria-disabled')
  })
})

describe('ColumnFilterChip Escape (#3652)', () => {
  function Page({ back }: { back: () => void }) {
    useEscapeStack(() => { back() }, 0)
    return <ColumnFilterChip kind="entry" columnName="Commit" onClear={() => {}} />
  }
  it('takes the key, so the page does not also navigate back', () => {
    const back = vi.fn()
    render(<Page back={back} />)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(back).not.toHaveBeenCalled()
  })
})
