import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within, fireEvent, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CardDetail from '../components/Card/CardDetail'
import CardKeyFacts from '../components/Card/CardKeyFacts'
import CardPinnedStrip from '../components/Card/CardPinnedStrip'
import { fileHref } from '../components/Card/linksAndFilesItems'
import type { LinkItem } from '../components/Card/linksAndFilesItems'
import { buildKeyFacts, suggestedWeight, weightIsUnset } from '../utils/cardKeyFacts'
import { dimensionsNeedingAttention } from '../utils/dimensionChips'
import { setInstanceTimezone, instanceTimezone } from '../utils/instanceTimezone'
import { todayInTimezone } from '../utils/date'
import { pickOption } from './pickOption'
import { rememberCardDetailTab } from '../components/Card/cardDetailTabMemory'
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
  default: ({ value, onChange, className }: { value: string; onChange: (v: string) => void; className?: string }) => (
    <textarea data-testid="mention-textarea" className={className} value={value} onChange={(e) => onChange(e.target.value)} />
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

import { getCardAttachments, deleteCardAttachment, getCardComments, updateCard, addCardComment, getCardReferences } from '../api/cards'
import { findFilledAlert } from "./findAlert";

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

const dealField: CustomFieldDefinition = {
  id: 55, uid: 'cfuid000055', name: 'Deal value', field_type: 'text', choices: [], position: 0, show_on_card: true,
  is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {},
  threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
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

describe('buildKeyFacts (#1916)', () => {
  const input = (card: Card, board: BoardFull) => ({ card, board, userTimezone: 'UTC', userDateFormat: 'MM/DD/YYYY' })

  it('always has the column, and nothing else when the card has no assignee, due date or pinned value', () => {
    const facts = buildKeyFacts(input(makeCard(), makeBoard()))
    expect(facts.map((f) => f.key)).toEqual(['column'])
    expect(facts[0].label).toBe('Review, column. Go to Move')
  })

  it('flags an open past-due card overdue but not one in a done column (#2313)', () => {
    const open = buildKeyFacts(input(makeCard({ due_date: '2020-01-01' }), makeBoard())).find((f) => f.key === 'due')!
    expect(open.tone).toBe('danger')
    expect(open.label).toContain(', overdue')
    const board = makeBoard()
    board.columns = board.columns.map((c) => (c.id === 10 ? { ...c, is_done: true } : c))
    const done = buildKeyFacts(input(makeCard({ due_date: '2020-01-01' }), board)).find((f) => f.key === 'due')!
    expect(done.tone).toBeUndefined()
    expect(done.label).not.toContain('overdue')
    const archived = buildKeyFacts(input(makeCard({ due_date: '2020-01-01', archived_at: '2026-01-01T00:00:00Z' }), makeBoard())).find((f) => f.key === 'due')!
    expect(archived.tone).toBeUndefined()
  })

  it('appends the swimlane only when the board has more than one', () => {
    const board = makeBoard()
    board.swimlanes = [...board.swimlanes, { ...board.swimlanes[0], id: 21, uid: 'laneuid00002', name: 'Growth' }]
    const [column] = buildKeyFacts(input(makeCard(), board))
    expect(column.text).toBe('Review · Platform')
    expect(column.label).toBe('Review · Platform, column and swimlane. Go to Move')
  })

  it('orders assignee, due date, then pinned fields, and uses the first name', () => {
    const card = makeCard({
      assignee: alex,
      due_date: '2020-11-20',
      custom_field_values: [{ field_definition: 55, value: '$40k' }],
    })
    const facts = buildKeyFacts(input(card, makeBoard({ custom_field_definitions: [dealField] })))
    expect(facts.map((f) => f.key)).toEqual(['column', 'assignee', 'due', 'field-55'])
    expect(facts[1].text).toBe('Alex')
    expect(facts[1].label).toBe('Assignee: Alex Brown. Go to Assignee')
    expect(facts[2].label).toBe('Due 11/20/2020, overdue, November 20, 2020. Go to Due date')
    expect(facts[2].tone).toBe('danger')
    expect(facts[3].label).toBe('Deal value $40k. Go to Deal value')
  })

  it('never turns a pinned dimension into a raw-value fact (#1922)', () => {
    const dimension = { ...dealField, id: 57, name: 'Security', field_type: 'dropdown', choices: ['Pending'], is_dimension: true } as CustomFieldDefinition
    const card = makeCard({ custom_field_values: [{ field_definition: 55, value: '9000' }, { field_definition: 57, value: 'Pending' }] })
    const facts = buildKeyFacts(input(card, makeBoard({ custom_field_definitions: [dealField, dimension] })))
    const texts = facts.map((f) => f.text).join(' | ')
    expect(texts).toContain('Deal value')
    expect(texts).not.toContain('Security')
  })

  it('Due date off keeps an Overdue fact without the date, and drops an on-track due date (#2891)', () => {
    const off = { ...makeBoard(), card_sections: { due_date: false } as BoardFull['card_sections'] }
    const overdue = buildKeyFacts(input(makeCard({ due_date: '2020-01-15' }), off)).find((f) => f.key === 'due')
    expect(overdue).toMatchObject({ text: 'Overdue', label: 'Overdue', staticLabel: 'Overdue', tone: 'danger' })
    expect(buildKeyFacts(input(makeCard({ due_date: '2099-01-15' }), off)).find((f) => f.key === 'due')).toBeUndefined()
    expect(buildKeyFacts(input(makeCard({ due_date: '2099-01-15' }), makeBoard())).find((f) => f.key === 'due')).toBeDefined()
  })

  it('Relations off keeps a Blocked fact for a card blocked by another card (#2891)', () => {
    const off = { ...makeBoard(), card_sections: { relations: false } as BoardFull['card_sections'] }
    expect(buildKeyFacts(input(makeCard({ blocker_count: 1 }), off)).find((f) => f.key === 'blocked'))
      .toMatchObject({ target: 'relations', text: 'Blocked', label: 'Blocked by 1 card', staticLabel: 'Blocked by 1 card', tone: 'danger' })
    expect(buildKeyFacts(input(makeCard({ blocker_count: 3 }), off)).find((f) => f.key === 'blocked')?.label).toBe('Blocked by 3 cards')
    // Not blocked by a card: no fact. Relations on: the Relations section says it instead.
    expect(buildKeyFacts(input(makeCard(), off)).find((f) => f.key === 'blocked')).toBeUndefined()
    expect(buildKeyFacts(input(makeCard({ blocker_count: 1 }), makeBoard())).find((f) => f.key === 'blocked')).toBeUndefined()
  })

  it('produces no Readiness fact while the board has Dimensions off (#2891)', () => {
    const dimension = { ...dealField, id: 57, name: 'Security', field_type: 'dropdown', choices: ['Pending'], is_dimension: true } as CustomFieldDefinition
    const board = makeBoard({ custom_field_definitions: [dimension] })
    expect(buildKeyFacts(input(makeCard(), board)).map((f) => f.key)).toContain('readiness')
    const off = { ...board, card_sections: { dimensions: false } as BoardFull['card_sections'] }
    expect(buildKeyFacts(input(makeCard(), off)).map((f) => f.key)).not.toContain('readiness')
  })

  it('omits a pinned field with no value and an unpinned field with one', () => {
    const unpinned = { ...dealField, id: 56, name: 'Stage', show_on_card: false }
    const card = makeCard({ custom_field_values: [{ field_definition: 56, value: 'Won' }] })
    const facts = buildKeyFacts(input(card, makeBoard({ custom_field_definitions: [dealField, unpinned] })))
    expect(facts.map((f) => f.key)).toEqual(['column'])
  })

  it('carries a crossed threshold as the chip does: mark data plus the words in name and title (#1122)', () => {
    const spend = {
      ...dealField, name: 'Spend', field_type: 'number' as const, number_prefix: '$', number_decimals: 0, number_style: 'plain' as const,
      threshold_direction: 'above' as const, threshold_warn: 5000, threshold_alert: 6000,
    }
    const card = makeCard({ custom_field_values: [{ field_definition: 55, value: '6100' }] })
    const [, fact] = buildKeyFacts(input(card, makeBoard({ custom_field_definitions: [spend] })))
    expect(fact.threshold).toEqual({ level: 'alert', side: 'above' })
    expect(fact.label).toBe('Spend $6,100, Alert: at or above $6,000. Go to Spend')
    expect(fact.staticLabel).toBe('Spend: $6,100, Alert: at or above $6,000')
    expect(fact.title).toBe('Spend: $6,100 (Alert: at or above $6,000)')

    render(<CardKeyFacts facts={[fact]} onJump={vi.fn()} />)
    const button = screen.getByRole('button', { name: /Alert: at or above \$6,000/ })
    expect(button.querySelector('svg[data-threshold-mark="alert"]')).toHaveAttribute('aria-hidden', 'true')
  })

  it('phone rows (#2905): one full-width 48px row per fact, nothing collapsed into +N', () => {
    const facts = buildKeyFacts(input(makeCard({ due_date: '2999-01-01' }), makeBoard()))
    expect(facts.length).toBeGreaterThan(1)
    render(<CardKeyFacts facts={facts} onJump={vi.fn()} rows />)
    const list = screen.getByRole('list', { name: 'Key facts' })
    expect(list.className).toContain('flex-col')
    const buttons = within(list).getAllByRole('button')
    expect(buttons).toHaveLength(facts.length)
    buttons.forEach((b) => { expect(b.className).toContain('min-h-12'); expect(b.className).toContain('w-full') })
    expect(within(list).queryByText(/^\+\d/)).toBeNull()
  })

  it('leaves a pinned value short of its threshold unmarked (#1122)', () => {
    const spend = { ...dealField, field_type: 'number' as const, threshold_direction: 'above' as const, threshold_warn: 50 }
    const card = makeCard({ custom_field_values: [{ field_definition: 55, value: '10' }] })
    const [, fact] = buildKeyFacts(input(card, makeBoard({ custom_field_definitions: [spend] })))
    expect(fact.threshold).toBeUndefined()
    expect(fact.label).toBe('Deal value 10. Go to Deal value')
    render(<CardKeyFacts facts={[fact]} onJump={vi.fn()} />)
    expect(document.querySelector('svg[data-threshold-mark]')).toBeNull()
  })
})

describe('CardKeyFacts overflow (#1916)', () => {
  const facts = Array.from({ length: 5 }, (_, i) => ({
    key: `f${i}`, target: 'assignee' as const, text: `Fact ${i}`, label: `Fact ${i}. Go to X`, staticLabel: `Fact ${i}`,
  }))
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')

  beforeEach(() => {
    // Two facts per line: the 5 facts span three lines.
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        // +N follows the last visible chip, so it sits on the line after it.
        if (this.dataset.factMore !== undefined) {
          const visible = [...(this.parentElement?.querySelectorAll<HTMLElement>('[data-fact-index]') ?? [])].filter((el) => !el.hidden).length
          return 20 * Math.floor(visible / 2)
        }
        return 20 * Math.floor(Number(this.dataset.factIndex ?? 0) / 2)
      },
    })
  })
  afterEach(() => {
    if (original) Object.defineProperty(HTMLElement.prototype, 'offsetTop', original)
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetTop
  })

  it('collapses what does not fit on two lines into a +N button and expands in place', async () => {
    render(<CardKeyFacts facts={facts} onJump={vi.fn()} />)
    const more = await screen.findByRole('button', { name: '+2 more facts' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: 'Fact 3. Go to X' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Fact 2. Go to X' })).toBeInTheDocument()

    await userEvent.click(more)
    const less = screen.getByRole('button', { name: 'Show fewer' })
    expect(less).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Fact 4. Go to X' })).toBeInTheDocument()
  })

  it('collapses again when the fact list changes (a card swap)', async () => {
    const { rerender } = render(<CardKeyFacts facts={facts} onJump={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: '+2 more facts' }))
    expect(screen.getByRole('button', { name: 'Show fewer' })).toBeInTheDocument()
    rerender(<CardKeyFacts facts={facts.map((f) => ({ ...f, text: `${f.text}!` }))} onJump={vi.fn()} />)
    expect(await screen.findByRole('button', { name: '+2 more facts' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows no +N when everything fits', () => {
    render(<CardKeyFacts facts={facts.slice(0, 4)} onJump={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /more fact/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(4)
  })

  it('does not count a 1px-taller assignee chip as its own line (offsets 9,8,9,41,41 are two lines)', () => {
    const tops = [9, 8, 9, 41, 41]
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) { return tops[Number(this.dataset.factIndex ?? 0)] },
    })
    render(<CardKeyFacts facts={facts} onJump={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /more fact/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    expect(document.querySelectorAll('li[hidden]')).toHaveLength(0)
  })

  it('counts the leading Review button as a line start: a wrapped button leaves room for one line of facts (#3198)', () => {
    // The leading button sits on line one and the facts wrap below it: 20,20,40,40,60 are lines two, two, three...
    const tops = [20, 20, 40, 40, 60]
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.factLeading !== undefined) return 0
        if (this.dataset.factMore !== undefined) return 20
        return tops[Number(this.dataset.factIndex ?? 0)]
      },
    })
    render(<CardKeyFacts facts={facts} onJump={vi.fn()} leading={<button type="button">Review</button>} />)
    // Only the two facts on line two stay; measured without the leading li, four would (and the row would use three lines).
    expect(document.querySelectorAll('li[data-fact-index]:not([hidden])')).toHaveLength(2)
  })

  it('shrinks the visible count until +N sits on line two or earlier', async () => {
    const tops = [0, 0, 20, 20, 40]
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.factMore !== undefined) {
          // +N follows the last visible chip: with 3 visible it wraps to line 3.
          const visible = [...(this.parentElement?.querySelectorAll<HTMLElement>('[data-fact-index]') ?? [])].filter((el) => !el.hidden).length
          return visible >= 3 ? 40 : 20
        }
        return tops[Number(this.dataset.factIndex ?? 0)]
      },
    })
    render(<CardKeyFacts facts={facts} onJump={vi.fn()} />)
    expect(await screen.findByRole('button', { name: '+3 more facts' })).toBeInTheDocument()
    expect(document.querySelectorAll('li[hidden]')).toHaveLength(3)
  })

  it('hides only as many facts as needed: one more fits when +N still lands on line two', async () => {
    // Fact 0-2 on line 0-1, 3 and 4 on line 2; +N sits right after the last visible fact.
    const tops = [0, 0, 0, 20, 40]
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.factMore !== undefined) {
          const visible = [...(this.parentElement?.querySelectorAll<HTMLElement>('[data-fact-index]') ?? [])].filter((el) => !el.hidden).length
          return visible >= 5 ? 40 : 20
        }
        return tops[Number(this.dataset.factIndex ?? 0)]
      },
    })
    render(<CardKeyFacts facts={facts} onJump={vi.fn()} />)
    // Four facts fit on two lines and +N shares line two with fact 3: only one hidden.
    expect(await screen.findByRole('button', { name: '+1 more fact' })).toBeInTheDocument()
    expect(document.querySelectorAll('li[hidden]')).toHaveLength(1)
  })

  it('collapses to one line plus +N when maxLines is 1', async () => {
    render(<CardKeyFacts facts={facts} maxLines={1} onJump={vi.fn()} />)
    expect(await screen.findByRole('button', { name: '+4 more facts' })).toBeInTheDocument()
    expect(document.querySelectorAll('li[hidden]')).toHaveLength(4)
  })

  it('renders nothing for an empty list', () => {
    const { container } = render(<CardKeyFacts facts={[]} onJump={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('CardDetail key facts (#1916)', () => {
  let scrollIntoView: ReturnType<typeof vi.fn>
  beforeEach(() => {
    vi.clearAllMocks()
    rememberCardDetailTab('details')
    scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView as unknown as typeof Element.prototype.scrollIntoView
  })

  const richCard = () => makeCard({
    assignee: alex,
    due_date: '2999-01-01',
    custom_field_values: [{ field_definition: 55, value: '$40k' }],
  })
  const richBoard = (overrides: Partial<BoardFull> = {}) => makeBoard({ custom_field_definitions: [dealField], ...overrides })
  const facts = () => screen.getByRole('list', { name: 'Key facts' })

  it('renders the column fact and the unset owner and due date for a bare card', () => {
    render(<CardDetail {...baseProps()} onMoveCard={vi.fn()} />)
    // #2905: an unset owner and due date read as set buttons for an editor, never as nothing.
    expect(within(facts()).getAllByRole('listitem')).toHaveLength(3)
    expect(within(facts()).getByRole('button', { name: 'Add due date' })).toBeInTheDocument()
    expect(within(facts()).getByRole('button', { name: /^Move card: in Review/ })).toBeInTheDocument()
  })

  it('jumps to Assignee: scrolls to the top of the section and focuses its first control', async () => {
    render(<CardDetail {...{ ...baseProps(), card: richCard(), board: richBoard() }} />)
    await userEvent.click(within(facts()).getByRole('button', { name: 'Assignee: Alex Brown. Go to Assignee' }))
    const section = document.querySelector('[data-fact-section="assignee"]') as HTMLElement
    await waitFor(() => expect(section.contains(document.activeElement)).toBe(true))
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' })
  })

  it('scrolls instantly under prefers-reduced-motion', async () => {
    const mm = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })
    vi.stubGlobal('matchMedia', mm)
    window.matchMedia = mm as unknown as typeof window.matchMedia
    try {
      render(<CardDetail {...{ ...baseProps(), card: richCard(), board: richBoard() }} />)
      await userEvent.click(within(facts()).getByRole('button', { name: /Go to Due date/ }))
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'auto' }))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('jumps to Due date and focuses the date input', async () => {
    render(<CardDetail {...{ ...baseProps(), card: richCard(), board: richBoard() }} />)
    await userEvent.click(within(facts()).getByRole('button', { name: /Go to Due date/ }))
    await waitFor(() => expect(screen.getByLabelText('Due date', { selector: 'input' })).toHaveFocus())
  })

  it('switches back to Card from another tab, then focuses the field', async () => {
    render(<CardDetail {...{ ...baseProps(), card: richCard(), board: richBoard() }} />)
    await userEvent.click(screen.getByRole('tab', { name: /^Comments and history/ }))
    expect(screen.getByRole('tab', { name: /^Comments and history/ })).toHaveAttribute('aria-selected', 'true')
    await userEvent.click(within(facts()).getByRole('button', { name: /Go to Assignee/ }))
    expect(screen.getByRole('tab', { name: 'Card' })).toHaveAttribute('aria-selected', 'true')
    const section = document.querySelector('[data-fact-section="assignee"]') as HTMLElement
    await waitFor(() => expect(section.contains(document.activeElement)).toBe(true))
  })

  it('opens a collapsed Custom fields section for a pinned fact and focuses that field', async () => {
    render(<CardDetail {...{ ...baseProps(), card: richCard(), board: richBoard() }} />)
    await userEvent.click(screen.getByRole('button', { name: /Custom fields/ }))
    expect(document.querySelector('[data-fact-section="field:55"]')).toBeNull()
    await userEvent.click(within(facts()).getByRole('button', { name: 'Deal value $40k. Go to Deal value' }))
    const section = await waitFor(() => {
      const el = document.querySelector('[data-fact-section="field:55"]') as HTMLElement
      expect(el).not.toBeNull()
      return el
    })
    await waitFor(() => expect(section.contains(document.activeElement)).toBe(true))
  })

  it('opens the Move popover from the Column fact, with focus inside it', async () => {
    const onMoveCard = vi.fn()
    render(<CardDetail {...{ ...baseProps(), card: richCard(), board: richBoard() }} onMoveCard={onMoveCard} />)
    await userEvent.click(within(facts()).getByRole('button', { name: /^Move card: in Review/ }))
    const popover = document.querySelector('[data-move-popover]') as HTMLElement
    expect(popover).not.toBeNull()
    await waitFor(() => expect(popover.contains(document.activeElement)).toBe(true))
  })

  it('returns focus to the Column fact when Move, opened from it, closes with Escape', async () => {
    render(<CardDetail {...{ ...baseProps(), card: richCard(), board: richBoard() }} onMoveCard={vi.fn()} />)
    const fact = within(facts()).getByRole('button', { name: /^Move card: in Review/ })
    await userEvent.click(fact)
    await waitFor(() => expect(document.querySelector('[data-move-popover]')).not.toBeNull())
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(document.querySelector('[data-move-popover]')).toBeNull())
    expect(fact).toHaveFocus()
  })

  it('keeps navigating for a read-only viewer; the Column fact is plain text with nothing to open', async () => {
    render(<CardDetail {...{ ...baseProps(), card: richCard(), board: richBoard({ current_user_role: 'viewer' }) }} onMoveCard={vi.fn()} />)
    expect(within(facts()).queryByRole('button', { name: /Column/ })).not.toBeInTheDocument()
    expect(within(facts()).getByLabelText('Review, column')).toBeInTheDocument()
    await userEvent.click(within(facts()).getByRole('button', { name: /Go to Due date/ }))
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    const section = document.querySelector('[data-fact-section="due"]') as HTMLElement
    expect(section.contains(document.activeElement)).toBe(true)
  })

  describe('as a viewer (read-only sections)', () => {
    const viewerBoard = () => richBoard({ current_user_role: 'viewer' })

    it('jumping via Assignee leaves focus inside the section even though its control is disabled', async () => {
      render(<CardDetail {...baseProps()} card={richCard()} board={viewerBoard()} />)
      await userEvent.click(within(facts()).getByRole('button', { name: 'Assignee: Alex Brown. Go to Assignee' }))
      const section = document.querySelector<HTMLElement>('[data-fact-section="assignee"]')!
      await waitFor(() => expect(section.contains(document.activeElement)).toBe(true))
      expect(document.activeElement).not.toBe(document.body)
    })

    it('jumping via a pinned field (no control for a viewer) focuses the section', async () => {
      render(<CardDetail {...baseProps()} card={richCard()} board={viewerBoard()} />)
      await userEvent.click(within(facts()).getByRole('button', { name: /Go to Deal value/ }))
      const section = document.querySelector<HTMLElement>('[data-fact-section="field:55"]')!
      await waitFor(() => expect(section.contains(document.activeElement)).toBe(true))
    })
  })
})

describe('CardDetail section counts (#1916)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    rememberCardDetailTab('details')
  })
  const attachment = (id: number) => ({ id, filename: `f${id}.png`, size: 1024, url: `/f/${id}`, uploaded_by: alex, uploaded_at: '2026-01-01T00:00:00Z' })

  it('hides the Links and files count while loading, then shows it, zero included', async () => {
    let resolve!: (v: unknown[]) => void
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((r) => { resolve = r }))
    render(<CardDetail {...baseProps()} />)
    expect(screen.queryByTestId('links-files-count')).not.toBeInTheDocument()
    await act(async () => { resolve([]) })
    expect(await screen.findByTestId('links-files-count')).toHaveTextContent('0')
  })

  it('updates the Links and files count live after a remove', async () => {
    ;(getCardAttachments as ReturnType<typeof vi.fn>).mockResolvedValueOnce([attachment(1), attachment(2)])
    ;(deleteCardAttachment as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    render(<CardDetail {...baseProps()} />)
    expect(await screen.findByText('f1.png')).toBeInTheDocument()
    expect(screen.getByTestId('links-files-count')).toHaveTextContent('2')
    // Links and files starts collapsed (#3175); its count is on the heading meanwhile.
    await waitFor(() => expect(screen.getByTestId('card-section-toggle-links')).toHaveTextContent('Links and files (2)'))
    fireEvent.click(screen.getByTestId('card-section-toggle-links'))
    fireEvent.click(screen.getByRole('button', { name: 'More actions for f1.png' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
    await waitFor(() => expect(screen.getByTestId('links-files-count')).toHaveTextContent('1'))
  })

  it('shows "Relations 0" for an editor once loaded, and leaves the Checklist header alone', async () => {
    render(<CardDetail {...baseProps()} />)
    expect(await screen.findByTestId('card-section-count-relations')).toHaveTextContent('0')
    // #445 owns the Checklist header: no count when there are no items.
    // An empty checklist collapses into the Add row (#3305); its header appears on add.
    fireEvent.click(screen.getByRole('button', { name: 'Checklist' }))
    expect((await screen.findByRole('button', { name: 'Checklist', expanded: true })).textContent).toBe('Checklist')
  })

  it('keeps the Comments and history tab count unknown while loading', async () => {
    let resolve!: (v: unknown[]) => void
    ;(getCardComments as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((r) => { resolve = r }))
    render(<CardDetail {...baseProps()} />)
    expect(screen.queryByTestId('card-tab-count-comments')).not.toBeInTheDocument()
    await act(async () => { resolve([]) })
    expect(await screen.findByTestId('card-tab-count-comments')).toHaveTextContent('0')
  })
})

describe('CardDetail field set branch (#2570)', () => {
  const fieldSet = { id: 1, uid: 'fsuid1', name: 'Deal', description: null, position: 0, default_size: 'expanded' as const, scope: 'all' as const, swimlanes: [], field_ids: [55], created_at: '' }
  const other: CustomFieldDefinition = { ...dealField, id: 56, uid: 'cfuid000056', name: 'Notes', position: 1 }

  it('renders the flat Custom fields section when the board has no sets', () => {
    render(<CardDetail {...baseProps()} board={makeBoard({ custom_field_definitions: [dealField], custom_field_sets: [] })} />)
    expect(screen.getByRole('button', { name: /Custom fields/ })).toBeInTheDocument()
    expect(screen.queryByTestId('field-set-blocks')).toBeNull()
  })

  it('renders field set blocks for one set, and saving a field sends only that field (#3491)', async () => {
    vi.mocked(updateCard).mockResolvedValue(makeCard())
    render(<CardDetail {...baseProps()} card={makeCard({ custom_field_values: [{ field_definition: 55, value: 'old' }, { field_definition: 56, value: 'keep' }] })}
      board={makeBoard({ custom_field_definitions: [dealField, other], custom_field_sets: [fieldSet] })} />)
    expect(screen.getByTestId('field-set-blocks')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Custom fields/ })).toBeNull()
    const input = within(screen.getByTestId('field-set-fsuid1')).getByRole('textbox')
    // One change event: the field saves 600 ms after the last edit, so clearing and then typing can save "" on a slow runner.
    fireEvent.change(input, { target: { value: 'big' } })
    fireEvent.blur(input)
    await waitFor(() => expect(updateCard).toHaveBeenCalled())
    expect(vi.mocked(updateCard).mock.calls[0][2]).toEqual({ custom_field_values: [{ field_definition: 55, value: 'big' }] })
  })

  it('keeps focus inside the field when a viewer jumps to a field in a set', async () => {
    Element.prototype.scrollIntoView = vi.fn() as unknown as typeof Element.prototype.scrollIntoView
    render(<CardDetail {...baseProps()} card={makeCard({ custom_field_values: [{ field_definition: 55, value: '$40k' }] })}
      board={makeBoard({ custom_field_definitions: [dealField, other], custom_field_sets: [fieldSet], current_user_role: 'viewer' })} />)
    await userEvent.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: /Go to Deal value/ }))
    await waitFor(() => {
      const section = document.querySelector<HTMLElement>('[data-fact-section="field:55"]')
      expect(section?.contains(document.activeElement)).toBe(true)
    })
  })
})

