// #1103: class of service limits in Board settings, Column settings, the Policy button and its popover.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DndContext } from '@dnd-kit/core'
import ColumnSettingsDialog from '../components/Board/ColumnSettingsDialog'
import ColumnHeader from '../components/Board/ColumnHeader'
import { changeCountOf, columnDraftReducer, initColumnDraft } from '../hooks/useColumnDraft'
import type { BoardFull, Card, Column, CustomFieldDefinition } from '../types'

vi.mock('../api/boards', () => ({
  updateColumn: vi.fn(), getStageCardCounts: vi.fn(), saveColumnStage: vi.fn(), saveColumnConfiguration: vi.fn(),
  createCustomFieldDefinition: vi.fn(), updateCustomFieldDefinition: vi.fn(),
}))
import { saveColumnConfiguration } from '../api/boards'

let board: Partial<BoardFull> | null = null
vi.mock('../contexts/BoardContext', () => ({
  useOptionalBoardContext: () => (board ? { board } : null),
  useBoardContext: () => ({ board }),
}))

const field = { id: 7, uid: 'f7', name: 'Class', field_type: 'dropdown', choices: ['Expedite', 'Fixed date', 'Standard'], choice_colors: {}, show_on_card: true } as unknown as CustomFieldDefinition
const column = (over: Partial<Column> = {}): Column => ({
  id: 5, uid: 'c5', name: 'Proposal', position: 2, color: '#3b82f6', wip_limit: 4, weight_limit: null, allow_card_creation: true, is_done: false,
  policy: null, staleness_threshold_days: null, never_stale: false, sub_columns: [], tracks: [], class_wip_limits: { field: 7, limits: { Expedite: 1 } }, ...over,
} as unknown as Column)
const card = (id: number, cls: string): Card => ({ id, column: 5, swimlane: 1, title: 't', weight: 1, archived_at: null, custom_field_values: [{ field_definition: 7, value: cls }] }) as unknown as Card

beforeEach(() => {
  vi.clearAllMocks()
  board = { class_of_service_field: 7, custom_field_definitions: [field], custom_field_sets: [], swimlanes: [], enforce_wip_limits: true, enforce_wip_hard: false } as Partial<BoardFull>
})

describe('Column settings class limits (#1103)', () => {
  const open = (over: Partial<React.ComponentProps<typeof ColumnSettingsDialog>> = {}) => {
    const onClose = vi.fn()
    render(<ColumnSettingsDialog boardId={1} column={column()} initialSection="limits" onUpdated={vi.fn()} onClose={onClose} swimlanes={[]} customFieldDefinitions={[field]} {...over} />)
    return userEvent.setup()
  }

  it('has one input per class and saves only the class limits', async () => {
    vi.mocked(saveColumnConfiguration).mockResolvedValue({ column: column({ class_wip_limits: { field: 7, limits: { Expedite: 2, Standard: 3 } } }), remapped: [] } as never)
    const user = open()
    const group = screen.getByRole('group', { name: 'Class limits' })
    expect(within(group).getAllByRole('textbox').map((i) => (i as HTMLInputElement).value)).toEqual(['1', '', ''])
    expect(group).not.toHaveTextContent('Shown only')
    await user.clear(within(group).getByLabelText('Expedite'))
    await user.type(within(group).getByLabelText('Expedite'), '2x')
    await user.type(within(group).getByLabelText('Standard'), '3')
    expect(screen.getByTestId('column-settings-status')).toHaveTextContent('1 unsaved change')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saveColumnConfiguration).toHaveBeenCalledWith(1, 5, {
      column: { class_wip_limits: { field: 7, limits: { Expedite: 2, Standard: 3 } } },
      base: { column: { class_wip_limits: { field: 7, limits: { Expedite: 1 } } } },
    }))
    expect(await screen.findByText('Saved')).toBeInTheDocument()
  })

  it('clearing the last limit saves null', async () => {
    vi.mocked(saveColumnConfiguration).mockResolvedValue({ column: column({ class_wip_limits: null }), remapped: [] } as never)
    const user = open()
    await user.clear(screen.getByLabelText('Expedite'))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(vi.mocked(saveColumnConfiguration).mock.calls[0][2].column).toEqual({ class_wip_limits: null }))
  })

  it('names both values when someone else changed the limits', async () => {
    vi.mocked(saveColumnConfiguration).mockRejectedValue({ response: { status: 409, data: {
      code: 'configuration_conflict', conflicts: { column: { class_wip_limits: { current: { field: 7, limits: { Expedite: 5 } } } } },
    } } })
    const user = open()
    await user.type(screen.getByLabelText('Standard'), '3')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByTestId('column-settings-status')).toHaveTextContent('Class limits: theirs Expedite 5, yours Expedite 1, Standard 3.')
    expect(screen.getByTestId('column-settings-not-saved-limits')).toBeInTheDocument()
  })

  it('says the limits are only shown when the board does not enforce WIP limits', () => {
    board!.enforce_wip_limits = false
    open()
    expect(screen.getByRole('group', { name: 'Class limits' })).toHaveAccessibleDescription(/Shown only\. WIP limits are not enforced on this board\./)
  })

  it('is absent without a class field, and with no board to read', () => {
    board!.class_of_service_field = null
    open()
    expect(screen.queryByTestId('column-settings-class-limits')).toBeNull()
  })

  it('shows inert limits as empty inputs and keeps them through an unrelated save', async () => {
    vi.mocked(saveColumnConfiguration).mockResolvedValue({ column: column(), remapped: [] } as never)
    const user = open({ column: column({ class_wip_limits: { field: 8, limits: { Gold: 2 } } }) })
    expect(screen.getByLabelText('Expedite')).toHaveValue('')
    await user.type(screen.getByLabelText('WIP limit'), '0')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(vi.mocked(saveColumnConfiguration).mock.calls[0][2].column).toEqual({ wip_limit: 40 }))
  })

  it('gives a member the limits as text', () => {
    open({ readOnly: true })
    expect(screen.getByText('Class limits').closest('div')).toHaveTextContent('Expedite 1')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByText(/^Shown only\./)).toBeNull()
  })

  it('tells a member the limits are only shown while the board does not enforce WIP limits', () => {
    board!.enforce_wip_limits = false
    open({ readOnly: true })
    expect(screen.getByText('Shown only. WIP limits are not enforced on this board.')).toBeInTheDocument()
  })

  it('merges a change made elsewhere around an edited class limit', () => {
    let s = initColumnDraft(column())
    s = columnDraftReducer(s, { type: 'edit', section: 'limits', patch: { classLimits: { field: 7, text: { Expedite: '3' } } } })
    s = columnDraftReducer(s, { type: 'columnChanged', column: column({ wip_limit: 9 }) })
    expect(s.draft.limits.wipLimit).toBe('9')
    expect(s.draft.limits.classLimits.text).toEqual({ Expedite: '3' })
    expect(changeCountOf(s)).toBe(1)
  })
})

