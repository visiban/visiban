import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect, useState } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BoardSettingsSwimlaneFieldsTab from '../components/Board/BoardSettingsSwimlaneFieldsTab'
import type { BoardFull, Swimlane, SwimlaneCustomFieldDefinition } from '../types'
import { optionTexts, pickOption } from './pickOption'

// #1456 — ordering swimlane fields per lane in Board settings → Swimlane fields.

const dnd = vi.hoisted(() => ({
  onDragEnd: undefined as undefined | ((e: { active: { id: number }; over: { id: number } | null }) => void),
  announce: undefined as undefined | { onDragStart: (e: { active: { id: number } }) => string },
}))
vi.mock('@dnd-kit/core', () => ({
  MouseSensor: class { static activators = [] },
  TouchSensor: class {},
  KeyboardSensor: class {},
  useSensor: () => ({}),
  useSensors: () => [],
  DndContext: ({ children, onDragEnd, accessibility }: { children: React.ReactNode; onDragEnd?: typeof dnd.onDragEnd; accessibility?: { announcements: typeof dnd.announce } }) => {
    dnd.onDragEnd = onDragEnd
    dnd.announce = accessibility?.announcements
    return <div>{children}</div>
  },
}))
vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  verticalListSortingStrategy: {},
  sortableKeyboardCoordinates: () => undefined,
  useSortable: ({ disabled }: { disabled?: boolean }) => ({ setNodeRef: () => {}, attributes: { 'aria-disabled': disabled, 'aria-describedby': 'dnd-instructions' }, listeners: {}, transform: null, transition: undefined, isDragging: false }),
  arrayMove: <T,>(a: T[], from: number, to: number) => {
    const next = [...a]
    next.splice(to, 0, next.splice(from, 1)[0])
    return next
  },
}))
const api = vi.hoisted(() => ({
  createSwimlaneCustomFieldDefinition: vi.fn(),
  updateSwimlaneCustomFieldDefinition: vi.fn(),
  deleteSwimlaneCustomFieldDefinition: vi.fn(),
  reorderSwimlaneCustomFields: vi.fn(),
  patchSwimlane: vi.fn(),
}))
vi.mock('../api/boards', () => api)

const NAMES = ['Owner', 'Region', 'Budget', 'Renewal', 'Notes']
/** Owner and Region are Band, Budget and Renewal Details, Notes Hidden. */
const DEFS = NAMES.map((name, i) => ({
  id: i + 1, uid: `sfuid000000${i + 1}`, name, field_type: 'text', choices: [], position: i, show_on_row: false,
  is_admin_only: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null,
  number_style: 'plain', choice_colors: {}, threshold_direction: '', threshold_warn: null, threshold_alert: null,
  threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '',
  band_visibility: i < 2 ? 'band' : i < 4 ? 'details' : 'hidden',
})) as SwimlaneCustomFieldDefinition[]

const lane = (id: number, name: string, order: number[] | null = null) =>
  ({ id, uid: `laneuid0000${id}`, name, position: id, custom_field_values: [{ field_definition: 1, value: `${name} owner` }], custom_field_order: order }) as unknown as Swimlane

const ACME = lane(20, 'Acme Corp')
const NORTHWIND = lane(21, 'Northwind Traders', [5, 4, 3, 2, 1])

function board(swimlanes: Swimlane[], perLane = true, defs = DEFS): BoardFull {
  return { id: 1, name: 'Board', swimlanes, swimlane_custom_field_definitions: defs, per_swimlane_field_order: perLane, lane_details_cap: 6, show_row_chip_field_names: true } as unknown as BoardFull
}

const setPerLane = vi.fn<(perLane: boolean) => Promise<void>>()
/** Changes the board from outside the tab, as a broadcast would. */
const remote = { update: (_: (b: BoardFull) => BoardFull): void => {} }

