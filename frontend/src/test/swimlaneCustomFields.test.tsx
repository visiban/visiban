import { typeLockedMessage } from '../constants/customFields'
import { EscapeLowerHandlers } from './escapeSelectionProbe'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SwimlaneRow from '../components/Board/SwimlaneRow'
import BoardSettingsSwimlaneFieldsTab from '../components/Board/BoardSettingsSwimlaneFieldsTab'
import SwimlaneFieldEditRow from '../components/Board/SwimlaneFieldEditRow'
import { mergeSwimlaneFromBroadcast } from '../utils/swimlaneMerge'
import type { BoardFull, CardDensity, Card, Column, Swimlane, SwimlaneCustomFieldDefinition, User } from '../types'
import { pickOption } from "./pickOption";
import { filledAlert } from "./findAlert";

const fakeUser: User = {
  id: 1, username: 'admin', display_name: 'Admin', avatar_url: '',
} as User

// Captures the settings tab's onDragEnd so a test can drive a reorder without
// simulating a pointer drag through jsdom.
const dnd = vi.hoisted(() => ({
  onDragEnd: undefined as undefined | ((e: { active: { id: number }; over: { id: number } | null }) => void),
}))

vi.mock('@dnd-kit/core', () => ({
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
  MouseSensor: class { static activators = [] },
  TouchSensor: class {},
  KeyboardSensor: class {},
  useSensor: () => ({}),
  useSensors: () => [],
  DndContext: ({ children, onDragEnd }: { children: React.ReactNode; onDragEnd?: typeof dnd.onDragEnd }) => {
    dnd.onDragEnd = onDragEnd
    return <div>{children}</div>
  },
}))

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  verticalListSortingStrategy: {},
  sortableKeyboardCoordinates: () => undefined,
  useSortable: () => ({ setNodeRef: () => {}, attributes: {}, listeners: {}, transform: null, transition: undefined, isDragging: false }),
  arrayMove: <T,>(a: T[], from: number, to: number) => {
    const next = [...a]
    next.splice(to, 0, next.splice(from, 1)[0])
    return next
  },
}))

vi.mock('../components/Board/BoardCell', () => ({
  default: ({ column, swimlane }: { column: Column; swimlane: Swimlane }) => (
    <div data-testid={`cell-${column.id}-${swimlane.id}`}>Cell</div>
  ),
}))

vi.mock('../components/Board/EditSwimlaneModal', () => ({
  default: () => <div data-testid="edit-swimlane-modal">Edit Swimlane</div>,
}))

vi.mock('../api/cards', () => ({ createCard: vi.fn() }))

const mockApi = vi.hoisted(() => ({
  createSwimlaneCustomFieldDefinition: vi.fn(),
  updateSwimlaneCustomFieldDefinition: vi.fn(),
  deleteSwimlaneCustomFieldDefinition: vi.fn(),
  reorderSwimlaneCustomFields: vi.fn(),
  listSwimlaneCustomFieldDefinitions: vi.fn(),
  updateSwimlane: vi.fn(),
  deleteSwimlane: vi.fn(),
}))
vi.mock('../api/boards', () => mockApi)

const columns: Column[] = [
  { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
]

function makeDef(overrides: Partial<SwimlaneCustomFieldDefinition> = {}): SwimlaneCustomFieldDefinition {
  return {
    id: 1, uid: 'sfuid0000001', name: 'Owner', field_type: 'text', choices: [], position: 0,
    show_on_row: true, is_admin_only: false, is_required: false, help_text: '',
    number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {},
    threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null,
    created_at: '2026-01-01', ...overrides,
  }
}

function makeSwimlane(overrides: Partial<Swimlane> = {}): Swimlane {
  return {
    id: 20, uid: 'laneuid00001', name: 'Acme Corp', contact_email: 'ops@acme.test', notes: '',
    position: 0, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null,
    custom_field_values: [], ...overrides,
  }
}

function renderRow(
  swimlane: Swimlane,
  defs: SwimlaneCustomFieldDefinition[],
  collapsed = false,
  extra: { userTimezone?: string; isAdmin?: boolean; onEditFieldOrder?: () => void; onManageSwimlaneFields?: () => void; hideRowChipFieldNames?: boolean; density?: CardDensity; cards?: Card[]; keepClosed?: boolean } = {},
) {
  // #2926 / #2940: Band fields that fit are on the band; overflow Band fields and Details fields live
  // in the Details panel, so most of these tests open it first; the ones about the toggle itself
  // pass keepClosed.
  const result = render(
    <SwimlaneRow
      swimlane={swimlane}
      columns={columns}
      cards={extra.cards ?? ([] as Card[])}
      boardId={1}
      isAdmin={('isAdmin' in extra ? extra.isAdmin : true) as boolean}
      canEdit
      closeEditorOnEnter={false}
      collapsedColumnIds={new Set()}
      filteredCardIds={null}
      selectedCardIds={new Set()}
      onToggleCardSelection={vi.fn()}
      onCardClick={vi.fn()}
      onCardAdded={vi.fn()}
      onSwimlaneUpdated={vi.fn()}
      onSwimlaneDeleted={vi.fn()}
      collapsed={collapsed}
      onToggleCollapse={vi.fn()}
      onFocus={vi.fn()}
      onExitFocus={vi.fn()}
      isFocused={false}
      swimlaneFieldDefinitions={defs}
      onEditFieldOrder={extra.onEditFieldOrder}
      onManageSwimlaneFields={extra.onManageSwimlaneFields}
      hideRowChipFieldNames={extra.hideRowChipFieldNames}
      density={extra.density}
      userTimezone={extra.userTimezone}
    />
  )
  if (!extra.keepClosed) {
    const toggle = screen.queryByTestId('swimlane-fields-toggle')
    if (toggle?.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
  }
  return result
}

// #2658: every board renders through the tiers; these defs carry no tier (a board with none set),
// so the first two by position are Band and the rest Details.
// #2926: the band-tier tests of #1140/#2271/#2658/#2663 ("first two on the band", "Show N more",
// one-line clipping, tab order of the toggle after the band fields) described a band that wrapped and
// carried fields. The band is now one line with a Details toggle, and since #2940 it carries the Band
// fields that fit bandSlots inline again; those rules are covered by
// swimlaneRow.test.tsx "one-line sticky band and Details (#2926)" and the tier tests below.
describe('SwimlaneRow — hidden field names (#1418)', () => {
  const owner = makeDef({ id: 1, name: 'Owner' })
  const laneWith = (value: string, field_definition = 1) =>
    makeSwimlane({ custom_field_values: [{ field_definition, value }] })

  it('shows the visible name by default', () => {
    renderRow(laneWith('J. Rivera'), [owner])
    const label = screen.getByText('Owner')
    expect(label).not.toHaveClass('sr-only')
    expect(label).toHaveClass('text-fg-tertiary')
  })

  it('drops the visible name but keeps it for screen readers and in a focus and hover reveal when hidden (#2943)', async () => {
    renderRow(laneWith('J. Rivera'), [owner], false, { hideRowChipFieldNames: true })
    const label = screen.getByText('Owner:')
    expect(label).toHaveClass('sr-only')
    expect(screen.getByText('J. Rivera')).toBeInTheDocument()
    // Not title-only: the pair is a tab stop whose focus (and so a tap) shows the name.
    const pair = screen.getByTestId('band-field')
    expect(pair).not.toHaveAttribute('title')
    expect(pair).toHaveAttribute('tabindex', '0')
    act(() => pair.focus())
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Owner: J. Rivera')
  })

  it('always shows the name on a checkbox field, a bare Yes/No says nothing', () => {
    renderRow(laneWith('true'), [makeDef({ id: 1, name: 'Signed', field_type: 'checkbox' })], false, { hideRowChipFieldNames: true })
    expect(screen.getByText('Signed')).not.toHaveClass('sr-only')
  })

  it('keeps names in the field grid when names are hidden', async () => {
    const defs = [
      makeDef({ id: 1, name: 'Owner', position: 0 }),
      makeDef({ id: 2, uid: 'sfuid0000002', name: 'Region', position: 1 }),
      makeDef({ id: 3, uid: 'sfuid0000003', name: 'Tier', position: 2 }),
    ]
    renderRow(makeSwimlane({ custom_field_values: [
      { field_definition: 1, value: 'a' }, { field_definition: 2, value: 'b' }, { field_definition: 3, value: 'c' },
    ] }), defs, false, { hideRowChipFieldNames: true })
    expect(within(screen.getByTestId('swimlane-field-grid')).getByText('Tier')).toBeInTheDocument()
    expect(screen.queryByText('Tier:')).not.toBeInTheDocument()
  })
})

describe('mergeSwimlaneFromBroadcast (#1140)', () => {
  const adminOnly = makeDef({ id: 1, name: 'ARR', is_admin_only: true })
  const publicDef = makeDef({ id: 2, uid: 'sfuid0000002', name: 'Region', is_admin_only: false })

  it('takes the exception list from the broadcast, so a deleted field clears it (#2361)', () => {
    const prior = makeSwimlane({ not_applicable_field_ids: [7, 8] })
    const broadcast = makeSwimlane({ not_applicable_field_ids: [8] })
    expect(mergeSwimlaneFromBroadcast([prior], broadcast, []).not_applicable_field_ids).toEqual([8])
    const cleared = makeSwimlane({ not_applicable_field_ids: [] })
    expect(mergeSwimlaneFromBroadcast([prior], cleared, []).not_applicable_field_ids).toEqual([])
  })

  it('keeps an admin-only value the public broadcast could not carry', () => {
    const prior = makeSwimlane({
      custom_field_values: [
        { field_definition: 1, value: '480000' },
        { field_definition: 2, value: 'EMEA' },
      ],
    })
    // What the wire actually delivers: public serializer, admin-only stripped.
    const broadcast = makeSwimlane({
      name: 'Acme Corporation',
      contact_email: undefined,
      custom_field_values: [{ field_definition: 2, value: 'EMEA' }],
    })
    const merged = mergeSwimlaneFromBroadcast([prior], broadcast, [adminOnly, publicDef])
    expect(merged.name).toBe('Acme Corporation')
    expect(merged.custom_field_values).toEqual(
      expect.arrayContaining([{ field_definition: 1, value: '480000' }])
    )
  })

  it('preserves contact_email, which the broadcast also never carries', () => {
    const prior = makeSwimlane({ contact_email: 'ops@acme.test' })
    const broadcast = makeSwimlane({ name: 'Renamed', contact_email: undefined })
    expect(mergeSwimlaneFromBroadcast([prior], broadcast, []).contact_email).toBe('ops@acme.test')
  })

  it('lets the payload win for a public field', () => {
    const prior = makeSwimlane({ custom_field_values: [{ field_definition: 2, value: 'EMEA' }] })
    const broadcast = makeSwimlane({ custom_field_values: [{ field_definition: 2, value: 'APAC' }] })
    const merged = mergeSwimlaneFromBroadcast([prior], broadcast, [publicDef])
    expect(merged.custom_field_values).toEqual([{ field_definition: 2, value: 'APAC' }])
  })

  it('does not resurrect an admin-only value the payload explicitly carries', () => {
    const prior = makeSwimlane({ custom_field_values: [{ field_definition: 1, value: 'old' }] })
    const broadcast = makeSwimlane({ custom_field_values: [{ field_definition: 1, value: 'new' }] })
    const merged = mergeSwimlaneFromBroadcast([prior], broadcast, [adminOnly])
    expect(merged.custom_field_values).toEqual([{ field_definition: 1, value: 'new' }])
  })

  it('drops a stale admin-only value once its definition has been deleted', () => {
    // Concurrent deletion: another admin removed the definition, so the
    // swimlane_custom_field.deleted handler has already pruned it from
    // board.swimlane_custom_field_definitions. The next merge must not
    // resurrect the orphaned value from local state.
    const prior = makeSwimlane({ custom_field_values: [{ field_definition: 1, value: '480000' }] })
    const broadcast = makeSwimlane({ custom_field_values: [] })
    const merged = mergeSwimlaneFromBroadcast([prior], broadcast, [/* definition gone */])
    expect(merged.custom_field_values).toEqual([])
  })

  it('returns the payload untouched for a swimlane it has never seen', () => {
    const broadcast = makeSwimlane({ id: 99 })
    expect(mergeSwimlaneFromBroadcast([], broadcast, [])).toBe(broadcast)
  })
})

function makeBoard(defs: SwimlaneCustomFieldDefinition[], swimlanes: Swimlane[] = []): BoardFull {
  return {
    health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null, health_auto_enabled: false, health_off_track_cards: 3, computed_health_status: null, health_computed_at: null, health_computed_counts: null, health_status_origin: null, default_preset: null,
    swimlane_rollup_field: null,
    commitment_column_uid: null,
    time_zone: null,
    cards_can_have_children: false,
    default_child_board: null,
    parent_name_singular: "",
    parent_name_plural: "",
    id: 1, uid: 'boarduid0001', name: 'Board', description: '', group: null, group_name: null,
    archived_card_count: 0,
    columns: [], swimlanes, cards: [], labels: [],
    members: [], custom_field_definitions: [], swimlane_custom_field_definitions: defs,
    staleness_threshold_days: 7, stale_warning_pct: 50, allowed_priorities: [],
    enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false,
    export_min_role: 'viewer', card_density: 'standard', show_wip_at_limit: false, show_row_chip_field_names: true, lane_details_cap: 6,
    created_at: '', updated_at: '', current_user_role: 'admin', is_starred: false,
    share_token: null, share_token_expires_at: null, share_link_active: false,
    // Fully typed, no `as unknown as` escape hatch: the double cast would
    // suppress exactly the serializer<->TS drift signal that made every other
    // BoardFull fixture in this directory flag the new field.
    owner: fakeUser, capabilities: { movement_export: false },
  }
}

describe('BoardSettingsSwimlaneFieldsTab (#1140)', () => {
  it('styles the hint placeholder with the theme token (#3585)', () => {
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([])} isAdmin onFieldsUpdated={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '+ Add field' }))
    expect(screen.getByPlaceholderText('Shown as hint text')).toHaveClass('placeholder-fg-muted')
  })

  it('shows the swimlane caps, not the card caps', () => {
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([makeDef()])} isAdmin onFieldsUpdated={vi.fn()} />)
    expect(screen.getByText('1 of 30')).toBeInTheDocument()
  })

  it('warns when every field is admin-only, since members then see nothing', () => {
    render(
      <BoardSettingsSwimlaneFieldsTab
        board={makeBoard([makeDef({ is_admin_only: true })])}
        isAdmin
        onFieldsUpdated={vi.fn()}
      />
    )
    expect(screen.getByText(/members and viewers see none of these/i)).toBeInTheDocument()
  })

  it('does not warn when at least one field is public', () => {
    render(
      <BoardSettingsSwimlaneFieldsTab
        board={makeBoard([makeDef({ is_admin_only: false })])}
        isAdmin
        onFieldsUpdated={vi.fn()}
      />
    )
    expect(screen.queryByText(/members and viewers see none of these/i)).not.toBeInTheDocument()
  })

  it('the drag handle is a named, ringed, focusable button (#1739)', async () => {
    // dnd-kit is mocked in this file, so this proves only the handle markup and
    // tab stop. The pick-up is covered with real sensors in
    // boardSettingsFieldsTab.test.tsx, and the actual arrow-key reorder (jsdom
    // has no layout) in e2e/field-keyboard-reorder.spec.ts.
    const user = userEvent.setup()
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([makeDef()])} isAdmin onFieldsUpdated={vi.fn()} />)
    const handle = screen.getAllByRole('button', { name: /^Drag to reorder / })[0]
    expect(handle.tagName).toBe('BUTTON')
    expect(handle).toHaveAttribute('type', 'button')
    expect(handle).toHaveClass('focus:opacity-100', 'focus:ring-2', 'focus:ring-primary-emphasis')
    // #2439 put "+ Add field" and the tier controls in the tab order too; the handle is still a stop.
    for (let i = 0; i < 10 && document.activeElement !== handle; i++) await user.tab()
    expect(handle).toHaveFocus()
  })

  it("names each choice's remove button (#1737)", async () => {
    const user = userEvent.setup()
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([])} isAdmin onFieldsUpdated={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '+ Add field' }))
    await user.click(screen.getByRole('button', { name: /Dropdown/ }))
    await user.click(screen.getByRole('button', { name: '+ Add choice' }))
    const remove = screen.getByRole('button', { name: 'Remove choice 1' })
    expect(remove).toHaveAttribute('type', 'button')
  })

  it("each choice row's drag handle is a named button, not an HTML5 drag span (#2190)", async () => {
    const user = userEvent.setup()
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([])} isAdmin onFieldsUpdated={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '+ Add field' }))
    await user.click(screen.getByRole('button', { name: /Dropdown/ }))
    await user.click(screen.getByRole('button', { name: '+ Add choice' }))
    const handle = screen.getByRole('button', { name: 'Drag to reorder choice 1' })
    expect(handle).toHaveAttribute('type', 'button')
    expect(handle).not.toHaveAttribute('draggable')
    expect(handle).toHaveClass('focus:ring-2', 'focus:ring-primary-emphasis')
  })

  it('defaults a new field to admin-only', async () => {
    const user = userEvent.setup()
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([])} isAdmin onFieldsUpdated={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '+ Add field' }))
    // The loosening caution must NOT be showing while the default (on) holds.
    expect(screen.queryByText(/Everyone on this board will see/)).not.toBeInTheDocument()
    expect(screen.getByText('Admin only')).toBeInTheDocument()
  })

  it('warns on the loosening transition only', async () => {
    const user = userEvent.setup()
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([])} isAdmin onFieldsUpdated={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '+ Add field' }))
    await user.click(screen.getByText('Admin only'))
    expect(screen.getByText(/Everyone on this board will see this field's values/)).toBeInTheDocument()
  })

  it('locks the type once a swimlane holds a value for the field', async () => {
    const user = userEvent.setup()
    const def = makeDef({ id: 1, name: 'Owner' })
    const lane = makeSwimlane({ custom_field_values: [{ field_definition: 1, value: 'J. Rivera' }] })
    render(
      <BoardSettingsSwimlaneFieldsTab board={makeBoard([def], [lane])} isAdmin onFieldsUpdated={vi.fn()} />
    )
    await user.click(screen.getByTitle('Edit Owner'))
    expect(screen.getByText(/The type can't be changed because swimlanes already have values/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /# Number/ })).toBeDisabled()
  })

  it('leaves the type editable while no swimlane holds a value', async () => {
    const user = userEvent.setup()
    const def = makeDef({ id: 1, name: 'Owner' })
    render(
      <BoardSettingsSwimlaneFieldsTab board={makeBoard([def], [makeSwimlane()])} isAdmin onFieldsUpdated={vi.fn()} />
    )
    await user.click(screen.getByTitle('Edit Owner'))
    expect(screen.queryByText(/The type can't be changed because swimlanes already have values/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /# Number/ })).not.toBeDisabled()
  })

  it('treats an empty-string value as no value for the type lock', async () => {
    const user = userEvent.setup()
    const def = makeDef({ id: 1, name: 'Owner' })
    const lane = makeSwimlane({ custom_field_values: [{ field_definition: 1, value: '' }] })
    render(
      <BoardSettingsSwimlaneFieldsTab board={makeBoard([def], [lane])} isAdmin onFieldsUpdated={vi.fn()} />
    )
    await user.click(screen.getByTitle('Edit Owner'))
    expect(screen.queryByText(/The type can't be changed because swimlanes already have values/)).not.toBeInTheDocument()
  })

  it('after a delete that leaves the board at the cap, focus falls back to the tab heading (#2204)', async () => {
    const user = userEvent.setup()
    const defs = Array.from({ length: 31 }, (_, i) =>
      makeDef({ id: i + 1, uid: `sfuid${String(i).padStart(7, '0')}`, name: `F${i}`, position: i, show_on_row: false })
    )
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />)
    await user.click(screen.getByTitle('Delete F0'))
    const dialog = await screen.findByRole('dialog', { name: 'Delete field?' })
    await user.type(within(dialog).getByLabelText(/Type/), 'F0')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete field?' })).not.toBeInTheDocument())
    const heading = screen.getByText('Swimlane fields')
    expect(heading).toHaveAttribute('tabindex', '-1')
    expect(document.activeElement).toBe(heading)
  })

  it('disables Add field at the cap', () => {
    const defs = Array.from({ length: 30 }, (_, i) =>
      makeDef({ id: i + 1, uid: `sfuid${String(i).padStart(7, '0')}`, name: `F${i}`, position: i, show_on_row: false })
    )
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />)
    expect(screen.getByRole('button', { name: '+ Add field' })).toBeDisabled()
    expect(screen.getByText(/reached its 30-field limit/)).toBeInTheDocument()
  })

  it('warns two fields before the cap', () => {
    const defs = Array.from({ length: 28 }, (_, i) =>
      makeDef({ id: i + 1, uid: `sfuid${String(i).padStart(7, '0')}`, name: `F${i}`, position: i, show_on_row: false })
    )
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />)
    expect(screen.getByText('2 fields left on this board.')).toBeInTheDocument()
  })

  // #2303: the band shows the first two fields by position, so the pin flag changes
  // nothing and the tab offers no pin control, count, swap prompt or editor toggle.
  it('offers no pin control, pin count or swap prompt, even with 8 pinned fields (#2303)', () => {
    const defs = [
      ...Array.from({ length: 8 }, (_, i) =>
        makeDef({ id: i + 1, uid: `sfuid00000${i + 1}`.padEnd(12, '0'), name: `F${i + 1}`, position: i, show_on_row: true })),
      makeDef({ id: 9, uid: 'sfuid0000009', name: 'D', position: 8, show_on_row: false }),
    ]
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />)
    expect(screen.getByText('9 of 30')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^(Pin |Pinned, unpin )/ })).toBeNull()
    expect(screen.queryByText(/pinned/i)).toBeNull()
    expect(screen.queryByText(/The row header shows/)).toBeNull()
  })

  it('says values are stored on swimlanes in the delete confirmation', async () => {
    const user = userEvent.setup()
    render(
      <BoardSettingsSwimlaneFieldsTab board={makeBoard([makeDef({ name: 'Owner' })])} isAdmin onFieldsUpdated={vi.fn()} />
    )
    await user.click(screen.getByTitle('Delete Owner'))
    expect(screen.getByText(/any values stored on swimlanes for it/)).toBeInTheDocument()
  })
})

