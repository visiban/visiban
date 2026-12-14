import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import InlineBoardName from '../components/Board/InlineBoardName'
import { EscapeLowerHandlers } from './escapeSelectionProbe'

describe('InlineBoardName', () => {
  it('renders plain text for non-admins with no affordance', () => {
    render(<InlineBoardName name="My board" canEdit={false} onSave={vi.fn()} />)
    expect(screen.getByText('My board')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /rename board/i })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('shows rename pencil affordance for admins', () => {
    render(<InlineBoardName name="My board" canEdit={true} onSave={vi.fn()} />)
    expect(screen.getByRole('button', { name: /rename board/i })).toBeTruthy()
  })

  it('clicking the pencil enters edit mode with current value', async () => {
    const user = userEvent.setup()
    render(<InlineBoardName name="My board" canEdit={true} onSave={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /rename board/i }))
    const input = screen.getByRole('textbox', { name: /board name/i }) as HTMLInputElement
    expect(input.value).toBe('My board')
  })

  it('clicking the name enters edit mode', async () => {
    const user = userEvent.setup()
    render(<InlineBoardName name="My board" canEdit={true} onSave={vi.fn()} />)
    await user.click(screen.getByText('My board'))
    expect(screen.getByRole('textbox', { name: /board name/i })).toBeTruthy()
  })

  it('Enter saves the new name via onSave', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(<InlineBoardName name="Old name" canEdit={true} onSave={onSave} />)
    await user.click(screen.getByRole('button', { name: /rename board/i }))
    const input = screen.getByRole('textbox', { name: /board name/i })
    await user.clear(input)
    await user.type(input, 'New name{Enter}')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('New name'))
  })

  it('Escape cancels without calling onSave', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<InlineBoardName name="Old name" canEdit={true} onSave={onSave} />)
    await user.click(screen.getByRole('button', { name: /rename board/i }))
    const input = screen.getByRole('textbox', { name: /board name/i })
    await user.clear(input)
    await user.type(input, 'Different{Escape}')
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('Old name')).toBeTruthy()
  })

  it('blur saves the new name', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(<>
      <InlineBoardName name="Old name" canEdit={true} onSave={onSave} />
      <button>Outside</button>
    </>)
    await user.click(screen.getByRole('button', { name: /rename board/i }))
    const input = screen.getByRole('textbox', { name: /board name/i })
    await user.clear(input)
    await user.type(input, 'Blurred name')
    await user.click(screen.getByRole('button', { name: 'Outside' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('Blurred name'))
  })

  it('does not call onSave when name is unchanged', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<InlineBoardName name="Same" canEdit={true} onSave={onSave} />)
    await user.click(screen.getByRole('button', { name: /rename board/i }))
    const input = screen.getByRole('textbox', { name: /board name/i })
    await user.type(input, '{Enter}')
    expect(onSave).not.toHaveBeenCalled()
  })

  it('shows an error when the name is empty', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<InlineBoardName name="Old" canEdit={true} onSave={onSave} />)
    await user.click(screen.getByRole('button', { name: /rename board/i }))
    const input = screen.getByRole('textbox', { name: /board name/i })
    await user.clear(input)
    await user.type(input, '{Enter}')
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText(/cannot be empty/i)).toBeTruthy()
  })

  it('shows an error when onSave rejects', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockRejectedValue(new Error('boom'))
    render(<InlineBoardName name="Old" canEdit={true} onSave={onSave} />)
    await user.click(screen.getByRole('button', { name: /rename board/i }))
    const input = screen.getByRole('textbox', { name: /board name/i })
    await user.clear(input)
    await user.type(input, 'New{Enter}')
    await waitFor(() => expect(screen.getByText(/failed to rename/i)).toBeTruthy())
  })
})