/** Holds the board like `useBoard`: the flag is written at once, and turning it off clears every lane's order. */
function Host({ initial, initialSwimlaneId }: { initial: BoardFull; initialSwimlaneId?: number }) {
  const [b, setB] = useState(initial)
  useEffect(() => { remote.update = setB }, [])
  return (
    <BoardSettingsSwimlaneFieldsTab
      board={b}
      isAdmin
      onFieldsUpdated={(defs) => setB((x) => ({ ...x, swimlane_custom_field_definitions: defs }))}
      onUpdateBoardSettings={vi.fn()}
      onSetPerLaneOrder={async (perLane) => {
        const before = b
        setB((x) => ({ ...x, per_swimlane_field_order: perLane, swimlanes: perLane ? x.swimlanes : x.swimlanes.map((l) => ({ ...l, custom_field_order: null })) }))
        try { await setPerLane(perLane) } catch (e) { setB(before); throw e }
      }}
      onUpdateSwimlane={(resolve) => setB((x) => { const next = resolve(x); return { ...x, swimlanes: x.swimlanes.map((l) => (l.id === next.id ? next : l)) } })}
      initialSwimlaneId={initialSwimlaneId}
    />
  )
}
const open = (b: BoardFull, initialSwimlaneId?: number) => render(<Host initial={b} initialSwimlaneId={initialSwimlaneId} />)

const toggle = () => screen.getByRole('switch', { name: 'Same for all swimlanes' })
const picker = () => screen.getByRole('combobox', { name: /Field order for$/ })
const listed = () => screen.getAllByRole('button', { name: /^Drag to reorder / }).map((b) => b.getAttribute('aria-label')!.replace('Drag to reorder ', ''))
const status = () => screen.getByTestId('swimlane-order-status')
const drop = async (active: number, over: number) => { await act(async () => { dnd.onDragEnd!({ active: { id: active }, over: { id: over } }) }) }
const deferred = <T,>() => { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }

beforeEach(() => {
  Object.values(api).forEach((m) => m.mockReset())
  setPerLane.mockReset().mockResolvedValue(undefined)
  api.patchSwimlane.mockImplementation((_b: number, id: number, data: { custom_field_order: number[] | null }) => Promise.resolve({ id, ...data }))
})

// Every slot stays mounted (#3453), so only the filled ones count.
const alerts = () => screen.queryAllByRole('alert').map((a) => a.textContent).filter(Boolean)

