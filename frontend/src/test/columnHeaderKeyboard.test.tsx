import axe from 'axe-core'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, fireEvent, act, cleanup, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { updateColumn } from '../api/boards'
import ColumnHeader from '../components/Board/ColumnHeader'
import { EscapeLowerHandlers } from './escapeSelectionProbe'
import type { Column } from '../types'

vi.mock('../api/boards', () => ({ updateColumn: vi.fn() }))

const column: Column = {
  id: 10, uid: 'coluid000001', name: 'Backlog', position: 0, color: '#3B82F6',
  wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null,
}

function renderHeader(over: Partial<React.ComponentProps<typeof ColumnHeader>> = {}) {
  const props = {
    column, cards: [], boardId: 1, isAdmin: true,
    onColumnUpdated: vi.fn(), onRequestDelete: vi.fn(),
    collapsed: false, onToggleCollapse: vi.fn(),
    ...over,
  }
  render(<ColumnHeader {...props} />)
  return props
}

// #1376 — S1082: click handlers on non-interactive elements need keyboard parity
describe('ColumnHeader — keyboard (#1376)', () => {
  it('admin column name is a button; Enter and Space start inline rename', async () => {
    const user = userEvent.setup()
    renderHeader()
    const nameBtn = screen.getByRole('button', { name: 'Backlog' })
    nameBtn.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByDisplayValue('Backlog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    screen.getByRole('button', { name: 'Backlog' }).focus()
    await user.keyboard(' ')
    expect(screen.getByDisplayValue('Backlog')).toBeInTheDocument()
  })

  it('non-admin column name is plain text, not a button', () => {
    renderHeader({ isAdmin: false })
    expect(screen.queryByRole('button', { name: 'Backlog' })).not.toBeInTheDocument()
    expect(screen.getByText('Backlog')).toBeInTheDocument()
  })

  it('collapsed header expands on Enter/Space but not when the drag-handle dot is clicked', async () => {
    const user = userEvent.setup()
    const props = renderHeader({ collapsed: true })
    const header = screen.getByTitle('Expand "Backlog"')
    header.focus()
    await user.keyboard('{Enter}')
    await user.keyboard(' ')
    expect(props.onToggleCollapse).toHaveBeenCalledTimes(2)
    await user.click(document.querySelector('[data-column-drag-handle]') as HTMLElement)
    expect(props.onToggleCollapse).toHaveBeenCalledTimes(2)
  })

  // #2839 — the strip must not be a role="button" holding the dnd-kit handle (axe nested-interactive).
  it('collapsed admin strip passes the axe nested-interactive rule (#2839)', async () => {
    const { container } = render(<ColumnHeader column={column} cards={[]} boardId={1} isAdmin onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed onToggleCollapse={vi.fn()} />)
    const r = await axe.run(container, { runOnly: ['nested-interactive'] })
    expect(r.violations.map((v) => v.id)).toEqual([])
  })

  it('collapsed strip has no widget role: the Expand button and the drag handle are siblings', () => {
    renderHeader({ collapsed: true })
    const expand = screen.getByRole('button', { name: 'Expand Backlog' })
    const handle = document.querySelector('[data-column-drag-handle]') as HTMLElement
    expect(expand.tagName).toBe('BUTTON')
    expect(expand.contains(handle)).toBe(false)
    // #3379: a drag-only dot is not a keyboard control.
    expect(handle).not.toHaveAttribute('role')
    expect(handle).not.toHaveAttribute('tabindex')
    expect(expand.parentElement).not.toHaveAttribute('role')
    expect(expand.parentElement!.querySelectorAll('[role="button"] [tabindex], button [tabindex], [role="button"] button, [role="button"] a').length).toBe(0)
  })

  // #2839 — only an admin's dot is interactive, so only it sits above the stretched Expand button.
  it('collapsed strip: a non-admin dot is not lifted above the Expand button, an admin dot is', () => {
    const { unmount } = render(<ColumnHeader column={column} cards={[]} boardId={1} isAdmin={false} onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed onToggleCollapse={vi.fn()} />)
    expect((document.querySelector('[data-column-drag-handle]') as HTMLElement).className).not.toContain('z-[1]')
    unmount()
    render(<ColumnHeader column={column} cards={[]} boardId={1} isAdmin onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed onToggleCollapse={vi.fn()} />)
    const cls = (document.querySelector('[data-column-drag-handle]') as HTMLElement).className
    expect(cls).toContain('z-[1]')
  })

  it('Space/Enter on the focused drag-handle dot does not expand a collapsed column', async () => {
    const user = userEvent.setup()
    const props = renderHeader({ collapsed: true })
    const dot = document.querySelector('[data-column-drag-handle]') as HTMLElement
    dot.tabIndex = 0
    dot.focus()
    await user.keyboard(' ')
    await user.keyboard('{Enter}')
    expect(props.onToggleCollapse).not.toHaveBeenCalled()
  })
})

// #1775 — the Edit settings modal opens from a kebab item that unmounts with its menu
describe('ColumnHeader — focus return from the kebab (#1775)', () => {
  it('Edit settings: Tab stays in the modal and Escape returns focus to the column kebab', async () => {
    const user = userEvent.setup()
    renderHeader()
    const kebab = screen.getByRole('button', { name: 'Actions for column "Backlog"' })
    await user.click(kebab)
    await user.click(screen.getByRole('menuitem', { name: 'Column settings…' }))
    const dialog = await screen.findByRole('dialog', { name: /Column settings/i })
    await user.tab()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(kebab).toHaveFocus()
  })
})

describe('ColumnHeader — Escape in the rename input (#1860)', () => {
  it('cancels the rename without reaching the selection-clear handler', async () => {
    const user = userEvent.setup()
    const onLower = vi.fn()
    render(<><EscapeLowerHandlers onLower={onLower} /><ColumnHeader column={column} cards={[]} boardId={1} isAdmin onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed={false} onToggleCollapse={vi.fn()} /></>)
    await user.click(screen.getByRole('button', { name: 'Backlog' }))
    await user.type(screen.getByDisplayValue('Backlog'), 'x{Escape}')
    expect(screen.queryByDisplayValue('Backlogx')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Backlog' })).toBeInTheDocument()
    expect(onLower).not.toHaveBeenCalled()
    // Focus is back on the name, so its tooltip shows and takes the next Escape (#3155).
    await user.keyboard('{Escape}')
    expect(onLower).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onLower).toHaveBeenCalled()
  })
})

// #1738 — the collapsed abbreviation identified a collapsed column as a vertical label. #2926 put the
// strip in the fixed 36px header row (a ~27px content box), where a vertical label cannot fit, so the
// name and its abbreviation move to the Expand button's tooltip and accessible name, and the strip
// draws ONE line: dot, count, at most one status glyph. A clipped count was the #2926 round-2 BLOCKER.
describe('ColumnHeader — collapsed strip fits the compact header row (#1738, #2926)', () => {
  it('draws the dot, count and glyph on one centered line, with no vertical label and no column padding', () => {
    renderHeader({ collapsed: true, abbreviation: 'BKL' })
    const strip = screen.getByTestId('collapsed-column-header')
    expect(strip.className).toMatch(/\bflex\b/)
    expect(strip.className).toContain('items-center')
    expect(strip.className).not.toMatch(/\bflex-col\b|\bpy-\d/)
    expect(strip.querySelector('[style*="vertical-rl"]')).toBeNull()
    expect(screen.queryByText('BKL')).not.toBeInTheDocument()
    expect(screen.queryByText('▶')).not.toBeInTheDocument()
    const count = screen.getByTestId('collapsed-column-count')
    expect(count).toHaveClass('text-xs')
    expect(count.className).not.toMatch(/text-\[\d+px\]/)
  })
  it('keeps the name and abbreviation in the Expand tooltip and the name in the accessible name', () => {
    renderHeader({ collapsed: true, abbreviation: 'BKL' })
    const expand = screen.getByRole('button', { name: 'Expand Backlog' })
    expect(expand).toHaveAttribute('title', 'Expand "Backlog" (BKL)')
  })
})

describe('ColumnHeader — focus returns to the rename opener (#2087)', () => {
  it('Escape returns focus to the name button', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.click(screen.getByRole('button', { name: 'Backlog' }))
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'Backlog' })).toHaveFocus()
  })
  it('Enter commit returns focus to the name button', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.click(screen.getByRole('button', { name: 'Backlog' }))
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: 'Backlog' })).toHaveFocus()
  })
  it('a changed-name Enter commit saves via updateColumn and returns focus', async () => {
    const user = userEvent.setup()
    const updated = { ...column, name: 'Backlog2' }
    vi.mocked(updateColumn).mockResolvedValue(updated)
    const onColumnUpdated = vi.fn()
    renderHeader({ onColumnUpdated })
    await user.click(screen.getByRole('button', { name: 'Backlog' }))
    await user.type(screen.getByDisplayValue('Backlog'), '2{Enter}')
    await waitFor(() => expect(onColumnUpdated).toHaveBeenCalledWith(updated))
    expect(updateColumn).toHaveBeenCalledWith(1, column.id, { name: 'Backlog2' })
    expect(screen.getByRole('button', { name: 'Backlog' })).toHaveFocus()
  })
  it('a blur commit does not pull focus back', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.click(screen.getByRole('button', { name: 'Backlog' }))
    await user.click(document.body)
    expect(screen.getByRole('button', { name: 'Backlog' })).not.toHaveFocus()
  })
})

