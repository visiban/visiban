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
const PAD = 'pl-5'

describe('card selection checkbox on a device with no hover (#2347)', () => {
  it('is shown, and the title keeps clear of it', () => {
    render(<CardItem card={CARD} onSelect={vi.fn()} />)
    expect(screen.getByRole('checkbox', { name: 'Select card First task' })).toHaveClass('[@media(hover:none)]:opacity-100')
    expect(screen.getByText('First task')).toHaveClass(PAD)
  })

  // jsdom has no layout: -5px each side of the 14px padding box measured 24px in Chromium.
  it('has a 24px hit area on touch', () => {
    render(<CardItem card={CARD} onSelect={vi.fn()} />)
    expect(screen.getByRole('checkbox', { name: 'Select card First task' })).toHaveClass(
      '[@media(hover:none)]:after:absolute', '[@media(hover:none)]:after:-inset-[5px]', "[@media(hover:none)]:after:content-['']",
    )
  })

  it('reserves the room on the whole Dense row', () => {
    render(<CardItem card={CARD} density="dense" onSelect={vi.fn()} />)
    expect(screen.getByTestId('card-dense-row')).toHaveClass(PAD)
  })

  it('reserves nothing when the card cannot be selected', () => {
    render(<CardItem card={CARD} />)
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByText('First task')).not.toHaveClass(PAD)
  })
})