describe('BoardSettingsSwimlaneFieldsTab — header count hint (#2271)', () => {
  it('says each field can be placed on the band (#2439 replaced the order-only hint)', () => {
    render(
      <BoardSettingsSwimlaneFieldsTab board={makeBoard([makeDef()])} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()} />
    )
    expect(screen.getByText('Choose where each field appears on the lane band. Drag to reorder.')).toBeInTheDocument()
  })
})

describe('BoardSettingsSwimlaneFieldsTab — row-chip field names setting (#1418)', () => {
  const NAME = 'Show field names on row chips'

  it('renders the switch on by default with its helper text, above the field list', () => {
    render(
      <BoardSettingsSwimlaneFieldsTab board={makeBoard([makeDef()])} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()} />
    )
    const toggle = screen.getByRole('switch', { name: NAME })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(toggle).toHaveAccessibleDescription(/Turn off to show values only\. Names stay available on hover and in the row's field list\. Checkbox fields always show their name\./)
    // #2439 artboard: the tab header comes first, then this toggle, then the summary bar and list.
    const summary = screen.getByTestId('swimlane-tier-summary')
    expect(toggle.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('tier summary top-aligns its columns and never wraps the cap row label or counter (#2716)', () => {
    render(
      <BoardSettingsSwimlaneFieldsTab board={makeBoard([makeDef()])} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()} />
    )
    const summary = screen.getByTestId('swimlane-tier-summary')
    expect(summary).toHaveClass('items-start')
    expect(summary).not.toHaveClass('items-end')
    expect(summary.className).toContain('minmax(0,1fr)')
    expect(summary.querySelector('label[for="lane-details-cap"]')).toHaveClass('whitespace-nowrap')
    expect(screen.getByTestId('swimlane-details-counter')).toHaveClass('whitespace-nowrap')
    expect(document.getElementById('lane-details-cap')!.parentElement).toHaveClass('shrink-0', 'w-16')
  })

  it('reflects a board that has names hidden', () => {
    render(
      <BoardSettingsSwimlaneFieldsTab
        board={{ ...makeBoard([]), show_row_chip_field_names: false }}
        isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()}
      />
    )
    expect(screen.getByRole('switch', { name: NAME })).toHaveAttribute('aria-checked', 'false')
  })

  it('turning it off calls onUpdateBoardSettings with the board PATCH payload', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn()
    render(
      <BoardSettingsSwimlaneFieldsTab board={makeBoard([])} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={onUpdate} />
    )
    await user.click(screen.getByRole('switch', { name: NAME }))
    expect(onUpdate).toHaveBeenCalledWith({ show_row_chip_field_names: false })
  })

  it('clicking the label text also toggles it, turning names back on', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn()
    render(
      <BoardSettingsSwimlaneFieldsTab
        board={{ ...makeBoard([]), show_row_chip_field_names: false }}
        isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={onUpdate}
      />
    )
    await user.click(screen.getByText(NAME))
    expect(onUpdate).toHaveBeenCalledWith({ show_row_chip_field_names: true })
  })

  it('a non-admin sees a read-only line and no control', () => {
    render(
      <BoardSettingsSwimlaneFieldsTab
        board={{ ...makeBoard([makeDef()]), show_row_chip_field_names: false }}
        isAdmin={false} onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()}
      />
    )
    expect(screen.getByText('Field names on row chips: hidden')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: NAME })).not.toBeInTheDocument()
  })

  it('an admin without a write callback gets the read-only line', () => {
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([])} isAdmin onFieldsUpdated={vi.fn()} />)
    expect(screen.getByText('Field names on row chips: shown')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: NAME })).not.toBeInTheDocument()
  })
})

