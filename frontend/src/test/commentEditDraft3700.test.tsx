import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CommentEditForm from '../components/Card/CommentEditForm'
import KeptCommentText from '../components/Card/KeptCommentText'
import { clearCommentDrafts, editDraftKey, readEditDraft, writeEditDraft } from '../components/Card/commentDraft'
import type { CardComment } from '../types'

const key = editDraftKey(1, 7, 3)!
const comment = { id: 3, body: 'Theirs now', body_format: 'markdown' } as CardComment

describe('comment edit drafts (#3700)', () => {
  beforeEach(() => sessionStorage.clear())

  it('is kept per account, card and comment, and dropped with the comment drafts on logout', () => {
    writeEditDraft(key, { draft: 'mine', base: 'Old', uploads: [] })
    expect(readEditDraft(key)?.draft).toBe('mine')
    expect(readEditDraft(editDraftKey(2, 7, 3))).toBeNull()
    expect(readEditDraft(editDraftKey(1, 7, 4))).toBeNull()
    clearCommentDrafts()
    expect(sessionStorage.length).toBe(0)
  })

  it('keeps and reads nothing with no signed-in account', () => {
    expect(editDraftKey(undefined, 7, 3)).toBeUndefined()
    writeEditDraft(undefined, { draft: 'mine', base: 'Old', uploads: [] })
    expect(sessionStorage.length).toBe(0)
    expect(readEditDraft(undefined)).toBeNull()
  })

  it('ignores a stored value that is not an edit draft', () => {
    for (const raw of ['not json', '{"draft":1}', 'null']) {
      sessionStorage.setItem(key, raw)
      expect(readEditDraft(key)).toBeNull()
    }
  })

  it('stores what is typed, survives an unmount, and comes back on reopen', async () => {
    const user = userEvent.setup()
    const first = render(<CommentEditForm initialBody="Old" draftKey={key} onSave={vi.fn()} onCancel={vi.fn()} />)
    await user.clear(screen.getByRole('textbox', { name: 'Edit comment' }))
    await user.paste('Half done')
    first.unmount()
    expect(readEditDraft(key)).toEqual({ draft: 'Half done', base: 'Old', uploads: [] })
    render(<CommentEditForm initialBody="Old" draftKey={key} onSave={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByRole('textbox', { name: 'Edit comment' })).toHaveTextContent('Half done')
    expect(screen.getByTestId('comment-edit-note')).toHaveTextContent('Unsaved changes restored')
  })

  it('an untouched edit stores nothing; Cancel forgets a changed one', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    render(<CommentEditForm initialBody="Old" draftKey={key} onSave={vi.fn()} onCancel={onCancel} />)
    expect(sessionStorage.length).toBe(0)
    await user.click(screen.getByRole('textbox', { name: 'Edit comment' }))
    await user.paste(' more')
    expect(readEditDraft(key)).not.toBeNull()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalled()
    expect(readEditDraft(key)).toBeNull()
  })

  it('a restored edit with uploaded images still asks before Cancel, then forgets it', async () => {
    writeEditDraft(key, { draft: 'Old ![a](attachment:9)', base: 'Old', uploads: [9] })
    const onDiscardImages = vi.fn()
    const user = userEvent.setup()
    render(<CommentEditForm initialBody="Old" draftKey={key} onSave={vi.fn()} onCancel={vi.fn()} onDiscardImages={onDiscardImages} />)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(readEditDraft(key)).not.toBeNull()
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onDiscardImages).toHaveBeenCalledWith([9])
    expect(readEditDraft(key)).toBeNull()
  })

  it('says when the comment changed since the draft began, and shows the saved text', () => {
    writeEditDraft(key, { draft: 'Mine', base: 'Old', uploads: [] })
    render(<CommentEditForm initialBody="Theirs now" comment={comment} draftKey={key} onSave={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByRole('textbox', { name: 'Edit comment' })).toHaveTextContent('Mine')
    expect(screen.getByTestId('comment-edit-note')).toHaveTextContent('changed elsewhere')
    expect(screen.getByTestId('comment-edit-theirs')).toHaveTextContent('Theirs now')
  })

  it('an untouched open edit follows a comment saved elsewhere', () => {
    const view = render(<CommentEditForm initialBody="Old" draftKey={key} onSave={vi.fn()} onCancel={vi.fn()} />)
    view.rerender(<CommentEditForm initialBody="Newer" draftKey={key} onSave={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByRole('textbox', { name: 'Edit comment' })).toHaveTextContent('Newer')
    expect(screen.queryByTestId('comment-edit-note')).toBeNull()
  })
})

describe('KeptCommentText (#3700)', () => {
  it('copies the text, says when it cannot, and discards only after a confirm', async () => {
    const user = userEvent.setup()
    const onDiscard = vi.fn()
    const write = vi.spyOn(navigator.clipboard, 'writeText')
    render(<KeptCommentText text="Unsent words" kind="comment" onDiscard={onDiscard} />)
    await user.click(screen.getByRole('button', { name: 'Copy text' }))
    expect(write).toHaveBeenCalledWith('Unsent words')
    expect(screen.getByText('Copied')).toBeInTheDocument()
    write.mockRejectedValueOnce(new Error('no'))
    await user.click(screen.getByRole('button', { name: 'Copy text' }))
    expect(screen.getByText("Couldn't copy. Select the text instead.")).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Discard text' }))
    await user.click(screen.getByRole('button', { name: 'Keep it' }))
    expect(onDiscard).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Discard text' }))
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onDiscard).toHaveBeenCalled()
  })
})
