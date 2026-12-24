// #3115: one column menu and a single Column settings dialog (phase 1).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, act, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ColumnSettingsDialog from '../components/Board/ColumnSettingsDialog'
import ColumnHeader from '../components/Board/ColumnHeader'
import {
  changeCountOf, columnDraftReducer, dirtySectionsOf, draftPolicy, initColumnDraft,
} from '../hooks/useColumnDraft'
import type { Column } from '../types'
import { staleClockColumnNote } from '../utils/staleness'

vi.mock('../api/boards', () => ({
  updateColumn: vi.fn(),
  getStageCardCounts: vi.fn(),
  saveColumnStage: vi.fn(),
  saveColumnConfiguration: vi.fn(),
  createCustomFieldDefinition: vi.fn(),
  updateCustomFieldDefinition: vi.fn(),
}))
import { getStageCardCounts, saveColumnConfiguration, updateColumn } from '../api/boards'

function makeColumn(over: Partial<Column> = {}): Column {
  return {
    id: 5, board: 1, name: 'Review', position: 2, color: '#3b82f6', wip_limit: 4, weight_limit: null,
    allow_card_creation: true, is_done: false, policy: { entry: ['Has tests'], done: ['Merged'], mode: 'advisory' },
    staleness_threshold_days: null, never_stale: false,
    sub_columns: [{ id: 1, name: 'Doing', position: 0 }, { id: 2, name: 'Done', position: 1 }],
    ...over,
  } as unknown as Column
}

const props = (over: Partial<React.ComponentProps<typeof ColumnSettingsDialog>> = {}) => ({
  boardId: 1, column: makeColumn(), onUpdated: vi.fn(), onClose: vi.fn(), swimlanes: [], customFieldDefinitions: [], ...over,
})

beforeEach(() => { vi.clearAllMocks() })

