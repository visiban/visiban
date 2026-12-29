import { describe, it, expect, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, within, renderHook, waitFor } from '@testing-library/react'
import BoardViewMenu from '../components/Board/BoardViewMenu'
import KeyboardShortcutsOverlay from '../components/Board/KeyboardShortcutsOverlay'
import * as cardsApi from '../api/cards'
import { useChildrenLaneRollups } from '../hooks/useChildrenLaneCounts'
import { childBoardHint, childBoardPhrase, childrenDefinition, laneWayInLine, nextShowMode, viewTriggerTooltip, type BoardShowMode, type ChildBoardHint } from '../utils/childrenMode'

// #3125: View › Show as, the child-board hint on the View trigger, and M.

describe('child-board hint helpers', () => {
  it('is exact only when at most one lane has child boards (owner decision 2026-12-14)', () => {
    expect(childBoardHint([])).toBeNull()
    expect(childBoardHint([{ child_boards: 0 }, { child_boards: 0 }])).toBeNull()
    expect(childBoardHint([{ child_boards: 0 }, { child_boards: 4 }])).toEqual({ count: 4 })
    expect(childBoardHint([{ child_boards: 4 }, { child_boards: 1 }])).toEqual({ count: null })
  })

  it.each<[ChildBoardHint, string, string, string]>([
    [{ count: 4 }, 'Children on 4 boards', 'View options · Children on 4 boards · M switches Show as', 'One row per parent card, with its child cards from 4 boards in their columns.'],
    [{ count: 1 }, 'Children on 1 board', 'View options · Children on 1 board · M switches Show as', 'One row per parent card, with its child cards from 1 board in their columns.'],
    [{ count: null }, 'Children on other boards', 'View options · Children on other boards · M switches Show as', 'One row per parent card, with its child cards from other boards in their columns.'],
  ])('words %j', (hint, phrase, tooltip, definition) => {
    expect(childBoardPhrase(hint)).toBe(phrase)
    expect(viewTriggerTooltip(hint, true)).toBe(tooltip)
    expect(viewTriggerTooltip(hint, false)).toBe(tooltip.replace(' · M switches Show as', ''))
    expect(childrenDefinition(hint)).toBe(definition)
  })

  it('keeps the plain View name and tooltip with no hint', () => {
    expect(viewTriggerTooltip(null, true)).toBe('View')
    expect(childrenDefinition(null)).toBe('One row per parent card, with its child cards from other boards in their columns.')
  })

  it('quotes a lane action only when there is a count', () => {
    expect(laneWayInLine(12)).toBe('Also from any lane: "Children 12 in progress". Visiban remembers your choice for each board.')
    expect(laneWayInLine(null)).toBe(`Also from any lane's "Children" action. Visiban remembers your choice for each board.`)
  })

  it('nextShowMode cycles the offered modes in order and is null with one mode', () => {
    const all: BoardShowMode[] = ['cards', 'children', 'matrix']
    expect(nextShowMode(all, 'cards')).toBe('children')
    expect(nextShowMode(all, 'children')).toBe('matrix')
    expect(nextShowMode(all, 'matrix')).toBe('cards')
    expect(nextShowMode(['cards', 'matrix'], 'cards')).toBe('matrix')
    expect(nextShowMode(['cards', 'children'], 'children')).toBe('cards')
    expect(nextShowMode(['cards'], 'cards')).toBeNull()
    // #1387: Relations comes last, then Cards again.
    const four: BoardShowMode[] = [...all, 'relations']
    expect(nextShowMode(four, 'matrix')).toBe('relations')
    expect(nextShowMode(four, 'relations')).toBe('cards')
  })
})

describe('useChildrenLaneRollups', () => {
  it('returns the lanes, and one stable empty array when off or failed', async () => {
    const lanes = [{ id: 1, child_boards: 2, in_progress: 3 }]
    const spy = vi.spyOn(cardsApi, 'getChildrenView').mockResolvedValue({ lanes } as never)
    const on = renderHook(() => useChildrenLaneRollups(4, true))
    await waitFor(() => expect(on.result.current).toEqual(lanes))
    expect(spy).toHaveBeenCalledWith(4, { lane: null, countsOnly: true }, expect.anything())
    const off = renderHook(() => useChildrenLaneRollups(4, false))
    const first = off.result.current
    off.rerender()
    expect(off.result.current).toEqual([])
    expect(off.result.current).toBe(first)
    spy.mockRejectedValueOnce(new Error('boom'))
    const failed = renderHook(() => useChildrenLaneRollups(5, true))
    await waitFor(() => expect(spy).toHaveBeenCalledWith(5, expect.anything(), expect.anything()))
    expect(failed.result.current).toEqual([])
    spy.mockRestore()
  })
})

