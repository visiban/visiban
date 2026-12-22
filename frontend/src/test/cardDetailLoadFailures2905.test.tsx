import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import CardDetail from '../components/Card/CardDetail'
import type { Card, BoardFull } from '../types'
import { rememberCardDetailTab } from '../components/Card/cardDetailTabMemory'
import { addCardComment, getCardAttachments, getCardComments, getCardReferences, getCardRelations, getCardTimeline, getChecklist } from '../api/cards'

// #2905 (spec #2893 § States): every section's read, failed once, in the real CardDetail. A failed section shows its
// failure with Retry, never its empty state, a 0 or an add action. And the jumps into Comments and history, which
// must land on what they promise even when a History toggle hid it.
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => false, useIsStackedRail: () => false }))
vi.mock('../api/cards', () => ({
  // Time per stage (#2905): the Progress section reads the card's movements on mount.
  getCardMovements: vi.fn().mockResolvedValue([]),
  getCardStageHistory: vi.fn().mockResolvedValue({ segments: [], blocked_spans: [] }),
  getCardExtensions: vi.fn().mockResolvedValue({ sections: [] }),
  blockCard: vi.fn(),
  unblockCard: vi.fn(),
  getCardBlocks: vi.fn().mockResolvedValue([]),
  getCardParent: vi.fn().mockResolvedValue(null),
  getParentBoards: vi.fn().mockResolvedValue([]),
  deleteCard: vi.fn(),
  archiveCard: vi.fn(),
  getCardComments: vi.fn().mockResolvedValue([]),
  getCardTimeline: vi.fn().mockResolvedValue({ count: 0, next: null, previous: null, results: [] }),
  addCardComment: vi.fn(),
  deleteComment: vi.fn(),
  updateCard: vi.fn(),
  getCardAttachments: vi.fn().mockResolvedValue([]),
  getCardReferences: vi.fn().mockResolvedValue([]),
  uploadCardAttachment: vi.fn(),
  deleteCardAttachment: vi.fn(),
  updateCardAttachment: vi.fn(),
  getChecklist: vi.fn().mockResolvedValue([]),
  addChecklistItem: vi.fn(),
  updateChecklistItem: vi.fn(),
  deleteChecklistItem: vi.fn(),
  getCardRelations: vi.fn().mockResolvedValue([]),
  addCardRelation: vi.fn(),
  deleteCardRelation: vi.fn(),
  searchCards: vi.fn().mockResolvedValue([]),
  getCardChildren: vi.fn().mockResolvedValue({ results: [], hidden_count: 0 }),
  getChildBoardOptions: vi.fn().mockResolvedValue({ fixed_board: null, default: null, can_set_default: false, boards: [] }),
  getChildCandidates: vi.fn().mockResolvedValue([]),
}))
vi.mock('../api/boards', () => ({ createLabel: vi.fn() }))

const user = { id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane', last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe', is_site_admin: false, must_change_password: false, must_change_username: false }

const card = {
  id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Test Card', description: '',
  priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1, position: 0,
  created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', last_moved_at: null,
  attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null,
  version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false,
  blocked_at: null, blocked_reason: '', next_action: '',
} as unknown as Card

const board = {
  id: 1, uid: 'boarduid0001', name: 'Test Board', description: '', group: null, group_name: null,
  cards_can_have_children: true, default_child_board: null, parent_name_singular: '', parent_name_plural: '',
  columns: [{ id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null }],
  swimlanes: [{ id: 20, uid: 'laneuid00001', name: 'Customer A', position: 0, color: '#6B7280' }],
  cards: [], labels: [], members: [{ id: 1, user, role: 'admin', is_moderator: false, joined_at: '' }],
  custom_field_definitions: [], swimlane_custom_field_definitions: [], allowed_priorities: [],
  current_user_role: 'admin', owner: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' },
  capabilities: { movement_export: false },
} as unknown as BoardFull

beforeEach(() => {
  vi.clearAllMocks()
  // clearAllMocks keeps a mockResolvedValue, so each read starts empty again here.
  for (const read of [getCardComments, getCardAttachments, getCardReferences, getChecklist, getCardRelations]) vi.mocked(read as () => Promise<unknown>).mockReset().mockResolvedValue([])
  vi.mocked(getCardTimeline).mockReset().mockResolvedValue({ count: 0, next: null, previous: null, results: [] } as never)
  rememberCardDetailTab('details')
  localStorage.clear()
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1024 })
})

