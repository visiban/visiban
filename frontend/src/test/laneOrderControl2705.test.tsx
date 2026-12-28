import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { MemoryRouter, useLocation, useSearchParams } from 'react-router-dom'
import type { LaneView, LaneViewState, LaneViewWrite, Swimlane, SwimlaneCustomFieldDefinition } from '../types'
import LaneOrderControl from '../components/Board/LaneOrderControl'
import { useLaneSort } from '../hooks/useLaneSort'
import { useLaneView } from '../hooks/useLaneView'
import { deleteLaneView, getLaneView, saveLaneView } from '../api/boards'
import { ToastProvider } from '../contexts/ToastContext'

// #2705 — "Who sees this order": what My view shows, saves and says in the Lane order popover.

import { LANE_VIEW_WAIT_MS } from '../hooks/useLaneView'
vi.mock('../api/boards', () => ({ getLaneView: vi.fn(), saveLaneView: vi.fn(), deleteLaneView: vi.fn(), markLaneViewSeen: vi.fn(async () => undefined) }))
const get = vi.mocked(getLaneView)
const put = vi.mocked(saveLaneView)
const del = vi.mocked(deleteLaneView)

const lane = (id: number, name: string, priority?: string) => ({
  id, name, position: id, wip_limit: null, limit_column_ids: null, effective_health_status: null,
  custom_field_values: priority ? [{ field_definition: 7, value: priority }] : [],
}) as unknown as Swimlane
const field = (id: number, name: string) =>
  ({ id, name, field_type: 'dropdown', choices: ['Critical', 'High', 'Low'], is_admin_only: false }) as SwimlaneCustomFieldDefinition
// Board order Alpha, Bravo, Charlie; by Priority Bravo, Alpha, Charlie.
const lanes = [lane(1, 'Alpha', 'Low'), lane(2, 'Bravo', 'Critical'), lane(3, 'Charlie')]
const sortBy = (key: string, extra = {}) => ({ key, reverse: false, then_by: null, empty_first: false, pins: [], label: null, then_by_label: null, ...extra })
const HELP = 'Only you see this order. It follows you to every device. Teammates still see the board order.'

let board = 500
let server: LaneView | null = null
const bodies = () => put.mock.calls.map((c) => c[1])

/** A newer status line arriving, without a press that would move focus. */
let addFilterLine: () => void = () => {}

