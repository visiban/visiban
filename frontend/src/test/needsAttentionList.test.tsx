import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AttentionSection from '../components/Board/flowMetrics/AttentionSection'
import type { FlowAttention, FlowAttentionItem } from '../types'

const swimlanes = [{ id: 1, name: 'Mobile' }, { id: 2, name: 'Platform' }]
const columns = [{ uid: 'c-review', name: 'Review' }, { uid: 'c-doing', name: 'In progress' }]

const item = (n: number, over: Partial<FlowAttentionItem> = {}): FlowAttentionItem => ({
  card_uid: `uid-${n}`, column_uid: 'c-review', swimlane_id: 1, age_days: n, unmoved_days: null, column_age_days: null, stale_threshold_days: null, reasons: ['past_p85'], block_reason: null, ...over,
})
const payload = (items: FlowAttentionItem[]): FlowAttention => ({
  definition: 'd',
  stalled_threshold_days: 7,
  cycle_time_percentiles: { p50: 11, p85: 19, p95: null },
  items,
  cards: items.map((i) => ({ uid: i.card_uid, id: Number(i.card_uid.slice(4)), title: `Card ${i.card_uid.slice(4)}`, archived: false, assignee: null, swimlane: { id: 1, name: 'Lane' } })),
})
const ok = (data: FlowAttention) => ({ data, error: undefined }) as never
const many = (n: number) => Array.from({ length: n }, (_, i) => item(i + 1))

const renderIt = (items: FlowAttentionItem[], onOpenCard?: (id: number) => void) =>
  render(<AttentionSection attention={ok(payload(items))} swimlanes={swimlanes} columns={columns} onOpenCard={onOpenCard} />)

