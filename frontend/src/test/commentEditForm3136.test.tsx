import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import CommentEditForm from '../components/Card/CommentEditForm'

describe('CommentEditForm (#3136)', () => {
  it('focuses the box with the old body', () => {
    render(<CommentEditForm initialBody="Old text" onSave={vi.fn()} onCancel={vi.fn()} />)
    const box = screen.getByRole('textbox', { name: 'Edit comment' })
    expect(box).toHaveValue('Old text')
    expect(box).toHaveFocus()
  })

  it('Ctrl+Enter saves once; Save is disabled for a blank body', async () => {
    const onSave = vi.fn(() => new Promise<void>(() => {}))
    const user = userEvent.setup()
    render(<CommentEditForm initialBody="Old" onSave={onSave} onCancel={vi.fn()} />)
    const box = screen.getByRole('textbox', { name: 'Edit comment' })
    await user.clear(box)
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.type(box, 'New')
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
