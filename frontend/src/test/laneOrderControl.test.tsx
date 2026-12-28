import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation, useSearchParams } from 'react-router-dom'
import type { Swimlane, SwimlaneCustomFieldDefinition } from '../types'
import LaneOrderControl, { LaneSortBandSlot } from '../components/Board/LaneOrderControl'
import { useLaneSort } from '../hooks/useLaneSort'
import client from '../api/client'

// #2698 — the Lanes control and the Lane order popover.

const lane = (id: number, name: string, extra: Partial<Swimlane> = {}): Swimlane =>
  ({ id, name, position: id, custom_field_values: [], wip_limit: null, limit_column_ids: null, effective_health_status: null, ...extra }) as Swimlane
const field = (id: number, name: string, field_type = 'dropdown', choices = ['Critical', 'High', 'Low']) =>
  ({ id, name, field_type, choices, is_admin_only: false }) as SwimlaneCustomFieldDefinition

const lanes = [
  lane(1, 'Alpha', { custom_field_values: [{ field_definition: 7, value: 'Low' }] }),
  lane(2, 'Bravo', { custom_field_values: [{ field_definition: 7, value: 'Critical' }] }),
  lane(3, 'Charlie'),
]

function Probe() {
  const loc = useLocation()
  return <span data-testid="search">{loc.search}</span>
}

