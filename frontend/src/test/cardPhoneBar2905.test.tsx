import { describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEscapeStack } from '../hooks/useEscapeStack'
import CardPhoneBar from '../components/Card/CardPhoneBar'

const Tier = ({ fn, priority }: { fn: () => boolean | void; priority: number }) => { useEscapeStack(fn, priority); return null }

// #2905 W3: the phone sheet's Move / Add / Comment bar.
describe('CardPhoneBar', () => {
  it('renders nothing when there is nothing to offer', () => {
    const { container } = render(<CardPhoneBar addActions={[]} onAdd={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('offers only the buttons the viewer can use', () => {
    render(<CardPhoneBar onComment={vi.fn()} addActions={[]} onAdd={vi.fn()} />)
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Comment'])
  })

  it('Move and Comment call back', async () => {
    const onMove = vi.fn(); const onComment = vi.fn()
    render(<CardPhoneBar onMove={onMove} onComment={onComment} addActions={['link']} onAdd={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Move' }))
    await userEvent.click(screen.getByRole('button', { name: 'Comment' }))
    expect(onMove).toHaveBeenCalledTimes(1)
    expect(onComment).toHaveBeenCalledTimes(1)
  })

  it('the open list sits between Add and Comment in tab order', async () => {
    render(<CardPhoneBar onMove={vi.fn()} onComment={vi.fn()} addActions={['checklist']} onAdd={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    const names = screen.getAllByRole('button').map((b) => b.textContent)
    expect(names).toEqual(['Move', 'Add', 'Checklist', 'Comment'])
  })

  it('Add lists the actions, runs one and closes; Escape closes and returns focus to Add', async () => {
    const onAdd = vi.fn()
    render(<CardPhoneBar addActions={['checklist', 'link']} onAdd={onAdd} />)
    const add = screen.getByRole('button', { name: 'Add' })
    expect(add).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(add)
    expect(add).toHaveAttribute('aria-expanded', 'true')
    const list = screen.getByRole('group', { name: 'Add to this card' })
    await userEvent.click(within(list).getByRole('button', { name: 'Link' }))
    expect(onAdd).toHaveBeenCalledWith('link')
    expect(screen.queryByRole('group', { name: 'Add to this card' })).toBeNull()
    await userEvent.click(add)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: 'Add to this card' })).toBeNull()
    expect(add).toHaveFocus()
  })

  it('Escape goes through the escape stack: a focused toast (61) takes it first, then the list, then the sheet (30)', async () => {
    const sheet = vi.fn()
    let toastFocused = true
    const toast = vi.fn(() => { if (!toastFocused) return false })
    render(<><Tier fn={sheet} priority={30} /><Tier fn={toast} priority={61} /><CardPhoneBar addActions={['link']} onAdd={vi.fn()} /></>)
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    await userEvent.keyboard('{Escape}')
    expect(toast).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('group', { name: 'Add to this card' })).toBeInTheDocument()
    toastFocused = false
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: 'Add to this card' })).toBeNull()
    expect(sheet).not.toHaveBeenCalled()
    await userEvent.keyboard('{Escape}')
    expect(sheet).toHaveBeenCalledTimes(1)
  })

  it('Escape that cancels an IME composition leaves the list open', async () => {
    render(<CardPhoneBar addActions={['link']} onAdd={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    act(() => { fireEvent.keyDown(document, { key: 'Escape', isComposing: true }) })
    expect(screen.getByRole('group', { name: 'Add to this card' })).toBeInTheDocument()
  })

  it('an outside tap closes the list, and the list goes when its actions do', async () => {
    const { rerender } = render(<CardPhoneBar addActions={['link']} onAdd={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    await userEvent.click(document.body)
    expect(screen.queryByRole('group', { name: 'Add to this card' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    rerender(<CardPhoneBar addActions={[]} onAdd={vi.fn()} onComment={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Add to this card' })).toBeNull()
  })
})