// #2343 — the admin kebab is hover-revealed; a touch device has no hover, so it must show at rest
describe('ColumnHeader — kebab touch reveal (#2343)', () => {
  it('the kebab wrapper carries hover, focus-within and no-hover reveals', () => {
    renderHeader()
    const wrapper = screen.getByRole('button', { name: 'Actions for column "Backlog"' }).parentElement as HTMLElement
    const cls = wrapper.closest('[class*="opacity-0"]')?.className ?? ''
    expect(cls).toContain('opacity-0')
    expect(cls).toContain('group-hover/col:opacity-100')
    expect(cls).toContain('focus-within:opacity-100')
    expect(cls).toContain('[@media(hover:none)]:opacity-100')
    expect(cls).toContain('absolute') // out of the flex row: hover reflows nothing (#2450)
    expect(cls).toContain('w-7') // fixed width, opacity-only reveal
    expect(cls).not.toMatch(/(^|\s)w-0(\s|$)|group-hover\/col:w-/)
    expect(cls).toContain('has-[[aria-expanded=true]]:opacity-100') // stays while its portal menu is open
  })
})

// #2389 — the collapse chevron is hidden at rest like the reference, but stays reachable
describe('ColumnHeader — collapse chevron reveal and name truncation (#2389)', () => {
  it('the chevron is opacity-hidden at rest, not display:none, and revealed by hover, focus and no-hover', () => {
    renderHeader()
    const chevron = screen.getByRole('button', { name: 'Collapse column Backlog' })
    const cls = chevron.className
    expect(cls).toContain('opacity-0')
    expect(cls).toContain('group-hover/col:opacity-100')
    expect(cls).toContain('focus:opacity-100')
    expect(cls).toContain('group-focus-within/col:opacity-100') // focus anywhere in the header (#2450)
    expect(cls).toContain('[@media(hover:none)]:opacity-100')
    expect(cls).not.toMatch(/\bhidden\b|invisible/)
    expect(cls).toContain('absolute') // out of the flex row: reserves no width (#2450)
  })

  it('#2926 — the stats sit on the name line and never shrink; the name gives way', () => {
    renderHeader()
    const stats = screen.getByTestId('column-stats')
    expect(stats.className).toContain('shrink-0')
    expect(stats.parentElement).toBe(screen.getByTestId('column-header-line'))
    expect(screen.getByTestId('column-header-line').className).toContain('h-5')
    expect(screen.getByRole('button', { name: 'Backlog' }).className).toContain('flex-1')
  })

  it('Tab reaches the chevron and Enter collapses', async () => {
    const user = userEvent.setup()
    const props = renderHeader()
    const chevron = screen.getByRole('button', { name: 'Collapse column Backlog' })
    chevron.focus()
    expect(chevron).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(props.onToggleCollapse).toHaveBeenCalledTimes(1)
  })

  it('the name stays on one line and never breaks mid-word; the full name is the accessible name, with no native title beside the tooltip (#2939)', () => {
    const long = { ...column, name: 'Prospecting and qualification' }
    renderHeader({ column: long })
    const nameBtn = screen.getByRole('button', { name: 'Prospecting and qualification' })
    expect(nameBtn.className).toContain('truncate')
    expect(nameBtn.className).not.toContain('break-words')
    expect(nameBtn).not.toHaveAttribute('title')
  })

  it('#2926 — focus shows the full name and stats in a tooltip (replacing the #2646 wrap); the line never wraps', async () => {
    const user = userEvent.setup()
    renderHeader({ column: { ...column, name: 'Prospecting and qualification' } })
    const nameBtn = screen.getByRole('button', { name: 'Prospecting and qualification' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    act(() => nameBtn.focus())
    expect(nameBtn.className).toContain('truncate')
    expect(nameBtn.className).not.toContain('whitespace-normal')
    const tip = screen.getByRole('tooltip')
    expect(tip).toHaveTextContent('Prospecting and qualification')
    expect(nameBtn).toHaveAttribute('aria-describedby', tip.id)
    await user.tab()
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('#2278 — the header tooltip is gone once the column menu opens Column settings', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.hover(screen.getByTestId('column-header-line'))
    expect(screen.getByTestId('column-header-tooltip')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Actions for column "Backlog"/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Column settings…' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('column-header-tooltip')).not.toBeInTheDocument()
  })

  it('a touch press on the header tooltip closes it, a mouse press does not (#3452)', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.hover(screen.getByTestId('column-header-line'))
    const tip = screen.getByTestId('column-header-tooltip')
    fireEvent.pointerDown(tip, { pointerType: 'mouse' })
    expect(tip).toBeInTheDocument()
    fireEvent.pointerDown(tip, { pointerType: 'touch' })
    expect(screen.queryByTestId('column-header-tooltip')).not.toBeInTheDocument()
  })

  it('#2939 — the admin tooltip ends with the "Click to rename" cue its dropped title gave; a non-admin\'s has none', () => {
    renderHeader()
    act(() => screen.getByRole('button', { name: 'Backlog' }).focus())
    const tip = screen.getByTestId('column-header-tooltip')
    expect(tip.lastElementChild).toHaveTextContent('Click to rename')
    cleanup()
    renderHeader({ isAdmin: false })
    act(() => screen.getByText('Backlog').focus())
    expect(screen.getByTestId('column-header-tooltip')).toHaveTextContent('Backlog')
    expect(screen.getByTestId('column-header-tooltip')).not.toHaveTextContent(/rename/i)
  })

  it('#3452 — the pointer can cross onto the header tooltip, which closes once it has left both', () => {
    vi.useFakeTimers()
    try {
      renderHeader()
      const line = screen.getByTestId('column-header-line')
      fireEvent.mouseEnter(line)
      const tip = screen.getByTestId('column-header-tooltip')
      expect(tip.className).not.toContain('pointer-events-none')
      fireEvent.mouseLeave(line)
      act(() => { vi.advanceTimersByTime(99) })
      // The box is a child of the line, so arriving on it re-enters the line.
      fireEvent.mouseEnter(line)
      act(() => { vi.advanceTimersByTime(500) })
      fireEvent.click(tip)
      fireEvent.doubleClick(tip)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      fireEvent.mouseLeave(line)
      act(() => { vi.advanceTimersByTime(100) })
      expect(screen.queryByTestId('column-header-tooltip')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('#3260 — the tooltip explains sub-columns and checks, before the rename cue, only while the header draws them', () => {
    const split = {
      ...column,
      sub_columns: [{ id: 1, uid: 'a', position: 0, name: 'Doing' }, { id: 2, uid: 'b', position: 1, name: 'Ready' }],
      tracks: [{ id: 1, field_id: 4, field_uid: 'f', name: 'Legal', position: 0 }],
    }
    const lines = () => {
      act(() => screen.getByRole('button', { name: 'Backlog' }).focus())
      return Array.from(screen.getByTestId('column-header-tooltip').children).map((p) => p.textContent)
    }
    renderHeader({ column: split, showSubColumns: true })
    expect(lines().slice(-3)).toEqual(['Click to rename', expect.stringMatching(/^Sub-columns are steps/), expect.stringMatching(/^Checks are things/)])
    cleanup()
    renderHeader({ column: split, showSubColumns: false })
    expect(lines().some((l) => l?.startsWith('Sub-columns are'))).toBe(false)
    cleanup()
    renderHeader()
    expect(lines().some((l) => /^(Sub-columns|Checks) are/.test(l ?? ''))).toBe(false)
  })

  it('#3155 — Escape dismisses the name tooltip and reaches no lower handler', () => {
    const onLower = vi.fn()
    render(<EscapeLowerHandlers onLower={onLower} />)
    renderHeader()
    act(() => screen.getByRole('button', { name: 'Backlog' }).focus())
    expect(screen.getByTestId('column-header-tooltip')).toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByTestId('column-header-tooltip')).not.toBeInTheDocument()
    expect(onLower).not.toHaveBeenCalled()
  })

  it('#2926 — hovering the line shows the tooltip', async () => {
    renderHeader()
    fireEvent.mouseEnter(screen.getByTestId('column-header-line'))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Backlog')
    fireEvent.mouseLeave(screen.getByTestId('column-header-line'))
    // #3452: it closes after the hover grace, not at once.
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument())
  })

  it('a non-admin name is focusable and a tap toggles the full name (#2646)', async () => {
    const user = userEvent.setup()
    renderHeader({ isAdmin: false })
    const name = screen.getByText('Backlog')
    expect(name).toHaveAttribute('tabindex', '0')
    await user.click(name)
    expect(name.className).toContain('truncate')
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    await user.tab()
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  // jsdom evaluates no media query, so the geometry (44x44, never over the column separator) is proven in
  // e2e/column-header-touch-target-2713.spec.ts. This only pins the shape: a real box, no escaping pseudo-element.
  it('the chevron is a 44px box under a coarse pointer, with no pseudo-element hit area (#2646, #2713)', () => {
    renderHeader()
    const chevron = screen.getByRole('button', { name: 'Collapse column Backlog' })
    expect(chevron.className).toContain('[@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11')
    expect(chevron.className).not.toContain('before:')
  })

  it('a non-admin name truncates too; the tooltip, not a native title, carries the full name (#2939)', () => {
    renderHeader({ isAdmin: false })
    const name = screen.getByText('Backlog')
    expect(name.className).toContain('truncate')
    expect(name).not.toHaveAttribute('title')
    expect(name).toHaveAttribute('tabindex', '0')
  })
})

describe('ColumnHeader — split stage (#2278)', () => {
  const stage = { ...column, sub_columns: [{ id: 1, uid: 'sub1', position: 0, name: 'Doing' }, { id: 2, uid: 'sub2', position: 1, name: 'Ready' }] } as Column
  const card = (id: number, gates_passed: number) => ({ id, column: 10, gates_passed }) as unknown as React.ComponentProps<typeof ColumnHeader>['cards'][number]

  it('prints a count line per sub-column, the last one as waiting', () => {
    renderHeader({ column: stage, cards: [card(1, 0), card(2, 1), card(3, 1)] })
    expect(screen.getByText('Doing: 1 working')).toBeInTheDocument()
    expect(screen.getByText('Ready: 2 waiting')).toBeInTheDocument()
  })

  it('lays the counts out as a dashed-divided grid: name above count, bare working count, "N waiting" last (#2531)', () => {
    renderHeader({ column: stage, cards: [card(1, 0), card(2, 1), card(3, 1)] })
    const cells = screen.getAllByTestId('column-sub-count')
    expect(cells).toHaveLength(2)
    const row = screen.getByTestId('column-sub-counts')
    expect(row.className).toContain('grid')
    expect(row.className).not.toContain('divide-x')
    expect(row.style.gridTemplateColumns).toBe('repeat(2, minmax(0, 1fr))')
    expect(cells[0].className).not.toContain('border-l')
    expect(cells[1].className).toContain('border-dashed')
    expect(cells[1].className).toContain('border-line-boundary')
    const first = cells[0].querySelectorAll('[aria-hidden="true"]')
    expect(first[0]).toHaveTextContent('Doing')
    expect(first[0].className).toContain('font-semibold')
    // #2926: one line; a long name truncates with the full name in the cell's title and the sr sentence.
    expect(first[0].className).toContain('truncate')
    expect(cells[0]).toHaveAttribute('title', 'Doing')
    expect(row.className).toContain('h-4')
    expect(first[1].textContent).toBe('1')
    const last = cells[1].querySelectorAll('[aria-hidden="true"]')
    expect(last[1].textContent).toBe('2 waiting')
    expect(cells[1]).toHaveTextContent('Ready: 2 waiting')
  })

  it('renders no sub-column row or sentence with Show sub-columns off (#2531)', () => {
    renderHeader({ column: stage, cards: [card(1, 0), card(2, 1)], showSubColumns: false })
    expect(screen.queryByTestId('column-sub-counts')).not.toBeInTheDocument()
    expect(screen.queryByText('Doing: 1 working')).not.toBeInTheDocument()
  })

  it('renders no sub-column summary on an unsplit column (#2386)', () => {
    renderHeader({ column, cards: [card(1, 0)] })
    expect(screen.queryByTestId('column-sub-counts')).not.toBeInTheDocument()
  })

  it('offers Stage only as a section of Column settings… for a board admin, not as its own menu item (#3115)', async () => {
    const user = userEvent.setup()
    renderHeader({ column: stage })
    const trigger = document.querySelector<HTMLElement>('[aria-haspopup="menu"], [aria-haspopup="true"]')!
    await user.click(trigger)
    expect(await screen.findByRole('menuitem', { name: 'Column settings…' })).toBeInTheDocument()
    expect(screen.queryByText('Stage settings…')).not.toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'Column settings…' }))
    expect(screen.getByRole('tab', { name: /^Sub-columns & checks/ })).toBeInTheDocument()
  })

  it('opens the Stage section from Column settings… (#2278, #3115)', async () => {
    const user = userEvent.setup()
    const lanes = [{ id: 3, name: 'APAC', not_applicable_field_ids: [] }] as unknown as React.ComponentProps<typeof ColumnHeader>['swimlanes']
    const defs = [{ id: 41, name: 'Technical', is_dimension: true }] as unknown as React.ComponentProps<typeof ColumnHeader>['customFieldDefinitions']
    renderHeader({ column: stage, swimlanes: lanes, customFieldDefinitions: defs })
    const trigger = document.querySelector<HTMLElement>('[aria-haspopup="menu"], [aria-haspopup="true"]')!
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitem', { name: 'Column settings…' }))
    expect(screen.queryByTestId('stage-settings-panel')).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /^Sub-columns & checks/ }))
    expect(await screen.findByTestId('stage-settings-panel')).toBeInTheDocument()
  })

  it('renders no Stage settings… path for a non-admin: the menu holds Column details only (#2913)', () => {
    renderHeader({ column: stage, isAdmin: false })
    fireEvent.click(screen.getByRole('button', { name: /^Actions for column/ }))
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Column details'])
    expect(screen.queryByText('Stage settings…')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Column details' }))
    expect(screen.getByRole('dialog', { name: 'Column details' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'Column details' })).not.toBeInTheDocument()
  })
})

// Sonar S1082 on the multi-lane add-card wrapper: the keyboard path belongs to the menu trigger.
describe('ColumnHeader — multi-lane add-card keyboard (S1082)', () => {
  const lanes = [
    { id: 1, name: 'Lane A', color: '#111111', collapsed: false },
    { id: 2, name: 'Lane B', color: '#222222', collapsed: false },
  ]

  it('Enter and Space on the trigger open the lane menu without starting a rename', async () => {
    const user = userEvent.setup()
    const onAddCard = vi.fn()
    renderHeader({ onAddCard, addCardLanes: lanes })
    const trigger = screen.getByTestId('column-add-card')
    trigger.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('menu', { name: 'Add card to which swimlane?' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    trigger.focus()
    await user.keyboard(' ')
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    await user.click(screen.getByRole('menuitem', { name: /Lane B/ }))
    expect(onAddCard).toHaveBeenCalledWith(2)
  })

  it('double-clicking the trigger does not open the stage settings the header double-click opens', async () => {
    const user = userEvent.setup()
    renderHeader({ onAddCard: vi.fn(), addCardLanes: lanes })
    const trigger = screen.getByTestId('column-add-card')
    await user.dblClick(trigger)
    expect(screen.queryByRole('dialog', { name: /Column settings/i })).toBeNull()
    // Control: a double-click on the header itself opens settings in this same setup.
    await user.dblClick(trigger.closest('div[class*="group/col"]')!)
    expect(await screen.findByRole('dialog', { name: /Column settings/i })).toBeInTheDocument()
  })
})

// #972 — the collapsed strip surfaces the at-limit state when the board opts in.
describe('ColumnHeader — collapsed at-limit cue (#972)', () => {
  const limited = { ...column, wip_limit: 2 }
  const cardsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1, weight: 1 })) as never
  it('shows the calm cue and title at the limit when show_wip_at_limit is on', () => {
    renderHeader({ collapsed: true, column: limited, cards: cardsOf(2), showWipAtLimit: true })
    expect(screen.getByTestId('collapsed-at-limit-glyph')).toHaveTextContent('=')
    expect(screen.getByTestId('collapsed-column-count')).toHaveClass('text-fg')
    expect(screen.getByRole('button', { name: 'Expand Backlog, at WIP limit (2/2)' })).toHaveAttribute('title', 'Expand "Backlog" · At WIP limit (2/2)')
    expect(document.querySelector('[data-status-icon="warning"]')).toBeNull()
  })
  it('shows nothing extra when the setting is off, under the limit, or without a limit', () => {
    const { unmount } = render(<ColumnHeader column={limited} cards={cardsOf(2)} boardId={1} isAdmin onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed onToggleCollapse={vi.fn()} />)
    expect(screen.queryByTestId('collapsed-at-limit-glyph')).not.toBeInTheDocument()
    unmount()
    renderHeader({ collapsed: true, column: limited, cards: cardsOf(1), showWipAtLimit: true })
    expect(screen.queryByTestId('collapsed-at-limit-glyph')).not.toBeInTheDocument()
  })
  it('keeps the warning treatment, not the calm cue, when over the limit', () => {
    renderHeader({ collapsed: true, column: limited, cards: cardsOf(3), showWipAtLimit: true })
    expect(screen.queryByTestId('collapsed-at-limit-glyph')).not.toBeInTheDocument()
    expect(document.querySelector('[data-status-icon="warning"]')).not.toBeNull()
  })
  it('puts the state in the accessible name: at, over WIP, over weight, and plain when off or absent', () => {
    const name = (over: Parameters<typeof renderHeader>[0]) => {
      const { unmount } = render(<ColumnHeader column={column} cards={[]} boardId={1} isAdmin onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed onToggleCollapse={vi.fn()} {...(over as object)} />)
      const label = screen.getByRole('button', { name: /^Expand/ }).getAttribute('aria-label')
      unmount()
      return label
    }
    expect(name({ column: limited, cards: cardsOf(2), showWipAtLimit: true })).toBe('Expand Backlog, at WIP limit (2/2)')
    expect(name({ column: limited, cards: cardsOf(3), showWipAtLimit: true })).toBe('Expand Backlog, over WIP limit (3/2)')
    expect(name({ column: limited, cards: cardsOf(3) })).toBe('Expand Backlog, over WIP limit (3/2)')
    expect(name({ column: { ...column, weight_limit: 1 }, cards: cardsOf(2) })).toBe('Expand Backlog, over weight limit (2/1)')
    expect(name({ column: limited, cards: cardsOf(2) })).toBe('Expand Backlog')
    expect(name({ column: limited, cards: cardsOf(1), showWipAtLimit: true })).toBe('Expand Backlog')
  })
})

describe('ColumnHeader entry requirements menu item (#1923)', () => {
  it('has no "Entry requirements…" item; Column settings › Entering links to Board settings › Rules for this column (#3115)', async () => {
    const onOpen = vi.fn()
    renderHeader({ isAdmin: true, onOpenEntryRequirements: onOpen })
    fireEvent.click(screen.getByRole('button', { name: /^Actions for column/ }))
    expect(screen.queryByRole('menuitem', { name: 'Entry requirements…' })).toBeNull()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Column settings…' }))
    fireEvent.click(screen.getByRole('tab', { name: /^Entering this column/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit in Board settings › Rules' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen).toHaveBeenCalledWith(column.id)
    expect(screen.queryByRole('dialog', { name: 'Column settings' })).toBeNull()
  })

  it('shows no Board settings link when not wired (non-admin or demo)', async () => {
    renderHeader({ isAdmin: true })
    fireEvent.click(screen.getByRole('button', { name: /^Actions for column/ }))
    expect(screen.queryByRole('menuitem', { name: 'Entry requirements…' })).toBeNull()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Column settings…' }))
    fireEvent.click(screen.getByRole('tab', { name: /^Entering this column/ }))
    expect(screen.queryByRole('button', { name: 'Edit in Board settings › Rules' })).toBeNull()
  })
})

describe('ColumnHeader name wrap state on the admin rename path (#2646)', () => {
  it('a rename that ends by input blur leaves the name truncated, not stuck in the focused/wrapped state', async () => {
    vi.mocked(updateColumn).mockResolvedValue({ ...column, name: 'Backlog' })
    const user = userEvent.setup()
    renderHeader()
    const nameBtn = screen.getByRole('button', { name: /^Backlog/ })
    act(() => nameBtn.focus())
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    await user.keyboard('{Enter}')
    const input = screen.getByDisplayValue('Backlog')
    // The button unmounted while focused, so its onBlur never fired; the input's blur commits.
    fireEvent.blur(input)
    await waitFor(() => expect(screen.queryByDisplayValue('Backlog')).toBeNull())
    const after = screen.getByRole('button', { name: /^Backlog/ })
    expect(after.className).toContain('truncate')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })
})

describe('ColumnHeader kebab reveal (#2926 ux-review)', () => {
  it('anchors the admin kebab after the name, outside the stats, so revealing it never covers them', () => {
    renderHeader({ isAdmin: true })
    const reveal = screen.getByTestId('column-kebab-reveal')
    const stats = screen.getByTestId('column-stats')
    expect(reveal.contains(stats)).toBe(false)
    // The zero-width anchor sits between the name and the stats.
    expect(reveal.parentElement!.nextElementSibling).toBe(stats)
    expect(reveal.className).toContain('right-0')
  })
})

// #3379 — keyboard path to reorder columns
describe('ColumnHeader — move column left/right (#3379)', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'Actions for column "Backlog"' }))

  it('reports the direction from the menu and offers nothing past an end', async () => {
    const user = userEvent.setup()
    const onMoveColumn = vi.fn()
    renderHeader({ onMoveColumn, canMoveRight: true, columnIndex: 0 })
    await open(user)
    expect(screen.queryByRole('menuitem', { name: 'Move column left' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'Move column right' }))
    expect(onMoveColumn).toHaveBeenCalledWith(column.id, 1)
  })

  it('returns focus to the column menu once the column has moved', async () => {
    const user = userEvent.setup()
    const onMoveColumn = vi.fn()
    const base = { column, cards: [], boardId: 1, isAdmin: true, onColumnUpdated: vi.fn(), onRequestDelete: vi.fn(), collapsed: false, onToggleCollapse: vi.fn(), onMoveColumn, canMoveLeft: true }
    const { rerender } = render(<ColumnHeader {...base} columnIndex={1} />)
    await open(user)
    await user.click(screen.getByRole('menuitem', { name: 'Move column left' }))
    expect(onMoveColumn).toHaveBeenCalledWith(column.id, -1)
    ;(document.activeElement as HTMLElement).blur()
    rerender(<ColumnHeader {...base} columnIndex={0} />)
    expect(screen.getByRole('button', { name: 'Actions for column "Backlog"' })).toHaveFocus()
  })

  // #3448: a refused move rolls the column back (a second index change); focus must come back after that one too.
  it('returns focus to the column menu again when a refused move rolls back', async () => {
    const user = userEvent.setup()
    const onMoveColumn = vi.fn()
    const base = { column, cards: [], boardId: 1, isAdmin: true, onColumnUpdated: vi.fn(), onRequestDelete: vi.fn(), collapsed: false, onToggleCollapse: vi.fn(), onMoveColumn, canMoveLeft: true }
    const { rerender } = render(<ColumnHeader {...base} columnIndex={1} />)
    await open(user)
    await user.click(screen.getByRole('menuitem', { name: 'Move column left' }))
    ;(document.activeElement as HTMLElement).blur()
    rerender(<ColumnHeader {...base} columnIndex={0} />)
    const kebab = screen.getByRole('button', { name: 'Actions for column "Backlog"' })
    expect(kebab).toHaveFocus()
    ;(document.activeElement as HTMLElement).blur()
    rerender(<ColumnHeader {...base} columnIndex={1} />)
    expect(kebab).toHaveFocus()
  })

  // #3448: the armed refocus only restores dropped focus; focus the user moved elsewhere is not stolen.
  it('does not steal focus the user moved elsewhere before a reorder lands', async () => {
    const user = userEvent.setup()
    const onMoveColumn = vi.fn()
    const base = { column, cards: [], boardId: 1, isAdmin: true, onColumnUpdated: vi.fn(), onRequestDelete: vi.fn(), collapsed: false, onToggleCollapse: vi.fn(), onMoveColumn, canMoveLeft: true }
    const { rerender } = render(<><button type="button">Elsewhere</button><ColumnHeader {...base} columnIndex={1} /></>)
    await open(user)
    await user.click(screen.getByRole('menuitem', { name: 'Move column left' }))
    const other = screen.getByRole('button', { name: 'Elsewhere' })
    other.focus()
    rerender(<><button type="button">Elsewhere</button><ColumnHeader {...base} columnIndex={0} /></>)
    expect(other).toHaveFocus()
  })

  // #3448: a refusal slower than any fixed window still restores focus, because the refocus stays armed until it settles.
  it('returns focus to the column menu after a slow refused move settles', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({ delay: null, advanceTimers: vi.advanceTimersByTime })
      let settle: (ok: boolean) => void = () => {}
      const onMoveColumn = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve }))
      const base = { column, cards: [], boardId: 1, isAdmin: true, onColumnUpdated: vi.fn(), onRequestDelete: vi.fn(), collapsed: false, onToggleCollapse: vi.fn(), onMoveColumn, canMoveLeft: true }
      const { rerender } = render(<ColumnHeader {...base} columnIndex={1} />)
      await open(user)
      await user.click(screen.getByRole('menuitem', { name: 'Move column left' }))
      await act(async () => { vi.advanceTimersByTime(10_000) })
      ;(document.activeElement as HTMLElement).blur()
      rerender(<ColumnHeader {...base} columnIndex={0} />)
      const kebab = screen.getByRole('button', { name: 'Actions for column "Backlog"' })
      expect(kebab).toHaveFocus()
      ;(document.activeElement as HTMLElement).blur()
      await act(async () => { settle(false) })
      ;(document.activeElement as HTMLElement).blur()
      rerender(<ColumnHeader {...base} columnIndex={1} />)
      expect(kebab).toHaveFocus()
    } finally { vi.useRealTimers() }
  })

  it('the drag dot is not in the accessibility tree as a button', () => {
    renderHeader()
    expect(screen.queryByTitle('Drag to reorder')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.queryByTitle('Drag to reorder')).not.toHaveAttribute('tabindex')
  })
})

