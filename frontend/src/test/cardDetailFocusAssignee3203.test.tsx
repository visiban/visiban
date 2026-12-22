import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import CardDetail from '../components/Card/CardDetail'
import type { Card, BoardFull } from '../types'
import { rememberCardDetailTab } from '../components/Card/cardDetailTabMemory'

// #3203: a card flagged Needs reassignment opens with focus on the Assignee control.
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
  getCardChildren: vi.fn().mockResolvedValue({ count: 0, visible: true, offset: 0, limit: 50, results: [] }),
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
  rememberCardDetailTab('comments')
})

describe('CardDetail focusAssignee (#3203)', () => {
  it('opens on Details with focus on the Assignee control', async () => {
    render(<CardDetail card={card} board={board} initialTab="details" focusAssignee onClose={vi.fn()} onDeleted={vi.fn()} onUpdated={vi.fn()} onArchived={vi.fn()} />)
    await waitFor(() => {
      const section = document.querySelector('[data-fact-section="assignee"]') as HTMLElement
      expect(section).not.toBeNull()
      expect(section.contains(document.activeElement)).toBe(true)
    })
    await act(async () => { await Promise.resolve() })
  })

  it('keeps focus on Close without the flag', async () => {
    render(<CardDetail card={card} board={board} initialTab="details" onClose={vi.fn()} onDeleted={vi.fn()} onUpdated={vi.fn()} onArchived={vi.fn()} />)
    await act(async () => { await Promise.resolve() })
    const section = document.querySelector('[data-fact-section="assignee"]') as HTMLElement
    expect(section.contains(document.activeElement)).toBe(false)
    expect(screen.getAllByRole('button', { name: /close/i }).some((b) => b === document.activeElement)).toBe(true)
  })
})