describe('one "today" for needs-attention (#2617, #2313)', () => {
  afterEach(() => setInstanceTimezone('UTC'))

  it('counts the same overdue dimension on the card face and in Readiness when the user and instance dates differ', () => {
    // 20:00 UTC on Nov 28 is still Nov 28 in Los Angeles but already Nov 29 in Auckland.
    const now = new Date('2026-11-28T20:00:00Z')
    setInstanceTimezone('Pacific/Auckland')
    const dimension = {
      ...dealField, id: 57, name: 'Security', field_type: 'dropdown', choices: ['Pending', 'Approved'],
      is_dimension: true, position: 0, choice_resolutions: { Approved: 'satisfied' },
    } as unknown as CustomFieldDefinition
    const card = makeCard({
      custom_field_values: [{ field_definition: 57, value: 'Pending' }],
      dimension_plans: [{ field_id: 57, owner: null, next_action: '', target_date: '2026-11-28', updated_at: '' }],
    } as Partial<Card>)
    const board = makeBoard({ custom_field_definitions: [dimension] })
    const face = dimensionsNeedingAttention(card, board.custom_field_definitions, todayInTimezone(instanceTimezone(), now))
    const readiness = buildKeyFacts({ card, board, userTimezone: 'America/Los_Angeles', userDateFormat: 'MM/DD/YYYY', now })
      .find((f) => f.key === 'readiness')!
    expect(face).toEqual(['Security'])
    expect(readiness.tone).toBe('warning')
    expect(readiness.label).toContain('needs attention')
  })
})