function renderMenu(extra: Partial<React.ComponentProps<typeof BoardViewMenu>> = {}) {
  const onChange = vi.fn()
  render(
    <BoardViewMenu
      presetPicker={<span>preset</span>}
      density="standard" onDensityChange={() => {}}
      cardLayout="expanded" onCardLayoutChange={() => {}}
      overlayPicker={<span>overlay</span>}
      allColumnsCollapsed={false} allColumnsExpanded
      onCollapseColumns={() => {}} onExpandColumns={() => {}}
      showArchived={false} onToggleArchived={() => {}}
      showAs={{ modes: ['cards', 'children', 'matrix'], current: 'cards', onChange }}
      {...extra}
    />,
  )
  return { onChange, trigger: screen.getByRole('button', { name: /^View/ }) }
}

describe('BoardViewMenu — Show as and the trigger hint', () => {
  it('renders Show as first, with a check on the current mode, M, the definitions and the lane line', () => {
    const { onChange, trigger } = renderMenu({ childBoards: { count: 4 }, laneExampleCount: 12 })
    fireEvent.click(trigger)
    const panel = screen.getByTestId('view-menu-panel')
    const group = within(panel).getByRole('group', { name: 'Show as' })
    expect(group).toHaveAttribute('aria-keyshortcuts', 'M')
    expect(group.compareDocumentPosition(within(panel).getByText('Preset')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const cards = within(group).getByRole('button', { name: 'Cards' })
    expect(cards).toHaveAttribute('aria-pressed', 'true')
    expect(within(cards).getByTestId('active-mark')).toBeInTheDocument()
    const defs = within(group).getByTestId('show-as-definitions')
    expect(defs.textContent).toBe("CardsThis board's own cards.ChildrenOne row per parent card, with its child cards from 4 boards in their columns.MatrixEvery card against every check, as a grid.")
    expect(within(group).getByText('Also from any lane: "Children 12 in progress". Visiban remembers your choice for each board.')).toBeInTheDocument()
    fireEvent.click(within(group).getByRole('button', { name: 'Matrix' }))
    expect(onChange).toHaveBeenCalledWith('matrix')
  })

  it.each<[BoardShowMode[]]>([[['cards', 'matrix']], [['cards', 'children', 'matrix']]])('keeps the one-row control for %j (#1387)', (modes) => {
    renderMenu({ showAs: { modes, current: 'cards', onChange: () => {} } })
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    const buttons = within(screen.getByRole('group', { name: 'Show as' })).getAllByRole('button')
    expect(buttons[0].parentElement!.className).toBe('flex border border-line-strong rounded overflow-hidden')
    expect(buttons[0].className).toBe('flex-auto min-w-0 inline-flex items-center justify-center gap-1 text-sm px-2 py-1.5 transition  bg-primary text-on-primary font-medium focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis')
    for (const b of buttons.slice(1)) expect(b.className).toBe('flex-auto min-w-0 inline-flex items-center justify-center gap-1 text-sm px-[1rem] py-1.5 transition border-l border-line-strong text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis')
  })

  it('puts four views in a 2×2 grid with full labels (#1387)', () => {
    const { onChange } = renderMenu()
    cleanup()
    renderMenu({ showAs: { modes: ['cards', 'children', 'matrix', 'relations'], current: 'relations', onChange } })
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    const group = screen.getByRole('group', { name: 'Show as' })
    const buttons = within(group).getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(['Cards', 'Children', 'Matrix', 'Relations'])
    expect(buttons[0].parentElement).toHaveClass('grid', 'grid-cols-2')
    expect(buttons.map((b) => [b.classList.contains('border-l'), b.classList.contains('border-t')])).toEqual([[false, false], [true, false], [false, true], [true, true]])
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'true'])
    expect(within(group).getAllByTestId('active-mark')).toHaveLength(1)
    expect(within(group).getByTestId('show-as-definitions')).toHaveTextContent('RelationsWhich cards block or relate to each other.')
    fireEvent.click(buttons[0])
    expect(onChange).toHaveBeenCalledWith('cards')
  })

  it('holds only Show as for a view with no options of its own (#1387)', () => {
    renderMenu({ showAsOnly: true })
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    expect(screen.getByRole('group', { name: 'Show as' })).toBeInTheDocument()
    expect(screen.queryByText('Preset')).toBeNull()
  })

  it('omits Show as when not passed (one mode, or not the Board tab)', () => {
    renderMenu({ showAs: undefined })
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    expect(screen.queryByRole('group', { name: 'Show as' })).toBeNull()
  })

  it('defines only the offered modes and drops the lane line without Children', () => {
    renderMenu({ showAs: { modes: ['cards', 'matrix'], current: 'matrix', onChange: () => {} } })
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    const group = screen.getByRole('group', { name: 'Show as' })
    expect(within(group).queryByText('Children')).toBeNull()
    expect(within(group).queryByText(/Also from any lane/)).toBeNull()
  })

  it('hides M in the phone sheet, where there is no keyboard shortcut', () => {
    renderMenu({ phone: true })
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    const group = screen.getByRole('group', { name: 'Show as' })
    expect(group).not.toHaveAttribute('aria-keyshortcuts')
    expect(within(group).queryByText('M')).toBeNull()
  })

  it.each([
    [{ count: 4 }, false, '· Children on 4 boards', '4 boards with children'],
    [{ count: 1 }, false, '· Children on 1 board', '1 board with children'],
    [{ count: null }, false, '· Children on other boards', 'Children on other boards'],
    [{ count: 4 }, true, '· Children on 4 boards', '4 boards with children'],
    [{ count: 1 }, true, '· Children on 1 board', '1 board with children'],
    [{ count: null }, true, '· Children on other boards', 'Children on other boards'],
  ])('hint %j, badge %s: full text or badge, named in every form', (hint, badge, full, count) => {
    const { trigger } = renderMenu({ childBoards: hint, childBoardsBadge: badge })
    expect(trigger).not.toHaveAttribute('aria-label')
    // jsdom applies no CSS, so the hidden form still counts: the name is "View", the full text, then the badge words.
    // The exact per-width names ("View · Children on 4 boards", "View 4 boards with children") are pinned in the e2e (#3123 spec).
    expect(trigger).toHaveAccessibleName(`View ${full} ${count}`)
    const text = screen.getByTestId('view-child-boards-hint')
    const pill = screen.getByTestId('view-child-boards-badge')
    expect(text).toHaveTextContent(full)
    // The visible count, then the sr-only words that keep the button's name containing its visible label (#3252).
    expect(pill.textContent).toBe(count)
    expect(within(pill).getByTestId('child-board-glyph')).toBeInTheDocument()
    // A count, not a state: never the active-filter tint.
    expect(pill).toHaveClass('bg-surface-hover', 'text-fg')
    expect(pill.className).not.toMatch(/bg-info|bg-primary/)
    if (badge) {
      expect(text).toHaveClass('hidden')
      expect(pill).toHaveClass('inline-flex')
    } else {
      expect(text).not.toHaveClass('hidden')
      expect(pill).toHaveClass('hidden', 'max-[599px]:inline-flex')
    }
  })

  it('names the hint in the tooltip', async () => {
    const { trigger } = renderMenu({ childBoards: { count: 4 } })
    fireEvent.focus(trigger)
    fireEvent.mouseEnter(trigger)
    expect(await screen.findByText('View options · Children on 4 boards · M switches Show as')).toBeInTheDocument()
  })

  it('has no hint on a board with no child boards', () => {
    const { trigger } = renderMenu({ childBoards: null })
    expect(trigger).toHaveAccessibleName('View')
    expect(screen.queryByTestId('view-child-boards-badge')).toBeNull()
  })
})

