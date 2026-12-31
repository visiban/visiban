import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import ArchivedCardsPanel from '../components/Board/ArchivedCardsPanel'
import type { BoardFull, Card, User } from '../types'
import type { BoardEvent } from '../hooks/useBoardSocket'

vi.mock('../api/cards', () => ({ getArchivedCards: vi.fn(), unarchiveCard: vi.fn() }))
import { getArchivedCards, unarchiveCard } from '../api/cards'
const mockUnarchive = vi.mocked(unarchiveCard)

const me = { id: 7, username: 'sam', display_name: 'Sam', avatar_url: '' } as unknown as User
const card = {
  id: 99, uid: 'carduid00099', column: 10, swimlane: 20, title: 'Old feature', assignee: null, assigned_by: null,
  created_by: me, archived_at: '2024-02-01T00:00:00Z',
} as unknown as Card
const other = { ...card, id: 98, uid: 'carduid00098', title: 'Other card' } as Card

const board = (role: string, extra: Partial<BoardFull> = {}) => ({
  id: 1, uid: 'b1', current_user_role: role, columns: [{ id: 10, name: 'Doing' }], swimlanes: [{ id: 20, name: 'General' }],
  cards: [], members: [], custom_field_definitions: [], ...extra,
}) as unknown as BoardFull

const refused = (data: object, status = 409) => Object.assign(new Error('refused'), { isAxiosError: true, response: { status, data } })
const wip = { code: 'wip_limit_exceeded', column_name: 'Doing', current_count: 3, wip_limit: 3 }
const wipHard = { ...wip, code: 'wip_hard_blocked' }
const weight = { code: 'weight_limit_exceeded', column_name: 'Doing', current_weight: 4, weight_limit: 5, card_weight: 2 }
const entry = (mode: 'block' | 'hard', also: object[] = []) => ({
  code: 'entry_requirements_unmet', detail: 'x', column_name: 'Doing', mode, also,
  unmet: [{ requirement_uid: 'r1', operator: 'filled', operand: null, field_uid: 'f1', field_name: 'Owner', field_set_uid: null, field_set_name: null }],
})

async function refuse(role: string, body: object, opts: { cards?: Card[]; board?: Partial<BoardFull>; onUnarchived?: () => void } = {}) {
  const cards = opts.cards ?? [card]
  vi.mocked(getArchivedCards).mockResolvedValue({ count: cards.length, offset: 0, page_size: 50, results: cards })
  mockUnarchive.mockRejectedValueOnce(refused(body))
  const props: ComponentProps<typeof ArchivedCardsPanel> = {
    board: board(role, opts.board), onClose: vi.fn(), onUnarchived: opts.onUnarchived ?? vi.fn(), currentUser: me,
  }
  let listener: (event: BoardEvent) => void = () => {}
  const subscribeCardEvents = (l: typeof listener) => { listener = l; return () => {} }
  const { rerender } = render(<ArchivedCardsPanel {...props} subscribeCardEvents={subscribeCardEvents} />)
  const user = userEvent.setup()
  await user.click((await screen.findAllByRole('button', { name: 'Unarchive' }))[0])
  await waitFor(() => expect(screen.getByRole('status')).not.toBeEmptyDOMElement())
  return {
    user, message: screen.getByRole('status'),
    emit: (event: string, data: object) => act(async () => { listener({ event, data } as unknown as BoardEvent) }),
    withBoard: (next: BoardFull) => rerender(<ArchivedCardsPanel {...props} board={next} subscribeCardEvents={subscribeCardEvents} />),
  }
}
const anyway = () => screen.queryByRole('button', { name: /^Unarchive anyway/ })