// #2571: the card's column still requires a field.
describe('CardDetail entry requirements (#2571)', () => {
  const requiring = (over: Partial<BoardFull> = {}) => makeBoard({
    columns: [
      { id: 10, uid: 'coluid000001', name: 'Review', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null,
        entry_enforcement: 'block', entry_requirements: [{ uid: 'r1', field_uid: dealField.uid, field_set_uid: null, operator: 'filled', operand: null, position: 0 }] },
    ],
    custom_field_definitions: [dealField], custom_field_sets: [],
    ...over,
  })

  it('opens the flat Custom fields section and marks the unmet field, under the count line', () => {
    render(<CardDetail {...baseProps()} board={requiring()} />)
    expect(screen.getByTestId('card-entry-status')).toHaveTextContent('1 entry requirement for Review not met')
    expect(screen.getByRole('button', { name: /Custom fields/, expanded: true })).toBeInTheDocument()
    expect(screen.getByTestId('required-to-enter')).toHaveTextContent('Required to enter Review')
  })

  it('passes the unmet field to the field set blocks', () => {
    localStorage.clear()
    const fieldSet = { id: 1, uid: 'fsuid1', name: 'Deal', description: null, position: 0, default_size: 'collapsed' as const, scope: 'all' as const, swimlanes: [], field_ids: [dealField.id], created_at: '' }
    render(<CardDetail {...baseProps()} board={requiring({ custom_field_sets: [fieldSet] })} />)
    // A size an earlier test stored would override the set's default.
    expect(screen.getByTestId('field-set-required')).toHaveTextContent(`Required to enter Review: ${dealField.name}`)
  })

  // A Warn column lets the card in, so "Required to enter" would be untrue there (#2974).
  it('says "Needed for" on a column that only warns, on the field and in a set summary', () => {
    const warns = requiring()
    warns.columns[0].entry_enforcement = 'warn'
    const { unmount } = render(<CardDetail {...baseProps()} board={warns} />)
    expect(screen.getByTestId('required-to-enter')).toHaveTextContent(/^Needed for Review$/)
    unmount()
    localStorage.clear()
    const fieldSet = { id: 1, uid: 'fsuid1', name: 'Deal', description: null, position: 0, default_size: 'collapsed' as const, scope: 'all' as const, swimlanes: [], field_ids: [dealField.id], created_at: '' }
    render(<CardDetail {...baseProps()} board={{ ...warns, custom_field_sets: [fieldSet] }} />)
    expect(screen.getByTestId('field-set-required')).toHaveTextContent(`Needed for Review: ${dealField.name}`)
  })

  it('says "Required to enter" on a hard column', () => {
    const hard = requiring()
    hard.columns[0].entry_enforcement = 'hard'
    render(<CardDetail {...baseProps()} board={hard} />)
    expect(screen.getByTestId('required-to-enter')).toHaveTextContent(/^Required to enter Review$/)
  })

  it('marks nothing once the field is filled', () => {
    render(<CardDetail {...baseProps()} card={makeCard({ custom_field_values: [{ field_definition: dealField.id, value: 'x' }] })} board={requiring()} />)
    expect(screen.queryByTestId('card-entry-status')).toBeNull()
    expect(screen.queryByTestId('required-to-enter')).toBeNull()
  })
})

