import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import CommentEditForm from '../components/Card/CommentEditForm'

describe('CommentEditForm (#3136)', () => {
  it('focuses the box with the old body', async () => {
    render(<CommentEditForm initialBody="Old text" onSave={vi.fn()} onCancel={vi.fn()} />)
    const box = screen.getByRole('textbox', { name: 'Edit comment' })
    // The rich editor since #3268: a contenteditable box, focused at the end once mounted.
    expect(box).toHaveTextContent('Old text')
    await waitFor(() => expect(box).toHaveFocus())
  })

  it('Ctrl+Enter saves once; Save is disabled for a blank body', async () => {
    const onSave = vi.fn(() => new Promise<void>(() => {}))
    const user = userEvent.setup()
    render(<CommentEditForm initialBody="Old" onSave={onSave} onCancel={vi.fn()} />)
    const box = screen.getByRole('textbox', { name: 'Edit comment' })
    await user.clear(box)
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    // A paste, not typed keys: ProseMirror in jsdom can drop a typed character under load.
    await user.paste('New')
    await user.keyboard('{Control>}{Enter}{/Control}')
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith('New')
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
  })

  it('Escape cancels without saving', async () => {
    const onSave = vi.fn()
    const onCancel = vi.fn()
    const user = userEvent.setup()
    render(<CommentEditForm initialBody="Old" onSave={onSave} onCancel={onCancel} />)
    await user.click(screen.getByRole('textbox', { name: 'Edit comment' }))
    await user.keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('a failed save keeps the form open with an error', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('500'))
    const user = userEvent.setup()
    render(<CommentEditForm initialBody="Old" onSave={onSave} onCancel={vi.fn()} />)
    await user.type(screen.getByRole('textbox', { name: 'Edit comment' }), '!')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText("Couldn't save your edit. Please try again.")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })
})