describe('BoardSettingsSwimlaneFieldsTab — editing, pinning, deleting, reordering (#1140)', () => {
  const defA = makeDef({ id: 1, uid: 'sfuid0000001', name: 'A', position: 0, show_on_row: false })
  const defB = makeDef({ id: 2, uid: 'sfuid0000002', name: 'B', position: 1, show_on_row: false })

  beforeEach(() => {
    Object.values(mockApi).forEach((m) => m.mockReset())
    dnd.onDragEnd = undefined
  })

  function renderTab(defs: SwimlaneCustomFieldDefinition[], onFieldsUpdated = vi.fn(), isAdmin = true) {
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin={isAdmin} onFieldsUpdated={onFieldsUpdated} />)
    return onFieldsUpdated
  }

  const NAME = 'e.g. Account owner'

  describe('read-only view for a non-admin', () => {
    it('lists the fields with type and lock markers, no pin marker and no edit controls (#2303)', () => {
      renderTab([makeDef({ name: 'Owner', is_admin_only: true, show_on_row: true })], vi.fn(), false)
      expect(screen.getByText('Only board admins can add or edit swimlane fields.')).toBeInTheDocument()
      expect(screen.getByText('Owner')).toBeInTheDocument()
      expect(screen.queryByText('Pinned')).not.toBeInTheDocument()
      expect(screen.getByText('Locked fields store values only board admins can see.')).toBeInTheDocument()
      expect(screen.queryByTitle('Edit Owner')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: '+ Add field' })).not.toBeInTheDocument()
    })

    it('says so plainly when the board has no fields', () => {
      renderTab([], vi.fn(), false)
      expect(screen.getByText('This board has no swimlane fields.')).toBeInTheDocument()
    })
  })

  describe('adding a field', () => {
    it('opens from the empty state and cancels back to it', async () => {
      const user = userEvent.setup()
      renderTab([])
      expect(screen.getByText('No swimlane fields yet')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: '+ Add field' }))
      expect(screen.getByPlaceholderText(NAME)).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByPlaceholderText(NAME)).not.toBeInTheDocument()
    })

    it('requires a name', async () => {
      const user = userEvent.setup()
      renderTab([])
      await user.click(screen.getByRole('button', { name: '+ Add field' }))
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      expect(screen.getByText('Name is required.')).toBeInTheDocument()
      expect(mockApi.createSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
    })

    it('rejects a duplicate name regardless of case', async () => {
      const user = userEvent.setup()
      renderTab([defA])
      await user.click(screen.getByRole('button', { name: '+ Add field' }))
      await user.type(screen.getByPlaceholderText(NAME), 'a')
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      expect(screen.getByText('A swimlane field with this name already exists.')).toBeInTheDocument()
      expect(mockApi.createSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
    })

    it('requires at least one choice for a dropdown', async () => {
      const user = userEvent.setup()
      renderTab([])
      await user.click(screen.getByRole('button', { name: '+ Add field' }))
      await user.type(screen.getByPlaceholderText(NAME), 'Region')
      await user.click(screen.getByRole('button', { name: /Dropdown/ }))
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      expect(screen.getByText('A dropdown field needs at least one choice.')).toBeInTheDocument()
      expect(mockApi.createSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
    })

    it('creates an admin-only text field by default and reports the new list', async () => {
      const user = userEvent.setup()
      const created = makeDef({ id: 7, name: 'Region', is_admin_only: true, show_on_row: false })
      mockApi.createSwimlaneCustomFieldDefinition.mockResolvedValue(created)
      const onFieldsUpdated = renderTab([])
      await user.click(screen.getByRole('button', { name: '+ Add field' }))
      await user.type(screen.getByPlaceholderText(NAME), '  Region  ')
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([created]))
      expect(mockApi.createSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, {
        name: 'Region', field_type: 'text', choices: undefined, help_text: undefined, is_admin_only: true,
      })
      expect(mockApi.updateSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
      // Editor closes and the saved field is listed.
      expect(screen.queryByPlaceholderText(NAME)).not.toBeInTheDocument()
      expect(screen.getAllByText('Region')[0]).toBeInTheDocument()
    })

    it('builds a dropdown from typed, pasted and removed choices, with help text and public', async () => {
      const user = userEvent.setup()
      const created = makeDef({ id: 7, name: 'Region', field_type: 'dropdown', show_on_row: false })
      mockApi.createSwimlaneCustomFieldDefinition.mockResolvedValue(created)
      const onFieldsUpdated = renderTab([])
      await user.click(screen.getByRole('button', { name: '+ Add field' }))
      await user.type(screen.getByPlaceholderText(NAME), 'Region')
      await user.type(screen.getByPlaceholderText('Shown as hint text'), ' Sales region ')
      await user.click(screen.getByRole('button', { name: /Dropdown/ }))

      await user.click(screen.getByRole('button', { name: '+ Add choice' }))
      // name, help text, then the one choice input
      await user.type(screen.getAllByRole('textbox')[2], 'EMEA')

      await user.click(screen.getByRole('button', { name: 'Paste a list' }))
      expect(screen.getByText('one per line or cell')).toBeInTheDocument()
      await user.type(screen.getByPlaceholderText('One choice per line'), 'EMEA{Enter}APAC{Enter}{Enter}AMER')
      // EMEA was already present, so pasting it again adds nothing — and the
      // count says so (#2192: it used to read "Add 3" and add two).
      await user.click(screen.getByRole('button', { name: 'Add 2 choices' }))
      expect(screen.getAllByRole('textbox').slice(2).map((i) => (i as HTMLInputElement).value)).toEqual(['EMEA', 'APAC', 'AMER'])
      expect(screen.queryByPlaceholderText('One choice per line')).not.toBeInTheDocument()

      await user.click(screen.getAllByText('✕')[0])
      expect(screen.getAllByRole('textbox').slice(2).map((i) => (i as HTMLInputElement).value)).toEqual(['APAC', 'AMER'])

      await user.click(screen.getByText('Admin only'))
      expect(screen.getByText(/Everyone on this board will see/)).toBeInTheDocument()
      // #2303: the editor has no pin toggle.
      expect(screen.queryByRole('switch', { name: 'Pin to swimlane row' })).not.toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Save field' }))
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([created]))
      expect(mockApi.createSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, {
        name: 'Region', field_type: 'dropdown', choices: ['APAC', 'AMER'], choice_colors: {},
        help_text: 'Sales region', is_admin_only: false,
      })
      // No follow-up pin call (#2303).
      expect(mockApi.updateSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
    })

    describe('pasting a list after removing every original choice (#2192)', () => {
      const stage = makeDef({ id: 3, name: 'Stage', field_type: 'dropdown', choices: ['Old A', 'Old B'], show_on_row: false })
      const choiceLabels = () =>
        screen.queryAllByRole('button', { name: /^Remove choice / }).map((b) => b.getAttribute('aria-label'))

      async function removeOriginalsAndPaste(user: ReturnType<typeof userEvent.setup>, text: string) {
        mockApi.updateSwimlaneCustomFieldDefinition.mockImplementation(async (_b: number, id: number, p: object) => ({ ...stage, id, ...p }))
        renderTab([stage])
        await user.click(screen.getByRole('button', { name: 'Edit Stage' }))
        await user.click(screen.getByRole('button', { name: 'Remove choice Old A' }))
        await user.click(screen.getByRole('button', { name: 'Remove choice Old B' }))
        expect(choiceLabels()).toEqual([])
        await user.click(screen.getByRole('button', { name: 'Paste a list' }))
        await user.click(screen.getByPlaceholderText('One choice per line'))
        await user.paste(text)
      }

      it('Add moves the pasted choices into the list, and Save sends them', async () => {
        const user = userEvent.setup()
        await removeOriginalsAndPaste(user, 'New 1\nNew 2')
        await user.click(screen.getByRole('button', { name: 'Add 2 choices' }))
        expect(choiceLabels()).toEqual(['Remove choice New 1', 'Remove choice New 2'])
        await user.click(screen.getByRole('button', { name: 'Save field' }))
        await waitFor(() => expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(
          1, 3, expect.objectContaining({ choices: ['New 1', 'New 2'] }),
        ))
        expect(screen.queryByText('A dropdown field needs at least one choice.')).not.toBeInTheDocument()
      })

      it('Add drops duplicates within one paste, and Save sends each choice once', async () => {
        const user = userEvent.setup()
        await removeOriginalsAndPaste(user, 'New 1\nNew 1\nNew 2')
        await user.click(screen.getByRole('button', { name: 'Add 2 choices' }))
        await user.click(screen.getByRole('button', { name: 'Save field' }))
        await waitFor(() => expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(
          1, 3, expect.objectContaining({ choices: ['New 1', 'New 2'] }),
        ))
      })

      it('Save refuses more than 100 choices with a specific error and sends nothing', async () => {
        const user = userEvent.setup()
        const lines = Array.from({ length: 101 }, (_, i) => `Opt ${i}`).join('\n')
        await removeOriginalsAndPaste(user, lines)
        await user.click(screen.getByRole('button', { name: 'Save field' }))
        expect(await screen.findByText('A dropdown field may have at most 100 choices.')).toBeInTheDocument()
        expect(mockApi.updateSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
      })

      it('Save with the text still in the paste box saves the pasted choices', async () => {
        const user = userEvent.setup()
        await removeOriginalsAndPaste(user, 'New 1\r\nNew 2\rNew 3')
        await user.click(screen.getByRole('button', { name: 'Save field' }))
        await waitFor(() => expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(
          1, 3, expect.objectContaining({ choices: ['New 1', 'New 2', 'New 3'] }),
        ))
        expect(screen.queryByText('A dropdown field needs at least one choice.')).not.toBeInTheDocument()
      })

      it('closing the paste box with text in it applies the text, and opening it changes nothing', async () => {
        const user = userEvent.setup()
        await removeOriginalsAndPaste(user, 'New 1\nNew 2')
        await user.click(screen.getByRole('button', { name: 'Paste a list' }))
        expect(screen.queryByPlaceholderText('One choice per line')).not.toBeInTheDocument()
        expect(choiceLabels()).toEqual(['Remove choice New 1', 'Remove choice New 2'])
        await user.click(screen.getByRole('button', { name: 'Save field' }))
        await waitFor(() => expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(
          1, 3, expect.objectContaining({ choices: ['New 1', 'New 2'] }),
        ))
      })

      it('editing another field does not carry the paste box or its text over', async () => {
        const user = userEvent.setup()
        const other = makeDef({ id: 4, name: 'Other', field_type: 'dropdown', choices: ['X'], show_on_row: false })
        mockApi.updateSwimlaneCustomFieldDefinition.mockImplementation(async (_b: number, id: number, p: object) => ({ ...other, id, ...p }))
        renderTab([stage, other])
        await user.click(screen.getByRole('button', { name: 'Edit Stage' }))
        await user.click(screen.getByRole('button', { name: 'Paste a list' }))
        await user.click(screen.getByPlaceholderText('One choice per line'))
        await user.paste('Leaked')
        await user.click(screen.getByRole('button', { name: 'Edit Other' }))
        expect(screen.queryByPlaceholderText('One choice per line')).not.toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: 'Save field' }))
        await waitFor(() => expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(
          1, 4, expect.objectContaining({ choices: ['X'] }),
        ))
      })

      it('splits a row of spreadsheet cells on tabs, and the count matches what is added', async () => {
        const user = userEvent.setup()
        await removeOriginalsAndPaste(user, 'North\tSouth\tNorth\n')
        await user.click(screen.getByRole('button', { name: 'Add 2 choices' }))
        expect(choiceLabels()).toEqual(['Remove choice North', 'Remove choice South'])
      })
    })

    it('reports a generic error when the save fails', async () => {
      const user = userEvent.setup()
      mockApi.createSwimlaneCustomFieldDefinition.mockRejectedValue(new Error('boom'))
      const onFieldsUpdated = renderTab([])
      await user.click(screen.getByRole('button', { name: '+ Add field' }))
      await user.type(screen.getByPlaceholderText(NAME), 'Region')
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      expect(await screen.findByText("Couldn't save this field. Check the values and try again.")).toBeInTheDocument()
      expect(onFieldsUpdated).not.toHaveBeenCalled()
      // Editor stays open with the input intact so the admin can retry.
      expect(screen.getByPlaceholderText(NAME)).toHaveValue('Region')
      expect(screen.getByRole('button', { name: 'Save field' })).toBeEnabled()
    })

    it('flags the type lock when the server rejects a type change', async () => {
      const user = userEvent.setup()
      // The client-side lock derives from board data that can be stale; the
      // server's field_type error is the real gate and must read as such.
      mockApi.updateSwimlaneCustomFieldDefinition.mockRejectedValue({ response: { data: { field_type: ['locked'] } } })
      renderTab([defA])
      await user.click(screen.getByTitle('Edit A'))
      await user.click(screen.getByRole('button', { name: /# Number/ }))
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      expect(
        await screen.findByText(typeLockedMessage('swimlanes'))
      ).toBeInTheDocument()
    })
  })

  describe('editing a field', () => {
    it('saves changes through PATCH and replaces the row', async () => {
      const user = userEvent.setup()
      const updated = { ...defA, name: 'Alpha' }
      mockApi.updateSwimlaneCustomFieldDefinition.mockResolvedValue(updated)
      const onFieldsUpdated = renderTab([defA, defB])
      await user.click(screen.getByTitle('Edit A'))
      const input = screen.getByPlaceholderText(NAME)
      expect(input).toHaveValue('A')
      await user.clear(input)
      await user.type(input, 'Alpha')
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([updated, defB]))
      expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, 1, {
        name: 'Alpha', field_type: 'text', choices: undefined, help_text: undefined, is_admin_only: false,
      })
    })

    it('does not treat its own name as a duplicate', async () => {
      const user = userEvent.setup()
      mockApi.updateSwimlaneCustomFieldDefinition.mockResolvedValue(defA)
      renderTab([defA])
      await user.click(screen.getByTitle('Edit A'))
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      await waitFor(() => expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalled())
      expect(screen.queryByText(/already exists/)).not.toBeInTheDocument()
    })

    it('cancels without calling the API', async () => {
      const user = userEvent.setup()
      renderTab([defA])
      await user.click(screen.getByTitle('Edit A'))
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByPlaceholderText(NAME)).not.toBeInTheDocument()
      expect(mockApi.updateSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
    })

    it('keeps in-progress edits when the board definitions change underneath', async () => {
      const user = userEvent.setup()
      const { rerender } = render(
        <BoardSettingsSwimlaneFieldsTab board={makeBoard([defA])} isAdmin onFieldsUpdated={vi.fn()} />
      )
      await user.click(screen.getByTitle('Edit A'))
      await user.type(screen.getByPlaceholderText(NAME), 'lpha')
      rerender(<BoardSettingsSwimlaneFieldsTab board={makeBoard([defA, defB])} isAdmin onFieldsUpdated={vi.fn()} />)
      expect(screen.getByPlaceholderText(NAME)).toHaveValue('Alpha')
    })

    it('re-syncs from the board when no row is being edited', () => {
      const { rerender } = render(
        <BoardSettingsSwimlaneFieldsTab board={makeBoard([defA])} isAdmin onFieldsUpdated={vi.fn()} />
      )
      expect(screen.queryByText('B')).not.toBeInTheDocument()
      rerender(<BoardSettingsSwimlaneFieldsTab board={makeBoard([defA, defB])} isAdmin onFieldsUpdated={vi.fn()} />)
      expect(screen.getAllByText('B')[0]).toBeInTheDocument()
    })
  })

  // #2303: the pin flag no longer controls the band, so nothing in the tab sends it.
  // A saved pin is left as it was (the field stays in the API, 1.0 contract).
  describe('the retired pin flag (#2303)', () => {
    it('saving an existing pinned field never sends show_on_row', async () => {
      const user = userEvent.setup()
      const pinnedA = { ...defA, show_on_row: true }
      mockApi.updateSwimlaneCustomFieldDefinition.mockResolvedValue({ ...pinnedA, name: 'A2' })
      const onFieldsUpdated = renderTab([pinnedA, defB])
      await user.click(screen.getByTitle('Edit A'))
      expect(screen.queryByRole('switch', { name: 'Pin to swimlane row' })).not.toBeInTheDocument()
      const name = screen.getByDisplayValue('A')
      await user.clear(name)
      await user.type(name, 'A2')
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalled())
      expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledTimes(1)
      expect(mockApi.updateSwimlaneCustomFieldDefinition.mock.calls[0][2]).not.toHaveProperty('show_on_row')
      expect(mockApi.updateSwimlaneCustomFieldDefinition.mock.calls[0][2]).toMatchObject({ name: 'A2' })
    })

    it('has no row Pin button for a pinned or unpinned field', () => {
      renderTab([{ ...defA, show_on_row: true }, defB])
      expect(screen.queryByRole('button', { name: /Pin A|unpin A|Pin B/ })).toBeNull()
    })
  })

  describe('type lock reason and Delete in the editor (#2194)', () => {
    const LOCK_RE = /The type can't be changed because swimlanes already have values/
    // The paragraph is the shared text, referenced by the type group.

    function renderWithValues(defs: SwimlaneCustomFieldDefinition[], onFieldsUpdated = vi.fn()) {
      const board = {
        ...makeBoard(defs),
        swimlanes: [makeSwimlane({ custom_field_values: [{ field_definition: 1, value: 'x' }] })],
      }
      render(<BoardSettingsSwimlaneFieldsTab board={board} isAdmin onFieldsUpdated={onFieldsUpdated} />)
      return onFieldsUpdated
    }

    it('explains the lock, the workaround and the data loss when the field has values', async () => {
      const user = userEvent.setup()
      renderWithValues([defA])
      await user.click(screen.getByTitle('Edit A'))
      const reason = screen.getByText(LOCK_RE)
      expect(reason).toHaveTextContent('add a new field of that type, then delete this one')
      expect(reason).toHaveTextContent('permanently deletes all of its values')
      expect(reason).toHaveTextContent("can't be recovered")
      expect(reason).toHaveTextContent(typeLockedMessage('swimlanes'))
      expect(screen.getByRole('group', { name: 'Field type' })).toHaveAccessibleDescription(typeLockedMessage('swimlanes'))
      expect(screen.getByRole('button', { name: /# Number/ })).not.toHaveAttribute('title')
      expect(screen.getByRole('button', { name: /# Number/ })).toBeDisabled()
    })

    it('shows no reason for a field without values or for a new field', async () => {
      const user = userEvent.setup()
      renderTab([defA])
      await user.click(screen.getByTitle('Edit A'))
      expect(screen.queryByText(LOCK_RE)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /# Number/ })).toBeEnabled()
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      await user.click(screen.getByRole('button', { name: '+ Add field' }))
      expect(screen.queryByText(LOCK_RE)).not.toBeInTheDocument()
    })

    it('offers Delete field only when editing an existing field', async () => {
      const user = userEvent.setup()
      renderTab([defA])
      expect(screen.queryByRole('button', { name: 'Delete field' })).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: '+ Add field' }))
      expect(screen.queryByRole('button', { name: 'Delete field' })).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      await user.click(screen.getByTitle('Edit A'))
      expect(screen.getByRole('button', { name: 'Delete field' })).toBeInTheDocument()
    })

    it('opens the existing confirmation, deletes, and closes the editor', async () => {
      const user = userEvent.setup()
      mockApi.deleteSwimlaneCustomFieldDefinition.mockResolvedValue(undefined)
      const onFieldsUpdated = renderTab([defA, defB])
      await user.click(screen.getByTitle('Edit A'))
      await user.click(screen.getByRole('button', { name: 'Delete field' }))
      const dialog = await screen.findByRole('dialog', { name: 'Delete field?' })
      await user.type(within(dialog).getByPlaceholderText('A'), 'A')
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([defB]))
      expect(mockApi.deleteSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, 1)
      expect(screen.queryByPlaceholderText(NAME)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: '+ Add field' })).toBeInTheDocument()
    })

    it('keeps the editor and its edits open when the DELETE fails', async () => {
      const user = userEvent.setup()
      mockApi.deleteSwimlaneCustomFieldDefinition.mockRejectedValue(new Error('boom'))
      const onFieldsUpdated = renderTab([defA, defB])
      await user.click(screen.getByTitle('Edit A'))
      await user.type(screen.getByPlaceholderText(NAME), ' 2')
      await user.click(screen.getByRole('button', { name: 'Delete field' }))
      const dialog = await screen.findByRole('dialog', { name: 'Delete field?' })
      await user.type(within(dialog).getByPlaceholderText('A'), 'A')
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
      await waitFor(() => expect(mockApi.deleteSwimlaneCustomFieldDefinition).toHaveBeenCalled())
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete field?' })).not.toBeInTheDocument())
      expect(screen.getByPlaceholderText(NAME)).toHaveValue('A 2')
      expect(onFieldsUpdated).not.toHaveBeenCalled()
    })

    it('disables Delete field while a save is in flight', async () => {
      const user = userEvent.setup()
      mockApi.updateSwimlaneCustomFieldDefinition.mockReturnValue(new Promise(() => {}))
      renderTab([defA])
      await user.click(screen.getByTitle('Edit A'))
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      expect(screen.getByRole('button', { name: 'Delete field' })).toBeDisabled()
    })

    it('announces a save error in a polite status region', async () => {
      const user = userEvent.setup()
      mockApi.updateSwimlaneCustomFieldDefinition.mockRejectedValue(new Error('boom'))
      renderTab([defA])
      await user.click(screen.getByTitle('Edit A'))
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      const err = await screen.findByText(/Couldn't save this field/)
      const status = screen.getAllByRole('status').find((el) => el.contains(err))
      expect(status).toBeDefined()
      expect(status).toHaveAttribute('aria-live', 'polite')
    })

    it('keeps Delete off the default focus and Save out of its neighbor slot', async () => {
      const user = userEvent.setup()
      renderTab([defA])
      await user.click(screen.getByTitle('Edit A'))
      const del = screen.getByRole('button', { name: 'Delete field' })
      const cancel = screen.getByRole('button', { name: 'Cancel' })
      const save = screen.getByRole('button', { name: 'Save field' })
      expect(del).not.toHaveFocus()
      expect(screen.getByPlaceholderText(NAME)).toHaveFocus()
      // DOM (= Tab) order: Delete, Cancel, Save.
      expect(del.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(cancel.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(del.className).toContain('bg-danger-bg')
      expect(del.className).toContain('mr-auto')
    })
  })

  describe('deleting a field', () => {
    it('stays disabled until the exact name is typed, then deletes', async () => {
      const user = userEvent.setup()
      mockApi.deleteSwimlaneCustomFieldDefinition.mockResolvedValue(undefined)
      const onFieldsUpdated = renderTab([defA, defB])
      await user.click(screen.getByTitle('Delete A'))
      const del = screen.getByRole('button', { name: 'Delete' })
      expect(del).toBeDisabled()
      await user.type(screen.getByPlaceholderText('A'), 'a')
      expect(del).toBeDisabled()
      await user.clear(screen.getByPlaceholderText('A'))
      await user.type(screen.getByPlaceholderText('A'), 'A')
      expect(del).toBeEnabled()
      await user.click(del)
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([defB]))
      expect(mockApi.deleteSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, 1)
      expect(screen.queryByText('Delete field?')).not.toBeInTheDocument()
    })

    // #2204: the opener (row ✕, or the editor's Delete field) is gone after the delete, so focus
    // goes to + Add field instead of dropping to <body>.
    it('row ✕: focus moves to + Add field after the delete (#2204)', async () => {
      const user = userEvent.setup()
      mockApi.deleteSwimlaneCustomFieldDefinition.mockResolvedValue(undefined)
      const onFieldsUpdated = renderTab([defA, defB])
      await user.click(screen.getByTitle('Delete A'))
      await user.type(screen.getByPlaceholderText('A'), 'A')
      await user.click(screen.getByRole('button', { name: 'Delete' }))
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([defB]))
      await waitFor(() => expect(screen.queryByText('Delete field?')).not.toBeInTheDocument())
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '+ Add field' }))
    })

    it('Delete field in the editor: focus moves to + Add field once the editor closes (#2204)', async () => {
      const user = userEvent.setup()
      mockApi.deleteSwimlaneCustomFieldDefinition.mockResolvedValue(undefined)
      const onFieldsUpdated = renderTab([defA, defB])
      await user.click(screen.getByTitle('Edit A'))
      await user.click(screen.getByRole('button', { name: 'Delete field' }))
      const dialog = await screen.findByRole('dialog', { name: 'Delete field?' })
      await user.type(within(dialog).getByPlaceholderText('A'), 'A')
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([defB]))
      await waitFor(() => expect(screen.queryByText('Delete field?')).not.toBeInTheDocument())
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '+ Add field' }))
    })

    it('deletes on Enter once the name matches', async () => {
      const user = userEvent.setup()
      mockApi.deleteSwimlaneCustomFieldDefinition.mockResolvedValue(undefined)
      const onFieldsUpdated = renderTab([defA])
      await user.click(screen.getByTitle('Delete A'))
      await user.type(screen.getByPlaceholderText('A'), 'A{Enter}')
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([]))
    })

    it('ignores Enter while the name does not match', async () => {
      const user = userEvent.setup()
      renderTab([defA])
      await user.click(screen.getByTitle('Delete A'))
      await user.type(screen.getByPlaceholderText('A'), 'x{Enter}')
      expect(mockApi.deleteSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
    })

    it('cancels without calling the API', async () => {
      const user = userEvent.setup()
      renderTab([defA])
      await user.click(screen.getByTitle('Delete A'))
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByText('Delete field?')).not.toBeInTheDocument()
      expect(mockApi.deleteSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
    })

    it('restores the field when the delete fails', async () => {
      const user = userEvent.setup()
      mockApi.deleteSwimlaneCustomFieldDefinition.mockRejectedValue(new Error('boom'))
      const onFieldsUpdated = renderTab([defA, defB])
      await user.click(screen.getByTitle('Delete A'))
      await user.type(screen.getByPlaceholderText('A'), 'A')
      await user.click(screen.getByRole('button', { name: 'Delete' }))
      await waitFor(() => expect(screen.queryByText('Delete field?')).not.toBeInTheDocument())
      expect(onFieldsUpdated).not.toHaveBeenCalled()
      expect(screen.getByTitle('Delete A')).toBeInTheDocument()
    })
  })

  describe('reordering', () => {
    const drag = (activeId: number, overId: number | null) =>
      act(async () => { dnd.onDragEnd!({ active: { id: activeId }, over: overId === null ? null : { id: overId } }) })

    it('sends the new id order and reports the server list', async () => {
      const serverList = [{ ...defB, position: 0 }, { ...defA, position: 1 }]
      mockApi.reorderSwimlaneCustomFields.mockResolvedValue(serverList)
      const onFieldsUpdated = renderTab([defA, defB])
      await drag(1, 2)
      expect(mockApi.reorderSwimlaneCustomFields).toHaveBeenCalledWith(1, [2, 1])
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith(serverList))
    })

    it.each([
      ['dropped outside the list', 1, null],
      ['dropped on itself', 1, 1],
      ['an id the list does not hold', 99, 2],
    ])('does nothing for a drag %s', async (_label, activeId, overId) => {
      renderTab([defA, defB])
      await drag(activeId, overId)
      expect(mockApi.reorderSwimlaneCustomFields).not.toHaveBeenCalled()
    })

    it('restores the previous order when the request fails', async () => {
      mockApi.reorderSwimlaneCustomFields.mockRejectedValue(new Error('boom'))
      const onFieldsUpdated = renderTab([defA, defB])
      await drag(1, 2)
      await waitFor(() => expect(mockApi.reorderSwimlaneCustomFields).toHaveBeenCalled())
      expect(onFieldsUpdated).not.toHaveBeenCalled()
      const names = screen.getAllByTitle(/^(?!Edit|Delete)[AB]$/).map((n) => n.textContent)
      expect(names).toEqual(['A', 'B'])
    })
  })
})