// #3025 — keyboard path to insert a column next to this one
describe('ColumnHeader — add column left/right (#3025)', () => {
  it('kebab offers Add column left/right and reports the insert positions', async () => {
    const user = userEvent.setup()
    const onAddColumnAt = vi.fn()
    renderHeader({ onAddColumnAt, columnIndex: 2 })
    await user.click(screen.getByRole('button', { name: 'Actions for column "Backlog"' }))
    await user.click(screen.getByRole('menuitem', { name: 'Insert column left' }))
    expect(onAddColumnAt).toHaveBeenLastCalledWith(2)
    await user.click(screen.getByRole('button', { name: 'Actions for column "Backlog"' }))
    await user.click(screen.getByRole('menuitem', { name: 'Insert column right' }))
    expect(onAddColumnAt).toHaveBeenLastCalledWith(3)
  })

  it('omits both items when the column index is absent, rather than inserting at a guessed position', async () => {
    const user = userEvent.setup()
    renderHeader({ onAddColumnAt: vi.fn() })
    await user.click(screen.getByRole('button', { name: 'Actions for column "Backlog"' }))
    expect(screen.queryByRole('menuitem', { name: /Add column/ })).not.toBeInTheDocument()
  })

  it('omits both items when the prop is absent', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.click(screen.getByRole('button', { name: 'Actions for column "Backlog"' }))
    expect(screen.queryByRole('menuitem', { name: /Add column/ })).not.toBeInTheDocument()
  })
})

