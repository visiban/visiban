import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import BoardActivityDrawer, { type ActivityEntry } from '../components/Board/BoardActivityDrawer'

const NOW = new Date('2026-12-27T12:00:00Z').getTime()
const entry = (id: string, cardUid: string | undefined, subject: string, hoursAgo: number): ActivityEntry => ({
  id, cardUid, subject, timestamp: new Date(NOW - hoursAgo * 3600_000), kind: 'move', actor: 'Sam', headline: `moved ${subject}`, detail: 'A → B',
})
const feed = [entry('1', 'aaa', 'Alpha card', 1), entry('2', 'bbb', 'Beta card', 1), entry('3', 'aaa', 'Alpha older', 72)]

const drawer = (cardFilter?: { uid: string; title: string; onRemove: () => void }) =>
  <BoardActivityDrawer feed={feed} onClose={vi.fn()} onOpenHistory={vi.fn()} now={() => NOW} cardFilter={cardFilter} />

describe('Activity drawer card filter (#761)', () => {
  it('lists only that card across the week, names it, and can be removed', () => {
    const onRemove = vi.fn()
    const { rerender } = render(drawer({ uid: 'aaa', title: 'Alpha card', onRemove }))
    expect(screen.getByTestId('activity-card-filter')).toHaveTextContent('Card: Alpha card')
    expect(screen.getByText('Alpha older')).toBeInTheDocument()
    expect(screen.queryByText('Beta card')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove card filter: Alpha card' }))
    expect(onRemove).toHaveBeenCalled()
    expect(screen.getByRole('region', { name: 'Recent activity' })).toHaveFocus()
    rerender(drawer())
    expect(screen.queryByTestId('activity-card-filter')).not.toBeInTheDocument()
    expect(screen.getByText('Beta card')).toBeInTheDocument()
    expect(screen.queryByText('Alpha older')).not.toBeInTheDocument()
  })

  it('says so when the card has nothing in the week, and in a window the user picked', () => {
    render(drawer({ uid: 'zzz', title: 'Quiet', onRemove: vi.fn() }))
    expect(screen.getByText('No activity for this card in the last 7 days')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Filter activity' }))
    fireEvent.click(screen.getByRole('button', { name: '1h' }))
    expect(screen.getByText('No activity for this card in the last hour')).toBeInTheDocument()
  })

  it('does not call the card quiet when the capped feed may have dropped its rows', () => {
    render(<BoardActivityDrawer feed={feed} truncated onClose={vi.fn()} onOpenHistory={vi.fn()} now={() => NOW} cardFilter={{ uid: 'zzz', title: 'Quiet', onRemove: vi.fn() }} />)
    expect(screen.getByText('Not in the 100 most recent activities. See Full history.')).toBeInTheDocument()
    expect(screen.getByTestId('activity-feed-truncated')).toBeInTheDocument()
    expect(screen.queryByText(/No activity for this card/)).not.toBeInTheDocument()
  })
})