describe('Archived tab: a refused restore (#3663)', () => {
  beforeEach(() => { vi.resetAllMocks() })

  it.each([['column WIP', wip], ['column weight', weight]])('admin, %s: Unarchive anyway restores the card', async (_n, body) => {
    const onUnarchived = vi.fn()
    const { user, message } = await refuse('admin', body, { onUnarchived })
    expect(message).toHaveTextContent('raise the limit in Column settings.')
    expect(message).not.toHaveTextContent(/board admin/)
    const button = screen.getByRole('button', { name: 'Unarchive anyway (admin override)' })
    expect(button).toHaveAccessibleDescription(message.textContent!)
    const restored = { ...card, archived_at: null }
    mockUnarchive.mockResolvedValueOnce(restored)
    await user.click(button)
    expect(mockUnarchive).toHaveBeenLastCalledWith(1, 99, { reason: undefined })
    await waitFor(() => expect(onUnarchived).toHaveBeenCalledWith(restored))
    expect(screen.queryByText('Old feature')).toBeNull()
    // The row took the button with it.
    expect(screen.getByTestId('archived-list')).toHaveFocus()
  })

  it.each([['column WIP', wip], ['column weight', weight]])('member, %s: no override, and who to ask', async (_n, body) => {
    const { message } = await refuse('member', body)
    expect(message).toHaveTextContent('ask a board admin to raise the limit. A board admin can unarchive it anyway.')
    expect(anyway()).toBeNull()
  })

  it('hard WIP: no override for anyone, and what makes room', async () => {
    const { message } = await refuse('admin', { ...wipHard, also: [entry('block')] })
    expect(message).toHaveTextContent('Also: "Doing" has 1 entry requirement this card doesn\'t meet.')
    expect(message).toHaveTextContent('To unblock, move a card out of "Doing", or raise the limit in Column settings.')
    expect(message).not.toHaveTextContent(/admin/)
    expect(anyway()).toBeNull()
  })

  it('hard WIP, member: asks an admin', async () => {
    const { message } = await refuse('member', wipHard)
    expect(message).toHaveTextContent(/ask an admin to raise the WIP limit\.$/)
    expect(anyway()).toBeNull()
  })

  it('admin, entry requirements: the override asks for its reason and sends it', async () => {
    const { user, message } = await refuse('site_admin', entry('block', [wip]))
    expect(message).toHaveTextContent(`Can't return to Doing: Needs: Owner filled. Also: "Doing" is at its limit of 3 cards (3 active). Change this column's requirements in Column settings.`)
    expect(message).not.toHaveTextContent(/board admin/)
    await user.click(anyway()!)
    expect(mockUnarchive).toHaveBeenCalledTimes(1)
    const box = screen.getByRole('textbox', { name: 'Reason (required)' })
    expect(box).toHaveFocus()
    // Escape and Cancel close the box only, and give focus back.
    await user.keyboard('{Escape}')
    expect(anyway()).toHaveFocus()
    await user.click(anyway()!)
    await user.type(screen.getByRole('textbox'), 'Customer came back')
    // A failure keeps the typed reason.
    mockUnarchive.mockRejectedValueOnce(refused({ detail: 'Nope.' }, 403))
    await user.click(screen.getByRole('button', { name: 'Unarchive anyway' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Could not unarchive "Old feature". Nope.'))
    expect(screen.getByRole('textbox')).toHaveValue('Customer came back')
    mockUnarchive.mockResolvedValueOnce({ ...card, archived_at: null })
    await user.click(screen.getByRole('button', { name: 'Unarchive anyway' }))
    expect(mockUnarchive).toHaveBeenLastCalledWith(1, 99, { reason: 'Customer came back' })
    await waitFor(() => expect(screen.queryByText('Old feature')).toBeNull())
  })

  it('member, entry requirements: says a board admin can', async () => {
    const { message } = await refuse('member', entry('block'))
    expect(message).toHaveTextContent("Can't return to Doing: Needs: Owner filled. A board admin can unarchive it anyway.")
    expect(anyway()).toBeNull()
  })

  it.each([
    ['admin', 'change them in Column settings.'], ['member', 'ask a board admin to change them.'],
  ])('hard entry requirements, %s: what would let the card back in', async (role, next) => {
    const { message } = await refuse(role, entry('hard'))
    expect(message).toHaveTextContent(`No one can override this column's requirements. To let the card back in, ${next}`)
    expect(anyway()).toBeNull()
  })

  it('an eligible assignee gets the override, with a reason', async () => {
    const mine = { ...card, assignee: me, assigned_by: 3 } as unknown as Card
    const { user, message } = await refuse('member', wip, { cards: [mine], board: { allow_assignee_override: true } })
    expect(message).not.toHaveTextContent(/board admin/)
    await user.click(screen.getByRole('button', { name: 'Unarchive anyway (assignee override)' }))
    expect(screen.getByRole('textbox', { name: 'Reason (required)' })).toBeInTheDocument()
    // The plain Unarchive would drop the typed reason, so it waits until the box closes.
    expect(screen.queryByRole('button', { name: 'Unarchive' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Unarchive' })).toBeInTheDocument()
  })

  it('gives Unarchive back when the right to override goes while the reason box is open', async () => {
    const mine = { ...card, assignee: me, assigned_by: 3 } as unknown as Card
    const { user, withBoard } = await refuse('member', wip, { cards: [mine], board: { allow_assignee_override: true } })
    await user.click(anyway()!)
    withBoard(board('member', { allow_assignee_override: false }))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Unarchive' })).toBeInTheDocument()
  })

  it('forgets the refusal of a card someone else restored, should it be archived again', async () => {
    const { emit } = await refuse('admin', wip)
    await emit('card.unarchived', { ...card, archived_at: null })
    expect(screen.queryByText('Old feature')).toBeNull()
    await emit('card.archived', { card_uid: card.uid })
    expect(await screen.findByText('Old feature')).toBeInTheDocument()
    expect(screen.queryByText(/WIP limit reached/)).toBeNull()
    expect(anyway()).toBeNull()
  })

  it('a self-assigned card says why its assignee has no override', async () => {
    const mine = { ...card, assignee: me, assigned_by: 7 } as unknown as Card
    const { message } = await refuse('member', wip, { cards: [mine], board: { allow_assignee_override: true } })
    expect(message).toHaveTextContent('You assigned this card to yourself, so a board admin needs to unarchive it anyway.')
    expect(anyway()).toBeNull()
  })

  it('asks for a reason when the server now wants one', async () => {
    const { user } = await refuse('admin', wip)
    mockUnarchive.mockRejectedValueOnce(refused({ code: 'override_reason_required', detail: 'A reason is required to move this card past the limit.' }, 400))
    await user.click(anyway()!)
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('A reason is required'))
    await user.click(anyway()!)
    expect(screen.getByRole('textbox')).toBeInTheDocument()
    expect(mockUnarchive).toHaveBeenCalledTimes(2)
  })

  it('shows the refusal in its own card, and a second press sends nothing while one runs', async () => {
    const { user } = await refuse('admin', wip, { cards: [card, other] })
    const row = (title: string) => within(screen.getByText(title).closest('li')!)
    expect(row('Old feature').getByRole('status')).toHaveTextContent('WIP limit reached')
    expect(row('Other card').queryByRole('status')).toBeNull()
    mockUnarchive.mockReturnValueOnce(new Promise(() => {}))
    await user.click(anyway()!)
    await user.click(screen.getByRole('button', { name: 'Unarchiving anyway…' }))
    await user.click(row('Old feature').getByRole('button', { name: 'Unarchive' }))
    expect(mockUnarchive).toHaveBeenCalledTimes(2)
  })
})
