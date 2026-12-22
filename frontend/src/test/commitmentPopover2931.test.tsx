/**
 * The commitment point's glyph button, popover and heading text in ColumnHeader (#2931).
 * Real keyboard through userEvent; the shared Tooltip is real too.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, within, act, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ColumnHeader from '../components/Board/ColumnHeader'
import CommitmentPopover from '../components/Board/CommitmentPopover'
import { IN_PROGRESS_POSITIONAL_NOTE, inProgressSentence } from '../utils/commitment'
import Tooltip from '../components/Common/Tooltip'
import type { Column } from '../types'

vi.mock('../api/boards', () => ({ updateColumn: vi.fn() }))

const GLYPH_NAME = 'About the commitment point'
const TOOLTIP = 'Commitment point: cycle time and age start here'
const SR_SUFFIX = ', commitment point. Cycle time and age start here.'

function makeColumn(overrides: Partial<Column> = {}): Column {
  return {
    id: 10, uid: 'coluid000001', name: 'Discovery', position: 1, color: '#3B82F6',
    wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false,
    policy: null,
    ...overrides,
  }
}

function renderHeader(over: Partial<React.ComponentProps<typeof ColumnHeader>> = {}) {
  const props: React.ComponentProps<typeof ColumnHeader> = {
    column: makeColumn(), cards: [], boardId: 1, isAdmin: true,
    onColumnUpdated: vi.fn(), onRequestDelete: vi.fn(),
    collapsed: false, onToggleCollapse: vi.fn(),
    isCommitmentPoint: true, commitmentInProgress: 20,
    ...over,
  }
  const utils = render(<><ColumnHeader {...props} /><button type="button">Elsewhere</button></>)
  return { props, ...utils }
}

const glyph = () => screen.getByRole('button', { name: GLYPH_NAME })

beforeEach(() => { vi.clearAllMocks() })

describe('IN_PROGRESS_POSITIONAL_NOTE (#2985)', () => {
  it('says the count is where cards are now, so a card moved back is not included', () => {
    expect(IN_PROGRESS_POSITIONAL_NOTE).toBe('This counts where cards are now. A card that was moved back to an earlier column is not counted.')
  })
})

describe('inProgressSentence', () => {
  it('says "No cards" for zero, singular for one, plural otherwise', () => {
    expect(inProgressSentence(0)).toBe('No cards are in progress past it.')
    expect(inProgressSentence(1)).toBe('1 card is in progress past it.')
    expect(inProgressSentence(2)).toBe('2 cards are in progress past it.')
    expect(inProgressSentence(20)).toBe('20 cards are in progress past it.')
  })
})

describe('ColumnHeader — commitment glyph button (#2931)', () => {
  it('is drawn only on the commitment column', () => {
    renderHeader({ isCommitmentPoint: false })
    expect(screen.queryByRole('button', { name: GLYPH_NAME })).not.toBeInTheDocument()
    expect(screen.queryByTestId('commitment-glyph')).not.toBeInTheDocument()
  })

  it('is absent when the column is hidden, even if flagged', () => {
    renderHeader({ hidden: true })
    expect(screen.queryByRole('button', { name: GLYPH_NAME })).not.toBeInTheDocument()
  })

  it('is a 24px button with an aria-hidden glyph, primary in light and primary-emphasis in dark, adding no height', () => {
    renderHeader()
    const btn = glyph()
    expect(btn).toHaveAttribute('type', 'button')
    expect(btn).toHaveAttribute('aria-haspopup', 'dialog')
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    expect(btn.className).toMatch(/\bw-6\b/)
    expect(btn.className).toMatch(/\bh-6\b/)
    expect(btn.className).toContain('-my-0.5')
    expect(btn.className).toContain('text-primary dark:text-primary-emphasis')
    expect(btn.className).toContain('focus:ring-2 focus:ring-primary-emphasis')
    expect(btn.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    // It lives in the name row, after the name and before the stats, and the row keeps h-5.
    const line = screen.getByTestId('column-header-line')
    expect(line.className).toMatch(/(^|\s)h-5(\s|$)/)
    expect(line.contains(btn)).toBe(true)
    const stats = screen.getByTestId('column-stats')
    expect(btn.compareDocumentPosition(stats) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const name = screen.getByRole('button', { name: /^Discovery/ })
    expect(name.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows the tooltip on hover and on keyboard focus', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.hover(glyph())
    expect(await screen.findByText(TOOLTIP)).toBeInTheDocument()
    await user.unhover(glyph())
    await waitFor(() => expect(screen.queryByText(TOOLTIP)).not.toBeInTheDocument())
    act(() => glyph().focus())
    expect(await screen.findByText(TOOLTIP)).toBeInTheDocument()
    expect(glyph()).toHaveAttribute('aria-describedby', screen.getByText(TOOLTIP).id)
  })

  it.each([
    ['a click', async (user: ReturnType<typeof userEvent.setup>) => { await user.click(glyph()) }],
    ['Enter', async (user: ReturnType<typeof userEvent.setup>) => { act(() => glyph().focus()); await user.keyboard('{Enter}') }],
    ['Space', async (user: ReturnType<typeof userEvent.setup>) => { act(() => glyph().focus()); await user.keyboard(' ') }],
  ])('opens the popover on %s, and hides the tooltip while it is open', async (_how, open) => {
    const user = userEvent.setup()
    renderHeader()
    await open(user)
    const dialog = screen.getByRole('dialog', { name: 'Commitment point' })
    expect(glyph()).toHaveAttribute('aria-expanded', 'true')
    expect(dialog).toHaveFocus()
    expect(screen.queryByText(TOOLTIP)).not.toBeInTheDocument()
  })

  it('popover content, in order, for an admin with the settings opener', async () => {
    const user = userEvent.setup()
    const onOpenCommitmentSetting = vi.fn()
    renderHeader({ onOpenCommitmentSetting })
    await user.click(glyph())
    const dialog = screen.getByRole('dialog', { name: 'Commitment point' })
    expect(dialog.style.width).toContain('300px')
    expect(within(dialog).getByRole('heading', { name: 'Commitment point' })).toBeInTheDocument()
    expect(within(dialog).getByTestId('commitment-glyph')).toHaveAttribute('aria-hidden', 'true')
    const text = dialog.textContent ?? ''
    const order = [
      'Cycle time and age start when a card reaches Discovery or a later column.',
      '20 cards are in progress past it.',
      'Changing it re-measures past cards.',
      'Change in board settings',
      'What is a commitment point?',
    ].map((s) => text.indexOf(s))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    const help = within(dialog).getByRole('link', { name: /What is a commitment point\?/ })
    expect(help.getAttribute('href')).toContain('flow-metrics')
    expect(help.getAttribute('href')).toContain('#commitment-point')

    await user.click(within(dialog).getByRole('button', { name: 'Change in board settings' }))
    expect(onOpenCommitmentSetting).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // Focus is parked on the glyph so the settings modal can restore it there on close.
    expect(glyph()).toHaveFocus()
  })

  it('a viewer gets the explanation without "Change in board settings"', async () => {
    const user = userEvent.setup()
    renderHeader({ isAdmin: false, onOpenCommitmentSetting: undefined, commitmentInProgress: 1 })
    await user.click(glyph())
    const dialog = screen.getByRole('dialog', { name: 'Commitment point' })
    expect(within(dialog).getByText('1 card is in progress past it.')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Change in board settings' })).not.toBeInTheDocument()
  })

  it('an admin without the opener (demo mode) gets no settings button either', async () => {
    const user = userEvent.setup()
    renderHeader({ commitmentInProgress: 0 })
    await user.click(glyph())
    const dialog = screen.getByRole('dialog', { name: 'Commitment point' })
    expect(within(dialog).getByText('No cards are in progress past it.')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Change in board settings' })).not.toBeInTheDocument()
  })

  it('Escape closes the popover and returns focus to the glyph', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.click(glyph())
    expect(screen.getByRole('dialog')).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(glyph()).toHaveFocus()
    expect(glyph()).toHaveAttribute('aria-expanded', 'false')
  })

  it('Close closes the popover and returns focus to the glyph', async () => {
    const user = userEvent.setup()
    renderHeader()
    act(() => glyph().focus())
    await user.keyboard('{Enter}')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(glyph()).toHaveFocus()
  })

  it('a click outside, or focus leaving it, closes the popover', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.click(glyph())
    await user.click(document.body)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(glyph()).toHaveFocus())
    await user.click(glyph())
    act(() => screen.getByRole('button', { name: 'Elsewhere' }).focus())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('a click on another focusable control closes it and that control keeps the focus', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.click(glyph())
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus()
  })

  it('a second click on the glyph toggles the popover closed', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.click(glyph())
    await user.click(glyph())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('closes for good when the column stops being the commitment point', async () => {
    const user = userEvent.setup()
    const { props, rerender } = renderHeader()
    await user.click(glyph())
    rerender(<><ColumnHeader {...props} isCommitmentPoint={false} /><button type="button">Elsewhere</button></>)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    rerender(<><ColumnHeader {...props} isCommitmentPoint /><button type="button">Elsewhere</button></>)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('ColumnHeader — commitment heading text (#2931)', () => {
  it('the admin name button reads "Discovery, commitment point. Cycle time and age start here."', () => {
    renderHeader({ isAdmin: true })
    // The accessible-name algorithm may put a space before the comma (the sr-only span is
    // absolutely positioned); speech is the same either way.
    expect(screen.getByRole('button', { name: /^Discovery ?, commitment point\. Cycle time and age start here\.$/ })).toBeInTheDocument()
  })

  it('the non-admin focusable name carries the same text', () => {
    renderHeader({ isAdmin: false })
    // #2939 dropped the name's native `title`, so the name is found through its sr-only suffix.
    const name = screen.getByText(SR_SUFFIX).parentElement as HTMLElement
    expect(name).toHaveAttribute('tabindex', '0')
    expect(name).not.toHaveAttribute('title')
    expect(name.textContent).toBe(`Discovery${SR_SUFFIX}`)
    expect(within(name).getByText(SR_SUFFIX)).toHaveClass('sr-only')
  })

  it('other columns keep their plain name', () => {
    renderHeader({ isCommitmentPoint: false })
    expect(screen.getByRole('button', { name: 'Discovery' })).toBeInTheDocument()
    expect(screen.queryByText(SR_SUFFIX)).not.toBeInTheDocument()
  })
})

describe('ColumnHeader — collapsed commitment column (#2931)', () => {
  it('the glyph button takes the status-glyph slot, and Expand still works', async () => {
    const user = userEvent.setup()
    const onToggleCollapse = vi.fn()
    renderHeader({ collapsed: true, onToggleCollapse, column: makeColumn({ wip_limit: 1 }), cards: [{ id: 1 }, { id: 2 }] as never })
    const strip = screen.getByTestId('collapsed-column-header')
    const btn = within(strip).getByRole('button', { name: GLYPH_NAME })
    // Above the stretched Expand button, and it adds no width: a 24px target on a 12px layout box,
    // reaching left over the count, with the glyph at its right end.
    expect(btn.className).toContain('relative z-[1]')
    expect(btn.className).toContain('-ml-3 justify-end')
    expect(btn.querySelector('svg')).toHaveAttribute('width', '12')
    // The over-limit glyph it displaces stays in the Expand name.
    expect(strip.querySelector('[data-status-icon="warning"]')).toBeNull()
    const expand = within(strip).getByRole('button', { name: /^Expand Discovery, over WIP limit \(2\/1\).*, commitment point$/ })
    await user.click(btn)
    expect(screen.getByRole('dialog', { name: 'Commitment point' })).toBeInTheDocument()
    expect(onToggleCollapse).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(btn).toHaveFocus()
    // Keyboard order: Expand, the admin drag handle (the dot), then the glyph.
    act(() => expand.focus())
    await user.tab()
    expect(screen.getByTitle('Drag to reorder')).toHaveFocus()
    await user.tab()
    expect(btn).toHaveFocus()
    await user.click(expand)
    expect(onToggleCollapse).toHaveBeenCalledTimes(1)
  })

  it('a collapsed non-commitment column keeps its status glyph', () => {
    renderHeader({ collapsed: true, isCommitmentPoint: false, column: makeColumn({ wip_limit: 1 }), cards: [{ id: 1 }, { id: 2 }] as never })
    const strip = screen.getByTestId('collapsed-column-header')
    expect(document.querySelector('[data-status-icon="warning"]')).not.toBeNull()
    expect(within(strip).queryByRole('button', { name: GLYPH_NAME })).not.toBeInTheDocument()
  })
})

describe('Tooltip — forwards the child ref (#2931)', () => {
  it('keeps a trigger ref (object and callback) working inside a Tooltip', () => {
    const objectRef = React.createRef<HTMLButtonElement>()
    const callback = vi.fn()
    render(
      <>
        <Tooltip content="A"><button ref={objectRef}>One</button></Tooltip>
        <Tooltip content="B"><button ref={callback}>Two</button></Tooltip>
      </>,
    )
    expect(objectRef.current).toBe(screen.getByRole('button', { name: 'One' }))
    expect(callback).toHaveBeenCalledWith(screen.getByRole('button', { name: 'Two' }))
  })
})

describe('CommitmentPopover standalone', () => {
  it('names the dialog by its title and is non-modal', () => {
    const triggerRef = React.createRef<HTMLButtonElement>()
    render(<CommitmentPopover columnName="Demo" inProgress={3} anchorRect={new DOMRect(10, 10, 24, 24)} onDismiss={vi.fn()} triggerRef={triggerRef} />)
    const dialog = screen.getByRole('dialog', { name: 'Commitment point' })
    expect(dialog).not.toHaveAttribute('aria-modal')
    expect(within(dialog).getByText('3 cards are in progress past it.')).toBeInTheDocument()
    expect(within(dialog).getByTestId('commitment-in-progress-note')).toHaveTextContent(IN_PROGRESS_POSITIONAL_NOTE)
  })
})