describe('Policy button and popover with class limits (#1103)', () => {
  const header = (over: Partial<React.ComponentProps<typeof ColumnHeader>> = {}) => {
    render(
      <DndContext>
        <ColumnHeader column={column()} cards={[card(1, 'Expedite')]} boardId={1} isAdmin onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed={false}
          onToggleCollapse={vi.fn()} customFieldDefinitions={[field]} classOfServiceField={7} wipEnforced swimlanes={[]} {...over} />
      </DndContext>,
    )
    return userEvent.setup()
  }

  it('a column with only class limits has the button; the popover lists them and edits open the limits', async () => {
    const user = header()
    const btn = screen.getByRole('button', { name: 'Column policy for Proposal: class limits: Expedite 1/1 · At limit' })
    expect(screen.queryByTestId('column-class-over')).toBeNull()
    await user.click(btn)
    const dialog = screen.getByRole('dialog', { name: 'Column policy for Proposal' })
    expect(within(dialog).getByRole('listitem')).toHaveTextContent('Expedite 1/1 · At limit')
    expect(within(dialog).queryByText('Entry criteria')).toBeNull()
    expect(within(dialog).queryByText(/Shown only/)).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Edit policy' })).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Edit class limits' }))
    expect(await screen.findByRole('group', { name: 'Class limits' })).toBeInTheDocument()
  })

  it('marks a class over its limit in words and with the warning icon', async () => {
    const user = header({ cards: [card(1, 'Expedite'), card(2, 'Expedite')], wipEnforced: false, isAdmin: false })
    const btn = screen.getByRole('button', { name: /class limits: Expedite Over WIP · 2\/1$/ })
    expect(within(btn).getByTestId('column-class-over')).toBeInTheDocument()
    expect(btn).toHaveAttribute('title', 'Column policy (class over limit)')
    await user.click(btn)
    const section = screen.getByTestId('policy-class-limits')
    expect(section).toHaveTextContent('Over WIP · 2/1')
    expect(section).toHaveTextContent('Shown only. WIP limits are not enforced on this board.')
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull()
  })

  it('adds the class limits to a written policy', async () => {
    const user = header({ column: column({ policy: { v: 1, entry: ['Has an owner'], done: [], mode: 'advisory' } }) })
    await user.click(screen.getByRole('button', { name: /1 entry criterion, 0 done criteria; class limits: Expedite 1\/1/ }))
    expect(screen.getByRole('button', { name: 'Edit policy' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit class limits' })).toBeInTheDocument()
  })

  it('has no button when the board has no class field', () => {
    header({ classOfServiceField: null })
    expect(screen.queryByRole('button', { name: /Column policy/ })).toBeNull()
  })
})
