import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import ColumnSettingsDialog from '../components/Board/ColumnSettingsDialog'
import type { Column, CustomFieldDefinition, CustomFieldSet, Swimlane } from '../types'

let mockBoard: unknown = null
vi.mock('../contexts/BoardContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/BoardContext')>()),
  useOptionalBoardContext: () => (mockBoard ? { board: mockBoard } : null),
}))

vi.mock('../api/boards', () => ({
  updateColumn: vi.fn(),
  createCustomFieldDefinition: vi.fn(),
  saveColumnStage: vi.fn(),
  saveColumnConfiguration: vi.fn(),
  updateCustomFieldDefinition: vi.fn(),
  getStageCardCounts: vi.fn(() => Promise.resolve([])),
}))
import { createCustomFieldDefinition, getStageCardCounts, saveColumnConfiguration, saveColumnStage, updateCustomFieldDefinition } from '../api/boards'

const column: Column = {
  id: 5, uid: 'c5', name: 'Discovery', position: 1, color: '#000', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null,
  sub_columns: [{ id: 11, uid: 's11', position: 0, name: 'Doing' }, { id: 12, uid: 's12', position: 1, name: 'Ready' }],
  tracks: [{ id: 1, field_id: 41, field_uid: 'f41', name: 'Technical', position: 0 }],
} as Column
const lanes = [{ id: 3, name: 'APAC', not_applicable_field_ids: [41] }] as unknown as Swimlane[]
const defs = [{ id: 41, name: 'Technical', is_dimension: true }] as unknown as CustomFieldDefinition[]

const save = vi.mocked(saveColumnConfiguration)
const conflict409 = (conflicts: unknown) => Object.assign(new Error('409'), {
  response: { status: 409, data: { code: 'configuration_conflict', detail: 'Nothing was saved: someone else changed the same setting.', conflicts } },
})
const renderModal = (over: Partial<Parameters<typeof ColumnSettingsDialog>[0]> = {}) => render(
  <ColumnSettingsDialog boardId={9} column={column} onUpdated={vi.fn()} onClose={vi.fn()} {...over} />,
)

