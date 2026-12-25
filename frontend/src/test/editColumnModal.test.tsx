import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ColumnSettingsDialog from '../components/Board/ColumnSettingsDialog'
import type { Column } from '../types'

vi.mock('../api/boards', () => ({
  updateColumn: vi.fn(),
  saveColumnConfiguration: vi.fn(),
}))

import { saveColumnConfiguration } from '../api/boards'

// #3116: Column settings saves through the configuration PUT.
const mockUpdateColumn = saveColumnConfiguration as ReturnType<typeof vi.fn>

function makeColumn(overrides: Partial<Column> = {}): Column {
  return {
    id: 1,
    uid: 'col-uid-1',
    name: 'Backlog',
    position: 0,
    color: '#6B7280',
    wip_limit: null,
    weight_limit: null,
    allow_card_creation: false,
    is_done: false,
    policy: null,
    ...overrides,
  }
}

describe('ColumnSettingsDialog', () => {
  const onUpdated = vi.fn()
  const onClose = vi.fn()

  beforeEach(() => { vi.clearAllMocks() })

  it('the section body is the one scroll region under a fixed footer (#2180, #3115)', () => {
    render(
      <ColumnSettingsDialog
        boardId={1}
        column={makeColumn({ is_done: false })}
        onUpdated={onUpdated}
        onClose={onClose}
      />
    )
    expect(screen.getByRole('tabpanel', { name: 'General' })).toHaveClass('overflow-y-auto')
  })

  it('renders is_done checkbox unchecked for a non-done column', () => {
    render(
      <ColumnSettingsDialog initialSection="completion"
        boardId={1}
        column={makeColumn({ is_done: false })}
        onUpdated={onUpdated}
        onClose={onClose}
      />
    )
    const checkbox = screen.getByRole('checkbox', { name: /Count as completed/ })
    expect(checkbox).not.toBeChecked()
  })

  it('renders is_done checkbox checked for a done column', () => {
    render(
      <ColumnSettingsDialog initialSection="completion"
        boardId={1}
        column={makeColumn({ is_done: true })}
        onUpdated={onUpdated}
        onClose={onClose}
      />
    )
    const checkbox = screen.getByRole('checkbox', { name: /Count as completed/ })
    expect(checkbox).toBeChecked()
  })

  it('toggling is_done checkbox and saving sends is_done=true in the request', async () => {
    const updatedColumn = makeColumn({ is_done: true })
    mockUpdateColumn.mockResolvedValue({ column: updatedColumn, remapped: [] })

    render(
      <ColumnSettingsDialog initialSection="completion"
        boardId={1}
        column={makeColumn({ is_done: false })}
        onUpdated={onUpdated}
        onClose={onClose}
      />
    )

    const user = userEvent.setup()
    const checkbox = screen.getByRole('checkbox', { name: /Count as completed/ })
    await user.click(checkbox)
    expect(checkbox).toBeChecked()

    const saveBtn = screen.getByRole('button', { name: /Save/ })
    await user.click(saveBtn)

    expect(mockUpdateColumn).toHaveBeenCalledWith(
      1,
      1,
      expect.objectContaining({ column: { is_done: true }, base: { column: { is_done: false } } })
    )
    // The dialog stays open after a save (#3116); Cancel hands the board the saved column.
    await screen.findByText(/^Saved$/)
    expect(onClose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onUpdated).toHaveBeenCalledWith({ ...updatedColumn, remapped: [] })
    expect(onClose).toHaveBeenCalled()
  })

  it('labels the Completion section and says past flow metrics are recalculated (#3115)', () => {
    render(
      <ColumnSettingsDialog initialSection="completion"
        boardId={1}
        column={makeColumn()}
        onUpdated={onUpdated}
        onClose={onClose}
      />
    )
    expect(screen.getByRole('tabpanel', { name: 'Completion' })).toHaveTextContent('recalculates past cycle time, lead time, throughput and the flow chart')
    expect(screen.getByText(/Cards moved into this column count as completed/)).toBeInTheDocument()
  })

  it('sends nothing and closes when Save has no changes (#3116: only changed fields are sent)', async () => {
    const updatedColumn = makeColumn({ is_done: false })
    mockUpdateColumn.mockResolvedValue({ column: updatedColumn, remapped: [] })

    render(
      <ColumnSettingsDialog
        boardId={1}
        column={makeColumn({ is_done: false })}
        onUpdated={onUpdated}
        onClose={onClose}
      />
    )

    await userEvent.setup().click(screen.getByRole('button', { name: /Save/ }))

    expect(mockUpdateColumn).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('color swatch buttons have aria-label', () => {
    render(
      <ColumnSettingsDialog
        boardId={1}
        column={makeColumn({ color: '#6B7280' })}
        onUpdated={onUpdated}
        onClose={onClose}
      />
    )
    const swatches = screen.getAllByRole('button', { name: /Select color/ })
    expect(swatches.length).toBeGreaterThan(0)
    swatches.forEach(btn => expect(btn).toHaveAttribute('aria-label'))
  })

  it('shows a persisted custom color on the custom trigger, with no preset selected (#2095)', () => {
    render(
      <ColumnSettingsDialog
        boardId={1}
        column={makeColumn({ color: '#123abc' })}
        onUpdated={onUpdated}
        onClose={onClose}
      />
    )
    expect(screen.getByRole('button', { name: 'Custom color, selected' })).toBeInTheDocument()
    screen.getAllByRole('button', { name: /Select color/ }).forEach(b => expect(b).toHaveAttribute('aria-pressed', 'false'))
  })

  it('selected color swatch has aria-pressed=true, others false', () => {
    const selectedColor = '#6B7280'
    render(
      <ColumnSettingsDialog
        boardId={1}
        column={makeColumn({ color: selectedColor })}
        onUpdated={onUpdated}
        onClose={onClose}
      />
    )
    const swatches = screen.getAllByRole('button', { name: /Select color/ })
    const pressed = swatches.filter(btn => btn.getAttribute('aria-pressed') === 'true')
    const unpressed = swatches.filter(btn => btn.getAttribute('aria-pressed') === 'false')
    expect(pressed).toHaveLength(1)
    expect(unpressed.length).toBeGreaterThan(0)
  })

  it('has a WIP limit help link on Settings and an entry-criteria one on Policy (#2592)', async () => {
    const user = userEvent.setup()
    render(<ColumnSettingsDialog boardId={1} column={makeColumn()} onUpdated={onUpdated} onClose={onClose} />)
    await user.click(screen.getByRole('tab', { name: /^Limits & aging/ }))
    expect(screen.getByRole('link', { name: 'Learn more about WIP limits, opens docs' })).toHaveAttribute('href', expect.stringContaining('/features/board-column-limits/#hard-wip-enforcement'))
    await user.click(screen.getByRole('tab', { name: /^Entering this column/ }))
    expect(screen.getByRole('link', { name: /Learn more about entry criteria, opens docs/ })).toHaveAttribute('href', expect.stringContaining('/features/column-policies/#column-policies'))
    expect(screen.queryByRole('link', { name: /WIP limits/ })).toBeNull()
  })

  it('points Entering at Board settings › Rules for requirements (#2156, #3115)', async () => {
    const user = userEvent.setup()
    render(
      <ColumnSettingsDialog boardId={1} column={makeColumn()} onUpdated={onUpdated} onClose={onClose} initialSection="entering" />
    )
    expect(screen.getByText(/set for every column together in Board settings › Rules/)).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /^General/ }))
    expect(screen.queryByText(/set for every column together in Board settings › Rules/)).toBeNull()
  })
})
