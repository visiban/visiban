/**
 * #2347: the card selection checkbox has no hover to reveal it on touch, so it is always shown
 * there, and the card's first lines keep clear of it.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import { CARD as FIXTURE } from '../../e2e/fixtures/board'
import type { Card } from '../types'

const CARD = FIXTURE as unknown as Card
// #2892: the selection box is top-left, so the title clears it on the left.
const PAD = '[@media(pointer:coarse)]:pl-5'

describe('card selection checkbox on a coarse pointer (#2347)', () => {
  it('is shown, and the title keeps clear of it', () => {
    render(<CardItem card={CARD} onSelect={vi.fn()} />)
    expect(screen.getByRole('checkbox', { name: 'Select card First task' })).toHaveClass('[@media(pointer:coarse)]:opacity-100')
    expect(screen.getByText('First task')).toHaveClass(PAD)
  })

  // jsdom has no layout: -15px each side of the 14px padding box is 44px (#2892; it was -5px, 24px).
  it('has a 44px hit area on coarse pointers, like the more-actions button', () => {
    render(<CardItem card={CARD} onSelect={vi.fn()} />)
    expect(screen.getByRole('checkbox', { name: 'Select card First task' })).toHaveClass(
      'after:absolute', '[@media(pointer:coarse)]:after:-inset-[15px]', "after:content-['']",
    )
  })

  // #2906 (N2): at fine pointers the 16px box gets a 24px hit area (-4px each side).
  it('has a 24px hit area at fine pointers', () => {
    render(<CardItem card={CARD} onSelect={vi.fn()} />)
    expect(screen.getByRole('checkbox', { name: 'Select card First task' })).toHaveClass('after:-inset-y-1', 'after:-left-1', 'after:right-0')
  })

  it('reserves the room on the whole Dense row', () => {
    render(<CardItem card={CARD} density="dense" onSelect={vi.fn()} />)
    expect(screen.getByTestId('card-dense-row')).toHaveClass(PAD)
  })

  // #2923: at fine pointers a selected card and a keyboard-focused one reserve the box's room; pointer focus never does
  // (a mouse press focuses the card, and a reserve there shifted the title 20px on every press). The layout proof is
  // in e2e/card-face.spec.ts; this pins the classes.
  it('reserves the room at fine pointers while selected or keyboard-focused, never on pointer focus', () => {
    const { rerender, container } = render(<CardItem card={CARD} onSelect={vi.fn()} />)
    const title = () => screen.getByText('First task')
    // the named group sits on the card root itself, so an outer `group` (a column, a lane) cannot drive the reserve
    expect(container.querySelector(`[data-card-id="${CARD.id}"]`)).toHaveClass('group', 'group/card')
    expect(title()).toHaveClass('group-focus-visible/card:pl-5', 'group-has-[:focus-visible]/card:pl-5')
    expect(title().className).not.toMatch(/focus-within:pl-5/)
    expect(title().className).not.toMatch(/(^|\s)pl-5(\s|$)/)
    rerender(<CardItem card={CARD} onSelect={vi.fn()} selected />)
    expect(title().className).toMatch(/(^|\s)pl-5(\s|$)/)
  })

  it('reserves nothing when the card cannot be selected', () => {
    render(<CardItem card={CARD} />)
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByText('First task')).not.toHaveClass(PAD)
  })
})