const down = () => new Error('SECRET backend text')
const withRole = (role: string, over: Record<string, unknown> = {}) => ({ ...board, current_user_role: role, ...over }) as unknown as BoardFull
const settle = async () => { await act(async () => {}); await act(async () => {}) }
const props = () => ({ card, board, currentUser: { ...user, uploads_enabled: true } as never, onClose: vi.fn(), onDeleted: vi.fn(), onUpdated: vi.fn(), onArchived: vi.fn() })
const renderCard = async (over: Record<string, unknown> = {}) => {
  const view = render(<CardDetail {...props()} {...over} />)
  await settle()
  return view
}
const failure = (what: string) => screen.queryByText(`Failed to load ${what}. Please try again.`)
/** The one Retry on screen: a failed read never leaves two. */
const retry = async () => { await userEvent.click(screen.getByRole('button', { name: 'Retry' })); await settle() }
const addRow = () => {
  const row = screen.queryByTestId('card-add-row')
  return row ? within(row).getAllByRole('button').map((b) => b.textContent?.replace(/^\+/, '')) : []
}
const historyTab = () => screen.getByRole('tab', { name: /^Comments and history/ })
const comment = (id: number, body: string, at = '2026-01-02T00:00:00Z') => ({ id, body, author: user, created_at: at, edited_at: null, imported_from_username: null })
const attachment = { id: 4, filename: 'plan.pdf', title: '', description: '', url: '/a/4', content_type: 'application/pdf', size: 10, uploaded_by: null, uploaded_at: '2026-01-02T00:00:00Z', pinned_at: null }
const counts = { move: 1, gate: 0, comment: 0, field: 1, checklist: 0, attachment: 0, system: 0 }