describe('ColumnSettingsDialog Stage section (#2278)', () => {
  it('never offers Save stage without loaded swimlanes and fields (B1)', () => {
    renderModal({ initialSection: 'stage' })
    expect(screen.getByTestId('stage-settings-unavailable')).toHaveTextContent(/can't be edited here/)
    expect(screen.queryByRole('button', { name: 'Save stage' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('stage-settings-panel')).not.toBeInTheDocument()
  })

  it('keeps phone targets at 44px: tabs and Settings controls carry max-sm:min-h-11', () => {
    renderModal({ swimlanes: lanes, customFieldDefinitions: defs })
    for (const t of screen.getAllByRole('tab')) expect(t.className).toContain('max-sm:min-h-11')
    expect(screen.getByRole('button', { name: 'Save' }).className).toContain('max-sm:min-h-11')
    expect(screen.getByRole('button', { name: 'Cancel' }).className).toContain('max-sm:min-h-11')
  })

  it('seeds lane exceptions from the lanes the caller passes, with no Save stage of its own (#3116)', () => {
    renderModal({ initialSection: 'stage', swimlanes: lanes, customFieldDefinitions: defs })
    expect(screen.getByText('APAC: Technical is not applicable')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Save stage/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('stage-saves-alone')).not.toBeInTheDocument()
    expect(screen.queryByTestId('stage-settings-footer')).not.toBeInTheDocument()
  })

  it('keeps Stage drafts across tab switches and counts them in the one Save (G2, #3116)', () => {
    renderModal({ swimlanes: lanes, customFieldDefinitions: defs })
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Discovery 2' } })
    fireEvent.click(screen.getByRole('tab', { name: /^Sub-columns & checks/ }))
    fireEvent.change(screen.getByLabelText('Sub-column 1 name'), { target: { value: 'Building' } })
    expect(screen.getByTestId('column-settings-status')).toHaveTextContent('2 unsaved changes')
    fireEvent.click(screen.getByRole('tab', { name: /^General/ }))
    fireEvent.click(screen.getByRole('tab', { name: /^Sub-columns & checks/ }))
    expect(screen.getByLabelText('Sub-column 1 name')).toHaveValue('Building')
  })

  it('saves every section in one configuration PUT with only changed fields and their base, and stays open (#3116)', async () => {
    const saved = { ...column, name: 'Discovery 2', sub_columns: [{ id: 11, uid: 's11', position: 0, name: 'Building' }, { id: 12, uid: 's12', position: 1, name: 'Ready' }] } as Column
    const remapped = [{ id: 7, gates_passed: 0, version: 3 }, { id: 8, gates_passed: 0, version: 4, archived: true }]
    save.mockReset().mockResolvedValue({ column: saved, remapped })
    const onUpdated = vi.fn(); const onClose = vi.fn()
    renderModal({ swimlanes: lanes, customFieldDefinitions: defs, onUpdated, onClose })
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Discovery 2' } })
    fireEvent.click(screen.getByRole('tab', { name: /^Sub-columns & checks/ }))
    fireEvent.change(screen.getByLabelText('Sub-column 1 name'), { target: { value: 'Building' } })
    fireEvent.change(screen.getByLabelText('New check name'), { target: { value: 'Security' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create and add' }))
    fireEvent.change(screen.getByLabelText('Check 1 name'), { target: { value: 'Tech' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('button', { name: 'Saving…' })).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('column-settings-status')).toHaveTextContent('Saving…')
    await waitFor(() => expect(screen.getByTestId('column-settings-status')).toHaveTextContent('Saved · 1 card and 1 archived card moved to Building'))
    expect(save).toHaveBeenCalledTimes(1)
    const [boardId, colId, body] = save.mock.calls[0]
    expect([boardId, colId]).toEqual([9, 5])
    expect(body.column).toEqual({ name: 'Discovery 2' })
    expect(body.base).toEqual({
      column: { name: 'Discovery' },
      stage: { sub_columns: [{ id: 11, name: 'Doing' }, { id: 12, name: 'Ready' }], tracks: [41], not_applicable: [{ swimlane_id: 3, field_id: 41 }] },
    })
    const ref = (body.stage!.tracks as (number | string)[])[1]
    expect(typeof ref).toBe('string')
    expect(body.stage).toEqual({
      sub_columns: [{ id: 11, name: 'Building' }, { id: 12, name: 'Ready' }],
      tracks: [41, ref],
      not_applicable: [{ swimlane_id: 3, field_id: 41 }],
    })
    expect(body.tracks_fields).toEqual([{ ref, name: 'Security' }, { id: 41, name: 'Tech' }])
    // Nothing is created, renamed or saved outside the one request.
    expect(createCustomFieldDefinition).not.toHaveBeenCalled()
    expect(updateCustomFieldDefinition).not.toHaveBeenCalled()
    expect(saveColumnStage).not.toHaveBeenCalled()
    // The dialog stays open; the draft re-bases and the board gets the column (and every remap) on close.
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByTestId('column-settings-edited-general')).not.toBeInTheDocument()
    expect(screen.queryByTestId('column-settings-edited-stage')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Sub-column 1 name')).toHaveValue('Building')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onUpdated).toHaveBeenCalledWith({ ...saved, remapped })
    expect(onClose).toHaveBeenCalled()
  })

  it('a second save reads its base from the column the first save returned (#3116)', async () => {
    const saved = { ...column, name: 'Discovery 2' } as Column
    save.mockReset().mockResolvedValue({ column: saved, remapped: [] })
    renderModal({ swimlanes: lanes, customFieldDefinitions: defs })
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Discovery 2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByTestId('column-settings-status')).toHaveTextContent(/^Saved$/))
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Discovery 3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(save.mock.calls[1][2]).toEqual({ column: { name: 'Discovery 3' }, base: { column: { name: 'Discovery 2' } } })
  })

  it('Save with nothing changed closes without a request', () => {
    save.mockReset()
    const onClose = vi.fn()
    renderModal({ swimlanes: lanes, customFieldDefinitions: defs, onClose })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('names the card count on Save when a stage edit moves cards, active and archived apart (#3116)', async () => {
    vi.mocked(getStageCardCounts).mockResolvedValueOnce([{ id: 11, cards: 0, archived_cards: 0 }, { id: 12, cards: 2, archived_cards: 1 }])
    renderModal({ initialSection: 'stage', swimlanes: lanes, customFieldDefinitions: defs })
    await waitFor(() => expect(getStageCardCounts).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Remove all sub-columns' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save and move 3 cards' })).toBeInTheDocument())
    expect(screen.getByTestId('stage-consequences')).toHaveTextContent('2 cards and 1 archived card will move from Ready back to the plain Discovery column.')
  })

  it('a failed save marks each edited section Not saved and keeps the draft (#3116)', async () => {
    save.mockReset().mockRejectedValue(Object.assign(new Error('500'), { response: { status: 500, data: {} } }))
    const onClose = vi.fn()
    renderModal({ swimlanes: lanes, customFieldDefinitions: defs, onClose })
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Discovery 2' } })
    fireEvent.click(screen.getByRole('tab', { name: /^Sub-columns & checks/ }))
    fireEvent.change(screen.getByLabelText('Sub-column 1 name'), { target: { value: 'Building' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByTestId('column-settings-status')).toHaveTextContent('Nothing was saved. Something went wrong. Try again. Your edits are kept.'))
    expect(screen.getByTestId('column-settings-not-saved-general')).toHaveTextContent('Not saved')
    expect(screen.getByTestId('column-settings-not-saved-stage')).toHaveTextContent('Not saved')
    expect(screen.queryByTestId('column-settings-not-saved-limits')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Sub-column 1 name')).toHaveValue('Building')
    expect(onClose).not.toHaveBeenCalled()
    // Focus stays on Save (busy, never disabled), so a retry is one key away.
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled()
  })

  it('a 400 names the server message, section-keyed', async () => {
    save.mockReset().mockRejectedValue(Object.assign(new Error('400'), { response: { status: 400, data: { stage: { sub_columns: ['Sub-column names must be different.'] } } } }))
    renderModal({ initialSection: 'stage', swimlanes: lanes, customFieldDefinitions: defs })
    fireEvent.change(screen.getByLabelText('Sub-column 1 name'), { target: { value: 'Building' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByTestId('column-settings-status')).toHaveTextContent('Nothing was saved. Sub-column names must be different. Your edits are kept.'))
  })

  it('a 409 names their value and yours, marks the section, keeps the draft, and Save again sends their value as base (#3116)', async () => {
    save.mockReset().mockRejectedValueOnce(conflict409({
      column: { name: { current: 'Theirs', base: 'Discovery' } },
      stage: { sub_columns: { current: [{ id: 11, name: 'Triage' }, { id: 12, name: 'Ready' }], base: [{ id: 11, name: 'Doing' }, { id: 12, name: 'Ready' }] } },
    })).mockResolvedValueOnce({ column: { ...column, name: 'Mine' }, remapped: [] })
    renderModal({ swimlanes: lanes, customFieldDefinitions: defs })
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('tab', { name: /^Sub-columns & checks/ }))
    fireEvent.change(screen.getByLabelText('Sub-column 1 name'), { target: { value: 'Building' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const status = screen.getByTestId('column-settings-status')
    await waitFor(() => expect(status).toHaveTextContent('Nothing was saved: someone else changed the same setting.'))
    expect(status).toHaveTextContent('Name: theirs Theirs, yours Mine.')
    expect(status).toHaveTextContent('Sub-columns: theirs Triage, Ready, yours Building, Ready.')
    expect(screen.getByTestId('column-settings-not-saved-general')).toBeInTheDocument()
    expect(screen.getByTestId('column-settings-not-saved-stage')).toBeInTheDocument()
    expect(screen.getByLabelText('Sub-column 1 name')).toHaveValue('Building')
    fireEvent.click(screen.getByRole('button', { name: 'Save again' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(save.mock.calls[1][2].base).toEqual({
      column: { name: 'Theirs' },
      stage: { sub_columns: [{ id: 11, name: 'Triage' }, { id: 12, name: 'Ready' }], tracks: [41], not_applicable: [{ swimlane_id: 3, field_id: 41 }] },
    })
  })

  it('a network failure blames the connection, and the next edit clears the failure', async () => {
    save.mockReset().mockRejectedValue(new Error('Network Error'))
    renderModal({ swimlanes: lanes, customFieldDefinitions: defs })
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Discovery 2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const status = screen.getByTestId('column-settings-status')
    await waitFor(() => expect(status).toHaveTextContent('Nothing was saved. Check your connection and try again. Your edits are kept.'))
    expect(screen.getByTestId('column-settings-not-saved-general')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Discovery 3' } })
    expect(status).toHaveTextContent('1 unsaved change')
    expect(screen.queryByTestId('column-settings-not-saved-general')).not.toBeInTheDocument()
    expect(screen.getByTestId('column-settings-edited-general')).toBeInTheDocument()
  })

  it('a board update after an edit does not become its base, so the save can still conflict (#3116)', async () => {
    save.mockReset().mockResolvedValue({ column: { ...column, name: 'Mine' }, remapped: [] })
    const { rerender } = renderModal({ swimlanes: lanes, customFieldDefinitions: defs })
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('tab', { name: /^Sub-columns & checks/ }))
    fireEvent.change(screen.getByLabelText('Sub-column 1 name'), { target: { value: 'Building' } })
    // Another admin renames the column and its first sub-column after these edits.
    const theirs = { ...column, name: 'Theirs', sub_columns: [{ id: 11, uid: 's11', position: 0, name: 'Triage' }, { id: 12, uid: 's12', position: 1, name: 'Ready' }] } as Column
    rerender(<ColumnSettingsDialog boardId={9} column={theirs} onUpdated={vi.fn()} onClose={vi.fn()} swimlanes={lanes} customFieldDefinitions={defs} />)
    expect(screen.getByTestId('column-settings-conflict')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save.mock.calls[0][2].base).toEqual({
      column: { name: 'Discovery' },
      stage: { sub_columns: [{ id: 11, name: 'Doing' }, { id: 12, name: 'Ready' }], tracks: [41], not_applicable: [{ swimlane_id: 3, field_id: 41 }] },
    })
  })

  it('a lane exception changed elsewhere raises the banner over a dirty Stage, keeps the seen base, and a 409 names it (#3116)', async () => {
    save.mockReset().mockRejectedValueOnce(conflict409({
      stage: { not_applicable: { current: [], base: [{ swimlane_id: 3, field_id: 41 }] } },
    })).mockResolvedValueOnce({ column, remapped: [] })
    const { rerender } = renderModal({ initialSection: 'stage', swimlanes: lanes, customFieldDefinitions: defs })
    fireEvent.change(screen.getByLabelText('Sub-column 1 name'), { target: { value: 'Building' } })
    // Another admin removes APAC's exception: only the lanes change, the column does not.
    const cleared = [{ id: 3, name: 'APAC', not_applicable_field_ids: [] }] as unknown as Swimlane[]
    rerender(<ColumnSettingsDialog boardId={9} column={column} onUpdated={vi.fn()} onClose={vi.fn()} initialSection="stage" swimlanes={cleared} customFieldDefinitions={defs} />)
    expect(screen.getByTestId('column-settings-conflict')).toHaveTextContent('Save would replace the other change to Sub-columns & checks.')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save.mock.calls[0][2].base?.stage?.not_applicable).toEqual([{ swimlane_id: 3, field_id: 41 }])
    expect(save.mock.calls[0][2].stage?.not_applicable).toEqual([{ swimlane_id: 3, field_id: 41 }])
    const status = screen.getByTestId('column-settings-status')
    await waitFor(() => expect(status).toHaveTextContent('Lane exceptions: theirs none, yours 1 exception.'))
    fireEvent.click(screen.getByRole('button', { name: 'Save again' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(save.mock.calls[1][2].base?.stage?.not_applicable).toEqual([])
  })

  it('an edit made while the save is in flight survives it and stays unsaved (#3116)', async () => {
    let resolve: (v: Awaited<ReturnType<typeof saveColumnConfiguration>>) => void = () => {}
    save.mockReset().mockReturnValueOnce(new Promise((r) => { resolve = r }))
    renderModal({ swimlanes: lanes, customFieldDefinitions: defs })
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Mine too' } })
    await act(async () => { resolve({ column: { ...column, name: 'Mine' } as Column, remapped: [] }) })
    expect(screen.getByLabelText('Name *')).toHaveValue('Mine too')
    expect(screen.getByTestId('column-settings-status')).toHaveTextContent('1 unsaved change')
  })

  it('a tracks conflict names a new track and a renamed one as the panel shows them; Save again keeps the card count (#3116)', async () => {
    vi.mocked(getStageCardCounts).mockResolvedValueOnce([{ id: 11, cards: 0, archived_cards: 0 }, { id: 12, cards: 1, archived_cards: 0 }])
    save.mockReset().mockRejectedValueOnce(conflict409({ stage: { tracks: { current: [], base: [41] } } }))
    renderModal({ initialSection: 'stage', swimlanes: lanes, customFieldDefinitions: defs })
    await waitFor(() => expect(getStageCardCounts).toHaveBeenCalled())
    fireEvent.change(screen.getByLabelText('Check 1 name'), { target: { value: 'Tech' } })
    fireEvent.change(screen.getByLabelText('New check name'), { target: { value: 'Security' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create and add' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove all sub-columns' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Save and move 1 card' }))
    await waitFor(() => expect(screen.getByTestId('column-settings-status')).toHaveTextContent('Checks: theirs none, yours Tech, Security.'))
    expect(screen.getByRole('button', { name: 'Save again and move 1 card' })).toBeInTheDocument()
  })

  it('blocks Save while the stage draft is invalid and says why', () => {
    renderModal({ initialSection: 'stage', swimlanes: lanes, customFieldDefinitions: defs })
    fireEvent.change(screen.getByLabelText('Sub-column 1 name'), { target: { value: 'Ready' } })
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByTestId('column-settings-status')).toHaveTextContent('Sub-columns & checks: Sub-column names must be different.')
  })
})

describe('ColumnSettingsDialog Stage section: re-applied requirements honor field-set scope (#2836)', () => {
  const ship = {
    ...column, id: 6, uid: 'c6', name: 'Ship', position: 2, sub_columns: [], tracks: [],
    entry_enforcement: 'block',
    entry_requirements: [{ uid: 'r1', field_uid: 'f41', field_set_uid: null, operator: 'satisfied', operand: null, position: 0 }],
  } as unknown as Column
  const setDefs = [{ id: 41, uid: 'f41', name: 'Technical', is_dimension: true, field_set: 5 }] as unknown as CustomFieldDefinition[]
  const setsFor = (swimlanes: number[]) => [{ id: 5, uid: 's5', scope: 'swimlanes', swimlanes }] as unknown as CustomFieldSet[]

  it('warns when the field set covers the marked lane, and not when it excludes it', () => {
    mockBoard = { columns: [column, ship], custom_field_sets: setsFor([3]) }
    const { unmount } = renderModal({ initialSection: 'stage', swimlanes: lanes, customFieldDefinitions: setDefs })
    fireEvent.click(screen.getByRole('button', { name: 'Remove check Technical' }))
    expect(screen.getByTestId('stage-reapplied-requirements')).toBeInTheDocument()
    unmount()
    mockBoard = { columns: [column, ship], custom_field_sets: setsFor([4]) }
    renderModal({ initialSection: 'stage', swimlanes: lanes, customFieldDefinitions: setDefs })
    fireEvent.click(screen.getByRole('button', { name: 'Remove check Technical' }))
    expect(screen.queryByTestId('stage-reapplied-requirements')).not.toBeInTheDocument()
    mockBoard = null
  })

  it('a change to Stage elsewhere re-seeds a clean Stage panel without moving focus (#3115)', () => {
    const { rerender } = renderModal({ initialSection: 'stage', swimlanes: lanes, customFieldDefinitions: defs })
    expect(screen.getByLabelText('Sub-column 1 name')).toHaveValue('Doing')
    const changed = { ...column, sub_columns: [{ id: 11, uid: 's11', position: 0, name: 'Triage' }, { id: 12, uid: 's12', position: 1, name: 'Ready' }] } as Column
    rerender(<ColumnSettingsDialog boardId={9} column={changed} onUpdated={vi.fn()} onClose={vi.fn()} initialSection="stage" swimlanes={lanes} customFieldDefinitions={defs} />)
    expect(screen.getByLabelText('Sub-column 1 name')).toHaveValue('Triage')
    expect(screen.queryByTestId('column-settings-conflict')).not.toBeInTheDocument()
    expect(document.activeElement).not.toBe(screen.getByRole('tab', { name: /^Sub-columns & checks/ }))
  })

  it('a change to Stage elsewhere keeps a dirty Stage panel and says so (#3115)', () => {
    const { rerender } = renderModal({ initialSection: 'stage', swimlanes: lanes, customFieldDefinitions: defs })
    fireEvent.change(screen.getByLabelText('Sub-column 1 name'), { target: { value: 'Building' } })
    const changed = { ...column, sub_columns: [{ id: 11, uid: 's11', position: 0, name: 'Triage' }, { id: 12, uid: 's12', position: 1, name: 'Ready' }] } as Column
    rerender(<ColumnSettingsDialog boardId={9} column={changed} onUpdated={vi.fn()} onClose={vi.fn()} initialSection="stage" swimlanes={lanes} customFieldDefinitions={defs} />)
    expect(screen.getByLabelText('Sub-column 1 name')).toHaveValue('Building')
    expect(screen.getByTestId('column-settings-conflict')).toHaveTextContent('Save would replace the other change to Sub-columns & checks.')
    // An unrelated change (the name) never touches Stage.
    rerender(<ColumnSettingsDialog boardId={9} column={{ ...changed, name: 'Renamed' }} onUpdated={vi.fn()} onClose={vi.fn()} initialSection="stage" swimlanes={lanes} customFieldDefinitions={defs} />)
    expect(screen.getByLabelText('Sub-column 1 name')).toHaveValue('Building')
  })

  describe('on a phone', () => {
    beforeEach(() => {
      window.matchMedia = vi.fn((query: string) => ({
        matches: query === '(max-width: 639px)' || query === '(max-width: 1023px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
      })) as unknown as typeof window.matchMedia
    })
    afterEach(() => { Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined }) })

    it('"Sections" hides the panel without unmounting it, so Stage edits survive, and focus follows the swap (#3115)', () => {
      renderModal({ swimlanes: lanes, customFieldDefinitions: defs })
      const stageTab = screen.getByRole('tab', { name: /^Sub-columns & checks/ })
      fireEvent.click(stageTab)
      expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Sub-columns & checks' }))
      fireEvent.change(screen.getByLabelText('Sub-column 1 name'), { target: { value: 'Building' } })
      fireEvent.click(screen.getByRole('button', { name: 'Sections' }))
      expect(screen.getByTestId('stage-section').closest('[hidden]')).not.toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Sub-columns & checks/ }))
      expect(screen.getByTestId('column-settings-edited-stage')).toHaveTextContent('Edited')
      fireEvent.click(screen.getByRole('tab', { name: /^Sub-columns & checks/ }))
      expect(screen.getByLabelText('Sub-column 1 name')).toHaveValue('Building')
    })
  })
})