function Harness({ id, defs, isAdmin, variant }: { id: number; defs: SwimlaneCustomFieldDefinition[]; isAdmin: boolean; variant: 'row' | 'menu' }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const personal = useLaneView(id, true, true)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const state = useLaneSort({ personal, swimlanes: lanes, laneFieldDefs: defs, cardFieldDefs: [], isAdmin, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
  const loc = useLocation()
  const [filtered, setFiltered] = useState(false)
  useEffect(() => { addFilterLine = () => setFiltered(true) }, [])
  const filterNotice = filtered ? { text: 'Lane filters hide 1 lane.', onEdit: () => {}, onDismiss: () => setFiltered(false) } : null
  return (
    <>
      <div ref={setHost} />
      <LaneOrderControl state={state} lanes={lanes} isAdmin={isAdmin} variant={variant} statusHost={host} filterNotice={filterNotice} onReorderLanes={() => {}} onSaveAsBoardOrder={() => {}} />
      <ol aria-label="order">{state.ordered.map((l) => <li key={l.id}>{l.name}</li>)}</ol>
      <span data-testid="search">{loc.search}</span>
      <button type="button" onClick={() => setSearchParams({})}>Clear link sort</button>
    </>
  )
}
async function renderControl({ url = '/b', view = null, defs = [field(7, 'Priority'), field(8, 'Tier')], isAdmin = false, variant = 'row' }: { url?: string; view?: LaneView | null; defs?: SwimlaneCustomFieldDefinition[]; isAdmin?: boolean; variant?: 'row' | 'menu' } = {}) {
  server = view
  const id = board++
  const tree = (d: SwimlaneCustomFieldDefinition[]) => <ToastProvider><MemoryRouter initialEntries={[url]}><Harness id={id} defs={d} isAdmin={isAdmin} variant={variant} /></MemoryRouter></ToastProvider>
  const r = render(tree(defs))
  await waitFor(() => expect(get).toHaveBeenCalled())
  await waitFor(() => expect(r.container.querySelector('[data-lane-order]')).toBeInTheDocument())
  return { user: userEvent.setup(), withDefs: (d: SwimlaneCustomFieldDefinition[]) => r.rerender(tree(d)) }
}
const order = () => within(screen.getByRole('list', { name: 'order' })).getAllByRole('listitem').map((li) => li.textContent)
const search = () => screen.getByTestId('search').textContent
const trigger = () => screen.getByRole('button', { name: /Change lane order/ })
// The toast region has live regions of its own.
const failure = () => waitFor(() => { const el = document.querySelector<HTMLElement>('[data-status-line^="myview-"] [role="alert"]'); if (!el) throw new Error('no failure line'); return el })
const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(trigger())
  return within(screen.getByRole('dialog', { name: 'Lane order' }))
}

beforeEach(() => {
  vi.resetAllMocks()
  get.mockImplementation(async () => ({ view: server, board_order_change: null }))
  put.mockImplementation(async (_id, body: LaneViewWrite) => {
    server = { ...body, sort: body.sort && { ...body.sort, label: null, then_by_label: null } }
    return { view: server, board_order_change: null }
  })
  del.mockImplementation(async () => { server = null })
})

describe('Who sees this order (#2705)', () => {
  it('starts on Board order with Phase A copy, and Just for me saves the order on screen', async () => {
    const { user } = await renderControl()
    const dialog = await open(user)
    const group = within(dialog.getByRole('group', { name: 'Who sees this order' }))
    expect(group.getByRole('button', { name: 'Board order' })).toHaveAttribute('aria-pressed', 'true')
    expect(dialog.getByText('This is the board order. Everyone sees it. Pick a field to sort your own view.')).toBeInTheDocument()
    await user.click(group.getByRole('button', { name: 'Just for me' }))
    expect(group.getByRole('button', { name: 'Just for me' })).toHaveAttribute('aria-pressed', 'true')
    expect(group.getByRole('button', { name: 'Board order' })).toHaveAttribute('aria-pressed', 'false')
    expect(bodies()).toEqual([{ is_active: true, kind: 'manual', sort: null, lane_ids: [1, 2, 3] }])
    expect(dialog.getByText(HELP)).toBeInTheDocument()
    expect(dialog.getByText('Saved to My view automatically.')).toBeInTheDocument()
    expect(dialog.getByRole('radio', { name: 'My order' })).toBeChecked()
    expect(screen.getByRole('button', { name: 'Lanes: My view, my order. Change lane order' })).toHaveTextContent('Lanes: My view · My order')
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => s.textContent === 'Only you see this order.')).toBe(true))
  })

  it('turns an unsaved sort into My view, drops it from the URL, and saves every change after that', async () => {
    const { user } = await renderControl({ url: '/b?lsort=f:7', isAdmin: true })
    const dialog = await open(user)
    expect(dialog.getByRole('button', { name: 'Save as board order…' })).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Just for me' }))
    expect(search()).toBe('')
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    expect(trigger()).toHaveAccessibleName('Lanes: My view, sorted by Priority, Critical to Low. Lanes with no value last. Change lane order')
    expect(trigger()).toHaveTextContent('Lanes: My view · Priority ↓')
    // Not the shared order, so it cannot be saved as one. Reordering is for this member's own order, sorted or not.
    expect(dialog.queryByRole('button', { name: 'Save as board order…' })).toBeNull()
    expect(dialog.getByRole('button', { name: 'Reorder lanes' })).not.toHaveAttribute('aria-disabled')
    await user.click(dialog.getByRole('radio', { name: 'Low → Critical' }))
    expect(search()).toBe('')
    await waitFor(() => expect(bodies().at(-1)).toMatchObject({ is_active: true, kind: 'sort', sort: { key: 'f:7', reverse: true } }))
  })

  it('picking a sort keeps the order made by hand, and My order brings it back', async () => {
    const { user } = await renderControl({ view: { is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] } })
    await waitFor(() => expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo']))
    const dialog = await open(user)
    await user.click(dialog.getByRole('radio', { name: 'Priority' }))
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    await waitFor(() => expect(bodies().at(-1)).toMatchObject({ kind: 'sort', lane_ids: [3, 1, 2] }))
    await user.click(dialog.getByRole('radio', { name: 'My order' }))
    expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo'])
    await waitFor(() => expect(bodies().at(-1)).toMatchObject({ is_active: true, kind: 'manual', sort: { key: 'f:7' }, lane_ids: [3, 1, 2] }))
  })

  it('My order with none made yet starts from the lanes on screen', async () => {
    const { user } = await renderControl({ view: { is_active: true, kind: 'sort', sort: sortBy('f:7'), lane_ids: [] } })
    await waitFor(() => expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie']))
    await user.click((await open(user)).getByRole('radio', { name: 'My order' }))
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    await waitFor(() => expect(bodies().at(-1)).toMatchObject({ kind: 'manual', lane_ids: [2, 1, 3] }))
  })

  it('Board order turns My view off and keeps it; Just for me brings the saved one back over a sort on screen', async () => {
    const { user } = await renderControl({ view: { is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] } })
    await waitFor(() => expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo']))
    const dialog = await open(user)
    await user.click(dialog.getByRole('button', { name: 'Board order' }))
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    await waitFor(() => expect(bodies().at(-1)).toMatchObject({ is_active: false, lane_ids: [3, 1, 2] }))
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => s.textContent === 'Showing the board order.')).toBe(true))
    // Phase A: a sort under Board order goes to the URL and nowhere else.
    const saves = put.mock.calls.length
    await user.click(dialog.getByRole('radio', { name: 'Priority' }))
    expect(search()).toBe('?lsort=f%3A7')
    expect(put).toHaveBeenCalledTimes(saves)
    await user.click(dialog.getByRole('button', { name: 'Just for me' }))
    expect(search()).toBe('')
    expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo'])
    await waitFor(() => expect(bodies().at(-1)).toEqual({ is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] }))
  })

  it('a sort in the URL comes first without touching My view, and clearing it returns to My view', async () => {
    const { user } = await renderControl({ url: '/b?lsort=f:7', view: { is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] } })
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    expect(trigger()).toHaveTextContent('Lanes: Sorted by Priority ↓')
    expect(screen.queryByText('Only you see this order.')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Clear link sort' }))
    expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo'])
    expect(put).not.toHaveBeenCalled()
  })

  it('picking Board order under a link sort shows the board order, not the My view beneath it', async () => {
    const { user } = await renderControl({ url: '/b?lsort=f:7', view: { is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] } })
    await waitFor(() => expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie']))
    await user.click((await open(user)).getByRole('radio', { name: /^Board order/ }))
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(search()).toBe('')
    await waitFor(() => expect(bodies()).toEqual([{ is_active: false, kind: 'manual', sort: null, lane_ids: [3, 1, 2] }]))
  })

  it('resets in one click, moves focus to the Lanes control, and Undo brings the view back', async () => {
    const { user } = await renderControl({ view: { is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] } })
    await waitFor(() => expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo']))
    await user.click(screen.getByRole('button', { name: 'Reset to board order' }))
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(trigger()).toHaveFocus()
    expect(del).toHaveBeenCalledTimes(1)
    const region = await screen.findByTestId('toast-region')
    expect(await within(region).findByText(/You're back on the board order\. Your view was cleared\./)).toBeInTheDocument()
    await user.click(within(region).getByRole('button', { name: 'Undo' }))
    expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo'])
    expect(bodies()).toEqual([{ is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] }])
  })

  it('Undo of a reset brings the order made by hand back when the field of the kept sort is gone', async () => {
    const { user } = await renderControl({ view: { is_active: true, kind: 'manual', sort: sortBy('f:99', { label: 'Region' }), lane_ids: [3, 1, 2] } })
    await waitFor(() => expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo']))
    await user.click(screen.getByRole('button', { name: 'Reset to board order' }))
    await user.click(await within(await screen.findByTestId('toast-region')).findByRole('button', { name: 'Undo' }))
    expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo'])
    // The server refuses a body that names a deleted field.
    expect(bodies()).toEqual([{ is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] }])
  })

  it('Undo of a reset leaves out a sort whose field was deleted after the reset', async () => {
    const { user, withDefs } = await renderControl({ view: { is_active: true, kind: 'manual', sort: sortBy('f:8'), lane_ids: [3, 1, 2] } })
    await waitFor(() => expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo']))
    await user.click(screen.getByRole('button', { name: 'Reset to board order' }))
    const undo = await within(await screen.findByTestId('toast-region')).findByRole('button', { name: 'Undo' })
    withDefs([field(7, 'Priority')])
    await user.click(undo)
    expect(bodies()).toEqual([{ is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] }])
  })

  it('says a failed load, blocks Just for me, and Try again brings the view', async () => {
    get.mockRejectedValueOnce(new Error('500'))
    const { user } = await renderControl({ view: { is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] } })
    expect(await failure()).toHaveTextContent("Couldn't check for a saved view. Showing the board order.")
    const dialog = await open(user)
    const me = dialog.getByRole('button', { name: 'Just for me' })
    expect(me).toHaveAttribute('aria-disabled', 'true')
    expect(me).toHaveAccessibleDescription("Couldn't check for a saved view. Showing the board order.")
    await user.click(me)
    expect(put).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo']))
    expect(document.querySelector('[data-status-line^="myview-"]')).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('says "your sort", not the board order, when the load fails under a sort in the URL (#3591)', async () => {
    get.mockRejectedValueOnce(new Error('500')).mockRejectedValueOnce(new Error('500'))
    const { user } = await renderControl({ url: '/b?lsort=f:7' })
    const first = "Couldn't check for a saved view. Showing your sort."
    expect(await failure()).toHaveTextContent(first)
    expect((await open(user)).getByRole('button', { name: 'Just for me' })).toHaveAccessibleDescription(first)
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    const again = "Still couldn't check for a saved view. Showing your sort."
    await waitFor(async () => expect(await failure()).toHaveTextContent(again))
    expect((await open(user)).getByRole('button', { name: 'Just for me' })).toHaveAccessibleDescription(again)
  })

  it('shows Try again working, keeps focus on it, and words a second failure differently', async () => {
    get.mockRejectedValueOnce(new Error('500'))
    const { user } = await renderControl()
    await failure()
    let fail!: (e: Error) => void
    get.mockReturnValueOnce(new Promise((_res, rej) => { fail = rej }))
    const retry = screen.getByRole('button', { name: 'Try again' })
    await user.click(retry)
    expect(retry).toHaveTextContent('Retrying…')
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(retry).toHaveFocus()
    const calls = get.mock.calls.length
    await user.click(retry)
    expect(get).toHaveBeenCalledTimes(calls)
    const before = (await failure()).firstChild
    await act(async () => { fail(new Error('500')) })
    const after = await failure()
    expect(after).toHaveTextContent("Still couldn't check for a saved view. Showing the board order.")
    // A new node inside the alert, so it is announced again.
    expect(after.firstChild).not.toBe(before)
    expect(retry).toHaveTextContent('Try again')
    expect(retry).not.toHaveAttribute('aria-disabled')
    expect(retry).toHaveFocus()
    const dialog = await open(user)
    expect(dialog.getByRole('button', { name: 'Just for me' })).toHaveAccessibleDescription("Still couldn't check for a saved view. Showing the board order.")
  })

  it('keeps focus in place when a slow answer removes the line under a focused Try again', async () => {
    let answer!: (v: LaneViewState) => void
    get.mockReturnValueOnce(new Promise((res) => { answer = res }))
    await renderControl()
    await waitFor(() => expect(document.querySelector('[data-status-line="myview-load"]')).not.toBeNull(), { timeout: LANE_VIEW_WAIT_MS + 1000 })
    act(() => { screen.getByRole('button', { name: 'Try again' }).focus() })
    await act(async () => { answer({ view: null, board_order_change: null }) })
    expect(document.querySelector('[data-status-line="myview-load"]')).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('does not pull focus back after it left Try again', async () => {
    let answer!: (v: LaneViewState) => void
    get.mockReturnValueOnce(new Promise((res) => { answer = res }))
    await renderControl()
    await waitFor(() => expect(document.querySelector('[data-status-line="myview-load"]')).not.toBeNull(), { timeout: LANE_VIEW_WAIT_MS + 1000 })
    const retry = screen.getByRole('button', { name: 'Try again' })
    await act(async () => { retry.focus(); retry.blur() })
    await act(async () => { answer({ view: null, board_order_change: null }) })
    expect(retry).not.toBeInTheDocument()
    expect(document.body).toHaveFocus()
  })

  it('offers a view that arrived too late with an Apply button, on the same button, and moves no lane until pressed (#3589)', async () => {
    let answer!: (v: LaneViewState) => void
    get.mockReturnValueOnce(new Promise((res) => { answer = res }))
    const { user } = await renderControl()
    await waitFor(() => expect(document.querySelector('[data-status-line="myview-load"]')).not.toBeNull(), { timeout: LANE_VIEW_WAIT_MS + 1000 })
    const button = screen.getByRole('button', { name: 'Try again' })
    act(() => { button.focus() })
    const before = (await failure()).firstChild
    await act(async () => { answer({ view: { is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] }, board_order_change: null }) })
    const ready = 'Your saved view is ready. Showing the board order until you apply it.'
    const alert = await failure()
    expect(alert).toHaveTextContent(ready)
    expect(alert).not.toHaveClass('text-danger')
    // A new node inside the alert, so it is announced, and only there.
    expect(alert.firstChild).not.toBe(before)
    expect(screen.getAllByText(ready)).toHaveLength(1)
    expect(button).toHaveTextContent('Apply my view')
    expect(button).toHaveFocus()
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    const dialog = await open(user)
    expect(dialog.getByRole('button', { name: 'Just for me' })).toHaveAccessibleDescription(ready)
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Apply my view' }))
    expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo'])
    expect(document.querySelector('[data-status-line="myview-load"]')).toBeNull()
    expect(trigger()).toHaveFocus()
    expect(put).not.toHaveBeenCalled()
  })

  it('Apply my view also clears a sort in the URL, which would otherwise hide the view (#3589)', async () => {
    let answer!: (v: LaneViewState) => void
    get.mockReturnValueOnce(new Promise((res) => { answer = res }))
    const { user } = await renderControl({ url: '/b?lsort=f:7' })
    await waitFor(() => expect(document.querySelector('[data-status-line="myview-load"]')).not.toBeNull(), { timeout: LANE_VIEW_WAIT_MS + 1000 })
    await act(async () => { answer({ view: { is_active: true, kind: 'manual', sort: null, lane_ids: [3, 1, 2] }, board_order_change: null }) })
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    // The lanes show the link's sort, so the line must not say board order.
    const ready = 'Your saved view is ready. Showing your sort until you apply it.'
    expect(await failure()).toHaveTextContent(ready)
    const dialog = await open(user)
    expect(dialog.getByRole('button', { name: 'Just for me' })).toHaveAccessibleDescription(ready)
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Apply my view' }))
    expect(search()).toBe('')
    expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo'])
    expect(put).not.toHaveBeenCalled()
  })

  describe('below 600px (#3588)', () => {
    beforeEach(() => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 599px)', addEventListener: () => {}, removeEventListener: () => {} }))
    })
    afterEach(() => { vi.unstubAllGlobals() })

    const failedLoad = async () => {
      get.mockRejectedValueOnce(new Error('500'))
      await renderControl()
      await failure()
      return screen.getByRole('button', { name: 'Try again' })
    }
    const failedSave = async () => {
      put.mockRejectedValueOnce(new Error('500'))
      const { user } = await renderControl()
      const dialog = await open(user)
      await user.click(dialog.getByRole('button', { name: 'Just for me' }))
      await failure()
      await user.keyboard('{Escape}')
      return screen.getByRole('button', { name: 'Try again' })
    }
    const more = () => screen.getByRole('button', { name: /more status message/ })

    it.each([['load', failedLoad], ['save', failedSave]] as const)('takes the button of a collapsed %s line away, keeps its text, and moves focus to "N more"', async (name, fail) => {
      const retry = await fail()
      const line = document.querySelector(`[data-status-line="myview-${name}"]`)!
      expect(retry).not.toHaveClass('max-[599px]:hidden')
      act(() => { retry.focus() })
      act(() => { addFilterLine() })
      expect(retry).toHaveClass('max-[599px]:hidden')
      expect(line).toHaveClass('max-[599px]:sr-only')
      expect(more()).toHaveFocus()
      await userEvent.setup().click(more())
      expect(retry).not.toHaveClass('max-[599px]:hidden')
      act(() => { retry.focus() })
      expect(retry).toHaveFocus()
    })

    /** A failed load with a newer filter line above it, and a way to render again without moving focus. */
    const twoLines = async () => {
      get.mockRejectedValueOnce(new Error('500'))
      const { withDefs } = await renderControl()
      await failure()
      act(() => { addFilterLine() })
      return () => withDefs([field(7, 'Priority'), field(8, 'Tier')])
    }

    it('leaves focus on a button of the newest line when it renders again', async () => {
      const again = await twoLines()
      const newest = screen.getByRole('button', { name: 'Edit lane filters' })
      act(() => { newest.focus() })
      act(again)
      expect(newest).toHaveFocus()
    })

    it('leaves focus on an older line\'s button after "N more"', async () => {
      const again = await twoLines()
      await userEvent.setup().click(more())
      const older = screen.getByRole('button', { name: 'Try again' })
      act(() => { older.focus() })
      act(again)
      expect(older).toHaveFocus()
    })

    it('leaves focus alone when it is not on a collapsed line', async () => {
      await failedLoad()
      act(() => { trigger().focus() })
      act(() => { addFilterLine() })
      expect(trigger()).toHaveFocus()
    })
  })

  it('from 600px leaves focus on an older line\'s button, which is still drawn (#3588)', async () => {
    get.mockRejectedValueOnce(new Error('500'))
    const { withDefs } = await renderControl()
    await failure()
    act(() => { addFilterLine() })
    const older = screen.getByRole('button', { name: 'Try again' })
    act(() => { older.focus() })
    act(() => withDefs([field(7, 'Priority'), field(8, 'Tier')]))
    expect(older).toHaveFocus()
  })

  it('says a failed save, keeps the order, never claims it was saved, and Try again sends it', async () => {
    put.mockRejectedValueOnce(new Error('500'))
    const { user } = await renderControl()
    const dialog = await open(user)
    await user.click(dialog.getByRole('radio', { name: 'Priority' }))
    await user.click(dialog.getByRole('button', { name: 'Just for me' }))
    const text = "Your view wasn't saved. It will be lost when you leave this board."
    expect(await failure()).toHaveTextContent(text)
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    expect(dialog.queryByText('Saved to My view automatically.')).toBeNull()
    expect(dialog.getByText(text)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(document.querySelector('[data-status-line^="myview-"]')).toBeNull())
    expect(bodies()[1]).toEqual(bodies()[0])
    expect(localStorage).toHaveLength(0)
  })

  it('a sort field deleted while away is named once, and the order made by hand is kept', async () => {
    await renderControl({ view: { is_active: true, kind: 'sort', sort: sortBy('f:99', { label: 'Region' }), lane_ids: [3, 1, 2] } })
    expect(await screen.findByText('The field "Region" was deleted, so your sort was turned off. Lanes are in board order.')).toBeInTheDocument()
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    await waitFor(() => expect(bodies()).toEqual([{ is_active: false, kind: 'manual', sort: null, lane_ids: [3, 1, 2] }]))
  })

  it('a sort field the viewer may no longer use is not named', async () => {
    await renderControl({ view: { is_active: true, kind: 'sort', sort: sortBy('f:99'), lane_ids: [] } })
    expect(await screen.findByText("You can't use the field your view sorts by, so lanes are in board order.")).toBeInTheDocument()
  })

  it('a deleted tie-breaker only clears the tie-breaker', async () => {
    const { withDefs } = await renderControl({ view: { is_active: true, kind: 'sort', sort: sortBy('f:7', { then_by: 'f:8' }), lane_ids: [] } })
    await waitFor(() => expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie']))
    withDefs([field(7, 'Priority')])
    expect(await screen.findByText('The field "Tier" was deleted. Ties now follow the board order.')).toBeInTheDocument()
    await waitFor(() => expect(bodies()).toEqual([expect.objectContaining({ is_active: true, kind: 'sort', sort: expect.objectContaining({ key: 'f:7', then_by: null }) })]))
  })

  it('in the Lanes menu the switch sits above one helper, and the status goes to the toolbar', async () => {
    const { user } = await renderControl({ variant: 'menu', view: { is_active: true, kind: 'sort', sort: sortBy('name'), lane_ids: [] } })
    const picker = await screen.findByRole('button', { name: 'Sort lanes by: My view · Name A→Z, only you see this order' })
    expect(screen.getByRole('button', { name: 'Reset to board order' })).toBeInTheDocument()
    await user.click(picker)
    const dialog = screen.getByRole('dialog', { name: 'Lane order' })
    expect(within(dialog).getAllByText(HELP)).toHaveLength(1)
    const scope = dialog.querySelector('[data-lane-order-scope]')!
    expect(scope.compareDocumentPosition(within(dialog).getByText(HELP)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