describe('SwimlaneFieldEditRow (#1140, #1236)', () => {
  // #1236 — this row is a real consumer of CustomFieldValueInput distinct
  // from CustomFieldEditRow: EditSwimlaneModal commits once behind an
  // explicit Save button, not per keystroke, so SwimlaneFieldEditRow passes
  // `debounceMs={0}` deliberately (see its own JSDoc). Prove the wiring:
  // a value change reaches `onChange` immediately, with no timer pending.
  it('a text field change reaches onChange immediately (debounceMs=0 contract)', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    render(<SwimlaneFieldEditRow definition={makeDef({ field_type: 'text' })} value="" onChange={onChange} />)
    act(() => {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new owner' } })
    })
    expect(onChange).toHaveBeenCalledWith('new owner')
    // Nothing pending — a debounce timer would still be queued here.
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })

  it('a checkbox field toggle reaches onChange immediately', () => {
    const onChange = vi.fn()
    render(
      <SwimlaneFieldEditRow
        definition={makeDef({ field_type: 'checkbox', name: 'Active' })}
        value="false"
        onChange={onChange}
      />,
    )
    fireEvent.click(screen.getByRole('switch'))
    expect(onChange).toHaveBeenLastCalledWith('true')
  })

  it('a dropdown field selection reaches onChange immediately', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(
      <SwimlaneFieldEditRow
        definition={makeDef({ field_type: 'dropdown', name: 'Region', choices: ['East', 'West'] })}
        value=""
        onChange={onChange}
      />,
    )
    await user.click(screen.getByRole('button', { name: /— No value —/ }))
    await user.click(screen.getByRole('menuitem', { name: 'West' }))
    expect(onChange).toHaveBeenCalledWith('West')
  })
})


