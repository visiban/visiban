import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import InlineAddField from '../components/Board/InlineAddField'
import { createColumn, createSwimlane } from '../api/boards'

vi.mock('../api/boards', () => ({ createColumn: vi.fn(), createSwimlane: vi.fn() }))

let anchor: HTMLElement
beforeEach(() => {
  vi.mocked(createColumn).mockReset()
  vi.mocked(createSwimlane).mockReset()
  anchor = document.body.appendChild(document.createElement('div'))
})
afterEach(() => { anchor.remove() })

function setup(over: Partial<React.ComponentProps<typeof InlineAddField>> = {}) {
  const props = {
    kind: 'column' as const, boardId: 7, spot: { anchor, x: 50, y: 20 }, positionText: 'Position: At the start.',
    onColumnAdded: vi.fn(), onSwimlaneAdded: vi.fn(), onClose: vi.fn(), onReopen: vi.fn(), onMoreOptions: vi.fn(),
    ...over,
  }
  const view = render(<InlineAddField {...props} />)
  return { ...view, props, input: screen.getByRole('textbox') as HTMLInputElement }
}

describe('InlineAddField (#749)', () => {
  it('is focused, and names where the column goes', () => {
    const { input } = setup({ note: "This will be the board's intake column." })
    expect(input).toHaveFocus()
    expect(input).toHaveAccessibleName('New column name')
    expect(input).toHaveAccessibleDescription('Position: At the start.')
    expect(screen.getByText("This will be the board's intake column.")).toBeInTheDocument()
  })

  it('creates on Enter with the trimmed name, closes, and focuses the separator as a button', async () => {
    const column = { id: 3, name: 'Review' }
    vi.mocked(createColumn).mockResolvedValue(column as never)
    const { props, input } = setup()
    await userEvent.setup().type(input, '  Review {Enter}')
    expect(createColumn).toHaveBeenCalledWith(7, expect.objectContaining({ name: 'Review' }))
    expect(props.onColumnAdded).toHaveBeenCalledWith(column)
    expect(props.onClose).toHaveBeenCalled()
    expect(anchor).toHaveFocus()
    expect(anchor).toHaveAttribute('aria-label', 'Insert column here')
    fireEvent.keyDown(anchor, { key: 'Enter' })
    expect(props.onReopen).toHaveBeenCalledTimes(1)
    // Once it loses focus it is a plain separator again, out of the tab order.
    expect(anchor).not.toHaveAttribute('tabindex')
    expect(anchor).not.toHaveAttribute('role')
  })

  it('creates a swimlane with a name only', async () => {
    vi.mocked(createSwimlane).mockResolvedValue({ id: 4, name: 'Acme' } as never)
    const { props, input } = setup({ kind: 'swimlane' })
    await userEvent.setup().type(input, 'Acme{Enter}')
    expect(createSwimlane).toHaveBeenCalledWith(7, expect.objectContaining({ name: 'Acme', contact_email: '' }))
    expect(props.onSwimlaneAdded).toHaveBeenCalled()
  })

  it('blocks a double submit while the create is in flight, and ignores Escape meanwhile', async () => {
    let resolve!: (v: unknown) => void
    vi.mocked(createColumn).mockReturnValue(new Promise((r) => { resolve = r }) as never)
    const { props, input } = setup()
    fireEvent.change(input, { target: { value: 'A' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(createColumn).toHaveBeenCalledTimes(1)
    expect(input).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Adding…' })).toBeDisabled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(props.onClose).not.toHaveBeenCalled()
    await act(async () => { resolve({ id: 1, name: 'A' }) })
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it.each([
    [{ response: { data: { name: ['Too long.'] } } }, 'Too long.'],
    [{ response: { data: { detail: 'Read only demo.' } } }, 'Read only demo.'],
    [new Error('offline'), 'Failed to add column. Please try again.'],
  ])('shows a server error inline and keeps the text', async (err, message) => {
    vi.mocked(createColumn).mockRejectedValue(err)
    const { props, input } = setup()
    await userEvent.setup().type(input, 'Keep me{Enter}')
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(input).toHaveValue('Keep me')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('cancels on Escape and returns focus to the separator', () => {
    const { props, input } = setup()
    fireEvent.change(input, { target: { value: 'half typed' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(anchor).toHaveFocus()
    expect(createColumn).not.toHaveBeenCalled()
  })

  it('falls back when the separator is gone', () => {
    const fallback = document.body.appendChild(document.createElement('button'))
    const { input } = setup({ fallbackFocus: () => fallback })
    anchor.remove()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(fallback).toHaveFocus()
    fallback.remove()
  })

  it('cancels on an empty blur and takes focus back to the separator', async () => {
    const { props, input } = setup()
    act(() => input.blur())
    expect(props.onClose).toHaveBeenCalledTimes(1)
    await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
    expect(anchor).toHaveFocus()
  })

  it('does not steal focus when the blur moved to another control', () => {
    const other = document.body.appendChild(document.createElement('button'))
    const { props } = setup()
    act(() => other.focus())
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(other).toHaveFocus()
    other.remove()
  })

  it('keeps typed text through a blur', () => {
    const { props, input } = setup()
    fireEvent.change(input, { target: { value: 'typed' } })
    act(() => input.blur())
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('hands the typed name to the full dialog, and Cancel closes', async () => {
    const user = userEvent.setup()
    const { props, input } = setup()
    await user.type(input, 'Staging')
    await user.click(screen.getByRole('button', { name: 'More options…' }))
    expect(props.onMoreOptions).toHaveBeenCalledWith('Staging')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(props.onClose).toHaveBeenCalled()
  })
})

describe('InlineAddField draft and anchor (#749)', () => {
  it('exposes its input only while a name is typed', () => {
    const draftRef = { current: null as HTMLInputElement | null }
    const { input, unmount } = setup({ draftRef })
    expect(draftRef.current).toBeNull()
    fireEvent.change(input, { target: { value: 'x' } })
    expect(draftRef.current).toBe(input)
    unmount()
    expect(draftRef.current).toBeNull()
  })

  it('closes when it unmounts with its separator, or is empty once the separator is gone', () => {
    const first = setup()
    anchor.remove()
    first.unmount()
    expect(first.props.onClose).toHaveBeenCalled()
    anchor = document.body.appendChild(document.createElement('div'))
    const second = setup()
    anchor.remove()
    second.rerender(<InlineAddField {...second.props} note="changed" />)
    expect(second.props.onClose).toHaveBeenCalled()
  })
})
