/**
 * Commitment point slice 2 (#2952): the toolbar count status's in-progress segment and the phone board's
 * commitment chip, "Clock starts here" and its bottom sheet.
 */
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BoardCountStatus } from '../components/Board/ShowChips'
import PhoneBoard from '../components/Board/PhoneBoard'
import type { Card, Column, Swimlane } from '../types'
import { IN_PROGRESS_POSITIONAL_NOTE } from '../utils/commitment'

vi.mock('../api/cards', () => ({ createCard: vi.fn() }))
vi.mock('../api/boards', () => ({ patchSwimlane: vi.fn(), getSwimlaneDefaultTeamAccess: vi.fn().mockResolvedValue({ members: [] }) }))

describe('BoardCountStatus in-progress segment (#2952)', () => {
  const status = (props: Partial<React.ComponentProps<typeof BoardCountStatus>>) =>
    render(<BoardCountStatus active="all" total={29} laneCount={3} onClear={() => {}} {...props} />)

  it('follows the count on the unfiltered line', () => {
    status({ inProgress: 20 })
    expect(screen.getByTestId('board-count')).toHaveTextContent('29 cards · 3 lanes')
    expect(screen.getByTestId('board-in-progress')).toHaveTextContent('20 in progress')
  })

  it('is absent when unset, and while a Show chip filters the count', () => {
    status({ inProgress: null })
    expect(screen.queryByTestId('board-in-progress')).not.toBeInTheDocument()
  })

  it('is absent under an active Show chip ("Showing 2 of 29")', () => {
    status({ active: 'stale', drawn: 2, inProgress: 20 })
    expect(screen.queryByTestId('board-in-progress')).not.toBeInTheDocument()
  })
})

const col = (id: number, name: string, extra: Partial<Column> = {}) =>
  ({ id, name, position: id, color: '#6B7280', wip_limit: null, weight_limit: null, is_done: false, allow_card_creation: true, policy: null, ...extra }) as unknown as Column
const lane = (id: number, name: string) => ({ id, name, color: '#3B82F6', position: id }) as unknown as Swimlane
const card = (id: number, column: number, swimlane: number) =>
  ({ id, title: `Card ${id}`, column, swimlane, position: id, labels: [], custom_field_values: [], weight: 1, priority: 'medium', due_date: null, is_stale: false, last_moved_at: null, column_entered_at: null, created_at: new Date().toISOString() }) as unknown as Card

const CARDS = [...Array.from({ length: 10 }, (_, i) => card(i + 1, 2, 1)), card(20, 1, 1), card(21, 3, 1)]

function setup(props: Partial<React.ComponentProps<typeof PhoneBoard>> = {}) {
  return render(
    <PhoneBoard
      columns={[col(1, 'Prospect'), col(2, 'Discovery'), col(3, 'Demo')]}
      swimlanes={[lane(1, 'North')]}
      cards={CARDS}
      boardId={1}
      canEdit
      filteredCardIds={null}
      collapsedSwimlaneIds={new Set()}
      onToggleSwimlane={() => {}}
      selectedCardIds={new Set()}
      onToggleCardSelection={() => {}}
      onCardClick={() => {}}
      commitmentColumnId={2}
      commitmentInProgress={11}
      {...props}
    />,
  )
}

