import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import CardDetail from '../components/Card/CardDetail'
import type { Card, BoardFull, User } from '../types'

vi.mock('../api/cards', () => ({
  // Time per stage (#2905): the Progress section reads the card's stage history on mount.
  getCardStageHistory: vi.fn().mockResolvedValue({ segments: [], blocked_spans: [] }),
  // Extension sections (#2212): CardExtensionSections fetches on mount; none registered.
  getCardExtensions: vi.fn().mockResolvedValue({ sections: [] }),
  // Manual block (#1149): CardBlockSection fetches the block history on mount.
  blockCard: vi.fn(),
  unblockCard: vi.fn(),
  getCardBlocks: vi.fn().mockResolvedValue([]),
  // Parent row (#1104): a card whose parent was never read triggers one read.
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
  getChecklist: vi.fn().mockResolvedValue([]),
  addChecklistItem: vi.fn(),
  updateChecklistItem: vi.fn(),
  deleteChecklistItem: vi.fn(),
  getCardRelations: vi.fn().mockResolvedValue([]),
  addCardRelation: vi.fn(),
  deleteCardRelation: vi.fn(),
  searchCards: vi.fn().mockResolvedValue([]),
  setNeeded: vi.fn(),
  getCard: vi.fn(),
}))

vi.mock('../api/boards', () => ({
  createLabel: vi.fn(),
  getColumns: vi.fn().mockResolvedValue([{ id: 10, name: 'Lead', position: 0 }, { id: 33, name: 'Proposal', position: 1 }, { id: 34, name: 'Won', position: 2 }]),
}))

vi.mock('../components/Card/ActivityTabPanel', () => ({
  default: () => <div data-testid="activity-tab-panel">Activity</div>,
}))

vi.mock('../components/Card/MentionTextarea', () => ({
  default: ({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) => (
    <textarea
      data-testid="mention-textarea"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
    />
  ),
}))

// The rich comment editor (#3268) as the plain stand-in the composer tests were written against;
// unmocked it imports named exports this file's RichTextEditor mock does not define.
vi.mock('../components/Card/RichCommentEditor', () => ({
  default: ({ value, onChange, placeholder, ariaLabel, className }: { value: string; onChange: (v: string) => void; placeholder?: string; ariaLabel?: string; className?: string }) => (
    <textarea
      data-testid="mention-textarea"
      aria-label={ariaLabel}
      className={className}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
    />
  ),
}))
vi.mock('../components/Card/RichTextEditor', () => ({
  default: ({ value, onSave, placeholder, readOnly, showActions }: { value: string; onSave: (v: string) => void; placeholder?: string; readOnly?: boolean; showActions?: boolean }) => (
    <div>
      <textarea
        data-testid="rich-text-editor"
        defaultValue={value}
        placeholder={placeholder}
        readOnly={readOnly}
        onBlur={(e) => { if (!showActions) onSave(e.target.value); }}
      />
      {showActions && !readOnly && (
        <button
          data-testid="description-save"
          onClick={() => {
            const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="rich-text-editor"]')
            onSave(ta?.value ?? value)
          }}
        >
          Save
        </button>
      )}
    </div>
  ),
}))

import { blockCard, unblockCard, getCard, setNeeded } from '../api/cards'
import userEvent from '@testing-library/user-event'
import { flagsWrapper } from './instanceFlagsWrapper'
import { rememberCardDetailTab } from '../components/Card/cardDetailTabMemory'
// #967: the card tab is session memory at module level; start every test on Details.
beforeEach(() => rememberCardDetailTab('details'))

const mockBlockCard = blockCard as ReturnType<typeof vi.fn>
const mockUnblockCard = unblockCard as ReturnType<typeof vi.fn>

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false,
}

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Test Card', description: 'A test card',
    priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1,
    position: 0, created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" }, created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z', last_moved_at: null,
    attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null,
    version: 1,
    custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  }
}

