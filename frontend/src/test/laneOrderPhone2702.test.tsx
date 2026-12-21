import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import type { Swimlane, SwimlaneCustomFieldDefinition } from '../types'
import LaneOrderControl from '../components/Board/LaneOrderControl'
import YourViewIndicator from '../components/Board/YourViewIndicator'
import { EMPTY_FILTER } from '../components/Board/FilterBar'
import { describeBoardView } from '../utils/boardViewDiff'
import { laneSortOptions, newLaneSort, ordinal } from '../utils/laneSort'
import { useLaneSort } from '../hooks/useLaneSort'
import { useEscapeStack } from '../hooks/useEscapeStack'

// #2702 — Lane order as a bottom sheet below sm, with Move up / Move down.

const phone = vi.hoisted(() => ({ value: true }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.value }))

const lane = (id: number, name: string) =>
  ({ id, name, position: id, custom_field_values: [], wip_limit: null, limit_column_ids: null, effective_health_status: null }) as unknown as Swimlane
const initial = [lane(1, 'Alpha'), lane(2, 'Bravo'), lane(3, 'Charlie')]

const region = { id: 8, name: 'Region', field_type: 'text', choices: [], is_admin_only: false } as unknown as SwimlaneCustomFieldDefinition
// #2711 — BoardView passes this line in; the sentence and Reset it replaced are gone.
const yourView = <YourViewIndicator view={describeBoardView({ sort: newLaneSort('f:8'), sortOptions: laneSortOptions([region], [], false), filters: EMPTY_FILTER, quickFilters: [] })!} onClear={() => {}} />
type Extra = { viewLine?: boolean; filterNotice?: boolean; sorted?: boolean; fields?: boolean; onDismissFilter?: () => void }