describe('CardDetail check value (#3491)', () => {
  it('saves only the picked check, and Custom fields then shows the same value', async () => {
    const security = {
      ...dealField, id: 57, uid: 'dimuid57', name: 'Security', field_type: 'dropdown', choices: ['Pending', 'Approved'],
      is_dimension: true, position: 0, choice_resolutions: { Approved: 'satisfied' },
    } as unknown as CustomFieldDefinition
    const props = baseProps()
    vi.mocked(updateCard).mockResolvedValueOnce({ ...props.card, version: (props.card.version ?? 1) + 1, custom_field_values: [{ field_definition: 57, value: 'Approved' }] } as Card)
    render(<CardDetail {...props} board={makeBoard({ custom_field_definitions: [security], custom_field_sets: [] })} />)
    await act(async () => {})
    pickOption(screen.getByRole('combobox', { name: 'Not set, Value of Security' }), 'Approved')
    await screen.findByText('Value saved')
    expect(updateCard).toHaveBeenCalledWith(1, props.card.id, { custom_field_values: [{ field_definition: 57, value: 'Approved' }] })
    if (!document.querySelector('[data-fact-section="field:57"]')) fireEvent.click(screen.getByRole('button', { name: /^Custom fields/ }))
    expect(document.querySelector('[data-fact-section="field:57"]')).toHaveTextContent('Approved')
  })
})