function makeBoard(overrides: Partial<BoardFull> = {}): BoardFull {
  return {
    health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null, health_auto_enabled: false, health_off_track_cards: 3, computed_health_status: null, health_computed_at: null, health_computed_counts: null, health_status_origin: null, default_preset: null,
    swimlane_rollup_field: null,
    commitment_column_uid: null,
    time_zone: null,
    cards_can_have_children: false,
    default_child_board: null,
    parent_name_singular: "",
    parent_name_plural: "",
    id: 1, uid: 'boarduid0001', name: 'Test Board', description: '', group: null, group_name: null,
    archived_card_count: 0,
    columns: [{ id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null }],
    swimlanes: [{ id: 20, uid: 'laneuid00001', name: 'Customer A', contact_email: '', notes: '', position: 0, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null }],
    cards: [], labels: [{ id: 100, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }],
    members: [{ id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' }],
    staleness_threshold_days: 7, stale_warning_pct: 50, allowed_priorities: [],
    enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false, show_wip_at_limit: false, show_row_chip_field_names: true, lane_details_cap: 6, export_min_role: 'viewer', card_density: 'comfortable', is_starred: false, created_at: '', updated_at: '', current_user_role: 'admin',
    owner: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' },
    capabilities: { movement_export: false },
    share_token: null,
    share_token_expires_at: null,
    share_link_active: false,
    custom_field_definitions: [],
    swimlane_custom_field_definitions: [],
    ...overrides,
  }
}

const props = (overrides: Record<string, unknown> = {}) => ({
  card: makeCard(),
  board: makeBoard(),
  currentUser: fakeUser,
  onClose: vi.fn(),
  onDeleted: vi.fn(),
  onUpdated: vi.fn(),
  onArchived: vi.fn(),
  ...overrides,
})

describe('CardDetail — manual block (#1149)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('offers Block… in the header to an editor, and opens the inline form', () => {
    render(<CardDetail {...props()} />)
    const trigger = screen.getByRole('button', { name: 'Block…' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('card-block-form')).toBeInTheDocument()
    expect(screen.getByLabelText(/Reason/)).toHaveFocus()
  })

  it('Escape closes the form first, then the sheet, and focus returns to Block…', () => {
    const onClose = vi.fn()
    render(<CardDetail {...props({ onClose })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Block…' }))
    screen.getByRole('button', { name: 'Cancel' }).focus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('card-block-form')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Block…' })).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('Cancel returns focus to Block…', () => {
    render(<CardDetail {...props()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Block…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Block…' })).toHaveFocus()
  })

  it.each(['viewer', 'collaborator'] as const)('hides Block… from a %s', (role) => {
    render(<CardDetail {...props({ board: makeBoard({ current_user_role: role }) })} />)
    expect(screen.queryByRole('button', { name: 'Block…' })).not.toBeInTheDocument()
  })

  it("hides Block… from a member on another user's card", () => {
    const member = { ...fakeUser, id: 2 }
    render(<CardDetail {...props({
      currentUser: member,
      board: makeBoard({ current_user_role: 'member', members: [{ id: 2, user: member, role: 'member', is_moderator: false, joined_at: '' }] }),
    })} />)
    expect(screen.queryByRole('button', { name: 'Block…' })).not.toBeInTheDocument()
  })

  it('hides Block… in the shared demo', () => {
    render(<CardDetail {...props()} />, { wrapper: flagsWrapper({ demo_mode: true }) })
    expect(screen.queryByRole('button', { name: 'Block…' })).not.toBeInTheDocument()
  })

  it('a blocked card shows the banner instead of Block…', () => {
    render(<CardDetail {...props({ card: makeCard({ is_blocked: true, blocked_at: new Date().toISOString(), blocked_reason: 'Vendor' }) })} />)
    expect(screen.queryByRole('button', { name: 'Block…' })).not.toBeInTheDocument()
    expect(screen.getByTestId('card-blocked-banner')).toHaveTextContent('Vendor')
    expect(screen.getByRole('button', { name: 'Unblock' })).toBeInTheDocument()
  })

  it('a successful block updates the panel and the board', async () => {
    const onUpdated = vi.fn()
    const blocked = makeCard({ version: 2, is_blocked: true, blocked_at: new Date().toISOString(), blocked_reason: 'Vendor' })
    mockBlockCard.mockResolvedValue(blocked)
    render(<CardDetail {...props({ onUpdated })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Block…' }))
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Vendor' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Block card' })) })
    expect(mockBlockCard).toHaveBeenCalledWith(1, 1, 'Vendor', null, null)
    expect(onUpdated).toHaveBeenCalledWith(blocked)
    expect(await screen.findByTestId('card-blocked-banner')).toHaveTextContent('Vendor')
    expect(screen.queryByRole('button', { name: 'Block…' })).not.toBeInTheDocument()
  })

  it('after a successful unblock, focus moves to the header Block…', async () => {
    const onUpdated = vi.fn()
    const blocked = makeCard({ is_blocked: true, blocked_at: new Date().toISOString(), blocked_reason: 'Vendor' })
    mockUnblockCard.mockResolvedValue(makeCard({ version: 2 }))
    render(<CardDetail {...props({ card: blocked, onUpdated })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Unblock' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Unblock card' })) })
    expect(onUpdated).toHaveBeenCalled()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Block…' })).toHaveFocus())
  })

  it("another session's block arrives through the live card", async () => {
    const { rerender } = render(<CardDetail {...props()} />)
    rerender(<CardDetail {...props({ card: makeCard({ version: 2, is_blocked: true, blocked_at: new Date().toISOString(), blocked_reason: 'Remote' }) })} />)
    await waitFor(() => expect(screen.getByTestId('card-blocked-banner')).toHaveTextContent('Remote'))
  })

  it('Block… switches to the Card tab', () => {
    render(<CardDetail {...props()} />)
    fireEvent.click(screen.getByRole('tab', { name: /comments and history/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Block…' }))
    expect(screen.getByRole('tab', { name: 'Card' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('card-block-form')).toBeInTheDocument()
  })
  // #2059 — the card context menu and the ⌘K palette open the sheet with the
  // form already open and its field focused.
  describe('blockFormRequest (#2059)', () => {
    it('opens the block form with Reason focused, over the open-focus on Close', () => {
      render(<CardDetail {...props({ blockFormRequest: { mode: 'block', seq: 1 } })} />)
      expect(screen.getByTestId('card-block-form')).toBeInTheDocument()
      expect(screen.getByLabelText(/Reason/)).toHaveFocus()
      // Cancel lands inside the sheet, on the header's Block…
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.getByRole('button', { name: 'Block…' })).toHaveFocus()
    })

    it('opens the unblock form for a blocked card, and a new seq re-opens it', () => {
      const blocked = makeCard({ is_blocked: true, blocked_at: '2026-10-01T00:00:00Z', blocked_reason: 'Waiting' })
      const { rerender } = render(<CardDetail {...props({ card: blocked, blockFormRequest: { mode: 'unblock', seq: 1 } })} />)
      expect(screen.getByTestId('card-unblock-form')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByTestId('card-unblock-form')).not.toBeInTheDocument()
      rerender(<CardDetail {...props({ card: blocked, blockFormRequest: { mode: 'unblock', seq: 1 } })} />)
      expect(screen.queryByTestId('card-unblock-form')).not.toBeInTheDocument()
      rerender(<CardDetail {...props({ card: blocked, blockFormRequest: { mode: 'unblock', seq: 2 } })} />)
      expect(screen.getByTestId('card-unblock-form')).toBeInTheDocument()
    })

    it('ignores a request this user cannot act on, or one that no longer matches the state', () => {
      const { unmount } = render(<CardDetail {...props({ board: makeBoard({ current_user_role: 'viewer' }), blockFormRequest: { mode: 'block', seq: 1 } })} />)
      expect(screen.queryByTestId('card-block-form')).not.toBeInTheDocument()
      unmount()
      render(<CardDetail {...props({ blockFormRequest: { mode: 'unblock', seq: 1 } })} />)
      expect(screen.queryByTestId('card-unblock-form')).not.toBeInTheDocument()
    })
  })
})

// #2549: a planned child's due date says why it is inactive, and its Needed can be changed. A parent the viewer
// can't open offers Now only and reads no parent board.
describe('CardDetail planned child (#2549)', () => {
  it('shows the inactive-date helper, wired to the date input, and Needed with Now only for a hidden parent', async () => {
    render(<CardDetail {...props({ card: makeCard({ due_date: '2026-12-04', planned: true, needed_at_column: null, needed_at_column_name: null, parent: { hidden: true } }) })} />)
    const help = await screen.findByTestId('due-planned-help')
    // Three variants (#2549 ruling): hidden parent, visible parent (next test), phone. Desktop and phone spans are
    // both in the DOM (CSS hides one), so each string is pinned on its own element.
    expect(within(help).getByText('Inactive while planned.').tagName).toBe('STRONG')
    expect(within(help).getByText('Counts once the work is pulled or needed.')).toBeInTheDocument()
    expect(within(help).getByText('Counts once needed.')).toBeInTheDocument()
    expect(screen.getByLabelText('Due date')).toHaveAttribute('aria-describedby', help.id)
    const field = screen.getByTestId('card-needed-field')
    expect(field).toHaveTextContent("The parent is on a board you can't open, so Needed can only be set to Now.")
    expect(screen.getByLabelText('Needed')).toHaveTextContent('Planned for a later column')
  })

  it('names the Needed column when the parent is visible, and shows nothing for a card with no parent', () => {
    const { unmount } = render(<CardDetail {...props({ card: makeCard({ due_date: '2026-12-04', planned: true, needed_at_column: 33, needed_at_column_name: 'Proposal' }) })} />)
    expect(within(screen.getByTestId('due-planned-help')).getByText('Counts once the work is pulled or the parent reaches Proposal.')).toBeInTheDocument()
    expect(screen.queryByTestId('card-needed-field')).toBeNull()
    unmount()
    render(<CardDetail {...props()} />)
    expect(screen.queryByTestId('due-planned-help')).toBeNull()
  })

  it('names the new Needed column in the helper after Needed is changed (the write returns only three fields)', async () => {
    const user = userEvent.setup()
    const parent = { hidden: false, id: 5, title: 'Hooli', board_id: 2, board_name: 'Pipeline', column_id: 10, column_name: 'Lead', swimlane_id: 1, swimlane_name: 'L', archived: false, board_parent_name_singular: '' }
    vi.mocked(setNeeded).mockResolvedValue({ needed_at_column: 34, planned: true, planned_released_at: null })
    vi.mocked(getCard).mockResolvedValue(makeCard({ planned: true, needed_at_column: 34, needed_at_column_name: 'Won', parent } as never))
    render(<CardDetail {...props({ card: makeCard({ due_date: '2026-12-04', planned: true, needed_at_column: 33, needed_at_column_name: 'Proposal', parent } as never) })} />)
    expect(within(screen.getByTestId('due-planned-help')).getByText('Counts once the work is pulled or the parent reaches Proposal.')).toBeInTheDocument()
    await user.click(screen.getByLabelText('Needed'))
    await user.click(await screen.findByRole('option', { name: 'When the parent reaches Won' }))
    expect(await within(screen.getByTestId('due-planned-help')).findByText('Counts once the work is pulled or the parent reaches Won.')).toBeInTheDocument()
  })
})