describe('A failed section says so with Retry (#2905)', () => {
  it('comments: no empty line and no 0 on the tab or the toggle; Retry recovers', async () => {
    vi.mocked(getCardComments).mockRejectedValueOnce(down()).mockResolvedValue([comment(1, 'Hello there')] as never)
    vi.mocked(getCardTimeline).mockResolvedValue({ count: 2, next: null, previous: null, results: [], counts } as never)
    await renderCard()
    // The thread is on another tab: the Card tab says so, with Retry, at the top of the sheet.
    expect(failure('comments')).toHaveAttribute('role', 'alert')
    expect(screen.queryByText(/SECRET/)).toBeNull()
    await userEvent.click(historyTab())
    await settle()
    expect(failure('comments')).toBeVisible()
    expect(screen.queryByText('No comments yet.')).toBeNull()
    expect(screen.queryByTestId('card-tab-count-comments')).toBeNull()
    expect(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: /^Comments/ })).toHaveAccessibleName('Comments')
    await retry()
    expect(failure('comments')).toBeNull()
    expect(screen.getByText('Hello there')).toBeVisible()
    expect(screen.getByTestId('card-tab-count-comments')).toHaveTextContent('3')
    // Retry unmounted itself: focus is on the tab, not the page.
    expect(historyTab()).toHaveFocus()
  })

  it('comments: turning the Comments toggle off does not hide the failure', async () => {
    vi.mocked(getCardComments).mockRejectedValueOnce(down())
    await renderCard()
    await userEvent.click(historyTab())
    await userEvent.click(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: /^Comments/ }))
    expect(screen.getByTestId('comment-thread')).not.toBeVisible()
    expect(failure('comments')).toBeVisible()
  })

  it('comments: a posted comment never reads as the whole of a thread that failed to load', async () => {
    vi.mocked(getCardComments).mockRejectedValueOnce(down())
    vi.mocked(addCardComment).mockResolvedValueOnce(comment(9, 'Posted') as never)
    await renderCard()
    await userEvent.type(within(screen.getByTestId('comment-composer-pinned')).getByRole('textbox'), 'Posted')
    await userEvent.click(within(screen.getByTestId('comment-composer-pinned')).getByRole('button', { name: 'Post' }))
    expect(await screen.findByRole('button', { name: 'All comments' })).toBeInTheDocument()
  })

  it.each([
    ['attachments', () => vi.mocked(getCardAttachments).mockRejectedValueOnce(down()).mockResolvedValue([attachment] as never), 'plan.pdf'],
    ['links', () => vi.mocked(getCardReferences).mockRejectedValueOnce(down()).mockResolvedValue([{ id: 7, url: 'https://example.com/x', title: 'Runbook', description: '', created_by: null, created_at: '2026-01-02T00:00:00Z', pinned_at: null }] as never), 'Runbook'],
  ])('Links and files, %s read: stays open with no count, drop zone or add button; Retry recovers', async (_name, arrange, row) => {
    arrange()
    await renderCard()
    const section = document.querySelector('[data-card-section="links"]') as HTMLElement
    expect(section).toBeVisible()
    expect(failure('links and files')).toBeVisible()
    expect(within(section).queryByTestId('links-empty')).toBeNull()
    expect(within(section).queryByTestId('links-files-count')).toBeNull()
    expect(screen.getByTestId('card-section-toggle-links')).toHaveTextContent(/^Links and files$/)
    expect(within(section).queryByRole('button', { name: 'Add link' })).toBeNull()
    expect(addRow()).toEqual(['Checklist', 'Related card'])
    await retry()
    expect(failure('links and files')).toBeNull()
    expect(within(section).getByText(row)).toBeVisible()
    expect(within(section).getByTestId('links-files-count')).toHaveTextContent('1')
    expect(screen.getByTestId('card-section-toggle-links')).toHaveFocus()
  })

  it('Links and files: a retry that finds nothing gives the section back to the Add row and keeps focus in the sheet', async () => {
    vi.mocked(getCardAttachments).mockRejectedValueOnce(down())
    await renderCard()
    await retry()
    await waitFor(() => expect(addRow()).toEqual(['Checklist', 'Link', 'File or image', 'Related card']))
    expect(document.activeElement).not.toBe(document.body)
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)
  })

  it('checklist: keeps the block with no add box and no Checklist in the Add row; Retry recovers', async () => {
    vi.mocked(getChecklist).mockRejectedValueOnce(down()).mockResolvedValue([{ id: 5, text: 'Step one', is_checked: false, position: 0, assignee: null, due_date: null }] as never)
    await renderCard()
    expect(failure('the checklist')).toBeVisible()
    expect(screen.queryByRole('textbox', { name: 'Add checklist item' })).toBeNull()
    expect(addRow()).toEqual(['Link', 'File or image', 'Related card'])
    await retry()
    expect(failure('the checklist')).toBeNull()
    expect(screen.getAllByText('Step one')[0]).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'Add checklist item' })).toBeInTheDocument()
  })

  it('a second failure is announced again, and a failure stays while a retry runs', async () => {
    let fail!: (e: Error) => void
    vi.mocked(getChecklist).mockRejectedValueOnce(down()).mockReturnValueOnce(new Promise((_r, reject) => { fail = reject }))
    await renderCard()
    const first = failure('the checklist')
    await retry()
    expect(failure('the checklist')).toBe(first)
    await act(async () => { fail(down()) })
    // A new alert node, so the unchanged text is spoken again.
    expect(failure('the checklist')).toBeVisible()
    expect(failure('the checklist')).not.toBe(first)
  })

  it.each(['viewer', 'member'])('relations, for a %s: Connected shows the failure with Retry, which recovers', async (role) => {
    vi.mocked(getCardRelations).mockRejectedValueOnce(down()).mockResolvedValue([{ id: 3, direction: 'blocks', card: { id: 8, uid: 'u8', title: 'Other card', column: 10, archived: false }, created_at: '' }] as never)
    await renderCard({ board: withRole(role) })
    const section = document.querySelector('[data-card-section="connected"]') as HTMLElement
    expect(section).toBeVisible()
    expect(failure('relations')).toBeVisible()
    expect(within(section).queryByText('0')).toBeNull()
    expect(within(section).queryByRole('button', { name: '+ Add relation' })).toBeNull()
    expect(addRow()).not.toContain('Related card')
    await retry()
    expect(failure('relations')).toBeNull()
    expect(within(section).getByText('Other card')).toBeVisible()
  })

  it('relations: a reader whose retry finds nothing keeps focus in the sheet', async () => {
    vi.mocked(getCardRelations).mockRejectedValueOnce(down())
    await renderCard({ board: withRole('viewer') })
    await retry()
    await waitFor(() => expect(document.querySelector('[data-card-section="connected"]')).not.toBeVisible())
    expect(document.activeElement).not.toBe(document.body)
  })

  it('an older read that lands late does not undo a newer one', async () => {
    let late!: (v: unknown) => void
    vi.mocked(getCardComments).mockReturnValueOnce(new Promise((r) => { late = r }) as never).mockResolvedValue([comment(2, 'Newer')] as never)
    const { rerender } = await renderCard({ refreshSignal: 0, tabRequest: { tab: 'comments', n: 1 } })
    rerender(<CardDetail {...props()} refreshSignal={1} tabRequest={{ tab: 'comments', n: 1 }} />)
    await settle()
    expect(screen.getByText('Newer')).toBeInTheDocument()
    await act(async () => { late([]) })
    expect(screen.getByText('Newer')).toBeInTheDocument()
  })
})