describe('Swimlane URL fields (#1390)', () => {
  it('renders a pinned url value as a hostname link with the full URL in the chip title', () => {
    const def = makeDef({ id: 1, name: 'CRM', field_type: 'url' })
    renderRow(
      makeSwimlane({ custom_field_values: [{ field_definition: 1, value: 'https://www.crm.example.com/acct/42' }] }),
      [def]
    )
    const link = screen.getByRole('link', { name: 'Open crm.example.com in new tab' })
    expect(link).toHaveTextContent('crm.example.com')
    expect(link).toHaveAttribute('href', 'https://www.crm.example.com/acct/42')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByTitle('CRM: https://www.crm.example.com/acct/42')).toBeInTheDocument()
  })

  it('clips a long hostname on the one-line band at 20 characters; the full URL shows on focus (#2940, #2943)', () => {
    const def = makeDef({ id: 1, name: 'CRM', field_type: 'url' })
    renderRow(
      makeSwimlane({ custom_field_values: [{ field_definition: 1, value: 'https://a-very-long-subdomain.example.com/' }] }),
      [def]
    )
    expect(screen.getByRole('link')).not.toHaveTextContent('a-very-long-subdomain.example.com')
    const pair = screen.getByTestId('band-field')
    expect(pair).toHaveAttribute('tabindex', '0')
    act(() => pair.focus())
    expect(screen.getByRole('tooltip')).toHaveTextContent('CRM: https://a-very-long-subdomain.example.com/')
  })

  it('double-clicking the link does not open the swimlane editor', () => {
    const def = makeDef({ id: 1, name: 'CRM', field_type: 'url' })
    renderRow(
      makeSwimlane({ custom_field_values: [{ field_definition: 1, value: 'https://crm.example.com' }] }),
      [def]
    )
    fireEvent.doubleClick(screen.getByRole('link'))
    expect(screen.queryByTestId('edit-swimlane-modal')).not.toBeInTheDocument()
  })

  it('renders a legacy non-http value as plain text', () => {
    const def = makeDef({ id: 1, name: 'CRM', field_type: 'url' })
    renderRow(
      makeSwimlane({ custom_field_values: [{ field_definition: 1, value: 'data:text/html,hi' }] }),
      [def]
    )
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByText('data:text/html,hi')).toBeInTheDocument()
  })

  it('renders the url as a link in the field grid too', async () => {
    const defs = [
      makeDef({ id: 1, name: 'Owner', position: 0 }),
      makeDef({ id: 2, uid: 'sfuid0000002', name: 'Region', position: 1 }),
      makeDef({ id: 3, uid: 'sfuid0000003', name: 'CRM', field_type: 'url', position: 2 }),
    ]
    renderRow(makeSwimlane({ custom_field_values: [
      { field_definition: 1, value: 'J. Rivera' },
      { field_definition: 2, value: 'EMEA' },
      { field_definition: 3, value: 'https://crm.example.com/acct/42' },
    ] }), defs)
    expect(within(screen.getByTestId('swimlane-field-grid')).getByRole('link')).toHaveAttribute('href', 'https://crm.example.com/acct/42')
  })

  it('offers URL in the swimlane field type picker', async () => {
    const user = userEvent.setup()
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([])} isAdmin onFieldsUpdated={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '+ Add field' }))
    expect(screen.getByRole('button', { name: /↗ URL/ })).toBeInTheDocument()
  })

  it('the Edit Swimlane field row commits a normalized URL on blur, not per keystroke', () => {
    const onChange = vi.fn()
    render(<SwimlaneFieldEditRow definition={makeDef({ name: 'CRM', field_type: 'url' })} value="" onChange={onChange} />)
    const input = screen.getByRole('textbox', { name: 'CRM' })
    fireEvent.change(input, { target: { value: 'crm.example.com' } })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledWith('https://crm.example.com')
  })
})

describe('Swimlane multi-select fields (#1391)', () => {
  it('shows the first three entries on the one-line band and the rest as +N (#2940)', () => {
    const def = makeDef({ id: 1, name: 'Markets', field_type: 'multi_select', choices: ['EMEA', 'AMER', 'APAC', 'LATAM'] })
    renderRow(
      makeSwimlane({ custom_field_values: [{ field_definition: 1, value: '["EMEA","AMER","APAC","LATAM"]' }] }),
      [def]
    )
    expect(screen.getByText('EMEA')).toBeInTheDocument()
    expect(screen.getByText('APAC')).toBeInTheDocument()
    expect(screen.queryByText('LATAM')).not.toBeInTheDocument()
    expect(screen.getByText('+1')).toBeInTheDocument()
  })

  it('offers Multi-select in the swimlane field type picker', async () => {
    const user = userEvent.setup()
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([])} isAdmin onFieldsUpdated={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '+ Add field' }))
    await user.click(screen.getByRole('button', { name: /☰ Multi-select/ }))
    expect(screen.getByText('People can pick more than one choice.')).toBeInTheDocument()
    expect(screen.getByText('Choices')).toBeInTheDocument()
  })

  it('the Edit Swimlane field row hands the canonical value to the form on Done', async () => {
    const onChange = vi.fn()
    render(
      <SwimlaneFieldEditRow
        definition={makeDef({ name: 'Markets', field_type: 'multi_select', choices: ['EMEA', 'APAC'] })}
        value=""
        onChange={onChange}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: '— No value —, Markets' }))
    fireEvent.mouseDown(screen.getByRole('option', { name: 'APAC' }))
    fireEvent.mouseDown(screen.getByRole('option', { name: 'EMEA' }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onChange).toHaveBeenCalledWith('["EMEA","APAC"]')
  })
})

