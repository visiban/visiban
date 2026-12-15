import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { Card, CardMovement, Column } from '../types'

vi.mock('../api/cards', () => ({ getCardMovements: vi.fn() }))

import { getCardMovements } from '../api/cards'
import CardTimePerStage from '../components/Card/CardTimePerStage'

const mockGet = getCardMovements as ReturnType<typeof vi.fn>
const DAY = 86_400_000
const t0 = Date.parse('2026-01-01T00:00:00Z')
const col = (id: number, name: string, position: number) => ({ id, name, position }) as unknown as Column
const columns = [col(1, 'Todo', 0), col(2, 'Doing', 1), col(3, 'Done', 2)]
const card = (over: Partial<Card> = {}) =>
  ({ id: 9, column: 2, swimlane: 5, version: 1, created_at: new Date(t0).toISOString(), ...over }) as unknown as Card
const move = (over: Partial<CardMovement>): CardMovement => ({
  id: 1, movement_type: 'move', from_column: 1, from_column_name: 'Todo', to_column: 2, to_column_name: 'Doing',
  moved_at: new Date(t0 + 3 * DAY).toISOString(), ...over,
}) as unknown as CardMovement

describe('CardTimePerStage (#2905)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(t0 + 10 * DAY)
    mockGet.mockReset()
  })
  afterEach(() => { vi.useRealTimers() })

  it('shows a skeleton while loading, then the time in each stage with the current one marked', async () => {
    let resolve: (v: CardMovement[]) => void = () => {}
    mockGet.mockReturnValue(new Promise((r) => { resolve = r }))
    render(<CardTimePerStage boardId={1} card={card()} columns={columns} />)
    expect(screen.getByRole('heading', { name: 'Time per stage' })).toBeInTheDocument()
    expect(screen.getByTestId('card-time-per-stage')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('time-per-stage-skeleton')).toBeInTheDocument()
    resolve([move({})])
    expect(await screen.findByRole('img', { name: 'Time per stage: Todo 3 days, Doing 7 days' })).toBeInTheDocument()
    expect(screen.getByTestId('card-time-per-stage')).toHaveAttribute('aria-busy', 'false')
    const rows = screen.getAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual(['Todo3 d', 'Doing(current stage)7 d'])
    expect(rows[1]).toHaveClass('font-semibold')
    const segments = screen.getAllByTestId('time-per-stage-segment')
    expect(segments.map((s) => s.dataset.current)).toEqual(['false', 'true'])
    expect(segments[0].style.width).toBe('30%')
    expect(mockGet).toHaveBeenCalledWith(1, 9)
  })

  it('counts a card with no movement rows as in its column since creation', async () => {
    mockGet.mockResolvedValue([])
    render(<CardTimePerStage boardId={1} card={card()} columns={columns} />)
    expect(await screen.findByRole('img', { name: 'Time per stage: Doing 10 days' })).toBeInTheDocument()
  })

  it('says "1 day", not "1 days"', async () => {
    mockGet.mockResolvedValue([move({ moved_at: new Date(t0 + 9 * DAY).toISOString() })])
    render(<CardTimePerStage boardId={1} card={card()} columns={columns} />)
    expect(await screen.findByRole('img', { name: 'Time per stage: Todo 9 days, Doing 1 day' })).toBeInTheDocument()
  })

  it('says so when there is nothing to show', async () => {
    mockGet.mockResolvedValue([])
    render(<CardTimePerStage boardId={1} card={card({ column: 99 })} columns={columns} />)
    expect(await screen.findByText('No movement recorded yet.')).toBeInTheDocument()
  })

  it('shows a failed read with Retry, never an empty list, and Retry reads again', async () => {
    mockGet.mockRejectedValueOnce(new Error('down'))
    render(<CardTimePerStage boardId={1} card={card()} columns={columns} />)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Failed to load time per stage. Please try again.'))
    expect(screen.queryByText('No movement recorded yet.')).not.toBeInTheDocument()
    mockGet.mockResolvedValueOnce([move({})])
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('img', { name: /Todo 3 days/ })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(mockGet).toHaveBeenCalledTimes(2)
    // Focus moved to the heading before Retry unmounted.
    expect(screen.getByRole('heading', { name: 'Time per stage' })).toHaveFocus()
  })

  it('reads again when the card moves or changes', async () => {
    mockGet.mockResolvedValue([])
    const { rerender } = render(<CardTimePerStage boardId={1} card={card()} columns={columns} />)
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1))
    rerender(<CardTimePerStage boardId={1} card={card({ column: 3, version: 2 })} columns={columns} />)
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
  })
})
