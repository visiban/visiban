import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AddColumnModal from '../components/Board/AddColumnModal'
import { createColumn } from '../api/boards'

vi.mock('../api/boards', () => ({ createColumn: vi.fn() }))

// #1900 — AddColumnModal write flow: validation, payload, failure, intake note.
const col = { id: 5, name: 'Doing' }
function setup(over: Partial<React.ComponentProps<typeof AddColumnModal>> = {}) {
  const props = { boardId: 7, onAdded: vi.fn(), onClose: vi.fn(), ...over }
  render(<AddColumnModal {...props} />)
  return props
}

describe('AddColumnModal', () => {
  beforeEach(() => { vi.mocked(createColumn).mockReset() })

  it('disables Add until a name is typed and never calls the API for a blank name', async () => {
    setup()
    const add = screen.getByRole('button', { name: 'Add Column' })
    expect(add).toBeDisabled()
    await userEvent.setup().type(screen.getByPlaceholderText('e.g. In Progress'), '   ')
    expect(add).toBeDisabled()
    expect(createColumn).not.toHaveBeenCalled()
  })

  it('creates with a trimmed name and digit-only limits, then notifies and closes', async () => {
    vi.mocked(createColumn).mockResolvedValue(col as never)
    const user = userEvent.setup()
    const props = setup()
    await user.type(screen.getByPlaceholderText('e.g. In Progress'), '  Doing ')
    await user.type(screen.getByPlaceholderText('e.g. 5'), '4x2')
    await user.type(screen.getByPlaceholderText('e.g. 20'), '9')
    await user.click(screen.getByRole('button', { name: 'Add Column' }))
    await waitFor(() => expect(props.onAdded).toHaveBeenCalledWith(col))
    expect(createColumn).toHaveBeenCalledWith(7, expect.objectContaining({ name: 'Doing', wip_limit: 42, weight_limit: 9 }))
    expect(props.onClose).toHaveBeenCalled()
  })

  it('omits empty limits and submits on Enter', async () => {
    vi.mocked(createColumn).mockResolvedValue(col as never)
    const user = userEvent.setup()
    setup()
    await user.type(screen.getByPlaceholderText('e.g. In Progress'), 'Doing{Enter}')
    await waitFor(() => expect(createColumn).toHaveBeenCalled())
    expect(vi.mocked(createColumn).mock.calls[0][1]).toMatchObject({ wip_limit: undefined, weight_limit: undefined })
  })

  it('sends a WIP limit of 0 as no limit (#3245)', async () => {
    vi.mocked(createColumn).mockResolvedValue(col as never)
    const user = userEvent.setup()
    setup()
    await user.type(screen.getByPlaceholderText('e.g. In Progress'), 'Doing')
    await user.type(screen.getByPlaceholderText('e.g. 5'), '0')
    await user.click(screen.getByRole('button', { name: 'Add Column' }))
    await waitFor(() => expect(createColumn).toHaveBeenCalled())
    expect(vi.mocked(createColumn).mock.calls[0][1]).toMatchObject({ wip_limit: undefined })
  })

  it('shows an error and stays open when the API fails', async () => {
    vi.mocked(createColumn).mockRejectedValue(new Error('boom'))
    const user = userEvent.setup()
    const props = setup()
    await user.type(screen.getByPlaceholderText('e.g. In Progress'), 'Doing')
    await user.click(screen.getByRole('button', { name: 'Add Column' }))
    expect(await screen.findByText('Failed to add column. Please try again.')).toBeInTheDocument()
    expect(props.onAdded).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Add Column' })).toBeEnabled()
  })

  it('Cancel closes without saving', async () => {
    const props = setup()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }))
    expect(props.onClose).toHaveBeenCalled()
    expect(createColumn).not.toHaveBeenCalled()
  })

  it('names the intake takeover only when the column will become intake', () => {
    const { unmount } = render(<AddColumnModal boardId={1} onAdded={vi.fn()} onClose={vi.fn()} />)
    expect(screen.queryByTestId('intake-takeover-note')).not.toBeInTheDocument()
    unmount()
    const r = render(<AddColumnModal boardId={1} onAdded={vi.fn()} onClose={vi.fn()} willBecomeIntake />)
    expect(screen.getByTestId('intake-takeover-note')).toHaveTextContent(/This will be the board's intake column/)
    r.unmount()
    render(<AddColumnModal boardId={1} onAdded={vi.fn()} onClose={vi.fn()} willBecomeIntake replacesIntake />)
    expect(screen.getByTestId('intake-takeover-note')).toHaveTextContent(/current intake column can be named/)
  })

  // #3336 — Add and add another.
  it('add-another clears every field, stays open, returns focus to Name and announces each column', async () => {
    vi.mocked(createColumn).mockImplementation(async (_b, data) => ({ id: 1, name: (data as { name: string }).name }) as never)
    const user = userEvent.setup()
    const props = setup()
    const name = screen.getByPlaceholderText('e.g. In Progress')
    for (const [i, value] of ['Backlog', 'Doing', 'Review'].entries()) {
      await user.type(name, value)
      await user.type(screen.getByPlaceholderText('e.g. 5'), '3')
      await user.type(screen.getByPlaceholderText('e.g. 20'), '8')
      screen.getByRole('button', { name: 'Add and add another' }).focus()
      await user.keyboard('{Enter}')
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(i === 0 ? `Added “${value}”.` : `Added “${value}”. ${i + 1} columns added.`))
      expect(name).toHaveValue('')
      expect(name).toHaveFocus()
      expect(screen.getByPlaceholderText('e.g. 5')).toHaveValue('')
      expect(screen.getByPlaceholderText('e.g. 20')).toHaveValue('')
    }
    expect(vi.mocked(props.onAdded).mock.calls.map(([c]) => c.name)).toEqual(['Backlog', 'Doing', 'Review'])
    expect(props.onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(props.onClose).toHaveBeenCalled()
  })

  it('a failed add-another keeps the typed values and shows the error', async () => {
    vi.mocked(createColumn).mockRejectedValue(new Error('boom'))
    const user = userEvent.setup()
    const props = setup()
    await user.type(screen.getByPlaceholderText('e.g. In Progress'), 'Doing')
    await user.type(screen.getByPlaceholderText('e.g. 5'), '3')
    await user.click(screen.getByRole('button', { name: 'Add and add another' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to add column. Please try again.')
    expect(screen.getByPlaceholderText('e.g. In Progress')).toHaveValue('Doing')
    expect(screen.getByPlaceholderText('e.g. 5')).toHaveValue('3')
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(props.onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  it('holds both submit buttons until the create and the order save finish', async () => {
    vi.mocked(createColumn).mockResolvedValue(col as never)
    let saved = () => {}
    const onAdded = vi.fn(() => new Promise<void>((resolve) => { saved = resolve }))
    const user = userEvent.setup()
    setup({ onAdded })
    await user.type(screen.getByPlaceholderText('e.g. In Progress'), 'Doing')
    await user.click(screen.getByRole('button', { name: 'Add and add another' }))
    await waitFor(() => expect(onAdded).toHaveBeenCalled())
    // Only the pressed button reads "Adding…".
    expect(screen.getByRole('button', { name: 'Adding…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add Column' })).toBeDisabled()
    await user.type(screen.getByPlaceholderText('e.g. In Progress'), '{Enter}')
    expect(createColumn).toHaveBeenCalledTimes(1)
    await act(async () => { saved() })
    expect(screen.getByPlaceholderText('e.g. In Progress')).toHaveValue('')
  })
})

// #3527 — choosing where the new column goes.
describe('AddColumnModal Position field (#3527)', () => {
  const positionOptions = [
    { value: 'start', label: 'At the start' },
    { value: '1', label: 'After “To Do”' },
    { value: '2', label: 'At the end, after “Done”' },
  ]

  it('shows a labeled select between Name and the limits, and describes Name with the choice', () => {
    setup({ positionOptions, position: '1' })
    const name = screen.getByLabelText('Name *')
    const select = screen.getByRole('combobox', { name: 'Position' })
    expect(select).toHaveValue('1')
    expect(name).toHaveFocus()
    expect(name).toHaveAccessibleDescription('Position: After “To Do”.')
    expect(name.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(select.compareDocumentPosition(screen.getByLabelText('WIP limit (optional)')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // WebKit ignores min-height on a natively drawn select, which would leave it under 44px on touch.
    expect(select).toHaveClass('appearance-none')
    expect([...(select as HTMLSelectElement).options].map((o) => o.text)).toEqual(positionOptions.map((o) => o.label))
    expect(select).not.toHaveAttribute('aria-describedby')
  })

  it('reports a change, and is described by the intake note while it shows', async () => {
    const onPositionChange = vi.fn()
    setup({ positionOptions, position: 'start', onPositionChange, willBecomeIntake: true })
    const select = screen.getByRole('combobox', { name: 'Position' })
    expect(select).toHaveAccessibleDescription(/intake column/)
    await userEvent.setup().selectOptions(select, '2')
    expect(onPositionChange).toHaveBeenCalledWith('2')
  })

  it('is disabled while saving, and a failed create keeps it and the typed name', async () => {
    let fail: (e: Error) => void = () => {}
    vi.mocked(createColumn).mockReturnValue(new Promise((_resolve, reject) => { fail = reject }))
    setup({ positionOptions, position: '1' })
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Name *'), 'QA{Enter}')
    expect(screen.getByRole('combobox', { name: 'Position' })).toBeDisabled()
    await act(async () => { fail(new Error('no')) })
    expect(screen.getByRole('combobox', { name: 'Position' })).toBeEnabled()
    expect(screen.getByRole('combobox', { name: 'Position' })).toHaveValue('1')
    expect(screen.getByLabelText('Name *')).toHaveValue('QA')
  })

  it('draws no field and no description on a board with no columns', () => {
    setup({ positionOptions: [] })
    expect(screen.queryByRole('combobox', { name: 'Position' })).toBeNull()
    expect(screen.getByLabelText('Name *')).not.toHaveAttribute('aria-describedby')
  })
})