function Harness({ isAdmin = true, onPersist, viewLine = false, filterNotice = false, sorted = false, fields = false, onDismissFilter }: { isAdmin?: boolean; onPersist?: (ids: number[]) => void } & Extra) {
  const [lanes, setLanes] = useState(initial)
  const [searchParams, setSearchParams] = useSearchParams()
  const state = useLaneSort({ swimlanes: lanes, laneFieldDefs: sorted || fields ? [region] : [], cardFieldDefs: [], isAdmin, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
  const reorder = (ids: number[]) => {
    onPersist?.(ids)
    setLanes(ids.map((id) => lanes.find((l) => l.id === id) ?? initial.find((l) => l.id === id)!))
  }
  return <LaneOrderControl state={state} lanes={lanes} isAdmin={isAdmin} viewLine={viewLine ? yourView : undefined} memberCount={5} onReorderLanes={reorder} onSaveAsBoardOrder={() => {}} filterNotice={filterNotice ? { text: 'Lane Bravo no longer matches your lane filters.', onEdit: () => {}, onDismiss: onDismissFilter ?? (() => {}) } : null} />
}

const setup = (props: Parameters<typeof Harness>[0] = {}) => {
  const user = userEvent.setup()
  render(<MemoryRouter initialEntries={[props.sorted ? '/b/1?view=board&lsort=f:8' : '/b/1?view=board']}><Harness {...props} /></MemoryRouter>)
  return user
}
const trigger = () => screen.getByRole('button', { name: /^Lanes: Board order/ })

describe('Lane order bottom sheet (#2702)', () => {
  it('opens as a modal sheet with a scrim below sm and returns focus on Done, Escape and the scrim', async () => {
    const user = setup()
    await user.click(trigger())
    const dialog = screen.getByRole('dialog', { name: 'Lane order' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAttribute('data-variant', 'sheet')
    expect(dialog.className).toContain('max-[599px]:fixed')
    await user.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger()).toHaveFocus()

    await user.click(trigger())
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger()).toHaveFocus()

    await user.click(trigger())
    await user.click(document.querySelector('[data-lane-order-scrim]') as HTMLElement)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('is a non-modal popover above the phone breakpoint', async () => {
    phone.value = false
    const user = setup()
    await user.click(trigger())
    const dialog = screen.getByRole('dialog', { name: 'Lane order' })
    expect(dialog).not.toHaveAttribute('aria-modal')
    expect(dialog).toHaveAttribute('data-variant', 'popover')
    phone.value = true
  })

  it('offers Reorder lanes to admins only', async () => {
    const user = setup({ isAdmin: false })
    await user.click(trigger())
    expect(screen.queryByRole('button', { name: 'Reorder lanes' })).toBeNull()
  })

  it('moves a lane up and down, keeps focus on the pressed button, outlines the row and announces', async () => {
    const persist = vi.fn()
    const user = setup({ onPersist: persist })
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    expect(screen.getByText('This is the board order. Moving a lane changes it for all 5 members.')).toBeInTheDocument()

    const up = screen.getByRole('button', { name: 'Move Charlie up' })
    await user.click(up)
    expect(persist).toHaveBeenLastCalledWith([1, 3, 2])
    expect(up).toHaveFocus()
    const rows = within(screen.getByRole('list', { name: 'Lanes in board order' })).getAllByRole('listitem')
    expect(rows.map((r) => r.textContent?.replace(/[↑↓]/g, ''))).toEqual(['Alpha', 'Charlie', 'Bravo'])
    expect(rows[1]).toHaveAttribute('data-moved')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Charlie moved up. Now 2nd of 3 lanes.'))

    await user.click(screen.getByRole('button', { name: 'Move Charlie down' }))
    expect(persist).toHaveBeenLastCalledWith([1, 2, 3])
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Charlie moved down. Now 3rd of 3 lanes.'))
  })

  it('disables Move up on the first lane and Move down on the last, with the reason in the description, not the name', async () => {
    const persist = vi.fn()
    const user = setup({ onPersist: persist })
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    const first = screen.getByRole('button', { name: 'Move Alpha up' })
    const last = screen.getByRole('button', { name: 'Move Charlie down' })
    expect(first).toHaveAccessibleDescription('Already first')
    expect(last).toHaveAccessibleDescription('Already last')
    expect(first).toHaveAttribute('aria-disabled', 'true')
    expect(last).toHaveAttribute('aria-disabled', 'true')
    await user.click(first)
    await user.click(last)
    expect(persist).not.toHaveBeenCalled()
  })

  it('undoes the last move, and Back to lane order returns to the sort controls', async () => {
    const persist = vi.fn()
    const user = setup({ onPersist: persist })
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    expect(screen.getByRole('button', { name: 'Undo' })).toHaveAttribute('aria-disabled', 'true')
    await user.click(screen.getByRole('button', { name: 'Move Bravo down' }))
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(persist).toHaveBeenLastCalledWith([1, 2, 3])
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Last move undone.'))
    await user.click(screen.getByRole('button', { name: 'Back to lane order' }))
    expect(screen.getByText('This is the board order. Everyone sees it. Pick a field to sort your own view.')).toBeInTheDocument()
  })

  it('keeps focus on the pressed Move down button after the row is re-inserted (#2702)', async () => {
    const user = setup()
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    await user.click(screen.getByRole('button', { name: 'Move Alpha down' }))
    expect(screen.getByRole('button', { name: 'Move Alpha down' })).toHaveFocus()
    // Down to the edge: the button is now aria-disabled but still takes focus.
    await user.click(screen.getByRole('button', { name: 'Move Alpha down' }))
    const edge = screen.getByRole('button', { name: 'Move Alpha down' })
    expect(edge).toHaveAttribute('aria-disabled', 'true')
    expect(edge).toHaveFocus()
  })

  it('has a 44px Close button in the grab header that returns focus to the Lanes control', async () => {
    const user = setup()
    await user.click(trigger())
    const close = within(screen.getByRole('dialog', { name: 'Lane order' })).getByRole('button', { name: 'Close' })
    // #3124 ux-review: the shared PhoneSheetHeader (handle, title, 44px Close), inside the swipe-to-dismiss grab area.
    expect(close).toHaveClass('min-h-11', 'min-w-11')
    expect(close.closest('[data-testid="phone-sheet-header"]')).not.toBeNull()
    expect(close.closest('[data-sheet-grab]')).not.toBeNull()
    await user.click(close)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('sorts from the native phone select (3 groups, 44px) like the desktop picker', async () => {
    const user = setup({ fields: true })
    await user.click(trigger())
    const select = document.querySelector<HTMLSelectElement>('select[data-sort-field-select]')!
    expect(select).toHaveClass('min-h-11')
    expect(select.closest('div')).toHaveClass('min-[600px]:hidden')
    expect(screen.getByRole('radio', { name: /Board order/ }).closest('fieldset')).toHaveClass('max-[599px]:hidden')
    expect(Array.from(select.querySelectorAll('optgroup')).map((g) => g.label)).toEqual(['Lane', 'Custom fields', 'Computed'])
    expect(screen.getByLabelText('Sort lanes by', { selector: 'select' })).toBe(select)
    await user.selectOptions(select, 'f:8')
    expect(screen.getByRole('button', { name: /^Lanes: Sorted by Region/ })).toBeInTheDocument()
    await user.selectOptions(select, '__board__')
    expect(trigger()).toBeInTheDocument()
  })

  it('renders pin chips max-[599px]:hidden and the list min-[600px]:hidden, not by a JS width check', async () => {
    const user = setup({ sorted: true })
    await user.click(screen.getByRole('button', { name: /^Lanes: Sorted by Region/ }))
    const groups = screen.getAllByRole('group', { name: /^Pinned to the top/ })
    expect(groups).toHaveLength(2)
    expect(groups[0]).toHaveClass('max-[599px]:hidden')
    expect(groups[1]).toHaveClass('min-[600px]:hidden')
  })

  it('formats ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map((n) => ordinal(n))).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd'])
  })

  it('swipes down on the sheet header to dismiss it and returns focus, but not for a short or sideways drag (#2702)', async () => {
    const user = setup()
    await user.click(trigger())
    const grab = document.querySelector('[data-sheet-grab]') as HTMLElement
    fireEvent.touchStart(grab, { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchEnd(grab, { changedTouches: [{ clientX: 100, clientY: 130 }] })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.touchStart(grab, { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchEnd(grab, { changedTouches: [{ clientX: 260, clientY: 180 }] })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.touchStart(grab, { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchEnd(grab, { changedTouches: [{ clientX: 104, clientY: 190 }] })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('does not dismiss when the scrolling body is dragged', async () => {
    const user = setup()
    await user.click(trigger())
    const body = screen.getByRole('radio', { name: /^Board order/ })
    fireEvent.touchStart(body, { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchEnd(body, { changedTouches: [{ clientX: 100, clientY: 300 }] })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('shows a short Clear on phones with the full accessible name (#2711)', () => {
    setup({ sorted: true, viewLine: true })
    const clear = screen.getByRole('button', { name: 'Clear sort' })
    expect(within(clear).getByText('Clear')).toHaveClass('min-[600px]:hidden')
    expect(clear.className).toContain('max-[599px]:min-h-11')
  })
})

describe('One status line on phones (#2702)', () => {
  const lines = () => Array.from(document.querySelectorAll<HTMLElement>('[data-status-line]'))
  const collapsed = (el: HTMLElement) => /max-\[599px\]:(hidden|sr-only)/.test(el.className)

  it('shows only the most recent line and opens the others from "2 more", which becomes "Show less"', async () => {
    const user = setup({ sorted: true, viewLine: true, filterNotice: true })
    expect(lines().map((l) => l.dataset.statusLine).sort()).toEqual(['filter', 'notice', 'view'])
    const visible = lines().filter((l) => !collapsed(l) && !l.querySelector('.max-\\[599px\\]\\:sr-only'))
    expect(visible.map((l) => l.dataset.statusLine)).toEqual(['filter'])
    const more = screen.getByRole('button', { name: '2 more status messages' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(more).toHaveClass('min-[600px]:hidden')
    expect(more).toHaveTextContent('2 more')
    // Opening announces nothing: the live regions' text does not change.
    const live = () => screen.getAllByRole('status').map((r) => r.textContent).join('|')
    const before = live()
    await user.click(more)
    expect(live()).toBe(before)
    const less = screen.getByRole('button', { name: 'Show less: hide 2 status messages' })
    expect(less).toHaveFocus()
    expect(less).toHaveAttribute('aria-expanded', 'true')
    expect(lines().some((l) => collapsed(l))).toBe(false)
    expect(screen.getByTestId('your-view')).toHaveTextContent('Your view:sorted by Region, A to Z')
    await user.click(less)
    expect(screen.getByRole('button', { name: '2 more status messages' })).toHaveFocus()
    // Collapsed, "Your view" keeps its text for screen readers and loses its button.
    const viewLine = lines().find((l) => l.dataset.statusLine === 'view')!
    expect(viewLine).toHaveClass('max-[599px]:sr-only', 'max-[599px]:[&_button]:hidden')
  })

  it('shows the most recent line, not a fixed priority: a sort notice that appears after the filter notice wins', async () => {
    const user = setup({ fields: true, filterNotice: true })
    // Only the filter notice and the standing sentence at first; the filter notice is newest.
    const visible = () => lines().filter((l) => !collapsed(l)).map((l) => l.dataset.statusLine)
    expect(visible()).toEqual(['filter'])
    await user.click(trigger())
    await user.click(screen.getByRole('radio', { name: /Region/ }))
    expect(screen.getByText(/No lane has a Region yet/)).toBeInTheDocument()
    expect(visible()).toEqual(['notice'])
  })

  it('has no toggle when only one line applies', () => {
    setup()
    expect(screen.queryByRole('button', { name: /more status messages/ })).toBeNull()
    expect(lines().filter((l) => collapsed(l))).toHaveLength(0)
  })

  it('closes by itself when a line stops applying, and focus moves to the Lanes control if the button had it', async () => {
    const user = userEvent.setup()
    function Toggle() {
      const [on, setOn] = useState(true)
      return <><button type="button" data-drop onClick={() => setOn(false)}>drop</button><Harness filterNotice={on} /></>
    }
    render(<MemoryRouter initialEntries={['/b/1?view=board']}><Toggle /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: '1 more status message' }))
    expect(screen.getByRole('button', { name: 'Show less: hide 1 status message' })).toHaveFocus()
    fireEvent.click(document.querySelector('[data-drop]') as HTMLElement)
    expect(screen.queryByRole('button', { name: /status message/ })).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('moves focus to the Lanes control when the focused "N more" disappears while collapsed (#2702)', () => {
    function Toggle() {
      const [on, setOn] = useState(true)
      return <><button type="button" data-drop onClick={() => setOn(false)}>drop</button><Harness filterNotice={on} /></>
    }
    render(<MemoryRouter initialEntries={['/b/1?view=board']}><Toggle /></MemoryRouter>)
    const more = screen.getByRole('button', { name: '1 more status message' })
    act(() => more.focus())
    expect(more).toHaveFocus()
    fireEvent.click(document.querySelector('[data-drop]') as HTMLElement)
    expect(screen.queryByRole('button', { name: /status message/ })).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('does not move focus after a blur with no related target, then a later line change (#2702)', () => {
    function Toggle() {
      const [on, setOn] = useState(true)
      return <><button type="button" data-drop onClick={() => setOn(false)}>drop</button><Harness filterNotice={on} /></>
    }
    render(<MemoryRouter initialEntries={['/b/1?view=board']}><Toggle /></MemoryRouter>)
    const more = screen.getByRole('button', { name: '1 more status message' })
    act(() => more.focus())
    act(() => more.blur())
    fireEvent.click(document.querySelector('[data-drop]') as HTMLElement)
    expect(screen.queryByRole('button', { name: /status message/ })).toBeNull()
    expect(trigger()).not.toHaveFocus()
  })

  it('does not steal focus when the toggle goes away and it did not have focus', async () => {
    const user = userEvent.setup()
    function Toggle() {
      const [on, setOn] = useState(true)
      return <><button type="button" data-drop onClick={() => setOn(false)}>drop</button><Harness filterNotice={on} /></>
    }
    render(<MemoryRouter initialEntries={['/b/1?view=board']}><Toggle /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: '1 more status message' }))
    await user.click(document.querySelector('[data-drop]') as HTMLElement)
    expect(trigger()).not.toHaveFocus()
  })
})

describe('Focus, Escape and reorder gating (#2702 ux-review)', () => {
  it('moves focus to Back on entering reorder and to the panel on leaving it', async () => {
    const user = setup()
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    expect(screen.getByRole('button', { name: 'Back to lane order' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Back to lane order' }))
    expect(screen.getByRole('dialog', { name: 'Lane order' })).toHaveFocus()
  })

  it('keeps focus on Undo after pressing it (aria-disabled, not disabled)', async () => {
    const user = setup()
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    await user.click(screen.getByRole('button', { name: 'Move Bravo down' }))
    const undo = screen.getByRole('button', { name: 'Undo' })
    expect(undo).not.toHaveAttribute('aria-disabled')
    await user.click(undo)
    expect(undo).toHaveFocus()
    expect(undo).toHaveAttribute('aria-disabled', 'true')
    expect(undo).not.toBeDisabled()
  })

  it('Escape closes an open "Then by" menu first and the sheet on the next press', async () => {
    const user = setup({ sorted: true })
    await user.click(screen.getByRole('button', { name: /^Lanes: / }))
    await user.click(screen.getByRole('button', { name: /Then by/ }))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Lane order' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows Reorder lanes aria-disabled with a reason while a personal sort is on, and does not enter reorder', async () => {
    const user = setup({ sorted: true })
    await user.click(screen.getByRole('button', { name: /^Lanes: / }))
    const btn = screen.getByRole('button', { name: 'Reorder lanes' })
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    expect(btn).toHaveAccessibleDescription('Turn off your sort to reorder lanes.')
    await user.click(btn)
    expect(screen.queryByRole('button', { name: 'Back to lane order' })).toBeNull()
  })

  it('keeps the Move button name stable after a move to the end', async () => {
    const user = setup()
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    await user.click(screen.getByRole('button', { name: 'Move Bravo down' }))
    expect(screen.getByRole('button', { name: 'Move Bravo down' })).toHaveAccessibleDescription('Already last')
  })

  it('wraps long lane names instead of truncating them', async () => {
    const user = setup()
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    const name = screen.getByText('Alpha')
    expect(name.className).toContain('break-words')
    expect(name.className).not.toContain('truncate')
  })

  // #2861 / WCAG 2.4.3: the footer buttons are in the order they are drawn, not reordered by CSS `order-*`.
  it.each([[true, ['Save as board order…', 'Done']], [false, ['Done', 'Save as board order…']]])('footer DOM order is the drawn order (phone=%s)', async (isPhone, names) => {
    phone.value = isPhone
    try {
      const user = setup({ sorted: true })
      await user.click(screen.getByRole('button', { name: /^Lanes: / }))
      const dialog = screen.getByRole('dialog', { name: 'Lane order' })
      const labels = within(dialog).getAllByRole('button').map((b) => b.textContent).filter((t) => t === 'Done' || t === 'Save as board order…')
      expect(labels).toEqual(names)
      for (const b of within(dialog).getAllByRole('button')) expect(b.className).not.toMatch(/(^|[ :])order-/)
    } finally { phone.value = true }
  })
})

describe('"N more" in the Lanes menu variant (#3124)', () => {
  // The control sits in the closed Lanes menu (a `hidden` panel), and its status lines render under the
  // toolbar in `statusHost`. The "N more" button must go there too, or a phone can never reach line two.
  function MenuHarness({ filterNotice }: { filterNotice: boolean }) {
    const [host, setHost] = useState<HTMLDivElement | null>(null)
    const [searchParams, setSearchParams] = useSearchParams()
    const state = useLaneSort({ swimlanes: initial, laneFieldDefs: [region], cardFieldDefs: [], isAdmin: true, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
    return (
      <>
        <button type="button" aria-controls="lanes-menu-3124">Lanes</button>
        <div id="lanes-menu-3124" hidden>
          <LaneOrderControl variant="menu" statusHost={host} state={state} lanes={initial} isAdmin viewLine={state.sort ? yourView : undefined} filterNotice={filterNotice ? { text: 'Lane Bravo no longer matches your lane filters.', onEdit: () => {}, onDismiss: () => {} } : null} />
        </div>
        <div ref={setHost} data-testid="status-host-3124" />
      </>
    )
  }
  function Toggle() {
    const [on, setOn] = useState(true)
    return <><button type="button" data-drop onClick={() => setOn(false)}>drop</button><MenuHarness filterNotice={on} /></>
  }
  const renderMenu = (lsort = 'f:8') => render(<MemoryRouter initialEntries={[`/b/1?view=board&lsort=${lsort}`]}><Toggle /></MemoryRouter>)
  const host = () => screen.getByTestId('status-host-3124')
  const hostLines = () => Array.from(host().querySelectorAll<HTMLElement>('[data-status-line]'))

  it('renders "N more" in the status host beside the lines, and it opens and closes the rest', async () => {
    const user = userEvent.setup()
    renderMenu()
    const more = within(host()).getByRole('button', { name: '2 more status messages' })
    expect(more).toHaveClass('min-[600px]:hidden')
    // Nothing of it is left in the hidden menu.
    expect(document.getElementById('lanes-menu-3124')!.querySelector('[data-status-more]')).toBeNull()
    expect(hostLines().filter((l) => /max-\[599px\]:(hidden|sr-only)/.test(l.className))).toHaveLength(2)
    await user.click(more)
    const less = within(host()).getByRole('button', { name: 'Show less: hide 2 status messages' })
    expect(less).toHaveFocus()
    expect(hostLines().some((l) => /max-\[599px\]:(hidden|sr-only)/.test(l.className))).toBe(false)
    await user.click(less)
    expect(within(host()).getByRole('button', { name: '2 more status messages' })).toHaveFocus()
  })

  it('Escape on a phone closes the Lane order sheet before the Lanes sheet it sits in (ux-review)', () => {
    const parentEscape = vi.fn(() => undefined)
    function LanesSheetEscape() { useEscapeStack(parentEscape, 25); return null }
    render(<MemoryRouter initialEntries={['/b/1?view=board']}><LanesSheetEscape /><MenuHarness filterNotice={false} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /^Sort lanes by:/, hidden: true }))
    expect(screen.getByRole('dialog', { name: 'Lane order', hidden: true })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Lane order', hidden: true })).toBeNull()
    expect(parentEscape).not.toHaveBeenCalled()
  })

  it('moves focus to the control that opens the Lanes menu, not the hidden sort trigger, when the focused "N more" goes away', () => {
    // A link to a field this user can't use: no sort, so two lines (the fallback notice and the filter notice).
    renderMenu('f:999')
    expect(screen.getByText(/You can't use the field this link sorts by/)).toBeInTheDocument()
    const more = within(host()).getByRole('button', { name: '1 more status message' })
    act(() => more.focus())
    fireEvent.click(document.querySelector('[data-drop]') as HTMLElement)
    expect(screen.queryByRole('button', { name: /status message/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Lanes' })).toHaveFocus()
  })
})
