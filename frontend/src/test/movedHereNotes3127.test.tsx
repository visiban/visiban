/**
 * #3127 — one-time "Moved here" notes for Board actions and View: shown one at a time in order, never take focus,
 * dismissed by Esc or "Got it", held back (and not spent) while the onboarding tour runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.unmock('../hooks/useMovedHereNotes') // setup.ts stubs the hook for every other file
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import MovedHereNote from '../components/Board/MovedHereNote'
import BoardViewMenu from '../components/Board/BoardViewMenu'
import { MOVED_HERE_COPY, MOVED_HERE_KEY, useMovedHereNotes } from '../hooks/useMovedHereNotes'
import { markOnboardingTourRunning } from '../utils/onboardingTourRunning'

function Harness({ phone = false }: { phone?: boolean }) {
  const notes = useMovedHereNotes()
  return (
    <div>
      <button type="button">Board actions trigger</button>
      <button type="button">View trigger</button>
      {notes.current && <MovedHereNote id={notes.current} phone={phone} onDismiss={() => notes.dismiss(notes.current!)} />}
    </div>
  )
}

const stored = () => JSON.parse(localStorage.getItem(MOVED_HERE_KEY) ?? 'null')

describe('Moved here notes (#3127)', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  it('shows Board actions first, then View after it is dismissed with Got it, then nothing', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    expect(screen.getByRole('status')).toHaveTextContent(MOVED_HERE_COPY['board-actions'])
    expect(screen.getByText('Moved here')).toBeTruthy()
    expect(screen.getAllByRole('status')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Got it' }))
    expect(stored()).toEqual(['board-actions'])
    expect(screen.getByRole('status')).toHaveTextContent(MOVED_HERE_COPY.view)
    await user.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByRole('status')).toBeNull()
    expect(stored()).toEqual(['board-actions', 'view'])
  })

  it('shows once per browser: a remount with both ids stored draws nothing', () => {
    localStorage.setItem(MOVED_HERE_KEY, JSON.stringify(['board-actions', 'view']))
    render(<Harness />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('never takes focus on show, and says so', () => {
    const before = document.activeElement
    render(<Harness />)
    expect(document.activeElement).toBe(before)
    expect(screen.getByRole('status')).not.toContainElement(document.activeElement as HTMLElement)
    expect(screen.getByText("Doesn't take focus · Esc closes")).toBeTruthy()
  })

  it('Esc dismisses the note and moves on to the next', () => {
    render(<Harness />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(stored()).toEqual(['board-actions'])
    expect(screen.getByRole('status')).toHaveTextContent(MOVED_HERE_COPY.view)
  })

  it('draws nothing while the tour runs, never marks a note seen while held back, and shows once it ends', () => {
    let clear!: () => void
    act(() => { clear = markOnboardingTourRunning() })
    render(<Harness />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(localStorage.getItem(MOVED_HERE_KEY)).toBeNull()
    act(() => clear())
    expect(screen.getByRole('status')).toHaveTextContent(MOVED_HERE_COPY['board-actions'])
    expect(localStorage.getItem(MOVED_HERE_KEY)).toBeNull()
  })

  it('right-aligns under the trigger on a phone, left-aligns elsewhere', () => {
    const { unmount } = render(<Harness phone />)
    expect(screen.getByRole('status').dataset.align).toBe('right')
    unmount()
    render(<Harness />)
    expect(screen.getByRole('status').dataset.align).toBe('left')
  })

  it('fails safe when storage throws or holds junk', () => {
    localStorage.setItem(MOVED_HERE_KEY, '{not json')
    const { unmount } = render(<Harness />)
    expect(screen.getByRole('status')).toHaveTextContent(MOVED_HERE_COPY['board-actions'])
    unmount()
    localStorage.setItem(MOVED_HERE_KEY, JSON.stringify({ a: 1 }))
    const second = render(<Harness />)
    expect(screen.getByRole('status')).toHaveTextContent(MOVED_HERE_COPY['board-actions'])
    second.unmount()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.getByRole('status')).toHaveTextContent(MOVED_HERE_COPY.view)
  })

  it('View: opening the menu spends its note and the note hides while open', async () => {
    const user = userEvent.setup()
    const onOpened = vi.fn()
    render(
      <BoardViewMenu
        presetPicker={<span />} overlayPicker={<span />} density="standard" onDensityChange={vi.fn()}
        cardLayout="expanded" onCardLayoutChange={vi.fn()} allColumnsCollapsed={false} allColumnsExpanded
        onCollapseColumns={vi.fn()} onExpandColumns={vi.fn()} showArchived={false} onToggleArchived={vi.fn()}
        movedHereNote={<MovedHereNote id="view" phone={false} onDismiss={vi.fn()} />} onOpened={onOpened}
      />,
    )
    expect(screen.getByRole('status', { name: /Moved here/ })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'View' }))
    expect(onOpened).toHaveBeenCalled()
    expect(screen.queryByTestId('moved-here-view')).toBeNull()
  })
})