describe('Jumps into Comments and history turn back on what they lead to (#2905)', () => {
  const entry = (over: Record<string, unknown>) => ({ id: 9, kind: 'activity', ts: '2026-01-03T00:00:00Z', actor: user, event_type: 'title_change', imported_from_username: null, data: { from_value: 'a', to_value: 'b' }, ...over })
  const move = entry({ kind: 'move', event_type: 'move', data: { from_column: 10, from_column_name: 'To Do', to_column_name: 'Doing' } })
  const toggle = (name: RegExp) => within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name })
  const timelineOf = (e: unknown) => vi.mocked(getCardTimeline).mockResolvedValue({ count: 1, next: null, previous: null, results: [e], counts } as never)
  /** Turns the named toggles off on the tab, then goes back to the Card tab. */
  const hideThenBack = async (...names: RegExp[]) => {
    await userEvent.click(historyTab()); await settle()
    for (const n of names) await userEvent.click(toggle(n))
    await userEvent.click(screen.getByRole('tab', { name: /^Card$/ })); await settle()
  }

  it.each([
    ['a move', move, /^Moves/, /^Field changes/],
    ['a field change', entry({}), /^Field changes/, /^Moves/],
  ])('Last activity on %s focuses the entry and leaves the other toggle off', async (_n, e, wanted, other) => {
    timelineOf(e)
    await renderCard()
    await hideThenBack(/^Moves/, /^Field changes/)
    await userEvent.click(screen.getByTestId('card-last-activity')); await settle()
    expect(toggle(wanted)).toHaveAttribute('aria-pressed', 'true')
    expect(toggle(other)).toHaveAttribute('aria-pressed', 'false')
    expect(document.activeElement?.tagName).toBe('LI')
  })

  it("Last activity on a comment (the server's comment_added) shows the thread and focuses the comment", async () => {
    vi.mocked(getCardComments).mockResolvedValue([comment(12, 'Newest')] as never)
    timelineOf(entry({ event_type: 'comment_added', data: { to_value: 'Newest' } }))
    await renderCard()
    await hideThenBack(/^Comments/)
    await userEvent.click(screen.getByTestId('card-last-activity')); await settle()
    expect(screen.getByTestId('comment-thread')).toBeVisible()
    expect(document.querySelector('[data-comment-id="12"]')).toHaveFocus()
  })

  it('Last activity on a comment that is not in the thread keeps focus on the tab', async () => {
    timelineOf(entry({ event_type: 'comment_deleted', data: {} }))
    await renderCard()
    await userEvent.click(screen.getByTestId('card-last-activity')); await settle()
    expect(historyTab()).toHaveFocus()
  })

  it('posting turns Comments back on, and "All N comments" does too', async () => {
    vi.mocked(getCardComments).mockResolvedValue([comment(1, 'First')] as never)
    vi.mocked(addCardComment).mockResolvedValue(comment(2, 'Second') as never)
    await renderCard()
    await hideThenBack(/^Comments/)
    const composer = screen.getByTestId('comment-composer-pinned')
    await userEvent.type(within(composer).getByRole('textbox'), 'Second')
    await userEvent.click(within(composer).getByRole('button', { name: 'Post' })); await settle()
    const all = screen.getByRole('button', { name: 'All 2 comments' })
    await userEvent.click(historyTab()); await settle()
    expect(screen.getByTestId('comment-thread')).toBeVisible()
    await userEvent.click(toggle(/^Comments/))
    await userEvent.click(screen.getByRole('tab', { name: /^Card$/ })); await settle()
    expect(all).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'All 2 comments' })); await settle()
    expect(screen.getByTestId('comment-thread')).toBeVisible()
  })
})