describe('BoardSettingsSwimlaneFieldsTab — number format (#1391)', () => {
  beforeEach(() => {
    Object.values(mockApi).forEach((m) => m.mockReset())
  })

  function renderTab(defs: SwimlaneCustomFieldDefinition[]) {
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />)
  }

  it('keeps both fields\' picks on the page and the board when replies land in reverse (#3524)', async () => {
    const a = makeDef({ id: 4, name: 'Aaa', position: 0, band_visibility: 'details' })
    const b = makeDef({ id: 5, name: 'Bbb', position: 1, band_visibility: 'details' })
    const land: (() => void)[] = []
    mockApi.updateSwimlaneCustomFieldDefinition.mockImplementation((_b: number, id: number, d: object) => new Promise((resolve) => { land.push(() => resolve({ ...(id === 4 ? a : b), ...d })) }))
    const onFieldsUpdated = vi.fn()
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([a, b])} isAdmin onFieldsUpdated={onFieldsUpdated} />)
    const show = (f: string) => within(screen.getByRole('radiogroup', { name: `Show ${f}` })).getByRole('radio', { name: 'Hidden' })
    fireEvent.click(show('Aaa'))
    fireEvent.click(show('Bbb'))
    await act(async () => land[1]())
    await act(async () => land[0]())
    expect(show('Aaa')).toHaveAttribute('aria-checked', 'true')
    expect(show('Bbb')).toHaveAttribute('aria-checked', 'true')
    expect(onFieldsUpdated.mock.lastCall?.[0].map((f: SwimlaneCustomFieldDefinition) => f.band_visibility)).toEqual(['hidden', 'hidden'])
  })

  it.each([
    ['one of two refused keeps the other', [false, true], ['details', 'hidden']],
    ['both refused on a board with no tiers leaves it with none', [false, false], [null, null]],
  ])('%s (#3524)', async (_name, ok, stored) => {
    const start = ok[1] ? 'details' as const : null
    const defs = [makeDef({ id: 4, name: 'Aaa', position: 0, band_visibility: start }), makeDef({ id: 5, name: 'Bbb', position: 1, band_visibility: start })]
    const land: (() => void)[] = []
    mockApi.updateSwimlaneCustomFieldDefinition.mockImplementation((_b: number, id: number, d: object) => new Promise((resolve, reject) => {
      land.push(() => (ok[id - 4] ? resolve({ ...defs[id - 4], ...d }) : reject(new Error('400'))))
    }))
    const onFieldsUpdated = vi.fn()
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={onFieldsUpdated} />)
    const show = (f: string) => within(screen.getByRole('radiogroup', { name: `Show ${f}` })).getByRole('radio', { name: 'Hidden' })
    fireEvent.click(show('Aaa'))
    fireEvent.click(show('Bbb'))
    await act(async () => land[0]())
    await act(async () => land[1]())
    expect(onFieldsUpdated.mock.lastCall?.[0].map((f: SwimlaneCustomFieldDefinition) => f.band_visibility)).toEqual(stored)
  })

  it.each([['first', 0], ['second', 1]])('on a board with no tiers, a refused pick keeps its derived tier when the other saves, %s reply first (#3524)', async (_n, firstReply) => {
    const defs = [makeDef({ id: 4, name: 'Aaa', position: 0, band_visibility: null }), makeDef({ id: 5, name: 'Bbb', position: 1, band_visibility: null })]
    const land: (() => void)[] = []
    mockApi.updateSwimlaneCustomFieldDefinition.mockImplementation((_b: number, id: number, d: object) => new Promise((resolve, reject) => {
      land.push(() => (id === 5 ? resolve({ ...defs[1], ...d }) : reject(new Error('400'))))
    }))
    const onFieldsUpdated = vi.fn()
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={onFieldsUpdated} />)
    const show = (f: string) => within(screen.getByRole('radiogroup', { name: `Show ${f}` })).getByRole('radio', { name: 'Hidden' })
    fireEvent.click(show('Aaa'))
    fireEvent.click(show('Bbb'))
    await act(async () => land[firstReply]())
    await act(async () => land[1 - firstReply]())
    expect(onFieldsUpdated.mock.lastCall?.[0].map((f: SwimlaneCustomFieldDefinition) => f.band_visibility)).toEqual(['band', 'hidden'])
  })

  it('a refused pick after the board gained tiers does not clear every tier (#3524)', async () => {
    const make = (v: 'band' | null) => [makeDef({ id: 4, name: 'Aaa', position: 0, band_visibility: v }), makeDef({ id: 5, name: 'Bbb', position: 1, band_visibility: v })]
    mockApi.updateSwimlaneCustomFieldDefinition.mockRejectedValue(new Error('400'))
    const onFieldsUpdated = vi.fn()
    const view = render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(make(null))} isAdmin onFieldsUpdated={onFieldsUpdated} />)
    const show = () => within(screen.getByRole('radiogroup', { name: 'Show Aaa' })).getByRole('radio', { name: 'Hidden' })
    await act(async () => { fireEvent.click(show()) })
    view.rerender(<BoardSettingsSwimlaneFieldsTab board={makeBoard(make('band'))} isAdmin onFieldsUpdated={onFieldsUpdated} />)
    await act(async () => { fireEvent.click(show()) })
    expect(onFieldsUpdated.mock.lastCall?.[0].map((f: SwimlaneCustomFieldDefinition) => f.band_visibility)).toEqual(['band', 'band'])
  })

  describe('a list reply keeps a Show pick saved while it was out (#3524)', () => {
    const a = makeDef({ id: 4, name: 'Aaa', position: 0, band_visibility: 'details' })
    const b = makeDef({ id: 5, name: 'Bbb', position: 1, band_visibility: 'details' })
    const tiersOf = (list: SwimlaneCustomFieldDefinition[]) => Object.fromEntries(list.map((f) => [f.name, f.band_visibility]))
    let land: () => void = () => {}
    let fail: () => void = () => {}
    const pending = (value: unknown) => () => new Promise((resolve, reject) => { land = () => resolve(value); fail = () => reject(new Error('x')) })
    function setup() {
      mockApi.updateSwimlaneCustomFieldDefinition.mockImplementation((_b: number, id: number, d: object) => Promise.resolve({ ...(id === 4 ? a : b), ...d }))
      const onFieldsUpdated = vi.fn()
      render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([a, b])} isAdmin onFieldsUpdated={onFieldsUpdated} />)
      return onFieldsUpdated
    }
    const radio = () => within(screen.getByRole('radiogroup', { name: 'Show Aaa' })).getByRole('radio', { name: 'Hidden' })
    const pick = () => act(async () => { fireEvent.click(radio()) })

    it('field editor Save', async () => {
      const onFieldsUpdated = setup()
      mockApi.updateSwimlaneCustomFieldDefinition.mockImplementationOnce(pending(b))
      fireEvent.click(screen.getByTitle('Edit Bbb'))
      fireEvent.click(screen.getByRole('button', { name: 'Save field' }))
      await pick()
      await act(async () => land())
      expect(tiersOf(onFieldsUpdated.mock.lastCall![0])).toEqual({ Aaa: 'hidden', Bbb: 'details' })
    })

    it('create', async () => {
      const user = userEvent.setup()
      const onFieldsUpdated = setup()
      mockApi.createSwimlaneCustomFieldDefinition.mockImplementation(pending(makeDef({ id: 9, name: 'New', position: 2, band_visibility: 'hidden' })))
      await user.click(screen.getByRole('button', { name: '+ Add field' }))
      await user.type(screen.getByPlaceholderText('e.g. Account owner'), 'New')
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      await pick()
      await act(async () => land())
      expect(tiersOf(onFieldsUpdated.mock.lastCall![0])).toEqual({ Aaa: 'hidden', Bbb: 'details', New: 'hidden' })
    })

    it.each([['saved', true, { Aaa: 'hidden' }], ['refused', false, { Aaa: 'hidden', Bbb: 'details' }]])('delete, %s', async (_n, ok, expected) => {
      const user = userEvent.setup()
      const onFieldsUpdated = setup()
      mockApi.deleteSwimlaneCustomFieldDefinition.mockImplementation(pending(undefined))
      await user.click(screen.getByTitle('Delete Bbb'))
      const dialog = await screen.findByRole('dialog', { name: 'Delete field?' })
      await user.type(within(dialog).getByPlaceholderText('Bbb'), 'Bbb')
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
      // The dialog hides the list from the accessibility tree while the DELETE is out.
      await act(async () => { fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Show Aaa', hidden: true })).getByRole('radio', { name: 'Hidden', hidden: true })) })
      await act(async () => (ok ? land() : fail()))
      expect(tiersOf(onFieldsUpdated.mock.lastCall![0])).toEqual(expected)
    })

    it.each([['saved', true], ['refused', false]])('drag reorder, %s', async (_n, ok) => {
      const onFieldsUpdated = setup()
      mockApi.reorderSwimlaneCustomFields.mockImplementation(pending([{ ...b, position: 0 }, { ...a, position: 1 }]))
      await act(async () => { dnd.onDragEnd!({ active: { id: 5 }, over: { id: 4 } }) })
      await pick()
      await act(async () => (ok ? land() : fail()))
      expect(radio()).toHaveAttribute('aria-checked', 'true')
      expect(tiersOf(onFieldsUpdated.mock.lastCall![0])).toEqual({ Aaa: 'hidden', Bbb: 'details' })
    })
  })

  it('ignores a second Show pick until the first is saved, so the two cannot land in reverse (#3524)', async () => {
    const def = makeDef({ id: 4, name: 'Tier', band_visibility: 'details' })
    let land: () => void = () => {}
    mockApi.updateSwimlaneCustomFieldDefinition.mockClear()
    mockApi.updateSwimlaneCustomFieldDefinition.mockReturnValueOnce(new Promise((resolve) => { land = () => resolve({ ...def, band_visibility: 'hidden' }) }))
    renderTab([def])
    const show = (name: string) => within(screen.getByRole('radiogroup', { name: 'Show Tier' })).getByRole('radio', { name })
    fireEvent.click(show('Hidden'))
    fireEvent.click(show('Band'))
    expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledTimes(1)
    expect(show('Hidden')).toHaveAttribute('aria-checked', 'true')
    await act(async () => land())
    mockApi.updateSwimlaneCustomFieldDefinition.mockResolvedValueOnce({ ...def, band_visibility: 'band' })
    await act(async () => { fireEvent.click(show('Band')) })
    expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenLastCalledWith(1, 4, { band_visibility: 'band' })
  })

  it('shows the Format block only for number and sends the options on create', async () => {
    const user = userEvent.setup()
    mockApi.createSwimlaneCustomFieldDefinition.mockResolvedValue(makeDef({ id: 9, name: 'ARR', field_type: 'number' }))
    renderTab([])
    await user.click(screen.getByRole('button', { name: '+ Add field' }))
    await user.type(screen.getByPlaceholderText('e.g. Account owner'), 'ARR')
    expect(screen.queryByText('Format')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /# Number/ }))
    await user.type(screen.getByLabelText('Prefix'), '€')
    await user.type(screen.getByLabelText('Suffix'), 'k')
    await user.type(screen.getByLabelText('Decimals'), '1')
    expect(screen.getByText('Preview: €1,234.5k')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save field' }))
    await waitFor(() => expect(mockApi.createSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, {
      name: 'ARR', field_type: 'number', choices: undefined, help_text: undefined, is_admin_only: true,
      number_prefix: '€', number_suffix: 'k', number_decimals: 1, number_style: 'plain' as const,
      // #2217: a number field always sends its (here: off) thresholds.
      threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null,
    }))
  })

  it('a Currency (USD) preset with whole dollars sends number_style and the filled options (#3017)', async () => {
    const user = userEvent.setup()
    mockApi.createSwimlaneCustomFieldDefinition.mockResolvedValue(makeDef({ id: 9, name: 'ARR', field_type: 'number' }))
    renderTab([])
    await user.click(screen.getByRole('button', { name: '+ Add field' }))
    await user.type(screen.getByPlaceholderText('e.g. Account owner'), 'ARR')
    await user.click(screen.getByRole('button', { name: /# Number/ }))
    await user.click(screen.getByRole('radio', { name: 'Currency (USD)' }))
    await user.click(screen.getByRole('radio', { name: 'Whole dollars' }))
    expect(screen.getByText('Preview: $1,235')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save field' }))
    await waitFor(() => expect(mockApi.createSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, {
      name: 'ARR', field_type: 'number', choices: undefined, help_text: undefined, is_admin_only: true,
      number_prefix: '$', number_suffix: '', number_decimals: 0, number_style: 'currency',
      // #2217: a number field always sends its (here: off) thresholds.
      threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null,
    }))
  })

  it('refuses to save an out-of-range decimals value', async () => {
    const user = userEvent.setup()
    renderTab([])
    await user.click(screen.getByRole('button', { name: '+ Add field' }))
    await user.type(screen.getByPlaceholderText('e.g. Account owner'), 'ARR')
    await user.click(screen.getByRole('button', { name: /# Number/ }))
    await user.type(screen.getByLabelText('Decimals'), '-1')
    expect(filledAlert()).toHaveTextContent('Enter 0 to 10.')
    await user.click(screen.getByRole('button', { name: 'Save field' }))
    expect(mockApi.createSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
  })

  it('loads and patches an existing format', async () => {
    const user = userEvent.setup()
    const def = makeDef({ id: 3, name: 'ARR', field_type: 'number', number_prefix: '$', number_decimals: 2, number_style: 'plain' as const })
    mockApi.updateSwimlaneCustomFieldDefinition.mockResolvedValue({ ...def, number_decimals: null, number_style: 'plain' as const })
    renderTab([def])
    await user.click(screen.getByTitle('Edit ARR'))
    expect(screen.getByLabelText('Prefix')).toHaveValue('$')
    expect(screen.getByText('Preview: $1,234.50')).toBeInTheDocument()
    await user.clear(screen.getByLabelText('Decimals'))
    expect(screen.getByText('Preview: $1,234.5')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save field' }))
    await waitFor(() => expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, 3, expect.objectContaining({
      number_prefix: '$', number_suffix: '', number_decimals: null, number_style: 'plain' as const,
    })))
  })
})

describe('BoardSettingsSwimlaneFieldsTab — choice colors (#1391)', () => {
  beforeEach(() => vi.clearAllMocks())

  function renderTab(defs: SwimlaneCustomFieldDefinition[]) {
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />)
  }

  it('picks, renames and saves row field colors through Save field', async () => {
    const user = userEvent.setup()
    const def = makeDef({ id: 4, name: 'Tier', field_type: 'dropdown', choices: ['Gold', 'Silver'], choice_colors: { Gold: 'amber', Silver: 'slate' } })
    mockApi.updateSwimlaneCustomFieldDefinition.mockResolvedValue(def)
    renderTab([def])
    await user.click(screen.getByTitle('Edit Tier'))
    expect(screen.getByRole('button', { name: 'Color for Gold: Amber' })).toBeInTheDocument()
    expect(screen.getByText('Renaming a choice resets its color.')).toBeInTheDocument()
    // Rename Silver: its color goes.
    const silver = screen.getByDisplayValue('Silver')
    await user.clear(silver)
    await user.type(silver, 'Platinum')
    expect(screen.getByRole('button', { name: 'Color for Platinum: Automatic' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Color for Platinum: Automatic' }))
    await user.click(screen.getByRole('radio', { name: 'Violet' }))
    expect(mockApi.updateSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Save field' }))
    await waitFor(() => expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, 4, expect.objectContaining({
      choices: ['Gold', 'Platinum'], choice_colors: { Gold: 'amber', Platinum: 'violet' },
    })))
  })

  it('shows no swatches for a non-choice type and sends no colors', async () => {
    const user = userEvent.setup()
    mockApi.createSwimlaneCustomFieldDefinition.mockResolvedValue(makeDef({ id: 9, name: 'ARR', field_type: 'number' }))
    renderTab([])
    await user.click(screen.getByRole('button', { name: '+ Add field' }))
    await user.type(screen.getByPlaceholderText('e.g. Account owner'), 'ARR')
    await user.click(screen.getByRole('button', { name: /# Number/ }))
    expect(screen.queryByRole('button', { name: /Color for/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save field' }))
    await waitFor(() => expect(mockApi.createSwimlaneCustomFieldDefinition).toHaveBeenCalled())
    expect(mockApi.createSwimlaneCustomFieldDefinition.mock.calls[0][1].choice_colors).toBeUndefined()
  })

  it('renders a colored row-header chip through the row', () => {
    const def = makeDef({ id: 4, name: 'Tier', field_type: 'dropdown', choices: ['Gold'], choice_colors: { Gold: 'amber' } })
    const { container } = renderRow(makeSwimlane({ custom_field_values: [{ field_definition: 4, value: 'Gold' }] }), [def])
    const badge = container.querySelector('.cf-choice-badge')
    expect(badge).not.toBeNull()
    expect(badge).toHaveTextContent('Gold')
  })
})

// ── #2439: Band / Details / Hidden tiers ─────────────────────────────────────
describe('lane field tiers (#2439)', () => {
  const tiered = () => [
    makeDef({ id: 1, name: 'Owner', position: 0, band_visibility: 'band' }),
    makeDef({ id: 2, name: 'Region', position: 1, band_visibility: 'details' }),
    makeDef({ id: 3, name: 'Notes', position: 2, band_visibility: 'hidden' }),
    makeDef({ id: 4, name: 'Secret', position: 3, band_visibility: 'hidden', is_admin_only: true }),
  ]
  const lane = () => makeSwimlane({ custom_field_values: [
    { field_definition: 1, value: 'Diane' }, { field_definition: 3, value: 'Renewal soon' }, { field_definition: 4, value: 'Top' },
  ] })

  it('shows Band fields, the Details toggle, then details, Hidden on band and the footer', async () => {
    const onManageSwimlaneFields = vi.fn()
    renderRow(lane(), tiered(), false, { onManageSwimlaneFields })
    expect(screen.getByText('Diane')).toBeInTheDocument()
    const toggle = screen.getByTestId('swimlane-fields-toggle')
    // #2926: renderRow opened Details; the toggle reads Details either way.
    expect(toggle).toHaveTextContent(/^Details$/)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveAccessibleName(/^Hide details for/)
    expect(screen.getByText('Diane')).toBeInTheDocument()
    const group = screen.getByTestId('swimlane-hidden-group')
    expect(group).toHaveAccessibleName('Hidden on band')
    expect(within(group).getByText('Renewal soon')).toBeInTheDocument()
    expect(screen.getByTestId('swimlane-lane-details-footer')).toHaveTextContent('1 in details · 2 hidden on band')
    await userEvent.click(screen.getByRole('button', { name: 'Manage swimlane fields' }))
    expect(onManageSwimlaneFields).toHaveBeenCalled()
  })

  it('a non-admin reads a Hidden field, without admin-only fields in any count or the manage link', async () => {
    renderRow(lane(), tiered(), false, { isAdmin: false, onEditFieldOrder: vi.fn(), onManageSwimlaneFields: vi.fn() })
    const toggle = screen.getByTestId('swimlane-fields-toggle')
    // #2926: renderRow opened Details; the toggle reads Details either way.
    expect(toggle).toHaveTextContent(/^Details$/)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(within(screen.getByTestId('swimlane-hidden-group')).getByText('Renewal soon')).toBeInTheDocument()
    expect(screen.queryByText('Secret')).not.toBeInTheDocument()
    expect(screen.getByTestId('swimlane-lane-details-footer')).toHaveTextContent('1 in details · 1 hidden on band')
    expect(screen.queryByRole('button', { name: 'Manage swimlane fields' })).not.toBeInTheDocument()
  })

  it('with isAdmin absent, treats the viewer as a non-admin: an admin-only field is not shown, counted or listed (#1075)', async () => {
    renderRow(lane(), tiered(), false, { isAdmin: undefined })
    const toggle = screen.getByTestId('swimlane-fields-toggle')
    // #2926: renderRow opened Details; the toggle reads Details either way.
    expect(toggle).toHaveTextContent(/^Details$/)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(within(screen.getByTestId('swimlane-hidden-group')).getByText('Renewal soon')).toBeInTheDocument()
    expect(screen.queryByText('Secret')).not.toBeInTheDocument()
    expect(screen.queryByText('Top')).not.toBeInTheDocument()
    expect(screen.getByTestId('swimlane-lane-details-footer')).toHaveTextContent('1 in details · 1 hidden on band')
  })

  // #2658 "Yes, switch now": a board with every tier null renders the tiers by position.
  describe('a board with no tiers set (#2658)', () => {
    const unset = (n: number, extra: (i: number) => Partial<SwimlaneCustomFieldDefinition> = () => ({})) =>
      Array.from({ length: n }, (_, i) => makeDef({ id: i + 1, uid: `sfuid${String(i + 1).padStart(7, '0')}`, name: `F${i}`, position: i, band_visibility: null, ...extra(i) }))
    const valued = (n: number) => makeSwimlane({ custom_field_values: Array.from({ length: n }, (_, i) => ({ field_definition: i + 1, value: `v${i}` })) })

    it('shows the first two on the band, the Details toggle, the footer and Manage swimlane fields for an admin', async () => {
      const onManageSwimlaneFields = vi.fn()
      renderRow(valued(3), unset(3), false, { onManageSwimlaneFields })
      expect(within(screen.getByTestId('swimlane-band-fields')).getByText('v0')).toBeInTheDocument()
      const toggle = screen.getByTestId('swimlane-fields-toggle')
      // #2926: renderRow opened Details; the toggle reads Details either way.
      expect(toggle).toHaveTextContent(/^Details$/)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      expect(screen.queryByTestId('swimlane-hidden-group')).not.toBeInTheDocument()
      expect(screen.getByTestId('swimlane-lane-details-footer')).toHaveTextContent('1 in details')
      await userEvent.click(screen.getByRole('button', { name: 'Manage swimlane fields' }))
      expect(onManageSwimlaneFields).toHaveBeenCalled()
      expect(screen.queryByRole('button', { name: 'Change field order' })).not.toBeInTheDocument()
    })

    it('grows the cap to fit: 12 fields keep all 10 past the band in details, none hidden', async () => {
      renderRow(valued(12), unset(12))
      const toggle = screen.getByTestId('swimlane-fields-toggle')
      // #2926: renderRow opened Details; the toggle reads Details either way.
      expect(toggle).toHaveTextContent(/^Details$/)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      expect(screen.queryByTestId('swimlane-hidden-group')).not.toBeInTheDocument()
      expect(screen.getByTestId('swimlane-lane-details-footer')).toHaveTextContent('10 in details')
    })

    it('past 2 + 16 fields the rest are Hidden on band, readable by a non-admin, with no manage link', async () => {
      renderRow(valued(20), unset(20), false, { isAdmin: false, onManageSwimlaneFields: vi.fn() })
      const toggle = screen.getByTestId('swimlane-fields-toggle')
      // #2926: renderRow opened Details; the toggle reads Details either way.
      expect(toggle).toHaveTextContent(/^Details$/)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      const group = screen.getByTestId('swimlane-hidden-group')
      expect(within(group).getByText('v19')).toBeInTheDocument()
      expect(screen.getByTestId('swimlane-lane-details-footer')).toHaveTextContent('16 in details · 2 hidden on band')
      expect(screen.queryByRole('button', { name: 'Manage swimlane fields' })).not.toBeInTheDocument()
    })

    it('a non-admin never counts or sees an admin-only field', async () => {
      renderRow(valued(4), unset(4, (i) => ({ is_admin_only: i === 3 })), false, { isAdmin: false })
      const toggle = screen.getByTestId('swimlane-fields-toggle')
      // #2926: renderRow opened Details; the toggle reads Details either way.
      expect(toggle).toHaveTextContent(/^Details$/)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      expect(screen.queryByText('F3')).not.toBeInTheDocument()
      expect(screen.queryByText('v3')).not.toBeInTheDocument()
    })
  })
})

describe('BoardSettingsSwimlaneFieldsTab tiers (#2439)', () => {
  const legacy = () => [0, 1, 2, 3].map((i) => makeDef({ id: i + 1, name: `F${i}`, position: i, band_visibility: null }))

  it('shows derived tiers and counters on a legacy board, with the filters and help lines and the preview', () => {
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(legacy())} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()} />)
    expect(screen.getByText('Choose where each field appears on the lane band. Drag to reorder.')).toBeInTheDocument()
    expect(screen.getByTestId('swimlane-band-counter')).toHaveTextContent('2 / 6')
    expect(screen.getByText('Beside the lane name · up to 6')).toBeInTheDocument()
    expect(screen.getByTestId('swimlane-details-counter')).toHaveTextContent('2 / 6')
    expect(within(screen.getByRole('radiogroup', { name: 'Show F2' })).getByRole('radio', { name: 'Band' })).not.toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByText(/Every field can be searched and used in filters/)).toBeInTheDocument()
    expect(screen.getByTestId('swimlane-tier-preview-toggle')).toHaveTextContent(/^Details$/)
  })

  it('the preview formats band values with the band renderer, not the raw stored text', () => {
    const defs = [
      makeDef({ id: 1, name: 'Regions', field_type: 'multi_select', choices: ['EMEA', 'APAC'], position: 0, band_visibility: 'band' }),
      makeDef({ id: 2, name: 'Quota', field_type: 'number', number_suffix: 'k', position: 1, band_visibility: 'band' }),
      makeDef({ id: 3, name: 'Notes', position: 2, band_visibility: 'details' }),
      makeDef({ id: 4, name: 'Region', position: 3, band_visibility: 'hidden' }),
    ]
    const lane = makeSwimlane({ custom_field_values: [{ field_definition: 1, value: '["EMEA","APAC"]' }, { field_definition: 2, value: '600' }] })
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs, [lane])} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()} />)
    const preview = screen.getByTestId('swimlane-tier-preview')
    expect(preview).not.toHaveTextContent('["EMEA"')
    expect(within(preview).getByText('EMEA')).toBeInTheDocument()
    expect(within(preview).getByText('APAC')).toBeInTheDocument()
    expect(preview).toHaveTextContent('600k')
    expect(preview).toHaveTextContent('Details: Notes')
    expect(preview).toHaveTextContent('Hidden on band: Region')
  })

  it('a tier change materializes locally and PATCHes band_visibility', async () => {
    const onFieldsUpdated = vi.fn()
    mockApi.updateSwimlaneCustomFieldDefinition.mockResolvedValue(makeDef({ id: 3, name: 'F2', position: 2, band_visibility: 'hidden' }))
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(legacy())} isAdmin onFieldsUpdated={onFieldsUpdated} onUpdateBoardSettings={vi.fn()} />)
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'Show F2' })).getByRole('radio', { name: 'Hidden' }))
    expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, 3, { band_visibility: 'hidden' })
    const last = onFieldsUpdated.mock.calls.at(-1)![0] as SwimlaneCustomFieldDefinition[]
    expect(last.map((f) => f.band_visibility)).toEqual(['band', 'band', 'hidden', 'details'])
  })

  it('a blocked option does nothing; a server 400 reverts and shows the reason', async () => {
    const defs = [
      makeDef({ id: 1, name: 'A', position: 0, band_visibility: 'band' }),
      ...[2, 4, 5, 6, 7].map((id) => makeDef({ id, name: `B${id}`, position: id + 1, band_visibility: 'band' })),
      makeDef({ id: 3, name: 'C', position: 2, band_visibility: 'details' }),
    ]
    mockApi.updateSwimlaneCustomFieldDefinition.mockReset()
    mockApi.updateSwimlaneCustomFieldDefinition.mockRejectedValue({ response: { data: { band_visibility: ['Lane details hold 6 fields. Move one to Hidden first, or raise the limit.'] } } })
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()} />)
    const band = within(screen.getByRole('radiogroup', { name: 'Show C' })).getByRole('radio', { name: 'Band' })
    expect(band).toHaveAttribute('title', 'The band holds 6 fields. Move one to Details first.')
    await userEvent.click(band)
    expect(mockApi.updateSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'Show A' })).getByRole('radio', { name: 'Details' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Lane details hold 6 fields'))
    expect(within(screen.getByRole('radiogroup', { name: 'Show A' })).getByRole('radio', { name: 'Band' })).toHaveAttribute('aria-checked', 'true')
  })

  it('puts the admin-only padlock before the field name in DOM order (#2713)', () => {
    const defs = [makeDef({ id: 1, name: 'ARR', position: 0, is_admin_only: true })]
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />)
    const lock = screen.getByLabelText('Admin-only field')
    // The Preview's lane also names the field; the arrangement row is the one with the padlock.
    const preview = screen.getByTestId('swimlane-tier-preview')
    const [name] = screen.getAllByText('ARR', { selector: 'span.break-words' }).filter((el) => !preview.contains(el))
    expect(lock.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('counts the Band fields that fit and says the rest are first in Details (#2940)', () => {
    const defs = [0, 1, 2, 3].map((i) => makeDef({ id: i + 1, name: `F${i}`, position: i, band_visibility: 'band' }))
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} bandSlots={3} />)
    expect(screen.getByTestId('swimlane-band-counter')).toHaveTextContent('4 / 6 · 3 fit on this screen')
    expect(screen.getByText(/list the rest first in Details/)).toBeInTheDocument()
    const preview = screen.getByTestId('swimlane-tier-preview')
    expect(within(screen.getByTestId('swimlane-tier-preview-band')).getAllByText(/^F\d/)).toHaveLength(3)
    expect(preview).toHaveTextContent('Details: F3')
    expect(preview).toHaveTextContent('On phones, Band fields stay beside the lane name.')
  })

  it('the cap select PATCHes the board and disables caps below the details count; Find narrows the list', async () => {
    const onUpdateBoardSettings = vi.fn()
    const defs = Array.from({ length: 7 }, (_, i) => makeDef({ id: i + 1, name: `Field ${i}`, position: i, band_visibility: i < 2 ? 'band' : 'details' }))
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={onUpdateBoardSettings} />)
    const select = screen.getByRole('combobox', { name: /, In lane details up to$/ })
    fireEvent.click(select)
    expect(screen.getByRole('option', { name: '4' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('option', { name: '4' })).toHaveAccessibleDescription(/^below the \d+ in Details$/)
    fireEvent.click(select)
    pickOption(select, '9')
    expect(onUpdateBoardSettings).toHaveBeenCalledWith({ lane_details_cap: 9 })
    await userEvent.type(screen.getByPlaceholderText('Find a field'), 'Field 3')
    expect(screen.getAllByRole('radiogroup')).toHaveLength(1)
  })

  describe('a board with no tiers set grows its cap to fit (#2658)', () => {
    const unset = (n: number) => Array.from({ length: n }, (_, i) => makeDef({ id: i + 1, name: `Field ${i}`, position: i, band_visibility: null }))

    it('reads 12 fields as 10 in details at a cap of 12, with the lower caps disabled', () => {
      render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(unset(12))} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()} />)
      expect(screen.getByTestId('swimlane-details-counter')).toHaveTextContent('10 / 12')
      const select = screen.getByRole('combobox', { name: /, In lane details up to$/ })
      expect(select).toHaveTextContent('12')
      fireEvent.click(select)
      expect(screen.getByRole('option', { name: '9' })).toHaveAccessibleDescription('below the 10 in Details')
      expect(screen.getByRole('option', { name: '9' })).toHaveAttribute('aria-disabled', 'true')
      expect(screen.getByRole('option', { name: '16' })).not.toHaveAttribute('aria-disabled')
    })

    it('keeps an admin cap above what the fields need', () => {
      render(<BoardSettingsSwimlaneFieldsTab board={{ ...makeBoard(unset(3)), lane_details_cap: 16 }} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()} />)
      expect(screen.getByTestId('swimlane-details-counter')).toHaveTextContent('1 / 16')
    })

    it('a first tier write keeps the grown cap until the board.updated lands, and reverts it on failure', async () => {
      const onFieldsUpdated = vi.fn()
      mockApi.updateSwimlaneCustomFieldDefinition.mockResolvedValueOnce(makeDef({ id: 3, name: 'Field 2', position: 2, band_visibility: 'hidden' }))
      const board = makeBoard(unset(9))
      const { rerender } = render(<BoardSettingsSwimlaneFieldsTab board={board} isAdmin onFieldsUpdated={onFieldsUpdated} onUpdateBoardSettings={vi.fn()} />)
      expect(screen.getByTestId('swimlane-details-counter')).toHaveTextContent('7 / 9')
      await userEvent.click(within(screen.getByRole('radiogroup', { name: 'Show Field 2' })).getByRole('radio', { name: 'Hidden' }))
      // The stored cap is still 6 here, but the materialized board reads at the grown 9.
      expect(screen.getByTestId('swimlane-details-counter')).toHaveTextContent('6 / 9')
      const last = onFieldsUpdated.mock.calls.at(-1)![0] as SwimlaneCustomFieldDefinition[]
      rerender(<BoardSettingsSwimlaneFieldsTab board={{ ...board, swimlane_custom_field_definitions: last, lane_details_cap: 9 }} isAdmin onFieldsUpdated={onFieldsUpdated} onUpdateBoardSettings={vi.fn()} />)
      expect(screen.getByTestId('swimlane-details-counter')).toHaveTextContent('6 / 9')

      mockApi.updateSwimlaneCustomFieldDefinition.mockRejectedValueOnce({ response: { data: { band_visibility: ['nope'] } } })
      rerender(<BoardSettingsSwimlaneFieldsTab board={makeBoard(unset(9))} isAdmin onFieldsUpdated={onFieldsUpdated} onUpdateBoardSettings={vi.fn()} />)
      await userEvent.click(within(screen.getByRole('radiogroup', { name: 'Show Field 3' })).getByRole('radio', { name: 'Hidden' }))
      expect(await screen.findByText('nope')).toBeInTheDocument()
      expect(screen.getByTestId('swimlane-details-counter')).toHaveTextContent('7 / 9')
    })
  })
})

