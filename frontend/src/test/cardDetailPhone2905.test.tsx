import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import CardDetail from '../components/Card/CardDetail'
import type { Card, BoardFull } from '../types'
import { rememberCardDetailTab } from '../components/Card/cardDetailTabMemory'
import { getCardComments, getCardTimeline } from '../api/cards'
import { flagsWrapper } from './instanceFlagsWrapper'
import { DEMO_CARD_FOOTER_NOTE, DEMO_COMMENT_REASON } from '../constants/demoCopy'

// #2905 W3: the phone card sheet (chip row, 48px key facts, bottom bar), the View only line and the
// History toggles, rendered in the real CardDetail.
const phone = vi.hoisted(() => ({ on: false }))
const keyboard = vi.hoisted(() => ({ up: false }))
vi.mock('../hooks/useKeyboardUp', () => ({ useKeyboardUp: () => keyboard.up }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.on, useIsStackedRail: () => false }))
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
  rememberCardDetailTab('details')
  phone.on = false
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1024 })
})
const goPhone = () => {
  phone.on = true
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
}

const withRole = (role: string) => ({ ...board, current_user_role: role }) as unknown as BoardFull
const renderCard = async (props: Record<string, unknown> = {}, demo = false) => {
  render(<CardDetail card={card} board={board} currentUser={user as never} onClose={vi.fn()} onDeleted={vi.fn()} onUpdated={vi.fn()} onArchived={vi.fn()} onMoveCard={vi.fn()} {...props} />, demo ? { wrapper: flagsWrapper({ demo_mode: true }) } : undefined)
  await act(async () => {})
  await act(async () => {})
}

describe('View only line (#2905)', () => {
  it('tells a viewer what they can do, and an editor sees nothing', async () => {
    await renderCard({ board: withRole('viewer') })
    expect(screen.getByTestId('card-view-only-note')).toHaveTextContent(/^View only: you can read$/)
  })

  it('names commenting for a role that can comment but not edit, without saying View only', async () => {
    await renderCard({ board: withRole('collaborator') })
    const note = screen.getByTestId('card-view-only-note')
    expect(note).toHaveTextContent('You can read and comment on this card')
    expect(note).not.toHaveTextContent('View only')
  })

  it('is absent for an editor', async () => {
    await renderCard()
    expect(screen.queryByTestId('card-view-only-note')).not.toBeInTheDocument()
  })
})

describe('Comments toggle in History hides the thread (#2905)', () => {
  it('hides and shows the thread without unmounting it, and offers the board history', async () => {
    const onOpenBoardHistory = vi.fn()
    vi.mocked(getCardComments).mockResolvedValue([{ id: 1, body: 'Hello there', author: user, created_at: '2026-01-02T00:00:00Z', edited_at: null, imported_from_username: null }] as never)
    vi.mocked(getCardTimeline).mockResolvedValue({ count: 1, next: null, previous: null, results: [], counts: { move: 0, gate: 0, comment: 1, field: 0, checklist: 0, attachment: 0, system: 0 } } as never)
    await renderCard({ onOpenBoardHistory })
    await userEvent.click(screen.getByRole('tab', { name: /^Comments and history/ }))
    await act(async () => {})
    const thread = screen.getByTestId('comment-thread')
    expect(thread).toBeVisible()
    const show = screen.getByRole('group', { name: 'Show' })
    await userEvent.click(within(show).getByRole('button', { name: /^Comments/ }))
    expect(screen.getByTestId('comment-thread')).toHaveAttribute('hidden')
    expect(screen.getByText('Hello there')).toBeInTheDocument()
    await userEvent.click(within(show).getByRole('button', { name: /^Comments/ }))
    expect(screen.getByTestId('comment-thread')).not.toHaveAttribute('hidden')
    await userEvent.click(screen.getByRole('button', { name: "Open the board's full history" }))
    expect(onOpenBoardHistory).toHaveBeenCalledTimes(1)
  })
  it('keeps the toggles and the thread in agreement across a tab round trip, for all three toggles', async () => {
    vi.mocked(getCardComments).mockResolvedValue([{ id: 1, body: 'Hello there', author: user, created_at: '2026-01-02T00:00:00Z', edited_at: '2026-01-03T00:00:00Z', imported_from_username: null }] as never)
    // One comment edited twice: three comment events in the timeline counts, one comment in the thread.
    vi.mocked(getCardTimeline).mockResolvedValue({ count: 1, next: null, previous: null, results: [], counts: { move: 2, gate: 0, comment: 3, field: 1, checklist: 0, attachment: 0, system: 0 } } as never)
    await renderCard()
    const historyTab = () => screen.getByRole('tab', { name: /^Comments and history/ })
    await userEvent.click(historyTab())
    await act(async () => {})
    const toggle = (name: RegExp) => within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name })
    // The toggle counts what the thread shows, the comment share of the tab label (2 moves + 1 field + 1 comment).
    expect(toggle(/^Comments/)).toHaveAccessibleName('Comments 1')
    expect(historyTab()).toHaveTextContent('Comments and history 4')
    await userEvent.click(toggle(/^Comments/))
    await userEvent.click(toggle(/^Moves/))
    expect(screen.getByTestId('comment-thread')).toHaveAttribute('hidden')
    await userEvent.click(screen.getByRole('tab', { name: /^Card$/ }))
    await act(async () => {})
    await userEvent.click(historyTab())
    await act(async () => {})
    expect(toggle(/^Comments/)).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('comment-thread')).toHaveAttribute('hidden')
    expect(toggle(/^Moves/)).toHaveAttribute('aria-pressed', 'false')
    expect(toggle(/^Field changes/)).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(toggle(/^Comments/))
    expect(screen.getByTestId('comment-thread')).not.toHaveAttribute('hidden')
    await userEvent.click(screen.getByRole('tab', { name: /^Card$/ }))
    await userEvent.click(historyTab())
    await act(async () => {})
    expect(toggle(/^Comments/)).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('comment-thread')).not.toHaveAttribute('hidden')
  })
})

