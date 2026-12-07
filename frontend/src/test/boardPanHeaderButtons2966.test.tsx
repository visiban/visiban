/**
 * The board's Space-to-pan must leave Space to a focused column-header button (#2966).
 * ColumnHeader under a live useBoardPan, driven by real keyboard events through userEvent:
 * Space presses each header button, as Enter does, and still arms pan off a control.
 */
import { describe, it, expect, vi } from 'vitest'
import React, { useState } from 'react'
import { render, screen, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ColumnHeader from '../components/Board/ColumnHeader'
import { useBoardPan } from '../hooks/useBoardPan'
import type { Column } from '../types'

vi.mock('../api/boards', () => ({ updateColumn: vi.fn() }))

const column: Column = {
  id: 10, uid: 'coluid000001', name: 'Discovery', position: 1, color: '#3B82F6',
  wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false,
  policy: { v: 1, entry: ['Has an owner'], done: [], mode: 'confirm' },
} as Column

function Harness(props: React.ComponentProps<typeof ColumnHeader>) {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  useBoardPan(el)
  return <div ref={setEl} data-testid="board-scroll"><ColumnHeader {...props} /><span data-testid="plain">plain</span></div>
}

function setup() {
  const props: React.ComponentProps<typeof ColumnHeader> = {
    column, cards: [], boardId: 1, isAdmin: true,
    onColumnUpdated: vi.fn(), onRequestDelete: vi.fn(),
    collapsed: false, onToggleCollapse: vi.fn(), onAddCard: vi.fn(),
    isCommitmentPoint: true, commitmentInProgress: 3,
  }
  render(<Harness {...props} />)
  return { props, user: userEvent.setup(), scroll: screen.getByTestId('board-scroll') }
}

describe('Space on a focused column-header button presses it, and pan stays off (#2966)', () => {
  it('the Policy button opens the policy', async () => {
    const { user, scroll } = setup()
    const policy = screen.getByRole('button', { name: /^Column policy for Discovery/ })
    act(() => policy.focus())
    await user.keyboard(' ')
    expect(policy).toHaveAttribute('aria-expanded', 'true')
    expect(scroll.style.cursor).toBe('')
  })

  it('the add (+) button adds a card', async () => {
    const { user, props, scroll } = setup()
    act(() => screen.getByRole('button', { name: 'Add card to Discovery' }).focus())
    await user.keyboard(' ')
    expect(props.onAddCard).toHaveBeenCalledOnce()
    expect(scroll.style.cursor).toBe('')
  })

  it('the collapse chevron collapses the column', async () => {
    const { user, props, scroll } = setup()
    act(() => screen.getByRole('button', { name: 'Collapse column Discovery' }).focus())
    await user.keyboard(' ')
    expect(props.onToggleCollapse).toHaveBeenCalledOnce()
    expect(scroll.style.cursor).toBe('')
  })

  it('the commitment glyph opens its popover once, natively (no keyup workaround)', async () => {
    const { user, scroll } = setup()
    const glyph = screen.getByRole('button', { name: 'About the commitment point' })
    act(() => glyph.focus())
    await user.keyboard(' ')
    expect(glyph).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('dialog', { name: 'Commitment point' })).toHaveLength(1)
    expect(scroll.style.cursor).toBe('')
  })

  it('Space held off a control still arms pan', async () => {
    const { user, scroll } = setup()
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    await user.keyboard('[Space>]')
    expect(scroll.style.cursor).toBe('grab')
    await user.keyboard('[/Space]')
    expect(scroll.style.cursor).toBe('')
  })
})
