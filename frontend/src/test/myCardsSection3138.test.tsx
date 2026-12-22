import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import MyCardsSection, { MY_CARDS_EMPTY_COPY, MY_CARDS_ERROR_COPY } from '../components/Dashboard/MyCardsSection'
import type { MyCardRow, MyCardsPage } from '../types'

vi.mock('../api/cards', () => ({ listMyCards: vi.fn() }))
import { listMyCards } from '../api/cards'

const TZ = 'UTC'

function isoDay(offsetDays: number): string {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + offsetDays)
  return d.toISOString().slice(0, 10)
}

function row(over: Partial<MyCardRow> = {}): MyCardRow {
  return {
    id: 11, uid: 'c11', title: 'Export icons', priority: 'medium', due_date: null,
    is_stale: false, is_blocked: false,
    board: { id: 4, uid: 'b4', name: 'Design System' }, column: { id: 9, name: 'Doing' },
    ...over,
  }
}

function page(results: MyCardRow[], count = results.length): MyCardsPage {
  return { count, results }
}

function renderSection(cap = 5) {
  return render(
    <MemoryRouter>
      <MyCardsSection timezone={TZ} dateFormat="MM/DD/YYYY" cap={cap} />
    </MemoryRouter>,
  )
}

describe('MyCardsSection (#3138)', () => {
  beforeEach(() => vi.mocked(listMyCards).mockReset())

  it('shows a loading status, then rows that open the card on its board', async () => {
    vi.mocked(listMyCards).mockResolvedValue(page([row()]))
    renderSection()
    expect(screen.getByTestId('mycards-loading')).toBeInTheDocument()
    const link = await screen.findByRole('link', { name: /Export icons/ })
    expect(link).toHaveAttribute('href', '/boards/4?card=11')
    expect(link).toHaveTextContent('Design System')
    expect(link).toHaveTextContent('Doing')
    expect(screen.getByText('1 open')).toBeInTheDocument()
    expect(screen.queryByTestId('mycards-loading')).not.toBeInTheDocument()
  })

  it('names board and column for a screen reader with a comma, not the decorative dot', async () => {
    vi.mocked(listMyCards).mockResolvedValue(page([row()]))
    renderSection()
    const link = await screen.findByRole('link', { name: /Export icons/ })
    expect(link).toHaveAccessibleName(/Export icons\s*,.*Design System\s*,\s*Doing/)
  })

  it('marks a blocked card with the shared blocked icon and the word', async () => {
    vi.mocked(listMyCards).mockResolvedValue(page([row({ is_blocked: true })]))
    renderSection()
    const link = await screen.findByRole('link', { name: /Export icons/ })
    expect(within(link).getByText('Blocked')).toBeInTheDocument()
    expect(link.querySelector('[data-status-icon="blocked-filled"]')).not.toBeNull()
  })

  it('shows a waiting card as a neutral "Waiting · date", not the red Blocked (#1842)', async () => {
    vi.mocked(listMyCards).mockResolvedValue(page([row({ is_blocked: true, is_waiting: true, blocked_until: `${new Date().getUTCFullYear()}-11-03` })]))
    renderSection()
    const link = await screen.findByRole('link', { name: /Export icons/ })
    const chip = within(link).getByTestId('mycards-waiting')
    expect(chip).toHaveTextContent('Waiting · Nov 3')
    expect(chip.className).toContain('text-fg-secondary')
    expect(chip.className).not.toContain('text-danger')
    expect(within(link).queryByText('Blocked')).not.toBeInTheDocument()
  })

  it('keeps the red Blocked when a relation also blocks a waiting card', async () => {
    vi.mocked(listMyCards).mockResolvedValue(page([row({ is_blocked: true, is_waiting: false, blocked_until: '2099-11-03' })]))
    renderSection()
    const link = await screen.findByRole('link', { name: /Export icons/ })
    expect(within(link).getByText('Blocked')).toBeInTheDocument()
    expect(within(link).queryByTestId('mycards-waiting')).not.toBeInTheDocument()
  })

  it('shows Overdue with the overdue tone on the due label, and it wins over stale', async () => {
    vi.mocked(listMyCards).mockResolvedValue(page([row({ due_date: isoDay(-3), is_stale: true })]))
    renderSection()
    const link = await screen.findByRole('link', { name: /Export icons/ })
    expect(within(link).getByText('Overdue')).toBeInTheDocument()
    expect(within(link).queryByText('Stale')).not.toBeInTheDocument()
    expect(within(link).getByText(/^Due \d/)).toHaveClass('text-danger')
  })

  it('shows Stale on an undated stale card, and no cue for a calm one', async () => {
    vi.mocked(listMyCards).mockResolvedValue(page([
      row({ id: 1, title: 'Stuck', is_stale: true }),
      row({ id: 2, title: 'Calm', due_date: isoDay(1) }),
    ]))
    renderSection()
    const stuck = await screen.findByRole('link', { name: /Stuck/ })
    expect(within(stuck).getByText('Stale')).toBeInTheDocument()
    expect(stuck.querySelector('[data-testid="urgency-glyph-stale"]')).not.toBeNull()
    const calm = screen.getByRole('link', { name: /Calm/ })
    expect(within(calm).getByText('Due tomorrow')).not.toHaveClass('text-danger')
    expect(within(calm).queryByText('Stale')).not.toBeInTheDocument()
    expect(within(calm).queryByText('Overdue')).not.toBeInTheDocument()
  })

  it('caps the list and expands it in place with Show all', async () => {
    const rows = Array.from({ length: 7 }, (_, i) => row({ id: i + 1, title: `Card ${i + 1}` }))
    vi.mocked(listMyCards).mockResolvedValue(page(rows))
    renderSection(5)
    await screen.findByRole('link', { name: /Card 1/ })
    expect(screen.getAllByTestId('mycards-row')).toHaveLength(5)
    await userEvent.click(screen.getByRole('button', { name: 'Show all 7' }))
    expect(screen.getAllByTestId('mycards-row')).toHaveLength(7)
    expect(screen.queryByTestId('mycards-truncated')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(screen.getAllByTestId('mycards-row')).toHaveLength(5)
  })

  it('uses the smaller cap it is given (phone and tablet)', async () => {
    const rows = Array.from({ length: 4 }, (_, i) => row({ id: i + 1, title: `Card ${i + 1}` }))
    vi.mocked(listMyCards).mockResolvedValue(page(rows))
    renderSection(3)
    await screen.findByRole('link', { name: /Card 1/ })
    expect(screen.getAllByTestId('mycards-row')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Show all 4' })).toBeInTheDocument()
  })

  it('has no Show all when the list fits', async () => {
    vi.mocked(listMyCards).mockResolvedValue(page([row()]))
    renderSection()
    await screen.findByRole('link', { name: /Export icons/ })
    expect(screen.queryByRole('button', { name: /Show all/ })).not.toBeInTheDocument()
  })

  it('says when more cards exist than the list holds', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => row({ id: i + 1, title: `Card ${i + 1}` }))
    vi.mocked(listMyCards).mockResolvedValue(page(rows, 62))
    renderSection()
    await screen.findByRole('link', { name: /Card 1\b/ })
    expect(screen.getByText('62 open')).toBeInTheDocument()
    // Said before expanding too, so "Show all 50" never reads as every card.
    expect(screen.getByTestId('mycards-truncated')).toHaveTextContent('Showing 50 of 62, soonest due first.')
    await userEvent.click(screen.getByRole('button', { name: 'Show all 50' }))
    expect(screen.getByTestId('mycards-truncated')).toHaveTextContent('Showing 50 of 62, soonest due first.')
  })

  it('shows the empty state with no count', async () => {
    vi.mocked(listMyCards).mockResolvedValue(page([]))
    renderSection()
    expect(await screen.findByTestId('mycards-empty')).toHaveTextContent(MY_CARDS_EMPTY_COPY)
    expect(screen.queryByText(/open$/)).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('reports a failed load in the section, keeps focus on Retry while retrying, then focuses the section', async () => {
    let resolveRetry: (p: MyCardsPage) => void = () => {}
    vi.mocked(listMyCards)
      .mockRejectedValueOnce(new Error('boom'))
      .mockImplementationOnce(() => new Promise<MyCardsPage>((r) => { resolveRetry = r }))
    renderSection()
    expect(await screen.findByText(MY_CARDS_ERROR_COPY)).toHaveAttribute('role', 'alert')
    const retry = screen.getByRole('button', { name: 'Retry' })
    retry.focus()
    await userEvent.click(retry)
    expect(retry).toHaveTextContent('Retrying…')
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    expect(retry).toHaveFocus()
    // The alert is cleared while retrying, so a repeat failure is announced again.
    expect(screen.getByRole('alert')).toHaveTextContent('')
    resolveRetry(page([row()]))
    await screen.findByRole('link', { name: /Export icons/ })
    await waitFor(() => expect(screen.getByTestId('home-mycards')).toHaveFocus())
    expect(screen.queryByRole('button', { name: /Retry/ })).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('')
  })
})