describe('lane toggle rule and untruncated names (#2723, #2722)', () => {
  const bandDefs = (n: number) => Array.from({ length: n }, (_, i) => makeDef({ id: i + 1, name: `B${i}`, position: i, band_visibility: 'band' }))

  // Ported from the pre-#2926 band tests: the same rules hold for Band fields on the band (#2940) and
  // for overflow and Details fields inside the Details panel.
  it('renders nothing for an empty-string Band value, never a ghost', () => {
    renderRow(makeSwimlane({ custom_field_values: [{ field_definition: 1, value: '' }] }), [makeDef({ id: 1, name: 'Owner', band_visibility: 'band' })])
    expect(screen.queryByText('Owner')).not.toBeInTheDocument()
  })

  it('drops a value whose definition is missing rather than crashing', () => {
    renderRow(makeSwimlane({ custom_field_values: [{ field_definition: 999, value: 'orphan' }] }), [makeDef({ id: 1, band_visibility: 'band' })])
    expect(screen.queryByText('orphan')).not.toBeInTheDocument()
  })

  it('marks an admin-only Band field with a padlock in the Details panel, and a public one without', () => {
    renderRow(makeSwimlane({ custom_field_values: [{ field_definition: 1, value: '480000' }, { field_definition: 2, value: 'EMEA' }] }), [
      makeDef({ id: 1, name: 'ARR', is_admin_only: true, band_visibility: 'band' }),
      makeDef({ id: 2, name: 'Region', position: 1, band_visibility: 'band' }),
    ])
    expect(screen.getAllByLabelText('Admin-only field')).toHaveLength(1)
    expect(within(screen.getByTestId('swimlane-band-fields')).getByText('ARR')).toBeInTheDocument()
  })

  it('the Details toggle works from the keyboard (Enter opens, Space closes)', async () => {
    const user = userEvent.setup()
    renderRow(makeSwimlane({ custom_field_values: [{ field_definition: 1, value: 'x' }] }), [makeDef({ id: 1, band_visibility: 'band' })], false, { keepClosed: true })
    const toggle = screen.getByTestId('swimlane-fields-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    toggle.focus()
    await user.keyboard('{Enter}')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard(' ')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('Escape dismisses the lane name tooltip and reaches no lower handler (#3155)', async () => {
    const onLower = vi.fn()
    render(<EscapeLowerHandlers onLower={onLower} />)
    renderRow(makeSwimlane({ name: 'Acme' }), [], false, { isAdmin: false, keepClosed: true })
    await act(async () => { screen.getByTestId('swimlane-name').focus() })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByTestId('swimlane-name-tooltip')).toBeNull()
    expect(onLower).not.toHaveBeenCalled()
  })

  it('#3452 — the lane name tooltip takes the pointer, and a press in it keeps focus and opens nothing', async () => {
    renderRow(makeSwimlane({ name: 'Acme' }), [], false, { isAdmin: true, keepClosed: true })
    await act(async () => { within(screen.getByTestId('swimlane-name')).getByRole('button').focus() })
    const tip = screen.getByTestId('swimlane-name-tooltip')
    expect(tip.className).not.toContain('pointer-events-none')
    expect(fireEvent.mouseDown(tip)).toBe(false)
    fireEvent.pointerDown(tip)
    fireEvent.click(tip)
    fireEvent.doubleClick(tip)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('swimlane-name-tooltip')).toBeInTheDocument()
  })

  it.each([true, false])('focusing a 60-character lane name shows it in full in a tooltip (isAdmin=%s)', async (isAdmin) => {
    const name = 'N'.repeat(30) + '-' + 'M'.repeat(29)
    renderRow(makeSwimlane({ name }), [], false, { isAdmin, keepClosed: true })
    expect(screen.queryByTestId('swimlane-name-tooltip')).toBeNull()
    const nameEl = screen.getByTestId('swimlane-name')
    // The admin's name is a rename button; a member's is a tab stop of its own.
    const target = isAdmin ? within(nameEl).getByRole('button') : nameEl
    expect(target.tabIndex).toBe(0)
    await act(async () => { target.focus() })
    expect(screen.getByRole('tooltip')).toHaveTextContent(name)
    await act(async () => { target.blur() })
    expect(screen.queryByTestId('swimlane-name-tooltip')).toBeNull()
  })

  it('the Preview mirrors the desktop band: inline Band fields, then the Details toggle with a chevron, inert (#2940)', () => {
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([...bandDefs(3), makeDef({ id: 9, name: 'Notes', position: 9, band_visibility: 'details' })])} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()} />)
    const band = screen.getByTestId('swimlane-tier-preview-band')
    expect(band).toHaveTextContent('B0')
    const toggle = within(band).getByTestId('swimlane-tier-preview-toggle')
    expect(toggle).toHaveTextContent(/^Details$/)
    expect(toggle.querySelector('svg')).not.toBeNull()
  })

  it('the Preview has no Details toggle when nothing sits behind it', () => {
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(bandDefs(2))} isAdmin onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()} />)
    expect(screen.queryByTestId('swimlane-tier-preview-toggle')).toBeNull()
  })
})