describe('useColumnDraft reducer (#3115)', () => {
  it('reports dirty sections and counts each changed field', () => {
    let s = initColumnDraft(makeColumn())
    expect(dirtySectionsOf(s)).toEqual([])
    expect(changeCountOf(s)).toBe(0)
    s = columnDraftReducer(s, { type: 'edit', section: 'general', patch: { name: 'QA', color: '#000000' } })
    s = columnDraftReducer(s, { type: 'edit', section: 'completion', patch: { isDone: true } })
    expect(dirtySectionsOf(s)).toEqual(['general', 'completion'])
    expect(changeCountOf(s)).toBe(3)
    // Typing a value back clears the section.
    s = columnDraftReducer(s, { type: 'edit', section: 'completion', patch: { isDone: false } })
    expect(dirtySectionsOf(s)).toEqual(['general'])
  })

  it('compares criteria by saved text, not by row keys or blank rows', () => {
    let s = initColumnDraft(makeColumn())
    s = columnDraftReducer(s, { type: 'edit', section: 'entering', patch: { entry: [{ key: 999, text: ' Has tests ' }, { key: 1000, text: '' }] } })
    expect(dirtySectionsOf(s)).toEqual([])
  })

  it('a board update merges: unedited sections take the new values, edited ones keep the draft, and it flags the conflict', () => {
    let s = initColumnDraft(makeColumn())
    s = columnDraftReducer(s, { type: 'edit', section: 'limits', patch: { wipLimit: '9' } })
    s = columnDraftReducer(s, { type: 'columnChanged', column: makeColumn({ name: 'Code review', wip_limit: 6, policy: { v: 1, entry: ['New rule'], done: [], mode: 'confirm' } }) })
    expect(s.conflict).toBe(true)
    expect(s.draft.general.name).toBe('Code review')
    expect(s.draft.entering.mode).toBe('confirm')
    expect(s.draft.entering.entry.map((c) => c.text)).toEqual(['New rule'])
    expect(s.draft.limits.wipLimit).toBe('9')
    expect(dirtySectionsOf(s)).toEqual(['limits'])
  })

  it('merges per field inside an edited section, so Save never sends back another admin\'s change (regression-check)', () => {
    let s = initColumnDraft(makeColumn({ policy: { v: 1, entry: [], done: ['old'], mode: 'advisory' } }))
    // This admin toggles only Count as completed and edits only the WIP limit...
    s = columnDraftReducer(s, { type: 'edit', section: 'completion', patch: { isDone: true } })
    s = columnDraftReducer(s, { type: 'edit', section: 'limits', patch: { wipLimit: '9' } })
    // ...while another admin changes the Definition of done and the stale days.
    s = columnDraftReducer(s, { type: 'columnChanged', column: makeColumn({ staleness_threshold_days: 9, policy: { v: 1, entry: [], done: ['new from other admin'], mode: 'advisory' } }) })
    expect(s.conflict).toBe(true)
    expect(s.draft.completion.isDone).toBe(true)
    expect(s.draft.completion.done.map((c) => c.text)).toEqual(['new from other admin'])
    expect(s.draft.limits.wipLimit).toBe('9')
    expect(s.draft.limits.staleDays).toBe(s.base.limits.staleDays)
    expect(s.draft.limits.neverStale).toBe(s.base.limits.neverStale)
    // Only this admin's two fields are changes; the policy to save is the other admin's.
    expect(changeCountOf(s)).toBe(2)
    expect(draftPolicy(s.draft)).toEqual(draftPolicy(s.base))
  })

  it('a board update with a clean draft takes the new values without a conflict', () => {
    let s = initColumnDraft(makeColumn())
    s = columnDraftReducer(s, { type: 'columnChanged', column: makeColumn({ name: 'Renamed' }) })
    expect(s.conflict).toBe(false)
    expect(s.draft.general.name).toBe('Renamed')
  })

  it('a save\'s rebase keeps fields edited while it was in flight, and replaces only what it sent (#3116)', () => {
    let s = initColumnDraft(makeColumn())
    s = columnDraftReducer(s, { type: 'edit', section: 'general', patch: { name: 'QA' } })
    const sent = s.draft
    // Typed while the PUT was pending: a longer name and a WIP limit.
    s = columnDraftReducer(s, { type: 'edit', section: 'general', patch: { name: 'QA team' } })
    s = columnDraftReducer(s, { type: 'edit', section: 'limits', patch: { wipLimit: '9' } })
    s = columnDraftReducer(s, { type: 'rebase', column: makeColumn({ name: 'QA', color: '#123456' }), sent })
    expect(s.base.general.name).toBe('QA')
    expect(s.draft.general).toMatchObject({ name: 'QA team', color: '#123456' })
    expect(s.draft.limits.wipLimit).toBe('9')
    expect(s.conflict).toBe(false)
    expect(dirtySectionsOf(s)).toEqual(['general', 'limits'])
    // Without `sent` (nothing in flight) the saved column is the whole draft.
    s = columnDraftReducer(s, { type: 'rebase', column: makeColumn({ name: 'QA' }) })
    expect(changeCountOf(s)).toBe(0)
  })

  it('an identical board update is a no-op', () => {
    const s = initColumnDraft(makeColumn())
    expect(columnDraftReducer(s, { type: 'columnChanged', column: makeColumn() })).toBe(s)
  })

  it('draftPolicy joins Entering and Completion into the one policy', () => {
    let s = initColumnDraft(makeColumn())
    s = columnDraftReducer(s, { type: 'edit', section: 'completion', patch: { done: [] } })
    expect(draftPolicy(s.draft)).toMatchObject({ entry: ['Has tests'], done: [], mode: 'advisory' })
  })
})

