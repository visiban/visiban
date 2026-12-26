import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import CardDetail from '../components/Card/CardDetail'
import type { Card, BoardFull } from '../types'
import { rememberCardDetailTab } from '../components/Card/cardDetailTabMemory'
import { getCardChildren, getChecklist, getCardComments, getCardAttachments, updateCard } from '../api/cards'

// #2893: the Next action panel must not read "Not set" while the card's children
// are still loading. cardDetail.test.tsx stubs the panel, so this file renders
// CardDetail with the REAL panel and a pending children read.
vi.mock('../api/cards', () => ({
  // Time per stage (#2905): the Progress section reads the card's stage history on mount.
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
  getCardChildren: vi.fn(),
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
  rememberCardDetailTab('details')
})

describe('Next action panel while children load (#2893)', () => {
  it('reads Loading, never Not set, until the children read settles', async () => {
    let settle: (v: unknown) => void = () => {}
    ;(getCardChildren as ReturnType<typeof vi.fn>).mockReturnValue(new Promise((r) => { settle = r }))
    render(<CardDetail card={card} board={board} onClose={vi.fn()} onDeleted={vi.fn()} onUpdated={vi.fn()} onArchived={vi.fn()} />)
    // The three section fetches settle; the children read stays pending.
    await waitFor(() => {
      expect(getChecklist).toHaveBeenCalled()
      expect(getCardComments).toHaveBeenCalled()
      expect(getCardAttachments).toHaveBeenCalled()
    })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByText('Not set')).not.toBeInTheDocument()

    await act(async () => { settle({ count: 0, visible: true, offset: 0, limit: 50, results: [] }) })
    expect(await screen.findByText('Not set')).toBeInTheDocument()
  })

  it('a failed children read shows Retry, never Not set, and Retry reads the children again (#2905)', async () => {
    const children = getCardChildren as ReturnType<typeof vi.fn>
    children.mockRejectedValueOnce(new Error('boom'))
    children.mockResolvedValue({ count: 0, visible: true, offset: 0, limit: 50, results: [] })
    render(<CardDetail card={card} board={board} onClose={vi.fn()} onDeleted={vi.fn()} onUpdated={vi.fn()} onArchived={vi.fn()} />)
    expect(await screen.findByText('Failed to load the next action. Please try again.')).toBeInTheDocument()
    expect(screen.queryByText('Not set')).not.toBeInTheDocument()
    const calls = children.mock.calls.length
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Not set')).toBeInTheDocument()
    expect(children.mock.calls.length).toBeGreaterThan(calls)
  })
})

// #3472 and #3478: both fields save on close and page hide, each in its own request and only once.
describe('Next action and title flush together (#3472, #3478)', () => {
  it.each(['closing the card', 'hiding the page, then closing'])('%s saves each once', async (how) => {
    ;(getCardChildren as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, visible: true, offset: 0, limit: 50, results: [] })
    const save = updateCard as ReturnType<typeof vi.fn>
    // Cumulative, as the server is: the later answer carries the earlier save.
    let stored = card
    save.mockImplementation((_b: number, _c: number, patch: Partial<Card>) => {
      stored = { ...stored, version: stored.version + 1, ...patch }
      return Promise.resolve(stored)
    })
    const { unmount } = render(<CardDetail card={card} board={board} onClose={vi.fn()} onDeleted={vi.fn()} onUpdated={vi.fn()} onArchived={vi.fn()} />)
    await screen.findByText('Not set')
    fireEvent.change(screen.getByLabelText('Card title'), { target: { value: 'Typed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add next action' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Next action' }), { target: { value: 'Call Ann' } })
    if (how !== 'closing the card') await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    unmount()
    await act(async () => {})
    const sent = save.mock.calls.map((c) => c[2])
    expect(sent).toHaveLength(2)
    expect(sent).toEqual(expect.arrayContaining([{ title: 'Typed' }, { next_action: 'Call Ann' }]))
  })
})

// #3508: the panel and its own error line unmount with the Details tab, while the card stays open.
describe('Next action refused after the tab was switched (#3508)', () => {
  const open = async () => {
    ;(getCardChildren as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, visible: true, offset: 0, limit: 50, results: [] })
    let refuse = () => {}
    ;(updateCard as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((_, reject) => { refuse = () => reject(new Error('offline')) }))
    render(<CardDetail card={card} board={board} onClose={vi.fn()} onDeleted={vi.fn()} onUpdated={vi.fn()} onArchived={vi.fn()} />)
    await screen.findByText('Not set')
    fireEvent.click(screen.getByRole('button', { name: 'Add next action' }))
    const input = screen.getByRole('textbox', { name: 'Next action' })
    fireEvent.change(input, { target: { value: 'Call Ann' } })
    fireEvent.blur(input)
    expect(updateCard).toHaveBeenCalledWith(1, 1, { next_action: 'Call Ann' })
    return () => act(async () => { refuse() })
  }
  const failureLines = () => (document.body.textContent ?? '').match(/Couldn't save|not saved/g) ?? []

  it('is reported in the card header, once', async () => {
    const refuse = await open()
    fireEvent.click(screen.getByRole('tab', { name: /Comments/ }))
    await refuse()
    expect(screen.getByTestId('card-field-save-error')).toHaveTextContent("Couldn't save the next action. Check your connection and try again.")
    expect(failureLines()).toHaveLength(1)
  })

  it('stays on the panel\'s own line while the panel is open', async () => {
    const refuse = await open()
    await refuse()
    expect(screen.getByText("Couldn't save the next action. Please try again.")).toBeInTheDocument()
    expect(screen.queryByTestId('card-field-save-error')).toBeNull()
    expect(failureLines()).toHaveLength(1)
  })
})