describe('buildKeyFacts in a split stage (#3082)', () => {
  const input = (card: Card, board: BoardFull) => ({ card, board, userTimezone: 'UTC', userDateFormat: 'MM/DD/YYYY' })
  const split = () => {
    const board = makeBoard()
    board.columns = [
      { ...board.columns[0], name: 'Build', sub_columns: [{ id: 1, uid: 'a', name: 'Doing', position: 0 }, { id: 2, uid: 'b', name: 'Review', position: 1 }] },
      board.columns[1],
    ]
    return board
  }

  it('names the sub-column the card is in', () => {
    const [column] = buildKeyFacts(input(makeCard({ gates_passed: 1 }), split()))
    expect(column.text).toBe('Build · Review')
    expect(column.label).toBe('Build · Review, column and sub-column. Go to Move')
  })

  it('reads the first sub-column with no gates passed, ahead of the swimlane', () => {
    const board = split()
    board.swimlanes = [...board.swimlanes, { ...board.swimlanes[0], id: 21, uid: 'laneuid00002', name: 'Growth' }]
    const [column] = buildKeyFacts(input(makeCard(), board))
    expect(column.text).toBe('Build · Doing · Platform')
    expect(column.staticLabel).toBe('Build · Doing · Platform, column, sub-column and swimlane')
  })
})