describe('Needs attention (#2263)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('lists each card once, in the order the service returns, with column, swimlane and reason', () => {
    renderIt([
      item(1, { age_days: 12, reasons: ['blocked'] }),
      item(2, { age_days: 28, reasons: ['blocked', 'past_p85'], swimlane_id: 2, column_uid: 'c-doing' }),
      item(3, { age_days: null, unmoved_days: 9, reasons: ['stalled'] }),
    ])
    const rows = within(screen.getByRole('list', { name: 'Cards that need attention' })).getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    // Order is the service's; the client never re-sorts (a 28d card after a 12d one stays there).
    expect(rows[1]).toHaveTextContent('Card 2')
    expect(rows[1]).toHaveTextContent('In progress · Platform · blocked, past 19 days')
    expect(rows[1]).toHaveTextContent('28.0d')
    expect(rows[0]).toHaveTextContent('Card 1')
    expect(rows[2]).toHaveTextContent('Review · Mobile · no movement for 9 days')
    expect(rows[2]).toHaveTextContent('9.0d')
    expect(within(rows[2]).getByLabelText('9 days without movement')).toBeInTheDocument()
    expect(within(rows[0]).getByLabelText('12 days old')).toBeInTheDocument()
  })

  it('shows blocked days beside the age only when there are any (#3019)', () => {
    renderIt([
      item(1, { age_days: 62, blocked_days: 41, reasons: ['blocked', 'past_p85'] }),
      item(2, { age_days: 30, blocked_days: 0 }),
      item(3, { age_days: 25 }),
      item(4, { age_days: null, blocked_days: null, unmoved_days: 9, reasons: ['blocked', 'stalled'] }),
      item(5, { age_days: 12, blocked_days: 0.01 }),
    ])
    const rows = screen.getAllByRole('listitem')
    const tiny = within(rows[4]).getByLabelText('12 days old, under 0.1 days blocked')
    expect(within(tiny).getByText('<0.1d blocked')).toBeInTheDocument()
    const figure = within(rows[0]).getByLabelText('62 days old, 41 days blocked')
    // The age keeps the status color; blocked days sit under it in neutral text.
    expect(within(figure).getByText('62.0d')).toHaveClass('text-danger')
    expect(within(figure).getByText('41.0d blocked')).toHaveClass('text-fg-secondary')
    // Never blocked, or a response that predates the field: the age alone.
    expect(within(rows[1]).getByLabelText('30 days old')).toHaveTextContent(/^30\.0d$/)
    expect(within(rows[2]).getByLabelText('25 days old')).toHaveTextContent(/^25\.0d$/)
    // No age, no blocked days beside it: the days without movement, as before.
    expect(within(rows[3]).getByLabelText('9 days without movement')).toHaveTextContent(/^9\.0d$/)
  })

  it('names the block reason after "blocked", last, truncated with the full line in the title (#2281)', () => {
    renderIt([
      item(1, { reasons: ['blocked', 'past_p85'], block_reason: 'waiting on legal, security' }),
      item(2, { reasons: ['blocked', 'past_p85'], block_reason: null }),
      item(3, { reasons: ['blocked'], block_reason: 'waiting on security review' }),
    ])
    const rows = screen.getAllByRole('listitem')
    // Free text goes last, so a long one cannot truncate the fixed reasons out of view.
    const line = within(rows[0]).getByText('Unassigned · Review · Mobile · past 19 days, blocked: waiting on legal, security')
    expect(line).toHaveClass('truncate')
    expect(line).toHaveAttribute('title', 'Unassigned · Review · Mobile · past 19 days, blocked: waiting on legal, security')
    // No reason text (a relation block, or a block with none): the bare word, in the service's order.
    expect(rows[1]).toHaveTextContent('Review · Mobile · blocked, past 19 days')
    expect(rows[1]).not.toHaveTextContent('blocked:')
    // The spec's row.
    expect(rows[2]).toHaveTextContent('Review · Mobile · blocked: waiting on security review')
  })

  it('renders a block reason as text, never as markup (#2281)', () => {
    const { container } = renderIt([item(1, { reasons: ['blocked'], block_reason: '<img src=x onerror=alert(1)>' })])
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('listitem')).toHaveTextContent('blocked: <img src=x onerror=alert(1)>')
  })

  it('colors age danger past the 85th percentile and warning otherwise', () => {
    renderIt([item(1, { age_days: 30 }), item(2, { age_days: 5, reasons: ['blocked'] })])
    expect(screen.getByText('30.0d')).toHaveClass('text-danger')
    expect(screen.getByText('5.0d')).toHaveClass('text-warning')
  })

  it('falls back to the card uid and drops an unknown column and swimlane', () => {
    const data = payload([item(1, { column_uid: 'gone', swimlane_id: 99, reasons: ['blocked'] })])
    data.cards = []
    render(<AttentionSection attention={ok(data)} swimlanes={[]} />)
    const row = screen.getByRole('listitem')
    expect(row).toHaveTextContent('uid-1')
    expect(row).toHaveTextContent(/^uid-1blocked1.0d$/)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('brightens the secondary line on row hover and signals hover with a border, not a fill', () => {
    renderIt([item(1)], vi.fn())
    const row = screen.getByRole('button')
    expect(row).toHaveClass('group')
    expect(row).toHaveClass('hover:border-line-emphasis')
    expect(row.className).not.toContain('hover:bg-surface-hover')
    expect(within(row).getByText(/Review · Mobile/)).toHaveClass('group-hover:text-fg-secondary')
  })

  it('shows five rows, then expands in place 25 per page', async () => {
    const user = userEvent.setup()
    renderIt(many(30))
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    await user.click(screen.getByRole('button', { name: 'All 30 cards' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(25)
    expect(screen.getByText('1–25 of 30')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Next →' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    expect(screen.getByText('26–30 of 30')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '← Prev' }))
    expect(screen.getByText('1–25 of 30')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
  })

  it('has no expand control at five cards or fewer', () => {
    renderIt(many(5))
    expect(screen.queryByRole('button', { name: /All \d+ cards/ })).not.toBeInTheDocument()
  })

  it('opens the card from a keyboard-reachable row', async () => {
    const onOpenCard = vi.fn()
    const user = userEvent.setup()
    renderIt([item(42)], onOpenCard)
    await user.tab()
    expect(screen.getByRole('link', { name: /Learn more about needs attention/ })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: /Card 42/ })).toHaveFocus()
    await user.keyboard('{Enter}')
    await user.keyboard(' ')
    expect(onOpenCard).toHaveBeenCalledTimes(2)
    expect(onOpenCard).toHaveBeenCalledWith(42)
  })

  it('renders plain rows without onOpenCard', () => {
    renderIt([item(1)])
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('says so when nothing needs attention', () => {
    renderIt([])
    expect(screen.getByText(/No card is blocked, stalled/)).toBeInTheDocument()
  })

  it('shows a placeholder before data and on error', () => {
    const { rerender } = render(<AttentionSection attention={undefined} swimlanes={[]} />)
    expect(screen.getByText('Needs attention')).toBeInTheDocument()
    rerender(<AttentionSection attention={{ data: undefined, error: new Error('x') } as never} swimlanes={[]} />)
    expect(screen.getByText('Needs attention')).toBeInTheDocument()
  })
})

describe('Needs attention precision (#2297)', () => {
  it('names the p85 to one decimal, as the tile and chart do', () => {
    const data = { ...payload([item(1, { age_days: 9 })]), cycle_time_percentiles: { p50: 4, p85: 8.4, p95: null } }
    render(<AttentionSection attention={ok(data)} swimlanes={swimlanes} columns={columns} />)
    expect(screen.getByText(/past 8\.4 days/)).toBeInTheDocument()
  })

  it('shows the badge, the reason and the aria-label at the same one-decimal precision', () => {
    const data = { ...payload([item(1, { age_days: 8.46 })]), cycle_time_percentiles: { p50: 4, p85: 8.4, p95: null } }
    render(<AttentionSection attention={ok(data)} swimlanes={swimlanes} columns={columns} />)
    const badge = screen.getByLabelText('8.5 days old')
    expect(badge).toHaveTextContent('8.5d')
  })
})

describe('Needs attention time in column (#3055)', () => {
  it('says the days in the column against that column\'s own threshold', () => {
    renderIt([item(1, { age_days: null, unmoved_days: 20, column_age_days: 14.2, stale_threshold_days: 14, reasons: ['stalled'] })])
    expect(screen.getByRole('listitem')).toHaveTextContent('Review · Mobile · 14.2 days in Review, stale after 14')
  })

  it('combines with the other reasons and keeps the age figure', () => {
    renderIt([item(1, { age_days: 30, column_age_days: 9, stale_threshold_days: 7, reasons: ['past_p85', 'stalled'] })])
    const row = screen.getByRole('listitem')
    expect(row).toHaveTextContent('past 19 days, 9 days in Review, stale after 7')
    expect(row).toHaveTextContent('30.0d')
  })

  it('falls back to the unmoved text for a never-stale column (null threshold)', () => {
    renderIt([item(1, { age_days: null, unmoved_days: 9, column_age_days: 9, stale_threshold_days: null, reasons: ['stalled'] })])
    expect(screen.getByRole('listitem')).toHaveTextContent('no movement for 9 days')
  })

  it('falls back when the column age is null (planned card)', () => {
    renderIt([item(1, { age_days: null, unmoved_days: 5, column_age_days: null, stale_threshold_days: 7, reasons: ['stalled'] })])
    expect(screen.getByRole('listitem')).toHaveTextContent('no movement for 5 days')
  })

  it('names the column generically when it is unknown to the page', () => {
    renderIt([item(1, { column_uid: 'c-gone', age_days: null, unmoved_days: 9, column_age_days: 9, stale_threshold_days: 7, reasons: ['stalled'] })])
    expect(screen.getByRole('listitem')).toHaveTextContent('9 days in its column, stale after 7')
  })

  it('shows no time in column for a card that is only blocked or past p85', () => {
    renderIt([item(1, { column_age_days: 3, stale_threshold_days: 7, reasons: ['past_p85'] })])
    expect(screen.getByRole('listitem')).not.toHaveTextContent('in Review')
  })
})


describe('Needs attention owner (#3102)', () => {
  it('names each card owner first on the row, and says Unassigned when nobody owns it', () => {
    const items = [item(1, { reasons: ['blocked'] }), item(2), item(3)]
    const data = payload(items)
    data.cards[0].assignee = { id: 7, username: 'jordan', display_name: 'Jordan Lee' } as never
    data.cards[1].assignee = { id: 8, username: 'sam', display_name: '' } as never
    render(<AttentionSection attention={ok(data)} swimlanes={swimlanes} columns={columns} />)
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Jordan Lee · Review · Mobile · blocked')
    // No display name: the username, as the drill drawer shows it.
    expect(rows[1]).toHaveTextContent('sam · Review · Mobile')
    expect(rows[2]).toHaveTextContent('Unassigned · Review · Mobile')
    expect(within(rows[0]).getByTitle('Jordan Lee · Review · Mobile · blocked')).toBeInTheDocument()
  })

  it('leaves the owner out for an item whose card is missing from the directory', () => {
    const data = payload([item(1)])
    data.cards = []
    render(<AttentionSection attention={ok(data)} swimlanes={swimlanes} columns={columns} />)
    const row = screen.getByRole('listitem')
    expect(row).not.toHaveTextContent('Unassigned')
    expect(row).toHaveTextContent('Review · Mobile')
  })
})

describe('Needs attention sort and group (#3109)', () => {
  // Service order: 2, 9, 4 (not by age), across two lanes and two columns.
  const items = [
    item(2, { swimlane_id: 2, column_uid: 'c-doing' }),
    item(9),
    item(4, { swimlane_id: 2 }),
  ]
  const titles = () => within(screen.getByLabelText('Cards that need attention')).getAllByRole('button').map((b) => b.textContent?.match(/Card \d+/)?.[0])
  const pick = async (user: ReturnType<typeof userEvent.setup>, control: string, option: string) => {
    await user.click(screen.getByRole('button', { name: (n) => n.includes(control) }))
    await user.click(screen.getByRole('menuitemradio', { name: option }))
  }

  it('keeps the service order by default and sorts by age either way', async () => {
    const user = userEvent.setup()
    renderIt(items, () => {})
    expect(titles()).toEqual(['Card 2', 'Card 9', 'Card 4'])
    expect(screen.getByText(/in progress first, oldest first\./)).toBeInTheDocument()
    await pick(user, 'Sort:', 'Oldest first')
    expect(titles()).toEqual(['Card 9', 'Card 4', 'Card 2'])
    await pick(user, 'Sort:', 'Newest first')
    expect(titles()).toEqual(['Card 2', 'Card 4', 'Card 9'])
    expect(screen.getByText(/newest first\./)).toBeInTheDocument()
  })

  it('groups by swimlane, column and owner with a heading and count per group', async () => {
    const user = userEvent.setup()
    renderIt(items, () => {})
    await pick(user, 'Group by:', 'Swimlane')
    expect(screen.getAllByTestId('attention-group').map((h) => h.textContent)).toEqual(['Platform · 2', 'Mobile · 1'])
    expect(titles()).toEqual(['Card 2', 'Card 4', 'Card 9'])
    expect(screen.getByText(/grouped by swimlane\./)).toBeInTheDocument()
    await pick(user, 'Sort:', 'Oldest first')
    expect(screen.getAllByTestId('attention-group').map((h) => h.textContent)).toEqual(['Mobile · 1', 'Platform · 2'])
    expect(titles()).toEqual(['Card 9', 'Card 4', 'Card 2'])
    await pick(user, 'Group by:', 'Column')
    expect(screen.getAllByTestId('attention-group').map((h) => h.textContent)).toEqual(['Review · 2', 'In progress · 1'])
    await pick(user, 'Group by:', 'Owner')
    expect(screen.getAllByTestId('attention-group').map((h) => h.textContent)).toEqual(['Unassigned · 3'])
    await pick(user, 'Group by:', 'None')
    expect(screen.queryByTestId('attention-group')).not.toBeInTheDocument()
  })

  it('keeps same-named swimlanes and owners as separate groups, each a list labelled by its heading', async () => {
    const user = userEvent.setup()
    const twins = [{ id: 1, name: 'Backend' }, { id: 2, name: 'Backend' }]
    const data = payload([item(1), item(2, { swimlane_id: 2 }), item(3)])
    const person = (id: number) => ({ id, username: `u${id}`, display_name: 'Sam Lee' })
    data.cards = data.cards.map((c, i) => ({ ...c, assignee: i === 2 ? null : person(i + 1) })) as never
    render(<AttentionSection attention={ok(data)} swimlanes={twins} columns={columns} />)
    await pick(user, 'Group by:', 'Swimlane')
    expect(screen.getAllByTestId('attention-group').map((h) => h.textContent)).toEqual(['Backend (1) · 2', 'Backend (2) · 1'])
    // Each group is its own list, named by its heading, so list navigation reads the group.
    expect(within(screen.getByRole('list', { name: 'Backend (1) · 2' })).getAllByRole('listitem')).toHaveLength(2)
    expect(within(screen.getByRole('list', { name: 'Backend (2) · 1' })).getAllByRole('listitem')).toHaveLength(1)
    await pick(user, 'Group by:', 'Owner')
    expect(screen.getAllByTestId('attention-group').map((h) => h.textContent)).toEqual(['Sam Lee (1) · 1', 'Sam Lee (2) · 1', 'Unassigned · 1'])
  })

  it('numbers same-named swimlanes and owners the same way under every sort (#3133)', async () => {
    const user = userEvent.setup()
    const twins = [{ id: 2, name: 'Backend' }, { id: 1, name: 'backend ' }, { id: 3, name: 'Backend' }]
    // Lane 3 and the later owner come first by default and last under Oldest first.
    const data = payload([item(1, { swimlane_id: 3 }), item(9)])
    const person = (id: number) => ({ id, username: `u${id}`, display_name: 'Sam Lee' })
    data.cards = data.cards.map((c, i) => ({ ...c, assignee: person(i === 0 ? 8 : 7) })) as never
    render(<AttentionSection attention={ok(data)} swimlanes={twins} columns={columns} />)
    const headings = () => screen.getAllByTestId('attention-group').map((h) => h.textContent)
    // Board order and the Lane filter's case-blind count, including a lane with no listed card.
    await pick(user, 'Group by:', 'Swimlane')
    expect(headings()).toEqual(['Backend (3) · 1', 'backend  (2) · 1'])
    await pick(user, 'Sort:', 'Oldest first')
    expect(headings()).toEqual(['backend  (2) · 1', 'Backend (3) · 1'])
    await pick(user, 'Group by:', 'Owner')
    expect(headings()).toEqual(['Sam Lee (1) · 1', 'Sam Lee (2) · 1'])
    await pick(user, 'Sort:', 'Default order')
    expect(headings()).toEqual(['Sam Lee (2) · 1', 'Sam Lee (1) · 1'])
  })

  it('says a capped list is arranging only the cards it holds, expanded or not (#3133)', async () => {
    const user = userEvent.setup()
    render(<AttentionSection attention={ok({ ...payload(many(8)), items_total: 950 })} swimlanes={swimlanes} columns={columns} />)
    const note = () => screen.queryByText('Showing 8 of 950 cards, picked with cards in progress first.')
    expect(note()).not.toBeInTheDocument()
    await pick(user, 'Sort:', 'Oldest first')
    expect(note()).toBeInTheDocument()
    await pick(user, 'Sort:', 'Default order')
    expect(note()).not.toBeInTheDocument()
    await pick(user, 'Group by:', 'Column')
    expect(note()).toBeInTheDocument()
  })

  it('keeps the chosen option when it is picked again, and names each control on its trigger', async () => {
    const user = userEvent.setup()
    renderIt(items, () => {})
    expect(screen.getByRole('button', { name: /^Sort: Default order/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Group by: None/ })).toBeInTheDocument()
    await pick(user, 'Sort:', 'Oldest first')
    await pick(user, 'Sort:', 'Oldest first')
    expect(screen.getByRole('button', { name: /^Sort: Oldest first/ })).toBeInTheDocument()
    expect(titles()).toEqual(['Card 9', 'Card 4', 'Card 2'])
    await pick(user, 'Group by:', 'Column')
    await pick(user, 'Group by:', 'Column')
    expect(screen.getAllByTestId('attention-group')).toHaveLength(2)
  })

  it('offers no controls for a single card, and resets to the first page on a change', async () => {
    const user = userEvent.setup()
    const { unmount } = renderIt([item(1)])
    expect(screen.queryByRole('button', { name: /^Sort:/ })).not.toBeInTheDocument()
    unmount()
    renderIt(many(30), () => {})
    await user.click(screen.getByRole('button', { name: 'All 30 cards' }))
    await user.click(screen.getByRole('button', { name: 'Next →' }))
    expect(screen.getByText('26–30 of 30')).toBeInTheDocument()
    await pick(user, 'Sort:', 'Oldest first')
    expect(screen.getByText('1–25 of 30')).toBeInTheDocument()
    expect(titles()[0]).toBe('Card 30')
  })
})

describe('waiting cards left out (#3436)', () => {
  const withWaiting = (n: number | undefined) =>
    render(<AttentionSection attention={ok({ ...payload(many(2)), waiting_excluded: n })} swimlanes={swimlanes} columns={columns} />)

  it('says how many waiting cards the list leaves out, in neutral text', () => {
    withWaiting(3)
    const note = screen.getByTestId('attention-waiting-excluded')
    expect(note).toHaveTextContent('3 waiting cards not shown')
    expect(note.className).not.toMatch(/danger|warning/)
  })
  it('uses the singular for one card', () => {
    withWaiting(1)
    expect(screen.getByTestId('attention-waiting-excluded')).toHaveTextContent(/^1 waiting card not shown\./)
  })
  it.each([0, undefined])('shows nothing for %s', (n) => {
    withWaiting(n)
    expect(screen.queryByTestId('attention-waiting-excluded')).not.toBeInTheDocument()
  })
  it('still shows the note when the list itself is empty', () => {
    render(<AttentionSection attention={ok({ ...payload([]), waiting_excluded: 2 })} swimlanes={swimlanes} columns={columns} />)
    expect(screen.getByTestId('attention-waiting-excluded')).toHaveTextContent('2 waiting cards not shown')
  })
})