describe('KeyboardShortcutsOverlay — M (#3125, #3100 qualifier rule)', () => {
  it('lists M only when Show as is available, naming the modes offered (#3285)', () => {
    const { unmount } = render(<KeyboardShortcutsOverlay onClose={() => {}} canSwitchShowAs hasChildrenMode hasMatrix />)
    expect(screen.getByText('Switch Show as (Cards, Children, Matrix)')).toBeInTheDocument()
    unmount()
    const r2 = render(<KeyboardShortcutsOverlay onClose={() => {}} canSwitchShowAs hasChildrenMode />)
    expect(screen.getByText('Switch Show as (Cards, Children)')).toBeInTheDocument()
    r2.unmount()
    const r3 = render(<KeyboardShortcutsOverlay onClose={() => {}} canSwitchShowAs hasMatrix />)
    expect(screen.getByText('Switch Show as (Cards, Matrix)')).toBeInTheDocument()
    r3.unmount()
    // A fresh board offers neither: M does nothing, so no row.
    const r4 = render(<KeyboardShortcutsOverlay onClose={() => {}} canSwitchShowAs />)
    expect(screen.queryByText(/Switch Show as/)).toBeNull()
    r4.unmount()
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.queryByText(/Switch Show as/)).toBeNull()
  })
})