describe('InlineBoardName — a caller that unmounts the field on close (#3122)', () => {
  // The header (App.tsx) swaps the field back for the board switcher in onDone, so the editor must stay open
  // until onSave settles, or a failed rename unmounts before its error can show.
  function Host({ onSave }: { onSave: (name: string) => Promise<void> }) {
    const [renaming, setRenaming] = useState(true)
    return renaming
      ? <InlineBoardName name="Old" canEdit initialEditing onSave={onSave} onDone={() => setRenaming(false)} />
      : <button type="button">Old, switch board</button>
  }

  it('a failed rename keeps the field open with the error', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockRejectedValue(new Error('boom'))
    render(<Host onSave={onSave} />)
    const input = screen.getByRole('textbox', { name: /board name/i })
    await user.clear(input)
    await user.type(input, 'New{Enter}')
    await waitFor(() => expect(screen.getByText('Failed to rename board. Please try again.')).toBeInTheDocument())
    expect(screen.getByRole('textbox', { name: /board name/i })).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Old, switch board' })).toBeNull()
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('the field stays open while the save is in flight and closes once it succeeds', async () => {
    const user = userEvent.setup()
    let resolve!: () => void
    const onSave = vi.fn(() => new Promise<void>((r) => { resolve = r }))
    render(<Host onSave={onSave} />)
    const input = screen.getByRole('textbox', { name: /board name/i })
    await user.clear(input)
    await user.type(input, 'New{Enter}')
    expect(screen.getByRole('textbox', { name: /board name/i })).toBeInTheDocument()
    // A blur while the save is in flight is the same commit, not a second save.
    await user.click(document.body)
    expect(onSave).toHaveBeenCalledTimes(1)
    resolve()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Old, switch board' })).toBeInTheDocument())
  })
})

describe('InlineBoardName — keyboard (#1376)', () => {
  it('the name itself is a button that starts editing on Enter and Space', async () => {
    const user = userEvent.setup()
    render(<InlineBoardName name="My board" canEdit={true} onSave={vi.fn()} />)
    const nameBtn = screen.getByRole('button', { name: 'My board' })
    nameBtn.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('textbox', { name: /board name/i })).toBeTruthy()
    await user.keyboard('{Escape}')
    screen.getByRole('button', { name: 'My board' }).focus()
    await user.keyboard(' ')
    expect(screen.getByRole('textbox', { name: /board name/i })).toBeTruthy()
  })

  it('keeps one keyboard tab stop: the pencil is mouse-only (tabIndex -1)', async () => {
    const user = userEvent.setup()
    render(<InlineBoardName name="My board" canEdit={true} onSave={vi.fn()} />)
    expect(screen.getByRole('button', { name: /rename board/i })).toHaveAttribute('tabindex', '-1')
    await user.tab()
    expect(screen.getByRole('button', { name: 'My board' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: /rename board/i })).not.toHaveFocus()
  })
})

describe('InlineBoardName — Escape (#1860)', () => {
  it('cancels the rename without reaching the selection-clear handler', async () => {
    const user = userEvent.setup()
    const onLower = vi.fn()
    render(<><EscapeLowerHandlers onLower={onLower} /><InlineBoardName name="My board" canEdit onSave={vi.fn()} /></>)
    await user.click(screen.getByRole('button', { name: /rename board/i }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(onLower).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onLower).toHaveBeenCalled()
  })
})

describe('InlineBoardName — focus returns to the opener (#2087)', () => {
  async function open() {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(<InlineBoardName name="Old name" canEdit={true} onSave={onSave} />)
    await user.click(screen.getByRole('button', { name: 'Old name' }))
    return { user, onSave }
  }
  it('Escape returns focus to the name button', async () => {
    const { user } = await open()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Old name' })).toHaveFocus())
  })
  it('Enter commit returns focus to the name button', async () => {
    const { user } = await open()
    await user.clear(screen.getByRole('textbox', { name: /board name/i }))
    await user.type(screen.getByRole('textbox', { name: /board name/i }), 'New name{Enter}')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Old name' })).toHaveFocus())
  })
  it('an unchanged Enter commit returns focus to the name button', async () => {
    const { user } = await open()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Old name' })).toHaveFocus())
  })
  it('an empty-name Enter followed by a valid blur commit leaves focus on the clicked element', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(<><InlineBoardName name="Old name" canEdit={true} onSave={onSave} /><button>Elsewhere</button></>)
    await user.click(screen.getByRole('button', { name: 'Old name' }))
    const input = screen.getByRole('textbox', { name: /board name/i })
    await user.clear(input)
    await user.keyboard('{Enter}')
    expect(screen.getByText('Board name cannot be empty.')).toBeInTheDocument()
    await user.type(input, 'New name')
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('New name'))
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus()
  })
  it('a blur commit does not pull focus back', async () => {
    const { user } = await open()
    await user.click(document.body)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Old name' })).not.toHaveFocus())
  })
})