describe('Same for all swimlanes (#1456)', () => {
  it('is on by default, with no picker and the list as before', () => {
    open(board([ACME, NORTHWIND], false))
    expect(toggle()).toBeChecked()
    expect(toggle()).toHaveAccessibleDescription(/^Turn off to set a different field order for individual swimlanes\. The band always/)
    expect(screen.queryByRole('combobox', { name: /Field order for$/ })).toBeNull()
    expect(listed()).toEqual(NAMES)
    expect(screen.getAllByRole('radiogroup')).toHaveLength(5)
  })

  it('is hidden with no fields, and without a way to write it', () => {
    const { unmount } = open(board([ACME, NORTHWIND], false, []))
    expect(screen.queryByRole('switch', { name: 'Same for all swimlanes' })).toBeNull()
    unmount()
    render(<BoardSettingsSwimlaneFieldsTab board={board([ACME, NORTHWIND], false)} isAdmin onFieldsUpdated={vi.fn()} />)
    expect(screen.queryByRole('switch', { name: 'Same for all swimlanes' })).toBeNull()
  })

  it('cannot be turned off with one swimlane, and says why', async () => {
    open(board([ACME], false))
    expect(toggle()).toHaveAttribute('aria-disabled', 'true')
    expect(toggle()).toHaveAccessibleDescription('Available when this board has 2 or more swimlanes.')
    await userEvent.click(toggle())
    expect(setPerLane).not.toHaveBeenCalled()
  })

  it('stays usable when a board with lane orders drops to one swimlane, which keeps its order', async () => {
    open(board([NORTHWIND]), 21)
    expect(toggle()).not.toHaveAttribute('aria-disabled')
    expect(listed()).toEqual(['Notes', 'Renewal', 'Budget', 'Region', 'Owner'])
  })

  it('turning it off shows the picker on All swimlanes and changes no order', async () => {
    open(board([ACME, lane(21, 'Northwind Traders')], false))
    await userEvent.click(toggle())
    expect(setPerLane).toHaveBeenCalledExactlyOnceWith(true)
    expect(toggle()).not.toBeChecked()
    expect(picker()).toHaveTextContent('All swimlanes (board order)')
    expect(picker()).toHaveAccessibleDescription(/^No swimlane has its own order yet\. Pick one to change its order\./)
    expect(listed()).toEqual(NAMES)
  })

  it('a refused change goes back and says so; the next try clears the message', async () => {
    setPerLane.mockRejectedValueOnce(new Error('500'))
    open(board([ACME, lane(21, 'Northwind Traders')], false))
    await userEvent.click(toggle())
    await waitFor(() => expect(alerts().join()).toContain('Couldn’t change this setting. Try again.'))
    expect(toggle()).toBeChecked()
    await userEvent.click(toggle())
    expect(alerts()).toEqual([])
    expect(toggle()).not.toBeChecked()
  })

  it('ignores a second press while the first is saving', async () => {
    const d = deferred<void>()
    setPerLane.mockReturnValueOnce(d.promise)
    open(board([ACME, lane(21, 'Northwind Traders')], false))
    await userEvent.click(toggle())
    await userEvent.click(toggle())
    expect(setPerLane).toHaveBeenCalledTimes(1)
    expect(toggle()).not.toHaveAttribute('disabled')
    await act(async () => { d.resolve() })
  })

  it('turns back on without asking when no swimlane has its own order', async () => {
    open(board([ACME, lane(21, 'Northwind Traders')]))
    await userEvent.click(toggle())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(setPerLane).toHaveBeenCalledExactlyOnceWith(false)
    expect(toggle()).toBeChecked()
  })

  it('is locked, with the picker, while a field is being edited', async () => {
    open(board([ACME, NORTHWIND]))
    await userEvent.click(screen.getByRole('button', { name: 'Edit Owner' }))
    expect(toggle()).toHaveAttribute('aria-disabled', 'true')
    expect(toggle()).toHaveAccessibleDescription("Save or cancel the field you're editing first.")
    expect(screen.getByRole('combobox', { name: /Save or cancel the field you're editing first\.$/ })).toBeDisabled()
  })
})

describe('Field order for (#1456)', () => {
  it('marks and counts lanes with their own order', () => {
    open(board([ACME, NORTHWIND]))
    expect(optionTexts(picker())).toEqual(['All swimlanes (board order)', 'Acme Corp', 'Northwind TradersOwn field order'])
    expect(picker()).toHaveAccessibleDescription(/^1 swimlane has its own order\./)
    act(() => remote.update((b) => ({ ...b, swimlanes: b.swimlanes.map((l) => ({ ...l, custom_field_order: [2] })) })))
    expect(picker()).toHaveAccessibleDescription(/^2 swimlanes have their own order\./)
  })

  it('a lane view shows the order, read-only tiers and no add, edit, delete or limit controls', () => {
    open(board([ACME, NORTHWIND]))
    pickOption(picker(), /^Northwind Traders/)
    expect(listed()).toEqual(['Notes', 'Renewal', 'Budget', 'Region', 'Owner'])
    const note = screen.getByTestId('swimlane-order-lane-note')
    expect(note).toHaveTextContent('Northwind Traders has its own field order. Changes here apply only to this swimlane.')
    expect(note).toHaveTextContent('Band, Details and Hidden apply to all swimlanes. Switch to All swimlanes to change them.')
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(screen.queryByTestId('swimlane-tier-summary')).toBeNull()
    expect(screen.queryByRole('button', { name: /^(Edit|Delete) |Add field/ })).toBeNull()
    expect(screen.getByRole('searchbox', { name: 'Find a field' })).toBeInTheDocument()
    expect(dnd.announce!.onDragStart({ active: { id: 5 } })).toBe('Picked up field Notes, at position 1 of 5.')
  })

  it('tells a Band row, by its handle too, that the band keeps the board order', () => {
    open(board([ACME, NORTHWIND]))
    expect(screen.queryByText(/The band keeps the board order/)).toBeNull()
    pickOption(picker(), /^Northwind Traders/)
    const notes = screen.getAllByText('Moving this changes Edit swimlane only. The band keeps the board order.')
    expect(notes).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Drag to reorder Region' })).toHaveAttribute('aria-describedby', `dnd-instructions ${notes[0].id}`)
    expect(screen.getByRole('button', { name: 'Drag to reorder Budget' })).toHaveAttribute('aria-describedby', 'dnd-instructions')
  })

  it('previews the picked lane: its values, the band in board order, the rest in its own', () => {
    open(board([ACME, NORTHWIND]))
    pickOption(picker(), /^Northwind Traders/)
    const preview = screen.getByTestId('swimlane-tier-preview')
    expect(within(preview).getByTestId('swimlane-tier-preview-band')).toHaveTextContent(/^Northwind TradersOwnerNorthwind Traders ow…Region/)
    expect(preview).toHaveTextContent('Details: Renewal, Budget')
    pickOption(picker(), /^All swimlanes/)
    expect(screen.getByTestId('swimlane-tier-preview')).toHaveTextContent('Details: Budget, Renewal')
  })

  it('previews a lane that follows the board order while All swimlanes is picked', () => {
    open(board([NORTHWIND, ACME]))
    expect(screen.getByTestId('swimlane-tier-preview-band')).toHaveTextContent(/^Acme Corp/)
  })

  it('an answer that arrives after the board went back to one order stores none', async () => {
    const d = deferred<unknown>()
    api.patchSwimlane.mockReturnValueOnce(d.promise)
    open(board([ACME, lane(21, 'Northwind Traders')]), 20)
    await drop(4, 3)
    act(() => remote.update((b) => ({ ...b, per_swimlane_field_order: false })))
    await act(async () => { d.resolve({ id: 20, custom_field_order: [1, 2, 4, 3, 5] }) })
    act(() => remote.update((b) => ({ ...b, per_swimlane_field_order: true })))
    expect(picker()).toHaveAccessibleDescription(/^No swimlane has its own order yet\./)
  })

  it('a Show error does not follow into a lane view', async () => {
    api.updateSwimlaneCustomFieldDefinition.mockRejectedValueOnce(new Error('500'))
    open(board([ACME, NORTHWIND]))
    await userEvent.click(within(screen.getByTestId('swimlane-tier-3')).getByRole('radio', { name: 'Hidden' }))
    await waitFor(() => expect(alerts().join()).toContain("Couldn't change where this field shows."))
    pickOption(picker(), 'Acme Corp')
    expect(alerts()).toEqual([])
    pickOption(picker(), /^All swimlanes/)
    expect(alerts()).toEqual([])
  })

  it('a Show change that fails while a lane is picked is reported on the way back', async () => {
    const d = deferred<unknown>()
    api.updateSwimlaneCustomFieldDefinition.mockReturnValueOnce(d.promise)
    open(board([ACME, NORTHWIND]))
    await userEvent.click(within(screen.getByTestId('swimlane-tier-3')).getByRole('radio', { name: 'Hidden' }))
    pickOption(picker(), 'Acme Corp')
    await act(async () => { d.reject(new Error('500')) })
    pickOption(picker(), /^All swimlanes/)
    expect(alerts().join()).toContain("Couldn't change where this field shows.")
  })

  it('the first drop gives the lane its own order, saved at once, and leaves the board order', async () => {
    const d = deferred<unknown>()
    api.patchSwimlane.mockReturnValueOnce(d.promise)
    open(board([ACME, NORTHWIND]))
    pickOption(picker(), 'Acme Corp')
    expect(screen.getByTestId('swimlane-order-lane-note')).toHaveTextContent('Acme Corp uses the board order. Move a field to give this swimlane its own order.')
    expect(screen.queryByRole('button', { name: 'Reset to board order' })).toBeNull()
    await drop(4, 3)
    expect(api.patchSwimlane).toHaveBeenCalledExactlyOnceWith(1, 20, { custom_field_order: [1, 2, 4, 3, 5] })
    // Shown before the server answers, with dragging off until it does.
    expect(listed()).toEqual(['Owner', 'Region', 'Renewal', 'Budget', 'Notes'])
    expect(screen.getByRole('button', { name: 'Drag to reorder Owner' })).toHaveAttribute('aria-disabled', 'true')
    await drop(1, 5)
    expect(api.patchSwimlane).toHaveBeenCalledTimes(1)
    await act(async () => { d.resolve({ id: 20, custom_field_order: [1, 2, 4, 3, 5] }) })
    expect(screen.getByRole('button', { name: 'Drag to reorder Owner' })).toHaveAttribute('aria-disabled', 'false')
    expect(screen.getByTestId('swimlane-order-lane-note')).toHaveTextContent('Acme Corp has its own field order.')
    expect(api.reorderSwimlaneCustomFields).not.toHaveBeenCalled()
    pickOption(picker(), /^All swimlanes/)
    expect(listed()).toEqual(NAMES)
  })

  it('a refused drop goes back and says so, until another lane is picked', async () => {
    api.patchSwimlane.mockRejectedValueOnce(new Error('500'))
    open(board([ACME, NORTHWIND]))
    pickOption(picker(), 'Acme Corp')
    await drop(4, 3)
    await waitFor(() => expect(alerts().join()).toContain('Couldn’t save this swimlane’s field order. Try again.'))
    expect(listed()).toEqual(NAMES)
    pickOption(picker(), /^Northwind/)
    expect(alerts()).toEqual([])
  })

  it('opens on the lane it was asked for only while lanes can have their own order', () => {
    const { unmount } = open(board([ACME, NORTHWIND]), 21)
    expect(picker()).toHaveTextContent('Northwind Traders')
    unmount()
    open(board([ACME, NORTHWIND], false), 21)
    expect(screen.queryByTestId('swimlane-order-lane-note')).toBeNull()
    expect(listed()).toEqual(NAMES)
    act(() => remote.update((b) => ({ ...b, per_swimlane_field_order: true })))
    expect(picker()).toHaveTextContent('All swimlanes (board order)')
  })

  it('falls back to All swimlanes when the picked lane is deleted elsewhere', () => {
    open(board([ACME, NORTHWIND]), 21)
    act(() => remote.update((b) => ({ ...b, swimlanes: [ACME] })))
    expect(picker()).toHaveTextContent('All swimlanes (board order)')
    expect(listed()).toEqual(NAMES)
  })

  it('says where a new field went when lanes have their own order', async () => {
    api.createSwimlaneCustomFieldDefinition.mockResolvedValue({ ...DEFS[0], id: 9, name: 'Segment', position: 5, band_visibility: 'details' })
    open(board([ACME, NORTHWIND]))
    await userEvent.click(screen.getByRole('button', { name: '+ Add field' }))
    await userEvent.type(screen.getByPlaceholderText('e.g. Account owner'), 'Segment')
    await userEvent.click(screen.getByRole('button', { name: 'Save field' }))
    await waitFor(() => expect(status()).toHaveTextContent('Segment was added to the end of the board order and to the 1 swimlane with its own order.'))
    pickOption(picker(), /^Northwind/)
    expect(status()).toBeEmptyDOMElement()
    expect(listed()).toEqual(['Notes', 'Renewal', 'Budget', 'Region', 'Owner', 'Segment'])
  })
})

describe('Resetting to the board order (#1456)', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => lane(30 + i, `Lane ${i + 1}`, [2, 1]))

  it('asks before turning one order back on; Cancel has focus and changes nothing', async () => {
    open(board([ACME, ...many(3)]))
    await userEvent.click(toggle())
    const dialog = screen.getByRole('dialog', { name: 'Reset 3 swimlanes to the board order?' })
    expect(dialog).toHaveTextContent('These swimlanes will lose their own field order and use the board order again:')
    expect(within(dialog).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Lane 1', 'Lane 2', 'Lane 3'])
    expect(dialog).toHaveTextContent('Field values and where fields show don’t change. This can’t be undone.')
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' })
    expect(cancel).toHaveFocus()
    expect(toggle()).not.toBeChecked()
    await userEvent.click(cancel)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(setPerLane).not.toHaveBeenCalled()
    expect(toggle()).not.toBeChecked()
    expect(toggle()).toHaveFocus()
  })

  it('names at most five swimlanes, then counts the rest', async () => {
    open(board(many(7)))
    await userEvent.click(toggle())
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Lane 1', 'Lane 2', 'Lane 3', 'Lane 4', 'Lane 5', 'and 2 more'])
  })

  it('confirming turns the toggle on, reports the count and returns focus to it', async () => {
    open(board([ACME, ...many(3)]))
    await userEvent.click(toggle())
    await userEvent.click(screen.getByRole('button', { name: 'Reset 3 swimlanes' }))
    expect(setPerLane).toHaveBeenCalledExactlyOnceWith(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(toggle()).toBeChecked()
    expect(toggle()).toHaveFocus()
    expect(status()).toHaveTextContent('3 swimlanes reset to the board order.')
  })

  it('stays open while saving and after a refusal, and a retry works', async () => {
    const d = deferred<void>()
    setPerLane.mockReturnValueOnce(d.promise)
    open(board([ACME, NORTHWIND]))
    await userEvent.click(toggle())
    const dialog = screen.getByRole('dialog', { name: 'Reset 1 swimlane to the board order?' })
    const confirm = within(dialog).getByRole('button', { name: 'Reset swimlane' })
    await userEvent.click(confirm)
    expect(confirm).toHaveAttribute('aria-busy', 'true')
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveAttribute('aria-disabled', 'true')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await userEvent.click(confirm)
    expect(dialog).toBeInTheDocument()
    expect(setPerLane).toHaveBeenCalledTimes(1)
    await act(async () => { d.reject(new Error('500')) })
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Couldn’t reset. Try again.')
    expect(within(dialog).getByRole('listitem')).toHaveTextContent('Northwind Traders')
    expect(toggle()).not.toBeChecked()
    await userEvent.click(confirm)
    expect(status()).toHaveTextContent('1 swimlane reset to the board order.')
    expect(toggle()).toBeChecked()
  })

  it('resets one lane from its view, then focuses the picker', async () => {
    open(board([ACME, NORTHWIND]), 21)
    await userEvent.click(screen.getByRole('button', { name: 'Reset to board order' }))
    const dialog = screen.getByRole('dialog', { name: 'Reset Northwind Traders to the board order?' })
    expect(dialog).toHaveTextContent('This swimlane will lose its own field order and use the board order again.')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reset swimlane' }))
    expect(api.patchSwimlane).toHaveBeenCalledExactlyOnceWith(1, 21, { custom_field_order: null })
    expect(status()).toHaveTextContent('Northwind Traders reset to the board order.')
    expect(listed()).toEqual(NAMES)
    expect(picker()).toHaveTextContent('Northwind Traders')
    expect(picker()).toHaveFocus()
    expect(toggle()).not.toBeChecked()
    // The next drop clears the message.
    await drop(4, 3)
    expect(status()).toBeEmptyDOMElement()
  })
})