describe('ColumnSettingsDialog (#3115)', () => {
  it('shows each section with its current value in the rail, and marks edited ones with text', async () => {
    const user = userEvent.setup()
    render(<ColumnSettingsDialog {...props()} />)
    expect(screen.getByRole('dialog', { name: 'Column settings' })).toBeInTheDocument()
    expect(screen.getByTestId('column-settings-value-general')).toHaveTextContent('Review')
    expect(screen.getByTestId('column-settings-value-limits')).toHaveTextContent('WIP 4')
    expect(screen.getByTestId('column-settings-value-entering')).toHaveTextContent('1 criterion')
    expect(screen.getByTestId('column-settings-value-completion')).toHaveTextContent('Not completed')
    expect(screen.getByTestId('column-settings-value-stage')).toHaveTextContent('2 sub-columns')
    await user.clear(screen.getByLabelText('Name *'))
    await user.type(screen.getByLabelText('Name *'), 'QA')
    expect(screen.getByTestId('column-settings-edited-general')).toHaveTextContent('Edited')
    expect(screen.queryByTestId('column-settings-edited-limits')).toBeNull()
    expect(screen.getByTestId('column-settings-status')).toHaveTextContent('1 unsaved change')
  })

  it('saves General, Limits, Entering and Completion in one configuration PUT (#3116)', async () => {
    const user = userEvent.setup()
    vi.mocked(saveColumnConfiguration).mockResolvedValue({ column: makeColumn({ name: 'QA', wip_limit: 7, is_done: true }), remapped: [] })
    const p = props()
    render(<ColumnSettingsDialog {...p} />)
    await user.clear(screen.getByLabelText('Name *'))
    await user.type(screen.getByLabelText('Name *'), 'QA')
    await user.click(screen.getByRole('tab', { name: /Limits & aging/ }))
    await user.clear(screen.getByLabelText('WIP limit'))
    await user.type(screen.getByLabelText('WIP limit'), '7')
    await user.click(screen.getByRole('tab', { name: /Completion/ }))
    await user.click(screen.getByRole('checkbox', { name: 'Count as completed' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(saveColumnConfiguration).toHaveBeenCalledTimes(1)
    expect(updateColumn).not.toHaveBeenCalled()
    // Only the changed fields, each with the value it was edited from; the unchanged policy is not sent.
    expect(vi.mocked(saveColumnConfiguration).mock.calls[0][2]).toEqual({
      column: { name: 'QA', wip_limit: 7, is_done: true },
      base: { column: { name: 'Review', wip_limit: 4, is_done: false } },
    })
    // The dialog stays open on success; the board gets the saved column on close.
    expect(await screen.findByText(/^Saved$/)).toBeInTheDocument()
    expect(p.onUpdated).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(p.onUpdated).toHaveBeenCalled()
  })

  it('Count as completed says past flow metrics are recalculated', async () => {
    const user = userEvent.setup()
    render(<ColumnSettingsDialog {...props()} />)
    await user.click(screen.getByRole('tab', { name: /Completion/ }))
    expect(screen.getByTestId('column-settings-done-help')).toHaveTextContent('recalculates past cycle time, lead time, throughput and the flow chart')
  })

  it.each([
    ['Escape', async (user: ReturnType<typeof userEvent.setup>) => { await user.keyboard('{Escape}') }],
    ['Close', async (user: ReturnType<typeof userEvent.setup>) => { await user.click(screen.getByRole('button', { name: 'Close' })) }],
    ['Cancel', async (user: ReturnType<typeof userEvent.setup>) => { await user.click(screen.getByRole('button', { name: 'Cancel' })) }],
  ])('%s with unsaved edits asks "Discard unsaved changes?" with focus on Keep editing', async (_label, act_) => {
    const user = userEvent.setup()
    const p = props()
    render(<ColumnSettingsDialog {...p} />)
    await user.type(screen.getByLabelText('Name *'), 'x')
    await act_(user)
    expect(screen.getByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep editing' })).toHaveFocus()
    expect(p.onClose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(p.onClose).toHaveBeenCalledTimes(1)
  })

  it('the backdrop with unsaved edits asks first, and Keep editing keeps the draft', async () => {
    const user = userEvent.setup()
    const p = props()
    render(<ColumnSettingsDialog {...p} />)
    await user.type(screen.getByLabelText('Name *'), 'x')
    await user.click(screen.getByRole('presentation'))
    expect(screen.getByText('Discard unsaved changes?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(screen.queryByText('Discard unsaved changes?')).toBeNull()
    expect(screen.getByLabelText('Name *')).toHaveValue('Reviewx')
    expect(p.onClose).not.toHaveBeenCalled()
  })

  it('Keep editing returns focus to the control that held it, else to the panel (#3115)', async () => {
    const user = userEvent.setup()
    render(<ColumnSettingsDialog {...props()} />)
    await user.type(screen.getByLabelText('Name *'), 'x')
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    await user.click(cancel)
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(document.activeElement).toBe(cancel)
    // Escape on the prompt cancels it the same way.
    await user.click(cancel)
    await user.keyboard('{Escape}')
    expect(screen.queryByText('Discard unsaved changes?')).toBeNull()
    expect(document.activeElement).toBe(cancel)
    // The control that held focus is gone (the backdrop leaves focus on the body): the panel takes it.
    ;(document.activeElement as HTMLElement).blur()
    await user.click(screen.getByRole('presentation'))
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(document.activeElement).toBe(screen.getByRole('tabpanel'))
  })

  it('rail: the value line lifts to fg-secondary on the selected and hovered rows, and Edited sits on an opaque chip (#3115 dark AA)', async () => {
    const user = userEvent.setup()
    render(<ColumnSettingsDialog {...props()} />)
    expect(screen.getByTestId('column-settings-value-general').className).toContain('text-fg-secondary')
    expect(screen.getByTestId('column-settings-value-limits').className).toContain('group-hover:text-fg-secondary')
    expect(screen.getByRole('tab', { name: /Limits & aging/ }).className).toContain('group')
    await user.type(screen.getByLabelText('Name *'), 'x')
    expect(screen.getByTestId('column-settings-edited-general').className).toContain('bg-surface')
  })

  it('every fieldset in the Entering section is min-w-0, so the phone sheet never widens past the viewport', async () => {
    const user = userEvent.setup()
    render(<ColumnSettingsDialog {...props()} />)
    await user.click(screen.getByRole('tab', { name: /Entering this column/ }))
    const sets = screen.getByRole('tabpanel').querySelectorAll('fieldset')
    expect(sets.length).toBeGreaterThan(0)
    for (const f of sets) expect(f.className).toContain('min-w-0')
  })

  it('the "changed elsewhere" live region is mounted empty and filled on the change (#3115)', () => {
    const p = props()
    const { rerender } = render(<ColumnSettingsDialog {...p} />)
    const region = screen.getByTestId('column-settings-conflict-region')
    expect(region).toHaveAttribute('role', 'status')
    expect(region).toBeEmptyDOMElement()
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'QA' } })
    rerender(<ColumnSettingsDialog {...p} column={makeColumn({ name: 'Code review' })} />)
    expect(region).toHaveTextContent('This column changed elsewhere')
  })

  it('the Board settings link asks first, then closes and opens Rules on Discard', async () => {
    const user = userEvent.setup()
    const onOpenBoardRules = vi.fn()
    const p = props({ onOpenBoardRules, requirementsSummary: 'Block, every swimlane' })
    render(<ColumnSettingsDialog {...p} />)
    await user.type(screen.getByLabelText('Name *'), 'x')
    await user.click(screen.getByRole('tab', { name: /Entering this column/ }))
    expect(screen.getByTestId('column-settings-requirements')).toHaveTextContent('Block, every swimlane')
    expect(screen.getByText('Not enforced')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit in Board settings › Rules' }))
    expect(onOpenBoardRules).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Keep editing' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(p.onClose).toHaveBeenCalled()
    expect(onOpenBoardRules).toHaveBeenCalled()
  })

  it('closes without asking when nothing changed', async () => {
    const user = userEvent.setup()
    const p = props()
    render(<ColumnSettingsDialog {...p} />)
    await user.keyboard('{Escape}')
    expect(p.onClose).toHaveBeenCalled()
    expect(updateColumn).not.toHaveBeenCalled()
    expect(saveColumnConfiguration).not.toHaveBeenCalled()
  })

  it('a board update while the draft is dirty says "This column changed elsewhere"', async () => {
    const user = userEvent.setup()
    const p = props()
    const { rerender } = render(<ColumnSettingsDialog {...p} />)
    await user.click(screen.getByRole('tab', { name: /Limits & aging/ }))
    await user.clear(screen.getByLabelText('WIP limit'))
    await user.type(screen.getByLabelText('WIP limit'), '9')
    rerender(<ColumnSettingsDialog {...p} column={makeColumn({ name: 'Code review', wip_limit: 2 })} />)
    expect(screen.getByTestId('column-settings-conflict')).toHaveTextContent('This column changed elsewhere')
    expect(screen.getByLabelText('WIP limit')).toHaveValue('9')
    expect(screen.getByTestId('column-settings-value-general')).toHaveTextContent('Code review')
  })

  it('rail: arrows, Home and End move focus; Enter opens the section', async () => {
    const user = userEvent.setup()
    render(<ColumnSettingsDialog {...props({ initialSection: 'general' })} />)
    const general = screen.getByRole('tab', { name: /General/ })
    general.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('tab', { name: /Limits & aging/ })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: /Sub-columns & checks/ })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(general).toHaveFocus()
    await user.keyboard('{ArrowUp}{Enter}')
    expect(screen.getByRole('tab', { name: /Sub-columns & checks/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('stage-section')).toBeVisible()
  })

  it('has no Delete button', () => {
    render(<ColumnSettingsDialog {...props()} />)
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull()
  })
})

describe('ColumnSettingsDialog read-only member form (#3115)', () => {
  it('hides the Stage section from a member when the column has no sub-columns and no tracks (#3289)', () => {
    render(<ColumnSettingsDialog {...props({ readOnly: true, column: makeColumn({ sub_columns: [], tracks: [] } as Partial<Column>) })} />)
    expect(screen.queryByRole('tab', { name: /Sub-columns & checks/ })).toBeNull()
    expect(screen.getAllByRole('tab')).toHaveLength(4)
  })
  it('keeps the Stage section for a member when the column has tracks (#3289)', () => {
    const tracks = [{ id: 1, field_id: 9, field_uid: 'f9', name: 'Design', position: 0 }]
    render(<ColumnSettingsDialog {...props({ readOnly: true, column: makeColumn({ sub_columns: [], tracks } as Partial<Column>) })} />)
    expect(screen.getByRole('tab', { name: /Sub-columns & checks/ })).toBeInTheDocument()
  })
  it('opens on General when a deep link asks a member for a hidden Stage (#3289)', () => {
    render(<ColumnSettingsDialog {...props({ readOnly: true, initialSection: 'stage', column: makeColumn({ sub_columns: [], tracks: [] } as Partial<Column>) })} />)
    expect(screen.getByRole('tab', { name: /General/ })).toHaveAttribute('aria-selected', 'true')
  })
  it('moves a member off Stage when a live update removes its last track (#3289)', async () => {
    const tracks = [{ id: 1, field_id: 9, field_uid: 'f9', name: 'Design', position: 0 }]
    const user = userEvent.setup()
    const { rerender } = render(<ColumnSettingsDialog {...props({ readOnly: true, column: makeColumn({ sub_columns: [], tracks } as Partial<Column>) })} />)
    await user.click(screen.getByRole('tab', { name: /Sub-columns & checks/ }))
    rerender(<ColumnSettingsDialog {...props({ readOnly: true, column: makeColumn({ sub_columns: [], tracks: [] } as Partial<Column>) })} />)
    expect(screen.queryByRole('tab', { name: /Sub-columns & checks/ })).toBeNull()
    expect(screen.getByRole('tab', { name: /General/ })).toHaveAttribute('aria-selected', 'true')
  })
  it('an admin still sees Stage on a column with neither (#3289)', () => {
    render(<ColumnSettingsDialog {...props({ column: makeColumn({ sub_columns: [], tracks: [] } as Partial<Column>) })} />)
    expect(screen.getByRole('tab', { name: /Sub-columns & checks/ })).toBeInTheDocument()
  })
  it('shows values without edit controls, no Board settings link, no Save, and never asks for stage card counts', async () => {
    const user = userEvent.setup()
    render(<ColumnSettingsDialog {...props({ readOnly: true, onOpenBoardRules: vi.fn(), requirementsSummary: 'Warn, every swimlane' })} />)
    expect(screen.getByRole('dialog', { name: 'Column details' })).toBeInTheDocument()
    expect(screen.getByText('View only. Only board admins can change this.')).toBeInTheDocument()
    for (const tab of [/General/, /Limits & aging/, /Entering this column/, /Completion/, /Sub-columns & checks/]) {
      await user.click(screen.getByRole('tab', { name: tab }))
      const panel = screen.getByRole('tabpanel')
      expect(within(panel).queryAllByRole('textbox')).toHaveLength(0)
      expect(within(panel).queryAllByRole('checkbox')).toHaveLength(0)
      expect(within(panel).queryAllByRole('radio')).toHaveLength(0)
      expect(within(panel).queryAllByRole('button')).toHaveLength(0)
    }
    await user.click(screen.getByRole('tab', { name: /Entering this column/ }))
    expect(screen.getByText('Has tests')).toBeInTheDocument()
    expect(screen.getByTestId('column-settings-requirements')).toHaveTextContent('Warn, every swimlane')
    expect(screen.queryByRole('button', { name: /Board settings/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    await user.click(screen.getByRole('tab', { name: /Sub-columns & checks/ }))
    expect(screen.getByText('Doing, Done')).toBeInTheDocument()
    expect(getStageCardCounts).not.toHaveBeenCalled()
    expect(updateColumn).not.toHaveBeenCalled()
    expect(saveColumnConfiguration).not.toHaveBeenCalled()
  })
  it.each([
    [false, staleClockColumnNote()],
    [true, 'Cards in a done column are not flagged stale, and are left out of the stale digest, board health and Needs attention.'],
  ])('tells members how staleness applies (done column: %s)', async (isDone, note) => {
    const user = userEvent.setup()
    render(<ColumnSettingsDialog {...props({ readOnly: true, column: makeColumn({ is_done: isDone }) })} />)
    await user.click(screen.getByRole('tab', { name: /Limits & aging/ }))
    expect(screen.getByTestId('column-settings-stale-note')).toHaveTextContent(note)
  })
  it('says nothing about counting as completed on a not-done column, and keeps it on a done one', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<ColumnSettingsDialog {...props({ readOnly: true })} />)
    await user.click(screen.getByRole('tab', { name: /Completion/ }))
    expect(screen.queryByTestId('column-settings-done-help')).toBeNull()
    unmount()
    render(<ColumnSettingsDialog {...props({ readOnly: true, column: makeColumn({ is_done: true }) })} />)
    await user.click(screen.getByRole('tab', { name: /Completion/ }))
    expect(screen.getByTestId('column-settings-done-help')).toBeInTheDocument()
  })
})

describe('Column menu (#3115)', () => {
  const headerProps = (over: Partial<React.ComponentProps<typeof ColumnHeader>> = {}): React.ComponentProps<typeof ColumnHeader> => ({
    column: makeColumn(), cards: [], boardId: 1, isAdmin: true, onColumnUpdated: vi.fn(), onRequestDelete: vi.fn(),
    collapsed: false, onToggleCollapse: vi.fn(), onAddColumnAt: vi.fn(), columnIndex: 2, ...over,
  })
  const labels = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent?.trim())
  afterEach(() => { Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined }) })

  it('holds exactly five admin items, headed by the column dot and name', async () => {
    const user = userEvent.setup()
    render(<ColumnHeader {...headerProps()} />)
    await user.click(screen.getByRole('button', { name: 'Actions for column "Review"' }))
    expect(labels()).toEqual(['Rename', 'Column settings…', 'Insert column left', 'Insert column right', 'Delete column…'])
    expect(screen.getByTestId('overflow-menu-heading')).toHaveTextContent('Review')
  })

  it('members get Column details only, which opens the read-only dialog', async () => {
    const user = userEvent.setup()
    render(<ColumnHeader {...headerProps({ isAdmin: false })} />)
    await user.click(screen.getByRole('button', { name: 'Actions for column "Review"' }))
    expect(labels()).toEqual(['Column details'])
    await user.click(screen.getByRole('menuitem', { name: 'Column details' }))
    expect(screen.getByRole('dialog', { name: 'Column details' })).toBeInTheDocument()
    expect(getStageCardCounts).not.toHaveBeenCalled()
  })

  it('touch keeps Column policy and Collapse column at the top', async () => {
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === '(pointer: coarse)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia
    const user = userEvent.setup()
    render(<ColumnHeader {...headerProps()} />)
    await user.click(screen.getByRole('button', { name: 'Actions for column "Review"' }))
    expect(labels()).toEqual(['Column policy', 'Collapse column', 'Rename', 'Column settings…', 'Insert column left', 'Insert column right', 'Delete column…'])
  })

  it('Column settings… opens the dialog and focus returns to the kebab on close', async () => {
    const user = userEvent.setup()
    render(<ColumnHeader {...headerProps()} />)
    const kebab = screen.getByRole('button', { name: 'Actions for column "Review"' })
    await user.click(kebab)
    await user.click(screen.getByRole('menuitem', { name: 'Column settings…' }))
    expect(screen.getByRole('dialog', { name: 'Column settings' })).toBeInTheDocument()
    await act(async () => { await user.keyboard('{Escape}') })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(kebab).toHaveFocus()
  })
})
