/**
 * #3175: the Card tab opens on About with the other sections collapsed, each section heading is a
 * disclosure, the open sections are remembered per user, and the section chip row shows only on a card
 * whose content is taller than the body. cardDetail.test.tsx opens every section on purpose; this file
 * runs the real default.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react'
import { renderHook } from '@testing-library/react'
import CardDetail from '../components/Card/CardDetail'
import { rememberCardDetailTab } from '../components/Card/cardDetailTabMemory'
import { useCardSectionsOpenPref, cardSectionsOpenKey } from '../hooks/useCardSectionsOpenPref'
import type { Card, BoardFull, User, CustomFieldDefinition } from '../types'

vi.mock('../api/cards', () => ({
  // Time per stage (#2905): the Progress section reads the card's stage history on mount.
  getCardStageHistory: vi.fn().mockResolvedValue({ segments: [], blocked_spans: [] }),
  // Extension sections (#2212): CardExtensionSections fetches on mount; none registered.
  getCardExtensions: vi.fn().mockResolvedValue({ sections: [] }),
  blockCard: vi.fn(),
  unblockCard: vi.fn(),
  getCardBlocks: vi.fn().mockResolvedValue([]),
  getCardParent: vi.fn().mockResolvedValue(null),
  getParentBoards: vi.fn().mockResolvedValue([]),
  deleteCard: vi.fn(),
  archiveCard: vi.fn(),
  getCardComments: vi.fn().mockResolvedValue([]),
  getCardTimeline: vi.fn().mockResolvedValue({ count: 0, next: null, previous: null, results: [], counts: { move: 0, gate: 0, comment: 0, field: 0, checklist: 0, attachment: 0, system: 0 } }),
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
  // The Dimensions section (#2617) reads the card's activity rows for its history lines.
  getCardActivities: vi.fn().mockResolvedValue([]),
}))
vi.mock('../api/boards', () => ({ createLabel: vi.fn() }))
vi.mock('../components/Card/ActivityTabPanel', () => ({ default: () => <div>Activity</div> }))
vi.mock('../components/Card/MentionTextarea', () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea data-testid="mention-textarea" value={value} onChange={(e) => onChange(e.target.value)} />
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
  default: ({ value }: { value: string }) => <textarea data-testid="rich-text-editor" defaultValue={value} />,
}))

import { getCardExtensions, getChecklist, uploadCardAttachment } from '../api/cards'

const alex: User = {
  id: 7, username: 'alex', email: 'a@example.com', first_name: 'Alex', last_name: 'Brown', avatar_url: '',
  display_name: 'Alex Brown', is_site_admin: false, must_change_password: false, must_change_username: false,
}

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Test Card', description: 'A test card',
    priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', last_moved_at: null,
    attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1,
    custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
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
    columns: [
      { id: 10, uid: 'coluid000001', name: 'Review', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
      { id: 11, uid: 'coluid000002', name: 'Done', position: 1, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: true, policy: null },
    ],
    swimlanes: [{ id: 20, uid: 'laneuid00001', name: 'Platform', contact_email: '', notes: '', position: 0, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null }],
    cards: [], labels: [],
    members: [{ id: 1, user: alex, role: 'admin', is_moderator: false, joined_at: '' }],
    staleness_threshold_days: 7, stale_warning_pct: 50, allowed_priorities: [],
    enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false, show_wip_at_limit: false,
    show_row_chip_field_names: true, lane_details_cap: 6, export_min_role: 'viewer', card_density: 'comfortable', is_starred: false,
    created_at: '', updated_at: '', current_user_role: 'admin',
    owner: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' },
    capabilities: { movement_export: false }, share_token: null, share_token_expires_at: null, share_link_active: false,
    custom_field_definitions: [], swimlane_custom_field_definitions: [],
    ...overrides,
  }
}

const baseProps = () => ({
  card: makeCard(), board: makeBoard(), onClose: vi.fn(), onDeleted: vi.fn(), onUpdated: vi.fn(), onArchived: vi.fn(),
})

beforeEach(() => {
  rememberCardDetailTab('details')
  vi.clearAllMocks()
})

const toggle = (key: string) => screen.getByTestId(`card-section-toggle-${key}`)
const body = (key: string) => document.getElementById(toggle(key).getAttribute('aria-controls') ?? '') as HTMLElement

describe('Card tab sections: default and disclosure (#3175)', () => {
  it('opens on About; Progress, Links and files and Connected start collapsed', () => {
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'true')
    for (const key of ['progress', 'links', 'connected']) {
      expect(toggle(key)).toHaveAttribute('aria-expanded', 'false')
      expect(body(key)).not.toBeVisible()
    }
    expect(body('about')).toBeVisible()
    // Each heading is an h3 holding the disclosure button, and the landmark keeps the bare label.
    expect(screen.getByRole('heading', { level: 3, name: 'Progress' })).toContainElement(toggle('progress'))
    expect(screen.getByRole('region', { name: 'Progress' })).toBeInTheDocument()
  })

  it('shows the Progress count on the collapsed heading, and the checklist stays mounted', async () => {
    ;(getChecklist as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 1, text: 'One', is_checked: true, position: 0 },
      { id: 2, text: 'Two', is_checked: false, position: 1 },
    ])
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    await waitFor(() => expect(toggle('progress')).toHaveTextContent('Progress (1/2)'))
    expect(screen.getByText('One')).not.toBeVisible()
    fireEvent.click(toggle('progress'))
    expect(toggle('progress')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('One')).toBeVisible()
  })

  it('collapses About too, leaving the first screen in place', () => {
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    fireEvent.click(toggle('about'))
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByTestId('rich-text-editor')).not.toBeVisible()
  })

  it('keeps the comment box one tab away whatever the sections do', () => {
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    fireEvent.click(toggle('about'))
    fireEvent.click(screen.getByRole('tab', { name: /Comments and history/ }))
    expect(screen.getByTestId('mention-textarea')).toBeVisible()
  })
})

describe('Card tab sections: remembered per user (#3175)', () => {
  it('opens the next card the way the user left the last one', () => {
    const { unmount } = render(<CardDetail {...baseProps()} currentUser={alex} />)
    fireEvent.click(toggle('progress'))
    fireEvent.click(toggle('about'))
    expect(JSON.parse(localStorage.getItem(cardSectionsOpenKey(alex.id)) ?? 'null')).toEqual(['progress'])
    unmount()
    render(<CardDetail {...baseProps()} card={makeCard({ id: 2, title: 'Another card' })} currentUser={alex} />)
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'false')
    expect(toggle('progress')).toHaveAttribute('aria-expanded', 'true')
  })

  it('does not carry one account\'s choice to another on the same device', () => {
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify(['links']))
    render(<CardDetail {...baseProps()} currentUser={{ ...alex, id: 8, username: 'sam' }} />)
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('links')).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens a collapsed About for a key-fact jump into it, and focuses the field', async () => {
    const dealField = {
      id: 55, uid: 'cfuid000055', name: 'Deal value', field_type: 'text', choices: [], position: 0, show_on_card: true,
      is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {},
      threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
    } as CustomFieldDefinition
    const card = makeCard({ custom_field_values: [{ field_definition: 55, value: '$40k' }] })
    render(<CardDetail {...baseProps()} card={card} board={makeBoard({ custom_field_definitions: [dealField] })} currentUser={alex} />)
    fireEvent.click(toggle('about'))
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Deal value $40k. Go to Deal value' }))
    await waitFor(() => expect(toggle('about')).toHaveAttribute('aria-expanded', 'true'))
    const field = document.querySelector('[data-fact-section="field:55"]') as HTMLElement
    await waitFor(() => expect(field.contains(document.activeElement)).toBe(true))
    // Opened for this card only: the stored choice is still "About collapsed".
    expect(JSON.parse(localStorage.getItem(cardSectionsOpenKey(alex.id)) ?? 'null')).toEqual([])
  })
})

describe('Rule A: a state to act on opens its section for this card only (#3175)', () => {
  const dealField = {
    id: 55, uid: 'cfuid000055', name: 'Deal value', field_type: 'text', choices: [], position: 0, show_on_card: true,
    is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {},
    threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
  } as CustomFieldDefinition
  const requiringBoard = () => makeBoard({
    columns: [
      { id: 10, uid: 'coluid000001', name: 'Review', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null,
        entry_enforcement: 'block', entry_requirements: [{ uid: 'r1', field_uid: dealField.uid, field_set_uid: null, operator: 'filled', operand: null, position: 0 }] },
    ],
    custom_field_definitions: [dealField], custom_field_sets: [],
  } as Partial<BoardFull>)

  it('keeps About open while the column still requires a field, and stores nothing', () => {
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify([]))
    render(<CardDetail {...baseProps()} board={requiringBoard()} currentUser={alex} />)
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('required-to-enter')).toBeVisible()
    // The stored choice is still "About collapsed".
    expect(JSON.parse(localStorage.getItem(cardSectionsOpenKey(alex.id)) ?? 'null')).toEqual([])
  })

  it('opens About when the requirement appears after the sheet is open, and stores nothing', () => {
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify([]))
    const { rerender } = render(<CardDetail {...baseProps()} currentUser={alex} />)
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'false')
    rerender(<CardDetail {...baseProps()} board={requiringBoard()} currentUser={alex} />)
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'true')
    expect(JSON.parse(localStorage.getItem(cardSectionsOpenKey(alex.id)) ?? 'null')).toEqual([])
  })

  it('a click on a held-open heading changes nothing and never overwrites the stored choice', () => {
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify(['about']))
    render(<CardDetail {...baseProps()} board={requiringBoard()} currentUser={alex} />)
    fireEvent.click(toggle('about'))
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'true')
    expect(JSON.parse(localStorage.getItem(cardSectionsOpenKey(alex.id)) ?? 'null')).toEqual(['about'])
  })

  it('opens Progress while a checklist save has failed, unstored', async () => {
    const { addChecklistItem } = await import('../api/cards')
    ;(addChecklistItem as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('nope'))
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify(['about']))
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    fireEvent.click(toggle('progress'))
    const input = screen.getByPlaceholderText('Add item (Enter)…')
    fireEvent.change(input, { target: { value: 'x' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(screen.getByText(/failed|could not|couldn't/i)).toBeInTheDocument())
    fireEvent.click(toggle('progress'))
    expect(toggle('progress')).toHaveAttribute('aria-expanded', 'true')
    expect(JSON.parse(localStorage.getItem(cardSectionsOpenKey(alex.id)) ?? 'null')).toEqual(['about', 'progress'])
  })

  const stored = () => JSON.parse(localStorage.getItem(cardSectionsOpenKey(alex.id)) ?? 'null')
  const HELD_REASON = 'Stays open while something here needs attention'

  it('stays open when the state clears with focus inside, and the stored choice is untouched', () => {
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify([]))
    const { rerender } = render(<CardDetail {...baseProps()} board={requiringBoard()} currentUser={alex} />)
    const editor = screen.getByTestId('rich-text-editor')
    editor.focus()
    expect(document.activeElement).toBe(editor)
    // The requirement clears (the field was filled): About must not collapse under the user.
    rerender(<CardDetail {...baseProps()} board={makeBoard()} currentUser={alex} />)
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('about')).not.toHaveAttribute('aria-disabled')
    expect(body('about')).toBeVisible()
    expect(body('about').contains(document.activeElement)).toBe(true)
    expect(stored()).toEqual([])
    // Released, it is an ordinary toggle again: collapsing it keeps "About collapsed".
    fireEvent.click(toggle('about'))
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'false')
    expect(stored()).toEqual([])
  })

  it('a held-open heading is aria-disabled, says why, and stays focusable', () => {
    render(<CardDetail {...baseProps()} board={requiringBoard()} currentUser={alex} />)
    const heading = toggle('about')
    expect(heading).toHaveAttribute('aria-disabled', 'true')
    expect(heading).toHaveAttribute('title', HELD_REASON)
    expect(heading).toHaveAccessibleDescription(HELD_REASON)
    // The reason is neither the button's name nor the heading's.
    expect(heading).toHaveAccessibleName('About')
    expect(screen.getByRole('heading', { level: 3, name: 'About' })).toContainElement(heading)
    heading.focus()
    expect(document.activeElement).toBe(heading)
    expect(toggle('progress')).not.toHaveAttribute('aria-disabled')
    expect(toggle('progress')).not.toHaveAccessibleDescription(HELD_REASON)
  })

  it('holds About open while a label save has failed, unstored', async () => {
    const { createLabel } = await import('../api/boards')
    ;(createLabel as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('nope'))
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify(['about']))
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    fireEvent.click(screen.getByRole('button', { name: /New label/ }))
    const input = screen.getByLabelText('New label name')
    fireEvent.change(input, { target: { value: 'Urgent' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(screen.getByText(/Failed to create label/)).toBeVisible())
    expect(toggle('about')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(toggle('about'))
    expect(toggle('about')).toHaveAttribute('aria-expanded', 'true')
    expect(stored()).toEqual(['about'])
  })

  it('opens Links and files when an upload fails, unstored', async () => {
    const { uploadCardAttachment } = await import('../api/cards')
    ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('nope'))
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify(['about']))
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    expect(toggle('links')).toHaveAttribute('aria-expanded', 'false')
    fireEvent.change(screen.getByTestId('card-file-input'), { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } })
    await waitFor(() => expect(toggle('links')).toHaveAttribute('aria-expanded', 'true'))
    expect(toggle('links')).toHaveAttribute('aria-disabled', 'true')
    expect(stored()).toEqual(['about'])
  })

  it('opens Progress when Time per stage fails to load, and keeps it open after a Retry that succeeds', async () => {
    const { getCardStageHistory } = await import('../api/cards')
    ;(getCardStageHistory as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('nope'))
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify(['about']))
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    await waitFor(() => expect(toggle('progress')).toHaveAttribute('aria-expanded', 'true'))
    expect(screen.getByText('Failed to load time per column. Please try again.')).toBeVisible()
    fireEvent.click(within(screen.getByTestId('card-time-per-stage')).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByText('Failed to load time per column. Please try again.')).toBeNull())
    expect(toggle('progress')).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('progress')).not.toHaveAttribute('aria-disabled')
    expect(stored()).toEqual(['about'])
  })

  it('opens Links and files when the links fail to load, unstored', async () => {
    const { getCardReferences } = await import('../api/cards')
    ;(getCardReferences as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('nope'))
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify(['about']))
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    await waitFor(() => expect(toggle('links')).toHaveAttribute('aria-expanded', 'true'))
    expect(screen.getByText(/Failed to load links and files/)).toBeVisible()
    expect(stored()).toEqual(['about'])
  })

  it('opens Connected when the relations fail to load, unstored', async () => {
    const { getCardRelations } = await import('../api/cards')
    ;(getCardRelations as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('nope'))
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify(['about']))
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    await waitFor(() => expect(toggle('connected')).toHaveAttribute('aria-expanded', 'true'))
    expect(screen.getByText(/Failed to load relations/)).toBeVisible()
    expect(stored()).toEqual(['about'])
  })

  it('toggles Connected like any other section when nothing holds it', () => {
    localStorage.setItem(cardSectionsOpenKey(alex.id), JSON.stringify(['about']))
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    fireEvent.click(toggle('connected'))
    expect(toggle('connected')).toHaveAttribute('aria-expanded', 'true')
    expect(stored()).toEqual(['about', 'connected'])
  })
})

describe('Collapsed headings carry a summary (#3210)', () => {
  const DAY = 24 * 60 * 60 * 1000
  it('Progress says how long the card has sat in its column, as the description, not the name, and only while collapsed', () => {
    render(<CardDetail {...baseProps()} card={makeCard({ column_entered_at: new Date(Date.now() - 4 * DAY - 60_000).toISOString() })} currentUser={alex} />)
    expect(screen.getByTestId('card-section-summary-progress')).toHaveTextContent('4 days in Review')
    expect(toggle('progress')).toHaveAccessibleName('Progress')
    expect(toggle('progress')).toHaveAccessibleDescription('4 days in Review')
    // About opens by default and has no summary.
    expect(screen.queryByTestId('card-section-summary-about')).toBeNull()
    fireEvent.click(toggle('progress'))
    expect(screen.queryByTestId('card-section-summary-progress')).toBeNull()
    expect(toggle('progress')).not.toHaveAttribute('aria-describedby')
  })

  it('follows the live card after a move, never the stale local copy', () => {
    const doing = { id: 12, uid: 'coluid000003', name: 'Doing', position: 2, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null }
    const board = makeBoard()
    board.columns = [...board.columns, doing]
    const stale = makeCard({ is_stale: true, column_entered_at: new Date(Date.now() - 16 * DAY).toISOString() })
    const { rerender } = render(<CardDetail {...baseProps()} board={board} card={stale} currentUser={alex} />)
    expect(screen.getByTestId('card-section-summary-progress')).toHaveTextContent('Stale · 16 days in Review')
    const moved = makeCard({ column: 12, is_stale: false, column_entered_at: new Date().toISOString(), version: 2 })
    rerender(<CardDetail {...baseProps()} board={board} card={moved} currentUser={alex} />)
    expect(screen.getByTestId('card-section-summary-progress')).toHaveTextContent('Entered Doing today')
  })

  it('Links and files and Connected name their first items after the count', async () => {
    const { getCardReferences, getCardRelations } = await import('../api/cards')
    const ref = (id: number, title: string) => ({ id, url: `https://example.com/${id}`, title, description: '', pinned_at: null, position: id, created_by: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' })
    ;(getCardReferences as ReturnType<typeof vi.fn>).mockResolvedValueOnce([ref(1, 'Figma mock'), ref(2, 'Spec'), ref(3, 'Notes')])
    const rel = (id: number, direction: string, title: string) => ({ id, relation_type: direction === 'relates_to' ? 'relates_to' : 'blocks', direction, card: { id: 100 + id, uid: `u${id}`, title, column: 10, archived: false }, created_at: '2026-01-01T00:00:00Z' })
    ;(getCardRelations as ReturnType<typeof vi.fn>).mockResolvedValueOnce([rel(1, 'relates_to', 'Docs pass'), rel(2, 'blocked_by', 'Fix login')])
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    await waitFor(() => expect(toggle('links')).toHaveAccessibleDescription('Figma mock, Spec +1'))
    expect(toggle('links')).toHaveAccessibleName('Links and files (3)')
    expect(toggle('links')).toHaveTextContent('Links and files (3) · Figma mock, Spec +1')
    // Blocked by first, the order the open section lists them.
    await waitFor(() => expect(toggle('connected')).toHaveAccessibleDescription('Fix login, Docs pass'))
    expect(toggle('connected')).toHaveAccessibleName('Connected (2)')
  })

  it('an empty section has no heading or summary: it collapses into the Add row (#3305)', async () => {
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    await screen.findByTestId('card-add-row')
    await waitFor(() => expect(screen.queryByTestId('card-section-toggle-links')).toBeNull())
    expect(screen.queryByTestId('card-section-summary-links')).toBeNull()
    expect(screen.queryByTestId('card-section-summary-connected')).toBeNull()
  })
})

describe('useCardSectionsOpenPref (#3175)', () => {
  it('falls back to About only on a malformed or foreign value', () => {
    localStorage.setItem(cardSectionsOpenKey(3), '{"about":true}')
    expect([...renderHook(() => useCardSectionsOpenPref(3)).result.current[0]]).toEqual(['about'])
    localStorage.setItem(cardSectionsOpenKey(3), 'not json')
    expect([...renderHook(() => useCardSectionsOpenPref(3)).result.current[0]]).toEqual(['about'])
    localStorage.setItem(cardSectionsOpenKey(3), '["links","bogus"]')
    expect([...renderHook(() => useCardSectionsOpenPref(3)).result.current[0]]).toEqual(['links'])
  })

  it('still applies a choice when storage is blocked, and keys an anonymous reader apart', () => {
    expect(cardSectionsOpenKey(null)).toBe('user:prefs:card-sections-open:anon')
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const { result } = renderHook(() => useCardSectionsOpenPref(null))
    expect([...result.current[0]]).toEqual(['about'])
    act(() => result.current[1]('links', true))
    expect(result.current[0].has('links')).toBe(true)
    get.mockRestore()
    set.mockRestore()
  })
})

describe('Section chip row only on a long card (#3175)', () => {
  let spies: { mockRestore: () => void }[] = []
  afterEach(() => { spies.forEach((s) => s.mockRestore()); spies = [] })
  const overflow = (scrollHeight: number, clientHeight: number) => {
    spies.push(vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(scrollHeight))
    spies.push(vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(clientHeight))
  }

  it('has no chip row on a card that fits', () => {
    overflow(400, 600)
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    expect(screen.queryByRole('toolbar', { name: 'Jump to section' })).not.toBeInTheDocument()
  })

  it('shows the chips on a card taller than the body; Left and Right move and a jump opens the section for this card only', () => {
    overflow(1600, 600)
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    const bar = screen.getByRole('toolbar', { name: 'Jump to section' })
    const about = within(bar).getByTestId('card-section-chip-about')
    about.focus()
    fireEvent.keyDown(about, { key: 'ArrowRight' })
    const progress = within(bar).getByTestId('card-section-chip-progress')
    expect(progress).toHaveFocus()
    expect(progress).toHaveAttribute('aria-current', 'true')
    expect(toggle('progress')).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(progress, { key: 'ArrowLeft' })
    expect(about).toHaveFocus()
    fireEvent.keyDown(about, { key: 'ArrowLeft' })
    expect(within(bar).getAllByRole('button').at(-1)).toHaveFocus()
    // Reaching a section is not choosing to keep it open.
    expect(localStorage.getItem(cardSectionsOpenKey(alex.id))).toBeNull()
  })

  it('re-measures when the content grows: a resize observer callback brings the chips in', () => {
    let fire: () => void = () => {}
    const RO = globalThis.ResizeObserver
    globalThis.ResizeObserver = class { constructor(cb: () => void) { fire = cb } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
    try {
      let tall = false
      spies.push(vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => (tall ? 1600 : 400)))
      spies.push(vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600))
      render(<CardDetail {...baseProps()} currentUser={alex} />)
      expect(screen.queryByRole('toolbar', { name: 'Jump to section' })).not.toBeInTheDocument()
      tall = true
      act(() => fire())
      expect(screen.getByRole('toolbar', { name: 'Jump to section' })).toBeInTheDocument()
      tall = false
      act(() => fire())
      expect(screen.queryByRole('toolbar', { name: 'Jump to section' })).not.toBeInTheDocument()
    } finally {
      globalThis.ResizeObserver = RO
    }
  })

  it('keeps the chip row while a chip has focus, and hides it once focus leaves (rule #2575)', async () => {
    let fire: () => void = () => {}
    const RO = globalThis.ResizeObserver
    globalThis.ResizeObserver = class { constructor(cb: () => void) { fire = cb } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
    try {
      let tall = true
      spies.push(vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => (tall ? 1600 : 400)))
      spies.push(vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600))
      render(<CardDetail {...baseProps()} currentUser={alex} />)
      const chip = within(screen.getByRole('toolbar', { name: 'Jump to section' })).getByTestId('card-section-chip-about')
      chip.focus()
      tall = false
      act(() => fire())
      expect(screen.getByRole('toolbar', { name: 'Jump to section' })).toBeInTheDocument()
      expect(chip).toHaveFocus()
      act(() => { chip.blur() })
      await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Jump to section' })).not.toBeInTheDocument())
    } finally {
      globalThis.ResizeObserver = RO
    }
  })
})

describe('About heading while the chips show (#3536)', () => {
  let spies: { mockRestore: () => void }[] = []
  let fire: () => void = () => {}
  const RO = globalThis.ResizeObserver
  // The visible heading row: 44px, plus the section's gap. jsdom has no layout, so it is mocked.
  const HEADING = 44
  let content = 1600
  beforeEach(() => {
    content = 1600
    globalThis.ResizeObserver = class { constructor(cb: () => void) { fire = cb } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
    // Hiding the heading takes its row out of the scroll height, as in a browser.
    spies.push(vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => content - (document.querySelector('[data-testid="card-section-heading-hidden-about"]') ? HEADING : 0)))
    spies.push(vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600))
    spies.push(vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.tagName === 'H3' ? HEADING : 0 }))
  })
  afterEach(() => { spies.forEach((s) => s.mockRestore()); spies = []; globalThis.ResizeObserver = RO })
  const chips = () => screen.queryByRole('toolbar', { name: 'Jump to section' })
  const aboutButton = () => screen.queryByTestId('card-section-toggle-about')

  it('leaves a plain screen-reader heading that still names the section, with nothing to focus', () => {
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    expect(chips()).toBeInTheDocument()
    expect(aboutButton()).not.toBeInTheDocument()
    const heading = screen.getByRole('heading', { level: 3, name: 'About' })
    expect(heading).toHaveClass('sr-only')
    expect(heading.querySelector('button, [tabindex]')).toBeNull()
    expect(screen.getByRole('region', { name: 'About' })).toContainElement(heading)
  })

  it('keeps the visible heading on a short card', () => {
    content = 400
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    expect(chips()).not.toBeInTheDocument()
    expect(aboutButton()).toBeInTheDocument()
  })

  it('does not flip the chip row when the card fits only without the heading', () => {
    content = 620 // overflows 600 with the heading, fits without it
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    expect(chips()).toBeInTheDocument()
    act(() => fire())
    act(() => fire())
    expect(chips()).toBeInTheDocument()
    expect(aboutButton()).not.toBeInTheDocument()
  })

  it('keeps the button while the extension sections have failed, for Retry to hand focus to', async () => {
    vi.mocked(getCardExtensions).mockRejectedValueOnce(new Error('nope'))
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    const retry = await screen.findByRole('button', { name: /retry/i })
    expect(chips()).toBeInTheDocument()
    const button = aboutButton()!
    expect(button).toBeInTheDocument()
    fireEvent.click(retry)
    expect(button).toHaveFocus()
  })

  it('keeps a collapsed About reopenable, and the heading stays once used', async () => {
    localStorage.setItem(cardSectionsOpenKey(alex.id), '[]')
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    expect(chips()).toBeInTheDocument()
    const button = aboutButton()!
    expect(button).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(button)
    expect(aboutButton()).toBe(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
  })

  it('does not take a focused heading away when the card grows long', () => {
    content = 400
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    const button = aboutButton()!
    act(() => { button.focus() })
    content = 1600
    act(() => fire())
    expect(chips()).toBeInTheDocument()
    expect(button).toHaveFocus()
  })
})

describe('Status row wording follows the role (#3194)', () => {
  const staleBoard = (role: BoardFull['current_user_role'], never = false) => makeBoard({
    current_user_role: role,
    columns: makeBoard().columns.map((c) => c.id === 10
      ? { ...c, effective_staleness_threshold_days: never ? null : 14, staleness_source: never ? 'never' : 'column' } as typeof c
      : c),
  })
  const staleCard = () => makeCard({ is_stale: true, column_entered_at: new Date(Date.now() - 15 * 86_400_000).toISOString() })
  const row = () => screen.getByTestId('card-stale-status')

  it('an admin sees the threshold and source inline', () => {
    render(<CardDetail {...baseProps()} card={staleCard()} board={staleBoard('admin')} currentUser={alex} />)
    expect(row()).toHaveTextContent('15 days in Review, stale after 14 days (set on this column)')
    expect(screen.queryByRole('button', { name: 'Why is this stale?', hidden: true })).toBeNull()
  })

  it('a member sees the fact and a "Why is this stale?" toggle, not the threshold', () => {
    render(<CardDetail {...baseProps()} card={staleCard()} board={staleBoard('member')} currentUser={alex} />)
    expect(row()).toHaveTextContent('Stale: 15 days in Review')
    expect(row()).not.toHaveTextContent(/set on this column|14 days/)
    expect(screen.getByRole('button', { name: 'Why is this stale?', hidden: true })).toBeInTheDocument()
  })

  it('a reader in a never-stale column sees the days, not "Never goes stale", until they ask why', () => {
    render(<CardDetail {...baseProps()} card={staleCard()} board={staleBoard('member', true)} currentUser={alex} />)
    expect(row()).toHaveTextContent(/15 days in Review, since \d\d\/\d\d\/\d{4}\./)
    expect(row()).not.toHaveTextContent('Never goes stale')
    fireEvent.click(screen.getByRole('button', { name: 'Why is this stale?', hidden: true }))
    expect(row()).toHaveTextContent('Cards in Review never go stale.')
  })
})

describe('Card tab sections: Rule A holds Links and files open on a failed upload row (#3305)', () => {
  it('a failed upload on an empty card shows the section open even though the default is collapsed', async () => {
    ;(uploadCardAttachment as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'))
    render(<CardDetail {...baseProps()} currentUser={alex} />)
    await screen.findByTestId('card-add-row')
    fireEvent.change(screen.getByTestId('card-file-input'), { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } })
    await waitFor(() => expect(toggle('links')).toBeInTheDocument())
    expect(toggle('links')).toHaveAttribute('aria-expanded', 'true')
    expect(body('links')).toBeVisible()
  })
})