describe('Phone card sheet (#2905)', () => {
  it('phone: the on-screen keyboard leaves the key facts in the scroll body, so nothing moves under the field', async () => {
    goPhone()
    keyboard.up = true
    await renderCard()
    expect(within(screen.getByRole('tabpanel')).getByRole('list', { name: 'Key facts' })).toBeInTheDocument()
    keyboard.up = false
  })

  it('desktop: no bottom bar, tabs are not chips, key facts are not rows', async () => {
    await renderCard()
    expect(screen.queryByTestId('card-phone-bar')).not.toBeInTheDocument()
    expect(screen.getByTestId('card-tablist').className).not.toContain('overflow-x-auto')
  })

  it('phone: the tablist is a scrolling chip row and keeps every tab visible', async () => {
    goPhone()
    await renderCard()
    const list = screen.getByTestId('card-tablist')
    expect(list.className).toContain('overflow-x-auto')
    const tabs = within(list).getAllByRole('tab')
    expect(tabs.length).toBeGreaterThanOrEqual(2)
    tabs.forEach((t) => expect(t.className).toContain('min-h-11'))
  })

  it('phone: the bottom bar offers Move, Add and Comment, and Add lists the empty sections add actions', async () => {
    goPhone()
    await renderCard()
    const bar = screen.getByTestId('card-phone-bar')
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Move', 'Add', 'Comment'])
    await userEvent.click(within(bar).getByRole('button', { name: 'Add' }))
    const list = within(bar).getByRole('group', { name: 'Add to this card' })
    expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['Checklist', 'Link', 'File or image', 'Related card'])
    await userEvent.click(within(list).getByRole('button', { name: 'Checklist' }))
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(screen.getByRole('textbox', { name: 'Add checklist item' })).toHaveFocus()
  })

  it('phone: Comment focuses the composer (the rich-text editor)', async () => {
    goPhone()
    await renderCard()
    await userEvent.click(within(screen.getByTestId('card-phone-bar')).getByRole('button', { name: 'Comment' }))
    const composer = document.querySelector('[data-testid^="comment-composer-"]') as HTMLElement
    expect(composer.contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.getAttribute('contenteditable')).toBe('true')
  })

  it('phone: Comment focuses a plain textarea composer too', async () => {
    goPhone()
    await renderCard()
    const composer = document.querySelector('[data-testid^="comment-composer-"]') as HTMLElement
    const editable = composer.querySelector('[contenteditable="true"]') as HTMLElement
    const textarea = document.createElement('textarea')
    editable.replaceWith(textarea)
    await userEvent.click(within(screen.getByTestId('card-phone-bar')).getByRole('button', { name: 'Comment' }))
    expect(document.activeElement).toBe(textarea)
  })

  it("phone: the Card tab keeps its composer, and its key facts are inside the scroll body", async () => {
    goPhone()
    await renderCard()
    expect(screen.getByTestId('card-tab-composer')).toBeInTheDocument()
    expect(within(screen.getByRole('tabpanel')).getByRole('list', { name: 'Key facts' })).toBeInTheDocument()
  })

  it('phone: a viewer has no bottom bar', async () => {
    goPhone()
    await renderCard({ board: withRole('viewer') })
    expect(screen.queryByTestId('card-phone-bar')).not.toBeInTheDocument()
  })
})