// #3201 — the first-meet tip is the next Tab stop after the column name, and Escape returns focus to the name.
describe('ColumnHeader — first-meet tip order (#3201)', () => {
  it('sits right after the name in the DOM, before the stats and controls; Escape dismisses and refocuses the name', () => {
    const onDismiss = vi.fn()
    renderHeader({ isAdmin: false, tip: { text: 'Review has steps inside it.', onDismiss } })
    const name = screen.getByTestId('column-name')
    const tipEl = screen.getByTestId('first-meet-tip')
    const stats = screen.getByTestId('column-stats')
    expect(name.compareDocumentPosition(tipEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(tipEl.compareDocumentPosition(stats) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // No focusable element sits between the name and the tip.
    const focusables = Array.from(document.querySelectorAll<HTMLElement>('[tabindex="0"], button, input, a[href]'))
    expect(focusables.indexOf(tipEl)).toBe(focusables.indexOf(name) + 1)
    tipEl.focus()
    fireEvent.keyDown(tipEl, { key: 'Escape' })
    expect(onDismiss).toHaveBeenCalled()
    expect(document.activeElement).toBe(name)
  })
})

describe('ColumnHeader — long name in the column menu heading (#2747)', () => {
  it('wraps the name in the menu heading instead of clipping it', async () => {
    const user = userEvent.setup()
    const long = 'Waiting on legal review '.repeat(8).trim()
    renderHeader({ column: { ...column, name: long } })
    await user.click(screen.getByRole('button', { name: `Actions for column "${long}"` }))
    const heading = within(screen.getByRole('menu')).getByText(long)
    expect(heading).toBeInTheDocument()
    expect(heading).not.toHaveClass('truncate')
    expect(heading).toHaveClass('break-words')
  })
})

describe('ColumnHeader — tooltip emphasis, grouping and fit', () => {
  const split: Column = {
    ...column,
    wip_limit: 1,
    weight_limit: 2,
    sub_columns: [{ id: 1, uid: 'a', position: 0, name: 'Doing' }, { id: 2, uid: 'b', position: 1, name: 'Ready' }],
    tracks: [{ id: 1, field_id: 4, field_uid: 'f', name: 'Legal', position: 0 }],
  }
  const cards = [{ id: 1, weight: 2 }, { id: 2, weight: 3 }] as unknown as React.ComponentProps<typeof ColumnHeader>['cards']
  // Must not be named like the async `open` above: SonarCloud S9115 matches wrappers by name.
  const showTooltip = () => {
    act(() => screen.getByRole('button', { name: 'Backlog' }).focus())
    return screen.getByTestId('column-header-tooltip')
  }
  const line = (tip: HTMLElement, start: string) => Array.from(tip.children).find((p) => p.textContent?.startsWith(start)) as HTMLElement
  const bold = (p: HTMLElement) => Array.from(p.querySelectorAll('span.font-semibold')).map((e) => e.textContent)

  it('bolds the figures and lead terms, weighs the problem states, and keeps every word', () => {
    renderHeader({ column: split, cards, showSubColumns: true })
    const tip = showTooltip()
    expect(Array.from(tip.children).map((p) => p.textContent)).toEqual([
      'Backlog',
      '2 of 1 card (WIP limit 1)',
      'Weight 5 of 2 (total card weight, set per card in card details)',
      'Over WIP limit',
      'Over weight budget',
      'Click to rename',
      'Sub-columns are steps inside this column, from left to right.',
      'Checks are things every card here needs settled. Each one is open, done, or not applicable.',
    ])
    expect(bold(line(tip, '2 of'))).toEqual(['2 of 1 card'])
    expect(bold(line(tip, 'Weight'))).toEqual(['Weight 5 of 2'])
    expect(bold(line(tip, 'Sub-columns'))).toEqual(['Sub-columns'])
    expect(bold(line(tip, 'Checks'))).toEqual(['Checks'])
    for (const state of ['Over WIP limit', 'Over weight budget']) expect(line(tip, state)).toHaveClass('font-semibold', 'text-warning-on-tint')
    expect(line(tip, 'Click to rename')).toHaveClass('text-fg-secondary')
    expect(line(tip, 'Click to rename').querySelector('.font-semibold')).toBeNull()
    // Each sentence of the checks text is a block of its own.
    expect(line(tip, 'Checks').querySelectorAll('span.block')).toHaveLength(2)
  })

  it('draws one separator, above the first explanation, and none without explanations', () => {
    renderHeader({ column: split, cards, showSubColumns: true })
    let tip = showTooltip()
    const ruled = Array.from(tip.children).filter((p) => p.classList.contains('border-t'))
    expect(ruled).toEqual([line(tip, 'Sub-columns')])
    cleanup()
    renderHeader()
    tip = showTooltip()
    expect(tip.querySelector('.border-t')).toBeNull()
  })

  it('moves the box back inside the board scroller at the right edge, and narrows it to fit', () => {
    const rect = (left: number, width: number) => ({ left, right: left + width, width }) as DOMRect
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600)
    const offsetWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(700)
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'tooltip' ? rect(500, 416) : rect(0, 600)
    })
    try {
      render(
        <div data-board-scroll>
          <ColumnHeader column={column} cards={[]} boardId={1} isAdmin onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed={false} onToggleCollapse={vi.fn()} />
        </div>,
      )
      const tip = showTooltip()
      // Visible area 8..592: the 416px box that started at 500 moves 324px left, and is capped at the area's width.
      expect(tip.style.left).toBe('-324px')
      expect(tip.style.maxWidth).toBe('584px')
    } finally {
      clientWidth.mockRestore()
      offsetWidth.mockRestore()
      box.mockRestore()
    }
  })
})