// #2722 — the Swimlane fields name wraps instead of truncating, in the editable list and the read-only list.
describe('Swimlane fields names are not truncated (#2722)', () => {
  it.each([true, false])('wraps the field name (isAdmin=%s)', (isAdmin) => {
    render(<BoardSettingsSwimlaneFieldsTab board={makeBoard([makeDef({ id: 1, name: 'A very long field name that would have been cut short', position: 0 })])} isAdmin={isAdmin} onFieldsUpdated={vi.fn()} onUpdateBoardSettings={vi.fn()} />)
    const name = screen.getByText('A very long field name that would have been cut short', { selector: 'span[title]' })
    expect(name.className).toContain('break-words')
    expect(name.className).not.toContain('truncate')
  })
})

describe('Threshold marks on lane fields (#2217)', () => {
  const spend = (o: Partial<SwimlaneCustomFieldDefinition> = {}) => makeDef({
    id: 1, name: 'Spend', field_type: 'number', number_prefix: '$', threshold_direction: 'above', threshold_warn: 5000, threshold_alert: 6000, ...o,
  })
  const lane = (values: [number, string][]) =>
    makeSwimlane({ custom_field_values: values.map(([field_definition, value]) => ({ field_definition, value })) })

  it('marks a Band field on the band and a Details field in the panel, and moves neither', () => {
    const defs = [
      spend({ band_visibility: 'band' }),
      spend({ id: 2, name: 'Cost', position: 1, band_visibility: 'details' }),
    ]
    renderRow(lane([[1, '5500'], [2, '7000']]), defs)
    const band = screen.getByTestId('swimlane-band-fields')
    expect(band.querySelectorAll('svg[data-threshold-mark]')).toHaveLength(1)
    expect(band.querySelector('svg[data-threshold-mark="warn"]')).toBeInTheDocument()
    expect(band).toHaveTextContent('Warning: at or above $5,000')
    // An alert does not promote its field out of Details.
    expect(band).not.toHaveTextContent('Cost')
    const grid = screen.getByTestId('swimlane-lane-details')
    expect(grid.querySelector('svg[data-threshold-mark="alert"]')).toBeInTheDocument()
    expect(grid).toHaveTextContent('Alert: at or above $6,000')
  })

  it('evaluates a date in the viewer\'s timezone on the band and in Details', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // 23:30 UTC on Jan 9 is already Jan 10 in Auckland and still Jan 9 in UTC.
    vi.setSystemTime(new Date('2026-01-09T23:30:00Z'))
    try {
      const renewal = (id: number, band_visibility: 'band' | 'details') => makeDef({
        id, name: `Renewal ${id}`, position: id, field_type: 'date', band_visibility,
        threshold_direction: 'below', threshold_alert_days: 0,
      })
      const defs = [renewal(1, 'band'), renewal(2, 'details')]
      const values: [number, string][] = [[1, '2026-01-10'], [2, '2026-01-10']]
      const { container, unmount } = renderRow(lane(values), defs, false, { userTimezone: 'Pacific/Auckland' })
      expect(container.querySelectorAll('svg[data-threshold-mark="alert"]')).toHaveLength(2)
      unmount()
      const utc = renderRow(lane(values), defs, false, { userTimezone: 'UTC' })
      expect(utc.container.querySelectorAll('svg[data-threshold-mark]')).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('Edit swimlane spells the threshold out under the input, from the draft value', () => {
    const { rerender } = render(<SwimlaneFieldEditRow definition={spend()} value="4999" onChange={vi.fn()} />)
    expect(screen.queryByTestId('custom-field-threshold')).not.toBeInTheDocument()
    rerender(<SwimlaneFieldEditRow definition={spend()} value="6000" onChange={vi.fn()} />)
    expect(screen.getByTestId('custom-field-threshold')).toHaveTextContent('Alert: at or above $6,000')
  })

  describe('Board settings', () => {
    beforeEach(() => { Object.values(mockApi).forEach((m) => m.mockReset()) })
    const renderTab = (defs: SwimlaneCustomFieldDefinition[]) =>
      render(<BoardSettingsSwimlaneFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />)

    it('offers Thresholds for number and date only, blocks an invalid draft, and sends the values', async () => {
      const user = userEvent.setup()
      mockApi.createSwimlaneCustomFieldDefinition.mockResolvedValue(spend({ id: 9 }))
      renderTab([])
      await user.click(screen.getByRole('button', { name: '+ Add field' }))
      await user.type(screen.getByPlaceholderText('e.g. Account owner'), 'Spend')
      expect(screen.queryByText('Thresholds')).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: /# Number/ }))
      expect(screen.getByTestId('threshold-legend')).toHaveTextContent('shown in bold on swimlanes.')
      await user.click(screen.getByRole('radio', { name: 'Above' }))
      await user.type(screen.getByLabelText('Warn at'), '5000')
      await user.type(screen.getByLabelText('Alert at'), '4000')
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      expect(mockApi.createSwimlaneCustomFieldDefinition).not.toHaveBeenCalled()
      await user.clear(screen.getByLabelText('Alert at'))
      await user.type(screen.getByLabelText('Alert at'), '6000')
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      await waitFor(() => expect(mockApi.createSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
        threshold_direction: 'above', threshold_warn: 5000, threshold_alert: 6000, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null,
      })))
    })

    it('loads stored thresholds, keeps them on a re-click of the same type, and clears them on a type change', async () => {
      const user = userEvent.setup()
      mockApi.updateSwimlaneCustomFieldDefinition.mockResolvedValue(spend())
      renderTab([spend()])
      await user.click(screen.getByTitle('Edit Spend'))
      expect(screen.getByLabelText('Warn at')).toHaveValue(5000)
      await user.click(screen.getByRole('button', { name: /# Number/ }))
      expect(screen.getByLabelText('Warn at')).toHaveValue(5000)
      await user.click(screen.getByRole('button', { name: /Date/ }))
      expect(screen.getByRole('radio', { name: 'Off' })).toBeChecked()
      expect(screen.getByLabelText('Warn at (days from today)')).toHaveValue(null)
      await user.click(screen.getByRole('button', { name: 'Save field' }))
      await waitFor(() => expect(mockApi.updateSwimlaneCustomFieldDefinition).toHaveBeenCalledWith(1, 1, expect.objectContaining({
        field_type: 'date', threshold_direction: '', threshold_warn: null, threshold_alert: null,
      })))
    })
  })
})