// #3530: the phone sheet gives its body most of the screen. The footer ends the body on the tabs with the phone
// bar, and the pinned composer's demo note and empty status line take no height while the box is empty.
describe('Phone card sheet space (#3530)', () => {
  // The composer's own status line (the rich editor has a live region of its own).
  const pinnedStatus = () => Array.from(screen.getByTestId('comment-composer-pinned').children).find((el) => el.getAttribute('role') === 'status') as HTMLElement

  it('phone: Archive and Delete end the Card tab scroll body, not a pinned row', async () => {
    goPhone()
    await renderCard()
    const footer = screen.getByTestId('card-sheet-footer')
    expect(screen.getByRole('tabpanel')).toContainElement(footer)
    expect(within(footer).getByRole('button', { name: 'Archive card' })).toBeInTheDocument()
    expect(within(footer).getByRole('button', { name: 'Delete card' })).toBeInTheDocument()
  })

  it('phone: Archive and Delete end the Children tab scroll body too, for a card that has children', async () => {
    goPhone()
    rememberCardDetailTab('children')
    await renderCard({ card: { ...card, child_count: 2 } })
    expect(screen.getByRole('tab', { name: /^Children/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toContainElement(screen.getByTestId('card-sheet-footer'))
    expect(screen.getByTestId('card-phone-bar')).toBeInTheDocument()
  })

  it('phone: the footer stays pinned on Comments and history, whose composer sticks to the body foot', async () => {
    goPhone()
    rememberCardDetailTab('comments')
    await renderCard()
    expect(screen.getByRole('tabpanel')).not.toContainElement(screen.getByTestId('card-sheet-footer'))
  })

  it('desktop: the footer stays pinned under the body', async () => {
    await renderCard()
    expect(screen.getByRole('tabpanel')).not.toContainElement(screen.getByTestId('card-sheet-footer'))
    expect(pinnedStatus().className).not.toContain('empty:-mt-2')
  })

  it('phone demo: the footer note ends the body; the composer note is screen-reader only until the box is used', async () => {
    goPhone()
    await renderCard({}, true)
    expect(screen.getByRole('tabpanel')).toContainElement(screen.getByTestId('card-demo-footer'))
    expect(screen.getByTestId('card-demo-footer')).toHaveTextContent(DEMO_CARD_FOOTER_NOTE)
    const pinned = screen.getByTestId('comment-composer-pinned')
    const note = within(pinned).getByText(DEMO_COMMENT_REASON)
    expect(note).toHaveClass('sr-only', 'group-focus-within/composer:not-sr-only')
    // Post still names why it is off.
    expect(within(pinned).getByRole('button', { name: 'Post' })).toHaveAccessibleDescription(DEMO_COMMENT_REASON)
    expect(pinnedStatus()).toHaveClass('empty:-mt-2')
  })

  it('phone demo: the composer note shows once the box has text', async () => {
    goPhone()
    await renderCard({}, true)
    const pinned = screen.getByTestId('comment-composer-pinned')
    const editable = pinned.querySelector('[contenteditable="true"]') as HTMLElement
    await userEvent.click(editable)
    await userEvent.keyboard('hello')
    expect(within(pinned).getByText(DEMO_COMMENT_REASON)).not.toHaveClass('sr-only')
  })

  it('phone demo: a tap on the empty Post shows why it is off', async () => {
    // The previous test's typed draft is kept per card; start from an empty box.
    localStorage.clear()
    sessionStorage.clear()
    goPhone()
    await renderCard({}, true)
    const pinned = screen.getByTestId('comment-composer-pinned')
    expect(within(pinned).getByText(DEMO_COMMENT_REASON)).toHaveClass('sr-only')
    await userEvent.click(within(pinned).getByRole('button', { name: 'Post' }))
    expect(within(pinned).getByText(DEMO_COMMENT_REASON)).not.toHaveClass('sr-only')
  })

  it('desktop demo: the footer note stays pinned and the composer note is always shown', async () => {
    await renderCard({}, true)
    expect(screen.getByRole('tabpanel')).not.toContainElement(screen.getByTestId('card-demo-footer'))
    expect(within(screen.getByTestId('comment-composer-pinned')).getByText(DEMO_COMMENT_REASON)).not.toHaveClass('sr-only')
  })
})
