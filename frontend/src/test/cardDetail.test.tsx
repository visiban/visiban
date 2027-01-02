import type { MoveOutcome } from '../hooks/useBoard'
import { OUTSIDE_MOVE_EVENT } from '../utils/outsideMove'
import type { EntryFillTarget } from '../components/Board/entryResolve'
import { isCardSheetKey } from '../utils/keyboard'
import { StrictMode, useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PRIORITY_COLORS, readableTextOn } from '../constants/colors'
import { todayInTimezone } from '../utils/date'
import CardDetail from '../components/Card/CardDetail'
import { PeopleContext } from '../contexts/PeopleContext'
import { buildPeople } from '../utils/people'
import type { EffectiveBoardMember } from '../types'
import { keepUnsaved } from '../components/Card/useLiveCardFields'
import { pickOption } from './pickOption'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { useBoard } from '../hooks/useBoard'
import MoveBlockedToast from '../components/Board/MoveBlockedToast'
import type { Card, BoardFull, Label, User } from '../types'

vi.mock('../api/cards', () => ({
  // Time per stage (#2905): the Progress section reads the card's stage history on mount.
  getCardStageHistory: vi.fn().mockResolvedValue({ segments: [], blocked_spans: [] }),
  getCardActivities: vi.fn().mockResolvedValue([]),
  // Extension sections (#2212): CardExtensionSections fetches on mount; none registered.
  getCardExtensions: vi.fn().mockResolvedValue({ sections: [] }),
  // Manual block (#1149): CardBlockSection fetches the block history on mount.
  blockCard: vi.fn(),
  unblockCard: vi.fn(),
  getCardBlocks: vi.fn().mockResolvedValue([]),
  // Parent row (#1104): a card whose parent was never read triggers one read.
  getCardParent: vi.fn().mockResolvedValue(null),
  unlinkCardParent: vi.fn(),
  linkCardParent: vi.fn(),
  unlinkCardChild: vi.fn(),
  // #3528: useBoard, mounted by the closed-card move test.
  moveCard: vi.fn(),
  getArchivedCards: vi.fn().mockResolvedValue([]),
  addCardReference: vi.fn(),
  updateCardReference: vi.fn(),
  deleteCardReference: vi.fn(),
  getParentBoards: vi.fn().mockResolvedValue([]),
  deleteCard: vi.fn(),
  archiveCard: vi.fn(),
  getCardComments: vi.fn().mockResolvedValue([]),
  getCardTimeline: vi.fn().mockResolvedValue({ count: 0, next: null, previous: null, results: [] }),
  addCardComment: vi.fn(),
  deleteComment: vi.fn(),
  editComment: vi.fn(),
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
  // Children tab (#2209): read when the card is on a parent-tier board.
  getCardChildren: vi.fn().mockResolvedValue({ count: 2, visible: false, offset: 0, limit: 50, results: [] }),
  getChildBoardOptions: vi.fn().mockResolvedValue({ fixed_board: null, default: null, can_set_default: false, boards: [] }),
  getChildCandidates: vi.fn().mockResolvedValue([]),
}))

vi.mock('../api/boards', () => ({
  createLabel: vi.fn(),
  getBoardFull: vi.fn(),
  getColumns: vi.fn().mockResolvedValue([]),
}))

// The Next action panel (#2893) repeats the first open checklist item's text and
// adds a checkbox for it, by design; these suites address checklist rows by text
// and role, so the panel is stubbed here and covered in nextAction.test.tsx.
vi.mock('../components/Card/NextActionPanel', () => ({ NextActionPanel: (p: { withChildren?: boolean }) => <span data-testid="next-action-probe" data-with-children={String(p.withChildren)} /> }));

vi.mock('../components/Card/ActivityTabPanel', () => ({
  default: ({ focusFirstEntry, excludeGroups }: { focusFirstEntry?: boolean; excludeGroups?: readonly string[] }) => (
    <div data-testid="activity-tab-panel" data-focus-first={String(!!focusFirstEntry)} data-exclude={(excludeGroups ?? []).join(',')}>Activity</div>
  ),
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

// The rich comment editor (#3268) as the plain stand-in the composer tests were written against.
// It reports the ids an upload's Undo removed, and a button stands in for the Image button.
vi.mock('../components/Card/RichCommentEditor', () => ({
  default: ({ value, onChange, placeholder, ariaLabel, onUploadImage, removedIds }: {
    value: string; onChange: (v: string) => void; placeholder?: string; ariaLabel?: string
    onUploadImage?: (file: File) => Promise<unknown>; removedIds?: ReadonlySet<number>
  }) => (
    <>
      <textarea
        data-testid="mention-textarea"
        data-removed={[...(removedIds ?? [])].join(',')}
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
      {onUploadImage && (
        <button type="button" hidden data-testid="mock-inline-upload" onClick={() => { void onUploadImage(new File(['x'], 'shot.png', { type: 'image/png' })) }} />
      )}
    </>
  ),
}))
// What the description's onSave returned, per Save press (#3309).
const descriptionSaves = vi.hoisted(() => [] as unknown[])

vi.mock('../components/Card/RichTextEditor', async () => {
  const { InlineRenameContext } = await import('../components/Card/RichInline')
  const { useContext } = await import('react')
  return {
    default: function MockRichTextEditor({ value, onSave, placeholder, readOnly, showActions, attachments, onUploadImage, onRemoveFiles, removedIds }: {
      value: string; onSave: (v: string) => void; placeholder?: string; readOnly?: boolean; showActions?: boolean
      attachments?: { id: number; title?: string }[]; onUploadImage?: (file: File) => Promise<unknown>; onRemoveFiles?: (atts: never[]) => void; removedIds?: ReadonlySet<number>
    }) {
      const rename = useContext(InlineRenameContext)
      const att = attachments?.[0]
      return (
        <div>
          <textarea
            data-testid="rich-text-editor"
            data-removed={[...(removedIds ?? [])].join(',')}
            defaultValue={value}
            placeholder={placeholder}
            readOnly={readOnly}
            onBlur={(e) => { if (!showActions) onSave(e.target.value); }}
          />
          {onUploadImage && (
            <button type="button" hidden data-testid="mock-desc-upload" onClick={() => { void onUploadImage(new File(['x'], 'shot.png', { type: 'image/png' })) }} />
          )}
          {onRemoveFiles && att && <button type="button" hidden data-testid="mock-desc-remove" onClick={() => onRemoveFiles([att as never])} />}
          {rename && att && (
            <>
              <span data-testid="mock-can-rename">{String(rename.canRename(att as never))}</span>
              <button type="button" hidden data-testid="mock-rename" onClick={() => { void rename.rename(att as never, 'New name') }} />
            </>
          )}
          {showActions && !readOnly && (
            <button
              data-testid="description-save"
              onClick={() => {
                const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="rich-text-editor"]')
                descriptionSaves.push(onSave(ta?.value ?? value))
              }}
            >
              Save
            </button>
          )}
        </div>
      )
    },
  }
})

import { cardDraftBlocks } from '../components/Card/descriptionDraftGuard'
import { updateCard, getCardComments, getCardAttachments, getChecklist, updateChecklistItem, deleteChecklistItem, getCardRelations, addCardComment, addChecklistItem, getCardTimeline, getCardExtensions } from '../api/cards'
import { ToastProvider } from '../contexts/ToastContext'
import { ChangedElsewhereError } from '../utils/fieldSaveFailure'
import { flagsWrapper } from './instanceFlagsWrapper'
import { ToastContext } from '../contexts/useToast'
import { DEMO_LINK_REASON as PASTE_DEMO_LINK_REASON, DEMO_UPLOAD_REASON as PASTE_DEMO_UPLOAD_REASON } from '../constants/demoCopy'
import { REMOVE_UNDO_MS } from '../components/Card/linksAndFilesItems'

/**
 * Links and files (#2890) delays a removal's DELETE for the undo window. Opens
 * the row's menu, picks Remove, then runs the window out on fake timers (real
 * timers again before any waitFor, which polls on them).
 */
async function removeAndCommit(title: string) {
  fireEvent.click(await screen.findByRole('button', { name: `More actions for ${title}` }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
    act(() => { vi.advanceTimersByTime(REMOVE_UNDO_MS) })
  } finally {
    vi.useRealTimers()
  }
}
import { rememberCardDetailTab } from '../components/Card/cardDetailTabMemory'
import { registerDescriptionDraftGuard } from '../components/Card/descriptionDraftGuard'
import { announced } from './confirmAnnouncer'
import { filledAlert, filledAlerts } from "./findAlert";
// #967: the card tab is session memory at module level; start every test on Details.
beforeEach(() => rememberCardDetailTab('details'))

// #3175: these tests exercise what the Card tab's sections hold, so here every section starts open.
// The real default (About only), its persistence and the chip-row trigger are covered in
// cardSectionsCollapse3175.test.tsx.
vi.mock('../hooks/useCardSectionsOpenPref', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useCardSectionsOpenPref')>()
  return {
    ...actual,
    useCardSectionsOpenPref: (userId: number | string | null | undefined) => {
      const key = actual.cardSectionsOpenKey(userId)
      if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(['about', 'progress', 'links', 'connected']))
      return actual.useCardSectionsOpenPref(userId)
    },
  }
})

const mockUpdateCard = updateCard as ReturnType<typeof vi.fn>
const mockGetCardRelations = getCardRelations as ReturnType<typeof vi.fn>
const mockUpdateChecklistItem = updateChecklistItem as ReturnType<typeof vi.fn>
const mockDeleteChecklistItem = deleteChecklistItem as ReturnType<typeof vi.fn>
const mockAddChecklistItem = addChecklistItem as ReturnType<typeof vi.fn>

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

// #1914 (frame 6): Archive is aria-disabled until the three section fetches
// settle; a test that archives waits for that first.
const waitForSheetLoaded = () =>
  waitFor(() => expect(screen.getByRole('button', { name: 'Archive card' })).not.toHaveAttribute('aria-disabled'))

const defaultProps = () => ({
  card: makeCard(),
  board: makeBoard(),
  onClose: vi.fn(),
  onDeleted: vi.fn(),
  onUpdated: vi.fn(),
  onArchived: vi.fn(),
})


/** #3305: an empty checklist is the Add row's Checklist button until pressed; press it if it is there. */
async function revealChecklist() {
  const add = await waitFor(() => within(screen.getByTestId('card-add-row')).getByRole('button', { name: 'Checklist' })).catch(() => null)
  if (add) fireEvent.click(add)
}

describe('CardDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_boardId: number, _cardId: number, patch: Record<string, unknown>) =>
      Promise.resolve({ ...makeCard(), ...patch })
    )
  })

  it('renders card title in header', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByDisplayValue('Test Card')).toBeInTheDocument()
  })

  it('scopes the sheet root so board single-key shortcuts skip it (#2767)', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByRole('dialog').closest('[data-shortcut-scope="card-sheet"]')).not.toBeNull()
  })

  // Without the root's DOM attribute only the capture handler can identify the key, which is
  // the position of any layer the sheet portals to <body>.
  it('marks a key that the DOM attribute cannot see, as from a portaled layer (#2710)', () => {
    render(<CardDetail {...defaultProps()} />)
    const dialog = screen.getByRole('dialog')
    dialog.closest('[data-shortcut-scope="card-sheet"]')!.removeAttribute('data-shortcut-scope')
    let marked = false
    const listener = (e: KeyboardEvent) => { marked = isCardSheetKey(e) }
    document.addEventListener('keydown', listener)
    fireEvent.keyDown(dialog, { key: 'e' })
    document.removeEventListener('keydown', listener)
    expect(marked).toBe(true)
  })

  it('uses role="dialog" with proper ARIA attributes', () => {
    render(<CardDetail {...defaultProps()} />)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    // Named from the card's own title, not the title input's aria-label (#2468).
    expect(dialog).toHaveAccessibleName(defaultProps().card.title)
    expect(dialog).toHaveAttribute('tabindex', '-1')
  })

  it('labels the dialog with the card title input', () => {
    render(<CardDetail {...defaultProps()} />)
    const titleInput = screen.getByDisplayValue('Test Card')
    expect(titleInput).toHaveAttribute('id', 'card-detail-title')
  })

  it('hides the decorative "›" between swimlane and column from assistive tech (#2012)', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByText('›')).toHaveAttribute('aria-hidden', 'true')
  })

  it('renders swimlane and column names', () => {
    render(<CardDetail {...defaultProps()} />)
    // Swimlane and column names are in the same <p> split by a span
    // The column also appears in the key-facts row (#1916), so scope to the breadcrumb buttons.
    expect(screen.getByTitle('Customer A')).toBeInTheDocument()
    expect(screen.getByTitle('To Do')).toBeInTheDocument()
  })

  it('renders close button', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByTitle('Close')).toBeInTheDocument()
  })

  it('calls onClose when close button clicked', async () => {
    const props = defaultProps()
    render(<CardDetail {...props} />)
    await userEvent.setup().click(screen.getByTitle('Close'))
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('Escape key calls onClose', () => {
    const props = defaultProps()
    render(<CardDetail {...props} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  // #1914: there is no click-target backdrop any more. A click outside the
  // sheet closes it through the document-level click-catcher.
  it('clicking outside the sheet calls onClose', async () => {
    const props = defaultProps()
    render(<CardDetail {...props} />)
    await userEvent.setup().click(document.body)
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('renders the Card and Comments and history tabs (#2905)', () => {
    render(<CardDetail {...defaultProps()} />)
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['Card', 'Comments and history'])
    expect(screen.getByRole('tablist', { name: 'Card sections' })).toBeInTheDocument()
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', tabs[0].id)
  })

  it('Comments and history shows the comment thread, then the history timeline without comments, then the composer (#2905)', async () => {
    render(<CardDetail {...defaultProps()} />)
    await userEvent.setup().click(screen.getByRole('tab', { name: /^Comments and history/ }))
    const panel = screen.getByTestId('activity-tab-panel')
    // The thread lists comments, so the timeline leaves the comment group out (no row twice).
    expect(panel).toHaveAttribute('data-exclude', 'comment')
    expect(screen.getByRole('heading', { name: 'History' })).toBeInTheDocument()
    const composer = screen.getByTestId('mention-textarea')
    expect(panel.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  describe('tabs (#967)', () => {
    const timeline = () => getCardTimeline as ReturnType<typeof vi.fn>
    const COUNTS = { move: 2, gate: 0, comment: 1, field: 1, checklist: 0, attachment: 0, system: 0 }
    const movedEntry = {
      id: 7, kind: 'move', ts: new Date(Date.now() - 2 * 3600_000).toISOString(),
      actor: { id: 2, username: 'jordan', display_name: 'Jordan', avatar_url: '' },
      event_type: 'move', imported_from_username: null,
      data: { id: 7, from_column: 10, from_column_name: 'Doing', to_column: 11, to_column_name: 'Review' },
    }

    it('switches tab when a new tabRequest arrives for the open card (#967)', () => {
      const props = defaultProps()
      const { rerender } = render(<CardDetail {...props} />)
      expect(screen.getByRole('tab', { name: 'Card' })).toHaveAttribute('aria-selected', 'true')
      rerender(<CardDetail {...props} tabRequest={{ tab: 'comments', n: 1 }} />)
      expect(screen.getByRole('tab', { name: /^Comments and history/ })).toHaveAttribute('aria-selected', 'true')
      fireEvent.click(screen.getByRole('tab', { name: 'Card' }))
      rerender(<CardDetail {...props} tabRequest={{ tab: 'details', n: 2 }} />)
      expect(screen.getByRole('tab', { name: 'Card' })).toHaveAttribute('aria-selected', 'true')
    })

    it('shows the Children tab, with its count, only on a parent-tier board (#2209)', async () => {
      const { rerender } = render(<CardDetail {...defaultProps()} />)
      expect(screen.queryByRole('tab', { name: /^Children/ })).not.toBeInTheDocument()
      rerender(<CardDetail {...defaultProps()} board={makeBoard({ cards_can_have_children: true })} />)
      expect(await screen.findByRole('tab', { name: 'Children, 2' })).toBeInTheDocument()
      const names = screen.getAllByRole('tab').map((t) => t.textContent)
      expect(names[0]).toBe('Card')
      expect(names[1]).toMatch(/^Children/)
    })

    it('draws the Parent chip only for a card with children, named by the board (#2455)', () => {
      const rollup = { visible: true as const, total: 3, done: 1, doing: 1, todo: 1, blocked: 0, last_moved_at: null }
      const withKids = makeCard({ children_rollup: rollup })
      const { rerender } = render(<CardDetail {...defaultProps()} card={withKids} board={makeBoard({ cards_can_have_children: true })} />)
      expect(screen.getByRole('button', { name: /^Parent\s*,?\s*3 children$/ })).toBe(screen.getByTestId('card-detail-parent-chip'))
      rerender(<CardDetail {...defaultProps()} card={withKids} board={makeBoard({ cards_can_have_children: true, parent_name_singular: 'Epic' })} />)
      expect(screen.getByRole('button', { name: /^Epic\s*,?\s*3 children$/ })).toBe(screen.getByTestId('card-detail-parent-chip'))
      rerender(<CardDetail {...defaultProps()} card={makeCard({ children_rollup: { ...rollup, total: 1 } })} board={makeBoard({ cards_can_have_children: true })} />)
      expect(screen.getByRole('button', { name: /^Parent\s*,?\s*1 child$/ })).toBe(screen.getByTestId('card-detail-parent-chip'))
      // No children, a plain board, or the zero-child rollup: no chip.
      rerender(<CardDetail {...defaultProps()} card={makeCard({ children_rollup: { ...rollup, total: 0 } })} board={makeBoard({ cards_can_have_children: true })} />)
      expect(screen.queryByTestId('card-detail-parent-chip')).not.toBeInTheDocument()
      rerender(<CardDetail {...defaultProps()} card={makeCard({})} board={makeBoard({ cards_can_have_children: false })} />)
      expect(screen.queryByTestId('card-detail-parent-chip')).not.toBeInTheDocument()
      // #2446: a leftover parent on a board whose switch was turned off keeps its chip and Children tab.
      rerender(<CardDetail {...defaultProps()} card={withKids} board={makeBoard({ cards_can_have_children: false })} />)
      expect(screen.getByTestId('card-detail-parent-chip')).toBeInTheDocument()
      expect(screen.getByRole('tab', { name: /Children/ })).toBeInTheDocument()
    })

    it('a card that already has children keeps the full with-children rule on a board with the switch off (#3287)', () => {
      const rollup = { visible: true as const, total: 2, done: 0, doing: 1, todo: 1, blocked: 0, last_moved_at: null }
      render(<CardDetail {...defaultProps()} card={makeCard({ children_rollup: rollup })} board={makeBoard({ cards_can_have_children: false })} />)
      expect(screen.getByTestId('next-action-probe')).toHaveAttribute('data-with-children', 'true')
    })

    it('the Parent chip opens the Children tab (#2455)', async () => {
      const card = makeCard({ children_rollup: { visible: true, total: 2, done: 0, doing: 0, todo: 2, blocked: 0, last_moved_at: null } })
      render(<CardDetail {...defaultProps()} card={card} board={makeBoard({ cards_can_have_children: true })} />)
      fireEvent.click(screen.getByTestId('card-detail-parent-chip'))
      expect(await screen.findByRole('tab', { name: /^Children/ })).toHaveAttribute('aria-selected', 'true')
      rememberCardDetailTab('details')
    })

    it('the Parent chip waits for Discard while the description holds a changed draft (#3128)', async () => {
      const card = makeCard({ children_rollup: { visible: true, total: 2, done: 0, doing: 0, todo: 2, blocked: 0, last_moved_at: null } })
      render(<CardDetail {...defaultProps()} card={card} board={makeBoard({ cards_can_have_children: true })} />)
      let proceed: (() => void) | null = null
      let discarded = false
      const unregister = registerDescriptionDraftGuard((p) => { if (discarded) return false; proceed = p; return true }, () => true)
      try {
        fireEvent.click(screen.getByTestId('card-detail-parent-chip'))
        expect(proceed).not.toBeNull()
        expect(screen.getByRole('tab', { name: 'Card' })).toHaveAttribute('aria-selected', 'true')
        act(() => { discarded = true; proceed!() })
        expect(await screen.findByRole('tab', { name: /^Children/ })).toHaveAttribute('aria-selected', 'true')
      } finally {
        unregister()
        rememberCardDetailTab('details')
      }
    })

    it('keeps an unsent comment across a remount, and drops it once posted (#3135)', async () => {
      sessionStorage.clear()
      const openComments = () => fireEvent.click(screen.getByRole('tab', { name: /^Comments/ }))
      const box = () => screen.getByTestId('mention-textarea')
      const first = render(<CardDetail {...defaultProps()} />)
      openComments()
      fireEvent.change(box(), { target: { value: 'half a thought' } })
      first.unmount()

      // Another card starts empty.
      const other = render(<CardDetail {...defaultProps()} card={makeCard({ id: 4242 })} />)
      openComments()
      expect(box()).toHaveValue('')
      other.unmount()

      ;(addCardComment as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ id: 9, body: 'half a thought', author: fakeUser, created_at: '2026-01-01', updated_at: '2026-01-01' })
      const again = render(<CardDetail {...defaultProps()} />)
      openComments()
      expect(box()).toHaveValue('half a thought')
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
      await waitFor(() => expect(box()).toHaveValue(''))
      again.unmount()
      expect(sessionStorage.length).toBe(0)
      rememberCardDetailTab('details')
    })

    it('drops the kept comment when the post lands after the card closed (#3135)', async () => {
      sessionStorage.clear()
      let resolve!: (c: unknown) => void
      ;(addCardComment as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((r) => { resolve = r }))
      const view = render(<CardDetail {...defaultProps()} />)
      fireEvent.click(screen.getByRole('tab', { name: /^Comments/ }))
      const box = screen.getByTestId('mention-textarea')
      fireEvent.change(box, { target: { value: 'sent' } })
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
      view.unmount()
      expect(sessionStorage.length).toBe(1)
      // Reopened before the answer: the same text is not sent twice, and the box empties when it lands.
      ;(addCardComment as ReturnType<typeof vi.fn>).mockClear()
      render(<CardDetail {...defaultProps()} />)
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
      expect(addCardComment).not.toHaveBeenCalled()
      await act(async () => resolve({ id: 9, body: 'sent', author: fakeUser, created_at: '2026-01-01', updated_at: '2026-01-01' }))
      expect(screen.getByTestId('mention-textarea')).toHaveValue('')
      expect(sessionStorage.length).toBe(0)
      rememberCardDetailTab('details')
    })

    it('keeps text typed while a post is in flight (#3135)', async () => {
      sessionStorage.clear()
      let resolve!: (c: unknown) => void
      ;(addCardComment as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((r) => { resolve = r }))
      render(<CardDetail {...defaultProps()} />)
      fireEvent.click(screen.getByRole('tab', { name: /^Comments/ }))
      const box = screen.getByTestId('mention-textarea')
      fireEvent.change(box, { target: { value: 'sent' } })
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
      fireEvent.change(box, { target: { value: 'sent and more' } })
      await act(async () => resolve({ id: 9, body: 'sent', author: fakeUser, created_at: '2026-01-01', updated_at: '2026-01-01' }))
      expect(box).toHaveValue('sent and more')
      expect(Object.values({ ...sessionStorage })).toEqual(['sent and more'])
      sessionStorage.clear()
      rememberCardDetailTab('details')
    })

    it('opens Card when a remembered Children tab has no tab on this board (#2209)', () => {
      rememberCardDetailTab('children')
      render(<CardDetail {...defaultProps()} />)
      expect(screen.getByRole('tab', { name: 'Card' })).toHaveAttribute('aria-selected', 'true')
      rememberCardDetailTab('details')
    })

    it('pads the home indicator once, in the footer pinned under the comment composer (#967, #3539)', () => {
      render(<CardDetail {...defaultProps()} />)
      fireEvent.click(screen.getByRole('tab', { name: /^Comments/ }))
      const composer = document.querySelector('.sticky.border-t') as HTMLElement
      expect(composer.className).not.toContain('safe-area-inset-bottom')
      expect(screen.getByTestId('card-sheet-footer').className).toContain('max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]')
    })

    it('keeps the home-indicator padding in the composer when no footer is pinned under it (#3539)', () => {
      const props = defaultProps()
      render(<CardDetail {...props} board={{ ...props.board, current_user_role: 'collaborator' as const }} />)
      fireEvent.click(screen.getByRole('tab', { name: /^Comments/ }))
      expect(screen.queryByTestId('card-sheet-footer')).not.toBeInTheDocument()
      const composer = document.querySelector('.sticky.border-t') as HTMLElement
      expect(composer.className).toContain('max-sm:pb-[calc(1rem+env(safe-area-inset-bottom))]')
    })

    it('roves focus and selection with Left/Right/Home/End, wrapping at the ends', async () => {
      render(<CardDetail {...defaultProps()} />)
      const tab = (name: RegExp) => screen.getByRole('tab', { name })
      const CARD = /^Card$/
      const ACTIVITY = /^Comments and history/
      expect(tab(CARD)).toHaveAttribute('tabindex', '0')
      expect(tab(ACTIVITY)).toHaveAttribute('tabindex', '-1')
      tab(CARD).focus()
      fireEvent.keyDown(tab(CARD), { key: 'ArrowRight' })
      expect(tab(ACTIVITY)).toHaveFocus()
      expect(tab(ACTIVITY)).toHaveAttribute('aria-selected', 'true')
      expect(tab(ACTIVITY)).toHaveAttribute('tabindex', '0')
      fireEvent.keyDown(tab(ACTIVITY), { key: 'ArrowRight' })
      expect(tab(CARD)).toHaveFocus()
      fireEvent.keyDown(tab(CARD), { key: 'ArrowLeft' })
      expect(tab(ACTIVITY)).toHaveAttribute('aria-selected', 'true')
      fireEvent.keyDown(tab(ACTIVITY), { key: 'Home' })
      expect(tab(CARD)).toHaveAttribute('aria-selected', 'true')
      fireEvent.keyDown(tab(CARD), { key: 'End' })
      expect(tab(ACTIVITY)).toHaveFocus()
      fireEvent.keyDown(tab(ACTIVITY), { key: 'Home' })
      fireEvent.keyDown(tab(CARD), { key: 'a' })
      expect(tab(CARD)).toHaveAttribute('aria-selected', 'true')
    })

    it('fetches the first History page with counts on open; Comments and history shows the sum, comments from the thread (#2905)', async () => {
      timeline().mockResolvedValue({ count: 4, next: null, previous: null, results: [movedEntry], counts: COUNTS })
      ;(getCardComments as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { id: 1, author: fakeUser, body: 'a', created_at: new Date().toISOString(), updated_at: '' },
        { id: 2, author: fakeUser, body: 'b', created_at: new Date().toISOString(), updated_at: '' },
      ])
      render(<CardDetail {...defaultProps()} />)
      expect(screen.queryByTestId('card-tab-count-comments')).not.toBeInTheDocument()
      // Timeline total 4 with 1 comment, the thread has 2: 4 - 1 + 2.
      await waitFor(() => expect(screen.getByTestId('card-tab-count-comments')).toHaveTextContent('5'))
      expect(screen.getByRole('tab', { name: 'Comments and history, 5' })).toBeInTheDocument()
      expect(timeline()).toHaveBeenCalledWith(1, 1, { limit: 50, offset: 0, include_counts: true }, expect.any(AbortSignal))
      expect(screen.queryByTestId('card-tab-count-details')).not.toBeInTheDocument()
    })

    it('leaves the History count unknown when the fetch fails or has no counts', async () => {
      timeline().mockResolvedValue({ count: 4, next: null, previous: null, results: [] })
      render(<CardDetail {...defaultProps()} />)
      await waitFor(() => expect(timeline()).toHaveBeenCalled())
      expect(screen.getByRole('tab', { name: 'Comments and history' })).toBeInTheDocument()
    })

    it('ends Card with a Last activity line that selects Comments and history and asks it to focus the newest entry', async () => {
      timeline().mockResolvedValue({ count: 4, next: null, previous: null, results: [movedEntry], counts: COUNTS })
      render(<CardDetail {...defaultProps()} />)
      const line = await screen.findByTestId('card-last-activity')
      expect(line).toHaveTextContent('Last activity: Jordan moved to Review · 2h ago')
      expect(line).toHaveAccessibleName(/Go to Comments and history$/)
      await userEvent.setup().click(line)
      expect(screen.getByRole('tab', { name: /^Comments and history/ })).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByTestId('activity-tab-panel')).toHaveAttribute('data-focus-first', 'true')
    })

    it('Last activity names a person field value (#1392)', async () => {
      timeline().mockResolvedValue({ count: 1, next: null, previous: null, counts: COUNTS, results: [{
        ...movedEntry, kind: 'activity', event_type: 'custom_field_changed',
        data: { item_text: 'AE', from_value: '', to_value: '3', value_type: 'person' },
      }] })
      const people = buildPeople([{ id: 3, role: 'member', joined_at: '', user: { id: 3, username: 'p', display_name: 'Priya Shah' } } as unknown as EffectiveBoardMember])
      render(<PeopleContext.Provider value={people}><CardDetail {...defaultProps()} /></PeopleContext.Provider>)
      expect(await screen.findByTestId('card-last-activity')).toHaveTextContent('AE: (none) → Priya Shah')
    })

    it('Last activity focuses the newest comment in the thread when the newest activity is a comment (#2905)', async () => {
      const at = new Date(Date.now() - 3600_000).toISOString()
      timeline().mockResolvedValue({ count: 1, next: null, previous: null, counts: COUNTS, results: [{
        id: 9, kind: 'activity', ts: at, actor: { id: 2, username: 'jordan', display_name: 'Jordan', avatar_url: '' },
        event_type: 'comment_added', imported_from_username: null, data: { body: 'hello' },
      }] })
      ;(getCardComments as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { id: 11, author: fakeUser, body: 'old', created_at: '2026-01-01T00:00:00Z', updated_at: '' },
        { id: 12, author: fakeUser, body: 'new', created_at: at, updated_at: '' },
      ])
      render(<CardDetail {...defaultProps()} />)
      await userEvent.setup().click(await screen.findByTestId('card-last-activity'))
      await waitFor(() => expect(document.querySelector('[data-comment-id="12"]')).toHaveFocus())
      expect(screen.getByTestId('activity-tab-panel')).toHaveAttribute('data-focus-first', 'false')
    })

    it('shows no Last activity line when the card has no history', async () => {
      timeline().mockResolvedValue({ count: 0, next: null, previous: null, results: [], counts: { ...COUNTS, move: 0, comment: 0, field: 0 } })
      render(<CardDetail {...defaultProps()} />)
      await waitFor(() => expect(screen.getByTestId('card-tab-count-comments')).toHaveTextContent('0'))
      expect(screen.queryByTestId('card-last-activity')).not.toBeInTheDocument()
    })

    it('aborts the in-flight History fetch when the sheet unmounts (swap or close)', () => {
      timeline().mockReturnValueOnce(new Promise(() => {}))
      const { unmount } = render(<CardDetail {...defaultProps()} />)
      const signal = timeline().mock.calls[0][3] as AbortSignal
      expect(signal.aborted).toBe(false)
      unmount()
      expect(signal.aborted).toBe(true)
    })

    it('does not draw the bottom fade over the pinned comment composer', async () => {
      rememberCardDetailTab('comments')
      render(<CardDetail {...defaultProps()} />)
      const body = screen.getByRole('tabpanel')
      Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 1000 })
      Object.defineProperty(body, 'clientHeight', { configurable: true, value: 300 })
      fireEvent.scroll(body)
      expect(screen.queryByTestId('card-body-shadow-bottom')).not.toBeInTheDocument()
      await userEvent.setup().click(screen.getByRole('tab', { name: 'Card' }))
      fireEvent.scroll(screen.getByRole('tabpanel'))
      expect(screen.getByTestId('card-body-shadow-bottom')).toBeInTheDocument()
    })

    it('opens on the tab chosen last, across remounts (session memory)', async () => {
      const { unmount } = render(<CardDetail {...defaultProps()} />)
      await userEvent.setup().click(screen.getByRole('tab', { name: /^Comments and history/ }))
      unmount()
      render(<CardDetail {...defaultProps()} card={makeCard({ id: 2 })} />)
      expect(screen.getByRole('tab', { name: /^Comments and history/ })).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByTestId('activity-tab-panel')).toBeInTheDocument()
    })

    it('Comments shows an empty state, and posting re-fetches History for its count', async () => {
      rememberCardDetailTab('comments')
      ;(addCardComment as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 5, author: fakeUser, body: 'hi', created_at: new Date().toISOString(), updated_at: '' })
      render(<CardDetail {...defaultProps()} />)
      expect(await screen.findByText('No comments yet.')).toBeInTheDocument()
      await waitFor(() => expect(timeline()).toHaveBeenCalledTimes(1))
      fireEvent.change(screen.getByTestId('mention-textarea'), { target: { value: 'hi' } })
      await userEvent.setup().click(screen.getByRole('button', { name: 'Comment' }))
      await waitFor(() => expect(timeline()).toHaveBeenCalledTimes(2))
      expect(screen.queryByText('No comments yet.')).not.toBeInTheDocument()
    })
  })

  describe('Previous / Next card (#2905)', () => {
    const opened = () => {
      const spy = vi.fn()
      window.addEventListener('visiban:open-card', spy)
      return { spy, ids: () => spy.mock.calls.map(([e]) => (e as CustomEvent<{ cardId: number }>).detail.cardId), off: () => window.removeEventListener('visiban:open-card', spy) }
    }

    it('Previous and Next open the neighbors through visiban:open-card; an end is aria-disabled with its reason', async () => {
      const ev = opened()
      render(<CardDetail {...defaultProps()} adjacentCardIds={{ previous: null, next: 8 }} />)
      const prev = screen.getByRole('button', { name: 'Previous card, this is the first card' })
      expect(prev).toHaveAttribute('aria-disabled', 'true')
      expect(prev).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp')
      await userEvent.setup().click(prev)
      expect(ev.spy).not.toHaveBeenCalled()
      const next = screen.getByRole('button', { name: 'Next card' })
      expect(next).not.toHaveAttribute('aria-disabled')
      expect(next).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowDown')
      await userEvent.setup().click(next)
      expect(ev.ids()).toEqual([8])
      ev.off()
    })

    it('Alt+↑ / Alt+↓ step from anywhere in the sheet, but never from a text field or with another modifier', () => {
      const ev = opened()
      render(<CardDetail {...defaultProps()} adjacentCardIds={{ previous: 3, next: 8 }} />)
      const dialog = screen.getByTestId('card-detail-dialog')
      fireEvent.keyDown(dialog, { key: 'ArrowDown', altKey: true })
      fireEvent.keyDown(dialog, { key: 'ArrowUp', altKey: true })
      expect(ev.ids()).toEqual([8, 3])
      fireEvent.keyDown(dialog, { key: 'ArrowDown' })
      fireEvent.keyDown(dialog, { key: 'ArrowDown', altKey: true, shiftKey: true })
      fireEvent.keyDown(dialog, { key: 'ArrowDown', altKey: true, metaKey: true })
      fireEvent.keyDown(dialog, { key: 'ArrowLeft', altKey: true })
      fireEvent.keyDown(screen.getByLabelText('Card title'), { key: 'ArrowDown', altKey: true })
      const listbox = document.createElement('div')
      listbox.setAttribute('role', 'listbox')
      listbox.tabIndex = 0
      dialog.appendChild(listbox)
      fireEvent.keyDown(listbox, { key: 'ArrowDown', altKey: true })
      expect(ev.ids()).toEqual([8, 3])
      ev.off()
    })

    it('ignores Alt+↑ / Alt+↓ from a dialog opened inside the sheet, such as the Delete confirmation (#2905)', async () => {
      const ev = opened()
      render(<CardDetail {...defaultProps()} adjacentCardIds={{ previous: 3, next: 8 }} />)
      await userEvent.setup().click(screen.getByRole('button', { name: /delete/i }))
      const confirm = screen.getAllByRole('dialog').find((d) => d !== screen.getByTestId('card-detail-dialog'))!
      expect(confirm).toBeTruthy()
      fireEvent.keyDown(confirm, { key: 'ArrowDown', altKey: true })
      expect(ev.spy).not.toHaveBeenCalled()
      // Negative control: the sheet's own panel still steps.
      fireEvent.keyDown(screen.getByTestId('card-detail-dialog'), { key: 'ArrowDown', altKey: true })
      expect(ev.ids()).toEqual([8])
      ev.off()
    })

    it('puts focus back on the Previous / Next button that stepped, and on Close for any other open (#2905)', () => {
      const { unmount } = render(<CardDetail {...defaultProps()} adjacentCardIds={{ previous: 3, next: 8 }} stepFocus="next" />)
      expect(screen.getByTestId('card-sheet-next')).toHaveFocus()
      unmount()
      render(<CardDetail {...defaultProps()} adjacentCardIds={{ previous: 3, next: 8 }} />)
      expect(screen.getByTestId('card-sheet-next')).not.toHaveFocus()
    })

    it('without adjacentCardIds there are no step buttons and the keys do nothing', () => {
      const ev = opened()
      render(<CardDetail {...defaultProps()} />)
      expect(screen.queryByTestId('card-sheet-previous')).not.toBeInTheDocument()
      fireEvent.keyDown(screen.getByTestId('card-detail-dialog'), { key: 'ArrowDown', altKey: true })
      expect(ev.spy).not.toHaveBeenCalled()
      ev.off()
    })
  })

  it('renders the rich text editor for description', () => {
    render(<CardDetail {...defaultProps()} />)
    const editor = screen.getByTestId('rich-text-editor')
    expect(editor).toBeInTheDocument()
    expect(editor).toHaveValue('A test card')
  })

  it('saves description when Save button is clicked', async () => {
    mockUpdateCard.mockResolvedValue(makeCard({ description: 'A test card updated' }))
    render(<CardDetail {...defaultProps()} />)
    const editor = screen.getByTestId('rich-text-editor')
    await userEvent.setup().clear(editor)
    await userEvent.setup().type(editor, 'A test card updated')
    await userEvent.setup().click(screen.getByTestId('description-save'))
    await waitFor(() => {
      expect(mockUpdateCard).toHaveBeenCalledWith(1, 1, { description: 'A test card updated' })
    })
  })

  // #3309: the editor removes "Remove file" images only when this promise resolves.
  it('the description save hands the editor a promise that rejects when the save fails', async () => {
    mockUpdateCard.mockRejectedValueOnce(new Error('no'))
    render(<CardDetail {...defaultProps()} />)
    descriptionSaves.length = 0
    await userEvent.setup().click(screen.getByTestId('description-save'))
    await expect(descriptionSaves[0] as Promise<unknown>).rejects.toThrow('no')
  })

  it('renders assignee select with board members', async () => {
    render(<CardDetail {...defaultProps()} />)
    // Trigger shows 'Unassigned' when no assignee is set
    expect(screen.getByRole('combobox')).toBeInTheDocument()
    expect(screen.getByText('Unassigned')).toBeInTheDocument()
    // Open the dropdown to see member options
    await userEvent.setup().click(screen.getByRole('combobox'))
    expect(screen.getByText('Jane Doe')).toBeInTheDocument()
  })

  it('shows an assignee who is not in the member list by name (#1714)', async () => {
    const outsider = { id: 42, username: 'auditor', display_name: 'Audit Reader', avatar_url: '' }
    render(<CardDetail {...defaultProps()} card={makeCard({ assignee: outsider })} />)
    // The trigger names the assignee rather than showing the raw id.
    expect(screen.getByRole('combobox')).toHaveTextContent('Audit Reader')
    expect(screen.queryByText('42')).toBeNull()
    await userEvent.setup().click(screen.getByRole('combobox'))
    expect(screen.getByRole('option', { name: 'Audit Reader' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Jane Doe' })).toBeInTheDocument()
  })

  it('offers no deactivated member, and still shows one who is assigned', async () => {
    const gus = { id: 43, username: 'gus', display_name: 'Gus Gone', avatar_url: '' }
    const board = makeBoard({
      members: [
        { id: 1, user: fakeUser, role: 'admin', is_moderator: false, is_active: true, joined_at: '' },
        { id: 2, user: gus, role: 'member', is_moderator: false, is_active: false, joined_at: '' },
      ],
    })
    const user = userEvent.setup()
    const { unmount } = render(<CardDetail {...defaultProps()} board={board} />)
    await user.click(screen.getByRole('combobox'))
    expect(screen.getByRole('option', { name: 'Jane Doe' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Gus Gone' })).toBeNull()
    unmount()

    render(<CardDetail {...defaultProps()} board={board} card={makeCard({ assignee: gus })} />)
    expect(screen.getByRole('combobox')).toHaveTextContent('Gus Gone')
    await user.click(screen.getByRole('combobox'))
    expect(screen.getAllByRole('option', { name: 'Gus Gone' })).toHaveLength(1)
  })

  it('does not list a member assignee twice', async () => {
    render(<CardDetail {...defaultProps()} card={makeCard({ assignee: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' } })} />)
    await userEvent.setup().click(screen.getByRole('combobox'))
    expect(screen.getAllByRole('option', { name: 'Jane Doe' })).toHaveLength(1)
  })

  it('renders priority buttons', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByText('Low')).toBeInTheDocument()
    expect(screen.getByText('Medium')).toBeInTheDocument()
    expect(screen.getByText('High')).toBeInTheDocument()
    expect(screen.getByText('Urgent')).toBeInTheDocument()
  })

  it('clicking priority button saves', async () => {
    render(<CardDetail {...defaultProps()} />)
    await userEvent.setup().click(screen.getByText('High'))
    await waitFor(() => {
      expect(mockUpdateCard).toHaveBeenCalledWith(1, 1, { priority: 'high' })
    })
  })

  it('the selected priority chip takes the readable text color, dark on orange (#2466)', () => {
    render(<CardDetail {...defaultProps()} card={makeCard({ priority: 'medium' })} />)
    const chip = screen.getByRole('button', { name: 'Medium' })
    expect(readableTextOn(PRIORITY_COLORS.medium)).not.toBe('#FFFFFF')
    expect(chip).toHaveStyle({ color: readableTextOn(PRIORITY_COLORS.medium) })
  })

  it('priority buttons are keyboard reachable and have accessible text labels', () => {
    render(<CardDetail {...defaultProps()} />)
    // Each priority button must be reachable by role and accessible name
    // (per CLAUDE.md radio-group convention, interactive priority controls must
    // have sr-only labels or visible text so screen readers can identify them)
    const lowBtn = screen.getByRole('button', { name: 'Low' })
    const highBtn = screen.getByRole('button', { name: 'High' })
    expect(lowBtn).toBeInTheDocument()
    expect(highBtn).toBeInTheDocument()
    // Buttons must not be disabled — all priorities are always selectable
    expect(lowBtn).not.toBeDisabled()
    expect(highBtn).not.toBeDisabled()
  })

  it('marks an active label with a check, aria-pressed and a legible chip, not a fill change (#2094)', () => {
    const on = { id: 100, uid: 'lbluid000001', name: 'Bug', color: '#FFFFFF' }
    const off = { id: 101, uid: 'lbluid000002', name: 'Keep', color: '#000000' }
    render(<CardDetail {...defaultProps()} board={makeBoard({ labels: [on, off] })} card={makeCard({ labels: [on] })} />)
    const active = screen.getByRole('button', { name: /Bug/ })
    const idle = screen.getByRole('button', { name: /Keep/ })
    expect(active).toHaveAttribute('aria-pressed', 'true')
    expect(active.querySelector('[data-status-icon="check"]')).not.toBeNull()
    expect(idle).toHaveAttribute('aria-pressed', 'false')
    expect(idle.textContent).toBe('Keep')
    expect(idle.querySelector('[data-status-icon]')).toBeNull()
    expect(active.className).toContain('cf-choice-badge')
    expect(active.style.getPropertyValue('--cf-fg-light')).toMatch(/^#[0-9A-F]{6}$/)
  })

  // jsdom has no layout, so this pins the classes that carry the geometry: idle px-[1.125rem]
  // equals active px-2.5 (0.625rem) plus half of w-3 + gap-1 (1rem) on each side.
  it('centers a label name when idle and the check plus name when active, at one width (#2618)', () => {
    const on = { id: 100, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }
    const off = { id: 101, uid: 'lbluid000002', name: 'Keep', color: '#22C55E' }
    render(<CardDetail {...defaultProps()} board={makeBoard({ labels: [on, off] })} card={makeCard({ labels: [on] })} />)
    const active = screen.getByRole('button', { name: 'Bug' })
    const idle = screen.getByRole('button', { name: 'Keep' })

    // Idle: nothing but the name (in its own wrapping element, #2883) takes flow space, and the padding is symmetric.
    expect(idle.children).toHaveLength(1)
    expect(idle.firstElementChild).toHaveTextContent('Keep')
    expect(idle).toHaveClass('px-[1.125rem]')
    expect(idle).not.toHaveClass('px-2.5')

    // Active: a fixed-width, decorative check in the room the idle padding held.
    expect(active).toHaveClass('px-2.5', 'gap-1')
    expect(active).not.toHaveClass('px-[1.125rem]')
    expect(active.children).toHaveLength(2)
    expect(active.firstElementChild).toHaveClass('w-3', 'shrink-0')
    expect(active.firstElementChild).toHaveAttribute('aria-hidden', 'true')
  })

  it('drops a label from an open detail when it is deleted, keeping other edits (#1888)', async () => {
    const bug = { id: 100, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }
    const keep = { id: 101, uid: 'lbluid000002', name: 'Keep', color: '#22C55E' }
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} board={makeBoard({ labels: [bug, keep] })} card={makeCard({ labels: [bug, keep] })} />)
    expect(screen.getByText('Bug')).toBeInTheDocument()
    fireEvent.change(screen.getByDisplayValue('Test Card'), { target: { value: 'Edited title' } })

    // label.deleted: board.labels and the live card lose the label, version unchanged
    rerender(<CardDetail {...props} board={makeBoard({ labels: [keep] })} card={makeCard({ labels: [keep] })} />)
    await waitFor(() => expect(screen.queryByText('Bug')).not.toBeInTheDocument())
    expect(screen.getByDisplayValue('Edited title')).toBeInTheDocument()

    // toggling the remaining label must not send the deleted id
    await userEvent.click(screen.getByText('Keep'))
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
    const patch = mockUpdateCard.mock.calls[0][2] as { label_ids: number[] }
    expect(patch.label_ids).toEqual([])
  })

  describe('stale-label guards (#1888)', () => {
    const bug = { id: 100, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }
    const keep = { id: 101, uid: 'lbluid000002', name: 'Keep', color: '#22C55E' }
    const fresh = { id: 102, uid: 'lbluid000003', name: 'Fresh', color: '#3B82F6' }

    it('keeps a label that is on the live card but not yet in board.labels (just created)', async () => {
      const props = defaultProps()
      const { rerender } = render(<CardDetail {...props} board={makeBoard({ labels: [keep] })} card={makeCard({ labels: [keep, fresh] })} />)
      rerender(<CardDetail {...props} board={makeBoard({ labels: [keep] })} card={makeCard({ labels: [keep, fresh] })} />)
      await userEvent.click(screen.getByText('Keep'))
      await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
      expect((mockUpdateCard.mock.calls[0][2] as { label_ids: number[] }).label_ids).toEqual([102])
    })

    it('keeps a label that left the live card but still exists on the board (only gone-from-both is dropped)', async () => {
      const props = defaultProps()
      const board = makeBoard({ labels: [bug, keep] })
      const { rerender } = render(<CardDetail {...props} board={board} card={makeCard({ labels: [bug, keep] })} />)
      rerender(<CardDetail {...props} board={board} card={makeCard({ labels: [keep] })} />)
      await userEvent.click(screen.getByText('Bug'))
      await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
      // local copy still held Bug (version did not change), so the click removed it
      expect((mockUpdateCard.mock.calls[0][2] as { label_ids: number[] }).label_ids).toEqual([101])
    })

    it('a save response carrying a label deleted mid-flight does not bring it back', async () => {
      const props = defaultProps()
      mockUpdateCard.mockResolvedValue({ ...makeCard(), priority: 'high', version: 2, labels: [bug, keep] })
      render(<CardDetail {...props} board={makeBoard({ labels: [keep] })} card={makeCard({ labels: [keep] })} />)
      await userEvent.click(screen.getByRole('button', { name: 'High' }))
      await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
      await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
      expect(screen.queryByText('Bug')).not.toBeInTheDocument()
    })

    it('a failed save does not roll back to a snapshot holding a label deleted mid-flight', async () => {
      const props = defaultProps()
      let reject!: (e: Error) => void
      mockUpdateCard.mockReturnValue(new Promise((_, rej) => { reject = rej }))
      const { rerender } = render(<CardDetail {...props} board={makeBoard({ labels: [bug, keep] })} card={makeCard({ labels: [bug, keep] })} />)
      await userEvent.click(screen.getByRole('button', { name: 'High' }))
      await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
      rerender(<CardDetail {...props} board={makeBoard({ labels: [keep] })} card={makeCard({ labels: [keep] })} />)
      await waitFor(() => expect(screen.queryByText('Bug')).not.toBeInTheDocument())
      await act(async () => { reject(new Error('boom')) })
      expect(screen.queryByText('Bug')).not.toBeInTheDocument()
    })
  })

  it('renders existing labels from board', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByText('Bug')).toBeInTheDocument()
  })

  it('renders + New label button', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByText('+ New label')).toBeInTheDocument()
  })

  it('clicking + New label shows input', async () => {
    render(<CardDetail {...defaultProps()} />)
    await userEvent.setup().click(screen.getByText('+ New label'))
    expect(screen.getByPlaceholderText('Label name')).toBeInTheDocument()
  })

  it('renders weight with increment/decrement buttons', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByText('1')).toBeInTheDocument()
    expect(screen.getByText('+')).toBeInTheDocument()
  })

  it('names the weight steppers and gives them a focus ring (#1737)', () => {
    render(<CardDetail {...defaultProps()} />)
    for (const name of ['Decrease weight', 'Increase weight']) {
      const btn = screen.getByRole('button', { name })
      expect(btn).toHaveAttribute('type', 'button')
      expect(btn).toHaveClass('focus:ring-2', 'focus:ring-primary-emphasis')
    }
  })

  it('clicking + increments weight', async () => {
    render(<CardDetail {...defaultProps()} />)
    await userEvent.setup().click(screen.getByText('+'))
    await waitFor(() => {
      expect(mockUpdateCard).toHaveBeenCalledWith(1, 1, { weight: 2 })
    })
  })

  // #1428 — raising weight past the column's weight limit is refused with a
  // 409; the reason is shown once (no "Couldn't save") and the weight reverts.
  it('explains a weight-limit refusal and reverts the weight', async () => {
    mockUpdateCard.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          code: 'weight_limit_exceeded', column_name: 'To Do',
          current_weight: 3, weight_limit: 4, card_weight: 2,
        },
      },
    })
    render(<CardDetail {...defaultProps()} />)
    await userEvent.setup().click(screen.getByText('+'))
    expect(
      await screen.findByText(
        'Weight limit reached: "To Do" has 3 weight — adding this card (+2) would reach 5 of 4.',
      ),
    ).toBeInTheDocument()
    // A weight raise is not a move: no "move a card out" next step (#3231).
    expect(screen.queryByText(/Move a card out of/)).not.toBeInTheDocument()
    expect(screen.getByText('1')).toBeInTheDocument()
    // The reason is set in saveWeight's catch, one microtask before runSave
    // marks the autosave status "error". Let the rejected save fully settle
    // (macrotask flush) before the negative assertion, so it can actually
    // catch a second "Couldn't save" announcement.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument()
    expect(screen.queryByText("Couldn't save")).not.toBeInTheDocument()
  })

  it('steps a stored negative weight up to 1, never to another negative (#3673)', async () => {
    const props = { ...defaultProps(), card: makeCard({ weight: -4 }) }
    render(<CardDetail {...props} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Increase weight' }))
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledWith(1, 1, { weight: 1 }))
  })

  it.each([1, 0, -4])('minus does nothing at a weight of %i and says it is unavailable (#3673)', async (weight) => {
    render(<CardDetail {...defaultProps()} card={makeCard({ weight })} />)
    const minus = screen.getByRole('button', { name: 'Decrease weight' })
    expect(minus).toHaveAttribute('aria-disabled', 'true')
    await userEvent.setup().click(minus)
    expect(screen.getByRole('button', { name: 'Increase weight' }).previousElementSibling).toHaveTextContent(String(weight))
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument()
    expect(mockUpdateCard).not.toHaveBeenCalled()
  })

  it('minus steps down from 2 (#3673)', async () => {
    render(<CardDetail {...defaultProps()} card={makeCard({ weight: 2 })} />)
    const minus = screen.getByRole('button', { name: 'Decrease weight' })
    expect(minus).not.toHaveAttribute('aria-disabled')
    await userEvent.setup().click(minus)
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledWith(1, 1, { weight: 1 }))
  })

  it('the Set weight hint counts a stored negative weight as 0 (#3673)', async () => {
    const base = makeBoard({ enforce_weight_limits: true, cards: [] })
    const props = { ...defaultProps(), board: { ...base, columns: [{ ...base.columns[0], weight_limit: 4 }] } }
    const view = render(<CardDetail {...props} card={makeCard({ weight: 0 })} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Set weight' }))
    expect(screen.getByTestId('card-weight-prompt')).toHaveTextContent('0 of 4')
    // Another session's read brings a row stored before negative weights were refused.
    view.rerender(<CardDetail {...props} card={makeCard({ weight: -4, version: 2 })} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Increase weight' }).previousElementSibling).toHaveTextContent('-4'))
    expect(screen.getByTestId('card-weight-prompt')).toHaveTextContent('0 of 4')
  })

  describe('a refused weight raise offers its override (#3663)', () => {
    const refusal = { response: { status: 409, data: { code: 'weight_limit_exceeded', column_name: 'To Do', current_weight: 3, weight_limit: 4, card_weight: 2 } } }
    const me = { id: 7, username: 'sam', display_name: 'Sam', avatar_url: '' }
    const raise = () => screen.queryByRole('button', { name: /^Raise to 2 anyway/ })
    async function refuse(board: Partial<BoardFull> = {}, card: Partial<Card> = {}) {
      mockUpdateCard.mockRejectedValueOnce(refusal)
      const props = { ...defaultProps(), board: { ...makeBoard(), ...board } as BoardFull, card: makeCard({ created_by: me, ...card }), currentUser: me as never }
      const view = render(<CardDetail {...props} />)
      const user = userEvent.setup()
      await user.click(screen.getByRole('button', { name: 'Increase weight' }))
      await screen.findByText(/^Weight limit reached/)
      return { user, props, ...view }
    }

    it('admin: raises it anyway, and focus stays on the weight', async () => {
      const { user } = await refuse()
      expect(screen.queryByText(/board admin/)).not.toBeInTheDocument()
      await user.click(raise()!)
      expect(mockUpdateCard).toHaveBeenLastCalledWith(1, 1, { weight: 2 }, { reason: undefined })
      await waitFor(() => expect(raise()).toBeNull())
      expect(screen.queryByText(/^Weight limit reached/)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Increase weight' })).toHaveFocus()
    })

    it('admin: a failed override says so and can be tried again', async () => {
      const { user } = await refuse()
      mockUpdateCard.mockRejectedValueOnce(new Error('offline'))
      await user.click(raise()!)
      expect(await screen.findByText(/^Couldn't raise the weight\. Check your connection/)).toBeInTheDocument()
      expect(raise()).toBeInTheDocument()
    })

    // A live region stays silent when its text does not change, so the message must leave while the retry runs.
    function holdNextSave() {
      let fail!: () => void
      mockUpdateCard.mockImplementationOnce(() => new Promise<never>((_, reject) => { fail = () => reject(new Error('offline')) }))
      return () => fail()
    }

    it('admin: the same failure a second time is announced again', async () => {
      const { user } = await refuse()
      mockUpdateCard.mockRejectedValueOnce(new Error('offline'))
      await user.click(raise()!)
      expect(await screen.findByText(/^Couldn't raise the weight/)).toBeInTheDocument()
      const fail = holdNextSave()
      await user.click(raise()!)
      expect(screen.queryByText(/^Couldn't raise the weight/)).not.toBeInTheDocument()
      fail()
      expect(await screen.findByText(/^Couldn't raise the weight/)).toBeInTheDocument()
    })

    it('admin, from the Set weight hint: the same failure a second time is announced again', async () => {
      mockUpdateCard.mockRejectedValueOnce(refusal)
      const base = makeBoard({ enforce_weight_limits: true, cards: [makeCard({ id: 2, weight: 2 })] })
      const board = { ...base, columns: [{ ...base.columns[0], weight_limit: 4 }] }
      render(<CardDetail {...defaultProps()} board={board} card={makeCard({ created_by: me })} currentUser={me as never} />)
      const user = userEvent.setup()
      await user.click(screen.getByRole('button', { name: 'Set weight' }))
      await user.click(screen.getByRole('button', { name: 'Suggested 2, use it' }))
      const alert = screen.getByTestId('card-weight-prompt').querySelector('[role="alert"]')!
      await waitFor(() => expect(alert).toHaveTextContent('Weight limit reached'))
      mockUpdateCard.mockRejectedValueOnce(new Error('offline'))
      await user.click(raise()!)
      await waitFor(() => expect(alert).toHaveTextContent("Couldn't raise the weight"))
      const fail = holdNextSave()
      await user.click(raise()!)
      expect(alert).not.toHaveTextContent("Couldn't raise the weight")
      fail()
      await waitFor(() => expect(alert).toHaveTextContent("Couldn't raise the weight"))
    })

    it('member: no override, and who to ask', async () => {
      await refuse({ current_user_role: 'member' })
      expect(screen.getByText('A board admin can raise the weight anyway.')).toBeInTheDocument()
      expect(raise()).toBeNull()
    })

    it('eligible assignee: gives a reason first; Escape closes only the box', async () => {
      const { user, props } = await refuse({ current_user_role: 'member', allow_assignee_override: true }, { assignee: me as never, assigned_by: 3 })
      await user.click(screen.getByRole('button', { name: 'Raise to 2 anyway (assignee override)' }))
      await user.keyboard('{Escape}')
      expect(props.onClose).not.toHaveBeenCalled()
      expect(raise()).toHaveFocus()
      await user.click(raise()!)
      await user.type(screen.getByRole('textbox', { name: 'Reason (required)' }), 'Bigger than thought')
      await user.click(screen.getByRole('button', { name: 'Raise to 2 anyway' }))
      expect(mockUpdateCard).toHaveBeenLastCalledWith(1, 1, { weight: 2 }, { reason: 'Bigger than thought' })
    })

    it('goes when the card moves: the refusal was about another column', async () => {
      const { props, rerender } = await refuse()
      expect(raise()).toBeInTheDocument()
      rerender(<CardDetail {...props} card={makeCard({ created_by: me, column: 11, version: 9 })} />)
      await waitFor(() => expect(raise()).toBeNull())
      expect(screen.queryByText(/^Weight limit reached/)).not.toBeInTheDocument()
    })

    it('goes when the weight is stepped again, or has been raised elsewhere', async () => {
      const { user, props, rerender } = await refuse()
      rerender(<CardDetail {...props} card={makeCard({ created_by: me, weight: 5, version: 9 })} />)
      await waitFor(() => expect(raise()).toBeNull())
      await user.click(screen.getByRole('button', { name: 'Decrease weight' }))
      expect(screen.queryByText(/^Weight limit reached/)).not.toBeInTheDocument()
    })
  })

  it('keeps the generic indicator and shows no reason for other weight failures', async () => {
    mockUpdateCard.mockRejectedValueOnce(new Error('Network error'))
    render(<CardDetail {...defaultProps()} />)
    await userEvent.setup().click(screen.getByText('+'))
    expect(await screen.findByText("Couldn't save")).toBeInTheDocument()
    expect(screen.queryByText(/Weight limit reached/)).not.toBeInTheDocument()
    expect(screen.getByText('1')).toBeInTheDocument()
  })

  // Regression guard (#1305): the weight +/- buttons debounce their PATCH by
  // 600ms (weightSaveTimer). Unmounting (e.g. the modal is closed) before the
  // timer fires must clear it, not fire the save against a torn-down
  // component. Deliberately cancels rather than flushes here — see the
  // comment on weightSaveTimer's cleanup effect in CardDetail.tsx.
  it('clears the pending weight-save debounce timer on unmount, without throwing or saving', async () => {
    const { unmount } = render(<CardDetail {...defaultProps()} />)
    await userEvent.setup().click(screen.getByText('+'))
    // Debounced — the PATCH has not fired yet.
    expect(mockUpdateCard).not.toHaveBeenCalled()

    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => unmount()).not.toThrow()
    expect(clearSpy).toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()

    // The debounce is cancelled, not flushed: wait past the original 600ms
    // delay and confirm the save never happened.
    await new Promise((r) => setTimeout(r, 700))
    expect(mockUpdateCard).not.toHaveBeenCalled()

    clearSpy.mockRestore()
    errorSpy.mockRestore()
  })

  it('discards unsaved edits when remounted for a different card (#449)', () => {
    // BoardView passes `key={selectedCard.id}`, so opening a different card
    // from a relation row remounts rather than re-renders. That matters
    // because `localCard` is seeded from a useState initializer with no
    // prop-sync effect — without the remount, card B's panel would show card
    // A's title, weight and labels while B's data loaded.
    const cardA = makeCard({ id: 1, title: 'Card A' })
    const cardB = makeCard({ id: 2, title: 'Card B' })
    const props = defaultProps()

    const { rerender } = render(<CardDetail key={cardA.id} {...props} card={cardA} />)
    fireEvent.change(screen.getByDisplayValue('Card A'), {
      target: { value: 'Unsaved edit' },
    })
    expect(screen.getByDisplayValue('Unsaved edit')).toBeInTheDocument()

    rerender(<CardDetail key={cardB.id} {...props} card={cardB} />)

    expect(screen.queryByDisplayValue('Unsaved edit')).not.toBeInTheDocument()
    expect(screen.getByDisplayValue('Card B')).toBeInTheDocument()
  })

  it('renders the relations in the Connected section, after Progress (#449, #2905)', async () => {
    render(<CardDetail {...defaultProps()} />)
    // #3305: an editor's empty Connected is the Add row's Related card until pressed.
    fireEvent.click(await within(await screen.findByTestId('card-add-row')).findByRole('button', { name: 'Related card' }))
    const relations = await screen.findByRole('button', { name: /Relations/ })
    expect(relations).toBeInTheDocument()

    // Since #2905 the Card tab reads About, Progress, Links and files,
    // Connected: relations moved out of the classification run into Connected.
    // Compare DOM position rather than trusting the JSX.
    const connected = screen.getByRole('region', { name: 'Connected' })
    expect(connected).toContainElement(relations)
    const checklist = screen.getByRole('region', { name: 'Progress' })
    expect(
      checklist.compareDocumentPosition(relations) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('does not render the relations section for a viewer with no relations', async () => {
    const props = defaultProps()
    props.board = makeBoard({ current_user_role: 'viewer' })
    render(<CardDetail {...props} />)
    await waitFor(() => expect(mockGetCardRelations).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: /Relations/ })).not.toBeInTheDocument()
  })

  it('renders checklist section', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByText('Checklist')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Add item (Enter)…')).toBeInTheDocument()
  })

  describe('hosted demo (#1179)', () => {
    const demoUser = fakeUser

    it('comment submit is aria-disabled, keyboard-reachable, explains why, and keeps typed text', async () => {
    rememberCardDetailTab('comments')
      const user = userEvent.setup()
      render(<CardDetail {...defaultProps()} currentUser={demoUser} />, { wrapper: flagsWrapper({ demo_mode: true }) })
      const textarea = screen.getByTestId('mention-textarea')
      await user.type(textarea, 'draft thought')
      const submit = screen.getByRole('button', { name: 'Comment' })
      expect(submit).toHaveAttribute('aria-disabled', 'true')
      expect(submit).not.toBeDisabled()
      expect(submit).toHaveAccessibleDescription("This is a shared demo — comments aren't saved here.")
      submit.focus()
      expect(submit).toHaveFocus()
      await user.click(submit)
      await user.keyboard('{Enter}')
      expect(addCardComment).not.toHaveBeenCalled()
      expect(textarea).toHaveValue('draft thought')
    })

    it('#1193: comment delete is aria-disabled, keyboard-reachable, explains why, and never opens the inline confirm', async () => {
    rememberCardDetailTab('comments')
      const { getCardComments, deleteComment } = await import('../api/cards')
      const mockGetComments = getCardComments as ReturnType<typeof vi.fn>
      mockGetComments.mockResolvedValue([
        { id: 1, author: demoUser, body: 'Hello world', created_at: new Date().toISOString(), updated_at: '' },
      ])
      const user = userEvent.setup()
      render(<CardDetail {...defaultProps()} currentUser={demoUser} />, { wrapper: flagsWrapper({ demo_mode: true }) })
      const del = await screen.findByRole('button', { name: /Delete comment/ })
      expect(del).toHaveAttribute('aria-disabled', 'true')
      expect(del).not.toBeDisabled()
      expect(del).toHaveAccessibleName("Delete comment. This is a shared demo — comments can't be deleted here.")
      del.focus()
      expect(del).toHaveFocus()
      await user.click(del)
      expect(screen.queryByText('Delete this comment?')).not.toBeInTheDocument()
      expect(deleteComment).not.toHaveBeenCalled()
    })

    it('#1193: Add relation is aria-disabled up front, with a visible reason line, and never opens the picker', async () => {
      const { addCardRelation } = await import('../api/cards')
      const user = userEvent.setup()
      render(<CardDetail {...defaultProps()} currentUser={demoUser} />, { wrapper: flagsWrapper({ demo_mode: true }) })
      const addRelation = await screen.findByRole('button', { name: '+ Add relation' })
      expect(addRelation).toHaveAttribute('aria-disabled', 'true')
      expect(addRelation).not.toBeDisabled()
      expect(addRelation).toHaveAccessibleDescription("This is a shared demo — card relations can't be added here.")
      addRelation.focus()
      expect(addRelation).toHaveFocus()
      await user.click(addRelation)
      expect(screen.queryByRole('radio', { name: 'Blocked by' })).not.toBeInTheDocument()
      expect(addCardRelation).not.toHaveBeenCalled()
    })
  })

  it('renders comments section', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByText('Comments and history')).toBeInTheDocument()
  })

  it('renders comment input for admin', () => {
    rememberCardDetailTab('comments')
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByTestId('mention-textarea')).toBeInTheDocument()
    expect(screen.getByText('Comment')).toBeInTheDocument()
  })

  it('renders delete card button for admin', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByText('Delete card')).toBeInTheDocument()
  })

  it('hides delete card button for viewer', () => {
    const props = defaultProps()
    props.board = makeBoard({ current_user_role: 'viewer' })
    render(<CardDetail {...props} />)
    expect(screen.queryByText('Delete card')).not.toBeInTheDocument()
  })

  it('hides upload button for viewer even when uploads_enabled is true', () => {
    const props = defaultProps()
    props.board = makeBoard({ current_user_role: 'viewer' })
    render(<CardDetail {...props} currentUser={{ ...fakeUser, uploads_enabled: true }} />)
    expect(screen.queryByText('+ Upload')).not.toBeInTheDocument()
  })

  it('disables checklist checkboxes for viewer with explanatory title', () => {
    const props = defaultProps()
    props.board = makeBoard({ current_user_role: 'viewer' })
    render(<CardDetail {...props} />)
    // "Add item" input must not be present for viewers
    expect(screen.queryByPlaceholderText('Add item (Enter)…')).not.toBeInTheDocument()
    // ...and neither is its hint, which has nothing to describe (#2542).
    expect(screen.queryByTestId('checklist-hint')).not.toBeInTheDocument()
  })

  it('hides delete/archive buttons for member who does not own the card', () => {
    const otherUser: User = { ...fakeUser, id: 99, username: 'other' }
    const props = defaultProps()
    props.board = makeBoard({
      current_user_role: 'member',
      custom_field_definitions: [],
      swimlane_custom_field_definitions: [],
      members: [{ id: 2, user: otherUser, role: 'member', is_moderator: false, joined_at: '' }],
    })
    props.card = makeCard({ created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" } }) // card owned by user 1, current user is 99
    render(<CardDetail {...props} currentUser={otherUser} />)
    expect(screen.queryByText('Delete card')).not.toBeInTheDocument()
    expect(screen.queryByText('Archive card')).not.toBeInTheDocument()
  })

  describe('content controls follow card ownership (#3089, #3082)', () => {
    const stranger: User = { ...fakeUser, id: 99, username: 'other' }
    const memberOn = (user: User, extra: Partial<BoardFull> = {}) => {
      const props = defaultProps()
      props.board = makeBoard({
        current_user_role: 'member',
        owner: { id: 500, username: 'boardowner', display_name: 'Board Owner', avatar_url: '' },
        members: [{ id: 2, user, role: 'member', is_moderator: false, joined_at: '' }],
        ...extra,
      })
      return props
    }
    const note = () => screen.queryByTestId('card-content-readonly-note')

    it("makes a colleague's card content read-only and says why", () => {
      render(<CardDetail {...memberOn(stranger)} currentUser={stranger} />)
      expect(note()).toHaveTextContent("Only the card's creator or an admin can edit this card's details.")
      expect(screen.getByLabelText('Card title')).toHaveAttribute('readonly')
      expect(screen.getByRole('button', { name: 'High' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'High' })).toHaveAccessibleDescription(/creator or an admin/)
      expect(screen.getByLabelText('Card title')).toHaveAccessibleDescription(/creator or an admin/)
      expect(screen.getByRole('button', { name: 'Medium' })).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByRole('button', { name: 'Increase weight' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Decrease weight' })).toBeDisabled()
    })

    it("makes a colleague's labels, due date, description, fields, dimensions and PR/MR link read-only", () => {
      const field = { field_type: 'dropdown', choices: ['Pending', 'Approved'], show_on_card: false, choice_resolutions: {} }
      const props = memberOn(stranger, {
        custom_field_definitions: [
          { ...field, id: 1, uid: 'cfuid0000001', name: 'Stage', position: 0, is_dimension: false },
          { ...field, id: 2, uid: 'cfuid0000002', name: 'Security', position: 1, is_dimension: true },
        ] as unknown as BoardFull['custom_field_definitions'],
      })
      props.card = makeCard({
        due_date: '2099-01-15',
        custom_field_values: [{ field_definition: 1, value: 'Pending' }],
        external_ref: { url: 'https://github.com/o/r/pull/12', provider: 'github', ref: 'o/r#12' } as Card['external_ref'],
      })
      render(<CardDetail {...props} currentUser={stranger} />)
      expect(screen.getByRole('button', { name: 'Bug' })).toBeDisabled()
      expect(screen.getByLabelText('Due date')).toBeDisabled()
      expect(screen.queryByRole('button', { name: 'Clear due date' })).toBeNull()
      expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('readonly')
      expect(screen.queryByTestId('description-save')).toBeNull()
      const row = document.querySelector('[data-fact-section="field:1"]')
      expect(row).toHaveTextContent('Pending')
      expect(row?.querySelector('button, input, select, textarea')).toBeNull()
      expect(screen.getByTestId('card-dimensions')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /value of Security/ })).toBeNull()
      expect(screen.getByRole('link', { name: /o\/r#12/ })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Edit pull or merge request link' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Remove pull or merge request link' })).toBeNull()
    })

    it('denies when the current user is unknown', () => {
      render(<CardDetail {...memberOn(stranger)} currentUser={null} />)
      expect(screen.getByLabelText('Card title')).toHaveAttribute('readonly')
    })

    it('leaves the creator able to edit', () => {
      render(<CardDetail {...memberOn(fakeUser)} currentUser={fakeUser} />)
      expect(note()).toBeNull()
      expect(screen.getByLabelText('Card title')).not.toHaveAttribute('readonly')
      expect(screen.getByRole('button', { name: 'High' })).toBeEnabled()
    })

    it('leaves the board owner able to edit a card someone else created', () => {
      const owner = { id: 99, username: 'other', display_name: 'Other', avatar_url: '' }
      render(<CardDetail {...memberOn(stranger, { owner })} currentUser={stranger} />)
      expect(note()).toBeNull()
    })

    it('names the sub-column of a split stage in the breadcrumb', () => {
      const props = memberOn(fakeUser)
      props.board.columns = props.board.columns.map((c, i) => i === 0
        ? { ...c, sub_columns: [{ id: 1, uid: 'a', name: 'Doing', position: 0 }, { id: 2, uid: 'b', name: 'Review', position: 1 }] }
        : c)
      props.card = makeCard({ column: props.board.columns[0].id, gates_passed: 1 })
      render(<CardDetail {...props} currentUser={fakeUser} />)
      expect(screen.getByTitle(`${props.board.columns[0].name} · Review`)).toBeInTheDocument()
    })
  })

  it('shows delete/archive buttons for member who owns the card', () => {
    const props = defaultProps()
    props.board = makeBoard({
      current_user_role: 'member',
      custom_field_definitions: [],
      swimlane_custom_field_definitions: [],
      members: [{ id: 1, user: fakeUser, role: 'member', is_moderator: false, joined_at: '' }],
    })
    props.card = makeCard({ created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" } })
    render(<CardDetail {...props} currentUser={fakeUser} />)
    expect(screen.getByText('Delete card')).toBeInTheDocument()
    expect(screen.getByText('Archive card')).toBeInTheDocument()
  })

  it('shows delete/archive buttons for moderator who does not own the card', () => {
    const modUser: User = { ...fakeUser, id: 99, username: 'moderator' }
    const props = defaultProps()
    props.board = makeBoard({
      current_user_role: 'member',
      custom_field_definitions: [],
      swimlane_custom_field_definitions: [],
      members: [{ id: 2, user: modUser, role: 'member', is_moderator: true, joined_at: '' }],
    })
    props.card = makeCard({ created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" } }) // card owned by user 1, moderator is 99
    render(<CardDetail {...props} currentUser={modUser} />)
    expect(screen.getByText('Delete card')).toBeInTheDocument()
    expect(screen.getByText('Archive card')).toBeInTheDocument()
  })

  describe('hosted demo visitor on a card someone else created (#1179)', () => {
    const visitor: User = { ...fakeUser, id: 99, username: 'visitor' }
    const demoProps = (role: 'member' | 'collaborator' = 'member') => {
      const props = defaultProps()
      props.board = makeBoard({
        current_user_role: role,
        custom_field_definitions: [],
        swimlane_custom_field_definitions: [],
        members: [{ id: 2, user: visitor, role, is_moderator: false, joined_at: '' }],
      })
      props.card = makeCard({ created_by: { id: 1, username: 'admin', display_name: 'Admin', avatar_url: '' } })
      return props
    }

    // #1914 (design frame 7): the demo footer note replaces Archive and Delete.
    it('shows an enabled assignee picker, and the demo footer note in place of Archive and Delete', () => {
      render(<CardDetail {...demoProps()} currentUser={visitor} />, { wrapper: flagsWrapper({ demo_mode: true }) })
      expect(screen.queryByRole('button', { name: 'Archive card' })).not.toBeInTheDocument()
      expect(screen.getByTestId('card-demo-footer')).toHaveTextContent("This is a shared demo — cards can't be archived or deleted here.")
      expect(screen.queryByText('Delete card')).not.toBeInTheDocument()
      expect(screen.getByRole('combobox')).not.toBeDisabled()
      expect(screen.queryByText('Assigning cards requires Moderator or Admin access')).not.toBeInTheDocument()
    })

    it('hides Archive and Delete in demo mode even on a card the visitor created', () => {
      const props = demoProps()
      props.card = makeCard({ created_by: { id: 99, username: 'visitor', display_name: 'Visitor', avatar_url: '' } })
      render(<CardDetail {...props} currentUser={visitor} />, { wrapper: flagsWrapper({ demo_mode: true }) })
      expect(screen.queryByRole('button', { name: 'Archive card' })).not.toBeInTheDocument()
      expect(screen.getByTestId('card-demo-footer')).toBeInTheDocument()
      expect(screen.queryByText('Delete card')).not.toBeInTheDocument()
    })

    it('does not widen a collaborator', () => {
      render(<CardDetail {...demoProps('collaborator')} currentUser={visitor} />, { wrapper: flagsWrapper({ demo_mode: true }) })
      expect(screen.queryByText('Archive card')).not.toBeInTheDocument()
    })

    it('outside demo mode a plain member still sees neither Archive nor Delete on others\' cards', () => {
      render(<CardDetail {...demoProps()} currentUser={visitor} />, { wrapper: flagsWrapper({ demo_mode: false }) })
      expect(screen.queryByText('Archive card')).not.toBeInTheDocument()
      expect(screen.queryByText('Delete card')).not.toBeInTheDocument()
      expect(screen.getByRole('combobox')).toBeDisabled()
    })
  })

  it('Archive and Delete buttons carry focus rings', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByRole('button', { name: 'Archive card' }).className).toContain('focus:ring-warning')
    expect(screen.getByRole('button', { name: 'Delete card' }).className).toContain('focus:ring-danger-emphasis')
  })

  it('hides comment input for viewer', () => {
    const props = defaultProps()
    props.board = makeBoard({ current_user_role: 'viewer' })
    render(<CardDetail {...props} />)
    expect(screen.queryByTestId('mention-textarea')).not.toBeInTheDocument()
  })

  it('shows comment input for collaborator', () => {
    rememberCardDetailTab('comments')
    const props = defaultProps()
    props.board = makeBoard({ current_user_role: 'collaborator' })
    render(<CardDetail {...props} />)
    expect(screen.getByTestId('mention-textarea')).toBeInTheDocument()
  })

  it('renders due date input', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByText('Due date')).toBeInTheDocument()
  })

  it('shows user date format as placeholder when no due date is set', () => {
    render(<CardDetail {...defaultProps()} userDateFormat="DD/MM/YYYY" />)
    expect(screen.getByText('dd/mm/yyyy')).toBeInTheDocument()
  })

  it('shows ISO format as placeholder when userDateFormat is YYYY-MM-DD', () => {
    render(<CardDetail {...defaultProps()} userDateFormat="YYYY-MM-DD" />)
    expect(screen.getByText('yyyy-mm-dd')).toBeInTheDocument()
  })

  it('shows due date in ISO format when userDateFormat is YYYY-MM-DD', () => {
    const props = defaultProps()
    props.card = makeCard({ due_date: '2099-06-15' })
    render(<CardDetail {...props} userDateFormat="YYYY-MM-DD" />)
    expect(screen.getByText('2099-06-15')).toBeInTheDocument()
  })

  it('tints a passed due date as danger, but not on a planned child (#2371)', () => {
    const tint = (card: Card) => {
      const props = defaultProps()
      props.card = card
      const { unmount } = render(<CardDetail {...props} userDateFormat="YYYY-MM-DD" />)
      const cls = screen.getByText('2020-01-02').parentElement?.className ?? ''
      unmount()
      return cls
    }
    expect(tint(makeCard({ due_date: '2020-01-02' }))).toContain('bg-danger/10')
    expect(tint(makeCard({ due_date: '2020-01-02', planned: true }))).not.toContain('bg-danger/10')
  })

  it('shows due date in DD/MM/YYYY format when userDateFormat is DD/MM/YYYY', () => {
    const props = defaultProps()
    props.card = makeCard({ due_date: '2099-06-15' })
    render(<CardDetail {...props} userDateFormat="DD/MM/YYYY" />)
    expect(screen.getByText('15/06/2099')).toBeInTheDocument()
  })

  it('clicking the due date field (no date set) — input is clickable, not pointer-events-none', () => {
    render(<CardDetail {...defaultProps()} userDateFormat="MM/DD/YYYY" />)
    const dateInput = document.querySelector<HTMLInputElement>('input[type="date"]')!
    expect(dateInput).not.toBeNull()
    // Input covers the whole field and receives clicks directly — no pointer-events-none
    expect(dateInput.className).not.toContain('pointer-events-none')
    expect(dateInput.className).toContain('cursor-pointer')
  })

  it('clicking the due date field (date set) — input is clickable, not pointer-events-none', () => {
    const props = defaultProps()
    props.card = makeCard({ due_date: '2099-06-15' })
    render(<CardDetail {...props} userDateFormat="MM/DD/YYYY" />)
    const dateInputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="date"]'))
    const activeInput = dateInputs.find((el) => el.value !== '')!
    expect(activeInput).toBeTruthy()
    // Input covers the whole field and receives clicks directly — no pointer-events-none
    expect(activeInput.className).not.toContain('pointer-events-none')
    expect(activeInput.className).toContain('cursor-pointer')
  })

  it('due date picker opens from the focusable date input itself, for both empty and set states (#1376)', () => {
    const showPicker = vi.fn()
    const proto = HTMLInputElement.prototype as HTMLInputElement & { showPicker?: () => void }
    const original = proto.showPicker
    proto.showPicker = showPicker
    try {
      const { unmount } = render(<CardDetail {...defaultProps()} />)
      const emptyInput = document.querySelector<HTMLInputElement>('input[type="date"]')!
      expect(emptyInput).toHaveAccessibleName('Due date')
      emptyInput.focus()
      expect(emptyInput).toHaveFocus()
      fireEvent.click(emptyInput)
      expect(showPicker).toHaveBeenCalledTimes(1)
      unmount()

      const props = defaultProps()
      props.card = makeCard({ due_date: '2099-06-15' })
      render(<CardDetail {...props} />)
      const setInput = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="date"]')).find((el) => el.value !== '')!
      fireEvent.click(setInput)
      expect(showPicker).toHaveBeenCalledTimes(2)
    } finally {
      proto.showPicker = original
    }
  })

  // #1376, #1914: the docked sheet's light backdrop is decorative only: hidden
  // from assistive tech and not a click target (pointer-events-none), so the
  // board behind it stays clickable. Escape/Close are the keyboard paths.
  it('docked backdrop is decorative: aria-hidden, not a click target; Escape/Close are the keyboard paths (#1376)', async () => {
    const props = defaultProps()
    render(<CardDetail {...props} />)
    const backdrop = screen.getByTestId('card-detail-backdrop')
    expect(backdrop).toHaveAttribute('aria-hidden', 'true')
    expect(backdrop.className).toContain('bg-backdrop/20')
    expect(backdrop.className).toContain('pointer-events-none')
    await userEvent.setup().keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalled()
  })

  it('renders comments with author initials', async () => {
    rememberCardDetailTab('comments')
    const mockGetComments = getCardComments as ReturnType<typeof vi.fn>
    mockGetComments.mockResolvedValue([
      { id: 1, author: fakeUser, body: 'Hello world', created_at: new Date().toISOString(), updated_at: '' },
    ])
    render(<CardDetail {...defaultProps()} />)
    await waitFor(() => {
      expect(screen.getByText('Hello world')).toBeInTheDocument()
      expect(screen.getByText('JD')).toBeInTheDocument()
    })
  })

  describe('a failed field save says why (#3364)', () => {
    const httpError = (status: number, data: unknown = {}) => Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, response: { status, data } })
    const alert = () => screen.findByTestId('card-field-save-error')

    it('priority: a 403 reverts the value and shows the server reason; the next save clears it', async () => {
      mockUpdateCard.mockRejectedValueOnce(httpError(403, { detail: 'Only the card creator can edit this card.' }))
      render(<CardDetail {...defaultProps()} />)
      fireEvent.click(screen.getByRole('button', { name: 'High' }))
      expect(await alert()).toHaveTextContent("Couldn't save the priority. Only the card creator can edit this card.")
      expect(screen.getByRole('button', { name: 'High' })).toHaveAttribute('aria-pressed', 'false')
      expect(await alert()).toHaveAttribute('role', 'alert')
      mockUpdateCard.mockResolvedValueOnce(makeCard({ version: 2, priority: 'low' }))
      fireEvent.click(screen.getByRole('button', { name: 'Low' }))
      await waitFor(() => expect(screen.queryByTestId('card-field-save-error')).toBeNull())
    })

    it('due date offline: says to check the connection', async () => {
      mockUpdateCard.mockRejectedValueOnce(new Error('Network Error'))
      render(<CardDetail {...defaultProps()} />)
      const input = screen.getByLabelText('Due date', { selector: 'input' })
      fireEvent.change(input, { target: { value: '2030-01-02' } })
      fireEvent.blur(input)
      expect(await alert()).toHaveTextContent("Couldn't save the due date. Check your connection and try again.")
      expect(input).toHaveValue('')
    })

    it('title and labels: a 429 without a body says to wait', async () => {
      const keep = { id: 101, uid: 'lbluid000002', name: 'Keep', color: '#10B981' }
      mockUpdateCard.mockRejectedValue(httpError(429))
      render(<CardDetail {...defaultProps()} board={makeBoard({ labels: [keep] })} card={makeCard({ labels: [keep] })} />)
      fireEvent.click(screen.getByText('Keep'))
      expect(await alert()).toHaveTextContent("Couldn't save the labels. Too many changes at once. Wait a moment and try again.")
      const title = screen.getByDisplayValue('Test Card')
      fireEvent.change(title, { target: { value: 'New title' } })
      fireEvent.blur(title)
      await waitFor(() => expect(screen.getByTestId('card-field-save-error')).toHaveTextContent("Couldn't save the title."))
      // The typed title stays in its field to retry.
      expect(screen.getByDisplayValue('New title')).toBeInTheDocument()
    })

    it('assignee: a refused save reverts the picker and says why', async () => {
      mockUpdateCard.mockRejectedValueOnce(httpError(403))
      render(<CardDetail {...defaultProps()} />)
      const user = userEvent.setup()
      await user.click(screen.getByRole('combobox'))
      await user.click(screen.getByRole('option', { name: 'Jane Doe' }))
      expect(await alert()).toHaveTextContent("Couldn't save the assignee. You don't have permission to change this card.")
      await waitFor(() => expect(screen.getByRole('combobox')).toHaveTextContent('Unassigned'))
    })

    it('the same failure twice is announced twice: the message is a new node in the alert that stays', async () => {
      mockUpdateCard.mockRejectedValue(new Error('Network Error'))
      render(<CardDetail {...defaultProps()} />)
      fireEvent.click(screen.getByRole('button', { name: 'High' }))
      const first = await alert()
      expect(first).toHaveTextContent("Couldn't save the priority. Check your connection and try again.")
      const firstMessage = first.firstElementChild
      fireEvent.click(screen.getByRole('button', { name: 'High' }))
      await waitFor(() => expect(screen.getByTestId('card-field-save-error').firstElementChild).not.toBe(firstMessage))
      expect(screen.getByTestId('card-field-save-error')).toBe(first)
      expect(screen.getByTestId('card-field-save-error')).toHaveTextContent("Couldn't save the priority. Check your connection and try again.")
    })
  })

  describe('due date saves on blur or Enter (#3363)', () => {
    const dueInput = () => screen.getByLabelText('Due date', { selector: 'input' }) as HTMLInputElement

    it('typing a year into an empty field saves nothing until blur, keeps one input, and saves once', async () => {
      mockUpdateCard.mockResolvedValue(makeCard({ version: 2, due_date: '2026-12-31' }))
      render(<CardDetail {...defaultProps()} />)
      const input = dueInput()
      input.focus()
      for (const v of ['0002-12-31', '0020-12-31', '0202-12-31', '2026-12-31']) fireEvent.change(input, { target: { value: v } })
      expect(mockUpdateCard).not.toHaveBeenCalled()
      // The same element: the empty state is not swapped for the filled one mid-typing.
      expect(dueInput()).toBe(input)
      expect(input).toHaveFocus()
      expect(input).toHaveValue('2026-12-31')
      fireEvent.blur(input)
      await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(1))
      expect(mockUpdateCard).toHaveBeenCalledWith(expect.anything(), expect.anything(), { due_date: '2026-12-31' })
      expect(dueInput()).toBe(input)
    })

    it('editing the year of a set date sends one PATCH on Enter, none on an unchanged blur', async () => {
      mockUpdateCard.mockResolvedValue(makeCard({ version: 2, due_date: '2031-06-15' }))
      const props = defaultProps()
      props.card = makeCard({ due_date: '2030-06-15' })
      render(<CardDetail {...props} />)
      fireEvent.blur(dueInput())
      expect(mockUpdateCard).not.toHaveBeenCalled()
      for (const v of ['0003-06-15', '0031-06-15', '2031-06-15']) fireEvent.change(dueInput(), { target: { value: v } })
      expect(mockUpdateCard).not.toHaveBeenCalled()
      dueInput().focus()
      fireEvent.keyDown(dueInput(), { key: 'Enter' })
      await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(1))
      expect(mockUpdateCard).toHaveBeenCalledWith(expect.anything(), expect.anything(), { due_date: '2031-06-15' })
    })

    it('a half-entered date on blur does not clear the saved one', () => {
      const props = defaultProps()
      props.card = makeCard({ due_date: '2030-06-15' })
      render(<CardDetail {...props} />)
      const input = dueInput()
      Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true } })
      fireEvent.change(input, { target: { value: '' } })
      fireEvent.blur(input)
      expect(mockUpdateCard).not.toHaveBeenCalled()
      expect(input).toHaveValue('2030-06-15')
    })

    it('closing the sheet with a picked date still in the input saves it', async () => {
      mockUpdateCard.mockResolvedValue(makeCard({ version: 2, due_date: '2030-01-02' }))
      const { unmount } = render(<CardDetail {...defaultProps()} />)
      fireEvent.change(dueInput(), { target: { value: '2030-01-02' } })
      unmount()
      await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledWith(expect.anything(), expect.anything(), { due_date: '2030-01-02' }))
    })

    it('closing the sheet mid-year saves nothing: a partly typed year is not a date', () => {
      const props = defaultProps()
      props.card = makeCard({ due_date: '2030-06-15' })
      const { unmount } = render(<CardDetail {...props} />)
      fireEvent.change(dueInput(), { target: { value: '0002-12-31' } })
      unmount()
      expect(mockUpdateCard).not.toHaveBeenCalled()
    })

    it('Escape in the focused input puts the saved date back, keeps the sheet open, and saves nothing', () => {
      const props = defaultProps()
      props.card = makeCard({ due_date: '2030-06-15' })
      const { unmount } = render(<CardDetail {...props} />)
      const input = dueInput()
      input.focus()
      fireEvent.change(input, { target: { value: '0002-12-31' } })
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(props.onClose).not.toHaveBeenCalled()
      expect(input).toHaveValue('2030-06-15')
      expect(input).not.toHaveFocus()
      expect(mockUpdateCard).not.toHaveBeenCalled()
      // With the input no longer focused, the next Escape closes the sheet, and nothing is saved.
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(props.onClose).toHaveBeenCalled()
      unmount()
      expect(mockUpdateCard).not.toHaveBeenCalled()
    })

    describe('hiding or leaving the page saves a picked date (#3363)', () => {
      const setVisibility = (v: 'hidden' | 'visible') => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v })
      afterEach(() => { setVisibility('visible') })

      it('the tab going hidden saves it once; pagehide and the unmount that follow do not save it again', async () => {
        mockUpdateCard.mockResolvedValue(makeCard({ version: 2, due_date: '2030-01-02' }))
        const { unmount } = render(<CardDetail {...defaultProps()} />)
        fireEvent.change(dueInput(), { target: { value: '2030-01-02' } })
        setVisibility('hidden')
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        act(() => { window.dispatchEvent(new Event('pagehide')) })
        expect(mockUpdateCard).toHaveBeenCalledTimes(1)
        expect(mockUpdateCard).toHaveBeenCalledWith(expect.anything(), expect.anything(), { due_date: '2030-01-02' })
        unmount()
        expect(mockUpdateCard).toHaveBeenCalledTimes(1)
      })

      it('pagehide alone saves it; a partial year is not saved; the listeners go with the sheet', () => {
        mockUpdateCard.mockResolvedValue(makeCard({ version: 2, due_date: '2030-01-02' }))
        const first = render(<CardDetail {...defaultProps()} />)
        fireEvent.change(dueInput(), { target: { value: '0020-01-02' } })
        act(() => { window.dispatchEvent(new Event('pagehide')) })
        expect(mockUpdateCard).not.toHaveBeenCalled()
        fireEvent.change(dueInput(), { target: { value: '2030-01-02' } })
        act(() => { window.dispatchEvent(new Event('pagehide')) })
        expect(mockUpdateCard).toHaveBeenCalledTimes(1)
        first.unmount()
        // A visible tab change is not a hide.
        const second = render(<CardDetail {...defaultProps()} />)
        fireEvent.change(dueInput(), { target: { value: '2031-01-02' } })
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(mockUpdateCard).toHaveBeenCalledTimes(1)
        second.unmount()
        expect(mockUpdateCard).toHaveBeenCalledTimes(2)
        act(() => { window.dispatchEvent(new Event('pagehide')) })
        expect(mockUpdateCard).toHaveBeenCalledTimes(2)
      })
    })
  })

  describe('due date minimum is today where the user is (#3368)', () => {
    afterEach(() => { vi.useRealTimers() })

    it('at 8pm in New York an empty field still offers today, and a set date has no minimum', () => {
      // 01:00 UTC is 8pm the previous evening in New York: the UTC date is already tomorrow there.
      const now = new Date('2026-06-16T01:00:00Z')
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(now)
      const tz = 'America/New_York'
      const local = todayInTimezone(tz, now)
      expect(local).not.toBe(now.toISOString().slice(0, 10))
      const { unmount } = render(<CardDetail {...defaultProps()} userTimezone={tz} />)
      expect(screen.getByLabelText('Due date', { selector: 'input' })).toHaveAttribute('min', local)
      unmount()
      const props = defaultProps()
      props.card = makeCard({ due_date: '2020-01-02' })
      render(<CardDetail {...props} userTimezone={tz} />)
      expect(screen.getByLabelText('Due date', { selector: 'input' })).not.toHaveAttribute('min')
    })
  })

  it('notes an imported comment as imported with the source name, never as a user (#1702)', async () => {
    rememberCardDetailTab('comments')
    const mockGetComments = getCardComments as ReturnType<typeof vi.fn>
    mockGetComments.mockResolvedValue([
      { id: 1, author: fakeUser, body: 'From Trello', created_at: new Date().toISOString(), updated_at: '', imported_from_username: 'Ada Lovelace' },
      { id: 2, author: fakeUser, body: 'Unnamed source', created_at: new Date().toISOString(), updated_at: '', imported_from_username: '' },
      { id: 3, author: fakeUser, body: 'Posted here', created_at: new Date().toISOString(), updated_at: '', imported_from_username: null },
    ])
    render(<CardDetail {...defaultProps()} />)
    const note = await screen.findByText('imported, originally Ada Lovelace')
    expect(note).toHaveAttribute('title', 'imported, originally Ada Lovelace')
    expect(note).toHaveClass('text-xs', 'text-fg-muted', 'break-words')
    // The time never shrinks or wraps; only the name and the note give way (and wrap, #2747).
    expect(note.previousElementSibling).toHaveClass('shrink-0', 'whitespace-nowrap')
    expect(screen.getByText('imported')).toBeInTheDocument()
    // Exactly the two imported comments carry a note; the posted one does not.
    expect(screen.getAllByText(/^imported/)).toHaveLength(2)
    // The source name is text, not a user: no avatar initials for it.
    expect(screen.queryByText('AL')).not.toBeInTheDocument()
  })

  it('renders card with labels checked', () => {
    const props = defaultProps()
    props.card = makeCard({ labels: [{ id: 100, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }] })
    render(<CardDetail {...props} />)
    expect(screen.getByText('Bug')).toBeInTheDocument()
  })

  it('renders bulk add button in checklist', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByText('Bulk')).toBeInTheDocument()
  })

  it('clicking Bulk shows bulk add modal', async () => {
    render(<CardDetail {...defaultProps()} />)
    await userEvent.setup().click((await revealChecklist(), screen.getByText('Bulk')))
    expect(screen.getByText('Add checklist items')).toBeInTheDocument()
    expect(screen.getByText('One item per line')).toBeInTheDocument()
  })

  it('Escape in the new-label input closes only the input; a second Escape closes the panel (#1972)', async () => {
    const props = defaultProps()
    const user = userEvent.setup()
    render(<CardDetail {...props} />)
    await user.click(screen.getByText('+ New label'))
    const input = screen.getByPlaceholderText('Label name')
    expect(input).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByPlaceholderText('Label name')).not.toBeInTheDocument()
    expect(props.onClose).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape in the new-label input returns focus to the + New label trigger (#2036)', async () => {
    const user = userEvent.setup()
    render(<CardDetail {...defaultProps()} />)
    await user.click(screen.getByText('+ New label'))
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: '+ New label' })).toHaveFocus()
  })

  it('the cancel button of the new-label input has an accessible name and returns focus (#2036)', async () => {
    const user = userEvent.setup()
    render(<CardDetail {...defaultProps()} />)
    await user.click(screen.getByText('+ New label'))
    await user.click(screen.getByRole('button', { name: 'Cancel new label' }))
    expect(screen.getByRole('button', { name: '+ New label' })).toHaveFocus()
  })

  it('a successful label create returns focus to the + New label trigger (#2036)', async () => {
    const { createLabel } = await import('../api/boards')
    ;(createLabel as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, uid: 'x', name: 'Urgent', color: '#ff0000' })
    const user = userEvent.setup()
    render(<CardDetail {...defaultProps()} />)
    await user.click(screen.getByText('+ New label'))
    await user.type(screen.getByRole('textbox', { name: 'New label name' }), 'Urgent{Enter}')
    await waitFor(() => expect(screen.getByRole('button', { name: '+ New label' })).toHaveFocus())
  })

  it('a custom color creates a named label only on Apply, worded "Create label" (#2095)', async () => {
    const { createLabel } = await import('../api/boards')
    const mockCreate = createLabel as ReturnType<typeof vi.fn>
    mockCreate.mockClear()
    mockCreate.mockResolvedValue({ id: 99, uid: 'x', name: 'Plum', color: '#AA00CC' })
    const user = userEvent.setup()
    render(<CardDetail {...defaultProps()} />)
    await user.click(screen.getByText('+ New label'))
    await user.type(screen.getByRole('textbox', { name: 'New label name' }), 'Plum')
    await user.click(screen.getByRole('button', { name: 'Choose custom color' }))
    fireEvent.input(screen.getByRole('textbox', { name: 'Hex value' }), { target: { value: '#aa00cc' } })
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Hue' }), { key: 'ArrowRight', keyCode: 39 })
    expect(mockCreate).not.toHaveBeenCalled()
    fireEvent.input(screen.getByRole('textbox', { name: 'Hex value' }), { target: { value: '#aa00cc' } })
    await user.click(screen.getByRole('button', { name: 'Create label' }))
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1))
    expect(mockCreate).toHaveBeenCalledWith(expect.anything(), { name: 'Plum', color: '#AA00CC' })
  })

  it('a custom color with no label name yet only sets the draft color, worded "Apply" (#2095)', async () => {
    const { createLabel } = await import('../api/boards')
    const mockCreate = createLabel as ReturnType<typeof vi.fn>
    mockCreate.mockClear()
    const user = userEvent.setup()
    render(<CardDetail {...defaultProps()} />)
    await user.click(screen.getByText('+ New label'))
    await user.click(screen.getByRole('button', { name: 'Choose custom color' }))
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    expect(mockCreate).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'New label name' })).toBeInTheDocument()
  })

  it('Escape in the custom color panel closes only the panel, not the label row or the card (#2095)', async () => {
    const props = defaultProps()
    const user = userEvent.setup()
    render(<CardDetail {...props} />)
    await user.click(screen.getByText('+ New label'))
    await user.click(screen.getByRole('button', { name: 'Choose custom color' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Custom color' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'New label name' })).toBeInTheDocument()
    expect(props.onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Choose custom color' })).toHaveFocus()
  })

  it('Escape in the title input reverts it without closing the panel; the next Escape closes it (#2036)', async () => {
    const props = defaultProps()
    const user = userEvent.setup()
    render(<CardDetail {...props} />)
    const title = screen.getByDisplayValue('Test Card')
    await user.click(title)
    await user.keyboard('half typed')
    await user.keyboard('{Escape}')
    expect(screen.getByDisplayValue('Test Card')).not.toHaveFocus()
    // #2082: focus lands on the panel, never <body>.
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    // flushSync before blur: the blur handler must not save the half-typed title.
    expect(mockUpdateCard).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape in a text custom-field input reverts it without closing the panel (#2036)', async () => {
    const props = defaultProps()
    props.board = makeBoard({
      custom_field_definitions: [{
        id: 6, uid: 'cfuid006', name: 'Notes', field_type: 'text',
        choices: [], position: 0, show_on_card: false, is_required: false,
        help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '',
      }],
    })
    props.card = makeCard({ custom_field_values: [{ field_definition: 6, value: 'saved' }] })
    const user = userEvent.setup()
    render(<CardDetail {...props} />)
    const input = screen.getByDisplayValue('saved')
    await user.click(input)
    await user.keyboard('x')
    await user.keyboard('{Escape}')
    expect(screen.getByDisplayValue('saved')).not.toHaveFocus()
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    expect(props.onClose).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape with no label input open still closes the panel (#1972)', async () => {
    const props = defaultProps()
    render(<CardDetail {...props} />)
    await userEvent.setup().keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape closes the bulk-add overlay first, without closing the card panel (#1376)', async () => {
    const props = defaultProps()
    const user = userEvent.setup()
    render(<CardDetail {...props} />)
    await user.click((await revealChecklist(), screen.getByText('Bulk')))
    expect(screen.getByText('Add checklist items')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByText('Add checklist items')).not.toBeInTheDocument()
    expect(props.onClose).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape with focus on a bulk-add dialog button closes only the dialog (#1891)', async () => {
    const props = defaultProps()
    const user = userEvent.setup()
    render(<CardDetail {...props} />)
    for (const name of ['Cancel', 'Add items']) {
      await user.click((await revealChecklist(), screen.getByText('Bulk')))
      const btn = screen.getByRole('button', { name })
      btn.focus()
      expect(btn).toHaveFocus()
      await user.keyboard('{Escape}')
      expect(screen.queryByText('Add checklist items')).not.toBeInTheDocument()
      expect(props.onClose).not.toHaveBeenCalled()
    }
    await user.keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('closing the bulk-add dialog by clicking its backdrop clears a stale error (#1891)', async () => {
    mockAddChecklistItem.mockRejectedValueOnce(new Error('server error'))
    render(<CardDetail {...defaultProps()} />)
    const user = userEvent.setup()
    await user.click((await revealChecklist(), screen.getByText('Bulk')))
    await user.type(screen.getByPlaceholderText(/Buy milk/), 'One')
    await user.click(screen.getByRole('button', { name: 'Add items' }))
    await waitFor(() => expect(filledAlert()).toBeInTheDocument())
    // The backdrop is the dialog's aria-hidden previous sibling.
    fireEvent.click(screen.getByRole('dialog', { name: 'Add checklist items' }).previousElementSibling as Element)
    expect(screen.queryByText('Add checklist items')).not.toBeInTheDocument()
    // The error also renders beside the Bulk button once the dialog is closed, so a
    // stale message would be visible here.
    expect(screen.queryByText(/Added 0 of 1|failed|Could not/)).not.toBeInTheDocument()
  })

  it('Escape closes an open multi-select field menu first, without closing the card panel (#1391)', async () => {
    const props = defaultProps()
    props.board = makeBoard({
      custom_field_definitions: [{
        id: 5, uid: 'cfuid005', name: 'Platforms', field_type: 'multi_select',
        choices: ['web', 'ios'], position: 0, show_on_card: false, is_required: false,
        help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '',
      }],
    })
    // A stored value opens the Custom fields section automatically.
    props.card = makeCard({ custom_field_values: [{ field_definition: 5, value: '["web"]' }] })
    const user = userEvent.setup()
    render(<CardDetail {...props} />)
    await user.click(screen.getByRole('button', { name: 'web, Platforms' }))
    expect(screen.getByRole('listbox', { name: 'Platforms' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: 'Platforms' })).not.toBeInTheDocument()
    expect(props.onClose).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  // #3508: closing the card saves the picks of an open list, and the alert that would say it failed closes too.
  it('says in a toast that picks saved by closing the card were refused (#3508)', async () => {
    const props = defaultProps()
    props.board = makeBoard({
      custom_field_definitions: [{
        id: 5, uid: 'cfuid005', name: 'Platforms', field_type: 'multi_select',
        choices: ['web', 'ios'], position: 0, show_on_card: false, is_required: false,
        help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '',
      }],
    })
    props.card = makeCard({ custom_field_values: [{ field_definition: 5, value: '["web"]' }] })
    const view = render(<ToastProvider><CardDetail {...props} /></ToastProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'web, Platforms' }))
    fireEvent.mouseDown(screen.getByRole('option', { name: 'ios' }))
    mockUpdateCard.mockRejectedValueOnce(new Error('offline'))
    await act(async () => { view.rerender(<ToastProvider><div /></ToastProvider>) })
    expect(mockUpdateCard).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { custom_field_values: [{ field_definition: 5, value: '["web","ios"]' }] })
    expect(await screen.findByText('Platforms not saved on “Test Card”')).toBeInTheDocument()
    view.unmount()
    // A built-in field is named too, so two that fail are two messages.
    const again = render(<ToastProvider><CardDetail {...defaultProps()} /></ToastProvider>)
    mockUpdateCard.mockRejectedValueOnce(new Error('offline'))
    const title = screen.getByDisplayValue('Test Card')
    fireEvent.change(title, { target: { value: 'New name' } })
    fireEvent.blur(title)
    again.rerender(<ToastProvider><div /></ToastProvider>)
    expect(await screen.findByText('Title not saved on “Test Card”')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent('Check your connection and try again.')
  })

  // #3508: a tab switch or a collapsed section unmounts the editor while the card stays open, so the editor's own
  // error line is gone by the time its save fails. The alert in the card's header says it then, once, by field name.
  describe('a save that fails once its editor is gone while the card stays open (#3508)', () => {
    const fieldDef = (id: number, name: string, field_type: 'multi_select' | 'text', choices: string[] = []) => ({
      id, uid: `cfuid00${id}`, name, field_type, choices, position: 0, show_on_card: false, is_required: false,
      help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '',
    })
    const fieldSet = { id: 1, uid: 'fsuid0000001', name: 'Release', description: null, position: 0, default_size: 'expanded' as const, scope: 'all' as const, swimlanes: [], field_ids: [5], created_at: '' }
    const OFFLINE = 'Check your connection and try again.'
    // A collapsed field set is remembered in localStorage (useFieldSetSizePref): keep it out of the next test.
    let keysBefore: string[] = []
    beforeEach(() => { keysBefore = Object.keys(localStorage) })
    afterEach(() => { for (const key of Object.keys(localStorage)) if (!keysBefore.includes(key)) localStorage.removeItem(key) })
    /** The next save stays unanswered until the returned function rejects it. */
    const refuseLater = () => {
      let refuse = () => {}
      mockUpdateCard.mockImplementationOnce(() => new Promise((_, reject) => { refuse = () => reject(new Error('offline')) }))
      return () => act(async () => { refuse() })
    }
    /** Every place that says a save failed: the header alert, an editor's own line, a toast. */
    const failureLines = () => (document.body.textContent ?? '').match(/Couldn't save|not saved|Failed to save/g) ?? []
    const switchTab = (name: RegExp) => fireEvent.click(screen.getByRole('tab', { name }))
    const renderWith = (definition: ReturnType<typeof fieldDef>, value: string, sets?: typeof fieldSet[]) => {
      const props = defaultProps()
      props.board = makeBoard({ custom_field_definitions: [definition], custom_field_sets: sets })
      props.card = makeCard({ custom_field_values: [{ field_definition: definition.id, value }] })
      return render(<ToastProvider><CardDetail {...props} /></ToastProvider>)
    }
    /** Ticks "ios" and closes the list, which saves the picks; the answer is held back. */
    const pickAndClose = () => {
      fireEvent.click(screen.getByRole('button', { name: 'web, Platforms' }))
      fireEvent.mouseDown(screen.getByRole('option', { name: 'ios' }))
      const refuse = refuseLater()
      fireEvent.mouseDown(document.body)
      return refuse
    }

    it.each([
      ['the Custom fields section is collapsed', undefined, () => fireEvent.click(screen.getByRole('button', { name: /^Custom fields/ }))],
      ['the tab is switched', undefined, () => switchTab(/Comments/)],
      ['its field set is collapsed', [fieldSet], () => fireEvent.click(screen.getByRole('button', { name: /^Release/, expanded: true }))],
      ['the tab is switched away from its field set', [fieldSet], () => switchTab(/Comments/)],
    ])('multi-select picks are reported in the header when %s', async (_name, sets, leave) => {
      renderWith(fieldDef(5, 'Platforms', 'multi_select', ['web', 'ios']), '["web"]', sets)
      const refuse = pickAndClose()
      leave()
      expect(mockUpdateCard).toHaveBeenCalledTimes(1)
      await refuse()
      expect(screen.getByTestId('card-field-save-error')).toHaveTextContent(`Couldn't save Platforms. ${OFFLINE}`)
      expect(failureLines()).toHaveLength(1)
    })

    it('a text field saved by switching tab is reported in the header, until a later save of that field lands', async () => {
      renderWith(fieldDef(6, 'Notes', 'text'), 'old')
      const refuse = refuseLater()
      const input = screen.getByDisplayValue('old')
      input.focus()
      fireEvent.change(input, { target: { value: 'new' } })
      switchTab(/Comments/)
      expect(mockUpdateCard).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { custom_field_values: [{ field_definition: 6, value: 'new' }] })
      await refuse()
      expect(screen.getByTestId('card-field-save-error')).toHaveTextContent(`Couldn't save Notes. ${OFFLINE}`)
      expect(failureLines()).toHaveLength(1)
      switchTab(/^Card/)
      const again = screen.getByDisplayValue('old')
      fireEvent.change(again, { target: { value: 'newer' } })
      fireEvent.blur(again)
      await waitFor(() => expect(screen.queryByTestId('card-field-save-error')).toBeNull())
      expect(mockUpdateCard).toHaveBeenCalledTimes(2)
    })

    it('the header alert gives way to the editor\'s own line when the field fails again with its editor open', async () => {
      renderWith(fieldDef(5, 'Platforms', 'multi_select', ['web', 'ios']), '["web"]')
      const refuse = pickAndClose()
      switchTab(/Comments/)
      await refuse()
      expect(screen.getByTestId('card-field-save-error')).toHaveTextContent("Couldn't save Platforms.")
      switchTab(/^Card/)
      const refuseAgain = pickAndClose()
      await refuseAgain()
      expect(screen.queryByTestId('card-field-save-error')).toBeNull()
      expect(screen.getByText("Couldn't save Platforms. Try again.")).toBeInTheDocument()
    })

    it('with the editor still open, only its own line reports the failure', async () => {
      renderWith(fieldDef(5, 'Platforms', 'multi_select', ['web', 'ios']), '["web"]')
      const refuse = pickAndClose()
      await refuse()
      expect(screen.getByText("Couldn't save Platforms. Try again.")).toBeInTheDocument()
      expect(screen.queryByTestId('card-field-save-error')).toBeNull()
      expect(screen.queryByText(/not saved on/)).toBeNull()
    })

    it('with the card closed too, only the toast reports the failure', async () => {
      const view = renderWith(fieldDef(5, 'Platforms', 'multi_select', ['web', 'ios']), '["web"]')
      const refuse = pickAndClose()
      view.rerender(<ToastProvider><div /></ToastProvider>)
      await refuse()
      // findByText fails on two matches, so this is also "one toast".
      expect(await screen.findByText('Platforms not saved on “Test Card”')).toBeInTheDocument()
    })

    it('a field whose save lands does not clear the alert about another field', async () => {
      const props = defaultProps()
      props.board = makeBoard({ custom_field_definitions: [fieldDef(6, 'Notes', 'text'), { ...fieldDef(7, 'Owner note', 'text'), position: 1 }] })
      props.card = makeCard({ custom_field_values: [{ field_definition: 6, value: 'old' }, { field_definition: 7, value: 'other' }] })
      render(<ToastProvider><CardDetail {...props} /></ToastProvider>)
      const refuse = refuseLater()
      const input = screen.getByDisplayValue('old')
      input.focus()
      fireEvent.change(input, { target: { value: 'new' } })
      switchTab(/Comments/)
      await refuse()
      switchTab(/^Card/)
      const other = screen.getByDisplayValue('other')
      fireEvent.change(other, { target: { value: 'changed' } })
      fireEvent.blur(other)
      await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(2))
      await act(async () => {})
      expect(screen.getByTestId('card-field-save-error')).toHaveTextContent("Couldn't save Notes.")
    })
  })

  it('renders checklist progress when items exist', async () => {
    const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
    mockGetChecklist.mockResolvedValue([
      { id: 1, text: 'Item 1', is_checked: true, position: 0 },
      { id: 2, text: 'Item 2', is_checked: false, position: 1 },
    ])
    render(<CardDetail {...defaultProps()} />)
    await waitFor(() => {
      expect(screen.getByText('Item 1')).toBeInTheDocument()
      expect(screen.getByText('Item 2')).toBeInTheDocument()
      // The checklist heading and the Progress section heading (#2905, #3175) both carry it; the
      // chip row is not shown on a card that fits.
      expect(screen.getAllByText('1/2')).toHaveLength(1)
      expect(screen.getByText('(1/2)')).toBeInTheDocument()
      expect(screen.getByTestId('card-section-toggle-progress')).toHaveTextContent('Progress (1/2)')
    })
  })

  describe('checklist ownership gating (#1943)', () => {
    const owner = { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' }
    const memberProps = (isModerator = false) => {
      const props = defaultProps()
      props.board = makeBoard({
        // #3089: the board owner may modify anyone's content, so this member is not it.
        owner: { id: 99, username: 'boardowner', display_name: 'Board Owner', avatar_url: '' },
        current_user_role: 'member',
        members: [{ id: 1, user: fakeUser, role: 'member', is_moderator: isModerator, joined_at: '' }],
      })
      return props
    }
    const items = [
      { id: 1, text: 'Mine', is_checked: false, position: 0, created_by: owner },
      { id: 2, text: 'Theirs', is_checked: false, position: 1, created_by: { ...owner, id: 7 } },
      { id: 3, text: 'Legacy', is_checked: false, position: 2, created_by: null },
    ]

    it('lets a plain member modify only items they created', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue(items)
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      await waitFor(() => expect(screen.getByText('Legacy')).toBeInTheDocument())
      const boxes = screen.getAllByRole('checkbox').filter((b) => (b as HTMLInputElement).type === 'checkbox')
      const checklistBoxes = boxes.slice(-3) as HTMLInputElement[]
      expect(checklistBoxes[0].disabled).toBe(false)
      expect(checklistBoxes[1].disabled).toBe(true)
      expect(checklistBoxes[2].disabled).toBe(true)
      // The reason is in the accessible name, not only the unfocusable title
      expect(
        screen.getByRole('checkbox', { name: 'Legacy. Only the creator or a moderator can modify this item' }),
      ).toBe(checklistBoxes[2])
      expect(checklistBoxes[0]).not.toHaveAttribute('aria-label')
      expect(screen.getAllByTitle('Remove item')).toHaveLength(1)
      // #3613: always drawn on touch, so it takes the 3:1 token.
      expect(screen.getByTitle('Remove item')).toHaveClass('text-fg-muted')
    })

    it('lets the demo visitor (plain member) modify items created by others', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue(items)
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />, { wrapper: flagsWrapper({ demo_mode: true }) })
      await waitFor(() => expect(screen.getByText('Legacy')).toBeInTheDocument())
      const checklistBoxes = screen.getAllByRole('checkbox').slice(-3) as HTMLInputElement[]
      expect(checklistBoxes.every((b) => !b.disabled)).toBe(true)
      expect(screen.getAllByTitle('Remove item')).toHaveLength(3)
    })

    it('lets a moderator modify every item including null-creator ones', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue(items)
      render(<CardDetail {...memberProps(true)} currentUser={fakeUser} />)
      await waitFor(() => expect(screen.getByText('Legacy')).toBeInTheDocument())
      expect(screen.getAllByTitle('Remove item')).toHaveLength(3)
    })
  })

  describe('checklist assignees, due dates and progress (#445)', () => {
    const owner = { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' }
    const memberProps = () => {
      const props = defaultProps()
      props.board = makeBoard({
        // #3089: the board owner may modify anyone's content, so this member is not it.
        owner: { id: 99, username: 'boardowner', display_name: 'Board Owner', avatar_url: '' },
        current_user_role: 'member',
        members: [{ id: 1, user: fakeUser, role: 'member', is_moderator: false, joined_at: '' }],
      })
      return props
    }
    const mine = { id: 1, text: 'Mine', is_checked: false, position: 0, created_by: owner, assignee: null, due_date: null }
    const theirs = { id: 2, text: 'Theirs', is_checked: true, position: 1, created_by: { ...owner, id: 7 }, assignee: null, due_date: null }

    it('assigns an item through the member picker and updates the face fields', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([mine, theirs])
      mockUpdateChecklistItem.mockResolvedValue({ ...mine, assignee: fakeUser })
      const props = memberProps()
      render(<CardDetail {...props} currentUser={fakeUser} />)
      fireEvent.click(await screen.findByRole('button', { name: 'Assign Mine' }))
      const list = screen.getByRole('list', { name: 'Assignee for Mine' })
      const [unassigned, jane] = within(list).getAllByRole('button')
      // The current value ("Unassigned") is pressed, checked and focused first.
      expect(unassigned).toHaveAttribute('aria-pressed', 'true')
      expect(unassigned).toHaveFocus()
      expect(within(unassigned).getByTestId('checklist-assignee-check')).toBeInTheDocument()
      fireEvent.keyDown(unassigned, { key: 'ArrowDown' })
      expect(jane).toHaveFocus()
      fireEvent.keyDown(jane, { key: 'ArrowUp' })
      expect(unassigned).toHaveFocus()
      fireEvent.click(jane)
      await waitFor(() => expect(mockUpdateChecklistItem).toHaveBeenCalledWith(props.board.id, props.card.id, 1, { assignee_id: fakeUser.id }))
      expect(await screen.findByRole('button', { name: /^(\w+, )?Assigned to .+\. Change assignee for Mine$/ })).toBeInTheDocument()
      expect(props.onUpdated).toHaveBeenLastCalledWith(expect.objectContaining({
        checklist_open_assignee_ids: [fakeUser.id], checklist_open_due_dates: [],
      }), { patched: true }) // A count on the live card, not a saved card with a version of its own (#3508).
    })

    it('sets a due date with the native date input', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([mine])
      mockUpdateChecklistItem.mockResolvedValue({ ...mine, due_date: '2026-11-18' })
      const props = memberProps()
      render(<CardDetail {...props} currentUser={fakeUser} />)
      fireEvent.click(await screen.findByRole('button', { name: 'Set due date for Mine' }))
      const input = screen.getByLabelText('Set due date for Mine') as HTMLInputElement
      expect(input.type).toBe('date')
      fireEvent.change(input, { target: { value: '2026-11-18' } })
      fireEvent.blur(input)
      await waitFor(() => expect(mockUpdateChecklistItem).toHaveBeenCalledWith(props.board.id, props.card.id, 1, { due_date: '2026-11-18' }))
      expect(await screen.findByRole('button', { name: /^Due November 18(, overdue)?\. Change due date for Mine$/ })).toHaveTextContent('Nov 18')
    })

    it('omits both controls on an item the member did not create (R2)', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([mine, theirs])
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      expect(await screen.findByRole('button', { name: 'Assign Mine' })).toBeEnabled()
      expect(screen.queryByRole('button', { name: 'Assign Theirs' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Set due date for Theirs' })).toBeNull()
    })

    it('shows set values on a read-only item as plain text, not dimmed buttons', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([mine, { ...theirs, is_checked: false, assignee: fakeUser, due_date: '2020-01-02' }])
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      await screen.findByRole('button', { name: 'Assign Mine' })
      expect(screen.queryByRole('button', { name: /Change assignee for Theirs/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /Change due date for Theirs/ })).toBeNull()
      expect(screen.getByText(/^Assigned to .+$/, { selector: '.sr-only' })).toBeInTheDocument()
      const due = screen.getByText('Due January 2, overdue', { selector: '.sr-only' })
      expect(due.parentElement).toHaveClass('text-danger')
      expect(due.parentElement).toHaveAttribute('title', 'Due January 2, overdue')
    })

    it('commits a due date on Enter and abandons it on Escape', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([mine])
      mockUpdateChecklistItem.mockResolvedValue({ ...mine, due_date: '2026-11-20' })
      const props = memberProps()
      render(<CardDetail {...props} currentUser={fakeUser} />)
      fireEvent.click(await screen.findByRole('button', { name: 'Set due date for Mine' }))
      let input = screen.getByLabelText('Set due date for Mine') as HTMLInputElement
      fireEvent.change(input, { target: { value: '2026-11-19' } })
      fireEvent.keyDown(input, { key: 'Escape' })
      fireEvent.blur(input)
      expect(screen.queryByLabelText('Set due date for Mine', { selector: 'input' })).toBeNull()
      expect(mockUpdateChecklistItem).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Set due date for Mine' }))
      input = screen.getByLabelText('Set due date for Mine') as HTMLInputElement
      fireEvent.change(input, { target: { value: '2026-11-20' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() => expect(mockUpdateChecklistItem).toHaveBeenCalledWith(props.board.id, props.card.id, 1, { due_date: '2026-11-20' }))
    })

    it('collapses an empty checklist into the Add row; its Checklist button opens the block and focuses the input (#3305)', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([])
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      // While the read is pending the block shows (loading is never empty).
      expect(screen.getByTestId('card-checklist-block')).toBeInTheDocument()
      const row = await screen.findByTestId('card-add-row')
      expect(screen.queryByTestId('card-checklist-block')).toBeNull()
      expect(screen.queryByRole('textbox', { name: 'Add checklist item' })).toBeNull()
      fireEvent.click(within(row).getByRole('button', { name: 'Checklist' }))
      const input = (await revealChecklist(), screen.getByRole('textbox', { name: 'Add checklist item' }))
      expect(input).toHaveFocus()
      expect(screen.getByRole('button', { name: /^Checklist/, expanded: true })).toBeInTheDocument()
      expect(screen.queryByText('No checklist items yet.')).toBeNull()
      expect(within(screen.getByTestId('card-add-row')).queryByRole('button', { name: 'Checklist' })).toBeNull()
    })

    // #2542: a static hint at the point of choice between a checklist item and a child card.
    it('describes the add input with a hint that does not mention children when the card cannot have them', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([])
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      const input = (await revealChecklist(), screen.getByRole('textbox', { name: 'Add checklist item' }))
      const hint = screen.getByTestId('checklist-hint')
      expect(hint).toHaveTextContent(/^Steps for this card only\.$/)
      expect(hint.parentElement).toHaveClass('text-xs', 'text-fg-muted')
      expect(input).toHaveAttribute('aria-describedby', hint.id)
      expect(input).toHaveAccessibleDescription('Steps for this card only.')
      // Static text: no link or button inside it, so it adds no tab stop.
      expect(hint.querySelector('a, button, [tabindex]')).toBeNull()
    })

    it('points to the Children tab when the card can have children', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([])
      const props = memberProps()
      props.board = { ...props.board, cards_can_have_children: true }
      render(<CardDetail {...props} currentUser={fakeUser} />)
      const input = (await revealChecklist(), screen.getByRole('textbox', { name: 'Add checklist item' }))
      expect(input).toHaveAccessibleDescription('Steps for this card only. For work with its own workflow on another board, use the Children tab.')
    })

    it('shows the failure copy when the assign is refused', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([mine])
      mockUpdateChecklistItem.mockRejectedValue(new Error('400'))
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      fireEvent.click(await screen.findByRole('button', { name: 'Assign Mine' }))
      fireEvent.click(within(screen.getByRole('list', { name: 'Assignee for Mine' })).getAllByRole('button')[1])
      expect(await screen.findByText('Failed to assign checklist item. Please try again.')).toBeInTheDocument()
    })

    const assignMine = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Assign Mine' }))
      fireEvent.click(within(screen.getByRole('list', { name: 'Assignee for Mine' })).getAllByRole('button')[1])
    }

    it.each([
      ['assignee', 'Failed to assign checklist item. Someone else changed it at the same time.'],
      ['due date', 'Failed to set checklist item due date. Someone else changed it at the same time.'],
    ])('says why when the %s was changed elsewhere (#3523)', async (field, message) => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([mine])
      mockUpdateChecklistItem.mockRejectedValue(new ChangedElsewhereError())
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      if (field === 'assignee') await assignMine()
      else {
        fireEvent.click(await screen.findByRole('button', { name: 'Set due date for Mine' }))
        const input = screen.getByLabelText('Set due date for Mine')
        fireEvent.change(input, { target: { value: '2030-01-02' } })
        fireEvent.blur(input)
      }
      expect(await screen.findByText(message)).toBeInTheDocument()
    })

    it.each([
      ['has landed', () => Promise.resolve()],
      ['is still on its way', () => new Promise(() => {})],
    ])('says nothing about a save that fails for an item whose delete %s (#3523)', async (_, deletion) => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([mine])
      let refuse = () => {}
      mockUpdateChecklistItem.mockReturnValue(new Promise((_r, reject) => { refuse = () => reject(new Error('404')) }))
      mockDeleteChecklistItem.mockImplementation(deletion)
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      await assignMine()
      await act(async () => { fireEvent.click(screen.getByTitle('Remove item')) })
      await act(async () => { refuse() })
      expect(screen.queryByText(/Failed to assign/)).toBeNull()
    })

    it.each([
      ['says nothing when the newer one is saved', true],
      ['shows the error when the newer one is refused too', false],
    ])('after a pick is refused with a newer one waiting, %s (#3523)', async (_, saved) => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([mine])
      const answers: { land: () => void; refuse: () => void }[] = []
      mockUpdateChecklistItem.mockImplementation(() => new Promise((resolve, reject) => {
        answers.push({ land: () => resolve({ ...mine, assignee: fakeUser }), refuse: () => reject(new Error('500')) })
      }))
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      await assignMine()
      // Back to Unassigned while the first pick is on its way.
      fireEvent.click(screen.getByRole('button', { name: 'Assign Mine' }))
      fireEvent.click(within(screen.getByRole('list', { name: 'Assignee for Mine' })).getAllByRole('button')[0])
      expect(answers).toHaveLength(2)
      await act(async () => { answers[0].refuse() })
      expect(screen.queryByText(/Failed to assign/)).toBeNull()
      await act(async () => { if (saved) answers[1].land(); else answers[1].refuse() })
      expect(screen.queryAllByText('Failed to assign checklist item. Please try again.')).toHaveLength(saved ? 0 : 1)
    })

    it('keeps the delete error when the delete itself fails while a save is waiting (#3523)', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([mine])
      let land = () => {}
      mockUpdateChecklistItem.mockReturnValue(new Promise((resolve) => { land = () => resolve({ ...mine, assignee: fakeUser }) }))
      mockDeleteChecklistItem.mockRejectedValue(new Error('500'))
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      await assignMine()
      await act(async () => { fireEvent.click(screen.getByTitle('Remove item')) })
      await act(async () => { land() })
      expect(screen.getByText('Could not delete item.')).toBeInTheDocument()
    })

    it('marks an overdue unchecked item in the row', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...mine, due_date: '2020-01-02' }])
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      const due = await screen.findByRole('button', { name: 'Due January 2, overdue. Change due date for Mine' })
      expect(due).toHaveClass('text-danger')
      expect(due).toHaveTextContent('⚑ Jan 2')
    })

    it('shows progress and a session-only Hide completed toggle', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([mine, theirs])
      render(<CardDetail {...memberProps()} currentUser={fakeUser} />)
      const bar = await screen.findByRole('progressbar', { name: 'Checklist progress' })
      expect(bar).toHaveAttribute('aria-valuenow', '1')
      expect(bar).toHaveAttribute('aria-valuemax', '2')
      const toggle = screen.getByRole('button', { name: 'Hide completed' })
      expect(toggle).toHaveAttribute('aria-pressed', 'false')
      expect(within(toggle).queryByTestId('active-mark')).toBeNull()
      // #2673: idle holds the check's room as symmetric padding
      expect(toggle.className).toMatch(/\bpx-3\b/)
      expect(toggle.className).not.toMatch(/\bpx-1\b/)
      fireEvent.click(toggle)
      expect(toggle).toHaveAttribute('aria-pressed', 'true')
      expect(within(toggle).getByTestId('active-mark')).toBeInTheDocument()
      expect(toggle.className).toMatch(/\bpx-1\b/)
      expect(toggle.className).not.toMatch(/\bpx-3\b/)
      expect(screen.getByText('1 completed hidden')).toBeInTheDocument()
      expect(screen.queryByText('Theirs')).toBeNull()
      fireEvent.click(toggle)
      expect(screen.getByText('Theirs')).toBeInTheDocument()
    })
  })

  it('renders attachments when present', async () => {
    const mockGetAttachments = getCardAttachments as ReturnType<typeof vi.fn>
    mockGetAttachments.mockResolvedValue([
      { id: 1, filename: 'design.png', size: 2048, url: '/files/1', uploaded_by: fakeUser, uploaded_at: '2026-01-01' },
    ])
    render(<CardDetail {...defaultProps()} />)
    await waitFor(() => {
      expect(screen.getByText('design.png')).toBeInTheDocument()
    })
  })

  it('checklist section collapses and hides items when toggle clicked', async () => {
    const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
    mockGetChecklist.mockResolvedValue([
      { id: 1, text: 'Item A', is_checked: false, position: 0 },
    ])
    render(<CardDetail {...defaultProps()} />)
    await waitFor(() => expect(screen.getByText('Item A')).toBeInTheDocument())
    // Click the Checklist toggle to collapse
    await userEvent.setup().click(screen.getByText('Checklist'))
    expect(screen.queryByText('Item A')).not.toBeInTheDocument()
  })

  it('checklist section starts collapsed when empty', async () => {
    // getChecklist returns [] by default in beforeEach
    render(<CardDetail {...defaultProps()} />)
    // The checklist items list is not shown (empty) — add-item input is still present
    await waitFor(() => expect(screen.queryByText('1/1')).not.toBeInTheDocument())
    expect((await revealChecklist(), screen.getByPlaceholderText('Add item (Enter)…'))).toBeInTheDocument()
  })

  it('renders mention highlights in comments', async () => {
    rememberCardDetailTab('comments')
    const mockGetComments = getCardComments as ReturnType<typeof vi.fn>
    mockGetComments.mockResolvedValue([
      { id: 1, author: fakeUser, body: 'Hey @jdoe check this', created_at: new Date().toISOString(), updated_at: '' },
    ])
    render(<CardDetail {...defaultProps()} />)
    await waitFor(() => {
      expect(screen.getByText('@jdoe')).toBeInTheDocument()
    })
  })

  it('clicking Delete card shows confirmation modal, not window.confirm', async () => {
    render(<CardDetail {...defaultProps()} />)
    fireEvent.click(screen.getByText('Delete card'))
    expect(screen.getByText('Delete this card?')).toBeInTheDocument()
    expect(screen.getByText('Cancel')).toBeInTheDocument()
    // Confirm button in modal
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  })

  it('cancelling delete confirmation closes the modal without calling deleteCard', async () => {
    const { deleteCard } = await import('../api/cards')
    render(<CardDetail {...defaultProps()} />)
    fireEvent.click(screen.getByText('Delete card'))
    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.queryByText('Delete this card?')).not.toBeInTheDocument()
    expect(deleteCard).not.toHaveBeenCalled()
  })

  it('clicking Archive card shows confirmation modal, not window.confirm', async () => {
    render(<CardDetail {...defaultProps()} />)
    await waitForSheetLoaded()
    fireEvent.click(screen.getByText('Archive card'))
    expect(screen.getByText('Archive this card?')).toBeInTheDocument()
  })

  it('save() handles API failure without crashing', async () => {
    const { updateCard } = await import('../api/cards')
    const mockUpdateCard = updateCard as ReturnType<typeof vi.fn>
    mockUpdateCard.mockRejectedValueOnce(new Error('Network error'))
    const props = defaultProps()
    render(<CardDetail {...props} />)
    const titleInput = screen.getByDisplayValue('Test Card')
    fireEvent.change(titleInput, { target: { value: 'Changed title' } })
    fireEvent.blur(titleInput)
    await waitFor(() => {
      // updateCard was called; component stays mounted with no crash
      expect(mockUpdateCard).toHaveBeenCalledWith(expect.anything(), expect.anything(), { title: 'Changed title' })
    })
  })

  describe('checklist tile count sync (#330)', () => {
    it('checking an item calls onUpdated with correct checklist_done count (Bug 1)', async () => {
      const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
      mockGetChecklist.mockResolvedValue([
        { id: 1, text: 'Item 1', is_checked: false, position: 0 },
        { id: 2, text: 'Item 2', is_checked: false, position: 1 },
      ])
      mockUpdateChecklistItem.mockResolvedValue({ id: 1, text: 'Item 1', is_checked: true, position: 0 })
      const props = defaultProps()
      render(<CardDetail {...props} />)
      await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
      await userEvent.setup().click(screen.getAllByRole('checkbox')[0])
      await waitFor(() => {
        // onUpdated should receive the recalculated count from actual checklist state,
        // not a stale delta from localCard.checklist_done
        const calls = (props.onUpdated as ReturnType<typeof vi.fn>).mock.calls
        const lastCall = calls[calls.length - 1][0]
        expect(lastCall.checklist_done).toBe(1)
        expect(lastCall.checklist_total).toBe(2)
      })
    })

    it('rapid successive checks produce correct final count (Bug 2 — no stale revert)', async () => {
      const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
      mockGetChecklist.mockResolvedValue([
        { id: 1, text: 'Item 1', is_checked: false, position: 0 },
        { id: 2, text: 'Item 2', is_checked: false, position: 1 },
      ])
      mockUpdateChecklistItem
        .mockResolvedValueOnce({ id: 1, text: 'Item 1', is_checked: true, position: 0 })
        .mockResolvedValueOnce({ id: 2, text: 'Item 2', is_checked: true, position: 1 })
      const props = defaultProps()
      render(<CardDetail {...props} />)
      await waitFor(() => expect(screen.getByText('Item 2')).toBeInTheDocument())
      const checkboxes = screen.getAllByRole('checkbox')
      await userEvent.setup().click(checkboxes[0])
      await userEvent.setup().click(checkboxes[1])
      await waitFor(() => {
        const calls = (props.onUpdated as ReturnType<typeof vi.fn>).mock.calls
        const lastCall = calls[calls.length - 1][0]
        // Both items checked — final count must be 2, not 1 (the stale-delta value)
        expect(lastCall.checklist_done).toBe(2)
        expect(lastCall.checklist_total).toBe(2)
      })
    })

    it('a second tick while the first is still saving goes through, and both stay checked (#3367)', async () => {
      const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
      mockGetChecklist.mockResolvedValue([
        { id: 1, text: 'Item 1', is_checked: false, position: 0 },
        { id: 2, text: 'Item 2', is_checked: false, position: 1 },
      ])
      // Deferred: the first save is still pending when the second tick lands, so the calls overlap.
      let resolveFirst!: (v: unknown) => void
      let resolveSecond!: (v: unknown) => void
      mockUpdateChecklistItem
        .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r }))
        .mockImplementationOnce(() => new Promise((r) => { resolveSecond = r }))
      const props = defaultProps()
      render(<CardDetail {...props} />)
      await waitFor(() => expect(screen.getByText('Item 2')).toBeInTheDocument())
      const checkboxes = screen.getAllByRole('checkbox')
      fireEvent.click(checkboxes[0])
      fireEvent.click(checkboxes[1])
      expect(mockUpdateChecklistItem).toHaveBeenCalledTimes(2)
      expect(mockUpdateChecklistItem).toHaveBeenNthCalledWith(2, props.board.id, props.card.id, 2, { is_checked: true })
      // A repeat tick of an item whose save is in flight is still dropped.
      fireEvent.click(checkboxes[0])
      expect(mockUpdateChecklistItem).toHaveBeenCalledTimes(2)
      // Resolve out of order: the later answer must not undo the earlier item.
      await act(async () => { resolveSecond({ id: 2, text: 'Item 2', is_checked: true, position: 1 }) })
      await act(async () => { resolveFirst({ id: 1, text: 'Item 1', is_checked: true, position: 0 }) })
      const calls = (props.onUpdated as ReturnType<typeof vi.fn>).mock.calls
      expect(calls[calls.length - 1][0]).toMatchObject({ checklist_done: 2, checklist_total: 2 })
      await waitFor(() => screen.getAllByRole('checkbox').slice(0, 2).forEach((c) => expect(c).toBeChecked()))
    })

    it('assigning one item while another is being ticked keeps the tick (#3367)', async () => {
      const owner = { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' }
      const first = { id: 1, text: 'First', is_checked: false, position: 0, created_by: owner, assignee: null, due_date: null }
      const second = { id: 2, text: 'Second', is_checked: false, position: 1, created_by: owner, assignee: null, due_date: null }
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([first, second])
      let resolveTick!: (v: unknown) => void
      let resolveAssign!: (v: unknown) => void
      mockUpdateChecklistItem
        .mockImplementationOnce(() => new Promise((r) => { resolveTick = r }))
        .mockImplementationOnce(() => new Promise((r) => { resolveAssign = r }))
      const props = defaultProps()
      props.board = makeBoard({
        owner: { id: 99, username: 'boardowner', display_name: 'Board Owner', avatar_url: '' },
        current_user_role: 'member',
        members: [{ id: 1, user: fakeUser, role: 'member', is_moderator: false, joined_at: '' }],
      })
      render(<CardDetail {...props} currentUser={fakeUser} />)
      await waitFor(() => expect(screen.getByText('Second')).toBeInTheDocument())
      fireEvent.click(screen.getAllByRole('checkbox')[0])
      fireEvent.click(await screen.findByRole('button', { name: 'Assign Second' }))
      fireEvent.click(within(screen.getByRole('list', { name: 'Assignee for Second' })).getAllByRole('button')[1])
      expect(mockUpdateChecklistItem).toHaveBeenCalledTimes(2)
      // The tick lands first; the assignment answers after it, from a click that saw the unticked list.
      await act(async () => { resolveTick({ ...first, is_checked: true }) })
      await act(async () => { resolveAssign({ ...second, assignee: fakeUser }) })
      expect(screen.getAllByRole('checkbox')[0]).toBeChecked()
      const calls = (props.onUpdated as ReturnType<typeof vi.fn>).mock.calls
      expect(calls[calls.length - 1][0]).toMatchObject({ checklist_done: 1, checklist_total: 2, checklist_open_assignee_ids: [fakeUser.id] })
    })

    // The tick and the assignment each answer with the whole row, as it stood when that request ran:
    // whichever reply lands last must not wind back the other request's change.
    it.each(['tick first', 'assign first'] as const)('ticking and assigning the SAME item keeps both, replies in any order: %s (#3367)', async (order) => {
      const owner = { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' }
      const item = { id: 1, text: 'Only', is_checked: false, position: 0, created_by: owner, assignee: null, due_date: null }
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([item])
      let resolveTick!: (v: unknown) => void
      let resolveAssign!: (v: unknown) => void
      mockUpdateChecklistItem
        .mockImplementationOnce(() => new Promise((r) => { resolveTick = r }))
        .mockImplementationOnce(() => new Promise((r) => { resolveAssign = r }))
      const props = defaultProps()
      props.board = makeBoard({
        owner: { id: 99, username: 'boardowner', display_name: 'Board Owner', avatar_url: '' },
        current_user_role: 'member',
        members: [{ id: 1, user: fakeUser, role: 'member', is_moderator: false, joined_at: '' }],
      })
      render(<CardDetail {...props} currentUser={fakeUser} />)
      await waitFor(() => expect(screen.getByText('Only')).toBeInTheDocument())
      fireEvent.click(screen.getAllByRole('checkbox')[0])
      fireEvent.click(await screen.findByRole('button', { name: 'Assign Only' }))
      fireEvent.click(within(screen.getByRole('list', { name: 'Assignee for Only' })).getAllByRole('button')[1])
      expect(mockUpdateChecklistItem).toHaveBeenCalledTimes(2)
      // Each reply is the row as its own request left it: the tick's has no assignee, the assignment's is unticked.
      const tickReply = { ...item, is_checked: true }
      const assignReply = { ...item, assignee: fakeUser }
      if (order === 'tick first') {
        await act(async () => { resolveTick(tickReply) })
        await act(async () => { resolveAssign(assignReply) })
      } else {
        await act(async () => { resolveAssign(assignReply) })
        await act(async () => { resolveTick(tickReply) })
      }
      expect(screen.getAllByRole('checkbox')[0]).toBeChecked()
      const calls = (props.onUpdated as ReturnType<typeof vi.fn>).mock.calls
      expect(calls[calls.length - 1][0]).toMatchObject({ checklist_done: 1, checklist_total: 1 })
      expect(screen.getByRole('button', { name: /Change assignee for Only/ })).toBeInTheDocument()
    })

    it('deleting one item while another is being deleted removes both (#3367)', async () => {
      const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
      mockGetChecklist.mockResolvedValue([
        { id: 1, text: 'Item 1', is_checked: true, position: 0 },
        { id: 2, text: 'Item 2', is_checked: false, position: 1 },
        { id: 3, text: 'Item 3', is_checked: false, position: 2 },
      ])
      let resolveFirst!: (v: unknown) => void
      mockDeleteChecklistItem
        .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r }))
        .mockResolvedValueOnce(undefined)
      const props = defaultProps()
      render(<CardDetail {...props} />)
      await waitFor(() => expect(screen.getByText('Item 3')).toBeInTheDocument())
      const deleteButtons = screen.getAllByTitle('Remove item')
      fireEvent.click(deleteButtons[0])
      fireEvent.click(deleteButtons[1])
      expect(mockDeleteChecklistItem).toHaveBeenCalledTimes(2)
      await waitFor(() => expect(screen.queryByText('Item 2')).toBeNull())
      await act(async () => { resolveFirst(undefined) })
      expect(screen.queryByText('Item 1')).toBeNull()
      expect(screen.getByText('Item 3')).toBeInTheDocument()
      const calls = (props.onUpdated as ReturnType<typeof vi.fn>).mock.calls
      expect(calls[calls.length - 1][0]).toMatchObject({ checklist_done: 0, checklist_total: 1 })
    })

    it('deleting a checked item calls onUpdated with correct counts', async () => {
      const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
      mockGetChecklist.mockResolvedValue([
        { id: 1, text: 'Item 1', is_checked: true, position: 0 },
        { id: 2, text: 'Item 2', is_checked: false, position: 1 },
      ])
      mockDeleteChecklistItem.mockResolvedValue(undefined)
      const props = defaultProps()
      render(<CardDetail {...props} />)
      await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
      // Click the delete (×) button next to the first item
      const deleteButtons = screen.getAllByTitle('Remove item')
      await userEvent.setup().click(deleteButtons[0])
      await waitFor(() => {
        const calls = (props.onUpdated as ReturnType<typeof vi.fn>).mock.calls
        const lastCall = calls[calls.length - 1][0]
        expect(lastCall.checklist_total).toBe(1)
        expect(lastCall.checklist_done).toBe(0)
      })
    })
  })

  describe('load failure and checklist add rejection paths (#1375)', () => {
    it('shows a load error when the initial comments/attachments/checklist fetch fails', async () => {
      const mockGetComments = getCardComments as ReturnType<typeof vi.fn>
      mockGetComments.mockRejectedValueOnce(new Error('network error'))
      render(<CardDetail {...defaultProps()} />)
      await waitFor(() => expect(filledAlert()).toHaveTextContent(/failed to load/i))
    })

    // Error slots stay mounted and empty (#3381), so only alerts with a message count.
    const shownAlerts = () => filledAlerts().map((el) => el.textContent).filter(Boolean)

    it('does not show a load error when all three initial fetches succeed', async () => {
      render(<CardDetail {...defaultProps()} />)
      await waitFor(() => expect(getCardComments as ReturnType<typeof vi.fn>).toHaveBeenCalled())
      expect(shownAlerts()).toEqual([])
    })

    it('shows a load error when the refreshSignal-triggered refetch fails', async () => {
      const mockGetComments = getCardComments as ReturnType<typeof vi.fn>
      const props = defaultProps()
      // Initial mount load succeeds — the error must come from the refreshSignal
      // effect specifically, not leak over from the mount effect (#1375).
      const { rerender } = render(<CardDetail {...props} refreshSignal={0} />)
      await waitFor(() => expect(mockGetComments).toHaveBeenCalledTimes(1))
      expect(shownAlerts()).toEqual([])

      mockGetComments.mockRejectedValueOnce(new Error('network error'))
      rerender(<CardDetail {...props} refreshSignal={1} />)

      await waitFor(() => expect(shownAlerts()).toEqual([expect.stringMatching(/failed to load/i)]))

      // The next refresh succeeds, so the message goes.
      rerender(<CardDetail {...props} refreshSignal={2} />)
      await waitFor(() => expect(shownAlerts()).toEqual([]))
    })

    it('shows an inline error and keeps the typed text when adding a checklist item fails', async () => {
      mockAddChecklistItem.mockRejectedValueOnce(new Error('server error'))
      render(<CardDetail {...defaultProps()} />)
      const user = userEvent.setup()
      const input = (await revealChecklist(), screen.getByPlaceholderText('Add item (Enter)…'))
      await user.type(input, 'New task')
      await user.keyboard('{Enter}')

      expect(await screen.findByText('Could not add item.')).toBeInTheDocument()
      // The failed item never appears in the list.
      expect(screen.queryByText('New task')).not.toBeInTheDocument()
    })

    it('checklist add: a cap refusal shows the server detail (#2376)', async () => {
      mockAddChecklistItem.mockRejectedValueOnce({
        response: { status: 400, data: { code: 'checklist_quota_exceeded', detail: 'This card already has the maximum of 500 checklist items.' } },
      })
      render(<CardDetail {...defaultProps()} />)
      const user = userEvent.setup()
      const input = (await revealChecklist(), screen.getByPlaceholderText('Add item (Enter)…')) as HTMLInputElement
      await user.type(input, 'New task')
      await user.keyboard('{Enter}')

      expect(await screen.findByText('This card already has the maximum of 500 checklist items.')).toBeInTheDocument()
      expect(screen.queryByText('Could not add item.')).not.toBeInTheDocument()
      expect(input.value).toBe('New task')
    })

    it('checklist add: a 400 with field errors but no detail keeps the generic message (#2376)', async () => {
      mockAddChecklistItem.mockRejectedValueOnce({ response: { status: 400, data: { text: ['This field may not be blank.'] } } })
      render(<CardDetail {...defaultProps()} />)
      const user = userEvent.setup()
      await user.type((await revealChecklist(), screen.getByPlaceholderText('Add item (Enter)…')), 'New task')
      await user.keyboard('{Enter}')
      expect(await screen.findByText('Could not add item.')).toBeInTheDocument()
    })

    it('bulk add: a cap refusal mid-batch says why (#2376)', async () => {
      const detail = 'This card already has the maximum of 500 checklist items.'
      mockAddChecklistItem
        .mockResolvedValueOnce({ id: 1, text: 'One', is_checked: false, position: 0 })
        .mockRejectedValueOnce({ response: { status: 400, data: { code: 'checklist_quota_exceeded', detail } } })
      render(<CardDetail {...defaultProps()} />)
      const user = userEvent.setup()
      await user.click((await revealChecklist(), screen.getByText('Bulk')))
      const textarea = screen.getByPlaceholderText(/Buy milk/) as HTMLTextAreaElement
      await user.type(textarea, 'One\nTwo')
      await user.click(screen.getByRole('button', { name: 'Add items' }))
      await waitFor(() => expect(screen.getByText(`Added 1 of 2 items — ${detail}`)).toBeInTheDocument())
      expect(textarea.value).toBe('Two')
    })

    it('bulk add: a cap refusal on the first item shows the server detail alone (#2376)', async () => {
      const detail = 'This card already has the maximum of 500 checklist items.'
      mockAddChecklistItem.mockRejectedValueOnce({ response: { status: 400, data: { code: 'checklist_quota_exceeded', detail } } })
      render(<CardDetail {...defaultProps()} />)
      const user = userEvent.setup()
      await user.click((await revealChecklist(), screen.getByText('Bulk')))
      await user.type(screen.getByPlaceholderText(/Buy milk/), 'One')
      await user.click(screen.getByRole('button', { name: 'Add items' }))
      expect(await screen.findByText(detail)).toBeInTheDocument()
    })

    it('adds the checklist item and clears the input on success', async () => {
      mockAddChecklistItem.mockResolvedValueOnce({ id: 99, text: 'New task', is_checked: false, position: 0 })
      render(<CardDetail {...defaultProps()} />)
      const user = userEvent.setup()
      const input = (await revealChecklist(), screen.getByPlaceholderText('Add item (Enter)…')) as HTMLInputElement
      await user.type(input, 'New task')
      await user.keyboard('{Enter}')

      await waitFor(() => expect(screen.getByText('New task')).toBeInTheDocument())
      expect(input.value).toBe('')
      expect(screen.queryByText('Could not add item.')).not.toBeInTheDocument()
    })

    it('bulk add: a mid-batch failure still applies the items that succeeded and reports the rest', async () => {
      mockAddChecklistItem
        .mockResolvedValueOnce({ id: 1, text: 'One', is_checked: false, position: 0 })
        .mockRejectedValueOnce(new Error('server error'))
      render(<CardDetail {...defaultProps()} />)
      const user = userEvent.setup()
      await user.click((await revealChecklist(), screen.getByText('Bulk')))
      const textarea = screen.getByPlaceholderText(/Buy milk/) as HTMLTextAreaElement
      await user.type(textarea, 'One\nTwo')
      await user.click(screen.getByRole('button', { name: 'Add items' }))

      await waitFor(() => expect(screen.getByText('Added 1 of 2 items — the rest failed.')).toBeInTheDocument())
      // The dialog stays open on failure — the user can see what happened and retry.
      expect(screen.getByText('Add checklist items')).toBeInTheDocument()
      // The textarea is rewritten to only the remainder — a literal retry must
      // not re-post "One", which already made it to the server (#1375 follow-up).
      expect(textarea.value).toBe('Two')
      // The one item that did succeed is still reflected once the dialog is dismissed.
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.getByText('One')).toBeInTheDocument()
    })

    it('bulk add: retrying after a partial failure resubmits only the remainder, with no duplicates', async () => {
      mockAddChecklistItem
        .mockResolvedValueOnce({ id: 1, text: 'One', is_checked: false, position: 0 })
        .mockRejectedValueOnce(new Error('server error'))
        .mockResolvedValueOnce({ id: 2, text: 'Two', is_checked: false, position: 1 })
      render(<CardDetail {...defaultProps()} />)
      const user = userEvent.setup()
      await user.click((await revealChecklist(), screen.getByText('Bulk')))
      const textarea = screen.getByPlaceholderText(/Buy milk/) as HTMLTextAreaElement
      await user.type(textarea, 'One\nTwo')
      await user.click(screen.getByRole('button', { name: 'Add items' }))
      await waitFor(() => expect(screen.getByText('Added 1 of 2 items — the rest failed.')).toBeInTheDocument())
      expect(textarea.value).toBe('Two')

      // Retry without editing — only the remainder ("Two") is resubmitted.
      await user.click(screen.getByRole('button', { name: 'Add items' }))
      await waitFor(() => expect(screen.queryByText('Add checklist items')).not.toBeInTheDocument())

      expect(mockAddChecklistItem).toHaveBeenCalledTimes(3)
      // The 3rd call (the retry) only resubmits "Two" — "One" is never re-posted.
      expect(mockAddChecklistItem.mock.calls[2][2]).toBe('Two')
      // Exactly one "One" and one "Two" in the final list — no duplicate.
      expect(screen.getAllByText('One')).toHaveLength(1)
      expect(screen.getAllByText('Two')).toHaveLength(1)
    })

    it('bulk add: all items succeed, closes the dialog, and lists every item', async () => {
      mockAddChecklistItem
        .mockResolvedValueOnce({ id: 1, text: 'One', is_checked: false, position: 0 })
        .mockResolvedValueOnce({ id: 2, text: 'Two', is_checked: false, position: 1 })
      render(<CardDetail {...defaultProps()} />)
      const user = userEvent.setup()
      await user.click((await revealChecklist(), screen.getByText('Bulk')))
      await user.type(screen.getByPlaceholderText(/Buy milk/), 'One\nTwo')
      await user.click(screen.getByRole('button', { name: 'Add items' }))

      await waitFor(() => expect(screen.queryByText('Add checklist items')).not.toBeInTheDocument())
      expect(screen.getByText('One')).toBeInTheDocument()
      expect(screen.getByText('Two')).toBeInTheDocument()
    })
  })

  describe('live refresh on socket event (#1310)', () => {
    it('refetches comments, checklist, attachments, and relations when refreshSignal increments', async () => {
      const mockGetComments = getCardComments as ReturnType<typeof vi.fn>
      const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
      const mockGetAttachments = getCardAttachments as ReturnType<typeof vi.fn>
      mockGetComments.mockResolvedValue([])
      mockGetChecklist.mockResolvedValue([])
      mockGetAttachments.mockResolvedValue([])
      mockGetCardRelations.mockResolvedValue([])
      const props = defaultProps()
      const { rerender } = render(<CardDetail {...props} refreshSignal={0} />)
      await waitFor(() => expect(mockGetComments).toHaveBeenCalledTimes(1))
      expect(mockGetChecklist).toHaveBeenCalledTimes(1)
      expect(mockGetAttachments).toHaveBeenCalledTimes(1)
      expect(mockGetCardRelations).toHaveBeenCalledTimes(1)

      // Simulate another user's comment arriving via BoardView's socket handler
      // bumping cardDetailRefreshTick.
      mockGetComments.mockResolvedValue([
        { id: 1, author: fakeUser, body: 'From another session', created_at: new Date().toISOString(), updated_at: '' },
      ])
      rerender(<CardDetail {...props} refreshSignal={1} />)

      fireEvent.click(screen.getByRole('tab', { name: /^Comments/ }))
      await waitFor(() => expect(screen.getByText('From another session')).toBeInTheDocument())
      expect(mockGetComments).toHaveBeenCalledTimes(2)
      expect(mockGetChecklist).toHaveBeenCalledTimes(2)
      expect(mockGetAttachments).toHaveBeenCalledTimes(2)
      expect(mockGetCardRelations).toHaveBeenCalledTimes(2)
    })

    it('under StrictMode fires only the mount fetches (2 each), then exactly one refetch per signal bump (#1479)', async () => {
      const mockGetComments = getCardComments as ReturnType<typeof vi.fn>
      const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
      const mockGetAttachments = getCardAttachments as ReturnType<typeof vi.fn>
      mockGetComments.mockResolvedValue([])
      mockGetChecklist.mockResolvedValue([])
      mockGetAttachments.mockResolvedValue([])
      mockGetCardRelations.mockResolvedValue([])
      const props = defaultProps()
      const el = (signal: number) => (
        <StrictMode>
          <CardDetail {...props} refreshSignal={signal} />
        </StrictMode>
      )
      const mocks = [mockGetComments, mockGetChecklist, mockGetAttachments, mockGetCardRelations]
      const { rerender } = render(el(0))
      await waitFor(() => expect(mockGetComments).toHaveBeenCalledTimes(2))
      await new Promise((r) => setTimeout(r, 20))
      for (const m of mocks) expect(m).toHaveBeenCalledTimes(2)

      rerender(el(1))
      await waitFor(() => expect(mockGetComments).toHaveBeenCalledTimes(3))
      await new Promise((r) => setTimeout(r, 20))
      for (const m of mocks) expect(m).toHaveBeenCalledTimes(3)
    })

    it('does not refetch on mount beyond the initial load (refreshSignal defaults to 0)', async () => {
      const mockGetComments = getCardComments as ReturnType<typeof vi.fn>
      render(<CardDetail {...defaultProps()} />)
      await waitFor(() => expect(mockGetComments).toHaveBeenCalledTimes(1))
      // No further calls fire without a refreshSignal change.
      expect(mockGetComments).toHaveBeenCalledTimes(1)
    })

    it('preserves a collapsed checklist section across a refresh-triggered refetch', async () => {
      const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
      mockGetChecklist.mockResolvedValue([
        { id: 1, text: 'Item A', is_checked: false, position: 0 },
      ])
      const props = defaultProps()
      const { rerender } = render(<CardDetail {...props} refreshSignal={0} />)
      await waitFor(() => expect(screen.getByText('Item A')).toBeInTheDocument())
      await userEvent.setup().click(screen.getByText('Checklist'))
      expect(screen.queryByText('Item A')).not.toBeInTheDocument()

      mockGetChecklist.mockResolvedValue([
        { id: 1, text: 'Item A', is_checked: false, position: 0 },
        { id: 2, text: 'Item B', is_checked: false, position: 1 },
      ])
      rerender(<CardDetail {...props} refreshSignal={1} />)

      // The refetch happened (new item is in the data), but the section stays
      // collapsed — a background refresh must not snap it back open.
      await waitFor(() => expect(getChecklist as ReturnType<typeof vi.fn>).toHaveBeenCalledTimes(2))
      expect(screen.queryByText('Item A')).not.toBeInTheDocument()
      expect(screen.queryByText('Item B')).not.toBeInTheDocument()
    })
  })

  describe('unsaved comment text (#3700)', () => {
    beforeEach(() => { sessionStorage.clear(); rememberCardDetailTab('comments') })
    const comment = { id: 1, author: fakeUser, body: 'Helo world', created_at: new Date().toISOString(), updated_at: '', imported_from_username: null, edited_at: null }
    async function open() {
      const { getCardComments } = await import('../api/cards')
      vi.mocked(getCardComments).mockResolvedValue([comment] as never)
      const props = { ...defaultProps(), currentUser: fakeUser }
      const view = render(<CardDetail {...props} />)
      await screen.findByText('Helo world')
      const viewer = () => view.rerender(<CardDetail {...props} board={makeBoard({ current_user_role: 'viewer' })} />)
      return { props, view, viewer }
    }
    const startEdit = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit comment' }))
      fireEvent.change(screen.getByRole('textbox', { name: 'Edit comment' }), { target: { value: 'Hello there' } })
    }

    it('keeps an edit through a closed card, shows a cue and resumes it; Cancel clears it', async () => {
      const first = await open()
      startEdit()
      first.view.unmount()
      await open()
      expect(screen.getByTestId('comment-unsaved-edit')).toHaveTextContent('Unsaved edit')
      fireEvent.click(screen.getByRole('button', { name: 'Resume editing' }))
      expect(screen.getByRole('textbox', { name: 'Edit comment' })).toHaveValue('Hello there')
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByTestId('comment-unsaved-edit')).not.toBeInTheDocument()
      expect(sessionStorage.length).toBe(0)
    })

    it('clears the kept edit on save', async () => {
      const { editComment } = await import('../api/cards')
      vi.mocked(editComment).mockResolvedValue({ ...comment, body: 'Hello there' } as never)
      await open()
      startEdit()
      expect(sessionStorage.length).toBe(1)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
      expect(sessionStorage.length).toBe(0)
      expect(screen.queryByTestId('comment-unsaved-edit')).not.toBeInTheDocument()
    })

    it('keeps text typed on after Save was pressed, as an edit of what was stored', async () => {
      const { editComment } = await import('../api/cards')
      let answer!: (v: unknown) => void
      vi.mocked(editComment).mockImplementation(() => new Promise((r) => { answer = r }) as never)
      await open()
      startEdit()
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      fireEvent.change(screen.getByRole('textbox', { name: 'Edit comment' }), { target: { value: 'Hello there, more' } })
      await act(async () => { answer({ ...comment, body: 'Hello there' }) })
      expect(screen.getByTestId('comment-unsaved-edit')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Resume editing' }))
      expect(screen.getByRole('textbox', { name: 'Edit comment' })).toHaveValue('Hello there, more')
      expect(screen.queryByText(/changed elsewhere/)).not.toBeInTheDocument()
    })

    // An edit that uploaded image 9, as the upload would have left it stored.
    async function openWithUpload(saved = comment) {
      const api = await import('../api/cards')
      vi.mocked(api.deleteCardAttachment).mockReset().mockResolvedValue(undefined as never)
      const key = `visiban:comment-draft:user-${fakeUser.id}:card-${defaultProps().card.id}:edit-1`
      sessionStorage.setItem(key, JSON.stringify({ draft: 'Hello there ![a](attachment:9)', base: 'Helo world', uploads: [9] }))
      vi.mocked(api.getCardComments).mockResolvedValue([saved] as never)
      render(<CardDetail {...defaultProps()} currentUser={fakeUser} />)
      fireEvent.click(await screen.findByRole('button', { name: 'Resume editing' }))
      return { api, uploads: () => JSON.parse(sessionStorage.getItem(key)!).uploads as number[] }
    }
    async function cancelAndDiscardIfAsked() {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      const discard = screen.queryByRole('button', { name: 'Discard' })
      if (discard) await act(async () => { fireEvent.click(discard) })
      return discard !== null
    }

    it.each([
      ['saved, with text typed during the save', true],
      ['the answer was lost', false],
    ])('never discards an image the sent comment uses: %s', async (_, answered) => {
      const { api, uploads } = await openWithUpload()
      let resolve!: (v: unknown) => void
      let reject!: (e: unknown) => void
      vi.mocked(api.editComment).mockImplementation(() => new Promise((res, rej) => { resolve = res; reject = rej }) as never)
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      fireEvent.change(screen.getByRole('textbox', { name: 'Edit comment' }), { target: { value: 'Hello there ![a](attachment:9), more' } })
      await act(async () => {
        if (answered) resolve({ ...comment, body: 'Hello there ![a](attachment:9)' })
        else reject(new Error('Network Error'))
      })
      if (answered) fireEvent.click(screen.getByRole('button', { name: 'Resume editing' }))
      expect(uploads()).toEqual([])
      expect(await cancelAndDiscardIfAsked()).toBe(false)
      expect(api.deleteCardAttachment).not.toHaveBeenCalled()
    })

    it('never discards an image the saved comment already uses when a kept edit is restored', async () => {
      const { api } = await openWithUpload({ ...comment, body: 'Saved ![a](attachment:9)' })
      expect(await cancelAndDiscardIfAsked()).toBe(false)
      expect(api.deleteCardAttachment).not.toHaveBeenCalled()
    })

    it('a refused save stored nothing: Cancel still asks and deletes the upload', async () => {
      const { api, uploads } = await openWithUpload()
      vi.mocked(api.editComment).mockRejectedValue({ response: { status: 400, data: {} } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
      expect(uploads()).toEqual([9])
      expect(await cancelAndDiscardIfAsked()).toBe(true)
      expect(api.deleteCardAttachment).toHaveBeenCalledTimes(1)
    })

    it('clears the kept edit when the comment is deleted', async () => {
      const { deleteComment } = await import('../api/cards')
      vi.mocked(deleteComment).mockResolvedValue(undefined as never)
      await open()
      startEdit()
      fireEvent.click(screen.getByRole('button', { name: 'Delete comment' }))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })) })
      expect(sessionStorage.length).toBe(0)
    })

    it('a live role drop shows the open edit and the unsent comment read-only, with nothing that posts', async () => {
      const { viewer } = await open()
      startEdit()
      fireEvent.change(screen.getByRole('textbox', { name: 'Add a comment' }), { target: { value: 'Unsent words' } })
      viewer()
      expect(screen.getByRole('group', { name: 'Unsaved comment edit' })).toHaveTextContent('Hello there')
      expect(screen.getByRole('group', { name: 'Unsent comment' })).toHaveTextContent('Unsent words')
      expect(screen.queryByRole('textbox', { name: /Edit comment|Add a comment/ })).not.toBeInTheDocument()
      for (const name of ['Save', 'Comment', 'Post', 'Edit comment', 'Resume editing']) {
        expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
      }
    })

    it('a card reopened as a viewer shows both, and Discard text clears them', async () => {
      const first = await open()
      startEdit()
      fireEvent.change(screen.getByRole('textbox', { name: 'Add a comment' }), { target: { value: 'Unsent words' } })
      first.view.unmount()
      rememberCardDetailTab('details')
      const { getCardComments } = await import('../api/cards')
      vi.mocked(getCardComments).mockResolvedValue([comment] as never)
      render(<CardDetail {...defaultProps()} currentUser={fakeUser} board={makeBoard({ current_user_role: 'viewer' })} />)
      // The Card tab has the unsent comment; Comments and history has both.
      expect(screen.getByRole('group', { name: 'Unsent comment' })).toHaveTextContent('Unsent words')
      fireEvent.click(screen.getByRole('tab', { name: /Comments and history/ }))
      await screen.findByText('Helo world')
      expect(screen.getByRole('group', { name: 'Unsaved comment edit' })).toHaveTextContent('Hello there')
      for (const kind of ['kept-comment-edit', 'kept-comment-comment']) {
        const block = screen.getByTestId(kind)
        fireEvent.click(within(block).getByRole('button', { name: 'Discard text' }))
        fireEvent.click(within(block).getByRole('button', { name: 'Discard' }))
        expect(screen.queryByTestId(kind)).not.toBeInTheDocument()
      }
      expect(sessionStorage.length).toBe(0)
    })

    it('puts the unsent comment between the thread and History, and pins it on the Card tab', async () => {
      const { viewer } = await open()
      fireEvent.change(screen.getByRole('textbox', { name: 'Add a comment' }), { target: { value: 'Unsent words' } })
      viewer()
      const kept = screen.getByTestId('kept-comment-comment')
      const after = Node.DOCUMENT_POSITION_FOLLOWING
      expect(screen.getByTestId('comment-thread').compareDocumentPosition(kept) & after).toBeTruthy()
      expect(screen.getByTestId('comment-thread')).not.toContainElement(kept)
      expect(kept.compareDocumentPosition(screen.getByRole('heading', { name: 'History' })) & after).toBeTruthy()
      fireEvent.click(screen.getByRole('tab', { name: /^Card/ }))
      expect(screen.getByRole('tabpanel')).not.toContainElement(screen.getByTestId('kept-comment-comment'))
    })

    it('Keep it and Escape return to Discard text, Escape leaves the card open, and Discard never drops focus to body', async () => {
      const { viewer, props } = await open()
      startEdit()
      fireEvent.change(screen.getByRole('textbox', { name: 'Add a comment' }), { target: { value: 'Unsent words' } })
      viewer()
      const user = userEvent.setup()
      const targets = {
        'kept-comment-edit': () => document.querySelector('[data-comment-id="1"]'),
        'kept-comment-comment': () => screen.getByRole('tab', { name: /Comments and history/ }),
      }
      for (const [kind, target] of Object.entries(targets)) {
        const block = screen.getByTestId(kind)
        const discard = () => within(block).getByRole('button', { name: 'Discard text' })
        expect(discard()).toHaveClass('focus:ring-danger-emphasis')
        expect(discard()).not.toHaveClass('focus:ring-primary-emphasis')
        await user.click(discard())
        await user.click(within(block).getByRole('button', { name: 'Keep it' }))
        expect(discard()).toHaveFocus()
        await user.click(discard())
        await user.keyboard('{Escape}')
        expect(discard()).toHaveFocus()
        expect(props.onClose).not.toHaveBeenCalled()
        await user.click(discard())
        await user.click(within(block).getByRole('button', { name: 'Discard' }))
        expect(screen.queryByTestId(kind)).not.toBeInTheDocument()
        expect(target()).toHaveFocus()
      }
    })

    it('never shows another account the kept text', async () => {
      const first = await open()
      startEdit()
      first.view.unmount()
      const other = { ...fakeUser, id: fakeUser.id + 1 }
      render(<CardDetail {...defaultProps()} currentUser={other} />)
      await screen.findByText('Helo world')
      expect(screen.queryByTestId('comment-unsaved-edit')).not.toBeInTheDocument()
      expect(screen.queryByText('Hello there')).not.toBeInTheDocument()
    })
  })

  describe('edit your own comment (#3136)', () => {
    beforeEach(() => rememberCardDetailTab('comments'))
    const otherUser = { ...fakeUser, id: fakeUser.id + 1000, username: 'someone_else_3136' }
    async function renderWith(author: typeof fakeUser, extra: Record<string, unknown> = {}) {
      const { getCardComments } = await import('../api/cards')
      ;(getCardComments as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 1, author, body: 'Helo world', created_at: new Date().toISOString(), updated_at: '', imported_from_username: null, edited_at: null, ...extra },
      ])
      const user = userEvent.setup()
      render(<CardDetail {...defaultProps()} currentUser={fakeUser} />)
      await screen.findByText('Helo world')
      return user
    }

    it('saves the new body and shows "edited"', async () => {
      const { editComment } = await import('../api/cards')
      ;(editComment as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: 1, author: fakeUser, body: 'Hello world', created_at: new Date().toISOString(), updated_at: '',
        imported_from_username: null, edited_at: new Date().toISOString(),
      })
      const user = await renderWith(fakeUser)
      await user.click(screen.getByRole('button', { name: 'Edit comment' }))
      const box = screen.getByRole('textbox', { name: 'Edit comment' })
      await user.clear(box)
      await user.type(box, 'Hello world')
      await user.click(screen.getByRole('button', { name: 'Save' }))
      expect(editComment).toHaveBeenCalledWith(defaultProps().board.id, defaultProps().card.id, 1, 'Hello world', 'markdown')
      expect(await screen.findByText('Hello world')).toBeInTheDocument()
      expect(screen.getByText('edited')).toBeInTheDocument()
      expect(screen.queryByRole('textbox', { name: 'Edit comment' })).not.toBeInTheDocument()
    })

    it('Cancel leaves the comment as it was', async () => {
      const { editComment } = await import('../api/cards')
      ;(editComment as ReturnType<typeof vi.fn>).mockClear()
      const user = await renderWith(fakeUser)
      await user.click(screen.getByRole('button', { name: 'Edit comment' }))
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.getByText('Helo world')).toBeInTheDocument()
      expect(editComment).not.toHaveBeenCalled()
    })

    it("offers no Edit on someone else's comment, and shows a stored edit", async () => {
      await renderWith(otherUser, { edited_at: new Date().toISOString() })
      expect(screen.queryByRole('button', { name: 'Edit comment' })).not.toBeInTheDocument()
      expect(screen.getByText('edited')).toBeInTheDocument()
    })
  })

  describe('comment delete inline confirm (#1365)', () => {
    beforeEach(() => rememberCardDetailTab('comments'))
    async function renderWithComment() {
      const { getCardComments } = await import('../api/cards')
      ;(getCardComments as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 1, author: fakeUser, body: 'Hello world', created_at: new Date().toISOString(), updated_at: '' },
      ])
      const onClose = vi.fn()
      const user = userEvent.setup()
      render(<CardDetail {...defaultProps()} currentUser={fakeUser} onClose={onClose} />)
      await user.click(await screen.findByRole('button', { name: 'Delete comment' }))
      return { user, onClose }
    }

    it('shows a full-sentence prompt with Confirm / Cancel, never Yes / No', async () => {
      await renderWithComment()
      expect(screen.getByText('Delete this comment?')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Confirm' })).toBeInTheDocument()
      await waitFor(() => expect(announced()).toBe('Delete this comment?'))
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Yes' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'No' })).not.toBeInTheDocument()
    })

    it('Confirm deletes the comment', async () => {
      const { deleteComment } = await import('../api/cards')
      const { user } = await renderWithComment()
      await user.click(screen.getByRole('button', { name: 'Confirm' }))
      expect(deleteComment).toHaveBeenCalledTimes(1)
    })

    it('announces the prompt once, through the persistent announcer, not a wrapper (#1421, #2232)', async () => {
      await renderWithComment()
      const question = screen.getByText('Delete this comment?')
      expect(question.closest('[aria-live]')).toBeNull()
      await waitFor(() => expect(announced()).toBe('Delete this comment?'))
    })

    it('disables Confirm and Cancel while in flight and sends only one DELETE (#1421)', async () => {
      const { deleteComment } = await import('../api/cards')
      const mockDelete = deleteComment as ReturnType<typeof vi.fn>
      mockDelete.mockClear()
      let resolveDelete!: () => void
      mockDelete.mockImplementationOnce(() => new Promise<void>((r) => { resolveDelete = r }))
      const { user } = await renderWithComment()
      await user.click(screen.getByRole('button', { name: 'Confirm' }))
      expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
      await user.click(screen.getByRole('button', { name: 'Confirm' }))
      expect(mockDelete).toHaveBeenCalledTimes(1)
      resolveDelete()
      await waitFor(() => expect(screen.queryByText('Delete this comment?')).not.toBeInTheDocument())
    })

    it('a failed delete keeps the prompt open with an error and re-enables the buttons (#1421)', async () => {
      const { deleteComment } = await import('../api/cards')
      const mockDelete = deleteComment as ReturnType<typeof vi.fn>
      mockDelete.mockClear()
      mockDelete.mockRejectedValueOnce(new Error('boom'))
      const { user } = await renderWithComment()
      // The failure slot is mounted with the prompt, empty, so the text lands in an existing region (#2232).
      const slot = screen.getByText('Delete this comment?').closest('div')!.parentElement!.querySelector('[role="status"]')!
      expect(slot).toHaveTextContent('')
      await user.click(screen.getByRole('button', { name: 'Confirm' }))
      const err = await screen.findByText('Failed to delete comment. Please try again.')
      expect(err).toBe(slot)
      expect(err.closest('[role="status"]')).not.toBeNull()
      expect(screen.getByText('Delete this comment?').closest('[aria-live]')).toBeNull()
      expect(screen.getByText('Delete this comment?')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()
      // Retry succeeds.
      mockDelete.mockResolvedValueOnce(undefined)
      await user.click(screen.getByRole('button', { name: 'Confirm' }))
      await waitFor(() => expect(screen.queryByText('Delete this comment?')).not.toBeInTheDocument())
      expect(mockDelete).toHaveBeenCalledTimes(2)
    })

    it('Cancel dismisses the prompt without deleting', async () => {
      const { deleteComment } = await import('../api/cards')
      ;(deleteComment as ReturnType<typeof vi.fn>).mockClear()
      const { user } = await renderWithComment()
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByText('Delete this comment?')).not.toBeInTheDocument()
      expect(deleteComment).not.toHaveBeenCalled()
    })

    it('Cancel and Escape return focus to the Delete comment trigger (#1367)', async () => {
      const { user } = await renderWithComment()
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.getByRole('button', { name: 'Delete comment' })).toHaveFocus()

      await user.click(screen.getByRole('button', { name: 'Delete comment' }))
      screen.getByRole('button', { name: 'Cancel' }).focus()
      await user.keyboard('{Escape}')
      expect(screen.queryByText('Delete this comment?')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Delete comment' })).toHaveFocus()
    })

    it('Escape cancels the open prompt first and does not close the panel; a second Escape closes it', async () => {
      const { user, onClose } = await renderWithComment()
      await user.keyboard('{Escape}')
      expect(screen.queryByText('Delete this comment?')).not.toBeInTheDocument()
      expect(onClose).not.toHaveBeenCalled()
      await user.keyboard('{Escape}')
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })

  describe('comment delete prompt with a stale comment id (#1365)', () => {
    beforeEach(() => rememberCardDetailTab('comments'))
    it('a refetch that removes the comment does not let the stale prompt id swallow Escape', async () => {
      const { getCardComments } = await import('../api/cards')
      const mockGet = getCardComments as ReturnType<typeof vi.fn>
      mockGet.mockResolvedValue([
        { id: 1, author: fakeUser, body: 'Hello world', created_at: new Date().toISOString(), updated_at: '' },
      ])
      const onClose = vi.fn()
      const user = userEvent.setup()
      const props = { ...defaultProps(), currentUser: fakeUser, onClose }
      const { rerender } = render(<CardDetail {...props} refreshSignal={0} />)
      await user.click(await screen.findByRole('button', { name: 'Delete comment' }))
      expect(screen.getByText('Delete this comment?')).toBeInTheDocument()

      // Another session deletes the comment; the refreshSignal refetch returns none.
      mockGet.mockResolvedValue([])
      rerender(<CardDetail {...props} refreshSignal={1} />)
      await waitFor(() => expect(screen.queryByText('Delete this comment?')).not.toBeInTheDocument())

      await user.keyboard('{Escape}')
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })

  describe('Move to popover', () => {
    beforeEach(() => {
      localStorage.clear()
    })

    function makeBoardWithTwoCols(): BoardFull {
      return makeBoard({
        columns: [
          { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
          { id: 11, uid: 'coluid000002', name: 'In Progress', position: 1, color: '#F59E0B', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
        ],
        swimlanes: [
          { id: 20, uid: 'laneuid00001', name: 'Customer A', contact_email: '', notes: '', position: 0, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
          { id: 21, uid: 'laneuid00002', name: 'Customer B', contact_email: '', notes: '', position: 1, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
        ],
      })
    }

    // #2956: the popover predicts refusals with the drag's own rule; every column stays selectable.
    describe('forecast refusals (#2956)', () => {
      const col = (id: number, name: string, extra: Record<string, unknown> = {}) => ({ id, uid: `coluid0000${id}`, name, position: id, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, ...extra }) as BoardFull['columns'][number]
      const entryRule = [{ uid: 'r1', field_uid: 'missing', field_set_uid: null, operator: 'filled', operand: null, position: 0 }]
      function forecastBoard(extra: Partial<BoardFull> = {}, cards: Card[] = [makeCard(), makeCard({ id: 2, uid: 'carduid00002', column: 11 })]): BoardFull {
        return makeBoard({
          enforce_wip_limits: true,
          columns: [
            col(10, 'To Do'), col(11, 'In Progress', { wip_limit: 1 }),
            col(12, 'Review', { entry_enforcement: 'block', entry_requirements: entryRule }),
            col(13, 'QA', { entry_enforcement: 'warn', entry_requirements: entryRule }),
            col(14, 'Done'),
          ],
          cards,
          ...extra,
        })
      }
      const openPopover = async (board: BoardFull, props: Record<string, unknown> = {}) => {
        const user = userEvent.setup()
        render(<CardDetail {...defaultProps()} board={board} onMoveCard={vi.fn()} {...props} />)
        await user.click(screen.getByRole('button', { name: /^Move card: in / }))
        const popover = document.querySelector<HTMLElement>('[data-move-popover]')!
        const columnTrigger = within(popover).getAllByRole('combobox')[1]
        return { user, popover, columnTrigger }
      }

      // #3174: the descriptions and the note read the viewer's own override right.
      it('a Member who cannot override never sees "unless overridden"', async () => {
        const { user, popover, columnTrigger } = await openPopover(forecastBoard({ current_user_role: 'member', allow_assignee_override: false }))
        await user.click(columnTrigger)
        const listbox = screen.getByRole('listbox')
        const refused = within(listbox).getByRole('option', { name: /In Progress/ })
        expect(refused).toHaveAccessibleDescription(/^Will refuse: WIP limit 1\/1 · In Progress\. /)
        expect(within(listbox).getByRole('option', { name: /Review/ })).toHaveAccessibleDescription(/^Will refuse: 1 entry requirement unmet · Review\. /)
        await user.click(refused)
        expect(within(popover).getByTestId('move-refusal-note')).toHaveTextContent('Will refuse: WIP limit 1/1 · In Progress')
        expect(within(popover).getByTestId('move-refusal-note').textContent).not.toMatch(/overrid/)
      })

      it('describes a refused column in the list, keeps it selectable, and names the verdict once chosen', async () => {
        const { user, popover, columnTrigger } = await openPopover(forecastBoard())
        await user.click(columnTrigger)
        const listbox = screen.getByRole('listbox')
        const refused = within(listbox).getByRole('option', { name: /In Progress/ })
        expect(refused).not.toHaveAttribute('aria-disabled', 'true')
        expect(refused).toHaveAccessibleDescription(/^Will refuse unless overridden: WIP limit 1\/1 · In Progress\. /)
        expect(within(listbox).getByRole('option', { name: /Review/ })).toHaveAccessibleDescription(/^Will refuse unless overridden: 1 entry requirement unmet · Review\. /)
        // Warn-only and open destinations carry no description.
        expect(within(listbox).getByRole('option', { name: /QA/ })).not.toHaveAccessibleDescription(/refused/)
        expect(within(listbox).getByRole('option', { name: /Done/ })).not.toHaveAccessibleDescription(/refused/)
        // The rules line under every column, even where a column's rules are otherwise hidden (#3198).
        for (const o of within(listbox).getAllByRole('option')) expect(o).toHaveAccessibleDescription(/Stale after \d+ days?|No rules/)
        await user.click(refused)
        const line = within(popover).getByTestId('move-refusal-note')
        expect(line).toHaveTextContent('Will refuse unless overridden: WIP limit 1/1 · In Progress')
        expect(line.className).toContain('text-warning-on-tint')
        expect(line.className).not.toContain('danger')
        // The line sits in the live region the Column trigger is described by.
        expect(line.closest('[role="status"]')).toHaveAttribute('id', columnTrigger.getAttribute('aria-describedby'))
      })

      it('says "Will refuse" for a hard limit and shows nothing for an open column', async () => {
        const { user, popover, columnTrigger } = await openPopover(forecastBoard({ enforce_wip_hard: true }))
        await user.click(columnTrigger)
        await user.click(within(screen.getByRole('listbox')).getByRole('option', { name: /In Progress/ }))
        expect(within(popover).getByTestId('move-refusal-note')).toHaveTextContent(/^Will refuse: WIP limit 1\/1 · In Progress$/)
        await user.click(columnTrigger)
        await user.click(within(screen.getByRole('listbox')).getByRole('option', { name: /Done/ }))
        expect(within(popover).queryByTestId('move-refusal-note')).not.toBeInTheDocument()
      })

      it('marks nothing for a card the board does not hold (fails open; the server decides)', async () => {
        const { user, columnTrigger } = await openPopover(forecastBoard({}, []))
        await user.click(columnTrigger)
        const listbox = screen.getByRole('listbox')
        for (const o of within(listbox).getAllByRole('option')) expect(o).not.toHaveAccessibleDescription(/refused/)
        expect(screen.queryByTestId('move-refusal-note')).not.toBeInTheDocument()
      })
    })

    it('caps the popover at the visible viewport and scrolls inside it (#2571)', () => {
      render(<CardDetail {...defaultProps()} board={makeBoardWithTwoCols()} onMoveCard={vi.fn()} />)
      fireEvent.click(screen.getByRole('button', { name: /^Move card: in / }))
      const popover = document.querySelector<HTMLElement>('[data-move-popover]')!
      expect(popover).toHaveClass('overflow-y-auto')
      expect(popover.style.maxHeight).toBe(`${window.innerHeight - parseFloat(popover.style.top) - 8}px`)
    })

    it('does not show move button when onMoveCard is not provided', () => {
      render(<CardDetail {...defaultProps()} />)
      expect(screen.queryByRole('button', { name: /^Move card: in / })).not.toBeInTheDocument()
    })

    it('shows move button when onMoveCard is provided and canEdit', () => {
      const onMoveCard = vi.fn().mockResolvedValue(undefined)
      render(<CardDetail {...defaultProps()} board={makeBoardWithTwoCols()} onMoveCard={onMoveCard} />)
      expect(screen.getByRole('button', { name: /^Move card: in / })).toBeInTheDocument()
    })

    it('offline: the Move button stays but is disabled, says why in text, and opens nothing (#2325)', async () => {
      const onMoveCard = vi.fn().mockResolvedValue(undefined)
      render(<CardDetail {...defaultProps()} board={makeBoardWithTwoCols()} onMoveCard={onMoveCard} movesPaused />)
      const btn = screen.getByRole('button', { name: /^Move card: in / })
      expect(btn).toHaveAttribute('aria-disabled', 'true')
      expect(btn).toHaveAccessibleDescription('Moves are paused while the board is offline.')
      await userEvent.click(btn)
      expect(screen.queryByText('Move to')).not.toBeInTheDocument()
      expect(onMoveCard).not.toHaveBeenCalled()
    })

    describe('phone reorder (#2359)', () => {
      const order = { index: 1, count: 3, earlier: 0, later: 3 }
      const renderWith = (extra: Record<string, unknown> = {}, onMoveCard = vi.fn().mockResolvedValue({ ok: true })) => {
        render(<CardDetail {...defaultProps()} board={makeBoardWithTwoCols()} onMoveCard={onMoveCard} cellOrder={order} {...extra} />)
        return onMoveCard
      }

      it('steps the card with the cell order\'s raw slots, in the card\'s own cell', async () => {
        const onMoveCard = renderWith()
        const card = defaultProps().card
        await userEvent.click(screen.getByRole('button', { name: 'Move earlier' }))
        expect(onMoveCard).toHaveBeenLastCalledWith(card.id, card.column, card.swimlane, 0)
        await userEvent.click(screen.getByRole('button', { name: 'Move later' }))
        expect(onMoveCard).toHaveBeenLastCalledWith(card.id, card.column, card.swimlane, 3)
      })

      it('disables a step with no visible neighbor, and shows nothing without cellOrder or for a single card', () => {
        renderWith({ cellOrder: { index: 0, count: 2, earlier: null, later: 2 } })
        // aria-disabled, never `disabled`: a pressed step that reaches the end of the cell keeps focus (#2631).
        const earlier = screen.getByRole('button', { name: 'Move earlier' })
        expect(earlier).toHaveAttribute('aria-disabled', 'true')
        expect(earlier).not.toBeDisabled()
        expect(screen.getByRole('button', { name: 'Move later' })).not.toHaveAttribute('aria-disabled')
      })

      it('is absent without cellOrder', () => {
        render(<CardDetail {...defaultProps()} board={makeBoardWithTwoCols()} onMoveCard={vi.fn()} />)
        expect(screen.queryByTestId('card-detail-reorder')).not.toBeInTheDocument()
      })

      it('says why when the move fails', async () => {
        renderWith({}, vi.fn().mockResolvedValue({ ok: false, error: new Error('boom') }))
        await userEvent.click(screen.getByRole('button', { name: 'Move earlier' }))
        await waitFor(() => expect(filledAlert()).toHaveTextContent(/could not be moved/i))
      })

      it('keeps focus on the pressed step while the move is in flight, by aria-disabled rather than disabled', async () => {
        let resolve!: (v: { ok: true }) => void
        const onMoveCard = vi.fn().mockReturnValue(new Promise((r) => { resolve = r }))
        renderWith({}, onMoveCard)
        const btn = screen.getByRole('button', { name: 'Move later' })
        btn.focus()
        await userEvent.click(btn)
        expect(btn).toHaveAttribute('aria-disabled', 'true')
        expect(btn).not.toBeDisabled()
        expect(btn).toHaveFocus()
        await userEvent.click(btn)
        expect(onMoveCard).toHaveBeenCalledTimes(1)
        resolve({ ok: true })
      })

      it('offline: aria-disabled with the reason, and no move', async () => {
        const onMoveCard = renderWith({ movesPaused: true })
        const btn = screen.getByRole('button', { name: 'Move earlier' })
        expect(btn).toHaveAttribute('aria-disabled', 'true')
        await userEvent.click(btn)
        expect(onMoveCard).not.toHaveBeenCalled()
      })
    })

    it('offline: the Review ▾ button is aria-disabled (#2325)', () => {
      render(<CardDetail {...defaultProps()} board={makeBoardWithTwoCols()} onMoveCard={vi.fn()} movesPaused />)
      expect(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: /^Move card: in / })).toHaveAttribute('aria-disabled', 'true')
    })

    it('going offline with the Move popover open closes it and returns focus to the Move button (#2325)', async () => {
      const user = userEvent.setup()
      const onMoveCard = vi.fn().mockResolvedValue(undefined)
      const props = { ...defaultProps(), board: makeBoardWithTwoCols(), onMoveCard }
      const { rerender } = render(<CardDetail {...props} />)
      const btn = screen.getByRole('button', { name: /^Move card: in / })
      await user.click(btn)
      expect(screen.getByText('Move to')).toBeInTheDocument()
      rerender(<CardDetail {...props} movesPaused />)
      expect(screen.queryByText('Move to')).not.toBeInTheDocument()
      expect(btn).toHaveAttribute('aria-disabled', 'true')
      expect(btn).toHaveFocus()
      // Back online: the popover must not reappear on its own, and the button opens it again.
      rerender(<CardDetail {...props} />)
      expect(screen.queryByText('Move to')).not.toBeInTheDocument()
      await user.click(btn)
      expect(screen.getByText('Move to')).toBeInTheDocument()
    })

    it('does not show move button for viewer even when onMoveCard provided', () => {
      const onMoveCard = vi.fn().mockResolvedValue(undefined)
      const board = makeBoardWithTwoCols()
      render(<CardDetail {...defaultProps()} board={{ ...board, current_user_role: 'viewer' }} onMoveCard={onMoveCard} />)
      expect(screen.queryByRole('button', { name: /^Move card: in / })).not.toBeInTheDocument()
    })

    it('clicking move button opens popover with column and swimlane selectors', async () => {
      const onMoveCard = vi.fn().mockResolvedValue(undefined)
      render(<CardDetail {...defaultProps()} board={makeBoardWithTwoCols()} onMoveCard={onMoveCard} />)
      await userEvent.setup().click(screen.getByRole('button', { name: /^Move card: in / }))
      expect(screen.getByText('Move to')).toBeInTheDocument()
      expect(screen.getByText('Column')).toBeInTheDocument()
      expect(screen.getByText('Swimlane')).toBeInTheDocument()
    })

    it('dismisses the Move popover on window resize and outside scroll, not on scroll inside it (#1171)', async () => {
      const user = userEvent.setup()
      render(<CardDetail {...defaultProps()} board={makeBoardWithTwoCols()} onMoveCard={vi.fn().mockResolvedValue(undefined)} />)
      const open = async () => {
        await user.click(screen.getByRole('button', { name: /^Move card: in / }))
        expect(screen.getByText('Move to')).toBeInTheDocument()
      }
      await open()
      fireEvent.scroll(screen.getByText('Move to'))
      expect(screen.getByText('Move to')).toBeInTheDocument()
      // A scroll that leaves the Move button in place (the sheet body, or the
      // tail of a key-fact jump's smooth scroll) keeps the popover open.
      fireEvent.scroll(window)
      expect(screen.getByText('Move to')).toBeInTheDocument()
      // One that displaces the anchor dismisses it.
      const moveButton = screen.getByRole('button', { name: /^Move card: in / })
      const rect = vi.spyOn(moveButton, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 80, 24))
      fireEvent.scroll(window)
      expect(screen.queryByText('Move to')).not.toBeInTheDocument()
      rect.mockRestore()
      await open()
      fireEvent(window, new Event('resize'))
      expect(screen.queryByText('Move to')).not.toBeInTheDocument()
    })

    it('Move button is disabled when current location is pre-selected', async () => {
      const onMoveCard = vi.fn().mockResolvedValue(undefined)
      render(<CardDetail {...defaultProps()} board={makeBoardWithTwoCols()} onMoveCard={onMoveCard} />)
      await userEvent.setup().click(screen.getByRole('button', { name: /^Move card: in / }))
      // Move button disabled — card is already in the pre-selected column/swimlane
      const moveBtn = screen.getByRole('button', { name: 'Move' })
      expect(moveBtn).toBeDisabled()
    })

    // #3664: a sub-column move from outside changes no column, lane or version, so only this closes the popover.
    it('a move from outside closes the popover and keeps focus on the Move button', async () => {
      render(<CardDetail {...defaultProps()} board={makeBoardWithTwoCols()} onMoveCard={vi.fn()} />)
      const move = screen.getByRole('button', { name: /^Move card: in / })
      await userEvent.setup().click(move)
      const picker = within(document.querySelector<HTMLElement>('[data-move-popover]')!).getAllByRole('combobox')[0]
      act(() => picker.focus())
      act(() => { window.dispatchEvent(new Event(OUTSIDE_MOVE_EVENT)) })
      expect(screen.queryByText('Move to')).not.toBeInTheDocument()
      expect(move).toHaveFocus()
    })

    it('clicking Cancel closes the popover', async () => {
      const onMoveCard = vi.fn().mockResolvedValue(undefined)
      render(<CardDetail {...defaultProps()} board={makeBoardWithTwoCols()} onMoveCard={onMoveCard} />)
      await userEvent.setup().click(screen.getByRole('button', { name: /^Move card: in / }))
      expect(screen.getByText('Move to')).toBeInTheDocument()
      await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByText('Move to')).not.toBeInTheDocument()
    })

    it('calls onMoveCard with new column and swimlane when Move is clicked', async () => {
      const onMoveCard = vi.fn().mockResolvedValue(undefined)
      const board = makeBoardWithTwoCols()
      const { container } = render(<CardDetail {...defaultProps()} board={board} onMoveCard={onMoveCard} />)
      await userEvent.setup().click(screen.getByRole('button', { name: /^Move card: in / }))

      // Scope the column dropdown trigger to buttons inside the popover to avoid
      // matching the breadcrumb "To Do" button (which calls onClose).
      const popover = container.querySelector('[class*="w-64"]')!
      const colTrigger = Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!
      await userEvent.setup().click(colTrigger)
      await userEvent.setup().click(screen.getByText('In Progress'))

      const moveBtn = screen.getByRole('button', { name: 'Move' })
      expect(moveBtn).not.toBeDisabled()
      await userEvent.setup().click(moveBtn)

      await waitFor(() => {
        expect(onMoveCard).toHaveBeenCalledWith(1, 11, 20, 9999)
      })
    })

    it('warns before pulling a planned card whose date has passed, and returns focus to Move after the move (#2550)', async () => {
      const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
      const card = makeCard({ planned: true, due_date: '2020-12-04' })
      const { container } = render(<CardDetail {...defaultProps()} card={card} board={makeBoardWithTwoCols()} onMoveCard={onMoveCard} />)
      const trigger = screen.getByRole('button', { name: /^Move card: in / })
      await userEvent.setup().click(trigger)
      expect(screen.getByTestId('planned-move-warning')).toBeEmptyDOMElement()
      const popover = container.querySelector('[data-move-popover]')!
      const colTrigger = Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!
      await userEvent.setup().click(colTrigger)
      await userEvent.setup().click(screen.getByText('In Progress'))
      expect(screen.getByTestId('planned-move-warning')).toHaveTextContent('Its date, Dec 4, has passed. It will be overdue once moved.')
      expect(screen.getByTestId('planned-move-warning')).toHaveAttribute('role', 'status')
      await userEvent.setup().click(screen.getByRole('button', { name: 'Move' }))
      await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
      expect(trigger).toHaveFocus()
    })

    // useBoard.moveCard never rejects — it reports failure as { ok: false, error } (#1761).
    const submitMove = async (onMoveCard: (...a: (number | string | undefined)[]) => Promise<MoveOutcome | void>) => {
      const board = makeBoardWithTwoCols()
      const user = userEvent.setup()
      const { container } = render(<CardDetail {...defaultProps()} board={board} onMoveCard={onMoveCard} />)
      await user.click(screen.getByRole('button', { name: /^Move card: in / }))
      const popover = container.querySelector('[class*="w-64"]')!
      const colTrigger = Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!
      await user.click(colTrigger)
      await user.click(screen.getByText('In Progress'))
      await user.click(screen.getByRole('button', { name: 'Move' }))
      return container
    }
    // localCard must not adopt the target: the Move button is disabled only when
    // the target equals the card's current location, so "enabled" proves rollback.
    const expectNotMoved = () => expect(screen.getByRole('button', { name: 'Move' })).not.toBeDisabled()
    const axiosFailure = (status: number, data: unknown = {}) =>
      Object.assign(new Error('fail'), { isAxiosError: true, response: { status, data } })

    it('names a network error and keeps the card in place when the move fails without a response', async () => {
      const onMoveCard = vi.fn().mockResolvedValue({ ok: false, error: Object.assign(new Error('Network Error'), { isAxiosError: true }) })
      await submitMove(onMoveCard)
      await waitFor(() => {
        expect(filledAlert()).toHaveTextContent('Card could not be moved — a network error occurred.')
      })
      expect(screen.queryByText(/limit/)).not.toBeInTheDocument()
      // Popover stays open and the breadcrumb still shows the original column.
      expect(screen.getByText('Move to')).toBeInTheDocument()
      expectNotMoved()
    })

    it('names a permission failure, not a limit, on 403', async () => {
      const onMoveCard = vi.fn().mockResolvedValue({ ok: false, error: axiosFailure(403, { detail: 'no' }) })
      await submitMove(onMoveCard)
      await waitFor(() => {
        expect(screen.getByText('Card could not be moved — you do not have permission.')).toBeInTheDocument()
      })
      expectNotMoved()
    })

    it('uses limit wording only for a limit code', async () => {
      const onMoveCard = vi.fn().mockResolvedValue({ ok: false, error: axiosFailure(409, { code: 'wip_limit_exceeded' }) })
      await submitMove(onMoveCard)
      await waitFor(() => {
        expect(screen.getByText('Card could not be moved — a column limit was reached.')).toBeInTheDocument()
      })
      expectNotMoved()
    })

    it('words an entry-requirements refusal as unmet requirements, not a limit (#1923)', async () => {
      const onMoveCard = vi.fn().mockResolvedValue({ ok: false, error: axiosFailure(409, { code: 'entry_requirements_unmet', column_name: 'Proposal', unmet: [] }) })
      await submitMove(onMoveCard)
      await waitFor(() => {
        expect(screen.getByText('Card could not be moved — "Proposal" has entry requirements this card doesn\'t meet.')).toBeInTheDocument()
      })
      expect(screen.queryByText(/has reached its limit/)).not.toBeInTheDocument()
    })

    it('names the column when the limit body carries column_name', async () => {
      const onMoveCard = vi.fn().mockResolvedValue({ ok: false, error: axiosFailure(409, { code: 'wip_limit_exceeded', column_name: 'In Progress' }) })
      await submitMove(onMoveCard)
      await waitFor(() => {
        expect(screen.getByText('Card could not be moved — "In Progress" has reached its limit.')).toBeInTheDocument()
      })
    })

    it('does not blame a limit when onMoveCard rejects with a plain error', async () => {
      const onMoveCard = vi.fn().mockRejectedValue(new Error('boom'))
      await submitMove(onMoveCard)
      await waitFor(() => {
        expect(screen.getByText('Card could not be moved — a network error occurred.')).toBeInTheDocument()
      })
      expectNotMoved()
    })

    it('closes the popover on a successful move result', async () => {
      const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
      await submitMove(onMoveCard)
      await waitFor(() => {
        expect(screen.queryByText('Move to')).not.toBeInTheDocument()
      })
    })

    describe('card prop changes underneath an open popover (#1773)', () => {
      const openPopover = async (user: ReturnType<typeof userEvent.setup>) =>
        user.click(screen.getByRole('button', { name: /^Move card: in / }))

      it('closes the popover, clears the error and follows the refreshed card after a version-conflict refresh', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: false, error: axiosFailure(409, { code: 'version_conflict' }) })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        const popover = container.querySelector('[class*="w-64"]')!
        await user.click(Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!)
        await user.click(screen.getByText('In Progress'))
        await user.click(screen.getByRole('button', { name: 'Move' }))
        await waitFor(() => expect(screen.getByText(/Card could not be moved/)).toBeInTheDocument())
        expect(screen.getByText('Move to')).toBeInTheDocument()

        // useBoard reloads the board: the same card arrives with a new version
        // and a location another session chose.
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2, column: 11, swimlane: 21 })} />)

        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(screen.queryByText(/Card could not be moved/)).not.toBeInTheDocument()
        // The failure message went with the popover, so the panel says why.
        expect(screen.getByTestId('move-notice')).toHaveAttribute('role', 'status')
        expect(screen.getByTestId('move-notice')).toHaveTextContent('This card was changed elsewhere. Its current location is shown.')
        // localCard follows the refreshed card: reopening seeds the targets from it.
        await openPopover(user)
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement() // cleared on the next open
        expect(screen.queryByText(/Card could not be moved/)).not.toBeInTheDocument()
        const reopened = container.querySelector('[class*="w-64"]')!
        expect(reopened.textContent).toContain('In Progress')
        expect(reopened.textContent).toContain('Customer B')
        expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled()
      })

      it('closes the popover without a notice when a forced move lands on the popover target', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        const popover = container.querySelector('[class*="w-64"]')!
        await user.click(Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!)
        await user.click(screen.getByText('In Progress'))

        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2, column: 11, swimlane: 20 })} />)

        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        // The card landed exactly where the popover was aiming (a forced move):
        // the user's own outcome, so no "changed elsewhere" notice.
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
        await openPopover(user)
        const reopened = container.querySelector('[class*="w-64"]')!
        expect(reopened.textContent).toContain('In Progress')
        expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled()
      })

      it('leaves the popover open when the card changes without a version bump (title and column only)', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ title: 'Renamed locally', column: 11 })} />)
        expect(screen.getByText('Move to')).toBeInTheDocument()
      })

      it('closes silently on a remote bump that changes nothing the popover was aiming at', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user) // targets are pre-filled with the current location, nothing chosen
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2 })} />)
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
      })

      it('leaves the popover open when the identical card is re-delivered', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard()} />)
        expect(screen.getByText('Move to')).toBeInTheDocument()
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
      })

      it('resets the popover on a version bump that leaves the location unchanged', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2 })} />)
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        await openPopover(user)
        const reopened = container.querySelector('[class*="w-64"]')!
        expect(reopened.textContent).toContain('To Do')
        expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled()
      })

      it('stays silent on a refresh while the popover is closed and clears an older notice', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        await pickInProgress(user, container)
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2 })} />)
        await waitFor(() => expect(screen.getByTestId('move-notice')).toHaveTextContent('changed elsewhere'))
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 3 })} />)
        await waitFor(() => expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement())
      })

      it('does not move focus on a version bump while the popover is closed', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        ;(document.activeElement as HTMLElement | null)?.blur()
        expect(document.body).toHaveFocus()
        // e.g. the user's own title save returns through onUpdated.
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2 })} />)
        expect(screen.getByRole('button', { name: /^Move card: in / })).not.toHaveFocus()
        expect(document.body).toHaveFocus()
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
      })

      it('clears the notice when the popover is reopened', async () => {
        const conflict = { ok: false, error: axiosFailure(409, { code: 'version_conflict' }) }
        const onMoveCard = vi.fn().mockResolvedValueOnce(conflict).mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        const pick = async () => {
          const popover = container.querySelector('[class*="w-64"]')!
          await user.click(Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!)
          await user.click(screen.getByText('In Progress'))
          await user.click(screen.getByRole('button', { name: 'Move' }))
        }
        await openPopover(user)
        await pick()
        await waitFor(() => expect(screen.getByText(/Card could not be moved/)).toBeInTheDocument())
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2 })} />)
        await waitFor(() => expect(screen.getByTestId('move-notice')).toHaveTextContent('This card was changed elsewhere. Its current location is shown.'))
        await openPopover(user)
        await pick()
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
      })

      const NOTICE_TEXT = 'This card was changed elsewhere. Its current location is shown.'
      const pickInProgress = async (user: ReturnType<typeof userEvent.setup>, container: HTMLElement) => {
        const popover = container.querySelector('[class*="w-64"]')!
        await user.click(Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!)
        await user.click(screen.getByText('In Progress'))
      }

      describe('own saves are not remote changes', () => {
        // Every save bumps the card version server-side and comes back through onUpdated.
        beforeEach(() => {
          mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) =>
            Promise.resolve({ ...makeCard(), ...patch, version: 2 }))
        })

        it('keeps the popover open and silent when the user\'s own title save returns while it is open', async () => {
          const board = makeBoardWithTwoCols()
          const props = defaultProps()
          const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
          const user = userEvent.setup()
          const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
          const title = screen.getByDisplayValue('Test Card')
          await user.click(title)
          fireEvent.change(title, { target: { value: 'My edit' } })
          await openPopover(user) // blurs the title: the save starts
          await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledWith(expect.anything(), expect.anything(), { title: 'My edit' }))
          // the save returns through onUpdated: the live card now carries the bumped version
          rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ title: 'My edit', version: 2 })} />)
          expect(screen.getByText('Move to')).toBeInTheDocument()
          expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
        })

        it('does not close a popover opened after the user\'s own save', async () => {
          const board = makeBoardWithTwoCols()
          const props = defaultProps()
          const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
          const user = userEvent.setup()
          const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
          const title = screen.getByDisplayValue('Test Card')
          fireEvent.change(title, { target: { value: 'My edit' } })
          fireEvent.blur(title)
          await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
          await openPopover(user)
          rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ title: 'My edit', version: 2 })} />)
          expect(screen.getByText('Move to')).toBeInTheDocument()
          expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
        })

        it('shows no notice for an own save after the popover was cancelled with an error showing', async () => {
          const onMoveCard = vi.fn().mockResolvedValue({ ok: false, error: axiosFailure(409, { code: 'wip_limit_exceeded', column_name: 'In Progress' }) })
          const board = makeBoardWithTwoCols()
          const props = defaultProps()
          const user = userEvent.setup()
          const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
          await openPopover(user)
          await pickInProgress(user, container)
          await user.click(screen.getByRole('button', { name: 'Move' }))
          await waitFor(() => expect(screen.getByText(/has reached its limit/)).toBeInTheDocument())
          await user.click(screen.getByRole('button', { name: 'Cancel' }))
          const title = screen.getByDisplayValue('Test Card')
          fireEvent.change(title, { target: { value: 'My edit' } })
          fireEvent.blur(title)
          await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
          rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ title: 'My edit', version: 2 })} />)
          expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
        })
      })

      it('shows the notice and closes for a real remote bump that moves the card elsewhere', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        await pickInProgress(user, container)
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2, column: 10, swimlane: 21 })} />)
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(screen.getByTestId('move-notice')).toHaveTextContent(NOTICE_TEXT)
      })

      it('closes silently when the popover showed a limit error and an admin forced move lands on its target', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: false, error: axiosFailure(409, { code: 'wip_limit_exceeded', column_name: 'In Progress' }) })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        await pickInProgress(user, container)
        await user.click(screen.getByRole('button', { name: 'Move' }))
        await waitFor(() => expect(screen.getByText(/has reached its limit/)).toBeInTheDocument())
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2, column: 11, swimlane: 20 })} />)
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
      })

      it('ignores a version bump from its own in-flight move, then closes once it resolves', async () => {
        let resolveMove!: (v: MoveOutcome) => void
        const onMoveCard = vi.fn().mockImplementation(() => new Promise<MoveOutcome>((r) => { resolveMove = r }))
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        await pickInProgress(user, container)
        await user.click(screen.getByRole('button', { name: 'Move' }))
        // useBoard swaps in the server's card (new version, new location) before the call resolves.
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2, column: 11, swimlane: 20 })} />)
        expect(screen.getByText('Move to')).toBeInTheDocument()
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
        await act(async () => { resolveMove({ ok: true }) })
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
      })

      it('treats a socket echo that beats the save response as its own, not a remote change', async () => {
        let resolveSave!: (c: unknown) => void
        mockUpdateCard.mockImplementation(() => new Promise((r) => { resolveSave = r }))
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const user = userEvent.setup()
        const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        const title = screen.getByDisplayValue('Test Card')
        await user.click(title)
        fireEvent.change(title, { target: { value: 'My edit' } })
        await openPopover(user) // blur starts the save; popover opens
        // The board applies the echo of our PATCH before the HTTP response returns.
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ title: 'My edit', version: 2 })} />)
        expect(screen.getByText('Move to')).toBeInTheDocument()
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
        await act(async () => { resolveSave({ ...makeCard(), title: 'My edit', version: 2 }) })
        expect(screen.getByText('Move to')).toBeInTheDocument()
      })

      it('a failed save does not roll the version back behind a refresh that landed while it was in flight', async () => {
        const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
        mockGetChecklist.mockResolvedValue([{ id: 1, text: 'Item 1', is_checked: false, position: 0 }])
        mockUpdateChecklistItem.mockResolvedValue({ id: 1, text: 'Item 1', is_checked: true, position: 0 })
        let rejectSave!: (e: Error) => void
        mockUpdateCard.mockImplementation(() => new Promise((_r, rej) => { rejectSave = rej }))
        const props = defaultProps()
        const user = userEvent.setup()
        const { rerender } = render(<CardDetail {...props} />)
        await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
        const title = screen.getByDisplayValue('Test Card')
        fireEvent.change(title, { target: { value: 'Edit' } })
        fireEvent.blur(title)
        rerender(<CardDetail {...props} card={makeCard({ version: 9 })} />)
        await act(async () => { rejectSave(new Error('boom')) })
        await user.click(screen.getAllByRole('checkbox')[0])
        await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
        expect((props.onUpdated as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0].version).toBe(9)
      })

      it('ignores the rollback of a failed own move (older version): the error stays, and the later conflict reload still closes with the notice', async () => {
        let resolveMove!: (v: MoveOutcome) => void
        const onMoveCard = vi.fn().mockImplementation(() => new Promise<MoveOutcome>((r) => { resolveMove = r }))
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 1 })} />)
        await openPopover(user)
        await pickInProgress(user, container)
        await user.click(screen.getByRole('button', { name: 'Move' }))
        // a remote edit arrives during the request, then useBoard rolls back to the older snapshot
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2, title: 'Remote' })} />)
        // (React can batch the rollback with the move settling, so the in-flight guard is already off)
        await act(async () => {
          rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 1 })} />)
          resolveMove({ ok: false, error: axiosFailure(409, { code: 'version_conflict' }) })
        })
        expect(screen.getByText('Move to')).toBeInTheDocument()
        expect(screen.getByText(/Card could not be moved/)).toBeInTheDocument()
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
        // the conflict reload then lands with a newer version: durable notice
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 3, title: 'Remote' })} />)
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(screen.getByTestId('move-notice')).toHaveTextContent(NOTICE_TEXT)
      })

      it('syncs the real location when a remote move lands before the own move settles', async () => {
        let resolveMove!: (v: MoveOutcome) => void
        const onMoveCard = vi.fn().mockImplementation(() => new Promise<MoveOutcome>((r) => { resolveMove = r }))
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        await pickInProgress(user, container)
        await user.click(screen.getByRole('button', { name: 'Move' }))
        // the conflict reload (or a remote move) arrives before the request settles
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 3, column: 10, swimlane: 21 })} />)
        await act(async () => { resolveMove({ ok: false, error: axiosFailure(409, { code: 'version_conflict' }) }) })
        expect(screen.getByText(/Card could not be moved/)).toBeInTheDocument()
        expect(screen.getByTitle('Customer B')).toBeInTheDocument()
      })

      it('treats a version bump that comes with a location change as remote even while an own save is in flight', async () => {
        mockUpdateCard.mockImplementation(() => new Promise(() => {}))
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const user = userEvent.setup()
        const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        const title = screen.getByDisplayValue('Test Card')
        await user.click(title)
        fireEvent.change(title, { target: { value: 'My edit' } })
        await openPopover(user) // blur starts the save, popover opens
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2, column: 11 })} />)
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(screen.getByTestId('move-notice')).toHaveTextContent(NOTICE_TEXT)
      })

      describe('label saves and title restores', () => {
        beforeEach(() => {
          mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) =>
            Promise.resolve({ ...makeCard(), ...patch, version: 2 }))
        })

        it('an own label toggle keeps an open popover open when its version comes back', async () => {
          const board = makeBoardWithTwoCols()
          const props = defaultProps()
          const user = userEvent.setup()
          const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={vi.fn()} />)
          await openPopover(user)
          await user.click(screen.getByRole('button', { name: 'Bug' }))
          await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
          rerender(<CardDetail {...props} board={board} onMoveCard={vi.fn()} card={makeCard({ version: 2 })} />)
          expect(screen.getByText('Move to')).toBeInTheDocument()
          expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
        })

        it('an own label create keeps an open popover open when its version comes back', async () => {
          const { createLabel } = await import('../api/boards')
          ;(createLabel as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, uid: 'x', name: 'Urgent', color: '#ff0000' })
          const board = makeBoardWithTwoCols()
          const props = defaultProps()
          const user = userEvent.setup()
          const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={vi.fn()} />)
          await openPopover(user)
          await user.click(screen.getByText('+ New label'))
          const input = screen.getByPlaceholderText('Label name')
          fireEvent.change(input, { target: { value: 'Urgent' } })
          fireEvent.keyDown(input, { key: 'Enter' })
          await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
          rerender(<CardDetail {...props} board={board} onMoveCard={vi.fn()} card={makeCard({ version: 2 })} />)
          expect(screen.getByText('Move to')).toBeInTheDocument()
          expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
        })

        it('Escape in the title restores the last saved title, taking a remote one the user had not touched (#3361)', async () => {
          const props = defaultProps()
          const { rerender } = render(<CardDetail {...props} />)
          rerender(<CardDetail {...props} card={makeCard({ title: 'Renamed remotely', version: 5 })} />)
          const title = screen.getByDisplayValue('Renamed remotely')
          title.focus()
          fireEvent.change(title, { target: { value: 'half typed' } })
          fireEvent.keyDown(title, { key: 'Escape' })
          expect(screen.getByDisplayValue('Renamed remotely')).toBeInTheDocument()
          expect(mockUpdateCard).not.toHaveBeenCalled()
        })

        it('clearing the title restores the last saved title and sends nothing', async () => {
          const props = defaultProps()
          const { rerender } = render(<CardDetail {...props} />)
          rerender(<CardDetail {...props} card={makeCard({ title: 'Renamed remotely', version: 5 })} />)
          const title = screen.getByDisplayValue('Renamed remotely')
          fireEvent.change(title, { target: { value: '   ' } })
          fireEvent.blur(title)
          await waitFor(() => expect(screen.getByDisplayValue('Renamed remotely')).toBeInTheDocument())
          expect(mockUpdateCard).not.toHaveBeenCalled()
        })
      })

      it('keeps localCard.version current after its own move resolves, so a checklist onUpdated does not write the old one back', async () => {
        const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
        mockGetChecklist.mockResolvedValue([{ id: 1, text: 'Item 1', is_checked: false, position: 0 }])
        mockUpdateChecklistItem.mockResolvedValue({ id: 1, text: 'Item 1', is_checked: true, position: 0 })
        let resolveMove!: (v: MoveOutcome) => void
        const onMoveCard = vi.fn().mockImplementation(() => new Promise<MoveOutcome>((r) => { resolveMove = r }))
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
        await openPopover(user)
        await pickInProgress(user, container)
        await user.click(screen.getByRole('button', { name: 'Move' }))
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 5, column: 11 })} />)
        await act(async () => { resolveMove({ ok: true }) })
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        await user.click(screen.getAllByRole('checkbox')[0])
        await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
        expect((props.onUpdated as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0].version).toBe(5)
      })

      it('leaves focus on a field outside the popover when the popover closes on a remote bump', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        const description = screen.getByTestId('rich-text-editor')
        description.focus()
        expect(description).toHaveFocus()
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2, column: 11 })} />)
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(description).toHaveFocus()
      })

      describe('title baseline (live card must not drift the blur check)', () => {
        it('sends no PATCH when the title is only focused and blurred after a remote rename', async () => {
          const props = defaultProps()
          const { rerender } = render(<CardDetail {...props} />)
          rerender(<CardDetail {...props} card={makeCard({ title: 'Renamed remotely', version: 2 })} />)
          const title = screen.getByDisplayValue('Renamed remotely')
          fireEvent.focus(title)
          fireEvent.blur(title)
          await new Promise((r) => setTimeout(r, 20))
          expect(mockUpdateCard).not.toHaveBeenCalled()
        })

        it('still saves a title the user typed after a remote rename', async () => {
          const props = defaultProps()
          const { rerender } = render(<CardDetail {...props} />)
          rerender(<CardDetail {...props} card={makeCard({ title: 'Renamed remotely', version: 2 })} />)
          const title = screen.getByDisplayValue('Renamed remotely')
          fireEvent.change(title, { target: { value: 'Typed by me' } })
          fireEvent.blur(title)
          await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledWith(expect.anything(), expect.anything(), { title: 'Typed by me' }))
        })

        it('A to B to A still saves the second rename back', async () => {
          mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) =>
            Promise.resolve({ ...makeCard(), ...patch, version: 2 }))
          const props = defaultProps()
          const { rerender } = render(<CardDetail {...props} />)
          const title = screen.getByDisplayValue('Test Card')
          fireEvent.change(title, { target: { value: 'B' } })
          fireEvent.blur(title)
          await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(1))
          rerender(<CardDetail {...props} card={makeCard({ title: 'B', version: 2 })} />)
          fireEvent.change(screen.getByDisplayValue('B'), { target: { value: 'Test Card' } })
          fireEvent.blur(screen.getByDisplayValue('Test Card'))
          await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(2))
          expect(mockUpdateCard).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { title: 'Test Card' })
        })
      })

      it('does not write the pre-refresh version back through a checklist onUpdated', async () => {
        const mockGetChecklist = getChecklist as ReturnType<typeof vi.fn>
        mockGetChecklist.mockResolvedValue([{ id: 1, text: 'Item 1', is_checked: false, position: 0 }])
        mockUpdateChecklistItem.mockResolvedValue({ id: 1, text: 'Item 1', is_checked: true, position: 0 })
        const props = defaultProps()
        const { rerender } = render(<CardDetail {...props} />)
        await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
        rerender(<CardDetail {...props} card={makeCard({ version: 7 })} />)
        await userEvent.setup().click(screen.getAllByRole('checkbox')[0])
        await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
        const last = (props.onUpdated as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0]
        expect(last.version).toBe(7)
      })

      it('does not steal focus from another field on a version bump', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const { rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        const title = screen.getByDisplayValue('Test Card')
        title.focus()
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2 })} />)
        expect(title).toHaveFocus()
      })

      it('keeps the inline error when its own failed move is rolled back (location changes, version does not)', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: false, error: axiosFailure(409, { code: 'wip_limit_exceeded', column_name: 'In Progress' }) })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        const popover = container.querySelector('[class*="w-64"]')!
        await user.click(Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!)
        await user.click(screen.getByText('In Progress'))
        await user.click(screen.getByRole('button', { name: 'Move' }))
        await waitFor(() => expect(screen.getByText(/has reached its limit/)).toBeInTheDocument())
        // Optimistic relocation, then rollback, both at the same version.
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ column: 11 })} />)
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ column: 10 })} />)
        expect(screen.getByText('Move to')).toBeInTheDocument()
        expect(screen.getByText(/has reached its limit/)).toBeInTheDocument()
      })

      it('returns focus to the Move button when the refresh closes the popover', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        const popover = container.querySelector('[class*="w-64"]')!
        ;(popover.querySelector('button') as HTMLButtonElement).focus()
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2, column: 11 })} />)
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(screen.getByRole('button', { name: /^Move card: in / })).toHaveFocus()
      })

      const columnFact = () => within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: /^Move card: in / })

      it('returns focus to the Column fact when the refresh closes a popover it opened (#1916)', async () => {
        const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await user.click(columnFact())
        const popover = container.querySelector('[class*="w-64"]')!
        ;(popover.querySelector('button') as HTMLButtonElement).focus()
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ version: 2, column: 11 })} />)
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(columnFact()).toHaveFocus()
      })

      it('Cancel returns focus to the Move button when it opened the popover (#1916)', async () => {
        const board = makeBoardWithTwoCols()
        const user = userEvent.setup()
        render(<CardDetail {...defaultProps()} board={board} onMoveCard={vi.fn()} />)
        await openPopover(user)
        await user.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(screen.queryByText('Move to')).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: /^Move card: in / })).toHaveFocus()
      })

      it('Cancel returns focus to the Column fact when it opened the popover (#1916)', async () => {
        const board = makeBoardWithTwoCols()
        const user = userEvent.setup()
        render(<CardDetail {...defaultProps()} board={board} onMoveCard={vi.fn()} />)
        await user.click(columnFact())
        await user.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(screen.queryByText('Move to')).not.toBeInTheDocument()
        expect(columnFact()).toHaveFocus()
      })

      it('does not close the popover for the optimistic update of its own in-flight move', async () => {
        let resolveMove!: (v: MoveOutcome) => void
        const onMoveCard = vi.fn().mockImplementation(() => new Promise<MoveOutcome>((r) => { resolveMove = r }))
        const board = makeBoardWithTwoCols()
        const props = defaultProps()
        const user = userEvent.setup()
        const { container, rerender } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
        await openPopover(user)
        const popover = container.querySelector('[class*="w-64"]')!
        await user.click(Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!)
        await user.click(screen.getByText('In Progress'))
        await user.click(screen.getByRole('button', { name: 'Move' }))
        // useBoard's optimistic update relocates the card while the request is in flight.
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} card={makeCard({ column: 11 })} />)
        expect(screen.getByText('Move to')).toBeInTheDocument()
        await act(async () => { resolveMove({ ok: true }) })
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
      })
    })

    // The toast's override is outside the panel's focus trap (#1732), so a
    // keyboard user cannot reach it while the panel is open (there is no
    // backdrop since #1914, but the trap stands); the popover offers it itself
    // on a soft-limit refusal.
    describe('admin override in Move popover (#1772)', () => {
      const wipBody = { code: 'wip_limit_exceeded', column_name: 'In Progress', current_count: 3, wip_limit: 3 }
      const hardBody = { code: 'wip_hard_blocked', column_name: 'In Progress', current_count: 3, wip_limit: 3 }
      const weightBody = { code: 'weight_limit_exceeded', column_name: 'In Progress', current_weight: 8, card_weight: 3, weight_limit: 10 }
      const overrideName = 'Move anyway (admin override)'

      type ForceFn = (cardId: number, columnId: number, swimlaneId: number, position: number) => Promise<MoveOutcome>
      const setup = async (opts: {
        moveResult: MoveOutcome
        role?: BoardFull['current_user_role']
        onForceMoveCard?: ForceFn | null
        boardExtra?: Partial<BoardFull>
        onEntryFillIn?: (t: EntryFillTarget) => void
      }) => {
        const board = { ...makeBoardWithTwoCols(), current_user_role: opts.role ?? 'admin', ...opts.boardExtra }
        const onMoveCard = vi.fn().mockResolvedValue(opts.moveResult)
        const onForceMoveCard = opts.onForceMoveCard === null ? undefined : (opts.onForceMoveCard ?? vi.fn<ForceFn>().mockResolvedValue({ ok: true }))
        const props = defaultProps()
        const user = userEvent.setup()
        const utils = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} onForceMoveCard={onForceMoveCard} onEntryFillIn={opts.onEntryFillIn} />)
        await user.click(screen.getByRole('button', { name: /^Move card: in / }))
        const popover = utils.container.querySelector('[class*="w-64"]')!
        await user.click(Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!)
        await user.click(screen.getByText('In Progress'))
        await user.click(screen.getByRole('button', { name: 'Move' }))
        await waitFor(() => expect(filledAlert()).toHaveTextContent(/Card could not be moved/))
        return { ...utils, user, props, board, onMoveCard, onForceMoveCard }
      }

      // #1923: the assignee basis collects a required reason; others get a hint.
      const assigneeSetup = async (assignedBy: number, onForceMoveCard = vi.fn().mockResolvedValue({ ok: true })) => {
        const me = { id: 7, username: 'ada', display_name: 'Ada', avatar_url: '' }
        const base = defaultProps()
        const board = { ...makeBoardWithTwoCols(), current_user_role: 'member' as const, allow_assignee_override: true }
        const user = userEvent.setup()
        const utils = render(
          <CardDetail {...base} card={{ ...base.card, assignee: me, assigned_by: assignedBy }} board={board}
            currentUser={me as never} onForceMoveCard={onForceMoveCard}
            onMoveCard={vi.fn().mockResolvedValue({ ok: false, error: axiosFailure(409, wipBody) })} />,
        )
        await user.click(screen.getByRole('button', { name: /^Move card: in / }))
        const popover = utils.container.querySelector('[class*="w-64"]')!
        await user.click(Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!)
        await user.click(screen.getByText('In Progress'))
        await user.click(screen.getByRole('button', { name: 'Move' }))
        await waitFor(() => expect(filledAlert()).toHaveTextContent(/Card could not be moved/))
        return { user, onForceMoveCard, card: base.card }
      }

      it('eligible assignee gives a reason before the forced move is sent (#1923)', async () => {
        const { user, onForceMoveCard, card } = await assigneeSetup(9)
        await user.click(screen.getByRole('button', { name: 'Move anyway (assignee override)' }))
        const submit = screen.getByRole('button', { name: 'Move anyway' })
        await user.click(submit)
        expect(onForceMoveCard).not.toHaveBeenCalled()
        // Escape closes only the reason box and returns to the link.
        await user.keyboard('{Escape}')
        expect(screen.queryByLabelText('Reason (required)')).not.toBeInTheDocument()
        // A layout effect, so focus is there as soon as the click resolves (#2631).
        expect(screen.getByRole('button', { name: 'Move anyway (assignee override)' })).toHaveFocus()
        await user.click(screen.getByRole('button', { name: 'Move anyway (assignee override)' }))
        await user.type(screen.getByLabelText('Reason (required)'), ' Customer deadline ')
        await user.click(screen.getByRole('button', { name: 'Move anyway' }))
        expect(onForceMoveCard).toHaveBeenCalledWith(card.id, expect.any(Number), expect.any(Number), 9999, undefined, 'Customer deadline')
      })

      it('a hard refusal after the reason focuses Move in the same update (#2608)', async () => {
        let answer!: (r: MoveOutcome) => void
        const { user } = await assigneeSetup(9, vi.fn().mockReturnValue(new Promise((resolve) => { answer = resolve })))
        await user.click(screen.getByRole('button', { name: 'Move anyway (assignee override)' }))
        await user.type(screen.getByLabelText('Reason (required)'), 'Customer deadline')
        await user.click(screen.getByRole('button', { name: 'Move anyway' }))
        answer({ ok: false, error: axiosFailure(409, hardBody) })
        let focused: Element | null = null
        await waitFor(() => {
          expect(screen.queryByLabelText('Reason (required)')).not.toBeInTheDocument()
          focused = document.activeElement
        })
        expect(focused).toBe(screen.getByRole('button', { name: 'Move' }))
      })

      // #2571: entry-requirements parity with the move toast.
      const amountDef = { id: 81, uid: 'f-amount', name: 'Amount', field_type: 'number', choices: [], position: 0, show_on_card: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '' } as BoardFull['custom_field_definitions'][number]
      const entryBody = (mode: 'block' | 'hard' = 'block') => ({
        code: 'entry_requirements_unmet', detail: 'x', column_name: 'In Progress', mode, also: ['In Progress is at its WIP limit (3/3).'],
        unmet: [{ requirement_uid: 'r1', operator: 'gt', operand: '50000', field_uid: 'f-amount', field_name: 'Amount', field_set_uid: null, field_set_name: null }],
      })

      it('entry refusal: lists what is unmet, and the admin override asks for a reason (#2571)', async () => {
        const { user, onForceMoveCard } = await setup({ moveResult: { ok: false, error: axiosFailure(409, entryBody()) }, boardExtra: { custom_field_definitions: [amountDef] } })
        expect(screen.getByTestId('move-entry-needs')).toHaveTextContent('Needs: Amount more than 50,000.')
        expect(screen.getByTestId('move-entry-needs')).toHaveTextContent('Also: In Progress is at its WIP limit (3/3).')
        await user.click(screen.getByRole('button', { name: overrideName }))
        expect(onForceMoveCard).not.toHaveBeenCalled()
        await user.type(screen.getByLabelText('Reason (required)'), 'Partner deal')
        await user.click(screen.getByRole('button', { name: 'Move anyway' }))
        expect(onForceMoveCard).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), expect.any(Number), 9999, undefined, 'Partner deal')
      })

      it('entry refusal: Fill in opens the fill dialog for the refused TARGET column, every unmet item (#2571)', async () => {
        const onEntryFillIn = vi.fn()
        const { user, props } = await setup({ moveResult: { ok: false, error: axiosFailure(409, entryBody()) }, boardExtra: { custom_field_definitions: [amountDef], custom_field_sets: [] }, onEntryFillIn })
        await user.click(screen.getByRole('button', { name: 'Fill in' }))
        expect(onEntryFillIn).toHaveBeenCalledWith({ cardId: props.card.id, columnId: expect.any(Number), swimlaneId: expect.any(Number), position: 9999, columnName: 'In Progress', unmet: entryBody().unmet })
        expect(screen.queryByRole('button', { name: 'Move' })).not.toBeInTheDocument()
      })

      it('entry refusal without a dialog host: Fill in closes the popover and goes to the first unmet field (#2571)', async () => {
        const { user } = await setup({ moveResult: { ok: false, error: axiosFailure(409, entryBody()) }, boardExtra: { custom_field_definitions: [amountDef], custom_field_sets: [] } })
        await user.click(screen.getByRole('button', { name: 'Fill in' }))
        expect(screen.queryByRole('button', { name: 'Move' })).not.toBeInTheDocument()
        await waitFor(() => expect(document.activeElement?.closest('[data-fact-section="field:81"]')).not.toBeNull())
      })

      it('entry refusal: a member who cannot override is told who can, tied to Move (#3626)', async () => {
        await setup({ role: 'member', moveResult: { ok: false, error: axiosFailure(409, entryBody()) }, boardExtra: { custom_field_definitions: [amountDef] } })
        const line = screen.getByText('A board admin can move it anyway.')
        expect(screen.getByRole('button', { name: 'Move' })).toHaveAttribute('aria-describedby', line.id)
        expect(line.closest('[role="alert"]')).toBeNull()
      })

      it('Hard entry refusal: no override, the Hard hint, Fill in still offered (#2571)', async () => {
        await setup({ moveResult: { ok: false, error: axiosFailure(409, entryBody('hard')) }, boardExtra: { custom_field_definitions: [amountDef] } })
        expect(screen.queryByRole('button', { name: overrideName })).not.toBeInTheDocument()
        expect(screen.getByText("No one can override this column's requirements. Change them in Column settings.")).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Fill in' })).toBeInTheDocument()
      })

      it('a member with no override path gets the soft next step, a hard limit the hard one (#3231)', async () => {
        const { unmount } = await setup({ role: 'member', moveResult: { ok: false, error: axiosFailure(409, wipBody) } })
        expect(screen.getByText('Move a card out of "In Progress" first, or ask a board admin to move it anyway.')).toBeInTheDocument()
        unmount()
        await setup({ moveResult: { ok: false, error: axiosFailure(409, hardBody) } })
        expect(screen.getByText('To unblock, move a card out of "In Progress", or raise the limit in Column settings.')).toBeInTheDocument()
      })

      it('self-assigned: a hint instead of an override (#1923)', async () => {
        await assigneeSetup(7)
        expect(screen.getByText(/You assigned this card to yourself/)).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /Move anyway/ })).not.toBeInTheDocument()
      })

      it('admin + wip_limit_exceeded: shows the numbers and the override, described by the alert', async () => {
        await setup({ moveResult: { ok: false, error: axiosFailure(409, wipBody) } })
        const alert = filledAlert()
        expect(alert).toHaveTextContent('Card could not be moved — "In Progress" has reached its limit.')
        expect(alert).toHaveTextContent('Limit 3 cards, 3 active.')
        const override = screen.getByRole('button', { name: overrideName })
        expect(override).toHaveAttribute('aria-describedby', alert.id)
        expect(override).toHaveAttribute('aria-disabled', 'false')
        // The link is an action, not part of the announcement.
        expect(alert).not.toContainElement(override)
        // Nothing is auto-focused when the failure appears.
        expect(override).not.toHaveFocus()
      })

      it('member: shows the numbers but no override', async () => {
        await setup({ moveResult: { ok: false, error: axiosFailure(409, wipBody) }, role: 'member' })
        expect(filledAlert()).toHaveTextContent('Limit 3 cards, 3 active.')
        expect(screen.queryByRole('button', { name: overrideName })).not.toBeInTheDocument()
      })

      it('admin + wip_hard_blocked: shows the numbers but no override', async () => {
        await setup({ moveResult: { ok: false, error: axiosFailure(409, hardBody) } })
        expect(filledAlert()).toHaveTextContent('Limit 3 cards, 3 active.')
        expect(screen.queryByRole('button', { name: overrideName })).not.toBeInTheDocument()
      })

      // #1150: the row's own limits name the row, and only the soft one
      // offers the override.
      it('admin + swimlane_wip_limit_exceeded: names the swimlane and offers the override', async () => {
        const body = { code: 'swimlane_wip_limit_exceeded', column_name: 'In Progress', swimlane_name: 'Customer A', current_count: 2, wip_limit: 2 }
        await setup({ moveResult: { ok: false, error: axiosFailure(409, body) } })
        const alert = filledAlert()
        expect(alert).toHaveTextContent('Card could not be moved — swimlane "Customer A" has reached its limit.')
        expect(alert).toHaveTextContent('Swimlane "Customer A": limit 2 cards, 2 active.')
        expect(screen.getByRole('button', { name: overrideName })).toBeInTheDocument()
      })

      it('admin + swimlane_wip_hard_blocked: no override', async () => {
        const body = { code: 'swimlane_wip_hard_blocked', detail: 'x', column_name: 'In Progress', swimlane_name: 'Customer A', current_count: 1, wip_limit: 1 }
        await setup({ moveResult: { ok: false, error: axiosFailure(409, body) } })
        expect(filledAlert()).toHaveTextContent('Swimlane "Customer A": limit 1 card, 1 active.')
        expect(screen.queryByRole('button', { name: overrideName })).not.toBeInTheDocument()
      })

      it('admin + weight_limit_exceeded: shows the weight line and the override', async () => {
        await setup({ moveResult: { ok: false, error: axiosFailure(409, weightBody) }, role: 'site_admin' })
        expect(filledAlert()).toHaveTextContent('Weight would reach 11 of 10 (this card +3).')
        expect(screen.getByRole('button', { name: overrideName })).toBeInTheDocument()
      })

      it.each([
        ['a network error', Object.assign(new Error('Network Error'), { isAxiosError: true })],
        ['a 403', axiosFailure(403, { detail: 'no' })],
        ['a version conflict', axiosFailure(409, { code: 'version_conflict', detail: 'stale', current_version: 2 })],
      ])('admin + %s: no override and no numbers', async (_label, error) => {
        await setup({ moveResult: { ok: false, error } })
        const alert = filledAlert()
        expect(alert).not.toHaveTextContent(/Limit \d|Weight would reach/)
        expect(screen.queryByRole('button', { name: overrideName })).not.toBeInTheDocument()
      })

      it('shows no override when onForceMoveCard is not provided', async () => {
        await setup({ moveResult: { ok: false, error: axiosFailure(409, wipBody) }, onForceMoveCard: null })
        expect(filledAlert()).toHaveTextContent('Limit 3 cards, 3 active.')
        expect(screen.queryByRole('button', { name: overrideName })).not.toBeInTheDocument()
      })

      it('calls onForceMoveCard once with the popover target and locks the popover while in flight', async () => {
        let resolveForce!: (v: MoveOutcome) => void
        const onForceMoveCard = vi.fn<ForceFn>().mockImplementation(() => new Promise<MoveOutcome>((r) => { resolveForce = r }))
        const { user, props } = await setup({ moveResult: { ok: false, error: axiosFailure(409, wipBody) }, onForceMoveCard })
        await user.click(screen.getByRole('button', { name: overrideName }))
        expect(onForceMoveCard).toHaveBeenCalledTimes(1)
        expect(onForceMoveCard).toHaveBeenCalledWith(1, 11, 20, 9999)
        const pending = screen.getByRole('button', { name: 'Moving anyway…' })
        expect(pending).toHaveAttribute('aria-disabled', 'true')
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
        expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled()
        // Both target dropdowns are locked too: the target is in flight.
        const popover = document.querySelector('[class*="w-64"]')!
        const triggers = Array.from(popover.querySelectorAll('button'))
        expect(triggers.find((b) => b.textContent?.includes('Customer A'))).toBeDisabled()
        expect(triggers.find((b) => b.textContent?.includes('In Progress'))).toBeDisabled()
        // A second activation while in flight is ignored.
        await user.click(pending)
        expect(onForceMoveCard).toHaveBeenCalledTimes(1)
        // Escape is swallowed: closing would hide the outcome, and the panel stays open.
        await user.keyboard('{Escape}')
        expect(screen.getByText('Move to')).toBeInTheDocument()
        expect(props.onClose).not.toHaveBeenCalled()
        // The header Move trigger cannot toggle the popover closed either.
        await user.click(screen.getByRole('button', { name: /^Move card: in / }))
        expect(screen.getByRole('button', { name: 'Moving anyway…' })).toBeInTheDocument()
        await act(async () => { resolveForce({ ok: true }) })
      })

      it('on success closes the popover silently, shows the target column and focuses the Move trigger', async () => {
        await setup({ moveResult: { ok: false, error: axiosFailure(409, wipBody) } })
        await userEvent.setup().click(screen.getByRole('button', { name: overrideName }))
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(screen.getByTitle('In Progress')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: /^Move card: in / })).toHaveFocus()
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
      })

      it('on success returns focus to the Column fact when it opened the popover (#1916)', async () => {
        const board = { ...makeBoardWithTwoCols(), current_user_role: 'admin' as const }
        const onMoveCard = vi.fn().mockResolvedValue({ ok: false, error: axiosFailure(409, wipBody) })
        const onForceMoveCard = vi.fn<ForceFn>().mockResolvedValue({ ok: true })
        const user = userEvent.setup()
        const { container } = render(<CardDetail {...defaultProps()} board={board} onMoveCard={onMoveCard} onForceMoveCard={onForceMoveCard} />)
        await user.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: /^Move card: in / }))
        const popover = container.querySelector('[class*="w-64"]')!
        await user.click(Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('To Do'))!)
        await user.click(screen.getByText('In Progress'))
        await user.click(screen.getByRole('button', { name: 'Move' }))
        await user.click(await screen.findByRole('button', { name: overrideName }))
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: /^Move card: in / })).toHaveFocus()
      })

      it('stays silent when the forced move bumps the live card version mid-flight', async () => {
        let resolveForce!: (v: MoveOutcome) => void
        const onForceMoveCard = vi.fn<ForceFn>().mockImplementation(() => new Promise<MoveOutcome>((r) => { resolveForce = r }))
        const { user, props, board, onMoveCard, rerender } = await setup({ moveResult: { ok: false, error: axiosFailure(409, wipBody) }, onForceMoveCard })
        await user.click(screen.getByRole('button', { name: overrideName }))
        // useBoard writes the server's card (new version, target location) before the promise settles.
        rerender(<CardDetail {...props} board={board} onMoveCard={onMoveCard} onForceMoveCard={onForceMoveCard} card={makeCard({ version: 2, column: 11, swimlane: 20 })} />)
        expect(screen.getByText('Move to')).toBeInTheDocument()
        await act(async () => { resolveForce({ ok: true }) })
        await waitFor(() => expect(screen.queryByText('Move to')).not.toBeInTheDocument())
        expect(screen.getByTestId('move-notice')).toBeEmptyDOMElement()
        expect(screen.getByTitle('In Progress')).toBeInTheDocument()
      })

      it('on failure names the cause inline, drops the override and focuses the popover Move button', async () => {
        const onForceMoveCard = vi.fn<ForceFn>().mockResolvedValue({ ok: false, error: Object.assign(new Error('Network Error'), { isAxiosError: true }) })
        const { user } = await setup({ moveResult: { ok: false, error: axiosFailure(409, wipBody) }, onForceMoveCard })
        await user.click(screen.getByRole('button', { name: overrideName }))
        await waitFor(() => expect(filledAlert()).toHaveTextContent('Card could not be moved — a network error occurred.'))
        expect(filledAlert()).not.toHaveTextContent('Limit 3 cards')
        expect(screen.queryByRole('button', { name: overrideName })).not.toBeInTheDocument()
        expect(screen.getByText('Move to')).toBeInTheDocument()
        await waitFor(() => expect(screen.getByRole('button', { name: 'Move' })).toHaveFocus())
      })

      it('on a hard-block refusal of the forced move drops the override and focuses the popover Move button', async () => {
        const onForceMoveCard = vi.fn<ForceFn>().mockResolvedValue({ ok: false, error: axiosFailure(409, hardBody) })
        const { user } = await setup({ moveResult: { ok: false, error: axiosFailure(409, wipBody) }, onForceMoveCard })
        await user.click(screen.getByRole('button', { name: overrideName }))
        await waitFor(() => expect(screen.queryByRole('button', { name: /Move anyway|Moving anyway/ })).not.toBeInTheDocument())
        expect(filledAlert()).toHaveTextContent('Card could not be moved — "In Progress" has reached its limit.')
        expect(filledAlert()).toHaveTextContent('Limit 3 cards, 3 active.')
        await waitFor(() => expect(screen.getByRole('button', { name: 'Move' })).toHaveFocus())
      })

      it('on a soft-limit refusal of the forced move keeps the override and its focus', async () => {
        const onForceMoveCard = vi.fn<ForceFn>().mockResolvedValue({ ok: false, error: axiosFailure(409, weightBody) })
        const { user } = await setup({ moveResult: { ok: false, error: axiosFailure(409, wipBody) }, onForceMoveCard })
        await user.click(screen.getByRole('button', { name: overrideName }))
        await waitFor(() => expect(filledAlert()).toHaveTextContent('Weight would reach 11 of 10 (this card +3).'))
        const override = screen.getByRole('button', { name: overrideName })
        expect(override).toHaveAttribute('aria-disabled', 'false')
        expect(override).toHaveFocus()
        expect(screen.getByRole('button', { name: 'Move' })).not.toHaveFocus()
      })

      it('shows the cause and focuses the popover Move button when onForceMoveCard rejects (defensive path)', async () => {
        const onForceMoveCard = vi.fn<ForceFn>().mockRejectedValue(new Error('boom'))
        const { user } = await setup({ moveResult: { ok: false, error: axiosFailure(409, wipBody) }, onForceMoveCard })
        await user.click(screen.getByRole('button', { name: overrideName }))
        await waitFor(() => expect(filledAlert()).toHaveTextContent('Card could not be moved — a network error occurred.'))
        expect(screen.queryByRole('button', { name: overrideName })).not.toBeInTheDocument()
        expect(screen.getByText('Move to')).toBeInTheDocument()
        await waitFor(() => expect(screen.getByRole('button', { name: 'Move' })).toHaveFocus())
      })

      it('changing the Column after a failure clears the message, the numbers and the override', async () => {
        const { user, container } = await setup({ moveResult: { ok: false, error: axiosFailure(409, wipBody) } })
        expect(screen.getByRole('button', { name: overrideName })).toBeInTheDocument()
        const popover = container.querySelector('[class*="w-64"]')!
        const colTrigger = Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('In Progress'))!
        await user.click(colTrigger)
        await user.click(screen.getByRole('option', { name: 'To Do' }))
        expect(filledAlerts()).toHaveLength(0)
        expect(screen.queryByRole('button', { name: overrideName })).not.toBeInTheDocument()
      })

      it('changing the Swimlane after a failure clears them too', async () => {
        const { user, container } = await setup({ moveResult: { ok: false, error: axiosFailure(409, weightBody) } })
        expect(screen.getByRole('button', { name: overrideName })).toBeInTheDocument()
        const popover = container.querySelector('[class*="w-64"]')!
        const laneTrigger = Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes('Customer A'))!
        await user.click(laneTrigger)
        await user.click(screen.getByRole('option', { name: 'Customer B' }))
        expect(filledAlerts()).toHaveLength(0)
        expect(screen.queryByRole('button', { name: overrideName })).not.toBeInTheDocument()
      })
    })
  })
  describe('save() error surfacing', () => {
    it('handles 403 save failure without crashing', async () => {
      const { updateCard } = await import('../api/cards')
      const mockUC = updateCard as ReturnType<typeof vi.fn>
      const err = Object.assign(new Error('Forbidden'), {
        response: { data: { detail: 'Assigning cards requires Moderator or Admin access — ask a board admin.' } },
      })
      mockUC.mockRejectedValueOnce(err)
      render(<CardDetail {...defaultProps()} />)
      const titleInput = screen.getByDisplayValue('Test Card')
      fireEvent.change(titleInput, { target: { value: 'Changed title' } })
      fireEvent.blur(titleInput)
      await waitFor(() => {
        expect(mockUC).toHaveBeenCalledWith(expect.anything(), expect.anything(), { title: 'Changed title' })
      })
    })

    it('handles generic save failure without crashing', async () => {
      const { updateCard } = await import('../api/cards')
      const mockUC = updateCard as ReturnType<typeof vi.fn>
      mockUC.mockRejectedValueOnce(new Error('Network error'))
      render(<CardDetail {...defaultProps()} />)
      const titleInput = screen.getByDisplayValue('Test Card')
      fireEvent.change(titleInput, { target: { value: 'Changed title' } })
      fireEvent.blur(titleInput)
      await waitFor(() => {
        expect(mockUC).toHaveBeenCalledWith(expect.anything(), expect.anything(), { title: 'Changed title' })
      })
    })
  })

  describe('assignee SelectDropdown disabled state', () => {
    it('assignee dropdown is enabled for card owner (member who created the card)', () => {
      const props = defaultProps()
      props.board = makeBoard({
        current_user_role: 'member',
        custom_field_definitions: [],
        swimlane_custom_field_definitions: [],
        members: [{ id: 1, user: fakeUser, role: 'member', is_moderator: false, joined_at: '' }],
      })
      props.card = makeCard({ created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" } }) // fakeUser is the creator
      render(<CardDetail {...props} currentUser={fakeUser} />)
      const trigger = screen.getByRole('combobox')
      expect(trigger).not.toBeDisabled()
    })

    it('assignee dropdown is disabled for non-owner member without moderator flag', () => {
      const otherUser: User = { ...fakeUser, id: 99, username: 'plain_member' }
      const props = defaultProps()
      props.board = makeBoard({
        current_user_role: 'member',
        custom_field_definitions: [],
        swimlane_custom_field_definitions: [],
        members: [{ id: 2, user: otherUser, role: 'member', is_moderator: false, joined_at: '' }],
      })
      props.card = makeCard({ created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" } }) // owned by fakeUser (id 1), not otherUser (id 99)
      render(<CardDetail {...props} currentUser={otherUser} />)
      const trigger = screen.getByRole('combobox')
      expect(trigger).toBeDisabled()
    })

    it('assignee dropdown is enabled for a moderator who does not own the card', () => {
      const modUser: User = { ...fakeUser, id: 99, username: 'mod_member' }
      const props = defaultProps()
      props.board = makeBoard({
        current_user_role: 'member',
        custom_field_definitions: [],
        swimlane_custom_field_definitions: [],
        members: [{ id: 2, user: modUser, role: 'member', is_moderator: true, joined_at: '' }],
      })
      props.card = makeCard({ created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" } }) // owned by fakeUser, not modUser
      render(<CardDetail {...props} currentUser={modUser} />)
      const trigger = screen.getByRole('combobox')
      expect(trigger).not.toBeDisabled()
    })

    it('assignee dropdown is enabled for an admin regardless of ownership', () => {
      const props = defaultProps() // board.current_user_role defaults to 'admin'
      props.card = makeCard({ created_by: { id: 99, username: "other", display_name: "Other", avatar_url: "" } }) // owned by someone else
      render(<CardDetail {...props} currentUser={fakeUser} />)
      const trigger = screen.getByRole('combobox')
      expect(trigger).not.toBeDisabled()
    })
  })

})

describe('CardDetail — MR/PR link section (#352)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_boardId: number, _cardId: number, patch: Record<string, unknown>) =>
      Promise.resolve({ ...makeCard(), ...patch })
    )
  })

  it('saves a pasted link through updateCard as a full external_ref object', async () => {
    const props = defaultProps()
    render(<CardDetail {...props} />)
    // #3305: the PR/MR field sits in Links and files, which an empty card shows from the Add row's Link.
    fireEvent.click(await within(await screen.findByTestId('card-add-row')).findByRole('button', { name: 'Link' }))
    await userEvent.click(screen.getByRole('button', { name: '+ Link a pull or merge request' }))
    await userEvent.click(screen.getByLabelText('URL'))
    await userEvent.paste('https://github.com/acme/web/pull/12')
    await userEvent.click(screen.getByRole('button', { name: 'Save link' }))
    const ref = { provider: 'github', ref: 'acme/web#12', url: 'https://github.com/acme/web/pull/12' }
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledWith(1, 1, { external_ref: ref }))
    expect(props.onUpdated).toHaveBeenCalledWith(expect.objectContaining({ external_ref: ref }))
    expect(await screen.findByRole('link', { name: 'acme/web#12, opens in new tab' })).toBeInTheDocument()
  })

  // #3508: the form and its own error line unmount with the Details tab, while the card stays open.
  it('reports a link refused after the tab was switched in the card header (#3508)', async () => {
    render(<ToastProvider><CardDetail {...defaultProps()} /></ToastProvider>)
    fireEvent.click(await within(await screen.findByTestId('card-add-row')).findByRole('button', { name: 'Link' }))
    await userEvent.click(screen.getByRole('button', { name: '+ Link a pull or merge request' }))
    await userEvent.click(screen.getByLabelText('URL'))
    await userEvent.paste('https://github.com/acme/web/pull/12')
    let refuse = () => {}
    mockUpdateCard.mockImplementationOnce(() => new Promise((_, reject) => { refuse = () => reject(new Error('offline')) }))
    await userEvent.click(screen.getByRole('button', { name: 'Save link' }))
    fireEvent.click(screen.getByRole('tab', { name: /Comments/ }))
    await act(async () => { refuse() })
    expect(screen.getByTestId('card-field-save-error')).toHaveTextContent("Couldn't save the pull request link. Check your connection and try again.")
    expect((document.body.textContent ?? '').match(/Couldn't save|not saved/g)).toHaveLength(1)
  })

  it('hides the section from a viewer when the card has no link', () => {
    const props = defaultProps()
    props.board = makeBoard({ current_user_role: 'viewer' })
    render(<CardDetail {...props} />)
    expect(screen.queryByText('Pull / merge request')).not.toBeInTheDocument()
  })
})

describe('CardDetail — custom fields (#371, #1236)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_boardId: number, _cardId: number, patch: Record<string, unknown>) =>
      Promise.resolve({ ...makeCard(), ...patch })
    )
  })

  const statusField = {
    id: 500, uid: 'cfduid00001', name: 'Status', field_type: 'dropdown' as const,
    choices: ['Red', 'Green', 'Blue'], position: 0, show_on_card: false,
    is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
  }

  // #1236 — CustomFieldEditRow wraps CustomFieldValueInput with no
  // `debounceMs` override, so it relies on the 600ms default (an autosave
  // surface, not a Save-button one). Dropdown commits immediately regardless
  // of debounce, so this exercises the row → onSave → updateCard wiring
  // without needing fake timers.
  it('committing a dropdown custom field value reaches updateCard via onSave', async () => {
    const props = defaultProps()
    props.board = makeBoard({ custom_field_definitions: [statusField] })
    render(<CardDetail {...props} />)

    await userEvent.click(screen.getByRole('button', { name: /Custom fields/ }))
    await userEvent.click(screen.getByRole('button', { name: /— No value —/ }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Green' }))

    await waitFor(() => {
      expect(mockUpdateCard).toHaveBeenCalledWith(1, 1, {
        custom_field_values: [{ field_definition: 500, value: 'Green' }],
      })
    })
  })

  const classRefusal = () => Object.assign(new Error('409'), {
    isAxiosError: true,
    response: { status: 409, data: { code: 'class_wip_limit_exceeded', column_name: 'Proposal', class_name: 'Expedite', current_count: 1, wip_limit: 1 } },
  })
  const releaseSet = { id: 1, uid: 'fsuid0000001', name: 'Release', description: null, position: 0, default_size: 'expanded' as const, scope: 'all' as const, swimlanes: [], field_ids: [500], created_at: '' }
  it.each([
    ['member', 'flat list', /first, or ask a board admin to raise the limit\.$/],
    ['admin', 'flat list', /first, or raise the limit in Column settings\.$/],
    ['member', 'field set', /first, or ask a board admin to raise the limit\.$/],
    ['admin', 'field set', /first, or raise the limit in Column settings\.$/],
  ] as const)('words a class limit refusal for a %s in the %s (#1103)', async (role, layout, nextStep) => {
    mockUpdateCard.mockRejectedValue(classRefusal())
    const props = defaultProps()
    props.board = makeBoard({
      current_user_role: role,
      custom_field_definitions: [statusField],
      custom_field_sets: layout === 'field set' ? [releaseSet] : undefined,
    })
    props.card = makeCard({ custom_field_values: [{ field_definition: 500, value: 'Red' }] })
    render(<CardDetail {...props} currentUser={fakeUser} />)

    const section = screen.queryByRole('button', { name: /^Custom fields/ })
    if (section?.getAttribute('aria-expanded') === 'false') await userEvent.click(section)
    await userEvent.click(screen.getByRole('button', { name: 'Red, Status' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Green' }))

    const reason = await screen.findByTestId('field-limit-reason')
    expect(reason).toHaveTextContent(/^Class limit reached/)
    expect(reason).toHaveTextContent(nextStep)
  })

  it('does not render the custom fields section when the board has no definitions', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.queryByText('Custom fields')).not.toBeInTheDocument()
  })

  describe('async delete/archive handlers: in-flight guard + failure path (#1437)', () => {
    const deferred = () => {
      let resolve!: () => void
      const promise = new Promise<void>((r) => { resolve = r })
      return { promise, resolve }
    }

    it('checklist item delete: double-click sends one DELETE', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 1, text: 'Item 1', is_checked: false, position: 0 },
      ])
      const d = deferred()
      mockDeleteChecklistItem.mockImplementationOnce(() => d.promise)
      const props = defaultProps()
      render(<CardDetail {...props} />)
      await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
      const btn = screen.getByTitle('Remove item')
      fireEvent.click(btn)
      fireEvent.click(btn)
      expect(mockDeleteChecklistItem).toHaveBeenCalledTimes(1)
      d.resolve()
      await waitFor(() => expect(screen.queryByText('Item 1')).not.toBeInTheDocument())
    })

    it('checklist item delete: a rejection shows an error, keeps the item, and allows retry', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 1, text: 'Item 1', is_checked: false, position: 0 },
      ])
      mockDeleteChecklistItem.mockRejectedValueOnce(new Error('boom'))
      const props = defaultProps()
      render(<CardDetail {...props} />)
      await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
      fireEvent.click(screen.getByTitle('Remove item'))
      expect(await screen.findByText('Could not delete item.')).toBeInTheDocument()
      expect(screen.getByText('Item 1')).toBeInTheDocument()
      expect(props.onUpdated).not.toHaveBeenCalled()
      mockDeleteChecklistItem.mockResolvedValueOnce(undefined)
      fireEvent.click(screen.getByTitle('Remove item'))
      await waitFor(() => expect(screen.queryByText('Item 1')).not.toBeInTheDocument())
      expect(screen.queryByText('Could not delete item.')).not.toBeInTheDocument()
    })


    it('card delete: modal stays open and disabled in flight, double-click sends one DELETE', async () => {
      const { deleteCard } = await import('../api/cards')
      const mockDel = deleteCard as ReturnType<typeof vi.fn>
      const d = deferred()
      mockDel.mockImplementationOnce(() => d.promise)
      const props = defaultProps()
      render(<CardDetail {...props} />)
      fireEvent.click(screen.getByText('Delete card'))
      const confirm = screen.getByRole('button', { name: 'Delete' })
      fireEvent.click(confirm)
      fireEvent.click(confirm)
      expect(mockDel).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('button', { name: 'Deleting…' })).toHaveAttribute('aria-disabled', 'true')
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
      expect(props.onDeleted).not.toHaveBeenCalled()
      d.resolve()
      await waitFor(() => expect(props.onDeleted).toHaveBeenCalledWith(props.card.id))
      expect(screen.queryByText('Delete this card?')).not.toBeInTheDocument()
    })

    it('card delete: a rejection keeps the modal open with an error, re-enables buttons, and allows retry', async () => {
      const { deleteCard } = await import('../api/cards')
      const mockDel = deleteCard as ReturnType<typeof vi.fn>
      mockDel.mockRejectedValueOnce(new Error('boom'))
      const props = defaultProps()
      render(<CardDetail {...props} />)
      fireEvent.click(screen.getByText('Delete card'))
      const user = userEvent.setup()
      await user.click(screen.getByRole('button', { name: 'Delete' }))
      const err = await screen.findByText('Could not delete card.')
      // Focus stays on the actionable primary button (never dropped to body) after a failure.
      expect(screen.getByRole('button', { name: 'Delete' })).toHaveFocus()
      expect(err.closest('[role="status"]')).not.toBeNull()
      expect(screen.getByText('Delete this card?')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()
      expect(props.onDeleted).not.toHaveBeenCalled()
      mockDel.mockResolvedValueOnce(undefined)
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
      await waitFor(() => expect(props.onDeleted).toHaveBeenCalledTimes(1))
    })

    it('card archive: double-click sends one request and closes only on success', async () => {
      const { archiveCard } = await import('../api/cards')
      const mockArch = archiveCard as ReturnType<typeof vi.fn>
      const d = deferred()
      mockArch.mockImplementationOnce(() => d.promise)
      const props = defaultProps()
      render(<CardDetail {...props} />)
      await waitForSheetLoaded()
      fireEvent.click(screen.getByText('Archive card'))
      const confirm = screen.getByRole('button', { name: 'Archive' })
      fireEvent.click(confirm)
      fireEvent.click(confirm)
      expect(mockArch).toHaveBeenCalledTimes(1)
      expect(props.onArchived).not.toHaveBeenCalled()
      d.resolve()
      await waitFor(() => expect(props.onArchived).toHaveBeenCalledWith(props.card.id))
      expect(props.onClose).toHaveBeenCalledTimes(1)
    })

    it('card archive: Escape is swallowed while the request is in flight', async () => {
      const { archiveCard } = await import('../api/cards')
      const d = deferred()
      ;(archiveCard as ReturnType<typeof vi.fn>).mockImplementationOnce(() => d.promise)
      const props = defaultProps()
      render(<CardDetail {...props} />)
      await waitForSheetLoaded()
      fireEvent.click(screen.getByText('Archive card'))
      fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.getByText('Archive this card?')).toBeInTheDocument()
      expect(props.onClose).not.toHaveBeenCalled()
      d.resolve()
      await waitFor(() => expect(props.onArchived).toHaveBeenCalledTimes(1))
    })

    it('checklist and attachment error slots are always-mounted polite live regions', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 1, text: 'Item 1', is_checked: false, position: 0 },
      ])
      mockDeleteChecklistItem.mockRejectedValueOnce(new Error('boom'))
      render(<CardDetail {...defaultProps()} />)
      await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
      fireEvent.click(screen.getByTitle('Remove item'))
      const err = await screen.findByText('Could not delete item.')
      const region = err.closest('[aria-live]')
      expect(region).toHaveAttribute('role', 'status')
      expect(region).toHaveAttribute('aria-live', 'polite')
      expect(region).toHaveAttribute('aria-atomic', 'true')
    })

    it('card archive: a rejection keeps the modal open with an error and Cancel clears it', async () => {
      const { archiveCard } = await import('../api/cards')
      const mockArch = archiveCard as ReturnType<typeof vi.fn>
      mockArch.mockRejectedValueOnce(new Error('boom'))
      const props = defaultProps()
      render(<CardDetail {...props} />)
      await waitForSheetLoaded()
      fireEvent.click(screen.getByText('Archive card'))
      fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
      expect(await screen.findByText('Could not archive card.')).toBeInTheDocument()
      expect(screen.getByText('Archive this card?')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Archive' })).toBeEnabled()
      expect(props.onArchived).not.toHaveBeenCalled()
      expect(props.onClose).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByText('Archive this card?')).not.toBeInTheDocument()
      // Reopening starts clean.
      fireEvent.click(screen.getByText('Archive card'))
      expect(screen.queryByText('Could not archive card.')).not.toBeInTheDocument()
    })
  })

  describe('comment submit, checklist toggle and file upload: in-flight guard + failure path (#1498)', () => {
    const deferred = <T,>() => {
      let resolve!: (v: T) => void
      let reject!: (e: unknown) => void
      const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
      return { promise, resolve, reject }
    }
    const item = { id: 1, text: 'Item 1', is_checked: false, position: 0 }

    it('comment submit: double-click posts once', async () => {
    rememberCardDetailTab('comments')
      const d = deferred<unknown>()
      ;(addCardComment as ReturnType<typeof vi.fn>).mockImplementationOnce(() => d.promise)
      render(<CardDetail {...defaultProps()} />)
      fireEvent.change(screen.getByTestId('mention-textarea'), { target: { value: 'hello' } })
      const btn = screen.getByRole('button', { name: 'Comment' })
      fireEvent.click(btn)
      fireEvent.click(btn)
      expect(addCardComment).toHaveBeenCalledTimes(1)
      d.resolve({ id: 9, body: 'hello', author: fakeUser, created_at: '2026-01-01', updated_at: '2026-01-01' })
      await waitFor(() => expect(screen.getByTestId('mention-textarea')).toHaveValue(''))
    })

    it('comment submit: a rejection shows an error in a live region, keeps the text, and allows retry', async () => {
    rememberCardDetailTab('comments')
      ;(addCardComment as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'))
      render(<CardDetail {...defaultProps()} />)
      fireEvent.change(screen.getByTestId('mention-textarea'), { target: { value: 'hello' } })
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
      const err = await screen.findByText('Could not post comment.')
      expect(err.closest('[aria-live]')).toHaveAttribute('role', 'status')
      expect(screen.getByTestId('mention-textarea')).toHaveValue('hello')
      ;(addCardComment as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ id: 9, body: 'hello', author: fakeUser, created_at: '2026-01-01', updated_at: '2026-01-01' })
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
      await waitFor(() => expect(screen.queryByText('Could not post comment.')).not.toBeInTheDocument())
      expect(addCardComment).toHaveBeenCalledTimes(2)
    })

    it('comment submit: a cap refusal shows the server detail and keeps the text (#2376)', async () => {
    rememberCardDetailTab('comments')
      ;(addCardComment as ReturnType<typeof vi.fn>).mockRejectedValueOnce({
        response: { status: 400, data: { code: 'comment_quota_exceeded', detail: 'This card already has the maximum of 1000 comments.' } },
      })
      render(<CardDetail {...defaultProps()} />)
      fireEvent.change(screen.getByTestId('mention-textarea'), { target: { value: 'hello' } })
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
      const err = await screen.findByText('This card already has the maximum of 1000 comments.')
      expect(err.closest('[aria-live]')).toHaveAttribute('role', 'status')
      expect(screen.queryByText('Could not post comment.')).not.toBeInTheDocument()
      expect(screen.getByTestId('mention-textarea')).toHaveValue('hello')
    })

    it('checklist toggle: double-click sends one PATCH', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([item])
      const d = deferred<unknown>()
      mockUpdateChecklistItem.mockImplementationOnce(() => d.promise)
      render(<CardDetail {...defaultProps()} />)
      await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
      const box = screen.getAllByRole('checkbox')[0]
      fireEvent.click(box)
      fireEvent.click(box)
      expect(mockUpdateChecklistItem).toHaveBeenCalledTimes(1)
      d.resolve({ ...item, is_checked: true })
      await waitFor(() => expect(screen.getAllByRole('checkbox')[0]).toBeChecked())
    })

    it('checklist toggle: a rejection after the card closed is reported in a toast (#3508)', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([item])
      const d = deferred<unknown>()
      mockUpdateChecklistItem.mockImplementationOnce(() => d.promise)
      const view = render(<ToastProvider><CardDetail {...defaultProps()} /></ToastProvider>)
      await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
      fireEvent.click(screen.getAllByRole('checkbox')[0])
      view.rerender(<ToastProvider><div /></ToastProvider>)
      await act(async () => { d.reject(new Error('boom')) })
      expect(screen.getByText('Checklist not saved on “Test Card”')).toBeInTheDocument()
    })

    // The checklist's error line is the sheet's own state, so a tab switch does not lose it (#3508).
    it('checklist toggle: a rejection after a tab switch is on the Card tab when the viewer returns', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([item])
      const d = deferred<unknown>()
      mockUpdateChecklistItem.mockImplementationOnce(() => d.promise)
      render(<ToastProvider><CardDetail {...defaultProps()} /></ToastProvider>)
      await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
      fireEvent.click(screen.getAllByRole('checkbox')[0])
      fireEvent.click(screen.getByRole('tab', { name: /Comments/ }))
      await act(async () => { d.reject(new Error('boom')) })
      fireEvent.click(screen.getByRole('tab', { name: /^Card/ }))
      expect(await screen.findByText('Could not update item.')).toBeInTheDocument()
    })

    it('checklist toggle: a rejection shows an error and leaves the item unchecked', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([item])
      mockUpdateChecklistItem.mockRejectedValueOnce(new Error('boom'))
      const props = defaultProps()
      render(<CardDetail {...props} />)
      await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
      fireEvent.click(screen.getAllByRole('checkbox')[0])
      const err = await screen.findByText('Could not update item.')
      expect(err.closest('[aria-live]')).toHaveAttribute('role', 'status')
      expect(screen.getAllByRole('checkbox')[0]).not.toBeChecked()
      expect(props.onUpdated).not.toHaveBeenCalled()
    })

    const pick = (container: HTMLElement) => {
      const input = container.querySelector('[data-testid="card-file-input"]') as HTMLInputElement
      const file = new File(['x'], 'a.txt', { type: 'text/plain' })
      return { input, file }
    }
    const uploaded = { id: 7, filename: 'a.txt', size: 1, url: '/f/7', uploaded_by: fakeUser, uploaded_at: '2026-01-01' }

    it('file upload: a second change event while the first is pending queues behind it (one request at a time)', async () => {
      const { uploadCardAttachment } = await import('../api/cards')
      const mockUp = uploadCardAttachment as ReturnType<typeof vi.fn>
      const d = deferred<unknown>()
      mockUp.mockImplementationOnce(() => d.promise)
      mockUp.mockResolvedValueOnce({ ...uploaded, id: 8, url: '/f/8' })
      const { container } = render(<CardDetail {...defaultProps()} />)
      const { input, file } = pick(container)
      act(() => {
        fireEvent.change(input, { target: { files: [file] } })
        fireEvent.change(input, { target: { files: [file] } })
      })
      // The second file waits for the first: never two requests at once.
      expect(mockUp).toHaveBeenCalledTimes(1)
      d.resolve(uploaded)
      await waitFor(() => expect(mockUp).toHaveBeenCalledTimes(2))
    })

    it('file upload: a rejection shows the failed row and Retry uploads again', async () => {
      const { uploadCardAttachment } = await import('../api/cards')
      const mockUp = uploadCardAttachment as ReturnType<typeof vi.fn>
      mockUp.mockRejectedValueOnce(new Error('boom'))
      const props = defaultProps()
      const { container } = render(<CardDetail {...props} />)
      const { input, file } = pick(container)
      fireEvent.change(input, { target: { files: [file] } })
      expect((await screen.findAllByText('Upload failed: connection lost at 0%')).length).toBeGreaterThan(0)
      expect(props.onUpdated).not.toHaveBeenCalled()
      mockUp.mockResolvedValueOnce(uploaded)
      fireEvent.click(screen.getByRole('button', { name: /Retry/ }))
      await waitFor(() => expect(screen.queryAllByTestId('links-upload-row')).toHaveLength(0))
      expect(mockUp).toHaveBeenCalledTimes(2)
    })

    it('file upload: a 400 refusal shows the server detail (#2007)', async () => {
      const { uploadCardAttachment } = await import('../api/cards')
      const mockUp = uploadCardAttachment as ReturnType<typeof vi.fn>
      mockUp.mockRejectedValueOnce({
        response: { status: 400, data: { code: 'attachment_quota_exceeded', detail: 'This card already has 100 attachments.' } },
      })
      const { container } = render(<CardDetail {...defaultProps()} />)
      const { input, file } = pick(container)
      fireEvent.change(input, { target: { files: [file] } })
      expect((await screen.findAllByText('This card already has 100 attachments.')).length).toBeGreaterThan(0)
      expect(screen.queryByText('Could not upload attachment.')).not.toBeInTheDocument()
    })

    it('file upload: a 429 shows a rate-limit message (#2007)', async () => {
      const { uploadCardAttachment } = await import('../api/cards')
      const mockUp = uploadCardAttachment as ReturnType<typeof vi.fn>
      mockUp.mockRejectedValueOnce({ response: { status: 429, data: { detail: 'Request was throttled.' } } })
      const { container } = render(<CardDetail {...defaultProps()} />)
      const { input, file } = pick(container)
      fireEvent.change(input, { target: { files: [file] } })
      expect((await screen.findAllByText('Upload failed: too many uploads. Wait a while, then retry.')).length).toBeGreaterThan(0)
    })
  })

  describe('checklist add, bulk add and label create: re-entry guard (#1498)', () => {
    it('checklist add: Enter twice in one tick posts once', async () => {
      let resolve!: (v: unknown) => void
      mockAddChecklistItem.mockImplementationOnce(() => new Promise((r) => { resolve = r }))
      render(<CardDetail {...defaultProps()} />)
      const input = (await revealChecklist(), screen.getByPlaceholderText('Add item (Enter)…'))
      fireEvent.change(input, { target: { value: 'New task' } })
      act(() => {
        fireEvent.keyDown(input, { key: 'Enter' })
        fireEvent.keyDown(input, { key: 'Enter' })
      })
      expect(mockAddChecklistItem).toHaveBeenCalledTimes(1)
      resolve({ id: 5, text: 'New task', is_checked: false, position: 0 })
      await waitFor(() => expect(screen.getByText('New task')).toBeInTheDocument())
    })

    it('bulk add: double click on Add items posts each line once', async () => {
      let resolve!: (v: unknown) => void
      mockAddChecklistItem.mockImplementationOnce(() => new Promise((r) => { resolve = r }))
      mockAddChecklistItem.mockResolvedValueOnce({ id: 6, text: 'Two', is_checked: false, position: 1 })
      render(<CardDetail {...defaultProps()} />)
      fireEvent.click((await revealChecklist(), screen.getByText('Bulk')))
      fireEvent.change(screen.getByPlaceholderText(/Buy milk/), { target: { value: 'One\nTwo' } })
      const btn = screen.getByRole('button', { name: 'Add items' })
      act(() => {
        fireEvent.click(btn)
        fireEvent.click(btn)
      })
      expect(mockAddChecklistItem).toHaveBeenCalledTimes(1)
      resolve({ id: 5, text: 'One', is_checked: false, position: 0 })
      await waitFor(() => expect(mockAddChecklistItem).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(screen.queryByText('Add checklist items')).not.toBeInTheDocument())
    })

    it('label create: Enter twice in one tick creates one label', async () => {
      const { createLabel } = await import('../api/boards')
      const mockCreate = createLabel as ReturnType<typeof vi.fn>
      let resolve!: (v: unknown) => void
      mockCreate.mockImplementationOnce(() => new Promise((r) => { resolve = r }))
      mockUpdateCard.mockResolvedValue({ ...defaultProps().card })
      render(<CardDetail {...defaultProps()} />)
      fireEvent.click(screen.getByText('+ New label'))
      const input = screen.getByPlaceholderText('Label name')
      fireEvent.change(input, { target: { value: 'Urgent' } })
      act(() => {
        fireEvent.keyDown(input, { key: 'Enter' })
        fireEvent.keyDown(input, { key: 'Enter' })
      })
      expect(mockCreate).toHaveBeenCalledTimes(1)
      resolve({ id: 99, name: 'Urgent', color: '#ff0000' })
      await waitFor(() => expect(screen.queryByPlaceholderText('Label name')).not.toBeInTheDocument())
    })

    it('label swatch: with a name typed, clicking a swatch creates the label with that color (#1893)', async () => {
      const { createLabel } = await import('../api/boards')
      const mockCreate = createLabel as ReturnType<typeof vi.fn>
      mockCreate.mockResolvedValueOnce({ id: 99, name: 'Urgent', color: '#3B82F6' })
      mockUpdateCard.mockResolvedValue({ ...defaultProps().card })
      render(<CardDetail {...defaultProps()} />)
      fireEvent.click(screen.getByText('+ New label'))
      expect(screen.getByRole('group', { name: 'Label color' })).toBeInTheDocument()
      fireEvent.change(screen.getByPlaceholderText('Label name'), { target: { value: 'Urgent' } })
      fireEvent.click(screen.getByRole('button', { name: 'Create "Urgent" with color Blue' }))
      await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1))
      expect(mockCreate.mock.calls[0][1]).toEqual({ name: 'Urgent', color: '#3B82F6' })
    })

    it('label swatch: with no name typed, clicking a swatch selects it and creates nothing (#1893)', async () => {
      const { createLabel } = await import('../api/boards')
      const mockCreate = createLabel as ReturnType<typeof vi.fn>
      mockCreate.mockClear()
      render(<CardDetail {...defaultProps()} />)
      fireEvent.click(screen.getByText('+ New label'))
      const green = screen.getByRole('button', { name: 'Select color Green' })
      expect(green).toHaveAttribute('aria-pressed', 'false')
      fireEvent.click(green)
      expect(mockCreate).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: 'Select color Green' })).toHaveAttribute('aria-pressed', 'true')
    })

    it('label create: a rejection shows the error in a live region and allows retry', async () => {
      const { createLabel } = await import('../api/boards')
      const mockCreate = createLabel as ReturnType<typeof vi.fn>
      mockCreate.mockRejectedValueOnce(new Error('403'))
      render(<CardDetail {...defaultProps()} />)
      fireEvent.click(screen.getByText('+ New label'))
      const input = screen.getByPlaceholderText('Label name')
      fireEvent.change(input, { target: { value: 'Urgent' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      const err = await screen.findByText(/Failed to create label/)
      expect(err.closest('[aria-live]')).toHaveAttribute('role', 'status')
      mockCreate.mockRejectedValueOnce(new Error('403'))
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(2))
    })
  })
})

describe('CardDetail focus trap (#1732)', () => {
  it('panel is an aria-modal dialog and Tab wraps inside it', () => {
    render(<CardDetail {...defaultProps()} />)
    const panel = screen.getByRole('dialog', { name: /./ })
    expect(panel).toHaveAttribute('aria-modal', 'true')
    const focusables = Array.from(panel.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href]'))
    const last = focusables[focusables.length - 1]
    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(panel.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(focusables[0])
  })

  it('restores focus to the opener when the panel closes', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const { unmount } = render(<CardDetail {...defaultProps()} />)
    expect(opener).not.toHaveFocus()
    unmount()
    expect(opener).toHaveFocus()
    opener.remove()
  })

  it('bulk-add overlay is a labelled modal dialog, traps Tab, and returns focus to Bulk on close', async () => {
    const user = userEvent.setup()
    render(<CardDetail {...defaultProps()} />)
    const bulk = (await revealChecklist(), screen.getByText('Bulk'))
    bulk.focus()
    await user.click(bulk)
    const overlay = screen.getByRole('dialog', { name: 'Add checklist items' })
    expect(overlay).toHaveAttribute('aria-modal', 'true')
    const buttons = overlay.querySelectorAll<HTMLElement>('button')
    const focusables = overlay.querySelectorAll<HTMLElement>('button, textarea')
    buttons[buttons.length - 1].focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    // fireEvent does not move focus itself, so this only holds if the trap wrapped it.
    expect(document.activeElement).toBe(focusables[0])
    await user.keyboard('{Escape}')
    expect(screen.queryByText('Add checklist items')).not.toBeInTheDocument()
    expect(bulk).toHaveFocus()
  })

  it('keyboard users can reach the Move popover from the trapped panel', async () => {
    const user = userEvent.setup()
    render(<CardDetail {...defaultProps()} onMoveCard={vi.fn().mockResolvedValue(undefined)} />)
    const trigger = screen.getByRole('button', { name: /^Move card: in / })
    trigger.focus()
    await user.keyboard('{Enter}')
    const moveTo = screen.getByText('Move to')
    const popover = moveTo.parentElement as HTMLElement
    const panel = screen.getByRole('dialog', { name: /./ })
    expect(panel.contains(popover)).toBe(true)
    // Tab through the panel until a popover control takes focus. Stop there: 200
    // unconditional Tabs cost ~1s locally and passed the 5s timeout on a slower CI
    // runner. The bound is only the "never reached" failure path.
    // #2177: also stop once this test's panel is gone. Vitest does not cancel a
    // timed-out test's body, so when this loop timed out on a loaded runner it kept
    // pressing Tab on `document.activeElement` while later tests ran, and a Tab on
    // the #1840 custom-field dropdown's trigger closed its portaled menu (both
    // attempts, since the retry's loop leaked the same way). Cleanup unmounts the
    // panel, so `isConnected` ends an abandoned loop at its next step.
    let reached = false
    for (let i = 0; i < 200 && !reached && panel.isConnected; i++) {
      await user.tab()
      reached = popover.contains(document.activeElement)
    }
    expect(reached).toBe(true)
  })
})

describe('CardDetail — onUpdated payloads follow the live card (#1777)', () => {
  const item = { id: 1, text: 'Item 1', is_checked: false, position: 0 }
  const attachment = { id: 7, filename: 'spec.pdf', size: 10, url: '/f/7', uploaded_by: fakeUser, uploaded_at: '2026-01-01' }
  const renamed = () => makeCard({
    title: 'Renamed remotely',
    weight: 5,
    assignee: { id: 9, username: 'other', display_name: 'Other', avatar_url: '' },
    labels: [{ id: 100, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }],
    version: 4,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    ;(getCardComments as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([])
    mockGetCardRelations.mockResolvedValue([])
  })

  const lastPayload = (props: ReturnType<typeof defaultProps>) =>
    (props.onUpdated as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as Card

  const expectLive = (c: Card) => {
    expect(c.title).toBe('Renamed remotely')
    expect(c.weight).toBe(5)
    expect(c.assignee?.id).toBe(9)
    expect(c.labels.map((l) => l.id)).toEqual([100])
    expect(c.version).toBe(4)
  }

  it('checklist toggle after a remote rename keeps the new title and fields', async () => {
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([item])
    mockUpdateChecklistItem.mockResolvedValue({ ...item, is_checked: true })
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
    rerender(<CardDetail {...props} card={renamed()} />)
    await userEvent.setup().click(screen.getAllByRole('checkbox')[0])
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
    const last = lastPayload(props)
    expectLive(last)
    expect(last.checklist_done).toBe(1)
    expect(last.checklist_total).toBe(1)
  })

  it('a rename that lands while the toggle request is in flight is not reverted', async () => {
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([item])
    let resolve!: (v: unknown) => void
    mockUpdateChecklistItem.mockImplementationOnce(() => new Promise((r) => { resolve = r }))
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
    fireEvent.click(screen.getAllByRole('checkbox')[0])
    rerender(<CardDetail {...props} card={renamed()} />)
    resolve({ ...item, is_checked: true })
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
    expectLive(lastPayload(props))
  })

  it('checklist delete after a remote rename keeps the new title and fields', async () => {
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([item])
    mockDeleteChecklistItem.mockResolvedValue(undefined)
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
    rerender(<CardDetail {...props} card={renamed()} />)
    fireEvent.click(screen.getByTitle('Remove item'))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
    const last = lastPayload(props)
    expectLive(last)
    expect(last.checklist_total).toBe(0)
  })

  it('checklist add after a remote rename keeps the new title and fields', async () => {
    mockAddChecklistItem.mockResolvedValue({ id: 5, text: 'New task', is_checked: false, position: 0 })
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    rerender(<CardDetail {...props} card={{ ...renamed(), checklist_total: 2 }} />)
    const input = (await revealChecklist(), screen.getByPlaceholderText('Add item (Enter)…'))
    fireEvent.change(input, { target: { value: 'New task' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
    const last = lastPayload(props)
    expectLive(last)
    expect(last.checklist_total).toBe(3)
  })

  it('bulk add after a remote rename keeps the new title and fields', async () => {
    mockAddChecklistItem
      .mockResolvedValueOnce({ id: 5, text: 'A', is_checked: false, position: 0 })
      .mockResolvedValueOnce({ id: 6, text: 'B', is_checked: false, position: 1 })
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    rerender(<CardDetail {...props} card={renamed()} />)
    fireEvent.click((await revealChecklist(), screen.getByText('Bulk')))
    fireEvent.change(screen.getByPlaceholderText(/Buy milk/), { target: { value: 'A\nB' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add items' }))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
    const last = lastPayload(props)
    expectLive(last)
    expect(last.checklist_total).toBe(2)
  })

  it('attachment upload after a remote rename keeps the new title and fields', async () => {
    const { uploadCardAttachment } = await import('../api/cards')
    ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(attachment)
    const props = defaultProps()
    const { container, rerender } = render(<CardDetail {...props} />)
    rerender(<CardDetail {...props} card={renamed()} />)
    const input = container.querySelector('[data-testid="card-file-input"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.txt')] } })
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
    const last = lastPayload(props)
    expectLive(last)
    expect(last.attachment_count).toBe(1)
  })

  it('attachment delete after a remote rename keeps the new title and fields', async () => {
    const { deleteCardAttachment } = await import('../api/cards')
    ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([attachment])
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} currentUser={fakeUser} />)
    await screen.findByRole('button', { name: 'More actions for spec.pdf' })
    rerender(<CardDetail {...props} currentUser={fakeUser} card={{ ...renamed(), attachment_count: 3 }} />)
    await removeAndCommit('spec.pdf')
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
    const last = lastPayload(props)
    expectLive(last)
    expect(last.attachment_count).toBe(2)
  })

  // The rename lands while the request is pending; the payload must be built
  // from the card as it is AFTER the await, not as it was at click time.
  describe('rename lands while the request is in flight', () => {
    it('checklist add', async () => {
      let resolve!: (v: unknown) => void
      mockAddChecklistItem.mockImplementationOnce(() => new Promise((r) => { resolve = r }))
      const props = defaultProps()
      const { rerender } = render(<CardDetail {...props} />)
      const input = (await revealChecklist(), screen.getByPlaceholderText('Add item (Enter)…'))
      fireEvent.change(input, { target: { value: 'New task' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      rerender(<CardDetail {...props} card={renamed()} />)
      resolve({ id: 5, text: 'New task', is_checked: false, position: 0 })
      await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
      expectLive(lastPayload(props))
    })

    it('bulk add', async () => {
      let resolve!: (v: unknown) => void
      mockAddChecklistItem.mockImplementationOnce(() => new Promise((r) => { resolve = r }))
      mockAddChecklistItem.mockResolvedValueOnce({ id: 6, text: 'B', is_checked: false, position: 1 })
      const props = defaultProps()
      const { rerender } = render(<CardDetail {...props} />)
      fireEvent.click((await revealChecklist(), screen.getByText('Bulk')))
      fireEvent.change(screen.getByPlaceholderText(/Buy milk/), { target: { value: 'A\nB' } })
      fireEvent.click(screen.getByRole('button', { name: 'Add items' }))
      rerender(<CardDetail {...props} card={renamed()} />)
      resolve({ id: 5, text: 'A', is_checked: false, position: 0 })
      await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
      expectLive(lastPayload(props))
    })

    it('checklist delete', async () => {
      ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([item])
      let resolve!: (v?: unknown) => void
      mockDeleteChecklistItem.mockImplementationOnce(() => new Promise((r) => { resolve = r }))
      const props = defaultProps()
      const { rerender } = render(<CardDetail {...props} />)
      await waitFor(() => expect(screen.getByText('Item 1')).toBeInTheDocument())
      fireEvent.click(screen.getByTitle('Remove item'))
      rerender(<CardDetail {...props} card={renamed()} />)
      resolve()
      await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
      expectLive(lastPayload(props))
    })

    it('attachment upload', async () => {
      const { uploadCardAttachment } = await import('../api/cards')
      let resolve!: (v: unknown) => void
      ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((r) => { resolve = r }))
      const props = defaultProps()
      const { container, rerender } = render(<CardDetail {...props} />)
      const input = container.querySelector('[data-testid="card-file-input"]') as HTMLInputElement
      fireEvent.change(input, { target: { files: [new File(['x'], 'a.txt')] } })
      rerender(<CardDetail {...props} card={renamed()} />)
      resolve(attachment)
      await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
      expectLive(lastPayload(props))
    })

    it('attachment delete', async () => {
      const { deleteCardAttachment } = await import('../api/cards')
      let resolve!: (v?: unknown) => void
      ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((r) => { resolve = r }))
      ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([attachment])
      const props = defaultProps()
      const { rerender } = render(<CardDetail {...props} currentUser={fakeUser} />)
      await removeAndCommit('spec.pdf')
      rerender(<CardDetail {...props} currentUser={fakeUser} card={renamed()} />)
      resolve()
      await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
      expectLive(lastPayload(props))
    })

  })
})

// Saves of one field go out in turn, so the reply to the first arrives while the next is still on its way (#3509).
describe('CardDetail — the reply to an earlier save keeps a newer unsaved choice (#3509)', () => {
  const [one, two, three] = ['One', 'Two', 'Three'].map((name, i) => ({ id: 101 + i, uid: `lbluid00000${i}`, name, color: '#EF4444' }))
  let saves: { patch: Record<string, unknown>; land: (extra?: Partial<Card>) => Promise<void>; refuse: () => Promise<void> }[]
  let stored: Card
  const labelsOf = (ids: number[]) => [one, two, three, { id: 99, uid: 'x', name: 'Urgent', color: '#ff0000' }].filter((l) => ids.includes(l.id))

  beforeEach(() => {
    vi.clearAllMocks()
    saves = []
    stored = makeCard()
    mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) => new Promise((resolve, reject) => {
      saves.push({
        patch,
        land: (extra = {}) => act(async () => {
          const { label_ids, ...rest } = patch as { label_ids?: number[] }
          stored = { ...stored, ...rest, ...(label_ids ? { labels: labelsOf(label_ids) } : {}), ...extra, version: stored.version + 1 }
          resolve(stored)
        }),
        refuse: () => act(async () => { reject(new Error('offline')) }),
      })
    }))
  })
  function Host() {
    const [card, setCard] = useState(stored)
    return <CardDetail {...defaultProps()} board={{ ...makeBoard(), labels: [one, two, three] }} card={card} onUpdated={setCard} />
  }
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const on = () => ['One', 'Two', 'Three'].filter((name) => screen.getByRole('button', { name }).getAttribute('aria-pressed') === 'true')

  it('labels: a third toggle still holds the second one', async () => {
    render(<Host />)
    press('One')
    press('Two')
    await saves[0].land()
    expect(on()).toEqual(['One', 'Two'])
    press('Three')
    expect(saves.map((s) => s.patch.label_ids)).toEqual([[101], [101, 102], [101, 102, 103]])
    await saves[1].land()
    expect(on()).toEqual(['One', 'Two', 'Three'])
    await saves[2].land()
    expect(on()).toEqual(['One', 'Two', 'Three'])
  })

  it('labels: a refused second toggle goes back to what the first one saved', async () => {
    render(<Host />)
    press('One')
    press('Two')
    await saves[0].land()
    await saves[1].refuse()
    expect(on()).toEqual(['One'])
  })

  it('labels: a refused first toggle leaves the second one, which holds both', async () => {
    render(<Host />)
    press('One')
    press('Two')
    await saves[0].refuse()
    expect(on()).toEqual(['One', 'Two'])
    await saves[1].land()
    expect(on()).toEqual(['One', 'Two'])
  })

  it('labels: a refused save of another field leaves a toggle still on its way', async () => {
    render(<Host />)
    press('One')
    press('High')
    await saves[1].refuse()
    expect(on()).toEqual(['One'])
  })

  it('keeps only what the panel still shows of an unsaved patch', () => {
    const values = (value: string) => ({ custom_field_values: [{ field_definition: 500, value }] })
    // `local` shows the label that is on its way, a priority changed elsewhere since, and a custom field not updated yet.
    const local = makeCard({ labels: [one, two], priority: 'high', ...values('Old') })
    const reply = makeCard({ labels: [one], priority: 'medium', ...values('Saved') })
    expect(keepUnsaved(reply, local, [{ label_ids: [101, 102] }, { priority: 'low' }, values('Next')]))
      .toEqual({ ...reply, labels: [one, two] })
  })

  it('labels: a label made here stays while its save is on its way, and so does one toggled meanwhile', async () => {
    const { createLabel } = await import('../api/boards')
    let created!: (label: Label) => void
    ;(createLabel as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((r) => { created = r }))
    render(<Host />)
    fireEvent.click(screen.getByText('+ New label'))
    const input = screen.getByPlaceholderText('Label name')
    fireEvent.change(input, { target: { value: 'Urgent' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    press('One')
    await act(async () => { created(labelsOf([99])[0]) })
    press('Two')
    expect(saves.map((s) => s.patch.label_ids)).toEqual([[101], [101, 99], [101, 99, 102]])
  })

  describe('title', () => {
    const title = () => screen.getByLabelText('Card title') as HTMLInputElement
    const type = (value: string) => fireEvent.change(title(), { target: { value } })
    const sent = () => saves.map((s) => s.patch.title)
    const old = () => makeCard().title
    beforeEach(() => { render(<Host />); type('New'); fireEvent.blur(title()) })

    it.each([
      ['leaving the field', () => { fireEvent.blur(title()) }],
      ['the page hiding', () => { act(() => { window.dispatchEvent(new Event('pagehide')) }) }],
    ])('put back while its save is on its way is sent on %s, and stays', async (_, leave) => {
      type(old())
      leave()
      expect(sent()).toEqual(['New', old()])
      await saves[0].land()
      expect(title()).toHaveValue(old())
      await saves[1].land()
      expect(title()).toHaveValue(old())
    })

    it.each([
      ['Escape', () => { type('Newer'); title().focus(); fireEvent.keyDown(title(), { key: 'Escape' }) }],
      ['clearing it', () => { type(''); fireEvent.blur(title()) }],
    ])('goes back to the one on its way on %s, and sends nothing', (_, revert) => {
      revert()
      expect(title()).toHaveValue('New')
      fireEvent.blur(title())
      expect(sent()).toEqual(['New'])
    })
  })

  it('weight: a step made while the last one is being saved is not lost', async () => {
    vi.useFakeTimers()
    try {
      render(<Host />)
      press('Increase weight')
      await act(() => vi.advanceTimersByTimeAsync(600))
      press('Increase weight')
      await saves[0].land()
      press('Increase weight')
      await act(() => vi.advanceTimersByTimeAsync(600))
      expect(saves.map((s) => s.patch.weight)).toEqual([2, 4])
      press('Increase weight')
      await act(() => vi.advanceTimersByTimeAsync(600))
      await saves[1].land()
      expect(saves[2].patch.weight).toBe(5)
      expect(screen.getByText('5')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('priority: the newer pick stays shown, and a change that came with the reply is taken', async () => {
    render(<Host />)
    const picked = () => ['Low', 'Medium', 'High'].filter((name) => screen.getByRole('button', { name }).getAttribute('aria-pressed') === 'true')
    press('High')
    press('Low')
    expect(saves.map((s) => s.patch.priority)).toEqual(['high', 'low'])
    await saves[0].land({ weight: 7 })
    expect(picked()).toEqual(['Low'])
    expect(screen.getByText('7')).toBeInTheDocument()
    await saves[1].refuse()
    expect(picked()).toEqual(['High'])
  })
})

describe('CardDetail — label saves follow the live card (#1840)', () => {
  const bug = { id: 100, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }
  const remote = { id: 101, uid: 'lbluid000002', name: 'Remote', color: '#10B981' }
  const other = { id: 102, uid: 'lbluid000003', name: 'Other', color: '#3B82F6' }
  const makeLabelBoard = () => ({ ...makeBoard(), labels: [bug, remote, other] })

  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) =>
      Promise.resolve({ ...makeCard(), ...patch, version: 9 }))
  })

  const lastBody = () => mockUpdateCard.mock.calls.at(-1)![2] as { label_ids: number[] }

  it('a toggle after a remote label add keeps the remote label in label_ids', async () => {
    const props = { ...defaultProps(), board: makeLabelBoard() }
    const { rerender } = render(<CardDetail {...props} />)
    rerender(<CardDetail {...props} card={makeCard({ labels: [remote], version: 4 })} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Other' }))
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
    expect(lastBody().label_ids.sort((a, b) => a - b)).toEqual([101, 102])
  })

  it('toggling off a label that was added remotely removes only that label', async () => {
    const props = { ...defaultProps(), board: makeLabelBoard() }
    const { rerender } = render(<CardDetail {...props} />)
    rerender(<CardDetail {...props} card={makeCard({ labels: [bug, remote], version: 4 })} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Remote' }))
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
    expect(lastBody().label_ids).toEqual([100])
  })

  it('a label removed remotely renders inactive and is not sent back', async () => {
    const props = {
      ...defaultProps(),
      board: makeLabelBoard(),
      card: makeCard({ labels: [bug, remote] }),
    }
    const { rerender } = render(<CardDetail {...props} />)
    rerender(<CardDetail {...props} card={makeCard({ labels: [bug], version: 4 })} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Other' }))
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
    expect(lastBody().label_ids.sort((a, b) => a - b)).toEqual([100, 102])
  })

  it('a label create after a remote label add keeps the remote label in label_ids', async () => {
    const { createLabel } = await import('../api/boards')
    ;(createLabel as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, uid: 'x', name: 'Urgent', color: '#ff0000' })
    const props = { ...defaultProps(), board: makeLabelBoard() }
    const user = userEvent.setup()
    const { rerender } = render(<CardDetail {...props} />)
    rerender(<CardDetail {...props} card={makeCard({ labels: [remote], version: 4 })} />)
    await user.click(screen.getByText('+ New label'))
    const input = screen.getByPlaceholderText('Label name')
    fireEvent.change(input, { target: { value: 'Urgent' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
    expect(lastBody().label_ids.sort((a, b) => a - b)).toEqual([99, 101])
  })
})

describe('CardDetail — custom field and weight saves follow the live card (#1840)', () => {
  const field = (id: number, name: string) => ({
    id, uid: `cfduid0000${id}`, name, field_type: 'dropdown' as const,
    choices: ['Red', 'Green', 'Blue'], position: id, show_on_card: false,
    is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) =>
      Promise.resolve({ ...makeCard(), ...patch, version: 9 }))
  })

  it('a custom field edit after a remote edit of another field keeps the remote value', async () => {
    const props = { ...defaultProps(), board: makeBoard({ custom_field_definitions: [field(500, 'Status'), field(501, 'Stage')] }) }
    const user = userEvent.setup()
    const { rerender } = render(<CardDetail {...props} />)
    rerender(<CardDetail {...props} card={makeCard({ custom_field_values: [{ field_definition: 501, value: 'Blue' }], version: 4 })} />)
    await user.click(screen.getByRole('button', { name: /Custom fields/ }))
    await user.click(screen.getAllByRole('button', { name: /— No value —/ })[0])
    await user.click(screen.getByRole('menuitem', { name: 'Green' }))
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
    const sent = (mockUpdateCard.mock.calls.at(-1)![2] as { custom_field_values: { field_definition: number; value: string }[] }).custom_field_values
    // Only the edited field: the server leaves the others alone, so theirs cannot be written back (#3478, #3491).
    expect(sent).toEqual([{ field_definition: 500, value: 'Green' }])
  })

  it('the weight buttons step from a remotely changed weight', async () => {
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    rerender(<CardDetail {...props} card={makeCard({ weight: 5, version: 4 })} />)
    expect(screen.getByText('5')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Increase weight' }))
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledWith(1, 1, { weight: 6 }))
  })

  it('a pending weight edit is not reset by an unrelated remote bump', async () => {
    // Fake timers: with the real 600 ms debounce, a slow runner could fire the
    // first save between the two clicks and send two PATCHes.
    vi.useFakeTimers()
    try {
      const props = defaultProps()
      const { rerender } = render(<CardDetail {...props} />)
      fireEvent.click(screen.getByRole('button', { name: 'Increase weight' }))
      rerender(<CardDetail {...props} card={makeCard({ weight: 7, version: 4 })} />)
      expect(screen.getByText('2')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Increase weight' }))
      await act(() => vi.advanceTimersByTimeAsync(600))
      expect(mockUpdateCard).toHaveBeenCalledTimes(1)
      expect(mockUpdateCard).toHaveBeenCalledWith(1, 1, { weight: 3 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('the weight minus button steps down from a remotely changed weight', async () => {
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    rerender(<CardDetail {...props} card={makeCard({ weight: 5, version: 4 })} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Decrease weight' }))
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledWith(1, 1, { weight: 4 }))
  })
})

// #1969: the response to the panel's own save travels over HTTP, a remote edit
// over the socket, so the older of the two can land last.
describe('CardDetail — a stale save response does not regress the panel (#1969)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('takes the newer live card when the save response lands after a remote frame', async () => {
    let resolveSave!: (c: Card) => void
    mockUpdateCard.mockImplementation(() => new Promise((r) => { resolveSave = r }))
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    const title = screen.getByDisplayValue('Test Card')
    fireEvent.change(title, { target: { value: 'My edit' } })
    fireEvent.blur(title)
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
    // Our PATCH committed as v2; another session renamed the card as v3, and
    // its frame reaches the board before our HTTP response does.
    rerender(<CardDetail {...props} card={makeCard({ title: 'Renamed elsewhere', version: 3 })} />)
    await act(async () => { resolveSave(makeCard({ title: 'My edit', version: 2 })) })
    expect(screen.getByDisplayValue('Renamed elsewhere')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('My edit')).not.toBeInTheDocument()
    // The response is still forwarded; useBoard discards it as stale.
    expect(props.onUpdated).toHaveBeenCalledWith(expect.objectContaining({ version: 2 }))
  })

  it('keeps a later save that returned first over an earlier save that returns last', async () => {
    const resolvers: ((c: Card) => void)[] = []
    mockUpdateCard.mockImplementation(() => new Promise((r) => { resolvers.push(r) }))
    const props = defaultProps()
    render(<CardDetail {...props} />)
    const title = screen.getByDisplayValue('Test Card')
    fireEvent.change(title, { target: { value: 'First' } })
    fireEvent.blur(title)
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(1))
    fireEvent.change(title, { target: { value: 'Second' } })
    fireEvent.blur(title)
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(2))
    await act(async () => { resolvers[1](makeCard({ title: 'Second', version: 3 })) })
    await act(async () => { resolvers[0](makeCard({ title: 'First', version: 2 })) })
    expect(screen.getByDisplayValue('Second')).toBeInTheDocument()
  })

  it('adopts a response at the same version as the panel', async () => {
    mockUpdateCard.mockResolvedValue(makeCard({ title: 'Saved', attachment_count: 0, version: 2 }))
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    // A frame at the response's version lands first.
    rerender(<CardDetail {...props} card={makeCard({ version: 2 })} />)
    const title = screen.getByDisplayValue('Test Card')
    fireEvent.change(title, { target: { value: 'Saved' } })
    fireEvent.blur(title)
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledWith(expect.objectContaining({ version: 2 })))
    expect(screen.getByDisplayValue('Saved')).toBeInTheDocument()
  })
})

describe('CardDetail — definition of done (#1101)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_boardId: number, _cardId: number, patch: Record<string, unknown>) =>
      Promise.resolve({ ...makeCard(), ...patch })
    )
  })

  const withPolicy = (done: string[]) => makeBoard({
    columns: [{
      id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null,
      allow_card_creation: true, is_done: false,
      policy: { v: 1, entry: ['Has an owner'], done, mode: 'confirm' },
    }],
  })

  it("lists the current column's definition of done, display-only", () => {
    render(<CardDetail {...defaultProps()} board={withPolicy(['Reviewed', 'Docs updated'])} />)
    const section = screen.getByRole('region', { name: 'Definition of done · To Do' })
    expect(within(section).getByText('Reviewed')).toBeInTheDocument()
    expect(within(section).getByText('Docs updated')).toBeInTheDocument()
    expect(within(section).getByText('For reference. It never blocks moving the card on.')).toBeInTheDocument()
    // Display-only: nothing to tick.
    expect(within(section).queryByRole('checkbox')).not.toBeInTheDocument()
    // Entry criteria are not shown here.
    expect(within(section).queryByText('Has an owner')).not.toBeInTheDocument()
  })

  it('omits the section when the column has no done criteria', () => {
    render(<CardDetail {...defaultProps()} board={withPolicy([])} />)
    expect(screen.queryByText(/Definition of done/)).not.toBeInTheDocument()
  })

  it('omits the section when the column has no policy', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.queryByText(/Definition of done/)).not.toBeInTheDocument()
  })
})

describe('Move popover offers sub-column stops (#1102)', () => {
  it('lists a split stage per sub-column and sends gatesPassed for the chosen one', async () => {
    const props = defaultProps()
    const base = makeBoard()
    const own = base.columns.find((c) => c.id === props.card.column) ?? base.columns[0]
    const stage = { ...own, id: 999, uid: 'coluid000999', name: 'Review', position: 99, sub_columns: [{ id: 1, uid: 'sub1', position: 0, name: 'Doing' }, { id: 2, uid: 'sub2', position: 1, name: 'Ready' }] }
    const board = makeBoard({ columns: [{ ...own, sub_columns: [] }, stage] as BoardFull['columns'] })
    const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    const { container } = render(<CardDetail {...props} board={board} onMoveCard={onMoveCard} />)
    await user.click(screen.getByRole('button', { name: /^Move card: in / }))
    const popover = container.querySelector('[class*="w-64"]')!
    const colTrigger = Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes(own.name))!
    await user.click(colTrigger)
    expect(screen.getByText('Review: Doing')).toBeInTheDocument()
    await user.click(screen.getByText('Review: Ready'))
    await user.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(onMoveCard).toHaveBeenCalledWith(props.card.id, 999, props.card.swimlane, 9999, 1))
  })
})

describe('CardDetail extension sections (#2212)', () => {
  it('renders nothing with no extension, and a section after Weight and before Relations when one is registered', async () => {
    const { unmount } = render(<CardDetail {...defaultProps()} />)
    await act(async () => {})
    expect(screen.queryByTestId('card-extension-section')).not.toBeInTheDocument()
    unmount()

    vi.mocked(getCardExtensions).mockResolvedValueOnce({
      sections: [{ id: 'deal', title: 'Deal', fields: [{ key: 'stage', label: 'Stage', type: 'text', value: 'Open' }] }],
    })
    render(<CardDetail {...defaultProps()} />)
    fireEvent.click(await within(await screen.findByTestId('card-add-row')).findByRole('button', { name: 'Related card' }))
    const region = await screen.findByRole('region', { name: 'Deal' })
    const weight = screen.getByText('Weight')
    expect(weight.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const relations = await screen.findByRole('button', { name: /^Relations/ })
    expect(region.compareDocumentPosition(relations) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('CardDetail track hint (#2542)', () => {
  const defs = [{ id: 5, uid: 'fielduid0005', name: 'Technical', field_type: 'dropdown', choices: ['Yes'], position: 0, show_on_card: false }] as unknown as BoardFull['custom_field_definitions']
  const withTracks = (tracks: unknown[]) => {
    const base = makeBoard({ custom_field_definitions: defs })
    return { ...base, columns: [{ ...base.columns[0], tracks }] } as unknown as BoardFull
  }

  it('shows a visible static line in Custom fields when the card has tracks, with nothing focusable in it', async () => {
    const tracks = [{ id: 1, field_id: 5, field_uid: 'fielduid0005', name: 'Technical', position: 0 }]
    render(<CardDetail {...defaultProps()} board={withTracks(tracks)} />)
    await userEvent.click(screen.getByRole('button', { name: /^Custom fields/ }))
    const hint = screen.getByTestId('card-track-hint')
    expect(hint).toHaveTextContent(`The "To finish" items for ${withTracks(tracks).columns[0].name} also show as chips on the card.`)
    // #2592: the one focusable thing in the line is the help link to where tracks are set.
    const focusable = hint.querySelectorAll('a, button, input, select, textarea, [tabindex]')
    expect(focusable).toHaveLength(1)
    expect(screen.getByRole('link', { name: /About checks about checks, opens docs/ })).toHaveAttribute('href', expect.stringContaining('/features/concepts/#concept-check'))
  })

  it('puts one help link beside the Checklist toggle, outside it, and a Which tool? link in the hint (#2592, #3305)', async () => {
    render(<CardDetail {...defaultProps()} />)
    await revealChecklist()
    const link = await screen.findByRole('link', { name: 'Learn more about the checklist, opens docs' })
    expect(link).toHaveAttribute('href', expect.stringContaining('/features/cards-detail-fields/#checklist'))
    expect(screen.getByRole('button', { name: /^Checklist/ })).not.toContainElement(link)
    // #3305 dropped the empty line; the Which tool? link moved to the hint under the add box.
    const which = await screen.findByRole('link', { name: /Which tool\? about choosing between a checklist, a check and a child card, opens docs/ })
    expect(which).toHaveAttribute('href', expect.stringContaining('/features/breaking-work-down/#which-tool'))
  })

  it('omits the line when the column has no tracks', async () => {
    render(<CardDetail {...defaultProps()} board={withTracks([])} />)
    await userEvent.click(screen.getByRole('button', { name: /^Custom fields/ }))
    expect(screen.getByText('Technical')).toBeInTheDocument()
    expect(screen.queryByTestId('card-track-hint')).not.toBeInTheDocument()
  })
})

describe('CardDetail — accessible names (#2468)', () => {
  it('names the title input and the assignee trigger', () => {
    render(<CardDetail {...defaultProps()} />)
    expect(screen.getByDisplayValue('Test Card')).toHaveAccessibleName('Card title')
    expect(screen.getByRole('combobox')).toHaveAccessibleName('Unassigned, Assignee')
  })
})

// Ported from the removed Attachments section (#2890): the same guarantees,
// now on the Links and files list that replaced it.
describe('CardDetail — Links and files (#2890)', () => {
  const spec = { id: 7, filename: 'spec.pdf', size: 10, url: '/f/7', uploaded_by: fakeUser, uploaded_at: '2026-01-01', title: 'Spec', description: 'The signed one' }

  beforeEach(() => {
    vi.clearAllMocks()
    ;(getCardComments as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([])
    mockGetCardRelations.mockResolvedValue([])
  })

  it('shows a skeleton until the list loads, then collapses into the Add row; Link shows the section and its form (#3305)', async () => {
    render(<CardDetail {...defaultProps()} currentUser={{ ...fakeUser, uploads_enabled: true }} />)
    expect(within(screen.getByTestId('links-and-files')).getByText('Links and files')).toBeInTheDocument()
    expect(screen.getByTestId('links-skeleton')).toBeInTheDocument()
    // Loading is never empty: the heading shows until the count is known.
    expect(document.querySelector('[data-card-section="links"]')).not.toHaveAttribute('hidden')
    const row = await screen.findByTestId('card-add-row')
    await waitFor(() => expect(document.querySelector('[data-card-section="links"]')).toHaveAttribute('hidden'))
    expect(screen.queryByTestId('card-section-chip-links')).toBeNull()
    expect(within(row).getByRole('button', { name: 'File or image' })).toBeInTheDocument()
    fireEvent.click(within(row).getByRole('button', { name: 'Link' }))
    expect(document.querySelector('[data-card-section="links"]')).not.toHaveAttribute('hidden')
    // The open form replaces the empty zone; its submit is the only Add link.
    expect(await screen.findByRole('button', { name: 'Add link' })).toHaveAttribute('type', 'submit')
    fireEvent.click(within(screen.getByTestId('links-and-files')).getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Paste a link, drop a file, or choose one')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add link' })).toBeInTheDocument()
    const upload = screen.getByRole('button', { name: 'Upload file' })
    expect(upload).not.toHaveAttribute('aria-disabled')
  })

  it('uploads off: Upload file is hidden and the visible reason line says why (#2895)', async () => {
    render(<CardDetail {...defaultProps()} currentUser={{ ...fakeUser, uploads_enabled: false }} />)
    expect(await screen.findByText('File uploads are disabled by the site administrator.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Upload file' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add link' })).toBeInTheDocument()
  })

  it('demo: the list is read-only with the demo line and no add, upload, pin, edit or remove (#1179, #1193)', async () => {
    const { deleteCardAttachment } = await import('../api/cards')
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...spec, filename: 'design.png', title: null }])
    render(<CardDetail {...defaultProps()} currentUser={{ ...fakeUser, uploads_enabled: false }} />, { wrapper: flagsWrapper({ demo_mode: true }) })
    expect(await screen.findByText('design.png')).toBeInTheDocument()
    expect(screen.getByTestId('links-demo-reason')).toHaveTextContent("This is a shared demo — links and files can't be added here.")
    for (const name of ['Add link', 'Upload', 'Upload file', 'Pin design.png', 'Edit design.png', 'More actions for design.png']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }
    expect(screen.queryByText('File uploads are disabled by the site administrator.')).not.toBeInTheDocument()
    expect(deleteCardAttachment).not.toHaveBeenCalled()
  })

  it('the comment image viewer skips a Links and files row pending removal (#3280)', async () => {
    const img = (id: number, filename: string) => ({ ...spec, id, filename, title: filename, url: `/media/${filename}`, source: 'comment' as const })
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([img(11, 'one.png'), img(12, 'two.png')])
    ;(getCardComments as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 1, author: fakeUser, body: '![one](attachment:11)', body_format: 'markdown', created_at: new Date().toISOString(), updated_at: '' },
    ])
    const user = userEvent.setup()
    render(<CardDetail {...defaultProps()} />)
    await user.click(await screen.findByRole('button', { name: 'More actions for two.png' }))
    await user.click(screen.getByRole('menuitem', { name: 'Remove' }))
    await user.click(screen.getByRole('tab', { name: /Comments and history/ }))
    await user.click(await screen.findByRole('link', { name: 'one' }))
    expect(screen.getByTestId('image-viewer')).toHaveTextContent('1 of 1')
  })

  it('Remove: no DELETE until the undo window ends, then exactly one even if Remove is clicked twice', async () => {
    const { deleteCardAttachment } = await import('../api/cards')
    const mockDel = deleteCardAttachment as ReturnType<typeof vi.fn>
    mockDel.mockResolvedValue(undefined)
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([spec])
    render(<CardDetail {...defaultProps()} currentUser={fakeUser} />)
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Spec' }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const item = screen.getByRole('menuitem', { name: 'Remove' })
      fireEvent.click(item)
      fireEvent.click(item)
      expect(mockDel).not.toHaveBeenCalled()
      expect(screen.getByTestId('links-undo-row')).toHaveTextContent('Removed Spec')
      act(() => { vi.advanceTimersByTime(REMOVE_UNDO_MS) })
    } finally {
      vi.useRealTimers()
    }
    await waitFor(() => expect(mockDel).toHaveBeenCalledTimes(1))
    expect(mockDel).toHaveBeenCalledWith(1, 1, 7)
    await waitFor(() => expect(screen.queryByTestId('links-undo-row')).not.toBeInTheDocument())
    expect(screen.queryByText('Spec')).not.toBeInTheDocument()
  })

  it('Undo restores the item and sends no DELETE', async () => {
    const { deleteCardAttachment } = await import('../api/cards')
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([spec])
    render(<CardDetail {...defaultProps()} currentUser={fakeUser} />)
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Spec' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
    expect(screen.queryByRole('link', { name: 'Spec' })).not.toBeInTheDocument()
    fireEvent.click(within(screen.getByTestId('links-undo-row')).getByRole('button', { name: 'Undo' }))
    expect(screen.getByRole('link', { name: 'Spec' })).toBeInTheDocument()
    expect(deleteCardAttachment).not.toHaveBeenCalled()
  })

  it('Remove: a rejection names the item in the polite live region, keeps it, and a retry works', async () => {
    const { deleteCardAttachment } = await import('../api/cards')
    const mockDel = deleteCardAttachment as ReturnType<typeof vi.fn>
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([spec])
    mockDel.mockRejectedValueOnce(new Error('boom'))
    const props = defaultProps()
    render(<CardDetail {...props} currentUser={fakeUser} />)
    await removeAndCommit('Spec')
    const err = await screen.findByText('Failed to remove Spec. Please try again.')
    expect(err.closest('[aria-live]')).toHaveAttribute('role', 'status')
    expect(err.closest('[aria-live]')).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByRole('link', { name: 'Spec' })).toBeInTheDocument()
    expect(props.onUpdated).not.toHaveBeenCalled()
    mockDel.mockResolvedValueOnce(undefined)
    await removeAndCommit('Spec')
    await waitFor(() => expect(mockDel).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Spec' })).not.toBeInTheDocument())
  })

  describe('Replace file: upload first, then delete the old file', () => {
    const fresh = { ...spec, id: 8, filename: 'spec-v2.pdf', url: '/f/8' }
    const replaceWith = async (file: File) => {
      fireEvent.click(await screen.findByRole('button', { name: 'More actions for Spec' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Replace file' }))
      fireEvent.change(screen.getByTestId('links-replace-input'), { target: { files: [file] } })
    }
    const file = new File(['x'], 'spec-v2.pdf', { type: 'application/pdf' })

    it('keeps the pin: the new file is pinned before the old one is deleted', async () => {
      const { uploadCardAttachment, deleteCardAttachment, updateCardAttachment } = await import('../api/cards')
      const pinned = { pinned_at: '2026-12-01T00:00:00Z' }
      ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...spec, ...pinned }])
      ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValueOnce(fresh)
      ;(updateCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...fresh, ...pinned })
      ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined)
      render(<CardDetail {...defaultProps()} currentUser={fakeUser} />)
      await replaceWith(file)
      await waitFor(() => expect(deleteCardAttachment).toHaveBeenCalledWith(1, 1, 7))
      expect(updateCardAttachment).toHaveBeenCalledWith(1, 1, 8, { pinned: true })
    })

    it('keeps the title and description, removes the old file, and leaves the count unchanged', async () => {
      const { uploadCardAttachment, deleteCardAttachment } = await import('../api/cards')
      ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([spec])
      ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValueOnce(fresh)
      ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined)
      const props = defaultProps()
      // The board feeds each onUpdated card back in, as BoardView does.
      function Host() {
        const [card, setCard] = useState<Card>(makeCard({ attachment_count: 1 }))
        return <CardDetail {...props} currentUser={fakeUser} card={card} onUpdated={(c: Card) => { props.onUpdated(c); setCard(c) }} />
      }
      render(<Host />)
      await replaceWith(file)
      await waitFor(() => expect(deleteCardAttachment).toHaveBeenCalledWith(1, 1, 7))
      expect(uploadCardAttachment).toHaveBeenCalledWith(1, 1, file, { title: 'Spec', description: 'The signed one' })
      const calls = (props.onUpdated as ReturnType<typeof vi.fn>).mock.calls
      expect((calls.at(-1)![0] as Card).attachment_count).toBe(1)
      await waitFor(() => expect(screen.getAllByRole('link', { name: 'Spec' })).toHaveLength(1))
    })

    it('an upload refusal (quota full) keeps the old file, says why, and sends no DELETE', async () => {
      const { uploadCardAttachment, deleteCardAttachment } = await import('../api/cards')
      ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([spec])
      ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockRejectedValueOnce({
        response: { status: 400, data: { code: 'attachment_quota_exceeded', detail: 'This card already has 100 attachments.' } },
      })
      render(<CardDetail {...defaultProps()} currentUser={fakeUser} />)
      await replaceWith(file)
      const err = await screen.findByText('This card already has 100 attachments.')
      expect(err.closest('[aria-live]')).toHaveAttribute('role', 'status')
      expect(deleteCardAttachment).not.toHaveBeenCalled()
      expect(screen.getByRole('link', { name: 'Spec' })).toBeInTheDocument()
    })

    it('a failed delete keeps both files and tells the user which one to remove', async () => {
      const { uploadCardAttachment, deleteCardAttachment } = await import('../api/cards')
      ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([spec])
      ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValueOnce(fresh)
      ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'))
      render(<CardDetail {...defaultProps()} currentUser={fakeUser} />)
      await replaceWith(file)
      expect(await screen.findByText('Added the new file, but could not remove the old Spec. Remove it from the list.')).toBeInTheDocument()
      expect(screen.getAllByRole('link', { name: 'Spec' })).toHaveLength(2)
    })
  })
})

describe('CardDetail reads the card section switches (#2891 "Off means")', () => {
  const allOff = { priority: false, due_date: false, weight: false, checklist: false, child_cards: false, relations: false, pull_requests: false, dimensions: false }
  const dimensionDef = {
    id: 41, name: 'Security', field_type: 'dropdown', choices: ['Pending', 'Approved'], position: 0,
    is_dimension: true, show_on_card: false, choice_resolutions: { Approved: 'satisfied' },
  }
  // The dimension field rides only on boards where Dimensions is off: shown, its
  // section reads plans this suite does not mock (dimensionPanel2617 covers it).
  const boardWith = (card_sections?: Partial<BoardFull['card_sections']>) =>
    makeBoard({ card_sections, custom_field_definitions: card_sections?.dimensions === false ? [dimensionDef] : [] } as unknown as Partial<BoardFull>)

  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) => Promise.resolve({ ...makeCard(), ...patch }))
  })

  it('shows every section when the board has no map (absent input is all on)', async () => {
    render(<CardDetail {...defaultProps()} board={boardWith(undefined)} />)
    expect(screen.getByText('Due date')).toBeInTheDocument()
    expect(screen.getByText('Priority')).toBeInTheDocument()
    expect(screen.getByText('Weight')).toBeInTheDocument()
    expect(screen.getByText('Checklist')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ Link a pull or merge request' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Relations/ })).toBeInTheDocument()
  })

  it('hides Due date, Priority, Weight, Checklist, Dimensions, Relations and the MR/PR link when off', async () => {
    render(<CardDetail {...defaultProps()} board={boardWith(allOff)} />)
    await waitForSheetLoaded()
    expect(screen.queryByText('Due date')).toBeNull()
    expect(screen.queryByText('Priority')).toBeNull()
    expect(screen.queryByText('Weight')).toBeNull()
    expect(screen.queryByText('Checklist')).toBeNull()
    expect(screen.queryByTestId('card-dimensions')).toBeNull()
    expect(screen.queryByRole('button', { name: '+ Link a pull or merge request' })).toBeNull()
    // Relations off hides the section on the opened card, the one surface that reads it.
    expect(screen.queryByRole('button', { name: /Relations/ })).toBeNull()
  })

  it('still says Blocked, as an inert key fact, for a card blocked by another card with Relations off', async () => {
    render(<CardDetail {...defaultProps()} card={makeCard({ blocker_count: 2 })} board={boardWith(allOff)} />)
    await waitForSheetLoaded()
    const chip = within(screen.getByRole('list', { name: 'Key facts' })).getByRole('group', { name: 'Blocked by 2 cards' })
    expect(chip).toHaveTextContent('Blocked')
    expect(screen.queryByRole('button', { name: 'Blocked by 2 cards' })).toBeNull()
  })

  it('a save with every section hidden sends only the edited field (display only)', async () => {
    const card = makeCard({ priority: 'high', due_date: '2030-02-03', weight: 5, checklist_total: 2 })
    render(<CardDetail {...defaultProps()} card={card} board={boardWith(allOff)} />)
    const titleInput = screen.getByDisplayValue('Test Card')
    fireEvent.change(titleInput, { target: { value: 'Renamed' } })
    fireEvent.blur(titleInput)
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled())
    for (const call of mockUpdateCard.mock.calls) {
      expect(call[2]).toEqual({ title: 'Renamed' })
    }
  })

  it('Due date off keeps an overdue key fact with no date and nothing to jump to', async () => {
    const card = makeCard({ due_date: '2020-01-15' })
    render(<CardDetail {...defaultProps()} card={card} board={boardWith({ due_date: false, dimensions: false })} />)
    const facts = screen.getByTestId('card-key-facts')
    expect(facts).toHaveTextContent('Overdue')
    expect(facts.textContent).not.toMatch(/2020|Jan/)
    expect(within(facts).getByRole('group', { name: 'Overdue' })).toBeInTheDocument()
  })
})

const CHIP_FILE = { id: 71, filename: 'spec.pdf', size: 10, url: '/f/71', uploaded_by: fakeUser, uploaded_at: '2026-01-01', title: 'Spec', description: '' }
const CHIP_RELATION = { id: 81, relation_type: 'relates_to', direction: 'relates_to', created_at: '2026-01-01', card: { id: 2, title: 'Docs pass', column: 1, archived: false } }

describe('CardDetail — section chips (#2905)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(getCardComments as ReturnType<typeof vi.fn>).mockResolvedValue([])
    // #3305: an empty Links and files or Connected collapses into the Add row and has no chip,
    // so each holds one item here.
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([CHIP_FILE])
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([])
    mockGetCardRelations.mockResolvedValue([CHIP_RELATION])
    // The chip row is only on a card taller than the body (#3175): every element overflows here.
    scrollHeightSpy = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(1200)
    clientHeightSpy = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300)
  })
  let scrollHeightSpy: ReturnType<typeof vi.spyOn> | undefined
  let clientHeightSpy: ReturnType<typeof vi.spyOn> | undefined
  afterEach(() => { scrollHeightSpy?.mockRestore(); clientHeightSpy?.mockRestore() })

  const chipBar = () => screen.getByRole('toolbar', { name: 'Jump to section' })
  const chip = (key: string) => screen.getByTestId(`card-section-chip-${key}`)

  it('lists the sections in order, About current, counts only once known', async () => {
    let resolveChecklist: (v: unknown) => void = () => {}
    ;(getChecklist as ReturnType<typeof vi.fn>).mockReturnValue(new Promise((r) => { resolveChecklist = r }))
    render(<CardDetail {...defaultProps()} />)
    const names = within(chipBar()).getAllByRole('button').map((b) => b.textContent)
    expect(names[0]).toBe('About')
    // No number while loading, never 0.
    expect(chip('progress')).toHaveTextContent(/^Progress$/)
    expect(chip('about')).toHaveAttribute('aria-current', 'true')
    expect(chip('progress')).not.toHaveAttribute('aria-current')
    await act(async () => { resolveChecklist([
      { id: 1, text: 'One', is_checked: true, position: 0 },
      { id: 2, text: 'Two', is_checked: false, position: 1 },
      { id: 3, text: 'Three', is_checked: false, position: 2 },
    ]) })
    await waitFor(() => expect(chip('progress')).toHaveTextContent('Progress 1/3'))
    await waitFor(() => expect(chip('links')).toHaveTextContent('Links and files 1'))
    await waitFor(() => expect(chip('connected')).toHaveTextContent('Connected 1'))
    expect(within(chipBar()).getAllByRole('button').map((b) => b.textContent)).toEqual(
      ['About', 'Progress 1/3', 'Links and files 1', 'Connected 1'],
    )
    // One tab stop: only the current chip is in the tab order.
    expect(chip('about')).toHaveAttribute('tabindex', '0')
    expect(chip('links')).toHaveAttribute('tabindex', '-1')
    // Every chip names a section that exists in the Card tab.
    for (const key of ['about', 'progress', 'links', 'connected']) {
      expect(document.querySelector(`[data-card-section="${key}"]`)).not.toBeNull()
    }
    expect(screen.getByRole('region', { name: 'About' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Progress' })).toContainElement(screen.getByTestId('card-time-per-stage'))
  })

  it('counts relations on the Connected chip', async () => {
    mockGetCardRelations.mockResolvedValue([
      { id: 5, relation_type: 'blocks', direction: 'blocks', card: { id: 9, uid: 'u9', title: 'Other', column: 10, archived: false }, created_at: '2026-01-01T00:00:00Z' },
    ])
    render(<CardDetail {...defaultProps()} />)
    await waitFor(() => expect(chip('connected')).toHaveTextContent('Connected 1'))
  })

  it('gives a viewer with nothing connected no Connected chip or heading', async () => {
    const props = defaultProps()
    props.board = makeBoard({ current_user_role: 'viewer' })
    render(<CardDetail {...props} />)
    await waitFor(() => expect(mockGetCardRelations).toHaveBeenCalled())
    expect(screen.queryByTestId('card-section-chip-connected')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Connected' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Connected' })).not.toBeInTheDocument()
  })

  it('jumps to a section on click and marks its chip current', () => {
    const scrollIntoView = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      render(<CardDetail {...defaultProps()} />)
      fireEvent.click(chip('progress'))
      expect(chip('progress')).toHaveAttribute('aria-current', 'true')
      expect(chip('about')).not.toHaveAttribute('aria-current')
      expect(scrollIntoView).toHaveBeenCalledTimes(1)
      expect(scrollIntoView.mock.contexts[0]).toBe(document.querySelector('[data-card-section="progress"]'))
      expect(scrollIntoView.mock.calls[0][0]).toMatchObject({ block: 'start' })
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it('moves between chips with Left, Right, Home and End, wrapping', async () => {
    render(<CardDetail {...defaultProps()} />)
    await waitFor(() => expect(chip('connected')).toBeInTheDocument())
    chip('about').focus()
    fireEvent.keyDown(chip('about'), { key: 'ArrowRight' })
    expect(chip('progress')).toHaveFocus()
    expect(chip('progress')).toHaveAttribute('aria-current', 'true')
    fireEvent.keyDown(chip('progress'), { key: 'End' })
    expect(chip('connected')).toHaveFocus()
    fireEvent.keyDown(chip('connected'), { key: 'ArrowRight' })
    expect(chip('about')).toHaveFocus()
    fireEvent.keyDown(chip('about'), { key: 'ArrowLeft' })
    expect(chip('connected')).toHaveFocus()
    fireEvent.keyDown(chip('connected'), { key: 'Home' })
    expect(chip('about')).toHaveFocus()
    expect(chip('about')).toHaveAttribute('aria-current', 'true')
    // Any other key, and a modified arrow (Alt+← is browser Back), is left alone.
    fireEvent.keyDown(chip('about'), { key: 'ArrowDown' })
    expect(chip('about')).toHaveFocus()
    fireEvent.keyDown(chip('about'), { key: 'ArrowRight', altKey: true })
    expect(chip('about')).toHaveFocus()
    expect(chip('about')).toHaveAttribute('aria-current', 'true')
  })

  it('follows the scroll: the last section under the chip bar, the last chip at the end', async () => {
    render(<CardDetail {...defaultProps()} />)
    await waitFor(() => expect(chip('connected')).toBeInTheDocument())
    const body = screen.getByRole('tabpanel')
    const top = (el: Element, y: number) => { (el as HTMLElement).getBoundingClientRect = () => ({ top: y } as DOMRect) }
    top(body, 100)
    top(document.querySelector('[data-card-section="about"]')!, 40)
    top(document.querySelector('[data-card-section="progress"]')!, 150)
    top(document.querySelector('[data-card-section="links"]')!, 600)
    top(document.querySelector('[data-card-section="connected"]')!, 900)
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 300 })
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 1200 })
    body.scrollTop = 200
    fireEvent.scroll(body)
    expect(chip('progress')).toHaveAttribute('aria-current', 'true')
    body.scrollTop = 900
    fireEvent.scroll(body)
    expect(chip('connected')).toHaveAttribute('aria-current', 'true')
  })

  it('marks About current again after a tab round trip resets the scroll (#2905)', async () => {
    render(<CardDetail {...defaultProps()} />)
    await waitFor(() => expect(chip('connected')).toBeInTheDocument())
    fireEvent.click(chip('links'))
    expect(chip('links')).toHaveAttribute('aria-current', 'true')
    fireEvent.click(screen.getByRole('tab', { name: /Comments/ }))
    fireEvent.click(screen.getByRole('tab', { name: /^Card/ }))
    expect(screen.getByRole('tabpanel').scrollTop).toBe(0)
    expect(chip('about')).toHaveAttribute('aria-current', 'true')
    expect(chip('links')).not.toHaveAttribute('aria-current')
  })

  it('has no Connected chip or section when the board turns Relations off (#2891)', async () => {
    const props = defaultProps()
    props.board = makeBoard({ card_sections: { relations: false } as BoardFull['card_sections'] })
    render(<CardDetail {...props} />)
    await waitFor(() => expect(chip('links')).toHaveTextContent('Links and files 1'))
    expect(screen.queryByTestId('card-section-chip-connected')).not.toBeInTheDocument()
    expect(document.querySelector('[data-card-section="connected"]')).toBeNull()
  })

  it('puts no count on the Progress chip when the board turns Checklist off (#2891)', async () => {
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 1, text: 'One', is_checked: true, position: 0 },
    ])
    const props = defaultProps()
    props.board = makeBoard({ card_sections: { checklist: false } as BoardFull['card_sections'] })
    render(<CardDetail {...props} />)
    // Wait for every read, so a missing count is the switch and not a load in flight.
    await waitFor(() => expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false'))
    await waitFor(() => expect(chip('connected')).toHaveTextContent('Connected 1'))
    expect(chip('progress')).toHaveTextContent(/^Progress$/)
  })
})

describe("CardDetail dimension plans (#2617)", () => {
  it("takes a teammate's plan change from the live card", () => {
    const def = {
      id: 1, name: 'Legal review', field_type: 'dropdown', choices: ['Pending'], position: 1,
      is_dimension: true, show_on_card: false, choice_resolutions: {},
    }
    const board = makeBoard({ custom_field_definitions: [def] } as unknown as Partial<BoardFull>)
    const planCard = (version: number, next_action: string) => makeCard({
      version,
      dimension_plans: [{ field_id: 1, owner: null, next_action, target_date: null, updated_at: `2026-11-21T10:0${version}:00Z` }],
    } as unknown as Partial<Card>)
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} board={board} card={planCard(1, 'Draft MSA')} />)
    const box = () => within(screen.getByTestId('card-dimensions')).getByLabelText('Next action')
    expect(box()).toHaveValue('Draft MSA')
    rerender(<CardDetail {...props} board={board} card={planCard(2, 'Theirs')} />)
    expect(box()).toHaveValue('Theirs')
  })

  it("takes a teammate's plan change that lands while an own card save is in flight", async () => {
    const def = {
      id: 1, name: 'Legal review', field_type: 'dropdown', choices: ['Pending'], position: 1,
      is_dimension: true, show_on_card: false, choice_resolutions: {},
    }
    const board = makeBoard({ custom_field_definitions: [def] } as unknown as Partial<BoardFull>)
    const planCard = (version: number, next_action: string) => makeCard({
      version,
      dimension_plans: [{ field_id: 1, owner: null, next_action, target_date: null, updated_at: `2026-11-21T10:0${version}:00Z` }],
    } as unknown as Partial<Card>)
    vi.mocked(updateCard).mockReturnValueOnce(new Promise<Card>(() => {}))
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} board={board} card={planCard(1, 'Draft MSA')} />)
    fireEvent.click(screen.getByRole('button', { name: 'Increase weight' }))
    await waitFor(() => expect(updateCard).toHaveBeenCalled(), { timeout: 2000 })
    rerender(<CardDetail {...props} board={board} card={planCard(2, 'Theirs')} />)
    expect(within(screen.getByTestId('card-dimensions')).getByLabelText('Next action')).toHaveValue('Theirs')
  })
})

describe('CardDetail — paste and drop onto the open card (#2895)', () => {
  const stored = { id: 9, filename: 'image.png', size: 10, url: '/f/9', uploaded_by: fakeUser, uploaded_at: '2026-01-01', title: 'Screenshot', description: '' }
  const clip = (over: Record<string, unknown>) => ({ files: [], items: [], types: [], getData: () => '', ...over })
  const png = (name = 'image.png') => new File(['x'], name, { type: 'image/png' })

  beforeEach(() => {
    vi.clearAllMocks()
    ;(getCardComments as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([])
    mockGetCardRelations.mockResolvedValue([])
  })

  function renderSheet(flags: Record<string, unknown> = {}, user = { ...fakeUser, uploads_enabled: true }) {
    const toast = { notify: vi.fn().mockReturnValue(1), dismiss: vi.fn() }
    const Flags = flagsWrapper(flags)
    render(<CardDetail {...defaultProps()} currentUser={user} />, {
      wrapper: ({ children }) => <ToastContext.Provider value={toast}><Flags>{children}</Flags></ToastContext.Provider>,
    })
    return { toast, dialog: screen.getByTestId('card-detail-dialog') }
  }

  it('an image pasted with nothing focused uploads at once and opens the name step', async () => {
    const { uploadCardAttachment } = await import('../api/cards')
    ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(stored)
    const { dialog } = renderSheet()
    await screen.findByText('Paste a link, drop a file, or choose one')
    fireEvent.paste(dialog, { clipboardData: clip({ files: [png()] }) })
    await waitFor(() => expect(uploadCardAttachment).toHaveBeenCalledWith(1, 1, expect.any(File), { title: expect.stringMatching(/^Screenshot /), source: 'paste' }, expect.objectContaining({ signal: expect.any(AbortSignal) })))
    expect(await screen.findByTestId('paste-name-step')).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue((uploadCardAttachment as ReturnType<typeof vi.fn>).mock.calls[0][3].title)
  })

  it('a pasted link opens Add link filled in; plain text shows the hint', async () => {
    const { toast, dialog } = renderSheet()
    await screen.findByText('Paste a link, drop a file, or choose one')
    fireEvent.paste(dialog, { clipboardData: clip({ getData: (t: string) => (t === 'text/plain' ? 'https://example.com/spec' : '') }) })
    expect(await screen.findByLabelText('Link')).toHaveValue('https://example.com/spec')
    fireEvent.paste(dialog, { clipboardData: clip({ getData: (t: string) => (t === 'text/plain' ? 'just words' : '') }) })
    expect(toast.notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Select a field to paste text.' }))
  })

  it('a javascript: link is text, never the Add link form', async () => {
    const { dialog } = renderSheet()
    await screen.findByText('Paste a link, drop a file, or choose one')
    fireEvent.paste(dialog, { clipboardData: clip({ getData: () => 'javascript:alert(1)' }) })
    expect(screen.queryByTestId('add-link-form')).not.toBeInTheDocument()
  })

  it('an image pasted into the title is not inserted; the toast offers to add it', async () => {
    const { uploadCardAttachment } = await import('../api/cards')
    ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(stored)
    const { toast } = renderSheet()
    await screen.findByText('Paste a link, drop a file, or choose one')
    fireEvent.paste(screen.getByLabelText('Card title'), { clipboardData: clip({ files: [png()] }) })
    const call = toast.notify.mock.calls.find((c) => String(c[0].title).startsWith('Images can'))![0]
    expect(call.title).toBe("Images can't go in Card title. Add to Links and files?")
    expect(uploadCardAttachment).not.toHaveBeenCalled()
    act(() => { call.action.onAction() })
    await waitFor(() => expect(uploadCardAttachment).toHaveBeenCalledTimes(1))
    expect((uploadCardAttachment as ReturnType<typeof vi.fn>).mock.calls[0][3]).toEqual({ title: 'image.png', source: 'paste' })
  })

  it('dragging files shows the overlay with the count; the drop uploads them without the name step', async () => {
    const { uploadCardAttachment } = await import('../api/cards')
    ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(stored)
    const { dialog } = renderSheet()
    await screen.findByText('Paste a link, drop a file, or choose one')
    const files = [png('a.png'), png('b.png'), png('c.png')]
    const dt = { types: ['Files'], items: files.map(() => ({ kind: 'file' })), files, dropEffect: 'none' }
    fireEvent.dragEnter(dialog, { dataTransfer: dt })
    expect(screen.getByTestId('card-drop-overlay')).toHaveTextContent('Drop 3 files to add them to Links and files')
    fireEvent.dragOver(dialog, { dataTransfer: dt })
    fireEvent.drop(dialog, { dataTransfer: dt })
    expect(screen.queryByTestId('card-drop-overlay')).not.toBeInTheDocument()
    await waitFor(() => expect(uploadCardAttachment).toHaveBeenCalledTimes(3))
    expect((uploadCardAttachment as ReturnType<typeof vi.fn>).mock.calls[0][3]).toEqual({ title: 'a.png' })
    expect(screen.queryByTestId('paste-name-step')).not.toBeInTheDocument()
    expect(await screen.findByText('Added 3 files')).toBeInTheDocument()
  })

  it('Undo on an inline image deletes the file and drops the image from every draft (#3268)', async () => {
    const { uploadCardAttachment, deleteCardAttachment } = await import('../api/cards')
    ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue({ ...stored, source: 'comment' })
    ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    const { toast } = renderSheet()
    await screen.findByText('Paste a link, drop a file, or choose one')
    fireEvent.click(screen.getAllByTestId('mock-inline-upload')[0])
    await waitFor(() => expect(toast.notify.mock.calls.some((c) => String(c[0].title).startsWith('Added Screenshot'))).toBe(true))
    const call = toast.notify.mock.calls.find((c) => String(c[0].title).startsWith('Added Screenshot'))![0]
    for (const box of screen.getAllByTestId('mention-textarea')) expect(box).toHaveAttribute('data-removed', '')
    act(() => { call.action.onAction() })
    await waitFor(() => expect(deleteCardAttachment).toHaveBeenCalled())
    await waitFor(() => {
      for (const box of screen.getAllByTestId('mention-textarea')) expect(box).toHaveAttribute('data-removed', '9')
    })
  })

  it('a description image uploads with source description, and Undo drops it from the draft (#3268)', async () => {
    const { uploadCardAttachment, deleteCardAttachment } = await import('../api/cards')
    ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue({ ...stored, source: 'description' })
    ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    const { toast } = renderSheet()
    await screen.findByText('Paste a link, drop a file, or choose one')
    fireEvent.click(screen.getByTestId('mock-desc-upload'))
    await waitFor(() => expect(uploadCardAttachment).toHaveBeenCalled())
    expect((uploadCardAttachment as ReturnType<typeof vi.fn>).mock.calls.at(-1)![3]).toEqual({ source: 'description' })
    await waitFor(() => expect(toast.notify.mock.calls.some((c) => String(c[0].title).startsWith('Added Screenshot'))).toBe(true))
    const call = toast.notify.mock.calls.find((c) => String(c[0].title).startsWith('Added Screenshot'))![0]
    act(() => { call.action.onAction() })
    await waitFor(() => expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('data-removed', '9'))
  })

  it('answering Remove file on a deleted description image uses the undoable list removal (#3268)', async () => {
    const { getCardAttachments, deleteCardAttachment } = await import('../api/cards')
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...stored, id: 31, title: 'Login error', source: 'description' }])
    ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    const { toast } = renderSheet()
    fireEvent.click(await screen.findByTestId('mock-desc-remove'))
    await waitFor(() => expect(toast.notify.mock.calls.some((c) => c[0].testId === 'links-remove-toast' && c[0].title === 'Removed Login error')).toBe(true))
    // Undo is offered; nothing is deleted until the window ends.
    expect(deleteCardAttachment).not.toHaveBeenCalled()
  })

  async function withDescriptionImage() {
    const { getCardAttachments, deleteCardAttachment } = await import('../api/cards')
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...stored, id: 31, title: 'Login error', source: 'description' }])
    ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    return renderSheet()
  }

  it('Remove file takes the image out of every draft, and the removal Undo puts it back in the set (#3268)', async () => {
    await withDescriptionImage()
    fireEvent.click(await screen.findByTestId('mock-desc-remove'))
    await waitFor(() => expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('data-removed', '31'))
    for (const box of screen.getAllByTestId('mention-textarea')) expect(box).toHaveAttribute('data-removed', '31')
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    // The file is back, so a later undo in the editor must be free to restore the image.
    await waitFor(() => expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('data-removed', ''))
    for (const box of screen.getAllByTestId('mention-textarea')) expect(box).toHaveAttribute('data-removed', '')
  })

  it('a plain Remove on a Links and files row leaves every draft alone (#3268)', async () => {
    await withDescriptionImage()
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Login error' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
    expect(await screen.findByText('Removed Login error')).toBeInTheDocument()
    expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('data-removed', '')
    for (const box of screen.getAllByTestId('mention-textarea')) expect(box).toHaveAttribute('data-removed', '')
  })

  it('Rename on an inline image caption is offered to the file owner and sends the title PATCH (#3268)', async () => {
    const { getCardAttachments, updateCardAttachment } = await import('../api/cards')
    const owned = { ...stored, id: 31, title: 'Login error', source: 'description' }
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([owned])
    ;(updateCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue({ ...owned, title: 'New name' })
    renderSheet()
    expect(await screen.findByTestId('mock-can-rename')).toHaveTextContent('true')
    fireEvent.click(screen.getByTestId('mock-rename'))
    await waitFor(() => expect(updateCardAttachment).toHaveBeenCalledWith(expect.anything(), expect.anything(), 31, { title: 'New name' }))
  })

  it('Rename is not offered on the demo (#3268)', async () => {
    const { getCardAttachments } = await import('../api/cards')
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...stored, id: 31, source: 'description' }])
    renderSheet({ demo_mode: true })
    expect(await screen.findByTestId('mock-can-rename')).toHaveTextContent('false')
  })

  async function composerWithTwoImages() {
    const { uploadCardAttachment, deleteCardAttachment } = await import('../api/cards')
    ;(uploadCardAttachment as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ ...stored, id: 21, source: 'comment' })
      .mockResolvedValueOnce({ ...stored, id: 22, source: 'comment' })
    ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    const props = { ...defaultProps(), currentUser: { ...fakeUser, uploads_enabled: true } }
    const toast = { notify: vi.fn().mockReturnValue(1), dismiss: vi.fn() }
    const Flags = flagsWrapper({})
    render(<CardDetail {...props} />, {
      wrapper: ({ children }) => <ToastContext.Provider value={toast}><Flags>{children}</Flags></ToastContext.Provider>,
    })
    await screen.findByText('Paste a link, drop a file, or choose one')
    const composer = screen.getByTestId('comment-composer-pinned')
    fireEvent.change(within(composer).getByTestId('mention-textarea'), { target: { value: 'See ![a](attachment:21) ![b](attachment:22)' } })
    fireEvent.click(within(composer).getByTestId('mock-inline-upload'))
    await waitFor(() => expect(uploadCardAttachment).toHaveBeenCalledTimes(1))
    fireEvent.click(within(composer).getByTestId('mock-inline-upload'))
    await waitFor(() => expect(uploadCardAttachment).toHaveBeenCalledTimes(2))
    return { props, deleteCardAttachment: deleteCardAttachment as ReturnType<typeof vi.fn> }
  }

  it('closing with a new-comment draft that uploaded images asks first: Keep editing keeps it, Discard deletes them (#3268)', async () => {
    const { props, deleteCardAttachment } = await composerWithTwoImages()
    const user = userEvent.setup()
    await user.click(screen.getByTitle('Close'))
    expect(screen.getByText('Discard the draft and its 2 images?')).toBeInTheDocument()
    expect(props.onClose).not.toHaveBeenCalled()
    // Keep editing is the default: it has focus, and Escape answers it rather than closing.
    expect(screen.getByRole('button', { name: 'Keep editing' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByText('Discard the draft and its 2 images?')).toBeNull()
    expect(props.onClose).not.toHaveBeenCalled()
    await user.click(screen.getByTitle('Close'))
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(props.onClose).not.toHaveBeenCalled()
    expect(deleteCardAttachment).not.toHaveBeenCalled()
    expect(within(screen.getByTestId('comment-composer-pinned')).getByTestId('mention-textarea')).toHaveValue('See ![a](attachment:21) ![b](attachment:22)')
    // Escape on the sheet asks too.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByText('Discard the draft and its 2 images?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(deleteCardAttachment).toHaveBeenCalledTimes(2))
    expect(deleteCardAttachment.mock.calls.map((c) => c[2]).sort()).toEqual([21, 22])
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it.each([
    ['a lost answer may have posted it: closing deletes nothing', new Error('Network Error'), false],
    ['a refusal posted nothing: closing still asks', { response: { status: 400, data: {} } }, true],
  ])('a new comment whose post failed, %s (#3700)', async (_, failure, asks) => {
    const { props, deleteCardAttachment } = await composerWithTwoImages()
    const { addCardComment } = await import('../api/cards')
    vi.mocked(addCardComment).mockRejectedValueOnce(failure)
    const composer = screen.getByTestId('comment-composer-pinned')
    await act(async () => { fireEvent.keyDown(within(composer).getByTestId('mention-textarea'), { key: 'Enter', ctrlKey: true }) })
    await act(async () => {
      const post = within(composer).queryByRole('button', { name: /^(Post|Comment)$/ })
      if (post && !vi.mocked(addCardComment).mock.calls.length) fireEvent.click(post)
    })
    await screen.findAllByText('Could not post comment.')
    fireEvent.click(screen.getByTitle('Close'))
    expect(screen.queryByText('Discard the draft and its 2 images?') !== null).toBe(asks)
    expect(vi.mocked(props.onClose).mock.calls.length).toBe(asks ? 0 : 1)
    expect(deleteCardAttachment).not.toHaveBeenCalled()
  })

  it('a card swap holds on a composer draft that uploaded images: proceed runs only after Discard (#3297)', async () => {
    const { deleteCardAttachment } = await composerWithTwoImages()
    const proceed = vi.fn()
    let held = false
    act(() => { held = cardDraftBlocks(proceed) })
    expect(held).toBe(true)
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Discard the draft and its 2 images?')
    expect(proceed).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(proceed).not.toHaveBeenCalled()
    expect(deleteCardAttachment).not.toHaveBeenCalled()
    act(() => { held = cardDraftBlocks(proceed) })
    expect(held).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(proceed).toHaveBeenCalledOnce())
    await waitFor(() => expect(deleteCardAttachment).toHaveBeenCalledTimes(2))
  })

  it('emptying a new-comment draft that uploaded images asks; Keep editing puts the text back (#3268)', async () => {
    const { props, deleteCardAttachment } = await composerWithTwoImages()
    const box = () => within(screen.getByTestId('comment-composer-pinned')).getByTestId('mention-textarea')
    fireEvent.change(box(), { target: { value: '' } })
    expect(screen.getByText('Discard the draft and its 2 images?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(box()).toHaveValue('See ![a](attachment:21) ![b](attachment:22)')
    fireEvent.change(box(), { target: { value: ' ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(deleteCardAttachment).toHaveBeenCalledTimes(2))
    expect(box()).toHaveValue('')
    // Nothing left to ask about: the sheet closes at once.
    fireEvent.click(screen.getByTitle('Close'))
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('a draft with no uploaded images closes without asking (#3268)', async () => {
    const props = defaultProps()
    render(<CardDetail {...props} />)
    fireEvent.change(within(await screen.findByTestId('comment-composer-pinned')).getByTestId('mention-textarea'), { target: { value: 'words' } })
    fireEvent.click(screen.getByTitle('Close'))
    expect(props.onClose).toHaveBeenCalledOnce()
    expect(screen.queryByText(/Discard the draft/)).toBeNull()
  })

  it('drag leave hides the overlay; one file says "it"', async () => {
    const { dialog } = renderSheet()
    const dt = { types: ['Files'], items: [{ kind: 'file' }], files: [] }
    fireEvent.dragEnter(dialog, { dataTransfer: dt })
    expect(screen.getByTestId('card-drop-overlay')).toHaveTextContent('Drop 1 file to add it to Links and files')
    // The description and a comment take a dropped image inline (#3268).
    expect(screen.getByTestId('card-drop-overlay-sub')).toHaveTextContent(/^Drop on the description or a comment to put an image there instead$/)
    fireEvent.dragLeave(dialog, { dataTransfer: dt })
    expect(screen.queryByTestId('card-drop-overlay')).not.toBeInTheDocument()
  })

  it('demo: no overlay, no upload, no Add link; the demo reasons say why', async () => {
    const { uploadCardAttachment } = await import('../api/cards')
    const { toast, dialog } = renderSheet({ demo_mode: true })
    const dt = { types: ['Files'], items: [{ kind: 'file' }], files: [png()] }
    fireEvent.dragEnter(dialog, { dataTransfer: dt })
    expect(screen.queryByTestId('card-drop-overlay')).not.toBeInTheDocument()
    fireEvent.drop(dialog, { dataTransfer: dt })
    fireEvent.paste(dialog, { clipboardData: clip({ files: [png()] }) })
    fireEvent.paste(dialog, { clipboardData: clip({ getData: () => 'https://example.com' }) })
    expect(toast.notify).toHaveBeenCalledWith(expect.objectContaining({ title: PASTE_DEMO_UPLOAD_REASON }))
    expect(toast.notify).toHaveBeenCalledWith(expect.objectContaining({ title: PASTE_DEMO_LINK_REASON }))
    expect(uploadCardAttachment).not.toHaveBeenCalled()
    expect(screen.queryByTestId('add-link-form')).not.toBeInTheDocument()
  })

  it('uploads off: a pasted file says so and nothing is sent', async () => {
    const { uploadCardAttachment } = await import('../api/cards')
    const { toast, dialog } = renderSheet({}, { ...fakeUser, uploads_enabled: false })
    fireEvent.paste(dialog, { clipboardData: clip({ files: [png()] }) })
    expect(toast.notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Uploads are turned off on this site.' }))
    expect(uploadCardAttachment).not.toHaveBeenCalled()
  })

  it('Alt+L opens Add link from the sheet, but not from a text field', async () => {
    const { dialog } = renderSheet()
    await screen.findByText('Paste a link, drop a file, or choose one')
    fireEvent.keyDown(screen.getByLabelText('Card title'), { key: '¬', code: 'KeyL', altKey: true })
    expect(screen.queryByTestId('add-link-form')).not.toBeInTheDocument()
    fireEvent.keyDown(dialog, { key: '¬', code: 'KeyL', altKey: true })
    expect(await screen.findByTestId('add-link-form')).toBeInTheDocument()
  })
})

describe('CardDetail Next action rule text (#3287)', () => {
  it('leaves the child-card step out on a board whose cards cannot have children', async () => {
    render(<CardDetail {...defaultProps()} board={makeBoard({ cards_can_have_children: false } as unknown as Partial<BoardFull>)} />)
    await waitForSheetLoaded()
    expect(screen.getByTestId('next-action-probe')).toHaveAttribute('data-with-children', 'false')
  })

  it('keeps the child-card step where cards can have children', async () => {
    render(<CardDetail {...defaultProps()} board={makeBoard({ cards_can_have_children: true } as unknown as Partial<BoardFull>)} />)
    await waitForSheetLoaded()
    expect(screen.getByTestId('next-action-probe')).toHaveAttribute('data-with-children', 'true')
  })
})

describe('CardDetail — a value picked in the To finish section (#3491)', () => {
  it('sends that one check, not the other filled fields', async () => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) =>
      Promise.resolve({ ...makeCard(), ...patch, version: 9 }))
    const defs = [
      { id: 1, uid: 'cfduid000001', name: 'Legal review', field_type: 'dropdown', choices: ['Pending', 'Approved'], position: 1, is_dimension: true, show_on_card: false, choice_resolutions: {} },
      { id: 2, uid: 'cfduid000002', name: 'Region', field_type: 'dropdown', choices: ['East', 'West'], position: 2, is_dimension: false, show_on_card: false },
    ]
    const props = {
      ...defaultProps(),
      board: makeBoard({ custom_field_definitions: defs } as unknown as Partial<BoardFull>),
      card: makeCard({ custom_field_values: [{ field_definition: 1, value: 'Pending' }, { field_definition: 2, value: 'East' }] }),
    }
    render(<CardDetail {...props} />)
    pickOption(within(screen.getByTestId('card-dimensions')).getByRole('combobox', { name: 'Pending, Value of Legal review' }), 'Approved')
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(1))
    // The whole patch: the filled "Region" value is left to the server, so a teammate's edit to it survives.
    expect(mockUpdateCard.mock.calls[0][2]).toEqual({ custom_field_values: [{ field_definition: 1, value: 'Approved' }] })
  })
})

describe('CardDetail Dimensions block on a board with no dimension field (#3223, #3286)', () => {
  const noDims = () => makeBoard({ card_sections: undefined, custom_field_definitions: [] } as unknown as Partial<BoardFull>)
  const withDim = () => makeBoard({ card_sections: undefined, custom_field_definitions: [{ id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 0 }] } as unknown as Partial<BoardFull>)

  it('shows no Dimensions block, empty state or heading (the gate reads no role, so members see the same)', async () => {
    render(<CardDetail {...defaultProps()} board={noDims()} />)
    await waitForSheetLoaded()
    expect(screen.queryByTestId('card-dimensions-empty')).toBeNull()
    expect(screen.queryByText('No dimensions on this board')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'To finish' })).toBeNull()
  })

  it('still shows the section once the board has a dimension field', async () => {
    render(<CardDetail {...defaultProps()} board={withDim()} />)
    await waitForSheetLoaded()
    expect(screen.queryByTestId('card-dimensions-empty')).toBeNull()
    expect(await screen.findByText('Review')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'To finish' })).toBeInTheDocument()
  })

  it('stays hidden when the board turned the Dimensions section off', async () => {
    const board = makeBoard({ card_sections: { dimensions: false }, custom_field_definitions: [] } as unknown as Partial<BoardFull>)
    render(<CardDetail {...defaultProps()} board={board} />)
    await waitForSheetLoaded()
    expect(screen.queryByTestId('card-dimensions-empty')).toBeNull()
  })

})

describe('CardDetail — empty sections collapse into the Add row (#3305)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(getCardComments as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([])
    mockGetCardRelations.mockResolvedValue([])
  })
  const linksSection = () => document.querySelector('[data-card-section="links"]')
  const connectedSection = () => document.querySelector('[data-card-section="connected"]')

  it('a failed checklist read keeps the Checklist block and says so; the Add row does not offer an empty Checklist (#3305)', async () => {
    ;(getChecklist as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'))
    render(<CardDetail {...defaultProps()} currentUser={{ ...fakeUser, uploads_enabled: true }} />)
    expect(await screen.findByText('Failed to load the checklist. Please try again.')).toBeInTheDocument()
    expect(screen.getByTestId('card-checklist-block')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Checklist/ })).toBeInTheDocument()
    const row = await screen.findByTestId('card-add-row')
    expect(within(row).queryByRole('button', { name: 'Checklist' })).toBeNull()
  })

  it('an editor sees one Add row and no heading or empty line for each empty section', async () => {
    render(<CardDetail {...defaultProps()} currentUser={{ ...fakeUser, uploads_enabled: true }} />)
    const row = await screen.findByRole('group', { name: 'Add to this card' })
    await waitFor(() => expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['+Checklist', '+Link', '+File or image', '+Related card']))
    expect(linksSection()).toHaveAttribute('hidden')
    expect(connectedSection()).toHaveAttribute('hidden')
    expect(screen.queryByTestId('card-checklist-block')).toBeNull()
    expect(screen.queryByText('No relations yet.')).toBeNull()
    expect(screen.queryByText('No links or files yet.')).toBeNull()
    expect(screen.queryByText('No checklist items yet.')).toBeNull()
  })

  it('a viewer sees no Add row and nothing for the empty sections', async () => {
    const props = defaultProps()
    props.board = makeBoard({ current_user_role: 'viewer' })
    render(<CardDetail {...props} />)
    await waitFor(() => expect(linksSection()).toHaveAttribute('hidden'))
    await waitFor(() => expect(screen.queryByTestId('card-checklist-block')).toBeNull())
    expect(screen.queryByTestId('card-add-row')).toBeNull()
    expect(connectedSection()).toHaveAttribute('hidden')
  })

  it('the demo keeps Checklist and drops Link, File or image and Related card (fenced writes)', async () => {
    render(<CardDetail {...defaultProps()} currentUser={fakeUser} />, { wrapper: flagsWrapper({ demo_mode: true }) })
    const row = await screen.findByTestId('card-add-row')
    await waitFor(() => expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['+Checklist']))
  })

  it('a failed relations read keeps the Connected heading and offers no Related card', async () => {
    mockGetCardRelations.mockRejectedValue(new Error('boom'))
    render(<CardDetail {...defaultProps()} />)
    const row = await screen.findByTestId('card-add-row')
    await waitFor(() => expect(within(row).getAllByRole('button').length).toBeGreaterThan(0))
    expect(within(row).queryByRole('button', { name: 'Related card' })).toBeNull()
    expect(connectedSection()).not.toHaveAttribute('hidden')
    expect(screen.getByTestId('card-section-toggle-connected')).toBeInTheDocument()
  })

  it('Related card shows Connected with its picker open', async () => {
    render(<CardDetail {...defaultProps()} />)
    fireEvent.click(await within(await screen.findByTestId('card-add-row')).findByRole('button', { name: 'Related card' }))
    expect(connectedSection()).not.toHaveAttribute('hidden')
    expect(screen.getByTestId('card-section-toggle-connected')).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() => expect(screen.queryByRole('button', { name: '+ Add relation' })).toBeNull())
  })

  it('File or image opens the file chooser and leaves the section collapsed until an upload shows', async () => {
    render(<CardDetail {...defaultProps()} currentUser={{ ...fakeUser, uploads_enabled: true }} />)
    const input = screen.getByTestId('card-file-input') as HTMLInputElement
    const click = vi.spyOn(input, 'click')
    fireEvent.click(await within(await screen.findByTestId('card-add-row')).findByRole('button', { name: 'File or image' }))
    expect(click).toHaveBeenCalled()
    expect(linksSection()).toHaveAttribute('hidden')
  })

  it('removing the last checklist item keeps the block shown (no section pulled from under focus)', async () => {
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 1, text: 'Only', is_checked: false, position: 0, created_by: fakeUser }])
    mockDeleteChecklistItem.mockResolvedValue(undefined)
    render(<CardDetail {...defaultProps()} currentUser={fakeUser} />)
    await screen.findByText('Only')
    fireEvent.click(screen.getByTitle('Remove item'))
    await waitFor(() => expect(screen.queryByText('Only')).toBeNull())
    expect(screen.getByTestId('card-checklist-block')).toBeInTheDocument()
    expect(within(screen.getByTestId('card-add-row')).queryByRole('button', { name: 'Checklist' })).toBeNull()
  })

  const attachment = { id: 7, filename: 'spec.pdf', size: 10, url: '/f/7', uploaded_by: fakeUser, uploaded_at: '2026-01-01', title: 'Spec', description: '' }
  const upRelation = { id: 5, relation_type: 'blocks', direction: 'blocks', card: { id: 9, uid: 'u9', title: 'Other', column: 10, archived: false }, created_at: '2026-01-01T00:00:00Z' }

  it('a card swap starts the "stay shown" memory over: the next card collapses its empty checklist again', async () => {
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} currentUser={fakeUser} />)
    // Card 1: the Add row's Checklist opens the block, so it stays shown while empty.
    fireEvent.click(await within(await screen.findByTestId('card-add-row')).findByRole('button', { name: 'Checklist' }))
    expect(screen.getByTestId('card-checklist-block')).toBeInTheDocument()
    // Same instance, a different card (no key): its own empty checklist collapses again.
    rerender(<CardDetail {...props} card={makeCard({ id: 2, uid: 'carduid00002' })} currentUser={fakeUser} />)
    await waitFor(() => expect(within(screen.getByTestId('card-add-row')).getByRole('button', { name: 'Checklist' })).toBeInTheDocument())
    expect(screen.queryByTestId('card-checklist-block')).toBeNull()
  })

  it('removing the last file keeps Links and files shown rather than collapsing it away', async () => {
    const { deleteCardAttachment } = await import('../api/cards')
    ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValue([attachment])
    render(<CardDetail {...defaultProps()} currentUser={fakeUser} />)
    await waitFor(() => expect(screen.getByTestId('card-section-toggle-links')).toHaveTextContent('(1)'))
    if (screen.getByTestId('card-section-toggle-links').getAttribute('aria-expanded') === 'false') fireEvent.click(screen.getByTestId('card-section-toggle-links'))
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Spec' }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
      act(() => { vi.advanceTimersByTime(REMOVE_UNDO_MS) })
    } finally {
      vi.useRealTimers()
    }
    await waitFor(() => expect(deleteCardAttachment).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByText('Spec')).toBeNull())
    expect(linksSection()).not.toHaveAttribute('hidden')
    expect(screen.getByTestId('card-section-toggle-links')).toBeInTheDocument()
    expect(within(screen.getByTestId('card-add-row')).queryByRole('button', { name: 'Link' })).toBeNull()
  })

  it('removing the last relation keeps Connected shown rather than collapsing it away', async () => {
    const { deleteCardRelation } = await import('../api/cards')
    ;(deleteCardRelation as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    mockGetCardRelations.mockResolvedValue([upRelation])
    render(<CardDetail {...defaultProps()} />)
    await waitFor(() => expect(screen.getByTestId('card-section-toggle-connected')).toBeInTheDocument())
    if (screen.getByTestId('card-section-toggle-connected').getAttribute('aria-expanded') === 'false') fireEvent.click(screen.getByTestId('card-section-toggle-connected'))
    const relationsToggle = await screen.findByRole('button', { name: /^Relations/ })
    if (relationsToggle.getAttribute('aria-expanded') === 'false') fireEvent.click(relationsToggle)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove relation to Other' }))
    await waitFor(() => expect(screen.queryByText('Other')).toBeNull())
    expect(connectedSection()).not.toHaveAttribute('hidden')
    expect(screen.getByTestId('card-section-toggle-connected')).toBeInTheDocument()
    expect(within(screen.getByTestId('card-add-row')).queryByRole('button', { name: 'Related card' })).toBeNull()
  })

  it('moves focus to the Links and files heading when the first upload row replaces the focused File or image button', async () => {
    const { uploadCardAttachment } = await import('../api/cards')
    ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise(() => {}))
    render(<CardDetail {...defaultProps()} currentUser={{ ...fakeUser, uploads_enabled: true }} />)
    await screen.findByTestId('card-add-row')
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.change(screen.getByTestId('card-file-input'), { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } })
    await waitFor(() => expect(screen.getByTestId('card-section-toggle-links')).toHaveFocus())
  })

  it('with the checklist switched off for the board the Add row offers no Checklist', async () => {
    const board = makeBoard({ card_sections: { checklist: false } } as unknown as Partial<BoardFull>)
    render(<CardDetail {...defaultProps()} board={board} currentUser={{ ...fakeUser, uploads_enabled: true }} />)
    const row = await screen.findByTestId('card-add-row')
    await waitFor(() => expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['+Link', '+File or image', '+Related card']))
  })

  it('a failed Links and files read keeps its heading rather than collapsing into the Add row', async () => {
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'))
    render(<CardDetail {...defaultProps()} currentUser={fakeUser} />)
    await waitFor(() => expect(linksSection()).not.toHaveAttribute('hidden'))
    expect(screen.getByTestId('card-section-toggle-links')).toBeInTheDocument()
  })
})

describe('CardDetail — another session edits the open card (#3361)', () => {
  const titleInput = () => screen.getByLabelText('Card title') as HTMLInputElement
  const notice = /Changed elsewhere to "Theirs"/

  it('adopts a remote title, description and priority the user has not touched', () => {
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    rerender(<CardDetail {...props} card={makeCard({ version: props.card.version + 1, title: 'Theirs', priority: 'urgent' })} />)
    expect(titleInput().value).toBe('Theirs')
    expect(screen.getByRole('button', { name: 'Urgent' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByText(notice)).not.toBeInTheDocument()
  })

  it('offers "Use theirs", and focusing it does not save the typed title first', async () => {
    const user = userEvent.setup()
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    titleInput().focus()
    fireEvent.change(titleInput(), { target: { value: 'Mine' } })
    rerender(<CardDetail {...props} card={makeCard({ version: props.card.version + 1, title: 'Theirs' })} />)
    const theirs = screen.getByRole('button', { name: 'Use theirs' })
    act(() => theirs.focus())
    await user.keyboard('{Enter}')
    expect(titleInput().value).toBe('Theirs')
    expect(titleInput()).toHaveFocus()
    expect(mockUpdateCard).not.toHaveBeenCalled()
  })

  it('takes theirs on a pointer press of "Use theirs" without blurring the title', () => {
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    titleInput().focus()
    fireEvent.change(titleInput(), { target: { value: 'Mine' } })
    rerender(<CardDetail {...props} card={makeCard({ version: props.card.version + 1, title: 'Theirs' })} />)
    const theirs = screen.getByRole('button', { name: 'Use theirs' })
    // A prevented mousedown keeps focus in the field, so no blur save runs.
    expect(fireEvent.mouseDown(theirs)).toBe(false)
    fireEvent.click(theirs)
    expect(titleInput().value).toBe('Theirs')
    expect(mockUpdateCard).not.toHaveBeenCalled()
  })

  it('keeps a typed title, says it changed elsewhere, and Escape takes theirs', () => {
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    titleInput().focus()
    fireEvent.change(titleInput(), { target: { value: 'Mine' } })
    rerender(<CardDetail {...props} card={makeCard({ version: props.card.version + 1, title: 'Theirs' })} />)
    expect(titleInput().value).toBe('Mine')
    expect(screen.getByText(notice)).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(titleInput().value).toBe('Theirs')
    expect(screen.queryByText(notice)).not.toBeInTheDocument()
  })
})

describe('CardDetail — a typed title or custom field survives closing the card (#3478)', () => {
  const titleInput = () => screen.getByLabelText('Card title') as HTMLInputElement
  const type = (value: string) => fireEvent.change(titleInput(), { target: { value } })
  const hide = () => act(() => { window.dispatchEvent(new Event('pagehide')) })
  const titles = () => mockUpdateCard.mock.calls.map((c) => c[2])
  beforeEach(() => {
    mockUpdateCard.mockReset()
    mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Partial<Card>) => Promise.resolve(makeCard({ version: 2, ...patch })))
  })

  it('closing saves the typed title once, to its own card', async () => {
    const { rerender, unmount } = render(<CardDetail key={1} {...defaultProps()} />)
    type('  Typed  ')
    rerender(<CardDetail key={2} {...defaultProps()} card={makeCard({ id: 2, title: 'Other card' })} />)
    expect(mockUpdateCard.mock.calls).toEqual([[expect.anything(), 1, { title: 'Typed' }]])
    unmount()
    await act(async () => {})
    expect(mockUpdateCard).toHaveBeenCalledTimes(1)
  })

  it('an untouched stored title with outer spaces is not sent on hide or close', async () => {
    const { unmount } = render(<CardDetail {...defaultProps()} card={makeCard({ title: 'Imported ' })} />)
    hide()
    unmount()
    await act(async () => {})
    expect(mockUpdateCard).not.toHaveBeenCalled()
  })

  it('hiding the page saves it once; a second event, a blur and the close send nothing more', async () => {
    let resolve!: (c: Card) => void
    mockUpdateCard.mockReturnValue(new Promise((r) => { resolve = r }))
    const { unmount } = render(<CardDetail {...defaultProps()} />)
    type('Typed')
    act(() => { window.dispatchEvent(new Event('pagehide')); window.dispatchEvent(new Event('pagehide')) })
    fireEvent.blur(titleInput())
    expect(titles()).toEqual([{ title: 'Typed' }])
    await act(async () => { resolve(makeCard({ version: 2, title: 'Typed' })) })
    hide()
    unmount()
    expect(mockUpdateCard).toHaveBeenCalledTimes(1)
  })

  it('a blur and the close in one update save it once', async () => {
    const { unmount } = render(<CardDetail {...defaultProps()} />)
    type('Typed')
    act(() => { fireEvent.blur(titleInput()); unmount() })
    expect(titles()).toEqual([{ title: 'Typed' }])
  })

  it('a title a blur sent and the server refused is not sent again on close', async () => {
    mockUpdateCard.mockRejectedValue(new Error('offline'))
    const { unmount } = render(<CardDetail {...defaultProps()} />)
    type('Typed')
    await act(async () => { fireEvent.blur(titleInput()) })
    expect(titleInput()).toHaveValue('Typed')
    unmount()
    expect(mockUpdateCard).toHaveBeenCalledTimes(1)
  })

  it('a saved title typed again after a rename elsewhere is saved on close', async () => {
    const props = defaultProps()
    const { rerender, unmount } = render(<CardDetail {...props} />)
    type('Typed')
    await act(async () => { fireEvent.blur(titleInput()) })
    rerender(<CardDetail {...props} card={makeCard({ version: 2, title: 'Typed' })} />)
    rerender(<CardDetail {...props} card={makeCard({ version: 3, title: 'Theirs' })} />)
    expect(titleInput()).toHaveValue('Theirs')
    type('Typed')
    unmount()
    expect(titles()).toEqual([{ title: 'Typed' }, { title: 'Typed' }])
  })

  it('saves nothing untouched, emptied, held against a rename elsewhere, or read-only', () => {
    const props = defaultProps()
    const first = render(<CardDetail {...props} />)
    hide()
    type('   ')
    hide()
    first.unmount()
    const second = render(<CardDetail {...props} />)
    type('Mine')
    second.rerender(<CardDetail {...props} card={makeCard({ version: props.card.version + 1, title: 'Theirs' })} />)
    expect(screen.getByText(/Changed elsewhere to "Theirs"/)).toBeInTheDocument()
    hide()
    second.unmount()
    const third = render(<CardDetail {...props} />)
    type('Mine')
    third.rerender(<CardDetail {...props} board={makeBoard({ current_user_role: 'viewer' })} />)
    expect(titleInput()).toHaveAttribute('readonly')
    hide()
    third.unmount()
    expect(mockUpdateCard).not.toHaveBeenCalled()
  })

  it('two custom fields flushed together do not undo each other, and a refused one does not take the other with it', async () => {
    const def = (id: number, name: string, field_type: 'text' | 'url') => ({
      id, uid: `cfuid00${id}`, name, field_type, choices: [], position: id, show_on_card: false, is_required: false,
      help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '',
    })
    const props = defaultProps()
    props.board = makeBoard({ custom_field_definitions: [def(6, 'Notes', 'text'), def(7, 'Link', 'url')] })
    props.card = makeCard({ custom_field_values: [{ field_definition: 6, value: 'old' }, { field_definition: 7, value: 'https://old.example' }] })
    const { unmount } = render(<CardDetail {...props} />)
    // As the server does: one bad value refuses the whole PATCH, and a field it does not name is left alone.
    const stored = new Map([[6, 'old'], [7, 'https://old.example']])
    mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Partial<Card>) => {
      const sent = patch.custom_field_values!
      if (sent.some((v) => v.value === 'https://refused.example')) return Promise.reject(new Error('400'))
      for (const v of sent) stored.set(v.field_definition, v.value)
      return Promise.resolve(makeCard({ version: 2, custom_field_values: [...stored].map(([field_definition, value]) => ({ field_definition, value })) }))
    })
    fireEvent.change(screen.getByLabelText('Link'), { target: { value: 'https://refused.example' } })
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'hello' } })
    await act(async () => { unmount() })
    expect(mockUpdateCard).toHaveBeenCalledTimes(2)
    expect(Object.fromEntries(stored)).toEqual({ 6: 'hello', 7: 'https://old.example' })
    // Each names only its own field, so neither can write back the other's old value, in whatever order they land.
    expect(mockUpdateCard.mock.calls.map((c) => c[2].custom_field_values.map((v: { field_definition: number }) => v.field_definition)).sort()).toEqual([[6], [7]])
  })
})

describe('CardDetail — a refused save undoes only what it sent (#3361)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) => Promise.resolve({ ...makeCard(), ...patch }))
  })
  const titleInput = () => screen.getByLabelText('Card title') as HTMLInputElement
  const priority = (name: string) => screen.getByRole('button', { name })
  /** Holds the next PATCH open until the test settles it. */
  const holdSave = () => {
    let settle!: { resolve: (c: Card) => void; reject: (e: Error) => void }
    mockUpdateCard.mockImplementationOnce(() => new Promise<Card>((resolve, reject) => { settle = { resolve, reject } }))
    return {
      refuse: () => act(async () => { settle.reject(new Error('refused')) }),
      land: (c: Card) => act(async () => { settle.resolve(c) }),
    }
  }

  it('keeps a title a teammate changed meanwhile, and a focus and blur does not write the old one back', async () => {
    const save = holdSave()
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    fireEvent.click(priority('Urgent'))
    rerender(<CardDetail {...props} card={makeCard({ version: 2, title: 'Theirs' })} />)
    await save.refuse()
    expect(titleInput().value).toBe('Theirs')
    expect(priority('Urgent')).toHaveAttribute('aria-pressed', 'false')
    titleInput().focus()
    fireEvent.blur(titleInput())
    expect(mockUpdateCard).toHaveBeenCalledTimes(1)
  })

  it('keeps a description a teammate changed meanwhile', async () => {
    const save = holdSave()
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    fireEvent.click(priority('Urgent'))
    rerender(<CardDetail {...props} card={makeCard({ version: 2, description: 'Their text' })} />)
    await save.refuse()
    expect((screen.getByTestId('rich-text-editor') as HTMLTextAreaElement).defaultValue).toBe('Their text')
    expect(priority('Urgent')).toHaveAttribute('aria-pressed', 'false')
  })

  it('takes the live value when the refused field itself changed meanwhile', async () => {
    const save = holdSave()
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} card={makeCard({ priority: 'medium' })} />)
    fireEvent.click(priority('Urgent'))
    rerender(<CardDetail {...props} card={makeCard({ version: 2, priority: 'low' })} />)
    await save.refuse()
    expect(priority('Low')).toHaveAttribute('aria-pressed', 'true')
  })

  it('catches up on labels and weight a teammate changed while the refused save was pending', async () => {
    const save = holdSave()
    const theirs = { id: 71, name: 'Theirs', color: '#112233' } as Label
    const board = makeBoard({ labels: [theirs] })
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} board={board} card={makeCard({ labels: [] })} />)
    fireEvent.click(priority('Urgent'))
    rerender(<CardDetail {...props} board={board} card={makeCard({ version: 2, labels: [theirs], weight: 7 })} />)
    await save.refuse()
    mockUpdateCard.mockResolvedValue(makeCard({ version: 3, labels: [] }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Theirs' }).at(-1)!)
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(2))
    expect(mockUpdateCard).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { label_ids: [] })
  })

  it('a refused label toggle keeps a teammate title too', async () => {
    const save = holdSave()
    const label = { id: 71, name: 'Ours', color: '#112233' } as Label
    const board = makeBoard({ labels: [label] })
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} board={board} card={makeCard({ labels: [] })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ours' }))
    rerender(<CardDetail {...props} board={board} card={makeCard({ version: 2, title: 'Theirs', labels: [] })} />)
    await save.refuse()
    expect(titleInput().value).toBe('Theirs')
  })

  it('a refused title stays in its field and still says theirs would be replaced', async () => {
    const save = holdSave()
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    titleInput().focus()
    fireEvent.change(titleInput(), { target: { value: 'Mine' } })
    rerender(<CardDetail {...props} card={makeCard({ version: 2, title: 'Theirs' })} />)
    fireEvent.blur(titleInput())
    await save.refuse()
    expect(titleInput().value).toBe('Mine')
    expect(screen.getByText(/Changed elsewhere to "Theirs"/)).toBeInTheDocument()
  })

  it('a title typed while another field is saving survives that save and is saved on blur', async () => {
    const save = holdSave()
    render(<CardDetail {...defaultProps()} />)
    fireEvent.click(priority('Urgent'))
    fireEvent.change(titleInput(), { target: { value: 'Mine' } })
    await save.land(makeCard({ version: 2, priority: 'urgent' }))
    expect(titleInput().value).toBe('Mine')
    fireEvent.blur(titleInput())
    await waitFor(() => expect(mockUpdateCard).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { title: 'Mine' }))
  })

  it('a title typed further while its own save is pending survives, and a trimmed one takes the saved text', async () => {
    const first = holdSave()
    render(<CardDetail {...defaultProps()} />)
    fireEvent.change(titleInput(), { target: { value: 'One ' } })
    fireEvent.blur(titleInput())
    fireEvent.change(titleInput(), { target: { value: 'One two ' } })
    await first.land(makeCard({ version: 2, title: 'One' }))
    expect(titleInput().value).toBe('One two ')
    const second = holdSave()
    fireEvent.blur(titleInput())
    await second.land(makeCard({ version: 3, title: 'One two' }))
    expect(titleInput().value).toBe('One two')
  })
})

describe('CardDetail — the title conflict ends when theirs is taken (#3361)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) => Promise.resolve({ ...makeCard(), ...patch }))
  })
  const titleInput = () => screen.getByLabelText('Card title') as HTMLInputElement
  const conflict = () => {
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} />)
    titleInput().focus()
    fireEvent.change(titleInput(), { target: { value: 'Mine' } })
    rerender(<CardDetail {...props} card={makeCard({ version: 2, title: 'Theirs' })} />)
    return props
  }

  it.each([
    ['"Use theirs"', () => fireEvent.click(screen.getByRole('button', { name: 'Use theirs' }))],
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
  ])('typing again after %s shows no notice', (_name, take) => {
    conflict()
    take()
    expect(titleInput().value).toBe('Theirs')
    fireEvent.change(titleInput(), { target: { value: 'Theirs, edited' } })
    expect(screen.queryByText(/Changed elsewhere to/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Use theirs' })).not.toBeInTheDocument()
  })

  it('Escape on "Use theirs" takes theirs and leaves the card open', () => {
    const props = conflict()
    act(() => screen.getByRole('button', { name: 'Use theirs' }).focus())
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(props.onClose).not.toHaveBeenCalled()
    expect(titleInput().value).toBe('Theirs')
    expect(mockUpdateCard).not.toHaveBeenCalled()
  })
})

describe('CardDetail — planned state follows the live card (#3361)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) => Promise.resolve({ ...makeCard(), ...patch }))
  })
  const planned = { due_date: '2026-03-01', planned: true, needed_at_column: 34, needed_at_column_name: 'Won', planned_released_at: null }

  it('follows a new Needed column and a release that do not bump the version', () => {
    const props = defaultProps()
    const { rerender } = render(<CardDetail {...props} card={makeCard(planned)} />)
    expect(screen.getByTestId('due-planned-help')).toHaveTextContent('the parent reaches Won')
    rerender(<CardDetail {...props} card={makeCard({ ...planned, needed_at_column: 35, needed_at_column_name: 'Live' })} />)
    expect(screen.getByTestId('due-planned-help')).toHaveTextContent('the parent reaches Live')
    rerender(<CardDetail {...props} card={makeCard({ ...planned, planned: false, needed_at_column: null, needed_at_column_name: null, planned_released_at: '2026-02-01T00:00:00Z' })} />)
    expect(screen.queryByTestId('due-planned-help')).not.toBeInTheDocument()
  })

  it('keeps the planned state through a save, whose response does not carry it', async () => {
    mockUpdateCard.mockResolvedValueOnce(makeCard({ version: 2, due_date: '2026-03-01', priority: 'urgent' }))
    const props = defaultProps()
    render(<CardDetail {...props} card={makeCard(planned)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Urgent' }))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalled())
    expect(screen.getByTestId('due-planned-help')).toHaveTextContent('the parent reaches Won')
  })
})

describe('CardDetail — due date changed elsewhere while a draft is held (#3465)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateCard.mockImplementation((_b: number, _c: number, patch: Record<string, unknown>) => Promise.resolve(makeCard({ version: 3, ...patch })))
  })
  const input = () => screen.getByLabelText('Due date', { selector: 'input' }) as HTMLInputElement
  const theirs = () => screen.queryByRole('button', { name: 'Use theirs' })
  const notice = () => screen.queryByText(/elsewhere.*Saving replaces it\./)
  /** A focused draft of 2030-01-02 over `saved`, then another session sets `remote`. */
  const conflict = (remote: string | null = '2030-03-03', saved = '2030-06-15') => {
    const props = { ...defaultProps(), card: makeCard({ due_date: saved }) }
    const view = render(<CardDetail {...props} />)
    act(() => input().focus())
    fireEvent.change(input(), { target: { value: '2030-01-02' } })
    const send = (due_date: string | null, version: number) => view.rerender(<CardDetail {...props} card={makeCard({ version, due_date })} />)
    send(remote, props.card.version + 1)
    return { ...view, props, send }
  }
  const sentMine = () => {
    expect(mockUpdateCard).toHaveBeenCalledTimes(1)
    expect(mockUpdateCard).toHaveBeenCalledWith(expect.anything(), expect.anything(), { due_date: '2030-01-02' })
  }

  it('keeps the draft and names their date', () => {
    conflict()
    expect(input()).toHaveValue('2030-01-02')
    expect(notice()).toHaveTextContent('Changed elsewhere to "03/03/2030". Saving replaces it.')
    expect(mockUpdateCard).not.toHaveBeenCalled()
  })

  it('says their date was cleared', () => {
    conflict(null)
    expect(input()).toHaveValue('2030-01-02')
    expect(notice()).toHaveTextContent('Cleared elsewhere. Saving replaces it.')
  })

  it('takes theirs on a pointer press of "Use theirs", saving nothing', () => {
    const { unmount } = conflict()
    expect(fireEvent.mouseDown(theirs()!)).toBe(false)
    fireEvent.click(theirs()!)
    expect(input()).toHaveValue('2030-03-03')
    expect(input()).toHaveFocus()
    expect(notice()).not.toBeInTheDocument()
    act(() => input().blur())
    unmount()
    expect(mockUpdateCard).not.toHaveBeenCalled()
  })

  it('saves the draft on Enter', () => {
    conflict()
    fireEvent.keyDown(input(), { key: 'Enter' })
    sentMine()
    expect(notice()).not.toBeInTheDocument()
  })

  it('saves the draft on leaving the field', () => {
    conflict()
    act(() => input().blur())
    sentMine()
  })

  it('does not save while focus is on Use theirs or Clear, and saves on leaving them', () => {
    conflict()
    act(() => theirs()!.focus())
    act(() => input().focus())
    act(() => screen.getByRole('button', { name: 'Clear due date' }).focus())
    act(() => theirs()!.focus())
    expect(mockUpdateCard).not.toHaveBeenCalled()
    act(() => theirs()!.blur())
    sentMine()
  })

  it('Escape on "Use theirs" takes theirs and keeps the card open', () => {
    const { props } = conflict()
    act(() => theirs()!.focus())
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(input()).toHaveValue('2030-03-03')
    expect(notice()).not.toBeInTheDocument()
    expect(props.onClose).not.toHaveBeenCalled()
    expect(mockUpdateCard).not.toHaveBeenCalled()
  })

  it('the unmount and page-hide saves skip it', () => {
    const { unmount } = conflict()
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    unmount()
    expect(mockUpdateCard).not.toHaveBeenCalled()
  })

  it('their date matching the draft ends the notice', () => {
    const { send } = conflict()
    send('2030-01-02', 3)
    expect(notice()).not.toBeInTheDocument()
    expect(theirs()).not.toBeInTheDocument()
  })

  it('drops a draft that only repeats the old date', () => {
    const props = { ...defaultProps(), card: makeCard({ due_date: '2030-06-15' }) }
    const { rerender } = render(<CardDetail {...props} />)
    act(() => input().focus())
    fireEvent.change(input(), { target: { value: '2030-01-02' } })
    fireEvent.change(input(), { target: { value: '2030-06-15' } })
    rerender(<CardDetail {...props} card={makeCard({ version: 2, due_date: '2030-03-03' })} />)
    expect(input()).toHaveValue('2030-03-03')
    expect(notice()).not.toBeInTheDocument()
    act(() => input().blur())
    expect(mockUpdateCard).not.toHaveBeenCalled()
  })
})

// #3492: the line under the checklist that points to the child cards switch.
describe('CardDetail — child cards pointer (#3492)', () => {
  const items = [{ id: 1, text: 'Draft', is_checked: false, position: 0, created_by: fakeUser, assignee: null, due_date: null, created_at: '' }]
  const pointer = (isAdmin = true) => ({ isAdmin, onSetUp: vi.fn(), onDismiss: vi.fn() })
  const line = () => screen.queryByTestId('child-cards-pointer')
  const mount = async (props: Partial<React.ComponentProps<typeof CardDetail>>, list: unknown[] = items) => {
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue(list)
    render(<CardDetail {...defaultProps()} {...props} />)
    await waitForSheetLoaded()
  }

  beforeEach(() => vi.clearAllMocks())

  it('gives an admin a link to the switch', async () => {
    const p = pointer()
    await mount({ childCardsPointer: p })
    expect(line()).toHaveTextContent('Need part of this tracked on another board? Set up child cards')
    fireEvent.click(screen.getByRole('button', { name: 'Set up child cards' }))
    expect(p.onSetUp).toHaveBeenCalledTimes(1)
    expect(p.onDismiss).not.toHaveBeenCalled()
  })

  it('tells a member who can turn it on, with no control for the switch', async () => {
    await mount({ childCardsPointer: pointer(false) })
    expect(line()).toHaveTextContent('Need part of this tracked on another board? A board admin can turn on child cards.')
    expect(within(line()!).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Dismiss child cards tip'])
    expect(within(line()!).queryByRole('link')).toBeNull()
  })

  it('dismisses and returns focus to the checklist heading', async () => {
    const p = pointer()
    await mount({ childCardsPointer: p })
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss child cards tip' }))
    expect(p.onDismiss).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: /^Checklist/, expanded: true })).toHaveFocus()
  })

  it.each([
    ['the prop is absent', {}, items],
    ['the checklist is empty', { childCardsPointer: pointer() }, []],
    ['the card has a parent', { childCardsPointer: pointer(), card: makeCard({ parent: { id: 9, hidden: true } as unknown as Card['parent'] }) }, items],
    ['the card has leftover children', { childCardsPointer: pointer(), card: makeCard({ children_rollup: { total: 1 } as unknown as Card['children_rollup'] }) }, items],
    ['the card is archived', { childCardsPointer: pointer(), card: makeCard({ archived_at: '2026-01-01T00:00:00Z' }) }, items],
    ['child cards are on', { childCardsPointer: pointer(), board: makeBoard({ cards_can_have_children: true }) }, items],
  ])('stays hidden when %s', async (_why, props, list) => {
    await mount(props as Partial<React.ComponentProps<typeof CardDetail>>, list as unknown[])
    await revealChecklist()
    expect(line()).toBeNull()
  })

  it('goes with a collapsed checklist', async () => {
    await mount({ childCardsPointer: pointer() })
    fireEvent.click(screen.getByRole('button', { name: /^Checklist/, expanded: true }))
    expect(line()).toBeNull()
  })
})

// #3471: a Move pick whose column, sub-column or swimlane is removed while the popover is open, as in CardSummary.
describe('CardDetail stale Move pick (#3471)', () => {
  const base = makeBoard()
  const col = (id: number, name: string, position: number, sub_columns: object[] = []) =>
    ({ ...base.columns[0], id, uid: `coluid0000${id}`, name, position, sub_columns }) as BoardFull['columns'][number]
  const subs = [{ id: 31, position: 0, name: 'Doing' }, { id: 32, position: 1, name: 'Ready' }, { id: 33, position: 2, name: 'Review' }]
  const disc = (gone?: number) => col(13, 'Disc', 3, subs.filter((s) => s.id !== gone))
  const lanes = [base.swimlanes[0], { ...base.swimlanes[0], id: 21, uid: 'laneuid00002', name: 'Customer B', position: 1 }]
  const columns = [col(10, 'To Do', 0), col(11, 'In Progress', 1), disc()]
  const full = makeBoard({ columns, swimlanes: lanes })

  async function open(over: Partial<React.ComponentProps<typeof CardDetail>> = {}, board = full) {
    const props = { ...defaultProps(), onMoveCard: vi.fn().mockResolvedValue({ ok: true }), ...over }
    const view = render(<CardDetail {...props} board={board} />)
    await userEvent.click(screen.getByRole('button', { name: /^Move card: in / }))
    const popover = view.container.querySelector<HTMLElement>('[data-move-popover]')!
    const [lane, column] = within(popover).getAllByRole('combobox')
    const swap = (next: Partial<BoardFull>) => view.rerender(<CardDetail {...props} board={{ ...board, ...next }} />)
    return { props, popover, lane, column, swap, move: screen.getByRole('button', { name: 'Move' }) }
  }

  it('falls back to the current column when the picked one is removed, and moves nothing', async () => {
    const { props, column, swap, move } = await open()
    pickOption(column, 'In Progress')
    expect(move).toBeEnabled()
    swap({ columns: [columns[0], columns[2]] })
    expect(column).toHaveTextContent('To Do')
    expect(move).toBeDisabled()
    await userEvent.click(move)
    expect(props.onMoveCard).not.toHaveBeenCalled()
  })

  it('falls back to the current swimlane when the picked one is removed', async () => {
    const { props, lane, column, swap, move } = await open()
    pickOption(lane, 'Customer B')
    expect(move).toBeEnabled()
    act(() => move.focus())
    swap({ swimlanes: [lanes[0]] })
    // Move is disabled on the card's own place, so it cannot keep the focus.
    expect(document.activeElement).toBe(column)
    expect(lane).toHaveTextContent('Customer A')
    expect(move).toBeDisabled()
    await userEvent.click(move)
    expect(props.onMoveCard).not.toHaveBeenCalled()
  })

  // A teammate moves the card while our move is in flight, after the pick was removed: the reset target follows
  // the card, so the refused move never leaves Move offering to undo theirs.
  async function moveThenTeammate(how: string, late: BoardFull['columns'][number]) {
    let answer!: (r: { ok: false; error: unknown }) => void
    const onMoveCard = vi.fn(() => new Promise<{ ok: false; error: unknown }>((r) => { answer = r }))
    const props = { ...defaultProps(), onMoveCard: onMoveCard as never }
    const before = { ...full, columns: [...columns, late] }
    const view = render(<CardDetail {...props} board={before} />)
    await userEvent.click(screen.getByRole('button', { name: /^Move card: in / }))
    const column = within(view.container.querySelector<HTMLElement>('[data-move-popover]')!).getAllByRole('combobox')[1]
    pickOption(column, 'In Progress')
    const move = screen.getByRole('button', { name: 'Move' })
    await userEvent.click(move)
    const gone = { ...before, columns: [columns[0], columns[2], late] }
    if (how === 'separate') view.rerender(<CardDetail {...props} board={gone} />)
    const moved = { ...props.card, version: props.card.version + 1, column: late.id }
    view.rerender(<CardDetail {...props} card={moved} board={gone} />)
    await act(async () => { answer({ ok: false, error: new Error('gone') }) })
    return { onMoveCard, column, move }
  }

  it.each([
    ['separate', col(14, 'Late', 4), 'Late'],
    ['together', col(14, 'Late', 4), 'Late'],
    ['separate', col(14, 'Late', 4, [{ id: 41, position: 0, name: 'Doing' }, { id: 42, position: 1, name: 'Ready' }]), 'Late: Doing'],
    ['together', col(14, 'Late', 4, [{ id: 41, position: 0, name: 'Doing' }, { id: 42, position: 1, name: 'Ready' }]), 'Late: Doing'],
  ])('a reset target follows a remote move made while ours is in flight (%s, %#)', async (how, late, label) => {
    const { onMoveCard, column, move } = await moveThenTeammate(how, late)
    expect(column).toHaveTextContent(label)
    expect(move).toBeDisabled()
    await userEvent.click(move)
    expect(onMoveCard).toHaveBeenCalledTimes(1)
  })

  it('a reset swimlane follows a remote move made while ours is in flight', async () => {
    let answer!: (r: { ok: false; error: unknown }) => void
    const onMoveCard = vi.fn(() => new Promise<{ ok: false; error: unknown }>((r) => { answer = r }))
    const props = { ...defaultProps(), onMoveCard: onMoveCard as never }
    const three = [...lanes, { ...lanes[1], id: 22, uid: 'laneuid00003', name: 'Customer C', position: 2 }]
    const view = render(<CardDetail {...props} board={{ ...full, swimlanes: three }} />)
    await userEvent.click(screen.getByRole('button', { name: /^Move card: in / }))
    const lane = within(view.container.querySelector<HTMLElement>('[data-move-popover]')!).getAllByRole('combobox')[0]
    pickOption(lane, 'Customer B')
    const move = screen.getByRole('button', { name: 'Move' })
    await userEvent.click(move)
    const gone = { ...full, swimlanes: [three[0], three[2]] }
    view.rerender(<CardDetail {...props} board={gone} />)
    view.rerender(<CardDetail {...props} card={{ ...props.card, version: props.card.version + 1, swimlane: 22 }} board={gone} />)
    await act(async () => { answer({ ok: false, error: new Error('gone') }) })
    expect(lane).toHaveTextContent('Customer C')
    expect(move).toBeDisabled()
    await userEvent.click(move)
    expect(onMoveCard).toHaveBeenCalledTimes(1)
  })

  it('keeps the picked sub-column when an earlier one is removed', async () => {
    const { props, column, swap, move } = await open()
    pickOption(column, 'Disc: Ready')
    swap({ columns: [columns[0], columns[1], disc(31)] })
    expect(column).toHaveTextContent('Disc: Ready')
    await userEvent.click(move)
    expect(props.onMoveCard).toHaveBeenCalledWith(1, 13, 20, 9999, 0)
  })

  it('offers an optional reason for a move back a sub-column and sends it (#1102)', async () => {
    const onMoveCard = vi.fn().mockResolvedValue({ ok: true })
    const base = defaultProps()
    const props = { ...base, onMoveCard: onMoveCard as never, card: { ...base.card, column: 13, gates_passed: 1 } }
    render(<CardDetail {...props} board={full} />)
    await userEvent.click(screen.getByRole('button', { name: /^Move card: in / }))
    const column = within(document.querySelector<HTMLElement>('[data-move-popover]')!).getAllByRole('combobox')[1]
    expect(screen.queryByLabelText('Reason (optional)')).toBeNull()
    pickOption(column, 'Disc: Doing')
    await userEvent.type(screen.getByLabelText('Reason (optional)'), 'Scope changed ')
    // Another lane too: that is a movement, whose history entry could not show the reason.
    const lane = within(document.querySelector<HTMLElement>('[data-move-popover]')!).getAllByRole('combobox')[0]
    const own = lane.textContent!
    pickOption(lane, 'Customer B')
    expect(screen.queryByLabelText('Reason (optional)')).toBeNull()
    pickOption(lane, own)
    await userEvent.click(screen.getByRole('button', { name: 'Move' }))
    expect(onMoveCard).toHaveBeenCalledWith(1, 13, 20, 9999, 0, 'Scope changed')
  })

  it('falls back when the picked sub-column is removed', async () => {
    const { props, column, swap, move } = await open()
    pickOption(column, 'Disc: Ready')
    swap({ columns: [columns[0], columns[1], disc(32)] })
    expect(column).toHaveTextContent('To Do')
    expect(move).toBeDisabled()
    await userEvent.click(move)
    expect(props.onMoveCard).not.toHaveBeenCalled()
  })

  it('drops the refusal, its override and the open reason box with the removed target', async () => {
    const me = { id: 7, username: 'ada', display_name: 'Ada', avatar_url: '' }
    const error = Object.assign(new Error('conflict'), {
      isAxiosError: true, response: { status: 409, data: { code: 'wip_limit_exceeded', column_name: 'In Progress', current_count: 3, wip_limit: 3 } },
    })
    const onForceMoveCard = vi.fn()
    const { popover, column, swap, move } = await open(
      { card: makeCard({ assignee: me, assigned_by: 9 }), currentUser: me as never, onForceMoveCard, onMoveCard: vi.fn().mockResolvedValue({ ok: false, error }) },
      { ...full, current_user_role: 'member', allow_assignee_override: true },
    )
    pickOption(column, 'In Progress')
    await userEvent.click(move)
    await userEvent.click(await screen.findByRole('button', { name: 'Move anyway (assignee override)' }))
    act(() => within(popover).getByRole('textbox').focus())
    swap({ columns: [columns[0], columns[2]] })
    expect(document.activeElement).toBe(column)
    expect(screen.queryByRole('button', { name: /anyway/i })).toBeNull()
    expect(within(popover).queryByRole('textbox')).toBeNull()
    expect(filledAlerts(popover)).toHaveLength(0)
    expect(onForceMoveCard).not.toHaveBeenCalled()
  })

  it.each(['move', 'forced move'])('a refused %s that answers after its target was removed is told, with no override', async (which) => {
    const error = Object.assign(new Error('conflict'), {
      isAxiosError: true, response: { status: 409, data: { code: 'wip_limit_exceeded', column_name: 'In Progress', current_count: 3, wip_limit: 3 } },
    })
    let answer!: (r: { ok: false; error: unknown }) => void
    const late = vi.fn(() => new Promise<{ ok: false; error: unknown }>((r) => { answer = r }))
    const now = vi.fn().mockResolvedValue({ ok: false, error })
    const forced = which === 'forced move'
    const { popover, column, swap, move } = await open(
      { onMoveCard: (forced ? now : late) as never, onForceMoveCard: late as never },
      { ...full, current_user_role: 'admin' },
    )
    pickOption(column, 'In Progress')
    await userEvent.click(move)
    if (forced) await userEvent.click(await screen.findByRole('button', { name: /anyway/i }))
    expect(late).toHaveBeenCalledTimes(1)
    swap({ current_user_role: 'admin', columns: [columns[0], columns[2]] })
    await act(async () => { answer({ ok: false, error }) })
    expect(screen.queryByRole('button', { name: /anyway/i })).toBeNull()
    expect(filledAlert(popover)).toHaveTextContent('Card could not be moved — "In Progress" has reached its limit.')
    expect(column).toHaveTextContent('To Do')
    expect(column).toHaveFocus()
  })
})

// #3528: an action still in flight when the card closes has no inline place left to report a refusal.
describe('CardDetail — a card action that fails after the card closed (#3528)', () => {
  const api = () => import('../api/cards')
  const deferred = () => {
    let reject!: (e: unknown) => void
    const promise = new Promise<never>((_res, rej) => { reject = rej })
    return { promise, reject }
  }
  const refused = { isAxiosError: true, response: { status: 500 } }
  const reason = 'Something went wrong on the server. Please try again.'
  const sheet = (props: Partial<React.ComponentProps<typeof CardDetail>> = {}) => {
    const all = { ...defaultProps(), currentUser: fakeUser, ...props }
    return <ToastProvider><CardDetail key={all.card.id} {...all} /></ToastProvider>
  }
  const open = (props: Partial<React.ComponentProps<typeof CardDetail>> = {}) => render(sheet(props))
  const closed = <ToastProvider><div /></ToastProvider>
  const expectToast = (title: string) => {
    expect(screen.getByText(`${title} on “Test Card”`)).toBeInTheDocument()
  }

  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    rememberCardDetailTab('details')
  })

  const postComment = async (d: ReturnType<typeof deferred>) => {
    vi.mocked((await api()).addCardComment).mockImplementationOnce(() => d.promise)
    rememberCardDetailTab('comments')
    const view = open()
    fireEvent.change(screen.getByTestId('mention-textarea'), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
    return view
  }

  it('comment post: a toast, and the draft is back when the card is reopened', async () => {
    const d = deferred()
    const view = await postComment(d)
    view.rerender(closed)
    await act(async () => { d.reject(refused) })
    expect(screen.getByTitle(`Comment not posted on “Test Card” — ${reason}`)).toBeInTheDocument()
    view.rerender(sheet())
    expect(screen.getByTestId('mention-textarea')).toHaveValue('hello')
  })

  it('comment post: a newer draft started on the reopened card is not overwritten', async () => {
    const d = deferred()
    const view = await postComment(d)
    view.rerender(closed)
    view.rerender(sheet())
    fireEvent.change(screen.getByTestId('mention-textarea'), { target: { value: 'newer' } })
    view.rerender(closed)
    await act(async () => { d.reject(refused) })
    view.rerender(sheet())
    expect(screen.getByTestId('mention-textarea')).toHaveValue('newer')
  })

  it('comment post: switching to another card names the first one and shows nothing inside the second', async () => {
    const d = deferred()
    const view = await postComment(d)
    view.rerender(sheet({ card: makeCard({ id: 2, title: 'Other Card' }) }))
    await act(async () => { d.reject(refused) })
    expectToast('Comment not posted')
    expect(screen.queryByText('Could not post comment.')).not.toBeInTheDocument()
    expect(screen.queryByTestId('card-field-save-error')).not.toBeInTheDocument()
  })

  it('comment post: an open card keeps its inline line and raises no toast', async () => {
    const d = deferred()
    await postComment(d)
    await act(async () => { d.reject(refused) })
    expect(screen.getByText('Could not post comment.')).toBeInTheDocument()
    expect(screen.queryByText(/Comment not posted/)).not.toBeInTheDocument()
  })

  const saveCommentEdit = async (d: ReturnType<typeof deferred>) => {
    const { getCardComments, editComment } = await api()
    const comment = { id: 1, author: fakeUser, body: 'Helo', created_at: new Date().toISOString(), updated_at: '', imported_from_username: null, edited_at: null }
    vi.mocked(getCardComments).mockResolvedValueOnce([comment] as never)
    vi.mocked(editComment).mockImplementationOnce(() => d.promise)
    rememberCardDetailTab('comments')
    const view = open()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit comment' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    return view
  }

  it('comment edit: a toast once the card is closed', async () => {
    const d = deferred()
    const view = await saveCommentEdit(d)
    view.rerender(closed)
    await act(async () => { d.reject(refused) })
    expectToast('Comment edit not saved')
  })

  it('comment edit: an open card keeps only the form line', async () => {
    const d = deferred()
    await saveCommentEdit(d)
    await act(async () => { d.reject(refused) })
    expect(screen.getByText("Couldn't save your edit. Please try again.")).toBeInTheDocument()
    expect(screen.queryByText(/Comment edit not saved/)).not.toBeInTheDocument()
  })

  const startCommentDelete = async (d: ReturnType<typeof deferred>, props: Partial<React.ComponentProps<typeof CardDetail>> = {}) => {
    const { getCardComments, deleteComment } = await api()
    const comment = { id: 1, author: fakeUser, body: 'Helo', created_at: new Date().toISOString(), updated_at: '', imported_from_username: null, edited_at: null }
    vi.mocked(getCardComments).mockResolvedValueOnce([comment] as never)
    vi.mocked(deleteComment).mockImplementationOnce(() => d.promise)
    rememberCardDetailTab('comments')
    const view = open(props)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete comment' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    return view
  }

  it('comment delete: a toast once the card is closed', async () => {
    const d = deferred()
    const view = await startCommentDelete(d)
    view.rerender(closed)
    await act(async () => { d.reject(refused) })
    expectToast('Comment not deleted')
  })

  it('comment delete: an open card keeps only the inline line', async () => {
    const d = deferred()
    await startCommentDelete(d)
    await act(async () => { d.reject(refused) })
    expect(screen.getByText('Failed to delete comment. Please try again.')).toBeInTheDocument()
    expect(screen.queryByText(/Comment not deleted/)).not.toBeInTheDocument()
  })

  const related = { id: 900, direction: 'blocked_by', card: { id: 42, uid: 'u42', title: 'Provision cluster', column: 10, archived: false } }
  const startRelation = async (kind: 'add' | 'remove', d: ReturnType<typeof deferred>) => {
    const { getCardRelations, addCardRelation, deleteCardRelation, searchCards } = await api()
    // One relation already, so the Connected section is shown for both.
    vi.mocked(getCardRelations).mockResolvedValueOnce([related] as never)
    if (kind === 'remove') {
      vi.mocked(deleteCardRelation).mockImplementationOnce(() => d.promise)
    } else {
      vi.mocked(searchCards).mockResolvedValue([makeCard({ id: 43, title: 'Rotate keys' })])
      vi.mocked(addCardRelation).mockImplementationOnce(() => d.promise)
    }
    const user = userEvent.setup()
    const view = open({ card: makeCard({ blocker_count: 1 }) })
    if (kind === 'remove') await user.click(await screen.findByRole('button', { name: 'Remove relation to Provision cluster' }))
    else {
      await waitForSheetLoaded()
      await user.click(await screen.findByRole('button', { name: '+ Add relation' }))
      await user.type(screen.getAllByRole('combobox').find((el) => el.tagName === 'INPUT')!, 'Prov')
      await user.click(await screen.findByRole('option', { name: /Rotate keys/ }))
    }
    return view
  }

  it.each([['add', 'Relation not added'], ['remove', 'Relation not removed']] as const)('relation %s: a toast once the card is closed', async (kind, title) => {
    const d = deferred()
    const view = await startRelation(kind, d)
    view.rerender(closed)
    await act(async () => { d.reject(refused) })
    expectToast(title)
  })

  it('relation remove: an open card keeps only the inline line, and the header says so from another tab', async () => {
    const d = deferred()
    await startRelation('remove', d)
    await act(async () => { d.reject(refused) })
    expect(screen.getByText('Could not remove the relation. Try again.')).toBeInTheDocument()
    expect(screen.queryByText(/Relation not removed/)).not.toBeInTheDocument()
  })

  it('relation remove: refused after a tab switch is in the card header', async () => {
    const d = deferred()
    await startRelation('remove', d)
    fireEvent.click(screen.getByRole('tab', { name: /Comments/ }))
    await act(async () => { d.reject(refused) })
    expect(screen.getByTestId('card-field-save-error')).toHaveTextContent(`Relation not removed. ${reason}`)
  })

  const link = { id: 3, url: 'https://example.com/a', title: 'Spec', description: '', pinned_at: null, position: 0, created_by: fakeUser, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
  const startLink = async (kind: 'add' | 'edit' | 'pin' | 'remove', d: ReturnType<typeof deferred>) => {
    const { getCardReferences, addCardReference, updateCardReference, deleteCardReference } = await api()
    vi.mocked(getCardReferences).mockResolvedValueOnce([link] as never)
    // Only the request this case sends: an unused once-mock would be served to a later test.
    const request = kind === 'add' ? addCardReference : kind === 'remove' ? deleteCardReference : updateCardReference
    vi.mocked(request as typeof deleteCardReference).mockImplementationOnce(() => d.promise)
    const view = open()
    await waitForSheetLoaded()
    if (kind === 'add') {
      fireEvent.click((await screen.findAllByRole('button', { name: 'Add link' }))[0])
      const form = screen.getByTestId('add-link-form')
      fireEvent.change(within(form).getByLabelText('Link'), { target: { value: 'https://example.com/a' } })
      fireEvent.submit(form)
    } else if (kind === 'pin') {
      fireEvent.click((await screen.findAllByRole('button', { name: 'Pin Spec' }))[0])
    } else {
      fireEvent.click((await screen.findAllByRole('button', { name: 'Edit Spec' }))[0])
      const form = screen.getByTestId('edit-item-form')
      if (kind === 'edit') {
        fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Spec 2' } })
        fireEvent.submit(form)
      } else fireEvent.click(within(form).getByRole('button', { name: /^Remove/ }))
    }
    return view
  }

  it.each([
    ['add', 'Link not added'], ['edit', 'Changes to “Spec” not saved'], ['pin', 'Pin not changed'], ['remove', '“Spec” not removed'],
  ] as const)('link %s: a toast once the card is closed', async (kind, title) => {
    const d = deferred()
    const view = await startLink(kind, d)
    view.rerender(closed)
    await act(async () => { d.reject(refused) })
    expectToast(title)
  })

  it('link add: an open card keeps only the form line', async () => {
    const d = deferred()
    await startLink('add', d)
    await act(async () => { d.reject(refused) })
    expect(screen.getByText('Could not add the link. Please try again.')).toBeInTheDocument()
    expect(screen.queryByText(/Link not added/)).not.toBeInTheDocument()
  })

  const visibleParent = { hidden: false, id: 77, uid: 'u77', title: 'Initiative', board_id: 7, board_name: 'Portfolio', column_name: 'Doing', archived: false }
  const startUnlinkParent = async (d: ReturnType<typeof deferred>) => {
    vi.mocked((await api()).unlinkCardParent).mockImplementationOnce(() => d.promise)
    const view = open({ card: makeCard({ parent: visibleParent as never }) })
    const unlink = await screen.findByRole('button', { name: 'Unlink parent Initiative' })
    await waitFor(() => expect(unlink).toBeEnabled()) // disabled until the parent boards read settles
    fireEvent.click(unlink)
    return view
  }

  it('parent unlink: a toast once the card is closed', async () => {
    const d = deferred()
    const view = await startUnlinkParent(d)
    view.rerender(closed)
    await act(async () => { d.reject(refused) })
    expectToast('Parent not unlinked')
  })

  it('parent unlink: an open card keeps only the inline line', async () => {
    const d = deferred()
    await startUnlinkParent(d)
    await act(async () => { d.reject(refused) })
    expect(screen.getByText('Failed to unlink the parent. Please try again.')).toBeInTheDocument()
    expect(screen.queryByText(/Parent not unlinked/)).not.toBeInTheDocument()
  })

  const child = { id: 11, title: 'Kickoff', board_id: 7, column_id: 100, column_name: 'To do', swimlane_id: 50, swimlane_name: 'Lane', archived: false, position: 0, assignee: null, blocked: false, blocked_at: null, priority: 'low', due_date: null, labels: [] }
  const startUnlinkChild = async (d: ReturnType<typeof deferred>) => {
    const { getCardChildren, unlinkCardChild } = await api()
    vi.mocked(getCardChildren).mockResolvedValueOnce({
      count: 1, visible: true, offset: 0, limit: 50, results: [child],
      board: { id: 7, name: 'Delivery', role: 'member', enforce_wip_limits: false, enforce_wip_hard: false, columns: [{ id: 100, name: 'To do', color: '#6B7280', wip_limit: null, is_done: false, card_count: 1 }] },
    } as never)
    vi.mocked(unlinkCardChild).mockImplementationOnce(() => d.promise)
    const view = open({ board: makeBoard({ cards_can_have_children: true }), initialTab: 'children' })
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink child Kickoff' }))
    return view
  }

  it('child unlink: a toast once the card is closed', async () => {
    const d = deferred()
    const view = await startUnlinkChild(d)
    view.rerender(closed)
    await act(async () => { d.reject(refused) })
    expectToast('“Kickoff” not unlinked')
  })

  it('child unlink: an open card keeps only the inline line', async () => {
    const d = deferred()
    await startUnlinkChild(d)
    await act(async () => { d.reject(refused) })
    expect(screen.getByText("Couldn't unlink Kickoff. Try again.")).toBeInTheDocument()
    expect(screen.queryByText(/not unlinked/)).not.toBeInTheDocument()
  })

  const createNewLabel = async (d: ReturnType<typeof deferred>) => {
    const { createLabel } = await import('../api/boards')
    vi.mocked(createLabel).mockImplementationOnce(() => d.promise)
    const view = open()
    fireEvent.click(screen.getByText('+ New label'))
    fireEvent.change(screen.getByPlaceholderText('Label name'), { target: { value: 'Urgent' } })
    fireEvent.keyDown(screen.getByPlaceholderText('Label name'), { key: 'Enter' })
    return view
  }

  it('label create: a toast once the card is closed', async () => {
    const d = deferred()
    const view = await createNewLabel(d)
    view.rerender(closed)
    await act(async () => { d.reject(refused) })
    expectToast('Label not created')
  })

  it('label create: an open card keeps only the inline line', async () => {
    const d = deferred()
    await createNewLabel(d)
    await act(async () => { d.reject(refused) })
    expect(screen.getByText(/Failed to create label/)).toBeInTheDocument()
    expect(screen.queryByText(/Label not created/)).not.toBeInTheDocument()
  })

  const switchTo = (name: RegExp) => fireEvent.click(screen.getByRole('tab', { name }))
  const header = () => screen.queryByTestId('card-field-save-error')
  const gone = { isAxiosError: true, response: { status: 404 } }
  const neutral = 'It may already have been removed.'

  it('label create: refused after a tab switch is in the card header', async () => {
    const d = deferred()
    await createNewLabel(d)
    switchTo(/Comments/)
    await act(async () => { d.reject(refused) })
    expect(header()).toHaveTextContent('Label: Failed to create label.')
  })

  it('an older header alert does not hide a newer failure from another tab', async () => {
    const label = deferred()
    const relation = deferred()
    await startRelation('remove', relation)
    fireEvent.click(screen.getByText('+ New label'))
    vi.mocked((await import('../api/boards')).createLabel).mockImplementationOnce(() => label.promise)
    fireEvent.change(screen.getByPlaceholderText('Label name'), { target: { value: 'Urgent' } })
    fireEvent.keyDown(screen.getByPlaceholderText('Label name'), { key: 'Enter' })
    switchTo(/Comments/)
    await act(async () => { relation.reject(refused) })
    await act(async () => { label.reject(refused) })
    expect(header()).toHaveTextContent('Relation not removed.')
    expect(header()).toHaveTextContent('Label: Failed to create label.')
  })

  it('the header alert goes when the same action next succeeds', async () => {
    const d = deferred()
    await startRelation('remove', d)
    switchTo(/Comments/)
    await act(async () => { d.reject(refused) })
    expect(header()).toHaveTextContent('Relation not removed.')
    const { getCardRelations, deleteCardRelation } = await api()
    vi.mocked(getCardRelations).mockResolvedValueOnce([related] as never)
    vi.mocked(deleteCardRelation).mockResolvedValueOnce(undefined as never)
    switchTo(/^Card/)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove relation to Provision cluster' }))
    await waitFor(() => expect(header()).not.toBeInTheDocument())
  })

  it.each(['parent unlink', 'pin'] as const)('%s: the header alert goes when it next succeeds', async (what) => {
    const d = deferred()
    if (what === 'pin') await startLink('pin', d)
    else await startUnlinkParent(d)
    switchTo(/Comments/)
    await act(async () => { d.reject(refused) })
    expect(header()).toBeInTheDocument()
    const { getCardReferences, updateCardReference, unlinkCardParent } = await api()
    if (what === 'pin') {
      vi.mocked(getCardReferences).mockResolvedValueOnce([link] as never)
      vi.mocked(updateCardReference).mockResolvedValueOnce({ ...link, pinned_at: '2026-01-02T00:00:00Z' } as never)
    } else vi.mocked(unlinkCardParent).mockResolvedValueOnce(undefined as never)
    switchTo(/^Card/)
    const again = (await screen.findAllByRole('button', { name: what === 'pin' ? 'Pin Spec' : 'Unlink parent Initiative' }))[0]
    await waitFor(() => expect(again).toBeEnabled())
    fireEvent.click(again)
    await waitFor(() => expect(header()).not.toBeInTheDocument())
  })

  it.each(['relation', 'child', 'comment', 'link'] as const)('removing a %s that is already gone does not blame the card', async (what) => {
    const d = deferred()
    const view = what === 'relation' ? await startRelation('remove', d)
      : what === 'child' ? await startUnlinkChild(d)
        : what === 'comment' ? await startCommentDelete(d)
          : await startLink('remove', d)
    view.rerender(closed)
    await act(async () => { d.reject(gone) })
    expect(screen.getByTitle(new RegExp(neutral))).toBeInTheDocument()
    expect(screen.queryByTitle(/may have been deleted or moved/)).not.toBeInTheDocument()
  })

  // #3528 asked for this before dropping Move from the list: the board's own message covers a closed card.
  it('a move refused after the card closed is reported by the board', async () => {
    const { moveCard } = await api()
    const { getBoardFull } = await import('../api/boards')
    const column = (id: number, name: string, position: number) => ({ ...makeBoard().columns[0], id, uid: `coluid${id}`, name, position })
    const board = makeBoard({ columns: [column(10, 'To Do', 0), column(11, 'Doing', 1)], cards: [makeCard()] })
    vi.mocked(getBoardFull).mockResolvedValue(board)
    const d = deferred()
    vi.mocked(moveCard).mockImplementationOnce(() => d.promise)
    function Board() {
      const { board: live, moveCard: move, moveError, clearMoveError } = useBoard()
      const [isOpen, setOpen] = useState(true)
      return (
        <ToastProvider>
          {live && isOpen && <CardDetail {...defaultProps()} currentUser={fakeUser} board={live} card={live.cards[0]} onMoveCard={move} onClose={() => setOpen(false)} />}
          {moveError && <MoveBlockedToast error={moveError} eligibility={{ kind: 'none' } as never} onForce={vi.fn()} onDismiss={clearMoveError} />}
        </ToastProvider>
      )
    }
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/boards/1']}><Routes><Route path="/boards/:id" element={<Board />} /></Routes></MemoryRouter>)
    await user.click(await screen.findByRole('button', { name: /^Move card: in / }))
    const popover = document.querySelector<HTMLElement>('[data-move-popover]')!
    await user.click(within(popover).getAllByRole('combobox')[1])
    await user.click(screen.getByRole('option', { name: /Doing/ }))
    await user.click(within(popover).getByRole('button', { name: /^Move$/ }))
    expect(moveCard).toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: /^Close/ }))
    expect(screen.queryByRole('tab', { name: /Comments/ })).not.toBeInTheDocument()
    await act(async () => { d.reject(refused) })
    expect(screen.getByTestId('move-blocked-toast')).toBeInTheDocument()
  })

  // The 2026-12-26 note: these errors are drawn inside the Card tab.
  it.each(['checklist', 'description', 'weight'] as const)('%s: refused while another tab is open shows under the header', async (what) => {
    const d = deferred()
    const { getChecklist, updateChecklistItem } = await api()
    if (what === 'checklist') {
      vi.mocked(getChecklist).mockResolvedValueOnce([{ id: 1, text: 'Item 1', is_checked: false, position: 0 }] as never)
      vi.mocked(updateChecklistItem).mockImplementationOnce(() => d.promise)
    } else mockUpdateCard.mockImplementationOnce(() => d.promise)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      open()
      if (what === 'checklist') fireEvent.click((await screen.findAllByRole('checkbox'))[0])
      else if (what === 'description') {
        fireEvent.change(screen.getByTestId('rich-text-editor'), { target: { value: 'new' } })
        fireEvent.click(screen.getByTestId('description-save'))
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Increase weight' }))
        await act(async () => { vi.advanceTimersByTime(700) })
      }
      fireEvent.click(screen.getByRole('tab', { name: /Comments/ }))
      await act(async () => { d.reject(refused) })
      expect(screen.getByTestId('card-field-save-error')).toHaveTextContent(
        what === 'checklist' ? 'Checklist: Could not update item.' : `Couldn't save the ${what}. ${reason}`,
      )
      // Back on the Card tab the section's own line has it, and the header says nothing.
      fireEvent.click(screen.getByRole('tab', { name: /^Card/ }))
      expect(screen.queryByTestId('card-field-save-error')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('comment post: refused while the Children tab is open shows under the header', async () => {
    const d = deferred()
    vi.mocked((await api()).addCardComment).mockImplementationOnce(() => d.promise)
    open({ board: makeBoard({ cards_can_have_children: true }) })
    const composer = within(screen.getByTestId('card-tab-composer'))
    fireEvent.change(composer.getByTestId('mention-textarea'), { target: { value: 'hello' } })
    fireEvent.click(composer.getByRole('button', { name: 'Post' }))
    fireEvent.click(screen.getByRole('tab', { name: /Children/ }))
    await act(async () => { d.reject(refused) })
    expect(screen.getByTestId('card-field-save-error')).toHaveTextContent('Comment: Could not post comment.')
    // Back where the composer is, only its own line says it.
    fireEvent.click(screen.getByRole('tab', { name: /^Card/ }))
    expect(screen.queryByTestId('card-field-save-error')).not.toBeInTheDocument()
    expect(screen.getAllByText('Could not post comment.')).toHaveLength(1)
  })

  it.each([/^Card/, /Children/])('comment delete: refused after leaving for the %s tab shows under the header', async (name) => {
    const d = deferred()
    await startCommentDelete(d, { board: makeBoard({ cards_can_have_children: true }) })
    fireEvent.click(screen.getByRole('tab', { name }))
    await act(async () => { d.reject(refused) })
    expect(screen.getByTestId('card-field-save-error')).toHaveTextContent('Failed to delete comment. Please try again.')
    fireEvent.click(screen.getByRole('tab', { name: /Comments/ }))
    expect(screen.queryByTestId('card-field-save-error')).not.toBeInTheDocument()
    expect(screen.getAllByText('Failed to delete comment. Please try again.')).toHaveLength(1)
  })
})