describe('PhoneBoard commitment chip (#2952)', () => {
  it('marks its opener and tabs so focus can follow across the 600px swap (#3630)', () => {
    setup()
    const tab = screen.getByRole('tab', { name: 'Discovery, 10 cards, commitment point' })
    expect(tab).toHaveAttribute('data-focus-fallback', 'column-2')
    fireEvent.click(tab)
    const opener = screen.getByTestId('phone-clock-starts-here')
    expect(opener).toHaveAttribute('data-focus-key', 'commitment-point-2')
    expect(opener).toHaveAttribute('data-focus-group', 'column-2')
  })

  it('the chip is named "Discovery, 10 cards, commitment point"; only it carries the glyph and bar', () => {
    setup()
    const tab = screen.getByRole('tab', { name: 'Discovery, 10 cards, commitment point' })
    expect(tab.querySelector('[data-testid="commitment-glyph"]')).toHaveAttribute('aria-hidden', 'true')
    const bar = tab.querySelector('[data-testid="phone-commitment-bar"]')!
    expect(bar).toHaveAttribute('aria-hidden', 'true')
    expect(bar).toHaveClass('bg-primary', 'w-0.5', 'pointer-events-none', 'absolute')
    expect(screen.getAllByTestId('phone-commitment-bar')).toHaveLength(1)
    expect(screen.getAllByTestId('commitment-glyph')).toHaveLength(1) // Prospect is current: no sheet button glyph
    expect(screen.getByRole('tab', { name: 'Prospect, 1 card' })).toBeInTheDocument()
  })

  it('shows no in-progress count while another column is current (#2965)', () => {
    setup()
    expect(screen.queryByTestId('phone-in-progress')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/in progress/i)
  })

  it('shows "N in progress" beside the commitment chip, the same number the sheet states (#2965)', async () => {
    const user = userEvent.setup()
    setup({ onOpenCommitmentSetting: vi.fn() })
    await user.click(screen.getByRole('tab', { name: /Discovery/ }))
    const line = screen.getByTestId('phone-column-limit')
    const count = within(line).getByTestId('phone-in-progress')
    expect(count).toHaveTextContent('11 in progress')
    await user.click(within(line).getByRole('button', { name: 'Clock starts here' }))
    expect(within(screen.getByRole('dialog', { name: /Commitment point/ })).getByText('11 cards are in progress past it.')).toBeInTheDocument()
  })

  it('shows no phone count with no point set, even on the column that would be it (#2965)', async () => {
    const user = userEvent.setup()
    setup({ commitmentColumnId: null, commitmentInProgress: null })
    await user.click(screen.getByRole('tab', { name: /Discovery/ }))
    expect(screen.queryByTestId('phone-in-progress')).not.toBeInTheDocument()
  })

  it('has no nested interactive element inside any tab', () => {
    setup()
    for (const tab of screen.getAllByRole('tab')) expect(tab.querySelector('button, a, [tabindex]')).toBeNull()
  })

  it.each([[null, null], [undefined, undefined]])('draws no mark when no point is set (%s)', (id, n) => {
    setup({ commitmentColumnId: id, commitmentInProgress: n })
    expect(screen.queryByTestId('phone-commitment-bar')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Discovery, 10 cards' })).toBeInTheDocument()
  })
})

describe('PhoneBoard "Clock starts here" (#2952)', () => {
  it('is absent while another column is current', () => {
    setup()
    expect(screen.queryByRole('button', { name: /Clock starts here/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('phone-column-limit')).not.toBeInTheDocument()
  })

  it('is absent with no point set, even on the column that would be it', async () => {
    const user = userEvent.setup()
    setup({ commitmentColumnId: null, commitmentInProgress: null })
    await user.click(screen.getByRole('tab', { name: /Discovery/ }))
    expect(screen.queryByRole('button', { name: /Clock starts here/ })).not.toBeInTheDocument()
  })

  it('shows on the commitment column with no limit, as a 44px text button with no added height, and opens the sheet', async () => {
    const user = userEvent.setup()
    setup({ onOpenCommitmentSetting: vi.fn() })
    await user.click(screen.getByRole('tab', { name: /Discovery/ }))
    const line = screen.getByTestId('phone-column-limit')
    const btn = within(line).getByRole('button', { name: 'Clock starts here' })
    expect(btn.className).toMatch(/min-h-11/)
    expect(btn.className).toMatch(/-my-3\.5/)
    expect(btn.className).toMatch(/-mx-3/)
    expect(btn.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    await user.click(btn)
    const sheet = screen.getByRole('dialog', { name: /Commitment point/ })
    // The SAME number the stats line shows.
    expect(within(sheet).getByText('11 cards are in progress past it.')).toBeInTheDocument()
    expect(within(sheet).getByTestId('commitment-in-progress-note')).toHaveTextContent(IN_PROGRESS_POSITIONAL_NOTE)
    expect(within(sheet).getByText(/when a card reaches/).textContent).toContain('Discovery')
    expect(within(sheet).getByRole('button', { name: 'Change in board settings' })).toBeInTheDocument()
  })

  it('Escape closes the sheet and returns focus to "Clock starts here"', async () => {
    const user = userEvent.setup()
    setup()
    await user.click(screen.getByRole('tab', { name: /Discovery/ }))
    const btn = screen.getByRole('button', { name: 'Clock starts here' })
    await user.click(btn)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: /Commitment point/ })).not.toBeInTheDocument()
    expect(btn).toHaveFocus()
  })

  it('Close returns focus too, and a viewer gets no "Change in board settings"', async () => {
    const user = userEvent.setup()
    setup()
    await user.click(screen.getByRole('tab', { name: /Discovery/ }))
    const btn = screen.getByRole('button', { name: 'Clock starts here' })
    await user.click(btn)
    const sheet = screen.getByRole('dialog', { name: /Commitment point/ })
    expect(within(sheet).queryByRole('button', { name: 'Change in board settings' })).not.toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: /Close/ }))
    expect(screen.queryByRole('dialog', { name: /Commitment point/ })).not.toBeInTheDocument()
    expect(btn).toHaveFocus()
  })

  it('"Change in board settings" closes the sheet and calls the opener', async () => {
    const user = userEvent.setup()
    const open = vi.fn()
    setup({ onOpenCommitmentSetting: open })
    await user.click(screen.getByRole('tab', { name: /Discovery/ }))
    await user.click(screen.getByRole('button', { name: 'Clock starts here' }))
    await user.click(screen.getByRole('button', { name: 'Change in board settings' }))
    expect(open).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: /Commitment point/ })).not.toBeInTheDocument()
  })

  it('the limit line still shows the limit beside "Clock starts here"', async () => {
    const user = userEvent.setup()
    setup({ columns: [col(1, 'Prospect'), col(2, 'Discovery', { wip_limit: 12 }), col(3, 'Demo')] })
    await user.click(screen.getByRole('tab', { name: /Discovery/ }))
    const line = screen.getByTestId('phone-column-limit')
    expect(line).toHaveTextContent('10 of 12 limit')
    expect(within(line).getByRole('button', { name: 'Clock starts here' })).toBeInTheDocument()
  })
})