function Harness({ defs = [field(7, 'Priority')], isAdmin = false }: { defs?: SwimlaneCustomFieldDefinition[]; isAdmin?: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const state = useLaneSort({ swimlanes: lanes, laneFieldDefs: defs, cardFieldDefs: [], isAdmin, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
  return (
    <>
      <LaneOrderControl state={state} lanes={lanes} isAdmin={isAdmin} />
      <ol aria-label="order">{state.ordered.map((l) => <li key={l.id}>{l.name}</li>)}</ol>
      {state.sort && <LaneSortBandSlot lane={lanes[2]} value={null} pinned={state.sort.pins.includes(3)} onTogglePin={() => state.togglePin(lanes[2])} />}
      <Probe />
    </>
  )
}

const renderAt = (url: string, props: Parameters<typeof Harness>[0] = {}) =>
  render(<MemoryRouter initialEntries={[url]}><Harness {...props} /></MemoryRouter>)
const order = () => within(screen.getByRole('list', { name: 'order' })).getAllByRole('listitem').map((li) => li.textContent)
const search = () => screen.getByTestId('search').textContent

describe('LaneOrderControl (#2698)', () => {
  it('shows the board order at rest and says everyone sees it', () => {
    renderAt('/b/1')
    expect(screen.getByRole('button', { name: 'Lanes: Board order. Change lane order' })).toHaveTextContent('Lanes: Board order')
    expect(screen.getByText('Everyone sees this order.')).toBeInTheDocument()
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
  })

  it('applies a sort at once, writes only the URL, and resets to the board order', async () => {
    const post = vi.spyOn(client, 'post')
    const patch = vi.spyOn(client, 'patch')
    const user = userEvent.setup()
    renderAt('/b/1?view=board')
    await user.click(screen.getByRole('button', { name: /^Lanes: Board order/ }))
    const dialog = screen.getByRole('dialog', { name: 'Lane order' })
    // The board's single-key shortcuts skip this popover (#2710).
    expect(dialog).toHaveAttribute('data-shortcut-scope', 'popover')
    expect(within(dialog).getByText('This is the board order. Everyone sees it. Pick a field to sort your own view.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('radio', { name: 'Priority' }))
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    expect(search()).toBe('?view=board&lsort=f%3A7')
    expect(screen.getByRole('button', { name: /^Lanes: Sorted by Priority, Critical to Low\. Lanes with no value last\. Change lane order$/ })).toHaveTextContent('Lanes: Sorted by Priority ↓')
    // #2711: "Your view" (BoardView's line) says it now; the popover still explains it.
    expect(screen.queryByText(/Not saved as board order/)).toBeNull()
    expect(screen.queryByText('Everyone sees this order.')).toBeNull()
    expect(within(dialog).getByText(/^Only you see this sort\. It stays on when you reload\./)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Lanes sorted by Priority, Critical → Low. Only you see this sort.'))

    await user.click(within(dialog).getByRole('radio', { name: 'Low → Critical' }))
    expect(search()).toContain('lsort_dir=r')
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])

    await user.click(within(dialog).getByRole('radio', { name: 'First' }))
    expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo'])
    expect(screen.getByRole('button', { name: /^Lanes: Sorted by/ })).toHaveTextContent('Lanes: Sorted by Priority ↑ +1')

    await user.click(within(dialog).getByRole('radio', { name: /^Board order/ }))
    expect(search()).toBe('?view=board')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Showing the board order.'))
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(post).not.toHaveBeenCalled()
    expect(patch).not.toHaveBeenCalled()
  })

  it('restores the sort from the URL and pins from the chips and the band', async () => {
    const user = userEvent.setup()
    renderAt('/b/1?lsort=f:7')
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    await user.click(screen.getByRole('button', { name: 'Pin Charlie to the top' }))
    expect(order()).toEqual(['Charlie', 'Bravo', 'Alpha'])
    expect(screen.getByText('Pinned')).toBeInTheDocument()
    expect(search()).toContain('lsort_pins=3')
    await user.click(screen.getByRole('button', { name: /^Lanes: Sorted by/ }))
    const chips = screen.getAllByRole('group', { name: 'Pinned to the top (1)' })[0]
    await user.click(within(chips).getByRole('button', { name: 'Alpha' }))
    expect(order()).toEqual(['Alpha', 'Charlie', 'Bravo'])
  })

  it('unpins a lane from the pinned list by its "Unpin <lane>" button (#2883)', async () => {
    const user = userEvent.setup()
    renderAt('/b/1?lsort=f:7&lsort_pins=3')
    expect(order()).toEqual(['Charlie', 'Bravo', 'Alpha'])
    await user.click(screen.getByRole('button', { name: /^Lanes: Sorted by/ }))
    // The band slot has its own icon button of the same name, so look inside the list.
    const list = within(screen.getByRole('dialog', { name: 'Lane order' })).getByRole('list')
    const unpin = within(list).getByRole('button', { name: 'Unpin Charlie' })
    expect(unpin).toHaveTextContent(/^Unpin$/)
    await user.click(unpin)
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    expect(search()).not.toContain('lsort_pins')
  })

  it('draws the pin chip check only while pressed, padding the idle chip instead (#2877)', async () => {
    const user = userEvent.setup()
    renderAt('/b/1?lsort=f:7')
    await user.click(screen.getByRole('button', { name: /^Lanes: Sorted by/ }))
    const chip = () => within(screen.getAllByRole('group', { name: /^Pinned to the top/ })[0]).getByRole('button', { name: 'Alpha' })
    const expectPinned = (pinned: boolean) => {
      expect(chip()).toHaveAttribute('aria-pressed', String(pinned))
      expect(within(chip()).queryAllByTestId('active-mark')).toHaveLength(pinned ? 1 : 0)
      expect(chip()).toHaveClass(pinned ? 'px-2' : 'px-[1rem]', 'justify-center', 'gap-1')
      expect(chip().textContent).toBe('Alpha')
    }
    expectPinned(false)
    await user.click(chip())
    expectPinned(true)
    await user.click(chip())
    expectPinned(false)
  })

  it('shows the member footer, and no footer text for admins; no scope switch', async () => {
    const user = userEvent.setup()
    const { unmount } = renderAt('/b/1')
    await user.click(screen.getByRole('button', { name: /^Lanes:/ }))
    expect(screen.getByText('Only board admins can change the board order for everyone.')).toBeInTheDocument()
    expect(screen.queryByText(/Just for me/)).toBeNull()
    unmount()
    renderAt('/b/1', { isAdmin: true })
    await user.click(screen.getByRole('button', { name: /^Lanes:/ }))
    expect(screen.queryByText('Only board admins can change the board order for everyone.')).toBeNull()
  })

  it('an option answers Enter and Space like a click (#2698, Sonar S1082)', async () => {
    const user = userEvent.setup()
    renderAt('/b/1?lsort=f:7', { defs: Array.from({ length: 10 }, (_, i) => field(7 + i, i === 0 ? 'Priority' : `Extra ${i}`)) })
    await user.click(screen.getByRole('button', { name: /^Lanes: Sorted by/ }))
    fireEvent.keyDown(within(screen.getByRole('listbox', { name: 'Sort lanes by' })).getByRole('option', { name: /Extra 1/ }), { key: 'Enter' })
    expect(search()).toContain('lsort=f%3A8')
    fireEvent.keyDown(within(screen.getByRole('listbox', { name: 'Sort lanes by' })).getByRole('option', { name: /Priority/ }), { key: ' ' })
    expect(search()).toContain('lsort=f%3A7')
  })

  it('closes on Escape and returns focus to the control', async () => {
    const user = userEvent.setup()
    renderAt('/b/1')
    const trigger = screen.getByRole('button', { name: /^Lanes:/ })
    await user.click(trigger)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Lane order' })).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('names the Pin a lane menu exactly "Pin a lane", not a doubled name (#3049)', async () => {
    const user = userEvent.setup()
    renderAt('/b/1?lsort=f:7')
    await user.click(screen.getByRole('button', { name: /^Lanes: Sorted by/ }))
    expect(within(screen.getByRole('dialog', { name: 'Lane order' })).getByRole('button', { name: 'Pin a lane' })).toBeInTheDocument()
  })

  it('hints a field with no values and says why nothing moved', async () => {
    const user = userEvent.setup()
    renderAt('/b/1?lsort=f:8', { defs: [field(7, 'Priority'), field(8, 'Region', 'text', [])] })
    expect(screen.getByText('No lane has a Region yet, so lanes are in board order.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Choose another field' }))
    // The hint is part of the option's name, so it is heard as well as seen.
    expect(within(screen.getByRole('dialog', { name: 'Lane order' })).getByRole('radio', { name: 'Region No values yet' })).toBeChecked()
  })

  it('falls back to the board order for a field this viewer cannot use', () => {
    renderAt('/b/1?lsort=f:99')
    expect(screen.getByText("You can't use the field this link sorts by, so lanes are in board order.")).toBeInTheDocument()
    expect(search()).toBe('')
  })

  it('clears the "can\'t use" notice once the viewer applies a new sort', async () => {
    const user = userEvent.setup()
    renderAt('/b/1?lsort=f:99')
    expect(screen.getByText("You can't use the field this link sorts by, so lanes are in board order.")).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Choose another field' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Lane order' })).getByRole('radio', { name: /^Priority/ }))
    expect(search()).toContain('lsort=f%3A7')
    expect(screen.queryByText("You can't use the field this link sorts by, so lanes are in board order.")).not.toBeInTheDocument()
  })

  it('names a sort field deleted while the viewer is looking, and a deleted tie-breaker', () => {
    const view = renderAt('/b/1?lsort=f:7&lsort_then=f:8', { defs: [field(7, 'Priority'), field(8, 'Region', 'text', [])] })
    view.rerender(<MemoryRouter><Harness defs={[field(7, 'Priority')]} /></MemoryRouter>)
    // MemoryRouter keeps its history across a rerender.
    expect(screen.getByText('The field "Region" was deleted. Ties now follow the board order.')).toBeInTheDocument()
    view.rerender(<MemoryRouter><Harness defs={[]} /></MemoryRouter>)
    expect(screen.getByText('The field "Priority" was deleted, so your sort was turned off. Lanes are in board order.')).toBeInTheDocument()
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
  })

  it('collapses more than 8 fields into a keyboard-operable searchable picker', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 9 }, (_, i) => field(20 + i, `Field ${i + 1}`, 'text', []))
    renderAt('/b/1', { defs: many })
    await user.click(screen.getByRole('button', { name: /^Lanes:/ }))
    const box = screen.getByPlaceholderText('Find a field')
    await user.type(box, 'Field 1')
    expect(screen.getByText('1 of 14 fields match "Field 1". Arrow keys to move, Enter to choose.')).toBeInTheDocument()
    expect(box).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(search()).toBe('?lsort=f%3A20')
    await user.clear(box)
    await user.type(box, 'zzz')
    expect(screen.getByText('No field matches "zzz".')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(box).toHaveValue('')
    await user.click(box)
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}')
    expect(box.getAttribute('aria-activedescendant')).toMatch(/opt-name$/)
  })

  it('follows the board phone scope: a popover at 600-639px, the sheet below 600px (#3253)', async () => {
    // The REAL useIsPhoneViewport, so this pins the "board" scope (laneOrderPhone2702 mocks the hook).
    const orig = window.matchMedia
    const at = (matching: string[]) => {
      window.matchMedia = ((q: string) => ({ matches: matching.includes(q), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
    }
    const user = userEvent.setup()
    try {
      at(['(max-width: 639px)'])
      const mid = renderAt('/b/1')
      await user.click(screen.getByRole('button', { name: /^Lanes: Board order/ }))
      expect(screen.getByRole('dialog', { name: 'Lane order' })).toHaveAttribute('data-variant', 'popover')
      mid.unmount()
      at(['(max-width: 639px)', '(max-width: 599px)'])
      renderAt('/b/1')
      await user.click(screen.getByRole('button', { name: /^Lanes: Board order/ }))
      expect(screen.getByRole('dialog', { name: 'Lane order' })).toHaveAttribute('data-variant', 'sheet')
    } finally {
      window.matchMedia = orig
    }
  })
})