describe('CardDetail Card tab composer, R, V and the move control (#3198)', () => {
  const me: User = { ...alex, id: 5, username: 'me', display_name: 'Me Myself', first_name: 'Me', last_name: 'Myself' }
  const assigned = () => makeCard({ assignee: alex })
  const board = (role: BoardFull['current_user_role'], withAlex = true) => makeBoard({
    current_user_role: role,
    members: [{ id: 5, user: me, role: (role ?? 'member') as never, is_moderator: false, joined_at: '' }, ...(withAlex ? [{ id: 7, user: alex, role: 'member' as const, is_moderator: false, joined_at: '' }] : [])],
  })
  const facts = () => screen.getByRole('list', { name: 'Key facts' })
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    rememberCardDetailTab('details')
    Element.prototype.scrollIntoView = vi.fn() as unknown as typeof Element.prototype.scrollIntoView
  })
  const renderCard = (props: Record<string, unknown> = {}) =>
    render(<CardDetail {...baseProps()} currentUser={me} onMoveCard={vi.fn()} {...props} />)

  it('a Member who can move sees the Review ▾ button and no column fact', () => {
    renderCard({ board: board('member') })
    const button = within(facts()).getByRole('button', { name: 'Move card: in Review' })
    expect(button).toHaveTextContent(/^Review$/)
    expect(button.querySelector('svg')).not.toBeNull()
    expect(within(facts()).queryByRole('button', { name: /Go to Move/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('card-move-refused')).not.toBeInTheDocument()
  })

  it('Viewers see the column as plain text: no button, no sentence', () => {
    renderCard({ board: board('viewer'), card: assigned() })
    expect(screen.queryByRole('button', { name: /^Move card: in / })).not.toBeInTheDocument()
    expect(within(facts()).getByRole('group', { name: 'Review, column' })).toBeInTheDocument()
    expect(screen.queryByTestId('card-move-refused')).not.toBeInTheDocument()
  })

  it('Collaborators see the column as plain text: no Review ▾ button, no sentence', () => {
    renderCard({ board: board('collaborator') })
    expect(screen.queryByRole('button', { name: /^Move card: in / })).not.toBeInTheDocument()
    expect(within(facts()).getByRole('group', { name: 'Review, column' })).toBeInTheDocument()
    expect(screen.queryByTestId('card-move-refused')).not.toBeInTheDocument()
  })

  it('hides the key facts and the posted line while the on-screen keyboard is up; the composer stays', async () => {
    const vv = { height: 800, addEventListener: vi.fn(), removeEventListener: vi.fn() }
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
    const originalMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never
    try {
      vv.height = 480
      vi.mocked(getCardComments).mockResolvedValueOnce([{ id: 2, body: 'newest', author: alex, created_at: '2026-01-02T00:00:00Z', updated_at: '', imported_from_username: null }] as never)
      renderCard({ board: board('member') })
      expect(screen.getByTestId('card-tab-composer')).toBeInTheDocument()
      expect(screen.queryByRole('list', { name: 'Key facts' })).not.toBeInTheDocument()
      await new Promise((r) => setTimeout(r, 0))
      expect(screen.queryByTestId('card-tab-composer-echo')).not.toBeInTheDocument()
    } finally {
      window.matchMedia = originalMatchMedia
      Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true })
    }
  })

  it('a Member who cannot move another person\'s card gets text and the sentence naming the assignee', () => {
    renderCard({ board: board('member'), card: assigned() })
    expect(screen.queryByRole('button', { name: /^Move card: in / })).not.toBeInTheDocument()
    expect(within(facts()).getByRole('group', { name: 'Review, column' })).toBeInTheDocument()
    expect(screen.getByTestId('card-move-refused')).toHaveTextContent('Assigned to Alex Brown. Ask Alex Brown or a board admin to move it.')
  })

  it('names a board admin only when the assignee can no longer be assigned', () => {
    renderCard({ board: board('member', false), card: assigned() })
    expect(screen.getByTestId('card-move-refused')).toHaveTextContent(/^Ask a board admin to move it\.$/)
  })

  it('V opens the Move list from anywhere on the sheet, never from a text field', async () => {
    const user = userEvent.setup()
    renderCard({ board: board('member') })
    await user.keyboard('v')
    expect(document.querySelector('[data-move-popover]')).not.toBeNull()
  })

  it('V does nothing without the button, and not while typing', async () => {
    const user = userEvent.setup()
    const { unmount } = renderCard({ board: board('member'), card: assigned() })
    await user.keyboard('v')
    expect(document.querySelector('[data-move-popover]')).toBeNull()
    unmount()
    renderCard({ board: board('member') })
    await user.click(screen.getByTestId('mention-textarea'))
    await user.keyboard('v')
    expect(document.querySelector('[data-move-popover]')).toBeNull()
    expect(screen.getByTestId('mention-textarea')).toHaveValue('v')
  })

  it('R focuses the pinned composer; typed text and modifiers are left alone', async () => {
    const user = userEvent.setup()
    renderCard({ board: board('member') })
    const box = screen.getByTestId('mention-textarea')
    expect(box).not.toHaveFocus()
    await user.keyboard('{Control>}r{/Control}')
    expect(box).not.toHaveFocus()
    await user.keyboard('r')
    expect(box).toHaveFocus()
    expect(box).toHaveValue('')
    await user.keyboard('r')
    expect(box).toHaveValue('r')
  })

  it('nothing else consumes R while the sheet is open: a board shortcut listener never sees it', async () => {
    const user = userEvent.setup()
    const seen = vi.fn()
    const onDoc = (e: KeyboardEvent) => { if (e.key === 'r') seen(e.defaultPrevented) }
    document.addEventListener('keydown', onDoc)
    renderCard({ board: board('member') })
    await user.keyboard('r')
    document.removeEventListener('keydown', onDoc)
    // Handled by the sheet (focus moved), reaching the document already prevented.
    expect(screen.getByTestId('mention-textarea')).toHaveFocus()
    expect(seen).toHaveBeenCalledWith(true)
  })

  it('a comment\'s age keeps ticking while the open card sits idle (#3375)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date('2026-01-02T00:00:30Z') })
    try {
      vi.mocked(getCardComments).mockResolvedValueOnce([{ id: 2, body: 'newest', author: alex, created_at: '2026-01-02T00:00:00Z', updated_at: '', imported_from_username: null }] as never)
      const { unmount } = render(<CardDetail {...baseProps()} />)
      await act(async () => { fireEvent.click(screen.getByRole('tab', { name: /Comments/ })) })
      const age = () => document.querySelector('[data-comment-id="2"]')
      await waitFor(() => expect(age()).toHaveTextContent('just now'))
      act(() => { vi.advanceTimersByTime(5 * 60_000) })
      expect(age()).toHaveTextContent('5m ago')
      unmount()
    } finally { vi.useRealTimers() }
  })

  it('one draft, two boxes: text typed on the Card tab shows in Comments and history', async () => {
    const user = userEvent.setup()
    renderCard({ board: board('member') })
    await user.type(screen.getByTestId('mention-textarea'), 'note to self')
    await user.click(screen.getByRole('tab', { name: /Comments/ }))
    expect(screen.getByTestId('mention-textarea')).toHaveValue('note to self')
  })

  it('posting from the Card tab clears the draft, says so and links to the thread', async () => {
    const user = userEvent.setup()
    vi.mocked(addCardComment).mockResolvedValueOnce({ id: 9, body: 'shipped it', author: me as never, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', imported_from_username: null } as never)
    renderCard({ board: board('member') })
    const composer = screen.getByTestId('card-tab-composer')
    await user.type(within(composer).getByTestId('mention-textarea'), 'shipped it')
    await user.click(within(composer).getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(screen.getByTestId('card-tab-composer-echo')).toHaveTextContent('Posted · You, just now:shipped it·All 1 comment'))
    expect(within(composer).getByTestId('mention-textarea')).toHaveValue('')
    const status = composer.querySelector('[role="status"].sr-only')
    expect(status).toHaveTextContent(/^Comment posted$/)
    // A coarse-pointer tablet at any width keeps the 44px target on every new control (#3198).
    expect(within(composer).getByTestId('mention-textarea').className).toContain('[@media(pointer:coarse)]:min-h-11')
    expect(within(composer).getByRole('button', { name: 'Post' }).className).toContain('[@media(pointer:coarse)]:min-h-11')
    expect(screen.getByRole('button', { name: 'All 1 comment' }).className).toContain('[@media(pointer:coarse)]:min-h-11')
    await user.click(screen.getByRole('button', { name: 'All 1 comment' }))
    expect(screen.getByRole('tab', { name: /Comments/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('mention-textarea')).toHaveValue('')
  })

  it('shows the latest comment above the composer before anything is posted', async () => {
    vi.mocked(getCardComments).mockResolvedValueOnce([{ id: 1, body: 'older', author: alex, created_at: '2026-01-01T00:00:00Z', updated_at: '', imported_from_username: null }, { id: 2, body: 'newest', author: alex, created_at: '2026-01-02T00:00:00Z', updated_at: '', imported_from_username: null }] as never)
    renderCard({ board: board('member') })
    await waitFor(() => expect(screen.getByTestId('card-tab-composer-echo')).toHaveTextContent('Alex Brown:newest'))
  })

  it('no composer for a viewer, and none on the Comments tab pinned twice', async () => {
    const { unmount } = renderCard({ board: board('viewer') })
    expect(screen.queryByTestId('card-tab-composer')).not.toBeInTheDocument()
    unmount()
    rememberCardDetailTab('comments')
    renderCard({ board: board('member') })
    expect(screen.queryByTestId('card-tab-composer')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('mention-textarea')).toHaveLength(1)
  })
})

// #2905 W1: the first screen's Weight and Priority facts, empty-fact buttons and the Pinned strip.
describe('first-screen facts and Pinned strip (#2905)', () => {
  const limited = (over: Partial<BoardFull> = {}) => makeBoard({
    enforce_weight_limits: true,
    columns: [
      { id: 10, uid: 'coluid000001', name: 'Review', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: 20, allow_card_creation: true, is_done: false, policy: null },
      { id: 11, uid: 'coluid000002', name: 'Done', position: 1, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: true, policy: null },
    ],
    ...over,
  })
  const build = (card: Card, board: BoardFull, extra: Partial<Parameters<typeof buildKeyFacts>[0]> = {}) =>
    buildKeyFacts({ card, board, userTimezone: 'UTC', userDateFormat: 'MM/DD/YYYY', ...extra })

  it('shows Weight only with an active weight limit, and Priority only when chosen', () => {
    const card = makeCard({ weight: 5, priority: 'high' })
    expect(build(card, makeBoard()).map((f) => f.key)).toEqual(['column', 'priority'])
    const withLimit = build(card, limited(), { weightLimitActive: true })
    expect(withLimit.map((f) => f.key)).toEqual(['column', 'weight', 'priority'])
    expect(withLimit[1]).toMatchObject({ text: 'Weight 5', label: 'Weight: 5. Go to Weight', target: 'weight' })
    expect(withLimit[2]).toMatchObject({ text: 'Priority High', tone: 'warning', target: 'priority' })
    expect(build(makeCard({ priority: 'urgent' }), makeBoard()).find((f) => f.key === 'priority')?.tone).toBe('danger')
  })

  it('leaves Weight and Priority out when their board switches are off', () => {
    const board = limited({ card_sections: { priority: false, due_date: true, weight: false, checklist: true, child_cards: true, relations: true, pull_requests: true, dimensions: true } })
    const keys = build(makeCard({ weight: 5, priority: 'high' }), board, { weightLimitActive: true }).map((f) => f.key)
    expect(keys).toEqual(['column'])
  })

  it('gives editors dashed set buttons for an unset owner, due date and weight', () => {
    const facts = build(makeCard(), limited(), { weightLimitActive: true, emptyFor: 'editor', canAssignToMe: true })
    expect(facts.map((f) => [f.key, f.text, f.empty])).toEqual([
      ['column', 'Review', undefined],
      ['assignee', 'Assign to me', 'assign-me'],
      ['due', 'Add due date', 'add-due'],
      ['weight', 'Set weight', 'set-weight'],
    ])
  })

  it('does not offer Assign to me to an editor who cannot be assigned, and shows Not set to viewers', () => {
    const editor = build(makeCard(), limited(), { weightLimitActive: true, emptyFor: 'editor', canAssignToMe: false })
    expect(editor.find((f) => f.key === 'assignee')).toMatchObject({ text: 'Owner not set' })
    expect(editor.find((f) => f.key === 'assignee')?.empty).toBeUndefined()
    const viewer = build(makeCard(), limited(), { weightLimitActive: true, emptyFor: 'viewer', canAssignToMe: true })
    expect(viewer.map((f) => f.text)).toEqual(['Review', 'Owner not set', 'Due date not set', 'Weight not set'])
    expect(viewer.every((f) => f.empty === undefined)).toBe(true)
  })

  it('suggests the most common chosen weight, ignoring the default and archived cards', () => {
    const c = (weight: number, archived_at: string | null = null) => makeCard({ weight, archived_at })
    expect(suggestedWeight([c(1), c(1), c(3), c(5), c(5), c(2, 'x'), c(2, 'x'), c(2, 'x')])).toBe(5)
    expect(suggestedWeight([c(3), c(5)])).toBe(3)
    expect(suggestedWeight([c(1)])).toBeNull()
    expect(weightIsUnset({ weight: 1 })).toBe(true)
    expect(weightIsUnset({ weight: 2 })).toBe(false)
  })

  describe('in the sheet', () => {
    beforeEach(() => {
      vi.clearAllMocks()
      rememberCardDetailTab('details')
      Element.prototype.scrollIntoView = vi.fn() as unknown as typeof Element.prototype.scrollIntoView
    })
    const props = (card: Card, board: BoardFull) => ({ card, board, currentUser: alex, onClose: vi.fn(), onDeleted: vi.fn(), onUpdated: vi.fn(), onArchived: vi.fn() })

    it('Assign to me saves the viewer as assignee', async () => {
      vi.mocked(updateCard).mockResolvedValue(makeCard({ assignee: alex, version: 2 }))
      render(<CardDetail {...props(makeCard(), makeBoard())} />)
      await userEvent.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Assign to me' }))
      await waitFor(() => expect(updateCard).toHaveBeenCalledWith(1, 1, expect.objectContaining({ assignee_id: 7 })))
    })

    it('Set weight opens the hint with the stage usage and a Suggested chip that saves only when pressed', async () => {
      vi.mocked(updateCard).mockResolvedValue(makeCard({ weight: 3, version: 2 }))
      const other = [makeCard({ id: 2, weight: 3 }), makeCard({ id: 3, weight: 3 }), makeCard({ id: 4, weight: 8 })]
      render(<CardDetail {...props(makeCard(), limited({ cards: other }))} />)
      const btn = within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Set weight' })
      expect(btn).toHaveAttribute('aria-expanded', 'false')
      await userEvent.click(btn)
      const prompt = screen.getByTestId('card-weight-prompt')
      // This card's own weight (1) counts, as the column header and placementVerdict count it.
      expect(prompt).toHaveTextContent('Review counts weight toward its limit (15 of 20 used).')
      expect(prompt.contains(document.activeElement)).toBe(true)
      expect(updateCard).not.toHaveBeenCalled()
      await userEvent.click(within(prompt).getByRole('button', { name: /Suggested 3/ }))
      await waitFor(() => expect(updateCard).toHaveBeenCalledWith(1, 1, expect.objectContaining({ weight: 3 })))
      expect(screen.queryByTestId('card-weight-prompt')).toBeNull()
      await waitFor(() => expect(document.activeElement?.closest('[data-fact-key="weight"]')).not.toBeNull())
    })

    it('a refused Suggested save keeps the hint open and shows the limit reason in it', async () => {
      vi.mocked(updateCard).mockRejectedValueOnce({ response: { status: 409, data: { code: 'weight_limit_exceeded', column_name: 'Review', current_weight: 18, weight_limit: 20, card_weight: 3 } } })
      const other = [makeCard({ id: 2, weight: 3 }), makeCard({ id: 3, weight: 3 }), makeCard({ id: 4, weight: 8 })]
      render(<CardDetail {...props(makeCard(), limited({ cards: other }))} />)
      await userEvent.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Set weight' }))
      await userEvent.click(within(screen.getByTestId('card-weight-prompt')).getByRole('button', { name: /Suggested 3/ }))
      const err = await screen.findByTestId('card-weight-prompt-error')
      expect(err).toHaveTextContent(/Weight limit reached/)
      expect(screen.getByTestId('card-weight-prompt')).toBeInTheDocument()
    })

    it('a refused Suggested save offers the override in the hint, and it closes the hint (#3663)', async () => {
      vi.mocked(updateCard)
        .mockRejectedValueOnce({ response: { status: 409, data: { code: 'weight_limit_exceeded', column_name: 'Review', current_weight: 18, weight_limit: 20, card_weight: 3 } } })
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(makeCard({ weight: 3, version: 2 }))
      const other = [makeCard({ id: 2, weight: 3 }), makeCard({ id: 3, weight: 3 }), makeCard({ id: 4, weight: 8 })]
      render(<CardDetail {...props(makeCard(), limited({ cards: other, current_user_role: 'admin' }))} />)
      await userEvent.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Set weight' }))
      await userEvent.click(within(screen.getByTestId('card-weight-prompt')).getByRole('button', { name: /Suggested 3/ }))
      // Offered once, beside the refusal in the hint.
      const raise = await screen.findByRole('button', { name: 'Raise to 3 anyway (admin override)' })
      expect(screen.getByTestId('card-weight-prompt')).toContainElement(raise)
      expect(raise).toHaveAccessibleDescription(/Weight limit reached/)
      await userEvent.click(raise)
      await waitFor(() => expect(screen.getByTestId('card-weight-prompt-error')).toHaveTextContent("Couldn't raise the weight. Check your connection"))
      await userEvent.click(screen.getByRole('button', { name: 'Raise to 3 anyway (admin override)' }))
      await waitFor(() => expect(screen.queryByTestId('card-weight-prompt')).toBeNull())
      expect(updateCard).toHaveBeenLastCalledWith(1, 1, { weight: 3 }, { reason: undefined })
      await waitFor(() => expect(document.activeElement?.closest('[data-fact-key="weight"]')).not.toBeNull())
    })

    it('an assignee gives a reason in the hint, whose own buttons step aside meanwhile (#3663)', async () => {
      vi.mocked(updateCard).mockRejectedValueOnce({ response: { status: 409, data: { code: 'weight_limit_exceeded', column_name: 'Review', current_weight: 18, weight_limit: 20, card_weight: 3 } } })
      const other = [makeCard({ id: 2, weight: 3 }), makeCard({ id: 3, weight: 3 })]
      const mine = makeCard({ created_by: alex, assignee: alex, assigned_by: 3 })
      render(<CardDetail {...props(mine, limited({ cards: other, current_user_role: 'member', allow_assignee_override: true }))} />)
      await userEvent.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Set weight' }))
      const prompt = within(screen.getByTestId('card-weight-prompt'))
      await userEvent.click(prompt.getByRole('button', { name: /Suggested 3/ }))
      await userEvent.click(await prompt.findByRole('button', { name: 'Raise to 3 anyway (assignee override)' }))
      expect(prompt.getByRole('textbox', { name: 'Reason (required)' })).toHaveFocus()
      expect(prompt.queryByRole('button', { name: /Suggested|Choose weight|Close/ })).toBeNull()
      // Escape closes the box, not the hint around it.
      await userEvent.keyboard('{Escape}')
      expect(prompt.getByRole('button', { name: 'Close' })).toBeInTheDocument()
    })

    it('Escape closes only the weight hint, not the sheet', async () => {
      const p = props(makeCard(), limited())
      render(<CardDetail {...p} />)
      await userEvent.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Set weight' }))
      await userEvent.keyboard('{Escape}')
      expect(screen.queryByTestId('card-weight-prompt')).toBeNull()
      expect(p.onClose).not.toHaveBeenCalled()
      await waitFor(() => expect(document.activeElement?.closest('[data-fact-key="weight"]')).not.toBeNull())
    })

    it('Assign to me and Suggested hand focus to the fact that replaces the button', async () => {
      vi.mocked(updateCard)
        .mockResolvedValueOnce(makeCard({ assignee: alex, version: 2 }))
        .mockResolvedValueOnce(makeCard({ assignee: alex, weight: 3, version: 3 }))
      const other = [makeCard({ id: 2, weight: 3 }), makeCard({ id: 3, weight: 3 })]
      render(<CardDetail {...props(makeCard(), limited({ cards: other }))} />)
      const list = () => screen.getByRole('list', { name: 'Key facts' })
      await userEvent.click(within(list()).getByRole('button', { name: 'Assign to me' }))
      await waitFor(() => expect(document.activeElement?.closest('[data-fact-key="assignee"]')).not.toBeNull())
      await userEvent.click(within(list()).getByRole('button', { name: 'Set weight' }))
      await userEvent.click(within(screen.getByTestId('card-weight-prompt')).getByRole('button', { name: /Suggested 3/ }))
      await waitFor(() => expect(within(list()).getByRole('button', { name: /Weight: 3/ })).toBeInTheDocument())
      await waitFor(() => expect(document.activeElement?.closest('[data-fact-key="weight"]')).not.toBeNull())
    })

    it('a failed Assign to me says so and keeps the button', async () => {
      vi.mocked(updateCard).mockRejectedValueOnce(new Error('boom'))
      render(<CardDetail {...props(makeCard(), limited())} />)
      await userEvent.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Assign to me' }))
      expect(await findFilledAlert()).toHaveTextContent("Couldn't assign you.")
      expect(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Assign to me' })).toBeInTheDocument()
    })

    it('Set weight from another tab switches to the Card tab, scrolls the hint into view and focuses it', async () => {
      render(<CardDetail {...props(makeCard(), limited())} />)
      await userEvent.click(screen.getByRole('tab', { name: /^Comments and history/ }))
      vi.mocked(Element.prototype.scrollIntoView).mockClear()
      await userEvent.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Set weight' }))
      expect(screen.getByRole('tab', { name: 'Card' })).toHaveAttribute('aria-selected', 'true')
      const prompt = await screen.findByTestId('card-weight-prompt')
      await waitFor(() => expect(prompt.contains(document.activeElement)).toBe(true))
      expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(prompt)
    })

    it('names no column limit when only a lane weight limit is enforced', async () => {
      const board = limited({
        enforce_weight_limits: false,
        swimlanes: [{ ...makeBoard().swimlanes[0], weight_limit: 10, limit_enforcement: 'block' }],
      })
      render(<CardDetail {...props(makeCard(), board)} />)
      await userEvent.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Set weight' }))
      const prompt = screen.getByTestId('card-weight-prompt')
      expect(prompt).toHaveTextContent('How big this is compared with other cards.')
      expect(prompt).not.toHaveTextContent(/counts weight toward its limit/)
    })

    it('the Priority and Weight facts jump to their sections', async () => {
      const card = makeCard({ weight: 5, priority: 'high' })
      render(<CardDetail {...props(card, limited())} />)
      const list = screen.getByRole('list', { name: 'Key facts' })
      await userEvent.click(within(list).getByRole('button', { name: /Go to Priority/ }))
      await waitFor(() => expect((document.querySelector('[data-fact-section="priority"]') as HTMLElement).contains(document.activeElement)).toBe(true))
      await userEvent.click(within(list).getByRole('button', { name: /Go to Weight/ }))
      await waitFor(() => expect((document.querySelector('[data-fact-section="weight"]') as HTMLElement).contains(document.activeElement)).toBe(true))
    })

    it('Choose weight closes the hint and jumps to the Weight field; Close just closes it', async () => {
      render(<CardDetail {...props(makeCard(), limited())} />)
      const open = () => userEvent.click(within(screen.getByRole('list', { name: 'Key facts' })).getByRole('button', { name: 'Set weight' }))
      await open()
      expect(within(screen.getByTestId('card-weight-prompt')).queryByRole('button', { name: /Suggested/ })).toBeNull()
      await userEvent.click(within(screen.getByTestId('card-weight-prompt')).getByRole('button', { name: 'Close' }))
      expect(screen.queryByTestId('card-weight-prompt')).toBeNull()
      await waitFor(() => expect(document.activeElement?.closest('[data-fact-key="weight"]')).not.toBeNull())
      await open()
      await userEvent.click(screen.getByRole('button', { name: 'Choose weight' }))
      expect(screen.queryByTestId('card-weight-prompt')).toBeNull()
      const section = document.querySelector('[data-fact-section="weight"]') as HTMLElement
      await waitFor(() => expect(section.contains(document.activeElement)).toBe(true))
    })

    it('shows a viewer plain Not set facts and no set buttons', () => {
      render(<CardDetail {...props(makeCard(), limited({ current_user_role: 'viewer' }))} />)
      const list = screen.getByRole('list', { name: 'Key facts' })
      expect(within(list).queryByRole('button', { name: 'Assign to me' })).toBeNull()
      expect(within(list).queryByRole('button', { name: 'Set weight' })).toBeNull()
      expect(within(list).getByText('Owner not set')).toBeInTheDocument()
      expect(within(list).getByText('Weight not set')).toBeInTheDocument()
    })

    it('renders the Pinned strip from the one Links and files read, only when something is pinned', async () => {
      const pin = (id: number, title: string) => ({ id, url: `https://example.com/${id}`, title, description: '', pinned_at: `2026-12-0${id}T00:00:00Z`, position: id, created_by: null, created_at: '', updated_at: '' })
      vi.mocked(getCardReferences).mockResolvedValue([pin(1, 'Spec'), pin(2, 'Design'), pin(3, 'Runbook'), { ...pin(4, 'Loose'), pinned_at: null }] as never)
      render(<CardDetail {...props(makeCard(), makeBoard())} />)
      const strip = await screen.findByTestId('card-pinned-strip')
      expect(within(strip).getByRole('link', { name: /Spec/ })).toHaveAttribute('href', 'https://example.com/1')
      expect(within(strip).getByRole('link', { name: /Design/ })).toBeInTheDocument()
      expect(within(strip).queryByText('Runbook')).toBeNull()
      expect(within(strip).queryByText('Loose')).toBeNull()
      expect(getCardReferences).toHaveBeenCalledTimes(1)
      await userEvent.click(within(strip).getByRole('button', { name: '+1 more in Links and files' }))
      expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
      expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts.some((el) => (el as HTMLElement).matches?.('[data-card-section="links"]'))).toBe(true)
      // Like a key-fact jump, focus moves to the target section.
      expect(document.activeElement?.closest('[data-card-section="links"]')).not.toBeNull()
    })

    it('renders no Pinned strip when nothing is pinned', async () => {
      vi.mocked(getCardReferences).mockResolvedValue([])
      render(<CardDetail {...props(makeCard(), makeBoard())} />)
      await waitFor(() => expect(getCardReferences).toHaveBeenCalled())
      expect(screen.queryByTestId('card-pinned-strip')).toBeNull()
    })
  })
})

describe('CardPinnedStrip (#2905)', () => {
  const refItem = (key: string, url: string): LinkItem => ({
    key, type: 'reference',
    ref: { id: 1, url, title: `T-${key}`, description: '', pinned_at: '2026-12-01T00:00:00Z', position: 0, created_by: null, created_at: '', updated_at: '' } as never,
  })

  it('renders nothing for null or an empty list', () => {
    const { container, rerender } = render(<CardPinnedStrip pinned={null} onMore={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<CardPinnedStrip pinned={[]} onMore={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows plain text, not a link, for a URL that is not http(s)', () => {
    render(<CardPinnedStrip pinned={[refItem('r1', 'javascript:alert(1)')]} onMore={vi.fn()} />)
    expect(screen.getByText('T-r1')).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('links an attachment by its file URL and a pull request by its URL', () => {
    const attFile = { id: 9, filename: 'spec.pdf', title: 'Spec PDF', content_type: 'application/pdf', pinned_at: '2026-12-01T00:00:00Z' }
    const att = { key: 'a1', type: 'attachment', att: attFile } as never as LinkItem
    const ext = { key: 'e1', type: 'pull_request', ext: { id: 3, url: 'https://git.test/pr/3', title: 'PR three', pinned_at: '2026-12-01T00:00:00Z' } } as never as LinkItem
    render(<CardPinnedStrip pinned={[att, ext]} onMore={vi.fn()} />)
    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(2)
    expect(links[0].getAttribute('href')).toBe(fileHref(attFile as never))
    expect(links[1]).toHaveAttribute('href', 'https://git.test/pr/3')
  })

  it('shows two items and no "more" button when exactly two are pinned', () => {
    render(<CardPinnedStrip pinned={[refItem('r1', 'https://a.test/1'), refItem('r2', 'https://a.test/2')]} onMore={vi.fn()} />)
    expect(screen.getAllByRole('link')).toHaveLength(2)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
