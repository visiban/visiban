import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { BoardSkeleton, BoardEmptyState, BoardNoMatchState, BoardOfflineBanner, BoardLoadError, ViewOnlyNotice } from '../components/Board/BoardStates'
import { emptyBoardSentence, noMatchLine } from '../components/Board/boardStateCopy'

describe('board states (#2276)', () => {
  it('skeleton announces Loading board and is busy; blocks stop pulsing for reduced motion', () => {
    const { container } = render(<BoardSkeleton />)
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Loading board')).toBeInTheDocument()
    const pulsing = container.querySelectorAll('.animate-pulse')
    expect(pulsing.length).toBeGreaterThan(0)
    pulsing.forEach((el) => expect(el.className).toContain('motion-reduce:animate-none'))
  })

  it('empty state names the first column and fires Add a card', async () => {
    const onAdd = vi.fn()
    render(<BoardEmptyState firstColumnName="Prospect" onAddCard={onAdd} />)
    expect(screen.getByText('No cards yet')).toBeInTheDocument()
    expect(screen.getByText('Add the first card to Prospect.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Add a card' }))
    expect(onAdd).toHaveBeenCalledOnce()
  })

  it('empty state drops the button when adding is not allowed', () => {
    render(<BoardEmptyState firstColumnName="Prospect" />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('offline banner reads Offline and says moves are paused (#2325, spec § States)', () => {
    render(<BoardOfflineBanner />)
    const banner = screen.getByRole('status')
    expect(banner).toHaveTextContent('Offline. Reconnecting. Moves are paused until the board is live again.')
    // Amber while reconnecting (#2342).
    expect(banner).toHaveAttribute('data-state', 'reconnecting')
    expect(banner).toHaveClass('border-warning/40', 'bg-warning/10', 'text-warning-on-tint')
    expect(banner).not.toHaveClass('text-danger-on-tint')
  })

  it('offline banner says live updates are off and moves are paused when the socket failed', () => {
    render(<BoardOfflineBanner failed />)
    const banner = screen.getByRole('status')
    expect(banner).toHaveTextContent('Offline. Live updates are off and moves are paused. Reload the page to reconnect.')
    // Danger-toned once failed, matching the chip (#2342).
    expect(banner).toHaveAttribute('data-state', 'failed')
    expect(banner).toHaveClass('border-danger-emphasis/40', 'bg-danger-bg/30', 'text-danger-on-tint')
    expect(banner).not.toHaveClass('text-warning-on-tint')
  })

  it('load error offers Try again', async () => {
    const onRetry = vi.fn()
    render(<main><BoardLoadError onRetry={onRetry} /></main>)
    expect(screen.getByRole('alert')).toHaveTextContent("The board didn't load.")
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledOnce()
    // The page landmark takes focus before the reload clears the error (#2575); the tabindex is only lent.
    const main = screen.getByRole('main')
    expect(main).toHaveFocus()
    main.blur()
    expect(main).not.toHaveAttribute('tabindex')
  })

  it('view-only notice renders', () => {
    render(<ViewOnlyNotice />)
    expect(screen.getByRole('note')).toHaveTextContent('View only.')
  })
})

describe('board states (#2324)', () => {
  it.each([
    [true, true, 'Add the first card to Prospect, or import cards from a file.'],
    [true, false, 'Add the first card to Prospect.'],
    [false, true, 'Import cards from a file to get started.'],
    [false, false, 'Cards added to this board will show up here.'],
  ])('sentence for add=%s import=%s', (add, imp, text) => {
    expect(emptyBoardSentence('Prospect', add, imp)).toBe(text)
  })

  it('Import cards is a link to the group import flow, after Add a card', () => {
    render(<MemoryRouter><BoardEmptyState firstColumnName="Prospect" onAddCard={vi.fn()} importHref="/groups/5?import=1" /></MemoryRouter>)
    const link = screen.getByRole('link', { name: 'Import cards' })
    expect(link).toHaveAttribute('href', '/groups/5?import=1')
    expect(screen.getByRole('button', { name: 'Add a card' }).compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText('Add the first card to Prospect, or import cards from a file.')).toBeInTheDocument()
  })

  it.each([
    ['overdue', null, 'No cards are overdue'],
    ['stale', 3, 'No cards are stale'],
    ['due_soon', null, 'No cards are due soon'],
    ['due_soon', 0, 'No cards match the active filters'],
    ['all', 0, 'No cards match the active filters'],
  ] as const)('no-match line for chip %s, panel matches %s', (chip, n, line) => {
    expect(noMatchLine(chip, n)).toBe(line)
  })

  it('noMatchLine names every chip that is on (#2934)', () => {
    expect(noMatchLine(['overdue', 'stale'], null)).toBe('No cards are overdue or stale')
    expect(noMatchLine(['stale', 'due_soon', 'overdue'], 4)).toBe('No cards are overdue, stale or due soon')
    expect(noMatchLine(['overdue', 'stale'], 0)).toBe('No cards match the active filters')
    expect(noMatchLine([], 3)).toBe('No cards match the active filters')
  })

  it('the no-match panel shows its line and Show all cards', async () => {
    const onShowAll = vi.fn()
    render(<BoardNoMatchState line="No cards are due soon" onShowAll={onShowAll} />)
    expect(screen.getByRole('status')).toHaveTextContent('No cards are due soon')
    await userEvent.click(screen.getByRole('button', { name: 'Show all cards' }))
    expect(onShowAll).toHaveBeenCalledOnce()
  })
})

// #2450: the reference draws the lead-ins and the no-match line in bold (700), not semibold.
describe('board state emphasis (#2450)', () => {
  it('lead-ins and the no-match line are bold and the no-match panel is compact', () => {
    const { unmount } = render(<ViewOnlyNotice />)
    expect(screen.getByText('View only.')).toHaveClass('font-bold')
    unmount()
    const u2 = render(<main><BoardLoadError onRetry={vi.fn()} /></main>)
    expect(screen.getByText("The board didn't load.")).toHaveClass('font-bold')
    u2.unmount()
    render(<BoardNoMatchState line="No cards are due soon" onShowAll={vi.fn()} />)
    expect(screen.getByText('No cards are due soon')).toHaveClass('font-bold')
    expect(screen.getByTestId('board-no-match')).toHaveClass('py-4')
  })
})

describe('noColumnsSentence (#3231)', () => {
  it('tells an admin how to start and anyone else who can', async () => {
    const { noColumnsSentence } = await import('../components/Board/boardStateCopy')
    expect(noColumnsSentence(true)).toBe('No columns yet. Add one to get started.')
    expect(noColumnsSentence(false)).toBe('No columns yet. A board admin can add them.')
  })
})
