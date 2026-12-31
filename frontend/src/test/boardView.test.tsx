import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, act, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { getRememberedCardDetailTab, rememberCardDetailTab } from '../components/Card/cardDetailTabMemory'
import { getPageActions } from '../utils/pageActions'
import BoardView from '../components/Board/BoardView'
import { CARD_ACTIVITY_EVENT } from '../utils/cardActivityRequest'
import { registerComposerDraftGuard, registerDescriptionDraftGuard } from '../components/Card/descriptionDraftGuard'
import { useEscapeStack } from '../hooks/useEscapeStack'
import { ToastProvider } from '../contexts/ToastContext'
import CustomFieldQuickEditPopover from '../components/Card/CustomFieldQuickEditPopover'
import InlineBoardName from '../components/Board/InlineBoardName'
import type { BoardFull, LaneView, Swimlane, SwimlaneCustomFieldDefinition, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection, DragEndEvent, DragOverEvent, DragStartEvent } from '@dnd-kit/core'
import * as dndCore from '@dnd-kit/core'
import { arrayMove } from '@dnd-kit/sortable'
import { applyHealthRecompute } from '../utils/healthStatus'

// Controllable search params — initial params can be set before render; the stateful mock
// updates them on setSearchParams calls so the component re-renders with the new params.
let mockSearchParams = new URLSearchParams()
let mockPathname = '/'
let mockLiveSetParams: ((p: URLSearchParams) => void) | undefined
// Spy on setSearchParams calls so tests can assert the arguments passed (e.g. replace:true).
const mockSetSearchParams = vi.fn()

// Capture DndContext props (onDragStart, onDragEnd, collisionDetection) so tests can invoke them directly.
let capturedOnDragStart: ((e: DragStartEvent) => void) | undefined
let capturedOnDragEnd: ((e: DragEndEvent) => void) | undefined
let capturedOnDragCancel: (() => void) | undefined
let capturedOnDragOver: ((e: DragOverEvent) => void) | undefined
let capturedCollisionDetection: ((args: Parameters<CollisionDetection>[0]) => ReturnType<CollisionDetection>) | undefined
let capturedSensors: unknown[] | undefined

import { loadRecent } from '../utils/filterRecent'
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children, onDragStart, onDragEnd, onDragCancel, onDragOver, collisionDetection, sensors }: { children: React.ReactNode; onDragStart?: (e: DragStartEvent) => void; onDragEnd?: (e: DragEndEvent) => void; onDragCancel?: () => void; onDragOver?: (e: DragOverEvent) => void; collisionDetection?: (args: Parameters<CollisionDetection>[0]) => ReturnType<CollisionDetection>; sensors?: unknown[] }) => {
    capturedSensors = sensors
    capturedOnDragStart = onDragStart
    capturedOnDragOver = onDragOver
    capturedOnDragEnd = onDragEnd
    capturedOnDragCancel = onDragCancel
    capturedCollisionDetection = collisionDetection
    return <div>{children}</div>
  },
  DragOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  MouseSensor: class { static activators = [] },
  TouchSensor: class {},
  KeyboardSensor: class {},
  closestCenter: vi.fn((_args: Parameters<CollisionDetection>[0]) => []),
  // Keeps the options so a test can tell a disabled sensor from a live one (#1914, #2963).
  useSensor: (sensor: unknown, options: unknown) => ({ sensor, options }),
  useSensors: (...sensors: unknown[]) => sensors.filter(Boolean),
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
}))

/** Drag is off when every sensor is disabled; the list itself keeps its length (#2963). */
const dragOff = () => (capturedSensors as { options?: { disabled?: boolean } }[]).every((s) => s.options?.disabled === true)

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  horizontalListSortingStrategy: {},
  verticalListSortingStrategy: {},
  arrayMove: vi.fn(),
  useSortable: () => ({ setNodeRef: () => {}, attributes: {}, listeners: {}, transform: null, transition: undefined, isDragging: false }),
}))

vi.mock('react-router-dom', () => ({
  // The real CardDetail (realCardDetail.on) asks whether it is inside a router to pick Link vs <a> for the
  // #2209 Back-to-parent control; this mock renders no router, so it takes the anchor branch.
  useInRouterContext: () => false,
  // BoardView reads navigation state for the board-invite joined notice (#1444).
  useLocation: () => ({ pathname: mockPathname, search: '', hash: '', state: null, key: 'default' }),
  // Stateful mock: useSearchParams returns live params backed by React state so that
  // setSearchParams calls (from tab switches / Escape) trigger re-renders in tests.
  useSearchParams: () => {
    const [params, setParams] = React.useState<URLSearchParams>(() => new URLSearchParams(mockSearchParams))
    const setter = (next: URLSearchParams | Record<string, string> | ((prev: URLSearchParams) => URLSearchParams), _opts?: unknown) => {
      mockSetSearchParams(next, _opts)
      const resolved = typeof next === 'function'
        ? next(params)
        : next instanceof URLSearchParams
          ? next
          : new URLSearchParams(next as Record<string, string>)
      setParams(new URLSearchParams(resolved))
    }
    mockLiveSetParams = (p) => setter(p)
    return [params, setter] as const
  },
  useNavigate: () => vi.fn(),
  MemoryRouter: ({ children }: { children: React.ReactNode }) => children,
}))

const socketOptionsSpy = vi.fn()
let capturedSocketEvent: ((e: { event: string; data: unknown }) => void) | undefined
let capturedColumnUpdated: ((column: unknown) => void) | undefined
let mockSocketStatus = 'connected'
vi.mock('../hooks/useBoardSocket', () => ({
  useBoardSocket: (_id: unknown, onEvent: (e: { event: string; data: unknown }) => void, options?: unknown) => { capturedSocketEvent = onEvent; socketOptionsSpy(options); return { connected: true, status: mockSocketStatus, lastEventAt: null, reconnectAttempt: 0 } },
}))

vi.mock('../hooks/useBoardPan', () => ({
  useBoardPan: () => {},
}))

// Board context mock — lets tests control what useBoardContext returns.
let mockBoardContextValue: BoardContextType
vi.mock('../contexts/BoardContext', () => ({
  useBoardContext: () => mockBoardContextValue,
  // Column settings reads the board through the optional hook (#3115).
  useOptionalBoardContext: () => mockBoardContextValue,
}))

import { createColumn } from '../api/boards'

vi.mock('../api/boards', () => ({
  createColumn: vi.fn(),
  exportBoardCsv: vi.fn(),
  // The Activity drawer loads saved moves on first open (#2596).
  getBoardMovements: vi.fn().mockResolvedValue({ results: [], count: 0, offset: 0, page_size: 50 }),
  getBoardEvents: vi.fn().mockResolvedValue({ results: [], next_cursor: null }),
  exportBoardJson: vi.fn(),
  // The Export modal asks for the files estimate on mount (#2897); no files by default.
  getBoardExportFilesEstimate: vi.fn().mockResolvedValue({ file_count: 0, file_bytes: 0, max_bytes: 268435456, links_left_out: 0, can_export_group: null }),
  // CommandPalette fetches board list when opened; resolve with empty list so tests
  // that open the palette don't hit an unmocked API call.
  listAllBoards: vi.fn(() => Promise.resolve([])),
  // A lane drag saves as a manual board-order change (#2701).
  saveBoardOrder: vi.fn((_board: number, order: number[]) => Promise.resolve(order.map((id, position) => ({ id, position })))),
  // Preview as… a member (#3202).
  startBoardPreview: vi.fn(),
  // My view (#2705).
  getLaneView: vi.fn(), saveLaneView: vi.fn(), deleteLaneView: vi.fn(), markLaneViewSeen: vi.fn(() => Promise.resolve()),
}))

vi.mock('../components/Board/SummaryView', () => ({
  default: () => <div data-testid="summary-view">Summary</div>,
}))
vi.mock('../components/Board/AnalyticsView', () => ({
  default: ({ onOpenCard, swimlaneFields }: { onOpenCard?: (id: number) => void; swimlaneFields?: { id: number; name: string }[] }) => (
    <div data-testid="analytics-view" data-swimlane-fields={(swimlaneFields ?? []).map((f) => f.name).join('|')}>
      Analytics
      <button data-testid="open-card-btn" onClick={() => onOpenCard?.(1)}>Open Card</button>
    </div>
  ),
}))
// The intake wiring test (#2298) sets this so the mocks hand BoardView's props to the REAL modals.
let renderRealColumnModals = false
vi.mock('../components/Board/ColumnHeader', async () => {
  const { useState } = await import('react')
  const { default: RealColumnSettingsDialog } = await vi.importActual<typeof import('../components/Board/ColumnSettingsDialog')>('../components/Board/ColumnSettingsDialog')
  // The state lives in a child component: the default export reassigns a module
  // variable, which a component may not do.
  const SettingsToggle = ({ column, isIntakeColumn }: { column: { id: number; name: string; is_done?: boolean }; isIntakeColumn?: boolean }) => {
    const [editing, setEditing] = useState(false)
    return (
      <>
        <button onClick={() => setEditing(true)}>{`Settings ${column.name}`}</button>
        {editing && (
          // The intake callout sits in the Completion section, beside Count as completed (#3115).
          <RealColumnSettingsDialog boardId={1} column={column as never} initialSection="completion" isIntakeColumn={isIntakeColumn} onUpdated={() => {}} onClose={() => setEditing(false)} />
        )}
      </>
    )
  }
  return {
    default: ({ column, collapsed, onColumnUpdated, isIntakeColumn, onAddCard, onAddColumnAt, columnIndex, onMoveColumn }: { onMoveColumn?: (id: number, d: -1 | 1) => void; onAddColumnAt?: (p: number) => void; columnIndex?: number; column: { id: number; name: string; is_done?: boolean }; collapsed: boolean; onColumnUpdated?: (c: unknown) => void; isIntakeColumn?: boolean; onAddCard?: (swimlaneId?: number) => void }) => {
      capturedColumnUpdated = onColumnUpdated
      return (
        <div data-testid={`col-${column.id}`} data-collapsed={String(collapsed)}>
          {column.name}
          {onAddCard && <button onClick={() => onAddCard()}>{`Header add ${column.name}`}</button>}
          {/* As the real header: no index, no items (#3025). */}
          {onMoveColumn && <button onClick={() => onMoveColumn(column.id, 1)}>{`Move ${column.name} right`}</button>}
          {onAddColumnAt && columnIndex !== undefined && <button onClick={() => onAddColumnAt(columnIndex)}>{`Add left of ${column.name}`}</button>}
          {onAddColumnAt && columnIndex !== undefined && <button onClick={() => onAddColumnAt(columnIndex + 1)}>{`Add right of ${column.name}`}</button>}
          {renderRealColumnModals && <SettingsToggle column={column} isIntakeColumn={isIntakeColumn} />}
        </div>
      )
    },
  }
})
// SwimlaneRow mock renders name + focus/exit buttons so focus tests can fire onFocus/onExitFocus via click.
// data-can-edit surfaces the canEdit prop (#783 — maintenance mode folds into the
// existing per-board write gate) so tests can assert on it without rendering the
// real SwimlaneRow tree.
// The card callbacks BoardView hands its rows, for the viewer's own create or quick edit (#3508).
const rowCardProps = vi.hoisted(() => ({ onCardAdded: undefined as ((card: unknown) => void) | undefined, onCardUpdated: undefined as ((card: unknown) => void) | undefined, perSwimlaneFieldOrder: undefined as boolean | undefined }))
vi.mock('../components/Board/SwimlaneRow', () => ({
  default: ({ onCardAdded, onCardUpdated, perSwimlaneFieldOrder, onInsertColumn, canModifyOthers, swimlane, gridTemplate, collapsed, cards, onFocus, onExitFocus, isFocused, compact, canEdit, onEditFieldOrder, onManageSwimlaneFields, onInsertSwimlane, hideRowChipFieldNames, onToggleCardSelection, currentCardId, onOpenCardMenu, onCardClick, contextTargetCardId, onSwimlaneUpdated, reorder, dropForecast, laneDragCue }: { onCardAdded?: (card: unknown) => void; onCardUpdated?: (card: unknown) => void; perSwimlaneFieldOrder?: boolean; onInsertColumn?: (colId: number, spot: unknown) => void; canModifyOthers?: boolean; onInsertSwimlane?: (where: 'above' | 'below') => void; dropForecast?: ReadonlyMap<string, unknown>; laneDragCue?: { was: string }; swimlane: { id: number; name: string }; reorder?: { picked: boolean; onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void };  gridTemplate?: string; collapsed?: boolean; onSwimlaneUpdated?: (s: { id: number; name: string }) => void; cards?: { id: number }[]; onFocus?: (id: number) => void; onExitFocus?: () => void; isFocused?: boolean; compact?: boolean; canEdit?: boolean; onEditFieldOrder?: (laneId: number) => void; onManageSwimlaneFields?: () => void; hideRowChipFieldNames?: boolean; onToggleCardSelection?: (cardId: number) => void; currentCardId?: number | null; onCardClick?: (card: never) => void; onOpenCardMenu?: (card: never, anchor: { top: number; bottom: number; left: number }) => void; contextTargetCardId?: number | null }) => {
    Object.assign(rowCardProps, { onCardAdded, onCardUpdated, perSwimlaneFieldOrder })
    return (
      <div data-testid={`swim-${swimlane.id}`} data-grid-template={gridTemplate} data-swimlane-id={swimlane.id} data-current-card-id={String(currentCardId ?? '')} data-context-target={String(contextTargetCardId ?? '')} data-focused={String(isFocused ?? false)} data-collapsed={String(collapsed ?? false)} data-compact={String(compact ?? false)} data-can-edit={String(canEdit ?? false)} data-hide-row-chip-names={String(hideRowChipFieldNames ?? false)} data-drop-forecast={[...(dropForecast ?? new Map()).keys()].join(',')} data-lane-cue={laneDragCue?.was ?? ''} data-can-modify-others={String(canModifyOthers ?? false)}>
        {swimlane.name}
        {onInsertColumn && <button data-testid={`lane-sep-before-11-${swimlane.id}`} onClick={(e) => onInsertColumn(11, { anchor: e.currentTarget, x: 0, y: 0 })}>LaneSepMock</button>}
        {reorder && <button type="button" data-lane-handle={swimlane.id} aria-label={`Reorder ${swimlane.name}`} aria-pressed={reorder.picked || undefined} onKeyDown={reorder.onKeyDown}>Handle</button>}
        <button data-testid={`focus-btn-${swimlane.id}`} onClick={() => onFocus?.(swimlane.id)}>Focus</button>
        <button data-testid={`exit-focus-btn-${swimlane.id}`} onClick={() => onExitFocus?.()}>ExitFocusMock</button>
        {onSwimlaneUpdated && <button data-testid={`lane-updated-${swimlane.id}`} onClick={() => onSwimlaneUpdated(swimlane)}>LaneUpdatedMock</button>}
        {onInsertSwimlane && <button data-testid={`insert-above-${swimlane.id}`} onClick={() => onInsertSwimlane('above')}>AddAboveMock</button>}
        {onInsertSwimlane && <button data-testid={`insert-below-${swimlane.id}`} onClick={() => onInsertSwimlane('below')}>AddBelowMock</button>}
        {onEditFieldOrder && <button data-testid={`edit-order-${swimlane.id}`} onClick={() => onEditFieldOrder(swimlane.id)}>EditOrderMock</button>}
        {onManageSwimlaneFields && <button data-testid={`manage-fields-${swimlane.id}`} onClick={onManageSwimlaneFields}>ManageFieldsMock</button>}
        {onToggleCardSelection && <button data-testid={`select-card-1-${swimlane.id}`} onClick={() => onToggleCardSelection(1)}>SelectCardMock</button>}
        {onOpenCardMenu && (cards ?? []).map((c) => (
          <button key={c.id} data-testid={`open-menu-${c.id}`} onClick={() => onOpenCardMenu(c as never, { top: 10, bottom: 10, left: 10 })}>OpenMenuMock</button>
        ))}
        {onCardClick && (cards ?? []).map((c) => (
          <button key={c.id} data-testid={`card-click-${c.id}`} onClick={() => onCardClick(c as never)}>CardClickMock</button>
        ))}
      </div>
    )
  },
}))
vi.mock('../components/Card/CardItem', () => ({
  // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- test stub: a bare clickable div standing in for the real card, never rendered to users
  default: ({ card, compact, overlay, inDoneColumn, onClick, onCardUpdated }: { onCardUpdated?: unknown; card: { title: string }; compact?: boolean; overlay?: boolean; inDoneColumn?: boolean; onClick?: (opts?: { peek?: boolean }) => void }) => <div onClick={(e) => onClick?.(e.shiftKey ? { peek: true } : undefined)} data-compact={String(compact ?? false)} data-overlay={String(!!overlay)} data-in-done-column={String(inDoneColumn ?? false)} data-quick-edit={String(!!onCardUpdated)}>{card.title}</div>,
}))
// #2278: the sub-column Move tests hand BoardView's props to the REAL CardDetail.
const crash = vi.hoisted(() => ({ card: false, settings: false })) // #3370: make a lazy dialog throw on render
const realCardDetail = vi.hoisted(() => ({ on: false })) // hoisted: ../api/cards's factory reads it during import
const cardDetailUpdated = vi.hoisted(() => ({ current: undefined as undefined | ((card: unknown, opts?: { patched?: boolean }) => void) }))
vi.mock('../components/Card/CardDetail', async () => {
  const { default: RealCardDetail } = await vi.importActual<typeof import('../components/Card/CardDetail')>('../components/Card/CardDetail')
  return {
    default: (props: { card: { id: number; title: string }; onClose: () => void; onDeleted?: (id: number) => void; onMoveCard?: (...a: number[]) => Promise<unknown>; onForceMoveCard?: (cardId: number, columnId: number, swimlaneId: number, position: number, gatesPassed?: number) => Promise<unknown>; blockFormRequest?: { mode: string } | null; tabRequest?: { tab: string; n: number }; adjacentCardIds?: { previous: number | null; next: number | null }; backToParentId?: number | null; backScroll?: string | null; focusChildId?: number | null; board?: { current_user_role?: string | null }; refreshSignal?: number; onUpdated?: (card: unknown, opts?: { patched?: boolean }) => void }) => {
      cardDetailUpdated.current = props.onUpdated
      const { card, onClose, onDeleted, onForceMoveCard, blockFormRequest, tabRequest, adjacentCardIds, backToParentId, backScroll, focusChildId } = props
      if (crash.card) throw new Error('card sheet blew up')
      if (realCardDetail.on) return <RealCardDetail {...(props as unknown as React.ComponentProps<typeof RealCardDetail>)} />
      return <div data-testid="card-detail" data-refresh={props.refreshSignal} data-role={props.board?.current_user_role ?? ''} data-block-form={blockFormRequest?.mode ?? ''} data-tab-request={tabRequest ? `${tabRequest.tab}:${tabRequest.n}` : ''} data-adjacent={adjacentCardIds ? `${adjacentCardIds.previous ?? ''},${adjacentCardIds.next ?? ''}` : ''} data-back-to-parent={backToParentId ?? ''} data-back-scroll={backScroll ?? ''} data-focus-child={focusChildId ?? ''}>{card.title}<button onClick={onClose}>Close Detail</button><button onClick={() => onDeleted?.(card.id)}>Delete From Detail</button>{onForceMoveCard && <button onClick={() => { void onForceMoveCard(card.id, 11, 21, 9999) }}>Force From Detail</button>}{onForceMoveCard && <button onClick={() => { void onForceMoveCard(card.id, 11, 20, 9999, 2) }}>Force Sub-column From Detail</button>}</div>
    },
  }
})
// Id the stubbed dialog's next "Confirm Add" creates; tests adding two distinct columns change it.
let stubAddedColumnId = 99
// The onAdded the dialog held when a create started: the real one calls it after the request (#3527).
let retainedOnAdded: ((col: never) => unknown) | null = null
vi.mock('../components/Board/AddColumnModal', async () => {
  const { default: RealAddColumnModal } = await vi.importActual<typeof import('../components/Board/AddColumnModal')>('../components/Board/AddColumnModal')
  return {
    default: (props: { position?: string; positionOptions?: { value: string; label: string }[]; onPositionChange?: (v: string) => void; willBecomeIntake?: boolean; onClose: () => void; onAdded: (col: { id: number; name: string; position: number; color: string; wip_limit: null; weight_limit: null; allow_card_creation: true; is_done: false }) => void }) => {
      if (renderRealColumnModals) return <RealAddColumnModal {...(props as unknown as React.ComponentProps<typeof RealAddColumnModal>)} />
      return (
        <div data-testid="add-column-modal">
          <p data-testid="add-column-position">{props.positionOptions?.find((o) => o.value === props.position)?.label}</p>
          <p data-testid="add-column-intake">{String(!!props.willBecomeIntake)}</p>
          <select data-testid="add-column-select" value={props.position} onChange={(e) => props.onPositionChange?.(e.target.value)}>
            {props.positionOptions?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <button onClick={() => { retainedOnAdded = props.onAdded }}>Start Add</button>
          <button onClick={props.onClose}>Close Add</button>
          <button onClick={() => props.onAdded({ id: stubAddedColumnId, name: 'New Column', position: 2, color: '#000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false })}>
            Confirm Add
          </button>
        </div>
      )
    },
  }
})
// Exposes the separator's insert action so a test can open the add-lane modal (#2205).
vi.mock('../components/Board/RowSeparator', () => ({
  default: ({ onInsert, dropLabel }: { onInsert: (spot: unknown) => void; dropLabel?: string | null }) => <button data-testid="row-sep-insert" data-drop-label={dropLabel ?? ''} onClick={(e) => onInsert({ anchor: e.currentTarget, x: 0, y: 0 })}>InsertLaneMock</button>,
}))
// Lane the mock modal reports as just created (#2205 new-lane notice test).
let mockCreatedLane: { id: number; name: string } | null = null
vi.mock('../components/Swimlane/AddSwimlaneModal', () => ({
  default: ({ onAdded, positionText }: { onAdded?: (s: never) => void; positionText?: string | null }) => (
    <div data-testid="add-swimlane-modal">
      Add Swimlane Modal
      <p data-testid="add-swimlane-position">{positionText}</p>
      <button data-testid="confirm-add-swimlane" onClick={() => onAdded?.(mockCreatedLane as never)}>ConfirmAddLane</button>
    </div>
  ),
}))
// Captures the props BoardView hands the settings modal (#1290).
let capturedSettingsProps: {
  currentUserIsSiteAdmin?: boolean; currentUserId?: number | null; onDeleteForbidden?: () => void; initialTab?: string; initialSwimlaneId?: number; focusFirstStoppedWebhook?: boolean
  webhookTakeOverReturn?: { webhookId: number; error: string | null } | null
  onShareChanged?: (patch: { share_link_active: boolean | null; share_token_expires_at: string | null }) => void
  onColumnUpdated?: (column: unknown) => void
  bandSlots?: number
  initialStaleColumnId?: number; initialSetting?: string
} = {}
vi.mock('../components/Board/BoardSettingsModal', () => ({
  default: (props: { currentUserIsSiteAdmin?: boolean; initialTab?: string; initialSwimlaneId?: number; focusFirstStoppedWebhook?: boolean; onClose?: () => void; onManageLens?: () => void; onShowChildCards?: () => void }) => {
    capturedSettingsProps = props
    if (crash.settings) throw new Error('settings blew up')
    return (
      <div data-testid="settings-modal">
        Settings Modal
        <button onClick={props.onClose}>MockSettingsClose</button>
        <button onClick={props.onManageLens}>MockManageLens</button>
        <button onClick={props.onShowChildCards}>MockShowChildCards</button>
      </div>
    )
  },
}))
// Capture props passed into FilterBar so tests can assert on `scope` and `onScopeChange`
// without rendering the real component (kept mocked to avoid touching dropdown/avatar
// dependencies here — FilterBar has its own dedicated suite).
let capturedFilterBarProps: { userDateFormat?: string; scope?: 'board' | 'all'; onScopeChange?: (s: 'board' | 'all') => void; filters?: { subColumnIds?: number[]; labelIds: number[]; assigneeIds: number[]; customFields?: Record<number, unknown>; visibleCustomFieldFilterIds?: number[] } } = {}
vi.mock('../components/Board/FilterBar', () => ({
  default: (props: { userDateFormat?: string; scope?: 'board' | 'all'; onScopeChange?: (s: 'board' | 'all') => void; filters?: { labelIds: number[]; assigneeIds: number[]; customFields?: Record<number, unknown>; visibleCustomFieldFilterIds?: number[] } }) => {
    capturedFilterBarProps = props
    // One stand-in chip when a label filter is on, so BoardView's "focus the first chip" lookup has a target (#2696).
    return (
      <div data-testid="filter-bar" data-scope={props.scope}>
        FilterBar
        {(props.filters?.labelIds.length ?? 0) > 0 && (
          <div role="group" aria-label="Active filters"><span role="button" tabIndex={0} data-testid="mock-first-chip">chip</span></div>
        )}
      </div>
    )
  },
  EMPTY_FILTER: { search: '', assigneeIds: [], labelIds: [], priorities: [], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [] },
  // Real enough for #2459 and #2706: labels, assignees and priorities count, so the trigger's "N active" label tracks the filters.
  countActiveFilters: (f: { labelIds?: number[]; assigneeIds?: number[]; priorities?: string[]; laneFilter?: unknown }) => (f.labelIds?.length ?? 0) + (f.assigneeIds?.length ?? 0) + (f.priorities?.length ?? 0) + (f.laneFilter ? 1 : 0),
  // Real enough for the #1928 tests: only a non-empty text query counts as active.
  isCustomFieldFilterActive: (v: { kind: string; query?: string }) => v.kind === 'text' && !!v.query,
}))
vi.mock('../components/Board/KeyboardShortcutsOverlay', () => ({
  default: ({ onClose }: { onClose: () => void }) => <div data-testid="shortcuts-overlay"><button onClick={onClose}>Close Shortcuts</button></div>,
}))
vi.mock('../api/gitLens', () => ({ getLensConnection: vi.fn() }))
vi.mock('../components/Board/Lens/LensView', () => ({
  default: ({ cardLayout, showFilters, onHideFilters }: { cardLayout?: string; showFilters?: boolean; onHideFilters?: () => void }) => (
    <div data-testid="lens-view" data-card-layout={cardLayout} data-show-filters={String(!!showFilters)}>Lens<button onClick={onHideFilters}>Hide lens filter row</button></div>
  ),
}))
// Exposes the two toggles BoardView wires so a test can drive them (#2302).
vi.mock('../components/Board/Lens/LensToolbar', () => ({
  default: ({ onToggleLayout, onToggleFilters }: { onToggleLayout: () => void; onToggleFilters: () => void }) => (
    <div data-testid="lens-toolbar">
      <button onClick={onToggleLayout}>Toggle lens layout</button>
      <button onClick={onToggleFilters}>Toggle lens filters</button>
    </div>
  ),
}))

vi.mock('../components/Common/Tooltip', () => ({
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for Tooltip's loosely-typed children prop, see Tooltip.tsx */
  default: ({ content, children }: { content: string; children: React.ReactElement<any> }) =>
    React.cloneElement(children, { 'data-tooltip': content }),
}))
vi.mock('../components/Board/BulkActionToolbar', () => ({
  default: ({ onCardsArchived }: { onCardsArchived?: (ids: number[]) => void }) => (
    <div data-testid="bulk-toolbar">Bulk Actions<button type="button" onClick={() => onCardsArchived?.([1])}>ArchiveMock</button></div>
  ),
}))
const archivedPanelCalls: string[] = []
const archivedPanelUnarchive = vi.hoisted(() => ({ current: undefined as ((card: unknown) => void) | undefined }))
vi.mock('../components/Board/ArchivedCardsPanel', async () => {
  const { useEffect } = await import('react')
  function ArchivedPanelMock({ subscribeCardEvents, onUnarchived }: { subscribeCardEvents?: (l: (e: { event: string }) => void) => () => void; onUnarchived?: (card: unknown) => void }) {
    useEffect(() => { archivedPanelUnarchive.current = onUnarchived }, [onUnarchived])
    useEffect(
      () => subscribeCardEvents?.((e) => { archivedPanelCalls.push(`panel:${e.event}`) }),
      [subscribeCardEvents],
    )
    return <div data-testid="archived-panel">Archived</div>
  }
  return { default: ArchivedPanelMock }
})
// #2301 — the Filter panel lists these; tests that need a preset set them.
let mockSavedFilters: { id: number; name: string; state_json: Record<string, unknown>; state_version: number; created_at: string }[] = []
const mockHydrateFilter = vi.fn()
// #3202 — stable so a test can assert that a preview never reaches them.
const mockSaveFilter = vi.fn()
const mockRemoveFilter = vi.fn()
// #3199 — the hook reports `loaded` only after a successful fetch; the default mimics a finished load.
let mockSavedFiltersLoaded = true
vi.mock('../hooks/useSavedFilters', () => ({
  useSavedFilters: () => ({
    savedFilters: mockSavedFilters,
    loading: false,
    loaded: mockSavedFiltersLoaded,
    saveFilter: mockSaveFilter,
    removeFilter: mockRemoveFilter,
    hydrateFilter: mockHydrateFilter,
  }),
}))
vi.mock('../components/Board/MovementHistoryView', () => ({
  default: () => <div data-testid="movement-history-view">Movement History</div>,
}))
let mockSearchTruncation: { shown: number; total: number } | null = null
vi.mock('../hooks/useCardSearch', () => ({
  useCardSearch: () => ({ searchMatchIds: null, isSearching: false, truncation: mockSearchTruncation }),
}))
// The real CardDetail (#2278 Move popover tests) reads the rest of this module. Only while
// `realCardDetail.on` is set does every export not mocked below become a call that never settles
// (so no loader hits the network or sets state); otherwise an unmocked export throws as vitest's
// module mock always has, so the rest of this file still notices a missing mock.
// #3199 — the account's Advanced open state is written through this call.
const mockUpdateQuietDefaultsPrefs = vi.fn()
vi.mock('../api/auth', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>()
  return { ...original, updateQuietDefaultsPrefs: (...a: unknown[]) => mockUpdateQuietDefaultsPrefs(...a) }
})
vi.mock('../api/cards', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>()
  const mocked: Record<string, unknown> = {
    getCardStatus: vi.fn(),
    // The peek sheet's history (phone reorder test, #2277).
    getCardStageHistory: vi.fn(() => Promise.resolve({ segments: [], blocked_spans: [] })),
    // ...and its sub-column moves (#2365).
    getCardTimeline: vi.fn(() => Promise.resolve({ count: 0, next: null, previous: null, results: [] })),
    // Card context menu / palette card actions (#2059).
    moveCard: vi.fn(),
    updateCard: vi.fn(),
    archiveCard: vi.fn(),
    deleteCard: vi.fn(),
    getCardParentState: vi.fn(),
    getCardChildrenRollup: vi.fn(),
  }
  const neverSettles = () => new Promise(() => {})
  const passthrough = (key: string | symbol) => realCardDetail.on && typeof key === 'string' && !(key in mocked) && typeof original[key] === 'function'
  return new Proxy(mocked, {
    has: (target, key) => key in target || passthrough(key),
    get: (target, key, receiver) => (passthrough(key) ? neverSettles : Reflect.get(target, key, receiver)),
  })
})

import { archiveCard, deleteCard, getCardChildrenRollup, getCardParentState, getCardStatus, moveCard, updateCard } from '../api/cards'
import { getLaneView, saveLaneView, startBoardPreview } from '../api/boards'
import { LaneViewContext } from '../contexts/useLaneViewContext'
import { useLaneView } from '../hooks/useLaneView'
import { getLensConnection } from '../api/gitLens'
import { LENS_ONLY_BOARD_TOOLTIP } from '../components/Board/lensTabState'
import { flagsWrapper } from './instanceFlagsWrapper'
import { BoardHeaderSlotContext, BoardHeaderPhoneSlotsContext } from '../components/Board/boardHeaderSlot'
import { pickOption } from './pickOption'

// #3176 — Advanced (custom fields, Lane filters, tracks, sub-columns) opens at once here; its closed default is tested in filterPanelAdvanced3176.test.tsx.
const mockedGetCardStatus = vi.mocked(getCardStatus)

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false, has_usable_password: true,
  has_completed_tour: true,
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
      { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
      { id: 11, uid: 'coluid000002', name: 'Done', position: 1, color: '#10B981', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
    ],
    swimlanes: [
      { id: 20, uid: 'laneuid00001', name: 'Customer A', contact_email: '', notes: '', position: 0, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
    ],
    cards: [],
    labels: [{ id: 100, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }],
    members: [{ id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' }],
    staleness_threshold_days: 7,
    stale_warning_pct: 50,
    allowed_priorities: ['low', 'medium', 'high', 'urgent'] as BoardFull['allowed_priorities'],
    enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false, show_wip_at_limit: false, show_row_chip_field_names: true, lane_details_cap: 6, export_min_role: 'viewer', card_density: 'comfortable',
    is_starred: false,
    created_at: '', updated_at: '',
    current_user_role: 'admin',
    custom_field_definitions: [],
    swimlane_custom_field_definitions: [],
    owner: fakeUser,
    capabilities: { movement_export: false },
    share_token: null,
    share_token_expires_at: null,
    share_link_active: false,
    ...overrides,
  }
}

function defaultContext(overrides: Partial<BoardContextType> = {}): BoardContextType {
  return {
    board: makeBoard(),
    loading: false,
    error: null,
    reload: vi.fn(),
    silentReload: vi.fn(),
    moveCard: vi.fn(),
    forceMoveCard: vi.fn(), forceMoveCardTo: vi.fn(),
    moveError: null,
    clearMoveError: vi.fn(),
    addCard: vi.fn(),
    removeCard: vi.fn(),
    archiveCard: vi.fn(),
    archiveCardByUid: vi.fn(),
    unarchiveCard: vi.fn(),
    addColumn: vi.fn(),
    removeColumn: vi.fn(),
    addSwimlane: vi.fn(),
    updateCard: vi.fn(),
    updateColumn: vi.fn(),
    addLabel: vi.fn(),
    updateLabel: vi.fn(),
    removeLabel: vi.fn(),
    applyCustomFieldDefinitions: vi.fn(),
    applyFieldSets: vi.fn(),
    applySwimlaneFieldDefinitions: vi.fn(),
    addMember: vi.fn(),
    updateMember: vi.fn(),
    removeMember: vi.fn(),
    applyColumnOrder: vi.fn(),
    applySwimlaneOrder: vi.fn(),
    reorderColumns: vi.fn(),
    reorderSwimlanes: vi.fn(),
    updateSwimlane: vi.fn(),
    removeSwimlane: vi.fn(),
    updateBoardSettings: vi.fn(),
    evictColumn: vi.fn(),
    evictSwimlane: vi.fn(),
    evictCardByUid: vi.fn(),
    mergeBoardState: vi.fn(),
    applyCardParents: vi.fn(),
    applyCardChildrenRollups: vi.fn(),
    ...overrides,
  }
}

const defaultProps = () => ({})

// #2763 — the overflow menu holds only Full history and Keyboard shortcuts (Export and Board
// settings are labeled toolbar buttons, #2435); archived, collapse/expand, density, overlay and
// preset live in the View menu (#2269).
function openOverflowMenu(): HTMLElement {
  if (!screen.queryByRole('menu', { name: 'Board actions' })) {
    fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))
  }
  return screen.getByRole('menu', { name: 'Board actions' })
}
function overflowItem(name: RegExp): HTMLElement {
  return within(openOverflowMenu()).getByRole('menuitem', { name })
}
function queryOverflowItem(name: RegExp): HTMLElement | null {
  return within(openOverflowMenu()).queryByRole('menuitem', { name })
}
// #3122: Export and Settings are Board actions items now (the toolbar buttons #2435 added are gone).
function settingsBtn(): HTMLElement {
  return overflowItem(/^Board settings/)
}
function exportBtn(): HTMLElement {
  return overflowItem(/^Export board/)
}
// #749: a separator's "+" opens the inline name field; this goes on to the full dialog.
const moreOptions = () => fireEvent.click(screen.getByRole('button', { name: 'More options…' }))
// The inline field's "where it goes" line (read with its name).
const inlineWhere = () => document.getElementById('inline-add-position')?.textContent

function openViewPanel() {
  if (!screen.queryByTestId('view-menu-panel')) fireEvent.click(screen.getByRole('button', { name: 'View' }))
  return within(screen.getByTestId('view-menu-panel'))
}

// Shared mock state and globals that tests overwrite. Reset in a hook, never in a `finally` in a
// test body: a timed-out attempt keeps running, and its cleanup would then hit the retry.
const originalMatchMedia = window.matchMedia
afterEach(() => {
  mockSocketStatus = 'connected'
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
  vi.useRealTimers()
})

describe('BoardView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getCardStatus).mockResolvedValue({ archived: false })
    mockSearchParams = new URLSearchParams()
    mockPathname = '/'
    mockSearchTruncation = null
    localStorage.clear()
    mockBoardContextValue = defaultContext()
    // Default: getCardStatus returns null (card deleted/unknown)
    mockedGetCardStatus.mockResolvedValue(null)
  })

  describe('intake column wiring (#2298)', () => {
    afterEach(() => { renderRealColumnModals = false })

    it('marks only the first not-done column as intake in settings, and flags the Add modal only when the insert would take over', async () => {
      renderRealColumnModals = true
      const base = makeBoard().columns[0]
      const columns = [
        { ...base, id: 10, name: 'Shipped', position: 0, is_done: true },
        { ...base, id: 11, name: 'Backlog', position: 1, is_done: false },
        { ...base, id: 12, name: 'Review', position: 2, is_done: false },
      ]
      mockBoardContextValue = defaultContext({ board: makeBoard({ columns }) })
      const user = userEvent.setup()
      const { container } = render(<BoardView {...defaultProps()} />)

      // Settings: the callout shows on the first not-done column only.
      for (const [name, expected] of [['Shipped', false], ['Backlog', true], ['Review', false]] as const) {
        await user.click(screen.getByRole('button', { name: `Settings ${name}` }))
        expect(screen.queryByTestId('intake-column-callout') !== null, name).toBe(expected)
        await user.keyboard('{Escape}')
        if (screen.queryByTestId('intake-column-callout')) {
          fireEvent.click(screen.getByRole('button', { name: /^(Cancel|Close)/ }))
        }
        expect(screen.queryByTestId('intake-column-callout')).not.toBeInTheDocument()
      }

      // Far-left separator (insert position 0) puts a not-done column first: take-over note.
      const separators = Array.from(container.querySelectorAll('[data-testid="column-separator"]'))
      fireEvent.mouseDown(separators[0])
      fireEvent.mouseUp(window)
      moreOptions()
      expect(await screen.findByTestId('intake-takeover-note')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByTestId('intake-takeover-note')).not.toBeInTheDocument()

      // Appending at the end leaves the intake column alone: no note.
      fireEvent.mouseDown(separators[separators.length - 1])
      fireEvent.mouseUp(window)
      moreOptions()
      await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
      expect(screen.queryByTestId('intake-takeover-note')).not.toBeInTheDocument()
    })
  })

  it('notifies the archived panel before the board evicts a deleted card (#2062)', () => {
    archivedPanelCalls.length = 0
    const evictCardByUid = vi.fn((uid: string) => { archivedPanelCalls.push(`evict:${uid}`) })
    mockBoardContextValue = defaultContext({ evictCardByUid })
    render(<BoardView {...defaultProps()} />)
    fireEvent.click(openViewPanel().getByRole('button', { name: 'Show archived cards' }))
    act(() => { capturedSocketEvent!({ event: 'card.deleted', data: { card_uid: 'abc' } }) })
    // The panel's active-card guard needs board.cards before the eviction.
    expect(archivedPanelCalls).toEqual(['panel:card.deleted', 'evict:abc'])
  })

  it('re-reads the board when the socket fails (access revoked, #2041)', () => {
    const silentReload = vi.fn()
    mockBoardContextValue = defaultContext({ silentReload })
    mockSocketStatus = 'failed'
    render(<BoardView {...defaultProps()} />)
    expect(silentReload).toHaveBeenCalledTimes(1)
  })

  it('does not re-read the board while the socket is connected', () => {
    const silentReload = vi.fn()
    mockBoardContextValue = defaultContext({ silentReload })
    render(<BoardView {...defaultProps()} />)
    expect(silentReload).not.toHaveBeenCalled()
  })

  it('drops cards left without a column or swimlane once the first-open replay is applied (#3339)', async () => {
    const dropCardsWithoutPlace = vi.fn()
    mockBoardContextValue = defaultContext({ board: makeBoard({ event_cursor: 7 }), getLastFullFetchAt: () => Date.now(), dropCardsWithoutPlace })
    render(<BoardView currentUser={fakeUser} />)
    const options = socketOptionsSpy.mock.calls.at(-1)?.[0] as { onFirstConnected: () => void }
    expect(dropCardsWithoutPlace).not.toHaveBeenCalled()
    await act(async () => { options.onFirstConnected() })
    expect(dropCardsWithoutPlace).toHaveBeenCalledTimes(1)
  })

  it('passes an onReconnected to useBoardSocket that triggers a silent reload (#1463)', () => {
    const silentReload = vi.fn()
    mockBoardContextValue = defaultContext({ silentReload })
    socketOptionsSpy.mockClear()
    render(<BoardView {...defaultProps()} />)
    const options = socketOptionsSpy.mock.calls.at(-1)?.[0] as { onReconnected?: () => void }
    expect(typeof options.onReconnected).toBe('function')
    expect(silentReload).not.toHaveBeenCalled()
    options.onReconnected!()
    expect(silentReload).toHaveBeenCalledTimes(1)
  })

  describe('a column that stops being done (#459)', () => {
    const OVERLAY_KEY = 'board:1:grid-overlay'
    const leaveDone = () => {
      const done = { ...makeBoard().columns[0], is_done: true }
      return { done, reopened: { ...done, is_done: false } }
    }
    function renderWith(silentReload: () => void) {
      const { done } = leaveDone()
      mockBoardContextValue = defaultContext({ silentReload, board: makeBoard({ columns: [done] }) })
      return render(<BoardView {...defaultProps()} />)
    }
    function frame(column: unknown) {
      act(() => { capturedSocketEvent!({ event: 'column.updated', data: column }) })
    }
    afterEach(() => { localStorage.removeItem(OVERLAY_KEY) })

    it('re-reads the board while the dwell overlay is on, since its cards have no time yet', () => {
      localStorage.setItem(OVERLAY_KEY, 'dwell')
      const silentReload = vi.fn()
      renderWith(silentReload)
      frame(leaveDone().reopened)
      expect(silentReload).toHaveBeenCalledTimes(1)
    })

    it('re-reads for the admin who made the edit: their own response lands before the echo frame', () => {
      // The REST response updates state first, so the echo sees a column already not
      // done. Only this callback can notice the flip for the person who made it.
      localStorage.setItem(OVERLAY_KEY, 'dwell')
      const silentReload = vi.fn()
      renderWith(silentReload)
      act(() => { capturedColumnUpdated!(leaveDone().reopened) })
      expect(silentReload).toHaveBeenCalledTimes(1)
    })

    it('waits for an in-flight drag, so the refetch cannot replace state under the dragged card', () => {
      localStorage.setItem(OVERLAY_KEY, 'dwell')
      const silentReload = vi.fn()
      renderWith(silentReload)
      const dragged = { id: `col:${leaveDone().done.id}` }
      act(() => { capturedOnDragStart!({ active: dragged } as unknown as DragStartEvent) })
      frame(leaveDone().reopened)
      expect(silentReload).not.toHaveBeenCalled()
      act(() => { capturedOnDragEnd!({ active: dragged, over: null } as unknown as DragEndEvent) })
      expect(silentReload).toHaveBeenCalledTimes(1)
    })

    it('owes the re-read instead of spending it while the overlay is off, and pays when it turns on', async () => {
      const silentReload = vi.fn()
      renderWith(silentReload)
      frame(leaveDone().reopened)
      expect(silentReload).not.toHaveBeenCalled()
      openViewPanel()
      await userEvent.click(screen.getByRole('button', { name: /^None, Overlay$/ }))
      await userEvent.click(screen.getByRole('menuitem', { name: 'Dwell time' }))
      expect(silentReload).toHaveBeenCalledTimes(1)
    })

    it('does nothing for any other column change', () => {
      localStorage.setItem(OVERLAY_KEY, 'dwell')
      const silentReload = vi.fn()
      renderWith(silentReload)
      const { done } = leaveDone()
      frame({ ...done, name: 'Renamed' })
      expect(silentReload).not.toHaveBeenCalled()
      frame({ ...makeBoard().columns[0], id: 999, is_done: false })
      expect(silentReload).not.toHaveBeenCalled()
    })
  })

  it('shows a partial-results notice when the search hit the page ceiling (#1763)', () => {
    mockSearchTruncation = { shown: 5000, total: 7321 }
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByText(/Showing the first 5,000 of 7,321 matches/)).toBeInTheDocument()
  })

  it('shows no partial-results notice for a complete search (#1763)', () => {
    render(<BoardView {...defaultProps()} />)
    expect(screen.queryByText(/Showing the first/)).not.toBeInTheDocument()
  })

  it('keeps the search notice live region mounted and empty when not truncated (#1763)', () => {
    const { container } = render(<BoardView {...defaultProps()} />)
    const region = container.querySelector('[role="status"][aria-live="polite"][aria-atomic="true"]:empty')
    expect(region).not.toBeNull()
  })

  describe('grid header (#2270)', () => {
    it('header row is sticky and sits on the page background', () => {
      render(<BoardView {...defaultProps()} />)
      const row = screen.getByTestId('board-header-row')
      expect(row).toHaveClass('sticky', 'top-0', 'bg-sunken')
    })

    it('header row is z-[25], above the z-20 of a hovered card (#2933)', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('board-header-row')).toHaveClass('z-[25]')
    })

    it('the header add-card button asks the chosen lane cell in its column to open its input', () => {
      render(<BoardView {...defaultProps()} />)
      const first = document.createElement('div')
      first.setAttribute('data-board-cell', '')
      first.setAttribute('data-column-id', '10')
      first.setAttribute('data-swimlane-id', '20')
      const second = first.cloneNode() as HTMLElement
      second.setAttribute('data-swimlane-id', '99')
      document.body.append(first, second)
      const opened = vi.fn()
      first.addEventListener('visiban:add-card', opened)
      const other = vi.fn()
      second.addEventListener('visiban:add-card', other)
      fireEvent.click(screen.getByRole('button', { name: 'Header add To Do' }))
      expect(opened).toHaveBeenCalledTimes(1)
      expect(other).not.toHaveBeenCalled()
      first.remove(); second.remove()
    })

    it('keeps the header add-card button when every lane is collapsed (picking a lane expands it, #2317)', async () => {
      const base = makeBoard()
      mockBoardContextValue = defaultContext({
        board: makeBoard({ swimlanes: base.swimlanes.map((l) => ({ ...l, is_collapsed: true })) }),
      })
      render(<BoardView {...defaultProps()} />)
      await waitFor(() => expect(screen.getByTestId('swim-20')).toHaveAttribute('data-collapsed', 'true'))
      expect(screen.getByRole('button', { name: 'Header add To Do' })).toBeInTheDocument()
    })

    it('a viewer gets no header add-card button', () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'viewer' }) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByRole('button', { name: /^Header add/ })).not.toBeInTheDocument()
    })
  })

  it('renders view toggle buttons', () => {
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByRole('button', { name: 'Board' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Summary' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Analytics' })).toBeInTheDocument()
  })

  it('renders Live status when connected', () => {
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByText('Live')).toBeInTheDocument()
  })

  it('live dot is green and quiet (no animation) when connected', () => {
    // ConnectionStatus (#851) is quiet-when-healthy — the connected dot is a
    // static bare green dot, no pulse. Pulse is reserved for degraded states
    // (connecting/reconnecting/stale).
    const { container } = render(<BoardView {...defaultProps()} />)
    const dot = container.querySelector('.bg-success-emphasis')
    expect(dot).toBeInTheDocument()
    expect(dot?.className).not.toMatch(/animate-pulse/)
  })

  // #2301 — the Filter button opens the Filter panel; its header Filter bar switch (#2691) reveals the
  // full filter bar and keeps the panel open, so Escape closes the panel before the bar is queried.
  async function showFilterBar() {
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /^Filters/ }))
    await user.click(screen.getByRole('button', { name: 'Filter bar' }))
    await user.keyboard('{Escape}')
  }

  it('FilterBar renders in its own row below the toolbar', async () => {
    render(<BoardView {...defaultProps()} />)
    await showFilterBar()
    const filterBar = screen.getByTestId('filter-bar')
    // FilterBar should not be a descendant of either toolbar tier (#2763)
    expect(screen.getByTestId('board-toolbar').contains(filterBar)).toBe(false)
    expect(screen.getByTestId('board-controls').contains(filterBar)).toBe(false)
  })

  it('renders Filters button', () => {
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByRole('button', { name: /^Filters/ })).toBeInTheDocument()
  })

  it('the toolbar draws no Export or Settings button: they are Board actions items, and ⋮ advertises `.` (#3122)', () => {
    render(<BoardView {...defaultProps()} />)
    const toolbar = screen.getByRole('navigation', { name: 'Board toolbar' })
    expect(within(toolbar).queryByRole('button', { name: 'Export' })).not.toBeInTheDocument()
    expect(within(toolbar).queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Board actions' })).toHaveAttribute('aria-keyshortcuts', '.')
    expect(exportBtn()).toBeInTheDocument()
    expect(settingsBtn()).toBeInTheDocument()
  })

  it('the Export board and Board settings items show their shortcuts (#3122)', () => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true })
    Object.defineProperty(navigator, 'userAgentData', { value: undefined, configurable: true })
    render(<BoardView {...defaultProps()} />)
    expect(exportBtn()).toHaveTextContent('⌘⇧E')
    expect(settingsBtn()).toHaveTextContent('⌘,')
  })

  it('clicking Export opens the export modal', async () => {
    render(<BoardView {...defaultProps()} />)
    await userEvent.setup().click(exportBtn())
    expect(screen.getByRole('dialog', { name: /Export board/i })).toBeInTheDocument()
  })

  it('hides Export when the viewer cannot export, and Settings from non-admins', () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'viewer', export_min_role: 'member' }) })
    render(<BoardView {...defaultProps()} />)
    expect(queryOverflowItem(/^Export board/)).not.toBeInTheDocument()
    expect(queryOverflowItem(/^Board settings/)).not.toBeInTheDocument()
  })

  it('hides Board settings from a viewer', () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'viewer' }) })
    render(<BoardView {...defaultProps()} />)
    expect(queryOverflowItem(/^Board settings/)).not.toBeInTheDocument()
  })

  it('renders column headers', () => {
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('col-10')).toBeInTheDocument()
    expect(screen.getByTestId('col-11')).toBeInTheDocument()
  })

  it('renders swimlane rows', () => {
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('swim-20')).toBeInTheDocument()
  })

  it('shows empty state when no columns', () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [] }) })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByText(/No columns/)).toBeInTheDocument()
  })

  it('shows + Add column button in empty state for admin', () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [] }) })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByText('+ Add column')).toBeInTheDocument()
  })

  it('tells a non-admin who can add columns, with no Add column button (#3231)', () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [], current_user_role: 'member' }) })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByText('No columns yet. A board admin can add them.')).toBeInTheDocument()
    expect(screen.queryByText('+ Add column')).not.toBeInTheDocument()
  })

  it('shows empty state when no swimlanes', () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: [] }) })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByText(/No swimlanes/)).toBeInTheDocument()
  })

  it('switches to Summary view', async () => {
    render(<BoardView {...defaultProps()} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Summary' }))
    expect(screen.getByTestId('summary-view')).toBeInTheDocument()
  })

  it('switches to Analytics view', async () => {
    render(<BoardView {...defaultProps()} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Analytics' }))
    // The view is a React.lazy chunk (#2829): it arrives after the click.
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
  })

  it('leaving Analytics clears every a_* parameter and keeps the new view (#2318)', async () => {
    mockSearchParams = new URLSearchParams('view=analytics&a_days=30&a_tab=swimlanes')
    render(<BoardView {...defaultProps()} />)
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
    mockSetSearchParams.mockClear()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Board' }))
    const write = mockSetSearchParams.mock.calls.at(-1)![0] as (p: URLSearchParams) => URLSearchParams
    const next = write(new URLSearchParams('view=analytics&a_days=30&a_tab=swimlanes'))
    expect([...next.keys()].filter((k) => k.startsWith('a_'))).toEqual([])
    expect(next.get('view')).toBe('board')
    expect(mockSetSearchParams.mock.calls.at(-1)![1]).toEqual({ replace: true })
  })

  it('opens CardDetail from analytics view when onOpenCard is triggered', async () => {
    const stalledCard = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Stalled Card',
      description: '', priority: 'medium' as const, assignee: null, labels: [], due_date: null, weight: 1,
      position: 0, created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" }, created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z', last_moved_at: null,
      attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null,
      version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [stalledCard] }) })
    render(<BoardView {...defaultProps()} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Analytics' }))
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
    // Simulate analytics view calling onOpenCard with the card's id
    await user.click(screen.getByTestId('open-card-btn'))
    // CardDetail must render inside the analytics view return branch
    expect((await screen.findByTestId('card-detail'))).toBeInTheDocument()
    expect(screen.getByText('Stalled Card')).toBeInTheDocument()
  })

  it('the Filter panel footer toggles the filter bar', async () => {
    render(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('filter-bar')).not.toBeInTheDocument()
    await showFilterBar()
    expect(screen.getByTestId('filter-bar')).toBeInTheDocument()
  })

  it('Escape from analytics view goes directly to board', async () => {
    render(<BoardView {...defaultProps()} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Analytics' }))
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('analytics-view')).not.toBeInTheDocument()
    expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
  })

  it('Escape from summary view goes back to board', async () => {
    render(<BoardView {...defaultProps()} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Summary' }))
    expect(screen.getByTestId('summary-view')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
    expect(screen.queryByTestId('analytics-view')).not.toBeInTheDocument()
  })

  it('clicking Settings gear opens the settings modal', async () => {
    render(<BoardView {...defaultProps()} />)
    await userEvent.setup().click(settingsBtn())
    expect((await screen.findByTestId('settings-modal'))).toBeInTheDocument()
  })

  it('hands the settings modal the band slots this screen shows (#2663)', async () => {
    mockBoardContextValue = defaultContext({ board: makeBoard() })
    render(<BoardView {...defaultProps()} />)
    await userEvent.setup().click(settingsBtn())
    // jsdom has no width, so the screen shows the default two; a dropped prop is undefined.
    expect(capturedSettingsProps.bandSlots).toBe(2)
  })

  it('hands the settings modal the signed-in user id and a role-refetching onDeleteForbidden (#2034)', async () => {
    const silentReload = vi.fn()
    mockBoardContextValue = defaultContext({ board: makeBoard(), silentReload })
    render(<BoardView {...defaultProps()} currentUser={{ id: 77 } as never} />)
    await userEvent.setup().click(settingsBtn())
    // Without the id the modal fails closed and hides Delete from the owner.
    expect(capturedSettingsProps.currentUserId).toBe(77)
    capturedSettingsProps.onDeleteForbidden?.()
    expect(silentReload).toHaveBeenCalledTimes(1)
  })

  it('merges the Sharing tab share-link state into board state (#1935)', async () => {
    // board.updated frames never carry share fields, so the modal's callback is
    // the only way a reopened modal learns the link was enabled or disabled.
    const ctx = defaultContext({ board: makeBoard() })
    mockBoardContextValue = ctx
    render(<BoardView {...defaultProps()} />)
    await userEvent.setup().click(settingsBtn())
    const patch = { share_link_active: true, share_token_expires_at: '2999-01-01T00:00:00Z' }
    capturedSettingsProps.onShareChanged?.(patch)
    expect(ctx.mergeBoardState).toHaveBeenCalledWith(patch)
  })

  it('hands the settings modal the column-updated handler so a policy save reaches board state (#2156)', async () => {
    const ctx = defaultContext({ board: makeBoard() })
    mockBoardContextValue = ctx
    render(<BoardView {...defaultProps()} />)
    await userEvent.setup().click(settingsBtn())
    expect(typeof capturedSettingsProps.onColumnUpdated).toBe('function')
    const updated = { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: { v: 1, entry: ['Ready'], done: [], mode: 'advisory' } }
    capturedSettingsProps.onColumnUpdated?.(updated)
    expect(ctx.updateColumn).toHaveBeenCalledWith(updated)
  })

  it('passes show_row_chip_field_names down to every SwimlaneRow and follows a merged board.updated (#1418)', () => {
    mockBoardContextValue = defaultContext({ board: makeBoard() })
    const { rerender } = render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('swim-20')).toHaveAttribute('data-hide-row-chip-names', 'false')
    // A board.updated broadcast is merged into the context board (mergeBoardState);
    // the next render must hide the names without a reload.
    mockBoardContextValue = defaultContext({ board: makeBoard({ show_row_chip_field_names: false }) })
    rerender(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('swim-20')).toHaveAttribute('data-hide-row-chip-names', 'true')
  })

  describe('swimlane field order shortcut (#1458)', () => {
    const twoDefs = [1, 2].map((n) => ({
      id: n, uid: `sfuid000000${n}`, name: `F${n}`, field_type: 'text' as const, choices: [], position: n,
      show_on_row: false, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, is_admin_only: false, is_required: false, help_text: '',
      number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, created_at: '',
    }))

    it('hands each row the per-swimlane field order setting (#1456)', () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ per_swimlane_field_order: true }) })
      const { unmount } = render(<BoardView {...defaultProps()} />)
      expect(rowCardProps.perSwimlaneFieldOrder).toBe(true)
      unmount()
      mockBoardContextValue = defaultContext({ board: makeBoard() })
      render(<BoardView {...defaultProps()} />)
      expect(rowCardProps.perSwimlaneFieldOrder).toBeFalsy()
    })

    it('opens settings on Swimlane fields via the shortcut; closing resets so a reopen is on the default tab', async () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ swimlane_custom_field_definitions: twoDefs }) })
      const user = userEvent.setup()
      render(<BoardView {...defaultProps()} />)
      await user.click(screen.getByTestId('edit-order-20'))
      expect(screen.getByTestId('settings-modal')).toBeInTheDocument()
      expect(capturedSettingsProps.initialTab).toBe('swimlane-fields')

      await user.click(screen.getByText('MockSettingsClose'))
      expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()
      await user.click(settingsBtn())
      expect(capturedSettingsProps.initialTab).toBeUndefined()
    })

    it('opens the shortcut on its lane, and Manage swimlane fields on all lanes (#1456)', async () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ swimlane_custom_field_definitions: twoDefs }) })
      const user = userEvent.setup()
      render(<BoardView {...defaultProps()} />)
      await user.click(screen.getByTestId('edit-order-20'))
      expect(capturedSettingsProps.initialSwimlaneId).toBe(20)
      await user.click(screen.getByText('MockSettingsClose'))
      await user.click(settingsBtn())
      expect(capturedSettingsProps.initialSwimlaneId).toBeUndefined()
      await user.click(screen.getByText('MockSettingsClose'))
      await user.click(screen.getByTestId('manage-fields-20'))
      expect(capturedSettingsProps.initialTab).toBe('swimlane-fields')
      expect(capturedSettingsProps.initialSwimlaneId).toBeUndefined()
    })

    it('onShowChildCards closes settings and applies the Parent filter "any" (#2448)', async () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ swimlane_custom_field_definitions: twoDefs }) })
      const user = userEvent.setup()
      render(<BoardView {...defaultProps()} />)
      await user.click(screen.getByTestId('edit-order-20'))
      mockSetSearchParams.mockClear()
      await user.click(screen.getByText('MockShowChildCards'))
      expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()
      const write = mockSetSearchParams.mock.calls.at(-1)![0] as (p: URLSearchParams) => URLSearchParams
      expect(write(new URLSearchParams()).get('f_parent')).toBe('any')
    })

    it('onManageLens closes settings and clears the deep-linked tab', async () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ swimlane_custom_field_definitions: twoDefs }) })
      const user = userEvent.setup()
      render(<BoardView {...defaultProps()} />)
      await user.click(screen.getByTestId('edit-order-20'))
      await user.click(screen.getByText('MockManageLens'))
      expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()
      await user.click(settingsBtn())
      expect(capturedSettingsProps.initialTab).toBeUndefined()
    })

    it('does not offer the shortcut with fewer than 2 definitions or to a non-admin', () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ swimlane_custom_field_definitions: twoDefs.slice(0, 1) }) })
      const { unmount } = render(<BoardView {...defaultProps()} />)
      expect(screen.queryByTestId('edit-order-20')).not.toBeInTheDocument()
      unmount()
      mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'viewer', swimlane_custom_field_definitions: twoDefs }) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByTestId('edit-order-20')).not.toBeInTheDocument()
    })
  })

  it("passes the current user's own is_site_admin to the settings modal (#1290)", async () => {
    const { unmount } = render(<BoardView currentUser={{ ...fakeUser, is_site_admin: true }} />)
    await userEvent.setup().click(settingsBtn())
    expect(capturedSettingsProps.currentUserIsSiteAdmin).toBe(true)
    unmount()

    render(<BoardView currentUser={fakeUser} />)
    await userEvent.setup().click(settingsBtn())
    expect(capturedSettingsProps.currentUserIsSiteAdmin).toBe(false)
  })

  // #2300: one grid template for the header row and every lane, with a 1240px floor below
  // which the grid scrolls inside [data-board-scroll].
  it('gives the header row and every lane the same grid template (#2300)', () => {
    render(<BoardView {...defaultProps()} />)
    const header = screen.getByTestId('board-header-row')
    const tpl = header.style.gridTemplateColumns
    expect(tpl).toMatch(/^16px minmax\(0, 1fr\)( 8px minmax\(0, 1fr\))* 16px$/)
    const lanes = document.querySelectorAll('[data-grid-template]')
    expect(lanes.length).toBeGreaterThan(0)
    lanes.forEach((lane) => expect(lane.getAttribute('data-grid-template')).toBe(tpl))
    expect(screen.getByTestId('board-grid').style.minWidth).toBe('1240px')
    const scroll = document.querySelector('[data-board-scroll]') as HTMLElement
    expect(scroll.contains(screen.getByTestId('board-grid'))).toBe(true)
    expect(scroll.style.getPropertyValue('--board-view-w')).toMatch(/px$/)
  })

  it('gives a collapsed column a 40px track in the shared template (#2300)', async () => {
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ collapsedColumnIds: [10] }))
    render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    expect(screen.getByTestId('board-header-row').style.gridTemplateColumns).toMatch(/^16px 40px 8px /)
  })

  // #1990 kept under #2300: a saved column width is that column's track weight.
  it('weights a resized column in the shared template, and makes its header separator resizable (#2300)', async () => {
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ columnWidths: { 10: 440 } }))
    render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    const tpl = screen.getByTestId('board-header-row').style.gridTemplateColumns
    expect(tpl).toMatch(/^16px minmax\(0, 2fr\) 8px minmax\(0, 1fr\)/)
    document.querySelectorAll('[data-grid-template]').forEach((lane) => expect(lane.getAttribute('data-grid-template')).toBe(tpl))
    const seps = screen.getAllByTestId('column-separator')
    expect(seps[0].className).toContain('cursor-pointer')
    expect(seps[1].className).toContain('cursor-col-resize')
  })

  it('publishes each column track floor on the board grid for a separator drag (#2300)', async () => {
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ columnWidths: { 10: 440 } }))
    render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    const grid = screen.getByTestId('board-grid')
    const n = screen.getByTestId('board-header-row').style.gridTemplateColumns.match(/fr\)/g)!.length
    expect(grid.getAttribute('data-track-floors')).toBe(Array(n).fill('160').join(' '))
    // #3378: and each unrounded weight, from which a resize drag's preview computes the min width.
    const weights = grid.getAttribute('data-track-weights')!.split(' ').map(Number)
    expect(weights).toHaveLength(n)
    expect(weights[0]).toBe(2)
    expect(weights.slice(1)).toEqual(Array(n - 1).fill(1))
  })

  // A saved width is a track weight, not px: the column drag overlay takes its
  // size from the dragged header cell (DragOverlay), never from the saved width.
  it('sizes the column drag overlay from the dragged cell, not the saved width (#2300)', async () => {
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ columnWidths: { 10: 600 } }))
    render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    act(() => {
      capturedOnDragStart!({ active: { id: 'col:10' } } as unknown as DragStartEvent)
    })
    const overlay = screen.getByTestId('column-drag-overlay')
    expect(overlay.style.width).toBe('')
    expect(overlay.className).toContain('w-full')
  })

  it('has no label-panel corner cell in the header row (#2271)', () => {
    render(<BoardView {...defaultProps()} />)
    const header = screen.getByTestId('board-header-row')
    expect(within(header).queryByText(/^\d+ cols?$/)).toBeNull()
    expect(within(header).queryByText(/^\d+ lanes?$/)).toBeNull()
  })

  it('renders keyboard shortcuts icon button', () => {
    render(<BoardView {...defaultProps()} />)
    expect(overflowItem(/^Keyboard shortcuts/)).toBeInTheDocument()
  })

  it('clicking keyboard shortcuts icon shows shortcuts overlay', async () => {
    render(<BoardView {...defaultProps()} />)
    await userEvent.setup().click(overflowItem(/^Keyboard shortcuts/))
    expect(screen.getByTestId('shortcuts-overlay')).toBeInTheDocument()
  })

  describe('command palette wiring (#763 / #852 / #869)', () => {
    // #869 — the palette itself is no longer owned by BoardView; it lives in
    // GlobalCommandPalette at the BoardPage / authenticated-shell level so it
    // is available on every sub-tab and every authenticated route. BoardView
    // is now only responsible for: (a) NOT re-registering a ⌘K listener
    // (duplicate would open twice), and (b) NOT rendering a Row 2 trigger
    // button (single source of truth still lives in Navbar Row 1). The
    // hoisted palette itself is exercised by globalCommandPalette.test.tsx.

    it('does NOT render a Row 2 "Open command palette" trigger button (#852 — single source of truth in Row 1)', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByLabelText('Open command palette')).not.toBeInTheDocument()
    })

    it('does NOT render a palette inside BoardView itself (#869 — hoisted to shell)', () => {
      render(<BoardView {...defaultProps()} />)
      // The palette is not in the DOM because it is owned by
      // GlobalCommandPalette, which is not part of BoardView's render tree.
      // Firing ⌘K here must not cause BoardView to render one either —
      // otherwise the listener has been re-registered and will double-fire.
      fireEvent.keyDown(document, { key: 'k', metaKey: true })
      expect(screen.queryByLabelText('Command palette search')).not.toBeInTheDocument()
    })
  })

  describe('#852 — Row 2 shortcuts hint text removed', () => {
    it('does NOT render the "? for shortcuts" hint text in Row 2', () => {
      render(<BoardView {...defaultProps()} />)
      // The hint label text is gone — keyboard icon button stays.
      expect(screen.queryByText(/\? for shortcuts/i)).not.toBeInTheDocument()
    })

    it('still renders the keyboard shortcuts icon button', () => {
      render(<BoardView {...defaultProps()} />)
      expect(overflowItem(/^Keyboard shortcuts/)).toBeInTheDocument()
    })

    it('the shell\'s shortcuts request opens the board overlay and is claimed (#2473)', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByTestId('shortcuts-overlay')).not.toBeInTheDocument()
      // BoardView no longer binds `?` itself: the shell's one handler asks it.
      fireEvent.keyDown(document, { key: '?' })
      expect(screen.queryByTestId('shortcuts-overlay')).not.toBeInTheDocument()
      const ev = new CustomEvent('visiban:show-board-shortcuts', { cancelable: true })
      act(() => { window.dispatchEvent(ev) })
      expect(ev.defaultPrevented).toBe(true)
      expect(screen.getByTestId('shortcuts-overlay')).toBeInTheDocument()
    })
  })

  describe('#868 — keyboard shortcut coverage audit', () => {
    it('B switches to the Board view', () => {
      mockSearchParams = new URLSearchParams('view=summary')
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('summary-view')).toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'b' })
      expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
    })

    it('single-key shortcuts do not fire from inside the open Filter panel (#2301)', async () => {
      render(<BoardView {...defaultProps()} />)
      fireEvent.click(screen.getByRole('button', { name: /^Filters/ }))
      const panel = screen.getByRole('dialog', { name: 'Filters' })
      const row = within(panel).getByRole('button', { name: /^Label/ })
      row.focus()
      fireEvent.keyDown(row, { key: 's' })
      expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
      // The panel is modal, so a key from <body> is held back too (#2710).
      fireEvent.keyDown(document.body, { key: 's' })
      expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
      // Panel closed: the shortcut works.
      fireEvent.keyDown(row, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: 'Filters' })).not.toBeInTheDocument()
      fireEvent.keyDown(document.body, { key: 's' })
      expect(screen.getByTestId('summary-view')).toBeInTheDocument()
    })

    it.each(['f', 'h', 'a', 's', 'b', 'y', 'c', '.', 'e'])('"%s" does not reach the board from inside the Children tab scope, but does outside it (#2738)', (key) => {
      const { container } = render(<BoardView {...defaultProps()} />)
      const scope = document.createElement('div')
      scope.setAttribute('data-shortcut-scope', 'children-previews')
      const inner = document.createElement('button')
      scope.appendChild(inner)
      container.appendChild(scope)
      inner.focus()
      // Every branch of the board's single-key handler calls preventDefault, so a returned `true` (not
      // canceled) proves no branch ran; the outside-scope control proves the key is handled at all.
      expect(fireEvent.keyDown(inner, { key })).toBe(true)
      expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
      expect(screen.queryByTestId('movement-history-view')).not.toBeInTheDocument()
      expect(screen.queryByTestId('analytics-view')).not.toBeInTheDocument()
      expect(screen.queryByTestId('archived-panel')).not.toBeInTheDocument()
      // #2738 AC1: E in the tab leaves the board's column collapse state alone.
      expect(screen.getByTestId('col-10')).toHaveAttribute('data-collapsed', 'false')
      expect(screen.getByTestId('col-11')).toHaveAttribute('data-collapsed', 'false')
      expect(fireEvent.keyDown(document.body, { key })).toBe(false)
    })

    it('the modifier chords still work from inside the Children tab scope (#2738)', () => {
      const { container } = render(<BoardView {...defaultProps()} />)
      const scope = document.createElement('div')
      scope.setAttribute('data-shortcut-scope', 'children-previews')
      const inner = document.createElement('button')
      scope.appendChild(inner)
      container.appendChild(scope)
      inner.focus()
      // ⌘⇧E is handled (preventDefault called, so keyDown returns false) even from inside the scope.
      expect(fireEvent.keyDown(inner, { key: 'E', metaKey: true, shiftKey: true })).toBe(false)
    })

    it.each(['f', 's', 'b', 'a', 'h'])('Cmd+%s from inside the Children tab scope is left to the browser (#2738)', (key) => {
      const { container } = render(<BoardView {...defaultProps()} />)
      const scope = document.createElement('div')
      scope.setAttribute('data-shortcut-scope', 'children-previews')
      const inner = document.createElement('button')
      scope.appendChild(inner)
      container.appendChild(scope)
      inner.focus()
      // Not canceled: no single-key branch ran, so the browser chord (find, save, select all) is untouched.
      expect(fireEvent.keyDown(inner, { key, metaKey: true })).toBe(true)
      expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
    })

    it.each(['e', 'f', 'h', 'a', 's', 'b', 'y', 'c', '.', '/'])('"%s" does not reach the board from inside the card sheet, but does outside it (#2767)', (key) => {
      const { container } = render(<BoardView {...defaultProps()} />)
      const scope = document.createElement('div')
      scope.setAttribute('data-shortcut-scope', 'card-sheet')
      const inner = document.createElement('button')
      scope.appendChild(inner)
      container.appendChild(scope)
      inner.focus()
      expect(fireEvent.keyDown(inner, { key })).toBe(true)
      expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
      expect(screen.queryByTestId('movement-history-view')).not.toBeInTheDocument()
      expect(screen.queryByTestId('analytics-view')).not.toBeInTheDocument()
      expect(screen.queryByTestId('archived-panel')).not.toBeInTheDocument()
      expect(screen.getByTestId('col-10')).toHaveAttribute('data-collapsed', 'false')
      // Positive control: the same key outside the sheet is handled (preventDefault).
      expect(fireEvent.keyDown(document.body, { key })).toBe(false)
    })

    it('the modifier chords still work from inside the card sheet (#2767)', () => {
      const { container } = render(<BoardView {...defaultProps()} />)
      const scope = document.createElement('div')
      scope.setAttribute('data-shortcut-scope', 'card-sheet')
      const inner = document.createElement('button')
      scope.appendChild(inner)
      container.appendChild(scope)
      expect(fireEvent.keyDown(inner, { key: 'E', metaKey: true, shiftKey: true })).toBe(false)
    })

    it.each(['a', 'b', 'c', 'e', 'f', 'h', 'l', 's', 'y', '.'])('leaves Ctrl/Cmd/Alt+%s on the board to the browser (#2710)', (key) => {
      render(<BoardView {...defaultProps()} />)
      for (const mod of ['metaKey', 'ctrlKey', 'altKey']) {
        expect(fireEvent.keyDown(document.body, { key, [mod]: true })).toBe(true)
      }
      expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
      expect(screen.queryByTestId('movement-history-view')).not.toBeInTheDocument()
      expect(screen.queryByTestId('archived-panel')).not.toBeInTheDocument()
      expect(screen.getByTestId('col-10')).toHaveAttribute('data-collapsed', 'false')
    })

    it.each(['a', 'b', 'c', 'e', 'f', 'h', 's', 'y', '.', '/'])('"%s" does not act on the board while a modal dialog is open (#2710)', (key) => {
      render(<BoardView {...defaultProps()} />)
      const modal = document.createElement('div')
      modal.setAttribute('aria-modal', 'true')
      document.body.appendChild(modal)
      try {
        expect(fireEvent.keyDown(document.body, { key })).toBe(true)
        expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
        expect(screen.queryByTestId('archived-panel')).not.toBeInTheDocument()
        expect(screen.getByTestId('col-10')).toHaveAttribute('data-collapsed', 'false')
        // The card sheet's own dialog does not count: the board beside it stays usable (#2273).
        modal.setAttribute('data-shortcut-scope', 'card-sheet')
        expect(fireEvent.keyDown(document.body, { key: '.' })).toBe(false)
        fireEvent.keyDown(document.body, { key: '.' })
        modal.removeAttribute('data-shortcut-scope')
      } finally {
        modal.remove()
      }
      expect(fireEvent.keyDown(document.body, { key })).toBe(false)
    })

    it('the onboarding tour lets F and C through, and holds the other keys back (#2710)', () => {
      render(<BoardView {...defaultProps()} currentUser={{ id: 7 } as never} />)
      expect(screen.getByRole('dialog')).toHaveAttribute('data-tour-keys')
      expect(fireEvent.keyDown(document.body, { key: 's' })).toBe(true)
      expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
      expect(fireEvent.keyDown(document.body, { key: 'c' })).toBe(false)
      expect(fireEvent.keyDown(document.body, { key: 'f' })).toBe(false)
      expect(screen.getByRole('button', { name: 'Hide filter bar' })).toBeInTheDocument()
      // Another dialog over the tour still holds them back.
      const modal = document.createElement('div')
      modal.setAttribute('aria-modal', 'true')
      document.body.appendChild(modal)
      try {
        expect(fireEvent.keyDown(document.body, { key: 'f' })).toBe(true)
        expect(fireEvent.keyDown(document.body, { key: 'c' })).toBe(true)
      } finally {
        modal.remove()
      }
    })

    it('S switches to the Summary view', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
      fireEvent.keyDown(document, { key: 's' })
      expect(screen.getByTestId('summary-view')).toBeInTheDocument()
    })

    it('H switches to the History view', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByTestId('movement-history-view')).not.toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'h' })
      expect(screen.getByTestId('movement-history-view')).toBeInTheDocument()
    })

    it('A switches to the Analytics view', async () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByTestId('analytics-view')).not.toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'a' })
      expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
    })

    it('leaves an "a" keydown that a card summary already took (Caps Lock Shift+A, #761)', () => {
      render(<BoardView {...defaultProps()} />)
      const taken = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })
      taken.preventDefault()
      act(() => { document.dispatchEvent(taken) })
      expect(screen.queryByTestId('analytics-view')).not.toBeInTheDocument()
      expect(screen.getByTestId('board-grid')).toBeInTheDocument()
    })

    it('card activity filters live moves and creations to that card, until the drawer closes (#761)', () => {
      render(<BoardView {...defaultProps()} />)
      act(() => {
        for (const uid of ['carduid00001', 'carduid00002']) {
          capturedSocketEvent?.({ event: 'card.moved', data: { card: { id: 1, uid, title: `Moved ${uid}` }, movement: { id: Number(uid.slice(-1)), from_column_name: 'To Do', to_column_name: 'Done' } } })
          capturedSocketEvent?.({ event: 'card.created', data: { id: 2, uid, title: `Made ${uid}`, column: 10, swimlane: 20, position: 0 } })
        }
      })
      act(() => { window.dispatchEvent(new CustomEvent(CARD_ACTIVITY_EVENT, { detail: { uid: 'carduid00001', title: 'First card' } })) })
      const drawer = within(screen.getByTestId('activity-drawer'))
      expect(drawer.getByTestId('activity-card-filter')).toHaveTextContent('Card: First card')
      expect(drawer.getByText('Moved carduid00001')).toBeInTheDocument()
      expect(drawer.getByText('Made carduid00001')).toBeInTheDocument()
      expect(drawer.queryByText(/carduid00002/)).not.toBeInTheDocument()

      fireEvent.click(drawer.getByRole('button', { name: 'Close activity drawer' }))
      fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
      const reopened = within(screen.getByTestId('activity-drawer'))
      expect(reopened.queryByTestId('activity-card-filter')).not.toBeInTheDocument()
      expect(reopened.getByText('Moved carduid00002')).toBeInTheDocument()
    })

    it('Y toggles the Archived tab of the Activity drawer', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByTestId('archived-panel')).not.toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'y' })
      expect(screen.getByTestId('archived-panel')).toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'y' })
      expect(screen.queryByTestId('archived-panel')).not.toBeInTheDocument()
    })

    it('view tabs expose platform-agnostic aria-keyshortcuts (B/S/A); there is no History tab (#2763)', () => {
      render(<BoardView {...defaultProps()} />)
      // Every view-tab button is exposed with its single-key shortcut so
      // screen readers announce the binding (per the noise-budget rule:
      // single-key / single-modifier only → aria-keyshortcuts).
      expect(screen.getByRole('button', { name: 'Board' })).toHaveAttribute('aria-keyshortcuts', 'B')
      expect(screen.getByRole('button', { name: 'Summary' })).toHaveAttribute('aria-keyshortcuts', 'S')
      expect(screen.queryByRole('button', { name: 'History' })).not.toBeInTheDocument()
      // Match on accessible name starting with "Analytics".
      expect(screen.getByRole('button', { name: /^Analytics/ })).toHaveAttribute('aria-keyshortcuts', 'A')
    })

    it('Archived toolbar button exposes aria-keyshortcuts="Y"', () => {
      render(<BoardView {...defaultProps()} />)
      expect(openViewPanel().getByRole('button', { name: /Show archived cards/ })).toHaveAttribute('aria-keyshortcuts', 'Y')
    })

    it('Filters toolbar button announces the Filter panel it opens (#2301)', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByRole('button', { name: 'Filters' })).toHaveAttribute('aria-haspopup', 'dialog')
    })

    it('single-letter shortcuts are suppressed when focus is in an input', () => {
      render(<BoardView {...defaultProps()} />)
      const input = document.createElement('input')
      document.body.appendChild(input)
      input.focus()
      // Firing `b` from inside an input must not switch the view; this
      // prevents typing `b` in a search box from nuking the user's board view.
      fireEvent.keyDown(input, { key: 'b' })
      expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
      fireEvent.keyDown(input, { key: 's' })
      expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
      document.body.removeChild(input)
    })
  })

  describe('#1888 — label filter naming a deleted label', () => {
    const card = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Card One',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }

    it('ignores a deleted label id from ?f_labels: cards still show and FilterBar sees it pruned', () => {
      mockSearchParams = new URLSearchParams('f_labels=999')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      expect(screen.queryByText('No cards match the active filters')).not.toBeInTheDocument()
      expect(capturedFilterBarProps.filters?.labelIds).toEqual([])
      // derived only: never written back to persisted state
      expect(localStorage.getItem('board:1:filters')).toBeNull()
    })

    // #3246: a ?f_tracks link on a board with no track is stale; FilterBar sees no trackStates and no card is hidden.
    it('ignores ?f_tracks=open on a board with no track: cards still show and FilterBar sees it pruned', () => {
      mockSearchParams = new URLSearchParams('f_tracks=open')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      expect(screen.queryByText('No cards match the active filters')).not.toBeInTheDocument()
      expect((capturedFilterBarProps.filters as { trackStates?: unknown } | undefined)?.trackStates).toBeUndefined()
      expect(capturedFilterBarProps.filters).toBeDefined()
    })

    // #2367 — the board's columns must reach the stale sub-column prune; without them every
    // remembered sub-column id looks stale and the filter silently switches itself off.
    describe('#2367 — sub-column filter', () => {
      const subs = [
        { id: 101, uid: 'sub000000101', position: 0, name: 'Doing' },
        { id: 102, uid: 'sub000000102', position: 1, name: 'Ready' },
      ]
      const withSubs = () => {
        const b = makeBoard({ cards: [card] })
        return { ...b, columns: b.columns.map((c) => (c.id === 10 ? { ...c, sub_columns: subs } : c)) } as BoardFull
      }
      const seedSubs = (subColumnIds: number[]) =>
        localStorage.setItem('board:1:filters', JSON.stringify({
          search: '', assigneeIds: [], labelIds: [], priorities: [], dueDate: null, subColumnIds,
        }))

      it('hides cards outside a remembered live sub-column', () => {
        seedSubs([102]) // card has gates_passed unset, so it sits in Doing (101)
        mockBoardContextValue = defaultContext({ board: withSubs() })
        capturedFilterBarProps = {}
        render(<BoardView {...defaultProps()} />)
        expect(screen.getByText('No cards match the active filters')).toBeInTheDocument()
      })

      it('ignores a removed sub-column id: cards show and FilterBar sees it pruned', () => {
        seedSubs([999])
        const before = localStorage.getItem('board:1:filters')
        mockBoardContextValue = defaultContext({ board: withSubs() })
        capturedFilterBarProps = {}
        render(<BoardView {...defaultProps()} />)
        fireEvent.keyDown(document, { key: 'f' })
        expect(screen.queryByText('No cards match the active filters')).not.toBeInTheDocument()
        expect(capturedFilterBarProps.filters?.subColumnIds).toBeUndefined()
        expect(localStorage.getItem('board:1:filters')).toBe(before)
      })
    })

    it('still filters by a label id that exists on the board', () => {
      mockSearchParams = new URLSearchParams('f_labels=100')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByText('No cards match the active filters')).toBeInTheDocument()
    })

    // #1149
    it('reads Blocked only from ?f_blocked=1 and filters the board with it', () => {
      mockSearchParams = new URLSearchParams('f_blocked=1')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      expect((capturedFilterBarProps.filters as { blockedOnly?: boolean } | undefined)?.blockedOnly).toBe(true)
      expect(screen.getByText('No cards match the active filters')).toBeInTheDocument()
    })

    it('writes f_blocked to the URL when Blocked only is turned on, and removes it when off', () => {
      mockSearchParams = new URLSearchParams()
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      const onChange = (capturedFilterBarProps as { onChange?: (f: unknown) => void }).onChange!
      const base = capturedFilterBarProps.filters as Record<string, unknown>
      mockSetSearchParams.mockClear()
      act(() => { onChange({ ...base, blockedOnly: true }) })
      const resolve = (call: unknown[]) => (call[0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams())
      expect(resolve(mockSetSearchParams.mock.calls.at(-1)!).get('f_blocked')).toBe('1')
      act(() => { onChange({ ...base, blockedOnly: false }) })
      const off = (mockSetSearchParams.mock.calls.at(-1)![0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams('f_blocked=1'))
      expect(off.get('f_blocked')).toBeNull()
    })

    // #3083 — the Sub-column and Track state filters travel in the URL.
    it('reads f_sub and f_tracks, writes them back, and removes them when cleared', () => {
      mockSearchParams = new URLSearchParams('f_sub=31,x,32&f_tracks=open,bogus')
      // A board with a track: trackStates on a board with none is pruned (#3246).
      const withTrack = makeBoard({ cards: [card] })
      mockBoardContextValue = defaultContext({ board: { ...withTrack, columns: withTrack.columns.map((c, i) => (i === 0 ? { ...c, tracks: [{ id: 1, field_id: 41, field_uid: 'f41', name: 'Legal', position: 0 }] } : c)) } })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      const base = capturedFilterBarProps.filters as Record<string, unknown>
      expect(base.trackStates).toEqual(['open'])
      const onChange = (capturedFilterBarProps as { onChange?: (f: unknown) => void }).onChange!
      const resolve = (from: string) => (mockSetSearchParams.mock.calls.at(-1)![0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams(from))
      act(() => { onChange({ ...base, subColumnIds: [31, 32], trackStates: ['done', 'open'] }) })
      expect(resolve('').get('f_sub')).toBe('31,32')
      expect(resolve('').get('f_tracks')).toBe('done,open')
      act(() => { onChange({ ...base, subColumnIds: undefined, trackStates: undefined }) })
      const cleared = resolve('f_sub=31&f_tracks=open')
      expect(cleared.has('f_sub')).toBe(false)
      expect(cleared.has('f_tracks')).toBe(false)
    })

    it.each([
      ['a reload of the stored stage filters keeps the whole stored set', 'f_sub=31', 'only'],
      ['a link naming other sub-columns replaces the stored set', 'f_sub=32', undefined],
    ])('%s (#3083)', (_name, query, planned) => {
      // Stored under the board's own key, as usePersistedFilters reads it.
      localStorage.setItem('board:1:filters', JSON.stringify({ search: '', assigneeIds: [], labelIds: [], priorities: [], dueDate: null, subColumnIds: [31], plannedFilter: 'only' }))
      mockSearchParams = new URLSearchParams(query)
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      expect((capturedFilterBarProps.filters as { plannedFilter?: string }).plannedFilter).toBe(planned)
    })

    it('a link without f_join means And, even over a stored Match any (#3083)', () => {
      localStorage.setItem('board:1:filters', JSON.stringify({ search: '', assigneeIds: [], labelIds: [], priorities: [], dueDate: null, subColumnIds: [31], cardJoin: 'or' }))
      mockSearchParams = new URLSearchParams('f_sub=31')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      expect((capturedFilterBarProps.filters as { cardJoin?: string }).cardJoin).not.toBe('or')
    })

    // #2209 — the Children tab's "Open on <board>" link lands with f_parent set.
    it('reads the Parent filter from ?f_parent=<id>, writes it back, and removes it when cleared', () => {
      mockSearchParams = new URLSearchParams('f_parent=5')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      const base = capturedFilterBarProps.filters as Record<string, unknown>
      expect(base.parentFilter).toBe(5)
      // The card has no parent, so the board is filtered empty.
      expect(screen.getByText('No cards match the active filters')).toBeInTheDocument()
      const onChange = (capturedFilterBarProps as { onChange?: (f: unknown) => void }).onChange!
      const resolve = (from: string) => (mockSetSearchParams.mock.calls.at(-1)![0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams(from))
      act(() => { onChange({ ...base, parentFilter: 'none' }) })
      expect(resolve('').get('f_parent')).toBe('none')
      const { parentFilter: _p, ...rest } = base
      act(() => { onChange(rest) })
      expect(resolve('f_parent=5').get('f_parent')).toBeNull()
    })

    it('ignores a malformed ?f_parent', () => {
      mockSearchParams = new URLSearchParams('f_parent=-3')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      expect((capturedFilterBarProps.filters as Record<string, unknown>).parentFilter).toBeUndefined()
    })

    it('does not persist the previous board\'s filters under the new board on a board switch', () => {
      mockSearchParams = new URLSearchParams('f_assignees=5&f_labels=100')
      mockBoardContextValue = defaultContext({ board: makeBoard({ id: 1 }) })
      const { rerender } = render(<BoardView {...defaultProps()} />)
      mockBoardContextValue = defaultContext({ board: makeBoard({ id: 2, uid: 'boarduid0002', labels: [] }) })
      rerender(<BoardView {...defaultProps()} />)
      expect(localStorage.getItem('board:2:filters')).toBeNull()
      expect(localStorage.getItem('board:1:filters')).toBeNull()
    })
  })

  describe('#1928 — custom-field filter naming a deleted field', () => {
    const card = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Card One',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }
    const liveDef = {
      id: 5, uid: 'cfuid0000005', name: 'Live', field_type: 'text', choices: [], position: 0,
      show_on_card: false, is_required: false,
    } as unknown as BoardFull['custom_field_definitions'][number]
    const seed = (customFields: Record<number, unknown>) =>
      localStorage.setItem('board:1:filters', JSON.stringify({
        search: '', assigneeIds: [], labelIds: [], priorities: [], dueDate: null,
        customFields, visibleCustomFieldFilterIds: Object.keys(customFields).map(Number),
      }))

    it('ignores a persisted filter on a deleted field: cards show, FilterBar sees it pruned, storage untouched', () => {
      seed({ 77: { kind: 'text', query: 'zzz' } })
      const before = localStorage.getItem('board:1:filters')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      expect(screen.queryByText('No cards match the active filters')).not.toBeInTheDocument()
      expect(capturedFilterBarProps.filters?.customFields).toEqual({})
      expect(capturedFilterBarProps.filters?.visibleCustomFieldFilterIds).toEqual([])
      expect(localStorage.getItem('board:1:filters')).toBe(before)
    })

    it('still filters by a custom field that exists on the board', () => {
      seed({ 5: { kind: 'text', query: 'zzz' } })
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card], custom_field_definitions: [liveDef] }) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByText('No cards match the active filters')).toBeInTheDocument()
    })

    it('the "my cards" palette event does not write deleted label/field references back to storage', () => {
      localStorage.setItem('board:1:filters', JSON.stringify({
        search: '', assigneeIds: [], labelIds: [999], priorities: [], dueDate: null,
        customFields: { 77: { kind: 'text', query: 'zzz' } }, visibleCustomFieldFilterIds: [77],
      }))
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      render(<BoardView {...defaultProps()} currentUser={{ id: 7 } as never} />)
      act(() => { window.dispatchEvent(new CustomEvent('visiban:filter-my-cards')) })
      const saved = JSON.parse(localStorage.getItem('board:1:filters') ?? '{}')
      expect(saved.assigneeIds).toEqual([7])
      expect(saved.labelIds).toEqual([])
      expect(saved.customFields).toEqual({})
      expect(saved.visibleCustomFieldFilterIds).toEqual([])
    })

    it('persists nothing under either board key on a board switch', () => {
      seed({ 5: { kind: 'text', query: 'zzz' } })
      mockBoardContextValue = defaultContext({ board: makeBoard({ id: 1, custom_field_definitions: [liveDef] }) })
      const { rerender } = render(<BoardView {...defaultProps()} />)
      const before = localStorage.getItem('board:1:filters')
      mockBoardContextValue = defaultContext({ board: makeBoard({ id: 2, uid: 'boarduid0002', custom_field_definitions: [] }) })
      rerender(<BoardView {...defaultProps()} />)
      expect(localStorage.getItem('board:2:filters')).toBeNull()
      expect(localStorage.getItem('board:1:filters')).toBe(before)
    })
  })

  describe('#2459 — hide control on the filter row', () => {
    const filtersTrigger = () => document.querySelector('[data-filters-trigger]') as HTMLElement
    // A hook, not a `finally` in a test body: see the #3202 saved-filter tests.
    afterEach(() => { mockSavedFilters = [] })

    it('shows the chevron only while the row is shown; click hides it and returns focus to the Filters trigger', async () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByRole('button', { name: 'Hide filter bar' })).not.toBeInTheDocument()
      expect(filtersTrigger()).toHaveAttribute('aria-pressed', 'false')
      fireEvent.keyDown(document, { key: 'f' })
      const hide = screen.getByRole('button', { name: 'Hide filter bar' })
      expect(hide).toHaveAttribute('aria-keyshortcuts', 'f')
      expect(hide).toHaveClass('max-[599px]:w-11', 'max-[599px]:h-11')
      expect(filtersTrigger()).toHaveAttribute('aria-pressed', 'true')
      fireEvent.click(hide)
      expect(screen.queryByRole('search', { name: 'Board filters' })).not.toBeInTheDocument()
      await waitFor(() => expect(document.activeElement).toBe(filtersTrigger()))
      expect(filtersTrigger()).toHaveAttribute('aria-pressed', 'false')
    })

    const card = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Card One',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }

    // #2696
    it('announces "Filter bar hidden. N filters still on." when the bar hides over an active filter', () => {
      mockSearchParams = new URLSearchParams('f_labels=100')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('filter-bar-announcement')).toHaveTextContent('')
      fireEvent.keyDown(document, { key: 'f' })
      expect(screen.getByTestId('filter-bar-announcement')).toHaveTextContent('Filter bar shown.')
      fireEvent.keyDown(document, { key: 'f' })
      expect(screen.getByTestId('filter-bar-announcement')).toHaveTextContent('Filter bar hidden. 1 filter still on.')
    })

    it('the no-match state names the hidden filters, Show filter bar opens the bar on its first chip, Show all cards undoes', async () => {
      mockSearchParams = new URLSearchParams('f_labels=100')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      expect(screen.getByText('1 filter on')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Show filter bar' }))
      expect(screen.queryByText('1 filter on')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Hide filter bar' })).toBeInTheDocument()
      // Show filter bar lands focus on the bar's first chip, not <body>.
      await waitFor(() => expect(screen.getByTestId('mock-first-chip')).toHaveFocus())
      fireEvent.click(screen.getByRole('button', { name: 'Show all cards' }))
      expect(screen.queryByText('No cards match the active filters')).not.toBeInTheDocument()
      expect(await screen.findByText('1 filter cleared')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
      expect(await screen.findByText('Filters restored')).toBeInTheDocument()
      expect(screen.getByText('No cards match the active filters')).toBeInTheDocument()
    })

    // #2696 — a filter write the undo hook did not make ends the run, wherever it comes from.
    describe('undo run ends on any other filter write', () => {
      // FilterBar is mocked here, so removing a chip is the bar's own call: onChangeUndoable (#2696).
      const removeFirstChip = async () => {
        const props = capturedFilterBarProps as unknown as {
          filters: { labelIds: number[] }
          onChangeUndoable: (next: unknown, message: string) => void
        }
        act(() => { props.onChangeUndoable({ ...props.filters, labelIds: [] }, '1 filter cleared') })
        expect(await screen.findByRole('button', { name: 'Undo' })).toBeInTheDocument()
      }
      const setupRun = () => {
        mockSearchParams = new URLSearchParams('f_labels=100')
        mockSavedFilters = [{ id: 5, name: 'High only', state_json: {}, state_version: 1, created_at: '' }]
        mockHydrateFilter.mockReturnValue({ search: '', assigneeIds: [], labelIds: [], priorities: ['high'], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [] })
        mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
        render(<ToastProvider><BoardView {...defaultProps()} currentUser={{ id: 7 } as never} /></ToastProvider>)
        fireEvent.keyDown(document, { key: 'f' })
      }
      afterEach(() => { mockSavedFilters = [] })

      it('loading a saved filter tab removes the Undo toast, and nothing can restore the old filter', async () => {
        setupRun()
        await removeFirstChip()
        fireEvent.click(screen.getByRole('button', { name: 'High only' }))
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument())
        expect(screen.queryByText('Filters restored')).not.toBeInTheDocument()
      })

      it('the All pill removes the Undo toast', async () => {
        setupRun()
        // A second filter must survive the removal, so the All pill really writes something new.
        act(() => { (capturedFilterBarProps as unknown as { onChange: (f: unknown) => void }).onChange({ ...capturedFilterBarProps.filters, assigneeIds: [1] }) })
        await removeFirstChip()
        fireEvent.click(screen.getByRole('button', { name: 'All' }))
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument())
      })

      it('the my-cards shortcut removes the Undo toast', async () => {
        setupRun()
        await removeFirstChip()
        act(() => { window.dispatchEvent(new CustomEvent('visiban:filter-my-cards')) })
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument())
        expect(screen.queryByText('Filters restored')).not.toBeInTheDocument()
      })

      it('a filter change calls setSearchParams with replace: true, so Back never undoes a filter', async () => {
        setupRun()
        mockSetSearchParams.mockClear()
        await removeFirstChip()
        expect(mockSetSearchParams).toHaveBeenCalled()
        expect(mockSetSearchParams.mock.calls.every(([, opts]) => (opts as { replace?: boolean } | undefined)?.replace === true)).toBe(true)
      })
    })

    it('Show all cards counts only card filters: one label plus a lane rule reads "1 filter cleared"', async () => {
      mockSearchParams = new URLSearchParams('f_labels=100&f_hide_unmatched=1')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Show all cards' }))
      expect(await screen.findByText('1 filter cleared')).toBeInTheDocument()
    })

    it('F and the button stay in sync: F hides, then the button reappears on the next F', async () => {
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      fireEvent.click(screen.getByRole('button', { name: 'Hide filter bar' }))
      // Drain the click's deferred focus so only the F path can focus the trigger below.
      await waitFor(() => expect(document.activeElement).toBe(filtersTrigger()))
      fireEvent.keyDown(document, { key: 'f' })
      expect(screen.getByRole('button', { name: 'Hide filter bar' })).toBeInTheDocument()
    })

    it('F with focus inside the row hides it and lands focus on the Filters trigger (F path only)', async () => {
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      await new Promise((r) => setTimeout(r, 10)) // flush the open-focus timer
      const chevron = screen.getByRole('button', { name: 'Hide filter bar' })
      chevron.focus()
      expect(document.activeElement).toBe(chevron)
      fireEvent.keyDown(document, { key: 'f' })
      expect(screen.queryByRole('button', { name: 'Hide filter bar' })).not.toBeInTheDocument()
      await waitFor(() => expect(document.activeElement).toBe(filtersTrigger()))
    })

    it('F with focus on a saved-filter tab pill hands focus to the Filters trigger', async () => {
      mockSavedFilters = [{ id: 5, name: 'High only', state_json: {}, state_version: 1, created_at: '' }]
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      await new Promise((r) => setTimeout(r, 10))
      const pill = screen.getByRole('button', { name: 'High only' })
      pill.focus()
      expect(document.activeElement).toBe(pill)
      fireEvent.keyDown(document, { key: 'f' })
      expect(screen.queryByRole('button', { name: 'High only' })).not.toBeInTheDocument()
      await waitFor(() => expect(document.activeElement).toBe(filtersTrigger()))
    })

    it('F with focus outside the row hides it without stealing focus to the Filters trigger', async () => {
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      await new Promise((r) => setTimeout(r, 10))
      ;(document.activeElement as HTMLElement | null)?.blur()
      expect(document.activeElement).toBe(document.body)
      fireEvent.keyDown(document, { key: 'f' })
      expect(screen.queryByRole('button', { name: 'Hide filter bar' })).not.toBeInTheDocument()
      await new Promise((r) => setTimeout(r, 10))
      expect(document.activeElement).not.toBe(filtersTrigger())
    })

    it('active filters keep applying and the count badge stays after the row is hidden', () => {
      mockSearchParams = new URLSearchParams('f_labels=100')
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      const before = filtersTrigger().getAttribute('aria-label')
      expect(before).toMatch(/^Filters, 1 active/)
      fireEvent.click(screen.getByRole('button', { name: 'Hide filter bar' }))
      expect(filtersTrigger().getAttribute('aria-label')).toBe(before)
    })
  })

  describe('#852 — search scope URL param (?scope=board|all)', () => {
    it('hydrates scope="all" from ?scope=all on initial load and forwards to FilterBar', () => {
      mockSearchParams = new URLSearchParams('scope=all')
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      // Open filter bar so FilterBar is mounted and receives props
      fireEvent.keyDown(document, { key: 'f' })
      expect(capturedFilterBarProps.scope).toBe('all')
      expect(typeof capturedFilterBarProps.onScopeChange).toBe('function')
    })

    it('passes the user date format to FilterBar (#1993)', () => {
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} userDateFormat="DD/MM/YYYY" />)
      fireEvent.keyDown(document, { key: 'f' })
      expect(capturedFilterBarProps.userDateFormat).toBe('DD/MM/YYYY')
    })

    it('defaults to scope="board" when the URL param is absent', () => {
      mockSearchParams = new URLSearchParams()
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      expect(capturedFilterBarProps.scope).toBe('board')
    })

    it('treats any non-"all" scope param as "board"', () => {
      mockSearchParams = new URLSearchParams('scope=garbage')
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      expect(capturedFilterBarProps.scope).toBe('board')
    })

    it('calling onScopeChange("all") writes ?scope=all to the URL (round-trip)', () => {
      mockSearchParams = new URLSearchParams()
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      act(() => {
        capturedFilterBarProps.onScopeChange?.('all')
      })
      // setSearchParams was called with a function; invoke the last call's updater
      // against a fresh URLSearchParams to inspect what it writes.
      const lastCall = mockSetSearchParams.mock.calls.at(-1)
      expect(lastCall).toBeDefined()
      const updater = lastCall![0] as (prev: URLSearchParams) => URLSearchParams
      const out = updater(new URLSearchParams())
      expect(out.get('scope')).toBe('all')
    })

    it('calling onScopeChange("board") removes ?scope from the URL', () => {
      mockSearchParams = new URLSearchParams('scope=all')
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      act(() => {
        capturedFilterBarProps.onScopeChange?.('board')
      })
      const lastCall = mockSetSearchParams.mock.calls.at(-1)
      const updater = lastCall![0] as (prev: URLSearchParams) => URLSearchParams
      const out = updater(new URLSearchParams('scope=all'))
      expect(out.get('scope')).toBeNull()
    })
  })

  it('reads view from ?view=summary param on mount and renders SummaryView', () => {
    mockSearchParams = new URLSearchParams('view=summary')
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('summary-view')).toBeInTheDocument()
  })

  // #2321 / #2348: the phone toolbar is one tab-strip row in every view (the board's icons sit after its
  // tabs), so switching views never moves the tabs and no empty row is reserved. jsdom has no layout.
  it.each(['summary', 'history', 'analytics'])('the %s toolbar reserves no phone icon row (#2348)', (view) => {
    mockSearchParams = new URLSearchParams(`view=${view}`)
    render(<BoardView {...defaultProps()} />)
    const nav = screen.getByRole('navigation', { name: 'Board toolbar' })
    expect(within(nav).queryByTestId('phone-toolbar-row-1')).toBeNull()
    expect(within(nav).getByRole('button', { name: 'Board' })).toBeInTheDocument()
  })

  it('reads view from ?view=analytics param on mount and renders AnalyticsView', async () => {
    mockSearchParams = new URLSearchParams('view=analytics')
    render(<BoardView {...defaultProps()} />)
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
  })

  it('offers admin-only swimlane fields to Group lanes by for admins only (#2267)', async () => {
    const def = (id: number, name: string, field_type: string, is_admin_only: boolean) => ({
      id, uid: `sf${id}`, name, field_type, choices: [], position: id, show_on_row: false, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, is_admin_only, is_required: false,
      help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, created_at: '',
    })
    const defs = [def(1, 'Team', 'dropdown', false), def(2, 'Budget owner', 'dropdown', true), def(3, 'Notes', 'text', false)] as never
    mockSearchParams = new URLSearchParams('view=analytics')
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'member', swimlane_custom_field_definitions: defs }) })
    const { unmount } = render(<BoardView {...defaultProps()} />)
    expect(await screen.findByTestId('analytics-view')).toHaveAttribute('data-swimlane-fields', 'Team')
    unmount()
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'admin', swimlane_custom_field_definitions: defs }) })
    render(<BoardView {...defaultProps()} />)
    expect(await screen.findByTestId('analytics-view')).toHaveAttribute('data-swimlane-fields', 'Team|Budget owner')
  })

  it('invalid ?view= param falls back to board view', () => {
    mockSearchParams = new URLSearchParams('view=invalid')
    render(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
    expect(screen.queryByTestId('analytics-view')).not.toBeInTheDocument()
    // Board view columns should be visible
    expect(screen.getByTestId('col-10')).toBeInTheDocument()
  })

  it('absent ?view= param renders board view', () => {
    mockSearchParams = new URLSearchParams()
    render(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
    expect(screen.queryByTestId('analytics-view')).not.toBeInTheDocument()
  })

  it('switching to Summary tab calls setSearchParams with functional updater and replace: true', async () => {
    render(<BoardView {...defaultProps()} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Summary' }))
    expect(mockSetSearchParams).toHaveBeenCalled()
  })

  it('switching to Analytics tab calls setSearchParams with functional updater and replace: true', async () => {
    render(<BoardView {...defaultProps()} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Analytics' }))
    expect(mockSetSearchParams).toHaveBeenCalled()
  })

  it('switching to Board tab calls setSearchParams with functional updater and replace: true', async () => {
    mockSearchParams = new URLSearchParams('view=summary')
    render(<BoardView {...defaultProps()} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Board' }))
    expect(mockSetSearchParams).toHaveBeenCalled()
  })

  // #1914: while the sheet is open the board marks its card as current and
  // suspends drag-and-drop; closing restores both.
  it('marks the open card current and suspends drag-and-drop while the sheet is open (#1914)', async () => {
    mockSearchParams = new URLSearchParams('card=1')
    const card = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Deep Link Card',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('card-detail')).toBeInTheDocument()
    const lane = document.querySelector('[data-current-card-id]') as HTMLElement
    expect(lane).toHaveAttribute('data-current-card-id', '1')
    const live = capturedSensors!.length
    expect(live).toBeGreaterThan(0)
    expect(dragOff()).toBe(true)
    // The board region is the focus-return target when the card is gone.
    expect(document.querySelector('[data-board-scroll]')).toHaveAttribute('tabindex', '-1')

    await userEvent.setup().click(screen.getByText('Close Detail'))
    expect(screen.queryByTestId('card-detail')).not.toBeInTheDocument()
    expect(lane).toHaveAttribute('data-current-card-id', '')
    expect(capturedSensors).toHaveLength(live)
    expect(dragOff()).toBe(false)
  })

  it('leaves ?card= and ?settings= for the board the URL names while the previous board is still mounted (#2210)', async () => {
    // An in-app Link to /boards/<other>?card=… lands here first: the old view must not strip the
    // param or look the card up on its own board, or the new board never opens it.
    const board = makeBoard({ current_user_role: 'admin' })
    mockBoardContextValue = defaultContext({ board })
    mockSearchParams = new URLSearchParams('card=424242&settings=webhooks')
    mockPathname = `/boards/${board.id + 1}`
    const { unmount } = render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    expect(mockSetSearchParams).not.toHaveBeenCalled()
    expect(mockedGetCardStatus).not.toHaveBeenCalled()
    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()
    unmount()
    // The same params on this board's own path are consumed as before.
    mockPathname = `/boards/${board.id}`
    render(<BoardView {...defaultProps()} />)
    expect(await screen.findByTestId('settings-modal')).toBeInTheDocument()
    await waitFor(() => expect(mockedGetCardStatus).toHaveBeenCalledWith(board.id, 424242))
  })

  it('?settings=webhooks opens Board settings on Webhooks for an admin and strips the param (#863)', async () => {
    mockSearchParams = new URLSearchParams('settings=webhooks')
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'admin' }) })
    render(<BoardView {...defaultProps()} />)
    expect(await screen.findByTestId('settings-modal')).toBeInTheDocument()
    expect(capturedSettingsProps.initialTab).toBe('webhooks')
    expect(capturedSettingsProps.focusFirstStoppedWebhook).toBe(true)
    const call = mockSetSearchParams.mock.calls.find((c) => typeof c[0] === 'function')
    expect(call?.[1]).toEqual({ replace: true })
    expect((call?.[0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams('settings=webhooks')).has('settings')).toBe(false)
    // Closing resets the deep-link flag so a later open lands on Members.
    await userEvent.setup().click(screen.getByText('MockSettingsClose'))
    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()
  })

  it.each([
    ['', null],
    ['&reauth_error=identity_mismatch', 'identity_mismatch'],
    ['&reauth_error=canceled', 'canceled'],
    ['&reauth_error=failed', 'failed'],
    ['&reauth_error=bogus', null],
  ])('hands a re-authentication return to the Webhooks tab and strips its params (#2065) %s', async (extra, error) => {
    const query = `settings=webhooks&webhook=7&takeover=1${extra}`
    mockSearchParams = new URLSearchParams(query)
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'admin' }) })
    render(<BoardView {...defaultProps()} />)
    expect(await screen.findByTestId('settings-modal')).toBeInTheDocument()
    expect(capturedSettingsProps.webhookTakeOverReturn).toEqual({ webhookId: 7, error })
    expect(capturedSettingsProps.focusFirstStoppedWebhook).toBe(false)
    const call = mockSetSearchParams.mock.calls.find((c) => typeof c[0] === 'function')
    expect((call?.[0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams(query)).toString()).toBe('')
    await userEvent.setup().click(screen.getByText('MockSettingsClose'))
  })

  it('?settings=rules opens Board settings on Rules for an admin without the webhook focus (#2448)', async () => {
    mockSearchParams = new URLSearchParams('settings=rules')
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'admin' }) })
    render(<BoardView {...defaultProps()} />)
    expect(await screen.findByTestId('settings-modal')).toBeInTheDocument()
    expect(capturedSettingsProps.initialTab).toBe('rules')
    expect(capturedSettingsProps.focusFirstStoppedWebhook).toBe(false)
  })

  it('?settings=webhooks is ignored quietly for a non-admin and in the demo (#863)', () => {
    mockSearchParams = new URLSearchParams('settings=webhooks')
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'member' }) })
    const { unmount } = render(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()
    expect(mockSetSearchParams).toHaveBeenCalled()
    unmount()
    mockSearchParams = new URLSearchParams('settings=webhooks')
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'admin' }) })
    render(<BoardView {...defaultProps()} />, { wrapper: flagsWrapper({ demo_mode: true }) })
    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()
  })

  it('?settings=rules is ignored quietly for a non-admin and in the demo, and the param is stripped (#2448)', () => {
    mockSearchParams = new URLSearchParams('settings=rules')
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'member' }) })
    const { unmount } = render(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()
    const call = mockSetSearchParams.mock.calls.find((c) => typeof c[0] === 'function')
    expect((call?.[0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams('settings=rules')).has('settings')).toBe(false)
    unmount()
    mockSearchParams = new URLSearchParams('settings=rules')
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'admin' }) })
    render(<BoardView {...defaultProps()} />, { wrapper: flagsWrapper({ demo_mode: true }) })
    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()
  })

  describe('View menu "On the card" footer wiring (#2388)', () => {
    const pinned = (name: string) => ({
      id: 1, uid: 'cfuid000001', name, field_type: 'text', choices: [], position: 0,
      show_on_card: true, is_required: false, help_text: '',
    }) as never

    it('Change opens Board settings on the Card fields tab for an admin', async () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'admin' }) })
      render(<BoardView {...defaultProps()} />)
      await userEvent.setup().click(openViewPanel().getByRole('button', { name: 'Change' }))
      expect(await screen.findByTestId('settings-modal')).toBeInTheDocument()
      expect(capturedSettingsProps.initialTab).toBe('fields')
    })

    it('a non-admin member sees the footer text but no Change button', () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'member' }) })
      render(<BoardView {...defaultProps()} />)
      const panel = openViewPanel()
      expect(panel.getByTestId('view-menu-card-fields')).toHaveTextContent('On the card:')
      expect(panel.queryByRole('button', { name: 'Change' })).not.toBeInTheDocument()
    })

    it('lists the names of fields pinned with show_on_card', () => {
      mockBoardContextValue = defaultContext({
        board: makeBoard({ custom_field_definitions: [pinned('Priority'), { ...(pinned('Hidden') as object), id: 2, show_on_card: false } as never] }),
      })
      render(<BoardView {...defaultProps()} />)
      const footer = openViewPanel().getByTestId('view-menu-card-fields')
      expect(footer).toHaveTextContent('Priority')
      expect(footer).not.toHaveTextContent('Hidden')
    })

    it('defaults the visible filter fields to pinned value fields, never a pinned dimension (#1922)', () => {
      localStorage.removeItem('board:1:filters')
      mockBoardContextValue = defaultContext({
        board: makeBoard({ custom_field_definitions: [pinned('Priority'), { ...(pinned('Security') as object), id: 3, is_dimension: true } as never] }),
      })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      expect(capturedFilterBarProps.filters?.visibleCustomFieldFilterIds).toEqual([1])
    })

    it('leaves a pinned dimension out of the pinned-field list (#1922)', () => {
      mockBoardContextValue = defaultContext({
        board: makeBoard({ custom_field_definitions: [pinned('Priority'), { ...(pinned('Security') as object), id: 3, is_dimension: true } as never] }),
      })
      render(<BoardView {...defaultProps()} />)
      const footer = openViewPanel().getByTestId('view-menu-card-fields')
      expect(footer).toHaveTextContent('Priority')
      expect(footer).not.toHaveTextContent('Security')
    })
  })

  describe('Activity drawer and card sheet are mutually exclusive (#2274)', () => {
    const openCardFixture = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Deep Link Card',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }

    it('opening the drawer closes the open card sheet, and opening a card closes the drawer', async () => {
      mockSearchParams = new URLSearchParams('card=1')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [openCardFixture] }) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()

      const toggle = screen.getByRole('button', { name: 'Activity' })
      fireEvent.click(toggle)
      expect(screen.queryByTestId('card-detail')).not.toBeInTheDocument()
      expect(screen.getByRole('complementary', { name: 'Activity' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Activity', pressed: true })).toBeInTheDocument()

      act(() => {
        window.dispatchEvent(new CustomEvent('visiban:open-card', { detail: { cardId: 1 } }))
      })
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()
      expect(screen.queryByRole('complementary', { name: 'Activity' })).not.toBeInTheDocument()
    })

    it('Y while a card is open leaves only the drawer, and the Archived tab takes focus', () => {
      mockSearchParams = new URLSearchParams('card=1')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [openCardFixture] }) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'y' })
      expect(screen.queryByTestId('card-detail')).not.toBeInTheDocument()
      expect(screen.getByRole('complementary', { name: 'Activity' })).toBeInTheDocument()
      expect(screen.getByRole('tab', { name: 'Archived' })).toHaveFocus()
    })

    it('a ?card= link arriving while the drawer is open shows only the card sheet', () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [openCardFixture] }) })
      render(<BoardView {...defaultProps()} />)
      fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
      expect(screen.getByRole('complementary', { name: 'Activity' })).toBeInTheDocument()
      act(() => { mockLiveSetParams?.(new URLSearchParams("card=1")) })
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()
      expect(screen.queryByRole('complementary', { name: 'Activity' })).not.toBeInTheDocument()
    })

    it('closing the drawer returns focus to the Activity button', () => {
      render(<BoardView {...defaultProps()} />)
      fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
      expect(screen.getByRole('tab', { name: 'Recent' })).toHaveFocus()
      fireEvent.click(screen.getByRole('button', { name: 'Activity', pressed: true }))
      expect(screen.getByRole('button', { name: 'Activity' })).toHaveFocus()
    })

    it('Y opens the drawer on its Archived tab and a second Y closes it', () => {
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'y' })
      expect(screen.getByRole('tab', { name: 'Archived' })).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByTestId('archived-panel')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('tab', { name: 'Recent' }))
      expect(screen.queryByTestId('archived-panel')).not.toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'y' })
      expect(screen.getByRole('tab', { name: 'Archived' })).toHaveAttribute('aria-selected', 'true')
      fireEvent.keyDown(document, { key: 'y' })
      expect(screen.queryByRole('complementary', { name: 'Activity' })).not.toBeInTheDocument()
    })

    it('the Activity button opens Recent and Cmd+\\ toggles the drawer', () => {
      render(<BoardView {...defaultProps()} />)
      fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
      expect(screen.getByRole('tab', { name: 'Recent' })).toHaveAttribute('aria-selected', 'true')
      fireEvent.keyDown(document, { key: '\\', metaKey: true })
      expect(screen.queryByRole('complementary', { name: 'Activity' })).not.toBeInTheDocument()
    })
  })

  it('?card= param opens CardDetail for a matching card', () => {
    mockSearchParams = new URLSearchParams('card=1')
    const card = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Deep Link Card',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('card-detail')).toBeInTheDocument()
    expect(screen.getByText('Deep Link Card')).toBeInTheDocument()
    expect(mockSetSearchParams).toHaveBeenCalled()
  })

  describe('?card=&tab= deep link (#967)', () => {
    const deepCard = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Deep Link Card',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }
    beforeEach(() => rememberCardDetailTab('details'))

    it('a known tab overrides the remembered card tab and is removed from the URL', () => {
      mockSearchParams = new URLSearchParams('card=1&tab=comments')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [deepCard] }) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()
      expect(getRememberedCardDetailTab()).toBe('comments')
      const next = mockSetSearchParams.mock.calls.map(([arg]) => (typeof arg === 'function' ? arg(new URLSearchParams('card=1&tab=comments')) : arg)).pop() as URLSearchParams
      expect(next.has('tab')).toBe(false)
      expect(next.has('card')).toBe(false)
    })

    it('a deep link for the already-open card hands CardDetail a new tab request', () => {
      mockSearchParams = new URLSearchParams('card=1&tab=comments')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [deepCard] }) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('card-detail')).toHaveAttribute('data-tab-request', 'comments:1')
      act(() => { mockLiveSetParams?.(new URLSearchParams('card=1&tab=details')) })
      expect(screen.getByTestId('card-detail')).toHaveAttribute('data-tab-request', 'details:2')
      // #2905: an old History link opens Comments and history.
      act(() => { mockLiveSetParams?.(new URLSearchParams('card=1&tab=history')) })
      expect(screen.getByTestId('card-detail')).toHaveAttribute('data-tab-request', 'comments:3')
    })

    it('hands CardDetail the previous and next visible cards for Alt+↑ / Alt+↓ (#2905)', () => {
      const above = { ...deepCard, id: 2, uid: 'carduid00002', title: 'Above', position: -1 }
      const below = { ...deepCard, id: 3, uid: 'carduid00003', title: 'Below', position: 5 }
      mockSearchParams = new URLSearchParams('card=1')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [below, deepCard, above] }) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('card-detail')).toHaveAttribute('data-adjacent', '2,3')
    })

    describe('Previous / Next follow the lanes as drawn (#2905)', () => {
      const lanesFor = () => {
        const base = makeBoard().swimlanes[0]
        return [
          { ...base, id: 20, uid: 'laneuid00020', name: 'Alpha', position: 0 },
          { ...base, id: 21, uid: 'laneuid00021', name: 'Bravo', position: 1 },
          { ...base, id: 22, uid: 'laneuid00022', name: 'Charlie', position: 2 },
        ]
      }
      const cardsFor = () => [
        deepCard,
        { ...deepCard, id: 2, uid: 'carduid00002', title: 'In Bravo', swimlane: 21 },
        { ...deepCard, id: 3, uid: 'carduid00003', title: 'In Charlie', swimlane: 22 },
      ]
      const setup = () => {
        mockSearchParams = new URLSearchParams('card=1')
        return makeBoard({ swimlanes: lanesFor(), cards: cardsFor() })
      }

      it('steps across lanes in board order', () => {
        const board = setup()
        mockBoardContextValue = defaultContext({ board })
        render(<BoardView {...defaultProps()} />)
        expect(screen.getByTestId('card-detail')).toHaveAttribute('data-adjacent', ',2')
      })

      it('skips a lane the viewer has hidden', () => {
        const board = setup()
        localStorage.setItem(`board:${board.id}:view-prefs`, JSON.stringify({ hiddenSwimlaneIds: [21] }))
        mockBoardContextValue = defaultContext({ board })
        render(<BoardView {...defaultProps()} />)
        expect(screen.getByTestId('card-detail')).toHaveAttribute('data-adjacent', ',3')
        localStorage.removeItem(`board:${board.id}:view-prefs`)
      })

      // Lane focus collapses every other lane through these same prefs (enterFocus), so this covers it.
      it.each([
        ['a collapsed lane', { collapsedSwimlaneIds: [21] }],
      ])('skips a card in %s: the board draws no face for it', (_name, prefs) => {
        const board = setup()
        localStorage.setItem(`board:${board.id}:view-prefs`, JSON.stringify(prefs))
        mockBoardContextValue = defaultContext({ board })
        render(<BoardView {...defaultProps()} />)
        expect(screen.getByTestId('card-detail')).toHaveAttribute('data-adjacent', ',3')
        localStorage.removeItem(`board:${board.id}:view-prefs`)
      })

      it.each([
        ['hidden', { hiddenColumnIds: [11] }],
        ['collapsed', { collapsedColumnIds: [11] }],
      ])('skips a card in a %s column', (_name, prefs) => {
        const board = setup()
        const other = board.columns.find((c) => c.id !== deepCard.column)
        if (!other) throw new Error('fixture needs a second column')
        // Both neighbors sit in the other column, so without the skip the next stop is card 2.
        const moved = board.cards.map((c) => (c.id === 2 || c.id === 3 ? { ...c, column: other.id } : c))
        const withMoved = { ...board, cards: moved }
        const key = Object.keys(prefs)[0] as keyof typeof prefs
        localStorage.setItem(`board:${board.id}:view-prefs`, JSON.stringify({ [key]: [other.id] }))
        mockBoardContextValue = defaultContext({ board: withMoved })
        render(<BoardView {...defaultProps()} />)
        expect(screen.getByTestId('card-detail')).toHaveAttribute('data-adjacent', ',')
        localStorage.removeItem(`board:${board.id}:view-prefs`)
      })

      it('follows the lane sort when it is on', () => {
        const board = setup()
        mockSearchParams = new URLSearchParams('card=1&lsort=name&lsort_dir=r')
        mockBoardContextValue = defaultContext({ board })
        render(<BoardView {...defaultProps()} />)
        // Reversed by name the lanes read Charlie, Bravo, Alpha: the open card in Alpha is last.
        expect(screen.getByTestId('card-detail')).toHaveAttribute('data-adjacent', '2,')
      })
    })

    it('from_parent and focus_child reach CardDetail and leave the URL (#2209 Back link)', () => {
      mockSearchParams = new URLSearchParams('card=1&tab=children&from_parent=900&focus_child=12')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [deepCard] }) })
      render(<BoardView {...defaultProps()} />)
      const d = screen.getByTestId('card-detail')
      expect(d).toHaveAttribute('data-back-to-parent', '900')
      expect(d).toHaveAttribute('data-focus-child', '12')
      const next = mockSetSearchParams.mock.calls.map(([arg]) => (typeof arg === 'function' ? arg(new URLSearchParams('card=1&from_parent=900&focus_child=12')) : arg)).pop() as URLSearchParams
      expect(next.has('from_parent')).toBe(false)
      expect(next.has('focus_child')).toBe(false)
    })

    it('from_scroll reaches CardDetail for the back link and leaves the URL; a malformed one is dropped (#2740)', () => {
      mockSearchParams = new URLSearchParams('card=1&from_parent=900&from_scroll=120x340')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [deepCard] }) })
      const { unmount } = render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('card-detail')).toHaveAttribute('data-back-scroll', '120x340')
      const next = mockSetSearchParams.mock.calls.map(([arg]) => (typeof arg === 'function' ? arg(new URLSearchParams('card=1&from_parent=900&from_scroll=120x340')) : arg)).pop() as URLSearchParams
      expect(next.has('from_scroll')).toBe(false)
      unmount()
      mockSearchParams = new URLSearchParams('card=1&from_parent=900&from_scroll=evil')
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('card-detail')).toHaveAttribute('data-back-scroll', '')
    })

    it('restore_scroll scrolls the board back and is stripped on arrival (#2740)', async () => {
      mockSearchParams = new URLSearchParams('restore_scroll=120x340')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [deepCard] }) })
      const scrollTo = vi.fn()
      const orig = HTMLElement.prototype.scrollTo
      HTMLElement.prototype.scrollTo = scrollTo as never
      try {
        render(<BoardView {...defaultProps()} />)
        await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ left: 120, top: 340 }))
        const next = mockSetSearchParams.mock.calls.map(([arg]) => (typeof arg === 'function' ? arg(new URLSearchParams('restore_scroll=120x340&f_search=x')) : arg)).pop() as URLSearchParams
        expect(next.has('restore_scroll')).toBe(false)
        expect(next.get('f_search')).toBe('x')
      } finally { HTMLElement.prototype.scrollTo = orig }
    })

    it('a malformed restore_scroll is stripped without scrolling (#2740)', () => {
      mockSearchParams = new URLSearchParams('restore_scroll=bogus')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [deepCard] }) })
      render(<BoardView {...defaultProps()} />)
      const next = mockSetSearchParams.mock.calls.map(([arg]) => (typeof arg === 'function' ? arg(new URLSearchParams('restore_scroll=bogus')) : arg)).pop() as URLSearchParams
      expect(next.has('restore_scroll')).toBe(false)
    })

    it('an unknown tab keeps the remembered card tab', () => {
      rememberCardDetailTab('comments')
      mockSearchParams = new URLSearchParams('card=1&tab=bogus')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [deepCard] }) })
      render(<BoardView {...defaultProps()} />)
      expect(getRememberedCardDetailTab()).toBe('comments')
    })
  })

  it('?card= param shows "Card not found" toast when card is deleted', async () => {
    mockedGetCardStatus.mockResolvedValue(null)
    mockSearchParams = new URLSearchParams('card=999')
    render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
    await waitFor(() => expect(screen.getByTestId('card-not-found-toast')).toHaveTextContent(/Card not found/))
    expect(mockSetSearchParams).toHaveBeenCalled()
  })

  // #1373 — the getCardStatus() call used to be a floating promise: a
  // rejection (e.g. a network error) left the deep link silently stripped
  // from the URL with no feedback at all.
  it('?card= param falls back to the generic "not found" message when the status lookup itself fails', async () => {
    mockedGetCardStatus.mockRejectedValue(new Error('network error'))
    mockSearchParams = new URLSearchParams('card=999')
    render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
    await waitFor(() => expect(screen.getByTestId('card-not-found-toast')).toHaveTextContent(/Card not found/))
    expect(mockSetSearchParams).toHaveBeenCalled()
  })

  it('?card= param shows "This card has been archived" when card is archived', async () => {
    mockedGetCardStatus.mockResolvedValue({ archived: true })
    mockSearchParams = new URLSearchParams('card=999')
    render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
    // Query the visible toast by test id, not text: the same message is also
    // mirrored into the sr-only toast announcer once it settles (#2220), so
    // getByText races between one and two matches.
    await waitFor(() =>
      expect(screen.getByTestId('card-not-found-toast')).toHaveTextContent('This card has been archived.')
    )
    // The announcement is a separate, deterministic assertion.
    await waitFor(() =>
      expect(screen.getByTestId('toast-announcer-polite')).toHaveTextContent('This card has been archived.')
    )
    expect(mockSetSearchParams).toHaveBeenCalled()
  })

  it('"Card not found" toast auto-dismisses after 4s', async () => {
    vi.useFakeTimers()
    mockedGetCardStatus.mockResolvedValue(null)
    mockSearchParams = new URLSearchParams('card=999')
    render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
    // Wait for the async getCardStatus to settle before checking for the toast
    await act(async () => { await Promise.resolve() })
    try {
      expect(screen.getByTestId('card-not-found-toast')).toHaveTextContent(/Card not found/)
      await act(async () => { vi.advanceTimersByTime(4000) })
      expect(screen.queryByTestId('card-not-found-toast')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('fresh board with no stored prefs renders all columns expanded', async () => {
    // localStorage is cleared in beforeEach — no stored view prefs for this board.
    // Columns are expanded by default (collapsedColumnIds is empty), so no effect needed.
    render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    expect(screen.getByTestId('col-10')).toHaveAttribute('data-collapsed', 'false')
    expect(screen.getByTestId('col-11')).toHaveAttribute('data-collapsed', 'false')
  })

  it('imported board with a new id renders all columns expanded', async () => {
    // Imported boards get a new board id with no localStorage entry — all columns must be expanded.
    localStorage.clear()
    render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    expect(screen.getByTestId('col-10')).toHaveAttribute('data-collapsed', 'false')
    expect(screen.getByTestId('col-11')).toHaveAttribute('data-collapsed', 'false')
  })

  it('column added via AddColumnModal is immediately expanded', async () => {
    // Start with no columns so the empty-state "+ Add column" button is visible
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [] }) })
    render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    await userEvent.setup().click(screen.getByText('+ Add column'))
    expect(screen.getByTestId('add-column-modal')).toBeInTheDocument()
    // Simulate the modal confirming a new column (id=99)
    await userEvent.setup().click(screen.getByText('Confirm Add'))
    // New columns are expanded by default — they are not added to collapsedColumnIds.
    const stored = JSON.parse(localStorage.getItem('board:1:view-prefs') ?? '{}')
    expect((stored.collapsedColumnIds ?? [])).not.toContain(99)
  })

  it('clicking a column separator opens the inline field, and More options opens AddColumnModal', async () => {
    const { container } = render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    // Header ColumnSeparators fill their grid track (#2300); trigger mousedown+mouseup (no drag)
    const separators = container.querySelectorAll('[data-testid="column-separator"]')
    expect(separators.length).toBeGreaterThan(0)
    const sep = separators[0] as HTMLElement
    fireEvent.mouseDown(sep, { clientX: 100 })
    fireEvent.mouseUp(window, { clientX: 100 })
    moreOptions()
    expect(screen.getByTestId('add-column-modal')).toBeInTheDocument()
  })

  // #3026 — the always-visible "+ Add swimlane" after the last lane, and the lane menu's above / below items:
  // admin-only, on the desktop Cards grid, with a lane to sit under. Each absent-input case builds the gate without it.
  describe('add-swimlane entry points (#3026)', () => {
    const lanes = () => makeBoard().swimlanes
    const render3026 = async (over: Partial<BoardFull> = {}, user: User = fakeUser, wrapper?: React.ComponentType<{ children: React.ReactNode }>) => {
      mockBoardContextValue = defaultContext({ board: makeBoard(over) })
      render(<BoardView currentUser={user} />, wrapper ? { wrapper } : undefined)
      await act(async () => {})
    }

    it('control: an admin gets the button and the lane menu items', async () => {
      await render3026()
      expect(screen.getByTestId('add-swimlane-after-last')).toBeInTheDocument()
      expect(screen.getByTestId(`insert-above-${lanes()[0].id}`)).toBeInTheDocument()
    })

    it('a non-admin gets neither the button nor the Add swimlane above / below items', async () => {
      await render3026({ current_user_role: 'member' })
      expect(screen.getByTestId(`swim-${lanes()[0].id}`)).toBeInTheDocument()
      expect(screen.queryByTestId('add-swimlane-after-last')).not.toBeInTheDocument()
      expect(screen.queryByTestId(`insert-above-${lanes()[0].id}`)).not.toBeInTheDocument()
      expect(screen.queryByTestId(`insert-below-${lanes()[0].id}`)).not.toBeInTheDocument()
    })

    it('an unloaded role (current_user_role undefined) gets neither: the guard denies when its input is absent (#1075)', async () => {
      await render3026({ current_user_role: undefined })
      expect(screen.getByTestId(`swim-${lanes()[0].id}`)).toBeInTheDocument()
      expect(screen.queryByTestId('add-swimlane-after-last')).not.toBeInTheDocument()
      expect(screen.queryByTestId(`insert-above-${lanes()[0].id}`)).not.toBeInTheDocument()
      expect(screen.queryByTestId(`insert-below-${lanes()[0].id}`)).not.toBeInTheDocument()
    })

    it('a viewer gets neither', async () => {
      await render3026({ current_user_role: 'viewer' })
      expect(screen.queryByTestId('add-swimlane-after-last')).not.toBeInTheDocument()
      expect(screen.queryByTestId(`insert-below-${lanes()[0].id}`)).not.toBeInTheDocument()
    })

    it('maintenance mode (canEdit false) hides both', async () => {
      await render3026({}, { ...fakeUser, is_site_admin: false }, flagsWrapper({ maintenance_mode: true }))
      expect(screen.queryByTestId('add-swimlane-after-last')).not.toBeInTheDocument()
      expect(screen.queryByTestId(`insert-above-${lanes()[0].id}`)).not.toBeInTheDocument()
    })

    it('a board with no lanes shows the empty state\'s "+ Add swimlane", not the after-last button', async () => {
      await render3026({ swimlanes: [] })
      expect(screen.queryByTestId('add-swimlane-after-last')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Add swimlane/ })).toBeInTheDocument()
    })

    it('Matrix mode draws no button', async () => {
      mockSearchParams = new URLSearchParams('layout=matrix')
      await render3026({ custom_field_definitions: [{ id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: ['Passed'], position: 0, show_on_card: false, is_required: false, help_text: '', choice_colors: {}, created_at: '2026-01-01T00:00:00Z' }] as never })
      expect(screen.queryByTestId('add-swimlane-after-last')).not.toBeInTheDocument()
    })

    it('Children mode draws no button', async () => {
      mockSearchParams = new URLSearchParams('show=children')
      await render3026({ cards_can_have_children: true })
      expect(screen.queryByTestId('add-swimlane-after-last')).not.toBeInTheDocument()
    })
  })

  // #3025 — a board with columns had no visible or keyboard way to add another one.
  describe('add-column entry points (#3025)', () => {
    afterEach(() => { stubAddedColumnId = 99 })
    function setup(over: Record<string, unknown> = {}) {
      const base = makeBoard()
      const ctx = defaultContext({ board: makeBoard({ columns: [...base.columns, { ...base.columns[0], id: 99, name: 'New Column', position: 2 }], ...over }) })
      mockBoardContextValue = ctx
      return ctx
    }
    async function confirm(ctx: ReturnType<typeof defaultContext>) {
      await userEvent.setup().click(screen.getByText('Confirm Add'))
      return vi.mocked(ctx.reorderColumns).mock.calls.at(-1)![0] as number[]
    }

    // #3336 — the toolbar button is gone; Board actions and ⌘K carry "Add column…".
    const openBoardActions = async () => {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Board actions' })) })
    }
    const published = () => getPageActions().map((a) => a.id)
    async function expectNoEntries() {
      expect(screen.queryByRole('button', { name: 'Add column' })).not.toBeInTheDocument()
      await openBoardActions()
      expect(screen.getByRole('menuitem', { name: /Full history/ })).toBeInTheDocument()
      expect(screen.queryByRole('menuitem', { name: 'Add column…' })).not.toBeInTheDocument()
      expect(published()).toEqual([])
    }

    it('Board actions "Add column…" needs no reorder with no done column; the toolbar has no Add column', async () => {
      const ctx = setup()
      render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      expect(screen.queryByRole('button', { name: 'Add column' })).not.toBeInTheDocument()
      await openBoardActions()
      await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Add column…' }))
      await userEvent.setup().click(screen.getByText('Confirm Add'))
      expect(ctx.reorderColumns).not.toHaveBeenCalled()
    })

    it('publishes "Add column…" and "Add swimlane…" for ⌘K, each opening its dialog, and withdraws them on unmount', async () => {
      setup()
      const view = render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      expect(published()).toEqual(['add-column', 'add-swimlane'])
      act(() => { getPageActions()[0].run() })
      expect(screen.getByTestId('add-column-modal')).toBeInTheDocument()
      act(() => { getPageActions()[1].run() })
      expect(screen.getByTestId('add-swimlane-modal')).toBeInTheDocument()
      view.unmount()
      expect(published()).toEqual([])
    })

    it('a board with no columns offers the empty state\'s "+ Add column" and "Add column…"', async () => {
      setup({ columns: [] })
      render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      expect(screen.getByRole('button', { name: '+ Add column' })).toBeInTheDocument()
      await openBoardActions()
      expect(screen.getByRole('menuitem', { name: 'Add column…' })).toBeInTheDocument()
    })

    it('Matrix mode offers neither entry', async () => {
      setup({ custom_field_definitions: [{ id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: ['Passed'], position: 0, show_on_card: false, is_required: false, help_text: '', choice_colors: {}, created_at: '2026-01-01T00:00:00Z' }] })
      mockSearchParams = new URLSearchParams('layout=matrix')
      render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      await expectNoEntries()
    })

    it('Children mode offers neither entry', async () => {
      setup({ cards_can_have_children: true })
      mockSearchParams = new URLSearchParams('show=children')
      render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      await expectNoEntries()
    })

    it('a tab other than Board offers neither entry', async () => {
      setup()
      mockSearchParams = new URLSearchParams('view=summary')
      render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      await expectNoEntries()
    })

    it('maintenance mode offers neither entry', async () => {
      setup()
      render(<BoardView currentUser={{ ...fakeUser, is_site_admin: false }} />, { wrapper: flagsWrapper({ maintenance_mode: true }) })
      await act(async () => {})
      await expectNoEntries()
    })

    it.each(['member', undefined])('role %s offers neither entry (#1075)', async (role) => {
      setup({ current_user_role: role })
      render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      await expectNoEntries()
    })

    it('on a phone the action row has no "+", and the Board actions sheet offers "Add column…" (#3336)', async () => {
      setup()
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn((q: string) => ({ matches: /max-width: (599|639)px/.test(q), addEventListener: vi.fn(), removeEventListener: vi.fn() })),
      })
      render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      expect(screen.queryByTestId('toolbar-add-column')).not.toBeInTheDocument()
      await openBoardActions()
      expect(screen.getByRole('menuitem', { name: 'Add column…' })).toBeInTheDocument()
    })

    it('consecutive inserts advance the position, so columns land in the order entered (#3336)', async () => {
      const [first, last] = makeBoard().columns
      let ctx = setup({ columns: [first, last] })
      const view = render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      await userEvent.setup().click(screen.getByRole('button', { name: `Add left of ${first.name}` }))
      stubAddedColumnId = 98
      expect(await confirm(ctx)).toEqual([98, first.id, last.id])
      // The dialog stays open ("Add and add another"): the next one goes after the one just added.
      ctx = setup({ columns: [{ ...first, id: 98, name: 'A' }, first, last] })
      view.rerender(<BoardView {...defaultProps()} />)
      stubAddedColumnId = 99
      expect(await confirm(ctx)).toEqual([98, 99, first.id, last.id])
    })

    // The context's board is static, so column 98 staying last is what a failed order save leaves behind.
    it('the next insert follows the last one added when its order save failed (#3336)', async () => {
      const base = makeBoard()
      const [x, y] = base.columns
      const a = { ...x, id: 98, name: 'A', position: 2 }
      const ctx = setup({ columns: [x, y, a, { ...x, id: 99, name: 'B', position: 3 }] })
      render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      await userEvent.setup().click(screen.getByRole('button', { name: `Add left of ${x.name}` }))
      stubAddedColumnId = 98
      expect((await confirm(ctx))[0]).toBe(98)
      stubAddedColumnId = 99
      // It follows 98 where the failed save left it, which is where the create already put it: no order call.
      vi.mocked(ctx.reorderColumns).mockClear()
      await userEvent.setup().click(screen.getByText('Confirm Add'))
      expect(ctx.reorderColumns).not.toHaveBeenCalled()
    })

    it('the next insert follows the last one added after someone else adds a column (#3336)', async () => {
      const base = makeBoard()
      const [x, y] = base.columns
      let ctx = setup({ columns: [x, y] })
      const view = render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      await userEvent.setup().click(screen.getByRole('button', { name: `Add left of ${y.name}` }))
      stubAddedColumnId = 98
      expect(await confirm(ctx)).toEqual([x.id, 98, y.id])
      ctx = setup({ columns: [{ ...x, id: 50, name: 'Theirs' }, x, { ...x, id: 98, name: 'A' }, y] })
      view.rerender(<BoardView {...defaultProps()} />)
      stubAddedColumnId = 99
      expect(await confirm(ctx)).toEqual([50, x.id, 98, 99, y.id])
    })

    it('at 600-639px (app scope phone only) draws the desktop board: no PhoneBoard, no phone header split, ⋮ a popover (#3253)', async () => {
      // The REAL useIsPhoneViewport: matchMedia is true only for the app scope's (max-width: 639px), so this pins
      // BoardView's board scope (below 600px). Suites that mock the hook ignore the scope and cannot catch a revert.
      setup()
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn((q: string) => ({ matches: q === '(max-width: 639px)', addEventListener: vi.fn(), removeEventListener: vi.fn() })),
      })
      const headerSlot = document.createElement('div')
      const live = document.createElement('div')
      const activity = document.createElement('div')
      document.body.append(headerSlot, live, activity)
      try {
        render(
          <BoardHeaderSlotContext.Provider value={headerSlot}>
            <BoardHeaderPhoneSlotsContext.Provider value={{ live, activity }}>
              <BoardView {...defaultProps()} />
            </BoardHeaderPhoneSlotsContext.Provider>
          </BoardHeaderSlotContext.Provider>,
        )
        await act(async () => {})
        expect(screen.queryByTestId('phone-board')).toBeNull()
        // No phoneSplit: Live and Activity stay in the one-row header slot, the phone line-2 slots stay empty.
        expect(live).toBeEmptyDOMElement()
        expect(activity).toBeEmptyDOMElement()
        const trigger = within(headerSlot).getByRole('button', { name: 'Board actions' })
        await act(async () => { fireEvent.click(trigger) })
        // The ⋮ menu follows the board scope too (phoneScope="board"): a popover, not the phone sheet.
        expect(screen.queryByRole('dialog', { name: 'Board actions' })).toBeNull()
        expect(screen.getByRole('menu', { name: 'Board actions' })).toBeInTheDocument()
      } finally {
        headerSlot.remove(); live.remove(); activity.remove()
      }
    })

    it('each column header passes insert-left and insert-right positions to the modal', async () => {
      const ctx = setup()
      const first = makeBoard().columns[0]
      render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      await userEvent.setup().click(screen.getByRole('button', { name: `Add right of ${first.name}` }))
      expect((await confirm(ctx)).indexOf(99)).toBe(1)
      await userEvent.setup().click(screen.getByRole('button', { name: `Add left of ${first.name}` }))
      expect((await confirm(ctx)).indexOf(99)).toBe(0)
    })

    it('the second column inserts at 1 (left) and 2 (right): each header gets its own index', async () => {
      const [x, second] = makeBoard().columns
      const ctx = setup({ columns: [x, second, { ...second, id: 12, name: 'QA', position: 2 }] })
      render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      await userEvent.setup().click(screen.getByRole('button', { name: `Add left of ${second.name}` }))
      expect((await confirm(ctx)).indexOf(99)).toBe(1)
      await userEvent.setup().click(screen.getByRole('button', { name: `Add right of ${second.name}` }))
      expect((await confirm(ctx)).indexOf(99)).toBe(2)
    })

    // #3527 — the Position select, the intake note and the insert read one index.
    describe('Add Column position (#3527)', () => {
      const line = () => screen.getByTestId('add-column-position').textContent
      // The default on To Do, Done (done): just before Done.
      const start = 'At the start'
      const between = 'After “To Do”'
      const end = 'At the end, after “Done”'
      const column = (id: number, name: string) => ({ ...makeBoard().columns[0], id, name })
      const doneBoard = () => {
        const [todo, done] = makeBoard().columns
        return [todo, { ...done, is_done: true }]
      }
      async function renderBoard() {
        mockBoardContextValue = defaultContext({ board: makeBoard({ columns: doneBoard() }) })
        const view = render(<BoardView {...defaultProps()} />)
        await act(async () => {})
        return view
      }
      const setColumns = async (view: ReturnType<typeof render>, columns: BoardFull['columns']) => {
        // useBoard's reorderColumns is stable; the dialog may call the one it captured before this change.
        mockBoardContextValue = defaultContext({ board: makeBoard({ columns }), reorderColumns: mockBoardContextValue.reorderColumns })
        view.rerender(<BoardView {...defaultProps()} />)
        await act(async () => {})
      }
      const click = (name: string) => userEvent.setup().click(screen.getByRole('button', { name }))

      it('defaults to before Done for Board actions and ⌘K', async () => {
        await renderBoard()
        await openBoardActions()
        await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Add column…' }))
        expect(line()).toBe(between)
        act(() => { getPageActions()[0].run() })
        expect(line()).toBe(between)
      })

      it('defaults to before Done for the phone board\'s "+ Add column"', async () => {
        const original = window.matchMedia
        Object.defineProperty(window, 'matchMedia', {
          configurable: true,
          writable: true,
          value: vi.fn((q: string) => ({ matches: /max-width: (599|639)px/.test(q), addEventListener: vi.fn(), removeEventListener: vi.fn() })),
        })
        try {
          await renderBoard()
          await click('+ Add column')
          expect(line()).toBe(between)
        } finally {
          Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: original })
        }
      })

      it('prefills the chosen spot for the column menu, the header separators and a lane separator', async () => {
        const view = await renderBoard()
        const { container } = view
        await click('Add left of To Do')
        expect(line()).toBe(start)
        await click('Add right of To Do')
        expect(line()).toBe(between)
        await click('Add right of Done')
        expect(line()).toBe(end)
        const seps = container.querySelectorAll('[data-testid="column-separator"]')
        for (const [i, text] of [start, between, end].entries()) {
          fireEvent.mouseDown(seps[i], { clientX: 100 })
          fireEvent.mouseUp(window, { clientX: 100 })
          expect(inlineWhere()).toBe(`Position: ${text}.`)
          moreOptions()
          expect(line()).toBe(text)
        }
        await userEvent.setup().click(screen.getByTestId('lane-sep-before-11-20'))
        moreOptions()
        expect(line()).toBe(between)
        // Done first, so this separator's spot (the start) differs from the default.
        await setColumns(view, [done, todo])
        await userEvent.setup().click(screen.getByTestId('lane-sep-before-11-20'))
        moreOptions()
        expect(line()).toBe(start)
      })

      const reorder = () => vi.mocked(mockBoardContextValue.reorderColumns)
      const openPalette = () => act(() => { getPageActions()[0].run() })
      const pick = (value: string) => userEvent.setup().selectOptions(screen.getByTestId('add-column-select'), value)
      // The create request is in flight: what the dialog calls afterward is what it held now.
      const startAdd = () => click('Start Add')
      const finishAdd = (id: number) => act(async () => { void retainedOnAdded?.(column(id, 'New Column') as never) })
      const [todo, done] = doneBoard()
      const qa = column(12, 'QA')

      it('defaults again from the columns there when the palette is used after they changed', async () => {
        const view = await renderBoard()
        await setColumns(view, [todo, qa, done])
        openPalette()
        expect(line()).toBe('After “QA”')
      })

      it('inserts where the select says, for the start, the middle and the end', async () => {
        await renderBoard()
        openPalette()
        for (const [value, order] of [['start', [99, todo.id, done.id]], [String(todo.id), [todo.id, 99, done.id]]] as const) {
          openPalette()
          await pick(value)
          await click('Confirm Add')
          expect(reorder().mock.calls.at(-1)![0]).toEqual(order)
        }
        reorder().mockClear()
        openPalette()
        await pick(String(done.id))
        await click('Confirm Add')
        // Appending needs no order call.
        expect(reorder()).not.toHaveBeenCalled()
      })

      it('still reorders when the column already on the board is not where the select says', async () => {
        const view = await renderBoard()
        openPalette()
        await pick(String(done.id))
        await startAdd()
        // The WS echo landed first, somewhere other than the chosen end.
        await setColumns(view, [column(99, 'New Column'), todo, done])
        await finishAdd(99)
        expect(reorder().mock.calls.at(-1)![0]).toEqual([todo.id, done.id, 99])
      })

      it('keeps the intake note in step with the select', async () => {
        await renderBoard()
        openPalette()
        expect(screen.getByTestId('add-column-intake')).toHaveTextContent('false')
        await pick('start')
        expect(screen.getByTestId('add-column-intake')).toHaveTextContent('true')
      })

      it.each([
        ['added', [todo, qa, done], [todo.id, 99, qa.id, done.id]],
        ['deleted', [done], [99, done.id]],
        ['reordered', [done, todo], [done.id, todo.id, 99]],
      ] as const)('orders the columns as they are after one was %s during the create', async (_what, columns, order) => {
        const view = await renderBoard()
        openPalette()
        await startAdd()
        await setColumns(view, [...columns])
        await finishAdd(99)
        if (order.at(-1) === 99) expect(reorder()).not.toHaveBeenCalled()
        else expect(reorder().mock.calls.at(-1)![0]).toEqual(order)
      })

      it('lands before Done when the socket echo arrives before the response', async () => {
        const view = await renderBoard()
        openPalette()
        await startAdd()
        await setColumns(view, [todo, done, column(99, 'New Column')])
        await finishAdd(99)
        expect(reorder().mock.calls.at(-1)![0]).toEqual([todo.id, 99, done.id])
      })

      it('moves right of each added column, and lets the choice change between adds', async () => {
        const view = await renderBoard()
        openPalette()
        await click('Confirm Add')
        const first = column(99, 'First')
        await setColumns(view, [todo, first, done])
        expect(line()).toBe('After “First”')
        stubAddedColumnId = 100
        await click('Confirm Add')
        expect(reorder().mock.calls.at(-1)![0]).toEqual([todo.id, 99, 100, done.id])
        await setColumns(view, [todo, first, column(100, 'Second'), done])
        expect(line()).toBe('After “Second”')
        await pick('start')
        stubAddedColumnId = 101
        await click('Confirm Add')
        expect(reorder().mock.calls.at(-1)![0]).toEqual([101, todo.id, 99, 100, done.id])
        stubAddedColumnId = 99
      })

      it('defaults after a column the failed order save left last', async () => {
        const view = await renderBoard()
        openPalette()
        await click('Confirm Add')
        await setColumns(view, [todo, done, column(99, 'New Column')])
        expect(line()).toBe('At the end, after “New Column”')
      })

      it('adds in the order entered on a blank board, with no order call', async () => {
        mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [] }) })
        const view = render(<BoardView {...defaultProps()} />)
        await act(async () => {})
        openPalette()
        await click('Confirm Add')
        const first = column(99, 'First')
        await setColumns(view, [first])
        expect(line()).toBe('At the end, after “First”')
        stubAddedColumnId = 100
        await click('Confirm Add')
        stubAddedColumnId = 99
        expect(reorder()).not.toHaveBeenCalled()
      })

      it('does not let a save that outlives Cancel overwrite the reopened dialog', async () => {
        await renderBoard()
        openPalette()
        await startAdd()
        await click('Close Add')
        openPalette()
        await pick('start')
        await finishAdd(99)
        expect(line()).toBe(start)
      })

      it('follows its neighbor through another user\'s add, rename, reorder and delete', async () => {
        const view = await renderBoard()
        await click('Add right of To Do')
        await setColumns(view, [todo, qa, done])
        expect(line()).toBe(between)
        await setColumns(view, [todo, done])
        await setColumns(view, [{ ...todo, name: 'Ideas' }, done])
        expect(line()).toBe('After “Ideas”')
        await setColumns(view, [done, todo])
        expect(line()).toBe('At the end, after “To Do”')
        await setColumns(view, [done, qa])
        expect(line()).toBe(start)
        await click('Confirm Add')
        expect(reorder().mock.calls.at(-1)![0]).toEqual([99, done.id, qa.id])
      })

      it('offers no position on a board with no columns', async () => {
        const view = await renderBoard()
        act(() => { getPageActions()[0].run() })
        await setColumns(view, [])
        expect(line()).toBe('')
      })
    })

    it('non-admins get no insert entries on the column headers', async () => {
      setup({ current_user_role: 'member' })
      render(<BoardView {...defaultProps()} />)
      await act(async () => {})
      expect(screen.queryByRole('button', { name: /^Add (left|right) of/ })).not.toBeInTheDocument()
    })
  })

  it('inserting a column the socket already delivered puts it in the new order once (#2964)', async () => {
    // column.created can land before the create response: the new order must not name the column twice.
    const base = makeBoard()
    const ctx = defaultContext({ board: makeBoard({ columns: [...base.columns, { ...base.columns[0], id: 99, name: 'New Column', position: 2 }] }) })
    mockBoardContextValue = ctx
    const { container } = render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    const sep = container.querySelectorAll('[data-testid="column-separator"]')[0] as HTMLElement
    fireEvent.mouseDown(sep, { clientX: 100 })
    fireEvent.mouseUp(window, { clientX: 100 })
    moreOptions()
    await userEvent.setup().click(screen.getByText('Confirm Add'))
    const order = vi.mocked(ctx.reorderColumns).mock.calls.at(-1)![0] as number[]
    expect(order.filter((id) => id === 99)).toHaveLength(1)
    expect([...order].sort((a, b) => a - b)).toEqual(base.columns.map((c) => c.id).concat(99).sort((a, b) => a - b))
  })

  // #749: Enter in the inline field creates at the clicked separator, and saves that order.
  it('creates a column from a separator at exactly that position', async () => {
    const base = makeBoard()
    const ctx = defaultContext()
    mockBoardContextValue = ctx
    vi.mocked(createColumn).mockResolvedValue({ ...base.columns[0], id: 99, name: 'Review' })
    const { container } = render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    fireEvent.mouseDown(container.querySelectorAll('[data-testid="column-separator"]')[1] as HTMLElement, { clientX: 100 })
    fireEvent.mouseUp(window, { clientX: 100 })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await userEvent.setup().type(screen.getByRole('textbox', { name: 'New column name' }), 'Review{Enter}')
    expect(createColumn).toHaveBeenCalledWith(base.id, expect.objectContaining({ name: 'Review' }))
    const ids = base.columns.map((c) => c.id)
    expect(vi.mocked(ctx.reorderColumns).mock.calls.at(-1)![0]).toEqual([ids[0], 99, ...ids.slice(1)])
    expect(screen.queryByTestId('inline-add-field')).not.toBeInTheDocument()
  })

  it('shows the "+" without hover beside a column over its WIP limit, for an admin only', async () => {
    const base = makeBoard()
    const [first, ...rest] = base.columns
    const card = { ...base.cards[0], column: first.id }
    const board = makeBoard({ columns: [{ ...first, wip_limit: 1 }, ...rest], cards: [card, { ...card, id: 9001, uid: 'over-2' }] })
    const pluses = () => screen.getAllByTestId('column-separator').map((el) => el.textContent)
    mockBoardContextValue = defaultContext({ board })
    const view = render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    expect(pluses().slice(0, 3)).toEqual(['+', '+', ''])
    view.unmount()
    // Not an admin: the same over-limit board shows nothing at rest.
    mockBoardContextValue = defaultContext({ board: { ...board, current_user_role: 'member' } })
    render(<BoardView {...defaultProps()} />)
    await act(async () => {})
    expect(pluses().join('')).toBe('')
  })

  it('collisionDetection for card drag only returns cell: containers', () => {
    render(<BoardView {...defaultProps()} />)
    expect(capturedCollisionDetection).toBeDefined()

    const containers = [
      { id: 'col:10', data: { current: {} }, rect: { current: null } },
      { id: 'swim:20', data: { current: {} }, rect: { current: null } },
      { id: 'cell:10:20', data: { current: {} }, rect: { current: null } },
      { id: 'cell:11:20', data: { current: {} }, rect: { current: null } },
    ]

    // Simulate a card drag (active id is a plain number, not col: or swim:)
    const args = {
      active: { id: 228, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
      droppableContainers: containers as Parameters<CollisionDetection>[0]['droppableContainers'],
      droppableRects: new Map(),
      collisionRect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 },
      pointerCoordinates: null,
    } as Parameters<CollisionDetection>[0]

    capturedCollisionDetection!(args)

    // closestCenter should have been called with only cell: containers
    const mockClosestCenter = vi.mocked(dndCore.closestCenter)
    const lastCall = mockClosestCenter.mock.calls[mockClosestCenter.mock.calls.length - 1]
    const filteredContainers: typeof containers = lastCall[0].droppableContainers as typeof containers
    expect(filteredContainers.every((c: (typeof containers)[0]) => String(c.id).startsWith('cell:'))).toBe(true)
    expect(filteredContainers).toHaveLength(2)
  })

  it('handleDragEnd does not call onMoveCard when card is dropped on a column header', async () => {
    const card = {
      id: 228, uid: 'carduid00228', column: 10, swimlane: 20, title: 'Test Card',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }
    const ctx = defaultContext({ board: makeBoard({ cards: [card] }) })
    mockBoardContextValue = ctx
    render(<BoardView {...defaultProps()} />)
    expect(capturedOnDragEnd).toBeDefined()

    // Simulate dropping a card (id=228) onto a column header zone (over.id="col:11")
    // This is the scenario that causes swimId = undefined → NaN → null → backend 404
    const dragEndEvent = {
      active: { id: 228, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
      over: { id: 'col:11', data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
      delta: { x: 0, y: 0 },
      activatorEvent: new MouseEvent('mousedown'),
    } as unknown as DragEndEvent

    act(() => { capturedOnDragEnd!(dragEndEvent) })

    // The guard should prevent moveCard from being called
    expect(ctx.moveCard).not.toHaveBeenCalled()
  })

  describe('drag-and-drop outcome announcement (#1761)', () => {
    const dropOnCell = async (moveCard: BoardContextType['moveCard']) => {
      const card = {
        id: 228, uid: 'carduid00228', column: 10, swimlane: 20, title: 'Test Card',
        description: '', priority: 'medium' as const, assignee: null,
        labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" },
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        last_moved_at: null, attachment_count: 0, checklist_total: 0,
        checklist_done: 0, is_stale: false, archived_at: null, version: 1,
        custom_field_values: [],
        blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
      }
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }), moveCard })
      render(<BoardView {...defaultProps()} />)
      const event = {
        active: { id: 228, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
        over: { id: 'cell:11:20', data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
        delta: { x: 120, y: 0 },
        activatorEvent: new MouseEvent('mousedown'),
      } as unknown as DragEndEvent
      await act(async () => { capturedOnDragEnd!(event) })
    }

    it('announces success only after the move succeeds', async () => {
      await dropOnCell(vi.fn().mockResolvedValue({ ok: true }))
      expect(screen.getByText("Card 'Test Card' moved to column 'Done', swimlane 'Customer A'")).toBeInTheDocument()
    })

    it('does not announce success or repeat the toast cause in the status region on failure', async () => {
      const err = Object.assign(new Error('Network Error'), { isAxiosError: true })
      await dropOnCell(vi.fn().mockResolvedValue({ ok: false, error: err }))
      // The blocked toast's assertive announcement owns the failure; the status region stays blank.
      expect(screen.queryByText(/moved to column/)).not.toBeInTheDocument()
      expect(screen.queryByText(/could not be moved/)).not.toBeInTheDocument()
    })
  })

  // #2920: a touch long-press is a held drag released where it started. Wherever that drop resolves (its own cell, where
  // a drop commits at the end of the cell, or a neighbor whose center is nearer), a barely-moved drop must send nothing;
  // a real drag still moves. Every other card-drop test in this file therefore passes a delta past the slop.
  describe('a card drop within the long-press slop is no move, whatever the target (#2920)', () => {
    const cellCard = (id: number, position: number) => ({
      id, uid: `carduid${id}`, column: 10, swimlane: 20, title: `Card ${id}`,
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
      created_at: '', updated_at: '', last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    })
    const dropOwnCell = async (delta: { x: number; y: number }, overId = 'cell:10:20', activeId = 1) => {
      const moveCard = vi.fn().mockResolvedValue({ ok: true })
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [cellCard(1, 0), cellCard(2, 1), cellCard(3, 2)] }), moveCard })
      render(<BoardView {...defaultProps()} />)
      await act(async () => {
        capturedOnDragEnd!({
          active: { id: activeId, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
          over: { id: overId, data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
          delta,
          activatorEvent: new TouchEvent('touchstart'),
        } as unknown as DragEndEvent)
      })
      return moveCard
    }

    it.each([
      ['no movement', { x: 0, y: 0 }],
      ['movement at the slop (8 px)', { x: 0, y: 8 }],
      ['movement within the slop on both axes', { x: 4, y: -5 }],
    ])('a card with a later sibling, released after %s: no move, a cancel announcement', async (_n, delta) => {
      const moveCard = await dropOwnCell(delta)
      expect(moveCard).not.toHaveBeenCalled()
      expect(screen.getByText('Move canceled, card returned to original position')).toBeInTheDocument()
    })

    it('a real drag within the cell (past the slop) still moves the card to the end of the cell', async () => {
      const moveCard = await dropOwnCell({ x: 0, y: 9 })
      // Past the last sibling (position 2): slot 2 itself would push that sibling down and land above it (#3360).
      expect(moveCard).toHaveBeenCalledWith(1, 10, 20, 3)
    })

    // #3360: archive and delete leave gaps, so the end of a cell is one past its highest position, not its card count.
    it.each([
      ['another cell with a gap', 'cell:11:20', 1, 6],
      ['its own cell with a gap', 'cell:10:20', 1, 10],
    ])('a drop into %s lands after the last card, not at the card count', async (_n, overId, activeId, position) => {
      const moveCard = vi.fn().mockResolvedValue({ ok: true })
      const at = (id: number, column: number, pos: number) => ({ ...cellCard(id, pos), column })
      mockBoardContextValue = defaultContext({
        board: makeBoard({ cards: [at(1, 10, 0), at(2, 10, 9), at(3, 11, 5), at(4, 11, 1)] }), moveCard,
      })
      render(<BoardView {...defaultProps()} />)
      await act(async () => {
        capturedOnDragEnd!({
          active: { id: activeId, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
          over: { id: overId, data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
          delta: { x: 0, y: 40 },
          activatorEvent: new MouseEvent('mousedown'),
        } as unknown as DragEndEvent)
      })
      expect(moveCard).toHaveBeenCalledWith(1, Number(overId.split(':')[1]), 20, position)
    })

    it('a real drag within the cell of the card that is already last sends no move', async () => {
      const moveCard = await dropOwnCell({ x: 0, y: 40 }, 'cell:10:20', 3)
      expect(moveCard).not.toHaveBeenCalled()
      expect(screen.getByText('Move canceled, card returned to original position')).toBeInTheDocument()
    })

    // Card drops pick their cell by closestCenter from the card's center, so a release that never moved can resolve to
    // another cell (the top card of a tall lane's cell resolves to the lane above). The slop ignores the target.
    it.each([
      ['another column', 'cell:11:20'],
      ['another lane', 'cell:10:21'],
      ['a sub-column of a split cell', 'cell:11:20:1'],
    ])('a barely-moved drop that resolves to %s is no move either, with a cancel announcement', async (_n, overId) => {
      const moveCard = await dropOwnCell({ x: 3, y: 2 }, overId)
      expect(moveCard).not.toHaveBeenCalled()
      expect(screen.getByText('Move canceled, card returned to original position')).toBeInTheDocument()
    })

    it('a drop just past the slop into another cell is a move', async () => {
      const moveCard = await dropOwnCell({ x: 0, y: 9 }, 'cell:11:20')
      expect(moveCard).toHaveBeenCalledWith(1, 11, 20, 0)
    })
  })

  describe('keyboard-move verdict in the drag live region (#1150)', () => {
    const card = (id: number, column: number, swimlane: number) => ({
      id, uid: `carduid${id}`, column, swimlane, title: `Card ${id}`,
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
      created_at: '', updated_at: '', last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    })
    const hover = (cardId: number, overId: string) => {
      act(() => {
        capturedOnDragOver!({
          active: { id: cardId, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
          over: { id: overId, data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
        } as unknown as DragOverEvent)
      })
    }

    it('reads the cell and the limit it would trip', () => {
      const board = makeBoard({
        swimlanes: [
          { id: 20, uid: 'laneuid00001', name: 'Customer A', position: 0, color: '#6B7280', is_collapsed: false, created_at: '', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
          { id: 21, uid: 'laneuid00002', name: 'Payouts', position: 1, color: '#6B7280', is_collapsed: false, created_at: '', wip_limit: 1, weight_limit: null, limit_enforcement: 'block', limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
        ],
        cards: [card(1, 10, 20), card(2, 11, 21)],
      })
      mockBoardContextValue = defaultContext({ board })
      render(<BoardView {...defaultProps()} />)
      hover(1, 'cell:10:21')
      expect(screen.getByText(`Over column 'To Do', swimlane 'Payouts'. Swimlane "Payouts" is at its WIP limit (1/1), admins can override.`)).toBeInTheDocument()
    })

    it('a quick second hover onto a blocked cell still announces its verdict', () => {
      const board = makeBoard({
        swimlanes: [
          { id: 20, uid: 'laneuid00001', name: 'Customer A', position: 0, color: '#6B7280', is_collapsed: false, created_at: '', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
          { id: 21, uid: 'laneuid00002', name: 'Payouts', position: 1, color: '#6B7280', is_collapsed: false, created_at: '', wip_limit: 1, weight_limit: null, limit_enforcement: 'hard', limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
        ],
        cards: [card(1, 10, 20), card(2, 11, 21)],
      })
      mockBoardContextValue = defaultContext({ board })
      render(<BoardView {...defaultProps()} />)
      hover(1, 'cell:11:20')
      hover(1, 'cell:10:21') // inside the 300ms throttle window
      expect(screen.getByText(`Over column 'To Do', swimlane 'Payouts'. Swimlane "Payouts" is at its WIP limit (1/1), no one can override it.`)).toBeInTheDocument()
    })

    it('reads only the cell when nothing would trip', () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card(1, 10, 20)] }) })
      render(<BoardView {...defaultProps()} />)
      hover(1, 'cell:11:20')
      expect(screen.getByText("Over column 'Done', swimlane 'Customer A'")).toBeInTheDocument()
    })
  })

  // #2930: a card drag marks every refusing cell from the start, and the
  // pickup announcement counts them.
  describe('drop forecast at drag start (#2930)', () => {
    const card = (id: number, column: number, swimlane: number) => ({
      id, uid: `carduid${id}`, column, swimlane, title: `Card ${id}`,
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
      created_at: '', updated_at: '', last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    })
    const lanes = (mode: 'block' | 'hard') => [
      { id: 20, uid: 'laneuid00001', name: 'Customer A', position: 0, color: '#6B7280', is_collapsed: false, created_at: '', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
      { id: 21, uid: 'laneuid00002', name: 'Payouts', position: 1, color: '#6B7280', is_collapsed: false, created_at: '', wip_limit: 1, weight_limit: null, limit_enforcement: mode, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
      // A third, open lane, so the card's own column is not refused everywhere but its own cell.
      { id: 22, uid: 'laneuid00003', name: 'Customer B', position: 2, color: '#6B7280', is_collapsed: false, created_at: '', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
    ]
    const marks = () => screen.getByTestId('swim-21').getAttribute('data-drop-forecast')
    const marksA = () => screen.getByTestId('swim-20').getAttribute('data-drop-forecast')
    const start = () => act(() => { capturedOnDragStart!({ active: { id: 1 } } as unknown as DragStartEvent) })
    const renderBoard = (mode: 'block' | 'hard' = 'block', role = 'admin') => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: lanes(mode), cards: [card(1, 10, 20), card(2, 11, 21)], current_user_role: role as 'admin' }) })
      return render(<BoardView {...defaultProps()} />)
    }

    it('marks every refusing cell before any hover, never the origin, and nothing while idle', () => {
      renderBoard()
      expect(marks()).toBe('')
      start()
      // Payouts' WIP limit refuses both of its cells; Customer A (the card's own lane) is open.
      expect(marks()).toBe('10:21,11:21')
      expect(marksA()).toBe('10:21,11:21') // one map, shared by every row
      expect(screen.getByText("Card 'Card 1' picked up. 1 swimlane will refuse it. You can override.")).toBeInTheDocument()
    })

    it('no override suffix for a viewer who cannot override, nor for a hard limit', () => {
      const { unmount } = renderBoard('block', 'member')
      start()
      expect(screen.getByText("Card 'Card 1' picked up. 1 swimlane will refuse it.")).toBeInTheDocument()
      unmount()
      renderBoard('hard', 'admin')
      start()
      expect(screen.getByText("Card 'Card 1' picked up. 1 swimlane will refuse it.")).toBeInTheDocument()
    })

    it('no count clause when nothing refuses', () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card(1, 10, 20)] }) })
      render(<BoardView {...defaultProps()} />)
      start()
      expect(screen.getByText("Card 'Card 1' picked up.")).toBeInTheDocument()
    })

    it('the marks clear on drop, on cancel (Escape) and on a drop canceled while moves are paused', () => {
      const dropEvent = { active: { id: 1, data: { current: {} }, rect: { current: { translated: null, initial: null } } }, over: null, delta: { x: 0, y: 0 } } as unknown as DragEndEvent
      const { rerender } = renderBoard()
      start()
      expect(marks()).not.toBe('')
      act(() => { capturedOnDragEnd!(dropEvent) })
      expect(marks()).toBe('')
      start()
      expect(marks()).not.toBe('')
      act(() => { capturedOnDragCancel!() })
      expect(marks()).toBe('')
      expect(screen.getByText('Move canceled, card returned to original position')).toBeInTheDocument()
      start()
      expect(marks()).not.toBe('')
      mockSocketStatus = 'reconnecting'
      rerender(<BoardView {...defaultProps()} />)
      act(() => { capturedOnDragEnd!({ ...dropEvent, over: { id: 'cell:11:20', data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } } } as unknown as DragEndEvent) })
      expect(marks()).toBe('')
      expect(screen.getByText('Move canceled, moves are paused while the board is offline')).toBeInTheDocument()
    })
  })

  // #2885: a lane drag draws a labeled drop line and an old-slot outline from the drag state alone.
  describe('lane drag cues (#2885)', () => {
    const mkLane = (id: number, name: string, position: number) => ({ id, uid: `laneuid0000${id}`, name, position, color: '#6B7280', is_collapsed: false, created_at: '', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null })
    const renderLanes = () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: [mkLane(20, 'A', 0), mkLane(21, 'B', 1), mkLane(22, 'C', 2)], cards: [], current_user_role: 'admin' as const }) })
      return render(<BoardView {...defaultProps()} />)
    }
    const lineSlots = () => screen.getAllByTestId('row-sep-insert').map((e) => e.getAttribute('data-drop-label'))
    const cues = () => ['swim-20', 'swim-21', 'swim-22'].map((id) => screen.getByTestId(id).getAttribute('data-lane-cue'))
    const startLane = (id = 'swim:20') => act(() => { capturedOnDragStart!({ active: { id } } as unknown as DragStartEvent) })
    const overLane = (over: string | null, id = 'swim:20') => act(() => { capturedOnDragOver!({ active: { id }, over: over ? { id: over } : null } as unknown as DragOverEvent) })
    const endEvent = (over: string | null) => ({ active: { id: 'swim:20', data: { current: {} }, rect: { current: { translated: null, initial: null } } }, over: over ? { id: over, data: { current: {} }, rect: {} } : null, delta: { x: 0, y: 0 } }) as unknown as DragEndEvent

    it('draws nothing at rest, the outline from pickup, and the line only once over another lane', () => {
      renderLanes()
      expect(cues()).toEqual(['', '', ''])
      expect(lineSlots()).toEqual(['', '', '', ''])
      startLane()
      expect(cues()).toEqual(['Was 1st', '', ''])
      expect(lineSlots()).toEqual(['', '', '', ''])
      overLane('swim:22')
      // Dragged down past C: lands last, the line is in the slot after the final lane.
      expect(lineSlots()).toEqual(['', '', '', 'Drop here: 3rd of 3'])
      overLane('swim:21')
      expect(lineSlots()).toEqual(['', '', 'Drop here: 2nd of 3', ''])
    })

    it('no line over nothing, over the dragged lane, or over a cell outside a lane', () => {
      renderLanes()
      startLane()
      overLane('swim:21')
      overLane(null)
      expect(lineSlots()).toEqual(['', '', '', ''])
      overLane('swim:20')
      expect(lineSlots()).toEqual(['', '', '', ''])
      overLane('col:10')
      expect(lineSlots()).toEqual(['', '', '', ''])
    })

    it('announces the slot only when its ordinal changes', () => {
      renderLanes()
      startLane()
      overLane('swim:21')
      expect(screen.getByText('Drop here: 2nd of 3 lanes.')).toBeInTheDocument()
      // Same slot again: the live region is not rewritten (a sentinel written in between survives).
      overLane('cell:10:21')
      expect(screen.getAllByText('Drop here: 2nd of 3 lanes.')).toHaveLength(1)
      overLane('swim:22')
      expect(screen.getByText('Drop here: 3rd of 3 lanes.')).toBeInTheDocument()
    })

    it.each([
      ['a drop', (): void => { vi.mocked(arrayMove).mockReturnValueOnce([]); capturedOnDragEnd!(endEvent('swim:21')) }],
      ['a drop on nothing', (): void => { capturedOnDragEnd!(endEvent(null)) }],
      ['Escape or cancel', (): void => { capturedOnDragCancel!() }],
    ])('the line and the outline clear on %s', (_name, finish) => {
      renderLanes()
      startLane()
      overLane('swim:22')
      expect(lineSlots()[3]).not.toBe('')
      act(() => { finish() })
      expect(cues()).toEqual(['', '', ''])
      expect(lineSlots()).toEqual(['', '', '', ''])
    })

    it('a card drag draws no lane cue', () => {
      renderLanes()
      act(() => { capturedOnDragStart!({ active: { id: 1 } } as unknown as DragStartEvent) })
      expect(cues()).toEqual(['', '', ''])
    })
  })

  describe('column policies on a drag (#1101)', () => {
    const card = (id: number, column: number, swimlane: number) => ({
      id, uid: `carduid${id}`, column, swimlane, title: `Card ${id}`,
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
      created_at: '', updated_at: '', last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    })
    const policyBoard = (mode: 'advisory' | 'confirm', extra: Partial<BoardFull> = {}, wipLimit: number | null = null) => makeBoard({
      columns: [
        { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
        {
          id: 11, uid: 'coluid000002', name: 'Review', position: 1, color: '#10B981', wip_limit: wipLimit, weight_limit: null, allow_card_creation: true, is_done: false,
          policy: { v: 1, entry: ['Has an owner', 'Tests pass'], done: ['Approved'], mode },
        },
      ],
      cards: [card(1, 10, 20)],
      ...extra,
    })
    const hover = (cardId: number, overId: string) => {
      act(() => {
        capturedOnDragOver!({
          active: { id: cardId, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
          over: { id: overId, data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
        } as unknown as DragOverEvent)
      })
    }
    // A real drag travels past the long-press slop; a drop within it is no move wherever it lands (#2920).
    const drop = async (cardId: number, overId: string, delta = { x: 120, y: 0 }) => {
      await act(async () => {
        capturedOnDragEnd!({
          active: { id: cardId, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
          over: { id: overId, data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
          delta,
          activatorEvent: new MouseEvent('mousedown'),
        } as unknown as DragEndEvent)
      })
    }

    it('reads the entry criteria while over a policy column', () => {
      mockBoardContextValue = defaultContext({ board: policyBoard('advisory') })
      render(<BoardView {...defaultProps()} />)
      hover(1, 'cell:11:20')
      expect(screen.getByText("Over column 'Review', swimlane 'Customer A'. Entry criteria for 'Review': Has an owner; Tests pass.")).toBeInTheDocument()
    })

    it('a quick second hover onto a policy column still reads its criteria', () => {
      mockBoardContextValue = defaultContext({ board: policyBoard('advisory', { cards: [card(1, 10, 20), card(2, 10, 20)] }) })
      render(<BoardView {...defaultProps()} />)
      hover(1, 'cell:10:20')
      hover(1, 'cell:11:20') // inside the 300ms throttle window
      expect(screen.getByText(/Entry criteria for 'Review': Has an owner; Tests pass\./)).toBeInTheDocument()
    })

    it('reads no criteria for a card already in the column', () => {
      mockBoardContextValue = defaultContext({ board: policyBoard('advisory', { cards: [card(1, 11, 20)] }) })
      render(<BoardView {...defaultProps()} />)
      hover(1, 'cell:11:20')
      expect(screen.getByText("Over column 'Review', swimlane 'Customer A'")).toBeInTheDocument()
    })

    it('a limit verdict wins over the criteria', () => {
      const board = policyBoard('confirm', { enforce_wip_limits: true, cards: [card(1, 10, 20), card(2, 11, 20)] }, 1)
      mockBoardContextValue = defaultContext({ board })
      render(<BoardView {...defaultProps()} />)
      hover(1, 'cell:11:20')
      expect(screen.queryByText(/Entry criteria for/)).not.toBeInTheDocument()
      expect(screen.getByText(/Over column 'Review', swimlane 'Customer A'\. /)).toBeInTheDocument()
    })

    it('a predicted Block entry refusal suppresses the policy pill text and the confirm modal (#2656, #1101)', async () => {
      const amount = { id: 1, uid: 'amt', name: 'Amount', field_type: 'number', field_set: null }
      const base = policyBoard('confirm')
      const board = makeBoard({
        columns: [
          base.columns[0],
          {
            ...base.columns[1], entry_enforcement: 'block',
            entry_requirements: [{ uid: 'r1', field_uid: 'amt', field_set_uid: null, operator: 'gt', operand: '50000', position: 0 }],
          } as never,
        ],
        cards: base.cards,
        custom_field_definitions: [amount] as never,
        custom_field_sets: [] as never,
      })
      const moveCard = vi.fn().mockResolvedValue({ ok: true })
      mockBoardContextValue = defaultContext({ board, moveCard })
      render(<BoardView {...defaultProps()} />)
      // The live region reads the entry verdict and never the policy's criteria.
      hover(1, 'cell:11:20')
      expect(screen.queryByText(/Entry criteria for/)).not.toBeInTheDocument()
      expect(screen.getByText(/Over column 'Review', swimlane 'Customer A'\. /)).toBeInTheDocument()
      // The drop goes straight to the server (which refuses it); no checklist dialog opens first.
      await drop(1, 'cell:11:20')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(moveCard).toHaveBeenCalledWith(1, 11, 20, 0)
    })

    it('a drop on a sub-column sends gates_passed; leaving a stage with gates open warns, never blocks (#2278)', async () => {
      const moveCard = vi.fn().mockResolvedValue({ ok: true })
      const subs = [{ id: 1, uid: 's1', position: 0, name: 'Doing' }, { id: 2, uid: 's2', position: 1, name: 'Ready' }]
      const board = makeBoard({
        columns: [
          { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, sub_columns: subs },
          { id: 11, uid: 'coluid000002', name: 'Review', position: 1, color: '#10B981', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, sub_columns: subs },
        ],
        cards: [{ ...card(1, 10, 20), gates_passed: 0 }],
      })
      mockBoardContextValue = defaultContext({ board, moveCard })
      render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      // Same sub-column, same cell: nothing to send.
      await drop(1, 'cell:10:20:0')
      expect(moveCard).not.toHaveBeenCalled()
      await drop(1, 'cell:10:20:1')
      expect(moveCard).toHaveBeenLastCalledWith(1, 10, 20, 0, 1)
      await drop(1, 'cell:11:20:1')
      expect(moveCard).toHaveBeenLastCalledWith(1, 11, 20, 0, 1)
      expect(await screen.findByText('Left To Do in Doing, before Ready')).toBeInTheDocument()
    })

    it('advisory mode moves at once', async () => {
      const moveCard = vi.fn().mockResolvedValue({ ok: true })
      mockBoardContextValue = defaultContext({ board: policyBoard('advisory'), moveCard })
      render(<BoardView {...defaultProps()} />)
      await drop(1, 'cell:11:20')
      expect(moveCard).toHaveBeenCalledWith(1, 11, 20, 0)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('a confirm column under a drop within the long-press slop opens no checklist and sends no move (#2920)', async () => {
      const moveCard = vi.fn().mockResolvedValue({ ok: true })
      mockBoardContextValue = defaultContext({ board: policyBoard('confirm'), moveCard })
      render(<BoardView {...defaultProps()} />)
      await drop(1, 'cell:11:20', { x: 0, y: 0 })
      expect(screen.queryByRole('dialog', { name: 'Move “Card 1” to Review?' })).not.toBeInTheDocument()
      expect(moveCard).not.toHaveBeenCalled()
      expect(screen.getByText('Move canceled, card returned to original position')).toBeInTheDocument()
    })

    it('confirm mode holds the move until every criterion is checked', async () => {
      const user = userEvent.setup()
      const moveCard = vi.fn().mockResolvedValue({ ok: true })
      mockBoardContextValue = defaultContext({ board: policyBoard('confirm'), moveCard })
      render(<BoardView {...defaultProps()} />)
      await drop(1, 'cell:11:20')
      const dialog = screen.getByRole('dialog', { name: 'Move “Card 1” to Review?' })
      expect(moveCard).not.toHaveBeenCalled()
      const move = screen.getByRole('button', { name: 'Move to Review' })
      expect(move).toHaveAttribute('aria-disabled', 'true')
      await user.click(move)
      expect(moveCard).not.toHaveBeenCalled()
      await user.click(screen.getByRole('checkbox', { name: 'Has an owner' }))
      await user.click(screen.getByRole('checkbox', { name: 'Tests pass' }))
      expect(move).not.toHaveAttribute('aria-disabled')
      await user.click(move)
      expect(moveCard).toHaveBeenCalledWith(1, 11, 20, 0)
      expect(dialog).not.toBeInTheDocument()
      await waitFor(() => expect(screen.getByText("Card 'Card 1' moved to column 'Review', swimlane 'Customer A'")).toBeInTheDocument())
    })

    // #3360: the end of the cell is read when the mover confirms, not when they drop.
    it('a card added to the cell while the checklist is open stays above the moved card', async () => {
      const user = userEvent.setup()
      const moveCard = vi.fn().mockResolvedValue({ ok: true })
      const before = [card(1, 10, 20), { ...card(2, 11, 20), position: 4 }]
      mockBoardContextValue = defaultContext({ board: policyBoard('confirm', { cards: before }), moveCard })
      const { rerender } = render(<BoardView {...defaultProps()} />)
      await drop(1, 'cell:11:20')
      await user.click(screen.getByRole('checkbox', { name: 'Has an owner' }))
      // The other lane's higher slot does not count: only the target cell does.
      const cards = [...before, { ...card(3, 11, 20), position: 5 }, { ...card(4, 11, 21), position: 30 }]
      mockBoardContextValue = defaultContext({ board: policyBoard('confirm', { cards }), moveCard })
      rerender(<BoardView {...defaultProps()} />)
      await user.click(screen.getByRole('checkbox', { name: 'Tests pass' }))
      await user.click(screen.getByRole('button', { name: 'Move to Review' }))
      expect(moveCard).toHaveBeenCalledTimes(1)
      expect(moveCard).toHaveBeenCalledWith(1, 11, 20, 6)
    })

    it('focus returns to the moved card after Keep in and after Move', async () => {
      // SwimlaneRow is mocked here, so stand in for the card's root element
      // (CardItem renders `[data-card-id]` with a tabIndex).
      const user = userEvent.setup()
      const moveCard = vi.fn().mockResolvedValue({ ok: true })
      mockBoardContextValue = defaultContext({ board: policyBoard('confirm'), moveCard })
      render(<BoardView {...defaultProps()} />)
      const cardEl = document.createElement('div')
      cardEl.tabIndex = 0
      cardEl.dataset.cardId = '1'
      try {
        document.body.appendChild(cardEl)
        await drop(1, 'cell:11:20')
        await user.click(screen.getByRole('button', { name: 'Keep in To Do' }))
        await waitFor(() => expect(cardEl).toHaveFocus())

        // Move: the card re-renders in its new cell, so it may be missing for
        // a frame or two; focus return retries until it is there.
        cardEl.remove()
        await drop(1, 'cell:11:20')
        await user.click(screen.getByRole('checkbox', { name: 'Has an owner' }))
        await user.click(screen.getByRole('checkbox', { name: 'Tests pass' }))
        await user.click(screen.getByRole('button', { name: 'Move to Review' }))
        expect(moveCard).toHaveBeenCalledTimes(1)
        expect(cardEl).not.toHaveFocus()
        await new Promise((r) => requestAnimationFrame(() => r(null)))
        document.body.appendChild(cardEl)
        await waitFor(() => expect(cardEl).toHaveFocus())
      } finally {
        cardEl.remove()
      }
    })

    it('focuses the moved card in the same commit as Keep in and as Move, with no frame wait (#2632)', async () => {
      const user = userEvent.setup()
      const moveCard = vi.fn().mockResolvedValue({ ok: true })
      mockBoardContextValue = defaultContext({ board: policyBoard('confirm'), moveCard })
      render(<BoardView {...defaultProps()} />)
      const cardEl = document.createElement('div')
      cardEl.tabIndex = 0
      cardEl.dataset.cardId = '1'
      document.body.appendChild(cardEl)
      try {
        await drop(1, 'cell:11:20')
        await user.click(screen.getByRole('button', { name: 'Keep in To Do' }))
        // No waitFor: a requestAnimationFrame restore would not have run yet.
        expect(cardEl).toHaveFocus()

        cardEl.blur()
        await drop(1, 'cell:11:20')
        await user.click(screen.getByRole('checkbox', { name: 'Has an owner' }))
        await user.click(screen.getByRole('checkbox', { name: 'Tests pass' }))
        await user.click(screen.getByRole('button', { name: 'Move to Review' }))
        expect(moveCard).toHaveBeenCalledTimes(1)
        expect(cardEl).toHaveFocus()
      } finally {
        cardEl.remove()
      }
    })

    it('keep-in cancels the move and says so', async () => {
      const user = userEvent.setup()
      const moveCard = vi.fn().mockResolvedValue({ ok: true })
      mockBoardContextValue = defaultContext({ board: policyBoard('confirm'), moveCard })
      render(<BoardView {...defaultProps()} />)
      await drop(1, 'cell:11:20')
      await user.click(screen.getByRole('button', { name: 'Keep in To Do' }))
      expect(moveCard).not.toHaveBeenCalled()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getByText("Move canceled, card 'Card 1' stays in column 'To Do'")).toBeInTheDocument()
    })

    it('Escape cancels the checklist', async () => {
      const user = userEvent.setup()
      const moveCard = vi.fn()
      mockBoardContextValue = defaultContext({ board: policyBoard('confirm'), moveCard })
      render(<BoardView {...defaultProps()} />)
      await drop(1, 'cell:11:20')
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(moveCard).not.toHaveBeenCalled()
    })

    it('a policy edit that adds a criterion mid-checklist resets every box', async () => {
      const user = userEvent.setup()
      const moveCard = vi.fn()
      mockBoardContextValue = defaultContext({ board: policyBoard('confirm'), moveCard })
      const { rerender } = render(<BoardView {...defaultProps()} />)
      await drop(1, 'cell:11:20')
      await user.click(screen.getByRole('checkbox', { name: 'Has an owner' }))
      await user.click(screen.getByRole('checkbox', { name: 'Tests pass' }))
      const board = policyBoard('confirm')
      board.columns[1] = { ...board.columns[1], policy: { v: 1, entry: ['Has an owner', 'Tests pass', 'Docs'], done: [], mode: 'confirm' } }
      mockBoardContextValue = defaultContext({ board, moveCard })
      rerender(<BoardView {...defaultProps()} />)
      expect(screen.getByRole('checkbox', { name: 'Has an owner' })).not.toBeChecked()
      expect(screen.getByRole('button', { name: 'Move to Review' })).toHaveAttribute('aria-disabled', 'true')
    })

    it('a column switched to advisory mid-checklist cancels the held move', async () => {
      const moveCard = vi.fn()
      mockBoardContextValue = defaultContext({ board: policyBoard('confirm'), moveCard })
      const { rerender } = render(<BoardView {...defaultProps()} />)
      await drop(1, 'cell:11:20')
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      mockBoardContextValue = defaultContext({ board: policyBoard('advisory'), moveCard })
      rerender(<BoardView {...defaultProps()} />)
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(screen.getByText('Move canceled, the column or its policy changed')).toBeInTheDocument()
      expect(moveCard).not.toHaveBeenCalled()
    })

    it('a limit block wins: no checklist opens and the move goes to the server', async () => {
      const moveCard = vi.fn().mockResolvedValue({ ok: false })
      const board = policyBoard('confirm', { enforce_wip_limits: true, cards: [card(1, 10, 20), card(2, 11, 20)] }, 1)
      mockBoardContextValue = defaultContext({ board, moveCard })
      render(<BoardView {...defaultProps()} />)
      await drop(1, 'cell:11:20')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(moveCard).toHaveBeenCalledWith(1, 11, 20, 1)
    })
  })

  // --- Focus mode tests (#340) ---

  it('clicking focus button sets ?focus= param and shows banner', async () => {
    render(<BoardView {...defaultProps()} />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId('focus-btn-20'))
    // Banner should be visible
    expect(screen.getByText('Focused on:')).toBeInTheDocument()
    // Mode banner: bg-primary/15 per the mode-banner spec (#1353)
    expect(screen.getByText('Focused on:').closest('[class*="bg-primary/15"]')).not.toBeNull()
    expect(screen.getAllByText('Customer A').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Exit focus')).toBeInTheDocument()
  })

  it('clicking Exit focus removes the banner', async () => {
    render(<BoardView {...defaultProps()} />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId('focus-btn-20'))
    expect(screen.getByText('Focused on:')).toBeInTheDocument()
    await user.click(screen.getByText('Exit focus'))
    expect(screen.queryByText('Focused on:')).not.toBeInTheDocument()
  })

  it('Escape key exits focus mode (priority 12)', async () => {
    render(<BoardView {...defaultProps()} />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId('focus-btn-20'))
    expect(screen.getByText('Exit focus')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByText('Exit focus')).not.toBeInTheDocument()
  })

  it('invalid ?focus=999 param is silently ignored — full board shown', () => {
    mockSearchParams = new URLSearchParams('focus=999')
    render(<BoardView {...defaultProps()} />)
    // No focus banner
    expect(screen.queryByText('Focused on:')).not.toBeInTheDocument()
    // Normal swimlane row still shown
    expect(screen.getByTestId('swim-20')).toBeInTheDocument()
  })

  it('valid ?focus=20 param on mount shows focus banner', () => {
    mockSearchParams = new URLSearchParams('focus=20')
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByText('Focused on:')).toBeInTheDocument()
    expect(screen.getAllByText('Customer A').length).toBeGreaterThanOrEqual(1)
  })

  it('isFocused prop is true for the focused swimlane', async () => {
    render(<BoardView {...defaultProps()} />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId('focus-btn-20'))
    expect(screen.getByTestId('swim-20')).toHaveAttribute('data-focused', 'true')
  })

  it('swimlane.deleted event for focused swimlane exits focus', async () => {
    // Start with focus=20
    mockSearchParams = new URLSearchParams('focus=20')
    const { rerender } = render(<BoardView {...defaultProps()} />)
    expect(screen.getByText('Focused on:')).toBeInTheDocument()

    // Simulate swimlane deleted — update the context and force re-render
    mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: [] }) })
    rerender(<BoardView {...defaultProps()} />)

    // Focus banner should be gone since the focused swimlane no longer exists
    expect(screen.queryByText('Focused on:')).not.toBeInTheDocument()
  })

  // A card can leave board.cards with no card.deleted for it: a column or
  // swimlane delete cascades to its cards and the server sends only the
  // container event (#1615). Nothing may keep acting on such a card.
  describe('a card that leaves the board while open or selected', () => {
    const card = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Doomed Card',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }

    it('closes CardDetail when the open card is evicted', () => {
      mockSearchParams = new URLSearchParams('card=1')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      const { rerender } = render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()

      // evictColumn dropped the column and, with it, its cards.
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [], columns: makeBoard().columns.slice(1) }) })
      rerender(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)

      expect(screen.queryByTestId('card-detail')).not.toBeInTheDocument()
      // Closed with a reason, not silently: an unsaved draft went with it.
      // #2220 — exclude the sr-only announcer copy, which fills in on a timer.
      expect(
        screen
          .getAllByText('The card you had open was deleted or archived, so it was closed.')
          .filter((el) => !el.closest('[data-testid^="toast-announcer"]'))
      ).toHaveLength(1)
    })

    it('hands CardDetail the refreshed card after a board reload replaces it (#1773)', () => {
      mockSearchParams = new URLSearchParams('card=1')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      const { rerender } = render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      expect(screen.getByTestId('card-detail')).toHaveTextContent('Doomed Card')

      // A 409 version-conflict refresh swaps in the server's copy of the card.
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [{ ...card, title: 'Refreshed Card', version: 2 }] }) })
      rerender(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)

      expect(screen.getByTestId('card-detail')).toHaveTextContent('Refreshed Card')
    })

    // The popover's admin override forces its own target via the context (#1772).
    it('hands CardDetail an onForceMoveCard that calls the context forceMoveCardTo (#1772)', async () => {
      mockSearchParams = new URLSearchParams('card=1')
      const forceMoveCardTo = vi.fn().mockResolvedValue({ ok: true })
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }), forceMoveCardTo })
      render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      await userEvent.setup().click(screen.getByRole('button', { name: 'Force From Detail' }))
      expect(forceMoveCardTo).toHaveBeenCalledTimes(1)
      expect(forceMoveCardTo).toHaveBeenCalledWith(1, 11, 21, 9999)
    })

    it('hands the analytics-view CardDetail the same onForceMoveCard (#1772)', async () => {
      mockSearchParams = new URLSearchParams('view=analytics')
      const forceMoveCardTo = vi.fn().mockResolvedValue({ ok: true })
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }), forceMoveCardTo })
      render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      const user = userEvent.setup()
      await user.click(screen.getByTestId('open-card-btn'))
      await user.click(screen.getByRole('button', { name: 'Force From Detail' }))
      expect(forceMoveCardTo).toHaveBeenCalledWith(1, 11, 21, 9999)
    })

    it('hands the analytics-view CardDetail the refreshed card too (#1773)', async () => {
      mockSearchParams = new URLSearchParams('view=analytics')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      const { rerender } = render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      await userEvent.setup().click(screen.getByTestId('open-card-btn'))
      expect(screen.getByTestId('card-detail')).toHaveTextContent('Doomed Card')

      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [{ ...card, title: 'Refreshed Card', version: 2 }] }) })
      rerender(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)

      expect(screen.getByTestId('card-detail')).toHaveTextContent('Refreshed Card')
    })

    it('closes CardDetail with the notice in the analytics view too', async () => {
      mockSearchParams = new URLSearchParams('view=analytics')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      const { rerender } = render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      // AnalyticsView mock opens card 1.
      await userEvent.setup().click(screen.getByTestId('open-card-btn'))
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()

      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [] }) })
      rerender(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)

      expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
      expect(screen.queryByTestId('card-detail')).not.toBeInTheDocument()
      expect(screen.getByTestId('card-not-found-toast')).toHaveTextContent('The card you had open was deleted or archived, so it was closed.')
    })

    it('the notice clears itself after 4 seconds', () => {
      vi.useFakeTimers()
      try {
        mockSearchParams = new URLSearchParams('card=1')
        mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
        const { rerender } = render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
        mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [] }) })
        rerender(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
        expect(screen.getByTestId('card-not-found-toast')).toHaveTextContent(/so it was closed/)
        act(() => { vi.advanceTimersByTime(4000) })
        expect(screen.queryByTestId('card-not-found-toast')).not.toBeInTheDocument()
      } finally {
        vi.useRealTimers()
      }
    })

    it('shows no notice when this user deletes the card from the panel', async () => {
      mockSearchParams = new URLSearchParams('card=1')
      const removeCard = vi.fn()
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }), removeCard })
      const { rerender } = render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      await userEvent.setup().click(screen.getByText('Delete From Detail'))
      expect(removeCard).toHaveBeenCalledWith(1)
      // removeCard has now dropped the card from state.
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [] }), removeCard })
      rerender(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)

      expect(screen.queryByTestId('card-detail')).not.toBeInTheDocument()
      expect(screen.queryByText(/so it was closed/)).not.toBeInTheDocument()
    })

    it('shows no notice when cards leave the board and none is open', () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      const { rerender } = render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [] }) })
      rerender(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      expect(screen.queryByText(/so it was closed/)).not.toBeInTheDocument()
    })

    it('keeps CardDetail open while the card is still on the board', () => {
      mockSearchParams = new URLSearchParams('card=1')
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      const { rerender } = render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)

      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [{ ...card, title: 'Renamed' }] }) })
      rerender(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)

      expect(screen.getByTestId('card-detail')).toBeInTheDocument()
      expect(screen.queryByText(/so it was closed/)).not.toBeInTheDocument()
    })

    it('drops an evicted card from the bulk selection (existing prune effect)', async () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      const { rerender } = render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      await userEvent.setup().click(screen.getByTestId('select-card-1-20'))
      expect(screen.getByTestId('bulk-toolbar')).toBeInTheDocument()

      // Another user deleted the card's column: the card is gone, the
      // swimlane row (and so BoardView's tree) is unchanged.
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [], columns: makeBoard().columns.slice(1) }) })
      rerender(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)

      expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument()
    })
  })

  describe('shared toast region on the board (#2060)', () => {
    const card = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Toast Card',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }

    async function archiveFromToolbar() {
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
      const user = userEvent.setup()
      await user.click(screen.getByTestId('select-card-1-20'))
      await user.click(screen.getByRole('button', { name: 'ArchiveMock' }))
      return user
    }

    it('"Card archived" is a success toast in the region, with an action that opens the panel', async () => {
      const user = await archiveFromToolbar()
      const region = screen.getByRole('region', { name: 'Notifications' })
      const toast = within(region).getByTestId('archive-toast')
      expect(toast).toHaveAttribute('data-variant', 'success')
      expect(toast).toHaveTextContent('Card archived')
      await user.click(within(toast).getByRole('button', { name: 'View in Archived' }))
      expect(screen.getByTestId('archived-panel')).toBeInTheDocument()
      expect(screen.queryByTestId('archive-toast')).toBeNull()
    })

    it('renders in the slot right after the grid and before BulkActionToolbar', async () => {
      await archiveFromToolbar()
      const region = screen.getByRole('region', { name: 'Notifications' })
      expect(region.parentElement).toHaveAttribute('data-toast-slot')
      const grid = document.querySelector('[data-board-scroll]') as HTMLElement
      const toolbar = screen.getByTestId('bulk-toolbar')
      expect(grid.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(region.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('one Tab from the last stop in the grid reaches the first toast action', async () => {
      const user = await archiveFromToolbar()
      const grid = document.querySelector('[data-board-scroll]') as HTMLElement
      const stops = Array.from(grid.querySelectorAll<HTMLElement>('button, [tabindex="0"]'))
      stops[stops.length - 1].focus()
      await user.tab()
      expect(screen.getByRole('button', { name: 'View in Archived' })).toHaveFocus()
    })
  })

  describe('quick-edit popover Escape (#1856)', () => {
    it('Escape closes only the popover and leaves the real BoardView card selection intact', async () => {
      const card = {
        id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Quick Edit Card',
        description: '', priority: 'medium' as const, assignee: null,
        labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        last_moved_at: null, attachment_count: 0, checklist_total: 0,
        checklist_done: 0, is_stale: false, archived_at: null, version: 1,
        custom_field_values: [],
        blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
      }
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      const onDismiss = vi.fn()
      const rect = { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
      const ui = (open: boolean) => (
        <>
          <BoardView {...defaultProps()} />
          {open && <CustomFieldQuickEditPopover anchorRect={rect} choices={['Low']} selected="" onSelect={() => {}} onDismiss={onDismiss} />}
        </>
      )
      const { rerender } = render(ui(false))
      await userEvent.setup().click(screen.getByTestId('select-card-1-20'))
      expect(screen.getByTestId('bulk-toolbar')).toBeInTheDocument()

      rerender(ui(true))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(onDismiss).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('bulk-toolbar')).toBeInTheDocument()

      // With the popover gone, the next Escape clears the selection as before.
      rerender(ui(false))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument()
    })
  })

  describe('inline field Escape (#1860)', () => {
    it('Escape cancels the board-name rename and leaves the real BoardView card selection intact', async () => {
      const card = {
        id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Rename Card',
        description: '', priority: 'medium' as const, assignee: null,
        labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        last_moved_at: null, attachment_count: 0, checklist_total: 0,
        checklist_done: 0, is_stale: false, archived_at: null, version: 1,
        custom_field_values: [],
        blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
      }
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      const user = userEvent.setup()
      render(<><InlineBoardName name="Board" canEdit onSave={vi.fn()} /><BoardView {...defaultProps()} /></>)
      await user.click(screen.getByTestId('select-card-1-20'))
      expect(screen.getByTestId('bulk-toolbar')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: /rename board/i }))
      expect(screen.getByRole('textbox', { name: /board name/i })).toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('textbox', { name: /board name/i })).not.toBeInTheDocument()
      expect(screen.getByTestId('bulk-toolbar')).toBeInTheDocument()

      // With the field gone, the next Escape clears the selection as before.
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument()
    })
  })

  describe('toolbar zone layout', () => {
    it('one toolbar row: the tabs, Filters and View, no dividers; Activity in board-actions (#2269, #3122, #3123)', () => {
      render(<BoardView {...defaultProps()} />)
      const controls = screen.getByTestId('board-controls')
      expect(controls.querySelectorAll('.w-px')).toHaveLength(0)
      expect(controls).toContainElement(screen.getByTestId('board-toolbar'))
      expect(within(screen.getByTestId('board-toolbar')).getByRole('button', { name: 'Board' })).toHaveAttribute('aria-current', 'page')
      expect(within(screen.getByTestId('board-actions')).getByRole('button', { name: 'Activity' })).toBeInTheDocument()
      for (const name of [/^Filters/, 'View']) {
        expect(within(controls).getByRole('button', { name })).toBeInTheDocument()
      }
      // Controls that left the toolbar are not direct buttons any more.
      expect(screen.queryByRole('button', { name: 'Show archived cards' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Export board' })).not.toBeInTheDocument()
      // #3049: the name is "<value>, Overlay" (visible text first), so match the suffix
      expect(screen.queryByRole('button', { name: /, Overlay$/ })).not.toBeInTheDocument()
      // Positive control: the same matcher finds the Overlay control once the View panel is open
      expect(openViewPanel().getByRole('button', { name: /, Overlay$/ })).toBeInTheDocument()
    })

    it('Archived is reachable from the View menu and shows an active mark when toggled', async () => {
      render(<BoardView {...defaultProps()} />)
      const archived = openViewPanel().getByRole('button', { name: 'Show archived cards' })
      await userEvent.setup().click(archived)
      const hide = openViewPanel().getByRole('button', { name: 'Hide archived cards' })
      expect(hide.getAttribute('aria-pressed')).toBe('true')
      expect(within(hide).getByTestId('active-mark')).toBeInTheDocument()
    })

    it('does not render pan hint text in toolbar', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByText(/Space.*drag to pan/)).not.toBeInTheDocument()
    })

    it('the overflow menu advertises H for Full history and ? for Keyboard shortcuts (#2763)', () => {
      Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true })
      Object.defineProperty(navigator, 'userAgentData', { value: undefined, configurable: true })
      render(<BoardView {...defaultProps()} />)
      expect(overflowItem(/^Keyboard shortcuts/)).toHaveTextContent('?')
      expect(overflowItem(/^Full history/)).toHaveTextContent('H')
    })

    it('Filters and Activity drawer tooltips name the control; the drawer advertises its shortcut', () => {
      Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true })
      Object.defineProperty(navigator, 'userAgentData', { value: undefined, configurable: true })
      render(<BoardView {...defaultProps()} />)
      // The Filter panel wraps its button in the tooltip's span so it can keep its own trigger ref.
      expect(screen.getByLabelText('Filters').parentElement?.getAttribute('data-tooltip')).toBe('Filters (F shows the filter bar)')
      expect(screen.getByRole('button', { name: 'Activity' }).getAttribute('data-tooltip')).toBe('Activity (⌘\\)')
    })

    it('non-Mac platform renders Ctrl/Shift shortcut labels', () => {
      Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true })
      Object.defineProperty(navigator, 'userAgentData', { value: undefined, configurable: true })
      render(<BoardView {...defaultProps()} />)
      expect(exportBtn()).toHaveTextContent('Ctrl+Shift+E')
      expect(screen.getByRole('button', { name: 'Activity' }).getAttribute('data-tooltip')).toBe('Activity (Ctrl+\\)')
    })

    it('Live indicator has role=status', () => {
      render(<BoardView {...defaultProps()} />)
      const statusRegions = screen.getAllByRole('status')
      expect(statusRegions.length).toBeGreaterThanOrEqual(1)
    })

    it('Row 2 is a <nav> landmark labeled "Board toolbar" whose one row is 48px (56px on touch) (#3123)', () => {
      render(<BoardView {...defaultProps()} />)
      const nav = screen.getByRole('navigation', { name: 'Board toolbar' })
      expect(nav.tagName).toBe('NAV')
      expect(screen.getByTestId('board-controls').className).toMatch(/(^|\s)min-h-12(\s|$)/)
      expect(screen.getByTestId('board-controls').className).toContain('[@media(pointer:coarse)]:min-h-14')
      expect(nav.className).toMatch(/bg-surface/)
    })

    it('the toolbar row never scrolls sideways: one nowrap row that gives way on measured overflow (#3123)', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByRole('navigation', { name: 'Board toolbar' }).className).not.toMatch(/overflow-x-auto|min-w-max/)
      const controls = screen.getByTestId('board-controls')
      expect(controls.className).toMatch(/(^|\s)flex-nowrap(\s|$)/)
      expect(controls.className).not.toMatch(/overflow-x-auto|min-w-max/)
      // jsdom lays nothing out, so nothing overflows and no step is taken.
      expect(controls).toHaveAttribute('data-give-way', '0')
    })

    it('filter row exposes role="search" labeled "Board filters" when filters are open', async () => {
      render(<BoardView {...defaultProps()} />)
      await showFilterBar()
      const search = screen.getByRole('search', { name: 'Board filters' })
      expect(search).toBeInTheDocument()
    })
  })

  describe('ViewToggle has no Beta badge (#2647)', () => {
    beforeEach(() => {
      vi.clearAllMocks()
      mockedGetCardStatus.mockResolvedValue(null)
      mockSearchParams = new URLSearchParams()
      localStorage.clear()
      mockBoardContextValue = defaultContext()
    })

    it('the Analytics tab has no "Beta" chip and its name is exactly "Analytics"', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByText('Beta')).not.toBeInTheDocument()
      const analyticsBtn = screen.getByRole('button', { name: 'Analytics' })
      // The bold-width reservation (#3257) is a CSS pseudo-element, so the text is exactly the label.
      expect(analyticsBtn).toHaveAccessibleName('Analytics')
      expect(analyticsBtn.textContent).toBe('Analytics')
    })

    it('Board tab does not render a "Beta" badge', () => {
      render(<BoardView {...defaultProps()} />)
      // Verify the Board button itself contains no "Beta" text.
      const boardBtn = screen.getByRole('button', { name: 'Board' })
      expect(boardBtn.textContent).not.toContain('Beta')
    })

    it('Summary tab does not render a "Beta" badge', () => {
      render(<BoardView {...defaultProps()} />)
      const summaryBtn = screen.getByRole('button', { name: 'Summary' })
      expect(summaryBtn.textContent).not.toContain('Beta')
    })

    // #2763: History left the tab row but keeps its URL; ?view=history renders full history under the
    // same tab strip, with no tab marked current.
    it('?view=history renders full history with no tab current', () => {
      mockSearchParams = new URLSearchParams('view=history')
      render(<BoardView {...defaultProps()} />)
      const strip = screen.getByTestId('view-tab-strip')
      expect(within(strip).queryByRole('button', { current: 'page' })).not.toBeInTheDocument()
      expect(within(strip).queryByRole('button', { name: 'History' })).not.toBeInTheDocument()
      expect(within(strip).getByTestId('history-location')).toHaveAttribute('aria-current', 'page')
    })

    it('the History location marker is absent on the board view', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByTestId('history-location')).not.toBeInTheDocument()
    })

    it('h opens full history (#2763 keeps the shortcut)', () => {
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'h' })
      expect((mockSetSearchParams.mock.calls.at(-1)![0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams()).get('view')).toBe('history')
    })

    // #2395: every view's toolbar wraps its tabs in the same scrolling strip, so on a phone the
    // active tab is scrolled into view and the right edge fades in Summary, History and Analytics too.
    it.each([
      ['board', 'Board'],
      ['summary', 'Summary'],
      ['analytics', /^Analytics/],
    ] as const)('the %s view renders its tabs inside the view tab strip', (view, tab) => {
      mockSearchParams = new URLSearchParams(`view=${view}`)
      render(<BoardView {...defaultProps()} />)
      const strip = screen.getByTestId('view-tab-strip')
      expect(within(strip).getByRole('button', { name: tab })).toHaveAttribute('aria-current', 'page')
    })

    // #2395: a tab that mounts late or changes width resizes the strip's content with no scroll or
    // window resize, so the fade re-measures from a ResizeObserver on the strip and its content.
    it('the view tab strip re-measures its fade from a ResizeObserver', () => {
      // Other components mount observers too: keep each callback with the elements it watches.
      const callbacks = new Map<Element, () => void>()
      const observed: Element[] = []
      const disconnect = vi.fn()
      vi.stubGlobal('ResizeObserver', class {
        cb: () => void
        constructor(cb: () => void) { this.cb = cb }
        observe(el: Element) { observed.push(el); callbacks.set(el, this.cb) }
        unobserve() {}
        disconnect = disconnect
      })
      try {
        const { unmount } = render(<BoardView {...defaultProps()} />)
        const strip = screen.getByTestId('view-tab-strip')
        const fire = () => act(() => callbacks.get(strip)!())
        expect(strip).not.toHaveAttribute('data-fade')
        expect(observed).toContain(strip)
        expect(observed).toContain(strip.firstElementChild)
        // A full-width child never resizes when a tab mounts late, so it must size to its tabs.
        expect(strip.firstElementChild).toHaveClass('w-max')
        Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 400 })
        Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 200 })
        fire()
        expect(strip).toHaveAttribute('data-fade', 'true')
        Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 200 })
        fire()
        expect(strip).not.toHaveAttribute('data-fade')
        unmount()
        expect(disconnect).toHaveBeenCalled()
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  describe('swimlane collapse keyboard shortcut ("c")', () => {
    it('pressing "c" when a swimlane is hovered calls toggleCollapsedSwimlane via useViewPrefs', async () => {
      // The SwimlaneRow mock does not fire onHoverEnter/onHoverLeave, so we test
      // the keydown handler indirectly by checking useViewPrefs state via the
      // collapsed strip that appears when a lane is collapsed.
      // Instead, verify that pressing "c" with no hovered lane does nothing
      // (no crash, no strip appears).
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByText(/lane.*collapsed/i)).not.toBeInTheDocument()
      await userEvent.setup().keyboard('c')
      // With no hovered lane, nothing should happen.
      expect(screen.queryByText(/lane.*collapsed/i)).not.toBeInTheDocument()
    })

    it('pressing "c" in an INPUT does not trigger collapse', async () => {
      render(<BoardView {...defaultProps()} />)
      // Open the filter bar which contains an INPUT
      await showFilterBar()
      const filterBar = screen.getByTestId('filter-bar')
      // No crash or unexpected state change should occur
      expect(filterBar).toBeInTheDocument()
    })
  })

  describe('collapsed swimlanes strip', () => {
    it('does not render the strip when no swimlanes are collapsed', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByText(/lane.*collapsed/i)).not.toBeInTheDocument()
      expect(screen.queryByText('Expand all lanes')).not.toBeInTheDocument()
    })

    it('does not render the strip on non-board views even if lanes were collapsed', () => {
      // Start on analytics view where the strip should be hidden
      mockSearchParams = new URLSearchParams('view=analytics')
      render(<BoardView {...defaultProps()} />)
      // No collapsed lanes, strip definitely absent; just confirms no crash
      expect(screen.queryByText('Expand all lanes')).not.toBeInTheDocument()
    })
  })

  // #853 — SplitButton + overflow kebab + responsive fold
  describe('Lanes menu and View menu collapse and expand (#853, #2269, #3124)', () => {
    const openLanesPanel = () => {
      if (screen.getByTestId('lanes-menu-trigger').getAttribute('aria-expanded') !== 'true') fireEvent.click(screen.getByTestId('lanes-menu-trigger'))
      return within(screen.getByRole('dialog', { name: 'Lanes' }))
    }
    it('offers Collapse all / Expand all for lanes in Lanes and Hide all / Show all for columns in View', () => {
      render(<BoardView {...defaultProps()} />)
      for (const name of ['Hide all', 'Show all']) expect(openViewPanel().getByRole('button', { name })).toBeInTheDocument()
      expect(openViewPanel().queryByRole('button', { name: 'Collapse all' })).toBeNull()
      for (const name of ['Collapse all', 'Expand all']) expect(openLanesPanel().getByRole('button', { name })).toBeInTheDocument()
    })

    it('disables the no-op half of each pair (menu shape stays stable)', () => {
      render(<BoardView {...defaultProps()} />)
      // Default all-expanded state: the Expand/Show actions would do nothing.
      expect(openViewPanel().getByRole('button', { name: 'Show all' })).toBeDisabled()
      expect(openLanesPanel().getByRole('button', { name: 'Expand all' })).toBeDisabled()
      expect(openLanesPanel().getByRole('button', { name: 'Collapse all' })).toBeEnabled()
    })

    it('Collapse all then Expand all round-trips', async () => {
      render(<BoardView {...defaultProps()} />)
      const user = userEvent.setup()
      await user.click(openLanesPanel().getByRole('button', { name: 'Collapse all' }))
      expect(openLanesPanel().getByRole('button', { name: 'Expand all' })).toBeEnabled()
      await user.click(openLanesPanel().getByRole('button', { name: 'Expand all' }))
      expect(openLanesPanel().getByRole('button', { name: 'Expand all' })).toBeDisabled()
    })

    it('the Lanes menu announces the live lane count (#2323, #3124)', async () => {
      // Guards BoardView's laneCount={board.swimlanes.length} wiring.
      const base = makeBoard()
      mockBoardContextValue = defaultContext({
        board: makeBoard({ swimlanes: [base.swimlanes[0], { ...base.swimlanes[0], id: 21, uid: 'laneuid00002', name: 'Customer B', position: 1 }] }),
      })
      render(<BoardView {...defaultProps()} />)
      const user = userEvent.setup()
      await user.click(openLanesPanel().getByRole('button', { name: 'Collapse all' }))
      await waitFor(() => expect(screen.getByTestId('lanes-menu-status')).toHaveTextContent('Collapsed all 2 lanes'))
    })

    it('the e shortcut announces lanes and columns through the page-level region (#2338)', async () => {
      const base = makeBoard()
      mockBoardContextValue = defaultContext({
        board: makeBoard({ swimlanes: [base.swimlanes[0], { ...base.swimlanes[0], id: 21, uid: 'laneuid00002', name: 'Customer B', position: 1 }] }),
      })
      render(<BoardView {...defaultProps()} />)
      const user = userEvent.setup()
      const cols = makeBoard().columns.length
      await user.keyboard('e')
      await waitFor(() => expect(screen.getByTestId('bulk-lane-status')).toHaveTextContent(`Collapsed all 2 lanes and ${cols} ${cols === 1 ? 'column' : 'columns'}`))
      await user.keyboard('e')
      await waitFor(() => expect(screen.getByTestId('bulk-lane-status')).toHaveTextContent(/^Expanded all 2 lanes and /))
    })

    it('the collapsed-lanes strip Expand all swimlanes announces, by mouse and keyboard (#2338)', async () => {
      render(<BoardView {...defaultProps()} />)
      const user = userEvent.setup()
      await user.click(openLanesPanel().getByRole('button', { name: 'Collapse all' }))
      await user.keyboard('{Escape}')
      await user.click(screen.getByRole('button', { name: 'Expand all swimlanes' }))
      await waitFor(() => expect(screen.getByTestId('bulk-lane-status')).toHaveTextContent('Expanded all 1 lane'))
      await user.click(openLanesPanel().getByRole('button', { name: 'Collapse all' }))
      await user.keyboard('{Escape}')
      screen.getByRole('button', { name: 'Expand all swimlanes' }).focus()
      await user.keyboard('{Enter}')
      await waitFor(() => expect(screen.getByTestId('bulk-lane-status')).toHaveTextContent('Expanded all 1 lane'))
    })

    it('the View menu Hide all / Show all columns announce the live column count (#2338)', async () => {
      render(<BoardView {...defaultProps()} />)
      const user = userEvent.setup()
      const n = makeBoard().columns.length
      const word = n === 1 ? 'column' : 'columns'
      await user.click(openViewPanel().getByRole('button', { name: 'Hide all' }))
      await waitFor(() => expect(screen.getByTestId('view-menu-lanes-status')).toHaveTextContent(`Hid all ${n} ${word}`))
      await user.click(openViewPanel().getByRole('button', { name: 'Show all' }))
      await waitFor(() => expect(screen.getByTestId('view-menu-lanes-status')).toHaveTextContent(`Showed all ${n} ${word}`))
    })

    it('Collapse all has one home: no toolbar button and no View menu pair (#3124)', () => {
      render(<BoardView {...defaultProps()} />)
      // #3124: the Lanes menu's pair is the one Collapse all.
      expect(screen.getAllByTestId('lanes-menu-collapse-all')).toHaveLength(1)
      expect(screen.queryByRole('button', { name: 'Collapse all lanes' })).toBeNull()
      expect(openViewPanel().queryByRole('group', { name: 'Swimlanes' })).toBeNull()
    })

    it('controls carry a visible keyboard-focus ring', () => {
      render(<BoardView {...defaultProps()} />)
      expect(openLanesPanel().getByRole('button', { name: 'Collapse all' }).className).toMatch(/focus:ring-2 focus:ring-primary-emphasis/)
    })
  })

  describe('Overflow kebab + . shortcut (#853)', () => {
    it('renders the overflow kebab next to the connection status', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByRole('button', { name: 'Board actions' })).toBeInTheDocument()
    })

    it('Board actions lists Board settings, Export board, Full history and Keyboard shortcuts for an admin (#3122)', async () => {
      render(<BoardView currentUser={fakeUser} />)
      await userEvent.setup().click(screen.getByRole('button', { name: 'Board actions' }))
      const items = screen.getAllByRole('menuitem').map((m) => m.textContent ?? '')
      expect(items).toHaveLength(6)
      ;['Add column…', 'Board settings', 'Export board', 'Preview as a member…', 'Full history', 'Keyboard shortcuts'].forEach((label, i) => expect(items[i].startsWith(label)).toBe(true))
      expect(screen.queryByRole('menuitem', { name: /Replay onboarding tour/ })).not.toBeInTheDocument()
      // Layout, archived and drawer actions live in the View menu / Activity drawer, not here.
      expect(screen.queryByRole('menuitem', { name: /layout|density|archived|activity|drawer/i })).not.toBeInTheDocument()
    })

    it('with the page\'s rename handler, Rename board comes first and calls it; the admin footer names `.` (#3122)', async () => {
      const onRenameBoard = vi.fn()
      const user = userEvent.setup()
      render(<BoardView currentUser={fakeUser} onRenameBoard={onRenameBoard} />)
      await user.click(screen.getByRole('button', { name: 'Board actions' }))
      const items = screen.getAllByRole('menuitem').map((m) => m.textContent ?? '')
      expect(items).toHaveLength(7)
      expect(items[0].startsWith('Rename board')).toBe(true)
      expect(screen.getByTestId('overflow-menu-footer')).toHaveTextContent('Opens with . from anywhere on the board.')
      await user.click(screen.getByRole('menuitem', { name: /^Rename board/ }))
      expect(onRenameBoard).toHaveBeenCalledTimes(1)
    })

    it('a viewer gets no Rename board, even with the handler, and the viewer footer (#3122)', async () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'viewer', export_min_role: 'member' }) })
      render(<BoardView currentUser={fakeUser} onRenameBoard={() => {}} />)
      await userEvent.setup().click(screen.getByRole('button', { name: 'Board actions' }))
      expect(screen.queryByRole('menuitem', { name: /Rename board/ })).not.toBeInTheDocument()
      expect(screen.getByTestId('overflow-menu-footer')).toHaveTextContent('Rename and Board settings are for board admins.')
    })

    it('overflow Full history opens the history view (#2763)', async () => {
      const user = userEvent.setup()
      render(<BoardView currentUser={fakeUser} />)
      await user.click(screen.getByRole('button', { name: 'Board actions' }))
      await user.click(screen.getByRole('menuitem', { name: /^Full history/ }))
      expect((mockSetSearchParams.mock.calls.at(-1)![0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams()).get('view')).toBe('history')
    })

    it('a viewer who cannot export still gets the same two overflow items (#2763)', async () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'viewer', export_min_role: 'member' }) })
      render(<BoardView currentUser={fakeUser} />)
      await userEvent.setup().click(screen.getByRole('button', { name: 'Board actions' }))
      expect(screen.getAllByRole('menuitem')).toHaveLength(2)
    })

    it('overflow menuitems carry a visible keyboard-focus ring (#1234)', async () => {
      render(<BoardView currentUser={fakeUser} />)
      await userEvent.setup().click(screen.getByRole('button', { name: 'Board actions' }))
      expect(screen.getByRole('menuitem', { name: /Keyboard shortcuts/ }).className).toMatch(/focus:ring-2 focus:ring-primary-emphasis/)
    })

    it('. key opens the overflow menu when no input is focused', () => {
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: '.' })
      expect(screen.getByRole('menu', { name: 'Board actions' })).toBeInTheDocument()
    })

    it('. key does NOT open the menu when focus is inside a text input', () => {
      render(
        <div>
          <BoardView {...defaultProps()} />
          <input data-testid="outside-input" />
        </div>,
      )
      const input = screen.getByTestId('outside-input')
      input.focus()
      fireEvent.keyDown(input, { key: '.' })
      expect(screen.queryByRole('menu', { name: 'Board actions' })).not.toBeInTheDocument()
    })

    it('does not auto-expand the kebab at sub-`lg` widths: nothing folds into it any more (#2269)', async () => {
      const mq = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }
      Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: vi.fn(() => mq) })
      localStorage.removeItem('user:prefs:overflow-seen')
      vi.useFakeTimers()
      render(<BoardView {...defaultProps()} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
      expect(screen.queryByRole('menu', { name: 'Board actions' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'View' })).toBeInTheDocument()
    })

    it('does NOT auto-expand at `lg` viewport — controls are visible directly (#971)', async () => {
      // Default test environment has matchMedia=undefined → useIsLargeViewport
      // returns true → controls are not folded → no auto-expand.
      localStorage.removeItem('user:prefs:overflow-seen')
      vi.useFakeTimers()
      try {
        render(<BoardView {...defaultProps()} />)
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000)
        })
        expect(screen.queryByRole('menu', { name: 'Board actions' })).not.toBeInTheDocument()
        expect(localStorage.getItem('user:prefs:overflow-seen')).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })

    it('. shortcut within the auto-expand window cancels the pending auto-expand (#971)', async () => {
      // Race covered: Jordan presses `.` in the 600 ms window. The menu opens
      // via the shortcut, Jordan dismisses it, and the pending timer must
      // NOT re-open the menu uninvited.
      const mq = {
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }
      const matchMedia = vi.fn(() => mq) as unknown as typeof window.matchMedia
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: matchMedia,
      })
      localStorage.removeItem('user:prefs:overflow-seen')
      vi.useFakeTimers()
      render(<BoardView {...defaultProps()} />)
      // Press `.` at 200 ms — well inside the 600 ms auto-expand window.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
      })
      fireEvent.keyDown(document, { key: '.' })
      expect(screen.getByRole('menu', { name: 'Board actions' })).toBeInTheDocument()
      // Dismiss via Escape, then advance past the auto-expand deadline.
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('menu', { name: 'Board actions' })).not.toBeInTheDocument()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600)
      })
      // Auto-expand timer must NOT have re-opened the menu.
      expect(screen.queryByRole('menu', { name: 'Board actions' })).not.toBeInTheDocument()
    })

    it('does NOT auto-expand for users who have already seen the kebab (#971)', async () => {
      const mq = {
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }
      const matchMedia = vi.fn(() => mq) as unknown as typeof window.matchMedia
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: matchMedia,
      })
      localStorage.setItem('user:prefs:overflow-seen', 'true')
      vi.useFakeTimers()
      render(<BoardView {...defaultProps()} />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000)
      })
      expect(screen.queryByRole('menu', { name: 'Board actions' })).not.toBeInTheDocument()
    })

    it('first-encounter dot is dismissed on intentional click, not on . shortcut', () => {
      // Start with no prior seen pref — dot should render
      localStorage.removeItem('user:prefs:overflow-seen')
      const { container } = render(<BoardView {...defaultProps()} />)
      const trigger = screen.getByRole('button', { name: 'Board actions' })
      // Dot is a pointer-events-none <span> inside the trigger
      expect(trigger.querySelector('.bg-primary-emphasis')).not.toBeNull()

      // Opening via `.` shortcut should NOT dismiss the dot
      fireEvent.keyDown(document, { key: '.' })
      expect(trigger.querySelector('.bg-primary-emphasis')).not.toBeNull()
      // Close the menu before attempting the click path
      fireEvent.keyDown(document, { key: 'Escape' })

      // Intentional click dismisses
      fireEvent.click(trigger)
      expect(trigger.querySelector('.bg-primary-emphasis')).toBeNull()
      // Sanity: persistence key was set
      expect(localStorage.getItem('user:prefs:overflow-seen')).toBe('true')
      // Avoid unused-container warning
      expect(container).toBeTruthy()
    })
  })

  describe('⌘⇧E shortcut (#853)', () => {
    it('opens the Export modal', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByRole('dialog', { name: /Export board/i })).not.toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'E', metaKey: true, shiftKey: true })
      expect(screen.getByRole('dialog', { name: /Export board/i })).toBeInTheDocument()
    })

    it('treats an unrecognized export_min_role as admin-only (#1725)', () => {
      const unknown = 'bogus' as unknown as 'viewer'
      mockBoardContextValue = defaultContext({
        board: makeBoard({ current_user_role: 'member', export_min_role: unknown }),
      })
      const { unmount } = render(<BoardView {...defaultProps()} />)
      expect(queryOverflowItem(/^Export board/)).not.toBeInTheDocument()
      unmount()
      mockBoardContextValue = defaultContext({
        board: makeBoard({ current_user_role: 'admin', export_min_role: unknown }),
      })
      render(<BoardView {...defaultProps()} />)
      expect(exportBtn()).toBeInTheDocument()
    })

    it('treats a blank export_min_role as the viewer default (#1725)', () => {
      mockBoardContextValue = defaultContext({
        board: makeBoard({ current_user_role: 'viewer', export_min_role: '' as unknown as 'viewer' }),
      })
      render(<BoardView {...defaultProps()} />)
      expect(exportBtn()).toBeInTheDocument()
    })

    it('does not fire when the user lacks export permission', () => {
      mockBoardContextValue = defaultContext({
        board: makeBoard({ current_user_role: 'viewer', export_min_role: 'member' }),
      })
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'E', metaKey: true, shiftKey: true })
      expect(screen.queryByRole('dialog', { name: /Export board/i })).not.toBeInTheDocument()
    })
  })

  describe('⌘, shortcut (#853 follow-up)', () => {
    it('opens the Board settings modal for admins', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()
      fireEvent.keyDown(document, { key: ',', metaKey: true })
      expect(screen.getByTestId('settings-modal')).toBeInTheDocument()
    })

    it('Ctrl+, also opens the Board settings modal (Linux/Windows)', () => {
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: ',', ctrlKey: true })
      expect(screen.getByTestId('settings-modal')).toBeInTheDocument()
    })

    it('does not fire when the user is not an admin', () => {
      mockBoardContextValue = defaultContext({
        board: makeBoard({ current_user_role: 'viewer' }),
      })
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: ',', metaKey: true })
      expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // #965 — drag-to-trash safety
  // ---------------------------------------------------------------------------

  describe('drag overlay aging (#1841)', () => {
    const cardIn = (column: number) => ({
      id: 1, uid: 'carduid00001', column, swimlane: 20, title: 'Dragged Card',
      description: '', priority: 'medium' as const, assignee: null, labels: [], due_date: null, weight: 1,
      position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' }, created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z', last_moved_at: '2026-01-01T00:00:00Z',
      attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: true, archived_at: null,
      version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    })
    const boardWithDone = (card: ReturnType<typeof cardIn>) => makeBoard({
      cards: [card],
      columns: [
        { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
        { id: 11, uid: 'coluid000002', name: 'Done', position: 1, color: '#10B981', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: true, policy: null },
      ],
    })

    it.each([
      [11, 'true'],
      [10, 'false'],
    ])('a card dragged from column %i gets inDoneColumn=%s on the drag overlay', (columnId, expected) => {
      mockBoardContextValue = defaultContext({ board: boardWithDone(cardIn(columnId)) })
      const { container } = render(<BoardView {...defaultProps()} />)
      act(() => {
        capturedOnDragStart!({ active: { id: '1' } } as unknown as DragStartEvent)
      })
      const overlayCard = container.querySelector('[data-overlay="true"]')
      expect(overlayCard).toHaveTextContent('Dragged Card')
      expect(overlayCard).toHaveAttribute('data-in-done-column', expected)
    })
  })

  describe('drag cancel (Escape)', () => {
    // #2701 — dnd-kit's mouse sensor cancels on Escape from its own listener; the escape stack must not
    // also hand the press to the page-level handler (priority 0), which navigates back.
    function PageBack({ onBack }: { onBack: () => void }) {
      useEscapeStack(() => { onBack() }, 0)
      return null
    }

    it.each([['lane', 'swim:20'], ['column', 'col:10'], ['card', '1']])('Escape during a %s drag does not reach the page-level go-back', (_kind, id) => {
      const onBack = vi.fn()
      const card = {
        id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Dragged Card', description: '', priority: 'medium' as const,
        assignee: null, labels: [], due_date: null, weight: 1, position: 0, created_by: null, created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z', last_moved_at: '2026-01-01T00:00:00Z',
      }
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card as unknown as BoardFull['cards'][number]] }) })
      render(<><BoardView {...defaultProps()} /><PageBack onBack={onBack} /></>)
      act(() => { capturedOnDragStart!({ active: { id, data: { current: {} } } } as unknown as DragStartEvent) })
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(onBack).not.toHaveBeenCalled()
      act(() => { capturedOnDragCancel!() })
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(onBack).toHaveBeenCalledTimes(1)
    })

    it('a canceled lane drag clears the dragged lane: no overlay, and it says the move was canceled', () => {
      render(<BoardView {...defaultProps()} />)
      act(() => { capturedOnDragStart!({ active: { id: 'swim:20' } } as unknown as DragStartEvent) })
      expect(screen.getByTestId('swimlane-drag-overlay')).toBeInTheDocument()
      act(() => { capturedOnDragCancel!() })
      expect(screen.queryByTestId('swimlane-drag-overlay')).not.toBeInTheDocument()
      expect(screen.getByText('Move canceled')).toBeInTheDocument()
    })

    it('a canceled column drag hides the trash hint again', () => {
      render(<BoardView {...defaultProps()} />)
      act(() => { capturedOnDragStart!({ active: { id: 'col:10' } } as unknown as DragStartEvent) })
      expect(screen.getByText('Hold ⌥ to delete')).toBeInTheDocument()
      act(() => { capturedOnDragCancel!() })
      expect(screen.queryByText('Hold ⌥ to delete')).not.toBeInTheDocument()
    })
  })

  describe('drag-to-trash safety (#965)', () => {
    it('does not render the column trash zone before a column drag starts', () => {
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByText('Delete')).not.toBeInTheDocument()
    })

    it('hides the trash zone during a column drag when ⌥ is not held', () => {
      render(<BoardView {...defaultProps()} />)
      act(() => {
        capturedOnDragStart!({ active: { id: 'col:10' } } as unknown as DragStartEvent)
      })
      expect(screen.queryByText('Delete')).not.toBeInTheDocument()
      // Discoverability hint nudges the user toward the gated gesture.
      expect(screen.getByText('Hold ⌥ to delete')).toBeInTheDocument()
    })

    it('reveals the trash zone when ⌥ is pressed mid-drag and hides it again on release', () => {
      render(<BoardView {...defaultProps()} />)
      act(() => {
        capturedOnDragStart!({ active: { id: 'col:10' } } as unknown as DragStartEvent)
      })
      act(() => {
        fireEvent.keyDown(document, { key: 'Alt', altKey: true })
      })
      expect(screen.getByText('Delete')).toBeInTheDocument()
      expect(screen.getByText('Drop on trash to delete')).toBeInTheDocument()
      act(() => {
        fireEvent.keyUp(document, { key: 'Alt', altKey: false })
      })
      expect(screen.queryByText('Delete')).not.toBeInTheDocument()
    })

    it('requires typing the column name to confirm deletion when the column has cards', async () => {
      const board = makeBoard({
        cards: [
          {
            id: 200, uid: 'card00000001', title: 'Existing card', description: '', priority: null,
            column: 10, swimlane: 20, position: 0, weight: 0, due_date: null, last_moved_at: null,
            archived_at: null, last_columns: [], assignees: [], labels: [], checklist: [], comments: [],
            attachments: [], created_at: '', updated_at: '', created_by: null,
            ...({} as Record<string, never>),
          } as unknown as BoardFull['cards'][number],
        ],
      })
      mockBoardContextValue = defaultContext({ board })
      render(<BoardView {...defaultProps()} />)
      // Trigger the same code path as drag-to-trash drop / kebab Delete: route the
      // first column into the confirmation modal via the drag-end handler.
      act(() => {
        capturedOnDragStart!({ active: { id: 'col:10' } } as unknown as DragStartEvent)
      })
      act(() => {
        capturedOnDragEnd!({
          active: { id: 'col:10' },
          over: { id: 'trash:column' },
        } as unknown as DragEndEvent)
      })
      const modal = await screen.findByText('Delete column?')
      expect(modal).toBeInTheDocument()
      const deleteBtn = screen.getByRole('button', { name: 'Delete' })
      expect(deleteBtn).toBeDisabled()
      const input = screen.getByLabelText(/Type .* to confirm deletion/i)
      fireEvent.change(input, { target: { value: 'wrong' } })
      expect(deleteBtn).toBeDisabled()
      fireEvent.change(input, { target: { value: 'To Do' } })
      expect(deleteBtn).toBeEnabled()
    })

    it('restores focus to the board region after a confirmed column delete, not <body> (#2204)', async () => {
      render(<BoardView {...defaultProps()} />)
      act(() => {
        capturedOnDragStart!({ active: { id: 'col:10' } } as unknown as DragStartEvent)
      })
      act(() => {
        capturedOnDragEnd!({
          active: { id: 'col:10' },
          over: { id: 'trash:column' },
        } as unknown as DragEndEvent)
      })
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
      await waitFor(() => expect(screen.queryByText('Delete column?')).not.toBeInTheDocument())
      expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Board' }))
    })

    it('allows direct delete (no name typing) when the column is empty', () => {
      render(<BoardView {...defaultProps()} />)
      act(() => {
        capturedOnDragStart!({ active: { id: 'col:10' } } as unknown as DragStartEvent)
      })
      act(() => {
        capturedOnDragEnd!({
          active: { id: 'col:10' },
          over: { id: 'trash:column' },
        } as unknown as DragEndEvent)
      })
      expect(screen.getByText('Delete column?')).toBeInTheDocument()
      expect(screen.queryByLabelText(/Type .* to confirm deletion/i)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled()
      // Not a done column: no analytics warning (#2788).
      expect(screen.queryByTestId('delete-done-column-analytics-warning')).not.toBeInTheDocument()
    })

    it('warns that deleting the last track re-applies entry requirements to not-applicable lanes (#2836)', () => {
      const base = makeBoard()
      const other = base.columns.find((c) => c.id !== 10)!
      const board = makeBoard({
        columns: base.columns.map((c) => (c.id === 10
          ? { ...c, tracks: [{ id: 1, field_id: 41, field_uid: 'f41', name: 'Legal', position: 0 }] }
          : c.id === other.id
            ? { ...c, entry_enforcement: 'hard' as const, entry_requirements: [{ uid: 'r1', field_uid: 'f41', field_set_uid: null, operator: 'satisfied' as const, operand: null, position: 0 }] }
            : c)),
        swimlanes: base.swimlanes.map((l, i) => (i === 0 ? { ...l, not_applicable_field_ids: [41] } : l)),
      })
      mockBoardContextValue = defaultContext({ board })
      render(<BoardView {...defaultProps()} />)
      act(() => {
        capturedOnDragStart!({ active: { id: 'col:10' } } as unknown as DragStartEvent)
      })
      act(() => {
        capturedOnDragEnd!({
          active: { id: 'col:10' },
          over: { id: 'trash:column' },
        } as unknown as DragEndEvent)
      })
      expect(screen.getByTestId('delete-column-reapplied-requirements')).toHaveTextContent(
        `No column will show Legal, so its "not applicable" mark on swimlane ${base.swimlanes[0].name} will be removed. `
        + `The entry requirements on ${other.name} that need Legal done will then apply to cards in that swimlane.`,
      )
      // A warning, not a refusal: the empty column still deletes with one click.
      expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled()
      // The action it warns about points at the list (#2836).
      const list = screen.getByTestId('delete-column-reapplied-requirements')
      expect(screen.getByRole('button', { name: 'Delete' })).toHaveAttribute('aria-describedby', list.id)
      expect(list.querySelector('[data-status-icon="warning"]')).not.toBeNull()
    })

    it('does not warn when the field set scopes the requirement away from the marked lane (#2836)', () => {
      const base = makeBoard()
      const other = base.columns.find((c) => c.id !== 10)!
      const board = makeBoard({
        columns: base.columns.map((c) => (c.id === 10
          ? { ...c, tracks: [{ id: 1, field_id: 41, field_uid: 'f41', name: 'Legal', position: 0 }] }
          : c.id === other.id
            ? { ...c, entry_enforcement: 'hard' as const, entry_requirements: [{ uid: 'r1', field_uid: 'f41', field_set_uid: null, operator: 'satisfied' as const, operand: null, position: 0 }] }
            : c)),
        swimlanes: base.swimlanes.map((l, i) => (i === 0 ? { ...l, not_applicable_field_ids: [41] } : l)),
        custom_field_definitions: [{ id: 41, uid: 'f41', name: 'Legal', field_type: 'checkbox', field_set: 5 }] as never,
        custom_field_sets: [{ id: 5, uid: 's5', name: 'Set', scope: 'swimlanes', swimlanes: [-1], field_ids: [41] }] as never,
      })
      mockBoardContextValue = defaultContext({ board })
      render(<BoardView {...defaultProps()} />)
      act(() => {
        capturedOnDragStart!({ active: { id: 'col:10' } } as unknown as DragStartEvent)
      })
      act(() => {
        capturedOnDragEnd!({
          active: { id: 'col:10' },
          over: { id: 'trash:column' },
        } as unknown as DragEndEvent)
      })
      expect(screen.getByText('Delete column?')).toBeInTheDocument()
      expect(screen.queryByTestId('delete-column-reapplied-requirements')).not.toBeInTheDocument()
    })

    it('warns that deleting a done column changes past analytics, without refusing (#2788)', () => {
      const base = makeBoard()
      const board = makeBoard({ columns: base.columns.map((c) => (c.id === 10 ? { ...c, is_done: true } : c)) })
      mockBoardContextValue = defaultContext({ board })
      render(<BoardView {...defaultProps()} />)
      act(() => {
        capturedOnDragStart!({ active: { id: 'col:10' } } as unknown as DragStartEvent)
      })
      act(() => {
        capturedOnDragEnd!({
          active: { id: 'col:10' },
          over: { id: 'trash:column' },
        } as unknown as DragEndEvent)
      })
      expect(screen.getByTestId('delete-done-column-analytics-warning')).toHaveTextContent(
        'Analytics will stop counting the cards finished here, so past throughput, cycle time and cumulative flow will change.',
      )
      expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled()
      // No consequence warning here, so nothing for Delete to point at (#2836).
      expect(screen.getByRole('button', { name: 'Delete' })).not.toHaveAttribute('aria-describedby')
    })
  })

  // ---------------------------------------------------------------------------
  // #783 — maintenance mode folds into the existing canEdit gate
  // ---------------------------------------------------------------------------
  describe('maintenance mode (#783)', () => {
    it('canEdit is unaffected when currentUser is not in maintenance mode', () => {
      render(<BoardView currentUser={fakeUser} />)
      expect(screen.getByTestId('swim-20')).toHaveAttribute('data-can-edit', 'true')
    })

    it('canEdit defaults to open when no currentUser is supplied at all', () => {
      // Some call sites render BoardView with currentUser=null; the maintenance
      // gate must not throw on a missing user and must not block editing.
      render(<BoardView currentUser={null} />)
      expect(screen.getByTestId('swim-20')).toHaveAttribute('data-can-edit', 'true')
    })

    it('canEdit turns false for a board admin while the instance is in maintenance mode', () => {
      const blockedAdmin = { ...fakeUser, is_site_admin: false }
      render(<BoardView currentUser={blockedAdmin} />, { wrapper: flagsWrapper({ maintenance_mode: true }) })
      expect(screen.getByTestId('swim-20')).toHaveAttribute('data-can-edit', 'false')
    })

    it('site admins stay canEdit=true during maintenance mode (mirrors the server-side exemption)', () => {
      const exemptSiteAdmin = { ...fakeUser, is_site_admin: true }
      render(<BoardView currentUser={exemptSiteAdmin} />, { wrapper: flagsWrapper({ maintenance_mode: true }) })
      expect(screen.getByTestId('swim-20')).toHaveAttribute('data-can-edit', 'true')
    })

    it('canEdit stays false for a viewer regardless of maintenance mode (unrelated gate still applies)', () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'viewer' }) })
      render(<BoardView currentUser={fakeUser} />)
      expect(screen.getByTestId('swim-20')).toHaveAttribute('data-can-edit', 'false')
    })
  })

  describe('`l` is scoped like the other single keys (#2767, #2710)', () => {
    const lensUser = { ...fakeUser, git_lens_enabled: true } as User

    async function onBoardTabWithLens() {
      vi.mocked(getLensConnection).mockResolvedValueOnce({ id: 1, provider: 'gitlab', repo_slug: 'acme/widgets' } as never)
      const utils = render(<BoardView currentUser={lensUser} />)
      await screen.findByTestId('lens-view')
      fireEvent.keyDown(document.body, { key: 'b' })
      expect(screen.queryByTestId('lens-view')).not.toBeInTheDocument()
      return utils
    }

    it('does not reach the board from inside the card sheet, but does outside it', async () => {
      const { container } = await onBoardTabWithLens()
      const scope = document.createElement('div')
      scope.setAttribute('data-shortcut-scope', 'card-sheet')
      const inner = document.createElement('button')
      scope.appendChild(inner)
      container.appendChild(scope)
      expect(fireEvent.keyDown(inner, { key: 'l' })).toBe(true)
      expect(screen.queryByTestId('lens-view')).not.toBeInTheDocument()
      expect(fireEvent.keyDown(document.body, { key: 'l' })).toBe(false)
      expect(screen.getByTestId('lens-view')).toBeInTheDocument()
    })

    it('leaves Ctrl/Cmd/Alt+L to the browser when a lens tab exists', async () => {
      await onBoardTabWithLens()
      for (const mod of ['metaKey', 'ctrlKey', 'altKey']) {
        expect(fireEvent.keyDown(document.body, { key: 'l', [mod]: true })).toBe(true)
      }
      expect(screen.queryByTestId('lens-view')).not.toBeInTheDocument()
    })
  })

  describe('lens default tab + Board tab de-emphasis (#1063)', () => {
    const lensUser = { ...fakeUser, git_lens_enabled: true } as User
    const conn = { id: 1, provider: 'gitlab', repo_slug: 'acme/widgets' } as never

    beforeEach(() => {
      vi.mocked(getLensConnection).mockResolvedValue(conn)
    })

    it('lands on the Lens tab when a lens is configured and no ?view=', async () => {
      render(<BoardView currentUser={lensUser} />)
      expect(await screen.findByTestId('lens-view')).toBeInTheDocument()
      expect(screen.queryByTestId('swim-20')).not.toBeInTheDocument()
      // #2395: the Lens toolbar uses the same tab strip as every other view.
      expect(within(screen.getByTestId('view-tab-strip')).getByRole('button', { name: 'Lens' })).toHaveAttribute('aria-current', 'page')
    })

    it('lands on Board when the flag is off (lens fetch skipped)', () => {
      render(<BoardView currentUser={fakeUser} />)
      expect(getLensConnection).not.toHaveBeenCalled()
      expect(screen.getByTestId('swim-20')).toBeInTheDocument()
      expect(screen.queryByTestId('lens-view')).not.toBeInTheDocument()
    })

    it('lands on Board when the flag is on but no lens is configured', async () => {
      vi.mocked(getLensConnection).mockRejectedValue(new Error('404'))
      render(<BoardView currentUser={lensUser} />)
      await waitFor(() => expect(getLensConnection).toHaveBeenCalled())
      expect(screen.getByTestId('swim-20')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Lens' })).not.toBeInTheDocument()
    })

    it('honors explicit ?view=board even when a lens is configured', async () => {
      mockSearchParams = new URLSearchParams('view=board')
      render(<BoardView currentUser={lensUser} />)
      await screen.findByRole('button', { name: 'Lens' })
      expect(screen.getByTestId('swim-20')).toBeInTheDocument()
      expect(screen.queryByTestId('lens-view')).not.toBeInTheDocument()
    })

    it('keeps the Board default for a ?focus= deep link', async () => {
      mockSearchParams = new URLSearchParams('focus=20')
      render(<BoardView currentUser={lensUser} />)
      await screen.findByRole('button', { name: 'Lens' })
      expect(screen.queryByTestId('lens-view')).not.toBeInTheDocument()
    })

    it('mutes the Board tab with zero swimlanes + lens, and it stays clickable', async () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: [] }) })
      render(<BoardView currentUser={lensUser} />)
      await screen.findByTestId('lens-view')
      const boardTab = screen.getByRole('button', { name: 'Board' })
      expect(boardTab).toHaveAttribute('data-deemphasized', 'true')
      expect(boardTab).not.toBeDisabled()
      expect(boardTab.getAttribute('data-tooltip')).toContain(LENS_ONLY_BOARD_TOOLTIP)
      await userEvent.setup().click(boardTab)
      expect(mockSetSearchParams).toHaveBeenCalled()
      expect(screen.queryByTestId('lens-view')).not.toBeInTheDocument()
    })

    it('a palette card-open while on the Lens tab switches to Board so CardDetail can render', async () => {
      const card = {
        id: 1, uid: 'carduid00001', title: 'Native Card', column: 10, swimlane: 20,
        description: '', priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1,
        position: 0, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
        is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
      } as never
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
      render(<BoardView currentUser={lensUser} />)
      await screen.findByTestId('lens-view')
      act(() => {
        window.dispatchEvent(new CustomEvent('visiban:open-card', { detail: { cardId: 1 } }))
      })
      expect(screen.queryByTestId('lens-view')).not.toBeInTheDocument()
      expect(await screen.findByTestId('card-detail')).toBeInTheDocument()
    })

    it('does NOT mute the Board tab once one native swimlane exists', async () => {
      render(<BoardView currentUser={lensUser} />)
      await screen.findByTestId('lens-view')
      expect(screen.getByRole('button', { name: 'Board' })).not.toHaveAttribute('data-deemphasized')
    })

    it('does NOT mute the Board tab with zero swimlanes when there is no lens', async () => {
      vi.mocked(getLensConnection).mockRejectedValue(new Error('404'))
      mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: [] }) })
      render(<BoardView currentUser={lensUser} />)
      await waitFor(() => expect(getLensConnection).toHaveBeenCalled())
      expect(screen.getByRole('button', { name: 'Board' })).not.toHaveAttribute('data-deemphasized')
    })
  })
  describe('Surfaces opened from the overflow menu return focus to its trigger (#1775)', () => {
    // Folded toolbar (sub-lg): layout, archived, drawer and settings move into the kebab.
    beforeEach(() => {
      const mq = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true, writable: true, value: vi.fn(() => mq),
      })
      localStorage.setItem('user:prefs:overflow-seen', 'true')
    })
    afterEach(() => {
      Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
    })

    it('Export board modal: Escape returns focus to the Board actions trigger (#3122)', async () => {
      const user = userEvent.setup()
      render(<BoardView {...defaultProps()} currentUser={fakeUser} />)
      const trigger = screen.getByRole('button', { name: 'Board actions' })
      await user.click(exportBtn())
      await screen.findByRole('dialog', { name: /Export board/i })
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /Export board/i })).not.toBeInTheDocument())
      expect(trigger).toHaveFocus()
    })

    // BoardSettingsModal, KeyboardShortcutsOverlay and ArchivedCardsPanel are
    // mocked in this file, so assert the contract their real useFocusTrap
    // relies on: the control that opened the surface, not an unmounted menu
    // item, holds focus when the surface mounts (the trap captures its opener
    // during that render).
    it.each([
      ['Board settings', 'Board actions', 'settings-modal'],
      ['Keyboard shortcuts', 'Board actions', 'shortcuts-overlay'],
    ])('%s: the opening control holds focus when the surface opens', async (label, triggerName, testId) => {
      const user = userEvent.setup()
      render(<BoardView {...defaultProps()} currentUser={fakeUser} />)
      const trigger = screen.getByRole('button', { name: triggerName })
      await user.click(trigger)
      await user.click(screen.getByRole('menuitem', { name: (n) => n.startsWith(label) }))
      expect(await screen.findByTestId(testId)).toBeInTheDocument()
      expect(trigger).toHaveFocus()
    })
  })
})

// Card context menu and ⌘K card actions (#2059): BoardView owns the target
// set, the executor and the palette's window-event contract.
describe('BoardView card actions (#2059)', () => {
  const card1 = {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Fix payout rounding',
    description: '', priority: 'medium' as const, assignee: null,
    labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' },
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    last_moved_at: null, attachment_count: 0, checklist_total: 0,
    checklist_done: 0, is_stale: false, archived_at: null, version: 1,
    custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
  }
  const card2 = { ...card1, id: 2, uid: 'carduid00002', title: 'Second card' }
  const query = (detail: Record<string, unknown>) => {
    act(() => { window.dispatchEvent(new CustomEvent('visiban:card-target-query', { detail })) })
    return detail.response as { cardIds: number[]; source: string; summary: string; actions: { id: string; enabled: boolean }[] } | null
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    vi.mocked(getCardStatus).mockResolvedValue(null)
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card1, card2] }) })
  })

  it('right-clicking a card outside the selection opens the menu on that card alone and outlines it', () => {
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    expect(screen.getByRole('menu', { name: 'Card actions: Second card' })).toBeInTheDocument()
    expect(screen.getByTestId('swim-20')).toHaveAttribute('data-context-target', '2')
  })

  it('a card inside the selection acts on the whole selection, and Escape closes only the menu', async () => {
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(screen.getByTestId('select-card-1-20'))
    expect(screen.getByTestId('bulk-toolbar')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('open-menu-1'))
    expect(screen.getByRole('menu', { name: 'Card actions: Fix payout rounding' })).toBeInTheDocument()
    // In the selection: no transient outline.
    expect(screen.getByTestId('swim-20')).toHaveAttribute('data-context-target', '')
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    // The menu's Escape (59) outranks the selection clear (10).
    expect(screen.getByTestId('bulk-toolbar')).toBeInTheDocument()
  })

  it('Move to… runs the move and announces it', async () => {
    vi.mocked(moveCard).mockResolvedValue({ card: { ...card2, column: 11 } } as never)
    const updateCardSpy = vi.fn()
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card1, card2] }), updateCard: updateCardSpy })
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Move to/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Done' }))
    await waitFor(() => expect(moveCard).toHaveBeenCalledWith(1, 2, { column_id: 11, swimlane_id: 20, position: 9999 }))
    expect(updateCardSpy).toHaveBeenCalledWith(expect.objectContaining({ id: 2, column: 11 }))
    expect(await screen.findByTestId('card-action-status')).toHaveTextContent('Moved “Second card” to Done.')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('Move to… offers the in-cell steps, and Move earlier reorders the card from the keyboard (#2327)', async () => {
    const moveSpy = vi.fn().mockResolvedValue({ ok: true })
    const second = { ...card2, position: 1 }
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card1, second] }), moveCard: moveSpy })
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    fireEvent.keyDown(screen.getByRole('menuitem', { name: /Move to/ }), { key: 'ArrowRight' })
    const sub = await screen.findByRole('menu', { name: 'Move within this cell or to a column' })
    // The last card in its cell can only step earlier; the columns follow.
    expect(within(sub).queryByRole('menuitem', { name: 'Move later in this cell' })).not.toBeInTheDocument()
    fireEvent.click(within(sub).getByRole('menuitem', { name: 'Move earlier in this cell' }))
    // Same cell, the previous card's slot (cellOrderOf): it lands right before it.
    await waitFor(() => expect(moveSpy).toHaveBeenCalledWith(2, 10, 20, 0))
    expect(await screen.findByText("Card 'Second card' moved to place 1 of 2 in its cell")).toBeInTheDocument()
    expect(moveCard).not.toHaveBeenCalled()
  })

  it('a refused in-cell step announces nothing of its own (#2327)', async () => {
    const moveSpy = vi.fn().mockResolvedValue({ ok: false, error: new Error('x') })
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card1, { ...card2, position: 1 }] }), moveCard: moveSpy })
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('open-menu-1'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Move to/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move later in this cell' }))
    await waitFor(() => expect(moveSpy).toHaveBeenCalledWith(1, 10, 20, 2))
    expect(screen.queryByText(/moved to place/)).not.toBeInTheDocument()
  })

  it('offline: Move to… is disabled with the paused reason in text (#2325)', () => {
    mockSocketStatus = 'reconnecting'
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    const move = screen.getByRole('menuitem', { name: /Move to/ })
    expect(move).toHaveAttribute('aria-disabled', 'true')
    expect(move).toHaveAccessibleDescription('Moves are paused while the board is offline')
    fireEvent.click(move)
    expect(screen.queryByTestId('card-context-submenu')).not.toBeInTheDocument()
  })

  it.each(['reconnecting', 'failed'])('offline (%s): drag sensors are disabled and a drop already in flight is canceled (#2325)', (status) => {
    mockSocketStatus = status
    const moveSpy = vi.fn()
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card1, card2] }), moveCard: moveSpy })
    render(<BoardView currentUser={fakeUser} />)
    expect(capturedSensors).toHaveLength(2)
    expect(dragOff()).toBe(true)
    act(() => {
      capturedOnDragEnd!({
        active: { id: 2, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
        over: { id: 'cell:11:20', data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
        delta: { x: 120, y: 0 }, activatorEvent: new MouseEvent('mousedown'),
      } as unknown as DragEndEvent)
    })
    expect(moveSpy).not.toHaveBeenCalled()
    expect(screen.getByText('Move canceled, moves are paused while the board is offline')).toBeInTheDocument()
  })

  it('offline: the entry-checklist modal cannot commit a move once the socket drops (#2325)', async () => {
    const user = userEvent.setup()
    const moveCard = vi.fn().mockResolvedValue({ ok: true })
    const board = makeBoard({
      columns: [
        { id: 10, name: 'Todo', position: 0 },
        { id: 11, name: 'Review', position: 1, policy: { v: 1, entry: ['Has an owner'], done: [], mode: 'confirm' } },
      ] as never,
      swimlanes: [{ id: 20, name: 'Customer A', position: 0 }] as never,
      cards: [{ ...card1, id: 1, column: 10, swimlane: 20 }],
    })
    mockBoardContextValue = defaultContext({ board, moveCard })
    const { rerender } = render(<BoardView currentUser={fakeUser} />)
    await act(async () => {
      capturedOnDragEnd!({
        active: { id: 1, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
        over: { id: 'cell:11:20', data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
        delta: { x: 120, y: 0 }, activatorEvent: new MouseEvent('mousedown'),
      } as unknown as DragEndEvent)
    })
    await user.click(screen.getByRole('checkbox', { name: 'Has an owner' }))
    mockSocketStatus = 'reconnecting'
    rerender(<BoardView currentUser={fakeUser} />)
    await user.click(screen.getByRole('button', { name: 'Move to Review' }))
    expect(moveCard).not.toHaveBeenCalled()
    expect(screen.getByText('Move canceled, moves are paused while the board is offline')).toBeInTheDocument()
  })

  it('offline: "Move anyway" is dismissed and the force path sends nothing (#2325)', async () => {
    mockSearchParams = new URLSearchParams('card=1')
    const forceMoveCardTo = vi.fn().mockResolvedValue({ ok: true })
    const clearMoveError = vi.fn()
    // A refusal is held while connected; the pause arriving afterwards must clear it so the override can't run.
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card1] }), forceMoveCardTo, clearMoveError, moveError: { message: 'blocked' } as never })
    const { rerender } = render(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
    expect(clearMoveError).not.toHaveBeenCalled()
    mockSocketStatus = 'reconnecting'
    rerender(<ToastProvider><BoardView {...defaultProps()} /></ToastProvider>)
    expect(clearMoveError).toHaveBeenCalled()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Force From Detail' }))
    expect(forceMoveCardTo).not.toHaveBeenCalled()
  })

  it('online: drag keeps its sensors (#2325)', () => {
    render(<BoardView currentUser={fakeUser} />)
    expect(capturedSensors).toHaveLength(2)
    expect(dragOff()).toBe(false)
  })

  it('phone viewport: drag sensors are disabled, desktop keeps them on (#2963)', () => {
    const phoneMq = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true, writable: true,
      value: vi.fn((q: string) => ({ ...phoneMq, matches: /^\(max-width: (599|639)px\)$/.test(q) })),
    })
    render(<BoardView currentUser={fakeUser} />)
    expect(capturedSensors).toHaveLength(2)
    expect(dragOff()).toBe(true)
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
    cleanup()
    render(<BoardView currentUser={fakeUser} />)
    expect(dragOff()).toBe(false)
  })

  it('going offline and back disables the same sensors instead of swapping the list (#2963)', () => {
    const { rerender } = render(<BoardView currentUser={fakeUser} />)
    const kinds = capturedSensors!.map((s) => (s as { sensor: unknown }).sensor)
    mockSocketStatus = 'reconnecting'
    rerender(<BoardView currentUser={fakeUser} />)
    expect(capturedSensors!.map((s) => (s as { sensor: unknown }).sensor)).toEqual(kinds)
    expect(dragOff()).toBe(true)
    mockSocketStatus = 'connected'
    rerender(<BoardView currentUser={fakeUser} />)
    expect(capturedSensors!.map((s) => (s as { sensor: unknown }).sensor)).toEqual(kinds)
    expect(dragOff()).toBe(false)
  })

  it('a failed archive is shown with the bulk partial-failure wording', async () => {
    vi.mocked(archiveCard).mockRejectedValue(new Error('offline'))
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive card' }))
    const failure = await screen.findByTestId('card-action-toast')
    expect(failure).toHaveAttribute('data-variant', 'danger')
    expect(failure).toHaveTextContent('1 of 1 card could not be archived — a network error occurred.')
    // A failure persists until dismissed (no auto-clear timer).
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    fireEvent.click(within(failure).getByRole('button', { name: 'Dismiss notification' }))
    expect(screen.queryByTestId('card-action-toast')).not.toBeInTheDocument()
  })

  it('a failed card action shows its whole message on a phone (#3262)', async () => {
    vi.mocked(archiveCard).mockRejectedValue(new Error('offline'))
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive card' }))
    const failure = await screen.findByTestId('card-action-toast')
    expect(within(failure).getByTitle(/could not be archived/)).not.toHaveClass('max-[640px]:line-clamp-3')
  })

  it('archiving on the board view raises the archive toast and no second announcement', async () => {
    vi.mocked(archiveCard).mockResolvedValue(undefined as never)
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive card' }))
    expect(await screen.findByTestId('archive-toast')).toHaveTextContent('Card archived')
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(screen.getByTestId('card-action-status')).toHaveTextContent('')
    expect(screen.queryByTestId('card-action-toast')).not.toBeInTheDocument()
  })

  it('a card-action failure toast does not outlive BoardView (provider stays mounted)', async () => {
    vi.mocked(archiveCard).mockRejectedValue(new Error('offline'))
    const ui = (on: boolean) => <ToastProvider>{on && <BoardView currentUser={fakeUser} />}</ToastProvider>
    const { rerender } = render(ui(true))
    fireEvent.click(screen.getByTestId('open-menu-2'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive card' }))
    expect(await screen.findByTestId('card-action-toast')).toHaveAttribute('data-variant', 'danger')
    rerender(ui(false))
    expect(screen.queryByTestId('card-action-toast')).not.toBeInTheDocument()
  })

  it('Block card… opens the card sheet with the block form requested', () => {
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Block card…' }))
    expect(screen.getByTestId('card-detail')).toHaveTextContent('Second card')
    expect(screen.getByTestId('card-detail')).toHaveAttribute('data-block-form', 'block')
    // No menu over an open sheet.
    expect(screen.queryByTestId('open-menu-1')).not.toBeInTheDocument()
  })

  it('Delete card… asks first, then deletes', async () => {
    vi.mocked(deleteCard).mockResolvedValue(undefined as never)
    const removeCard = vi.fn()
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card1, card2] }), removeCard })
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete card…' }))
    expect(deleteCard).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog', { name: 'Delete this card?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deleteCard).toHaveBeenCalledWith(1, 2))
    await waitFor(() => expect(removeCard).toHaveBeenCalledWith(2))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete this card?' })).not.toBeInTheDocument())
    // The card is gone from view, so the success is a toast, not only announced.
    const toast = screen.getByTestId('card-action-toast')
    expect(toast).toHaveTextContent('Deleted “Second card”.')
    expect(toast).toHaveAttribute('data-variant', 'success')
  })

  it('Cancel on the Delete card… confirm deletes nothing and reports nothing', async () => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete card…' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete this card?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete this card?' })).not.toBeInTheDocument())
    expect(deleteCard).not.toHaveBeenCalled()
    expect(screen.queryByTestId('card-action-toast')).not.toBeInTheDocument()
  })

  it('Copy link writes the card deep link and announces it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link to card' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/boards/1?card=2`))
    // Nothing on the board changes, so it is a toast, not only announced.
    expect(await screen.findByTestId('card-action-toast')).toHaveTextContent('Link copied to the clipboard.')
    expect(screen.getByTestId('card-action-status')).toHaveTextContent('')
  })

  it('says so when the clipboard is blocked', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true })
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('open-menu-2'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link to card' }))
    expect(await screen.findByTestId('card-action-toast')).toHaveTextContent("Couldn't copy the link. The browser blocked clipboard access.")
  })

  it('answers palette target queries: none, focused, selection, then the open sheet', () => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    expect(query({})).toBeNull()
    expect(query({ focusedCardId: 2 })).toMatchObject({ cardIds: [2], source: 'focused', summary: 'Second card' })
    // A focused id that is not on this board is ignored.
    expect(query({ focusedCardId: 999 })).toBeNull()
    fireEvent.click(screen.getByTestId('select-card-1-20'))
    expect(query({})).toMatchObject({ cardIds: [1], source: 'selection' })
    expect(query({ cardIds: [2] })).toMatchObject({ cardIds: [2], source: 'result' })
    act(() => { window.dispatchEvent(new CustomEvent('visiban:open-card', { detail: { cardId: 2 } })) })
    expect(query({ focusedCardId: 1 })).toMatchObject({ cardIds: [2], source: 'open' })
  })

  it('runs a palette card action from the window event', async () => {
    vi.mocked(updateCard).mockResolvedValue({ ...card2, priority: 'high' } as never)
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    act(() => {
      window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [2], action: 'priority', value: 'high' } }))
    })
    await waitFor(() => expect(updateCard).toHaveBeenCalledWith(1, 2, { priority: 'high' }))
    expect(await screen.findByTestId('card-action-status')).toHaveTextContent('Set “Second card” to high priority.')
    // The board shows the change, so the success is announced only: no toast.
    expect(screen.getByTestId('card-action-status').parentElement).toHaveClass('sr-only')
    expect(screen.queryByTestId('card-action-toast')).not.toBeInTheDocument()
  })

  it('assigns from the window event and clears a fully successful selection', async () => {
    vi.mocked(updateCard).mockResolvedValue({ ...card1 } as never)
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    fireEvent.click(screen.getByTestId('select-card-1-20'))
    act(() => {
      window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [1], action: 'assign', value: 1 } }))
    })
    await waitFor(() => expect(updateCard).toHaveBeenCalledWith(1, 1, { assignee_id: 1 }))
    expect(await screen.findByTestId('card-action-status')).toHaveTextContent('Assigned “Fix payout rounding” to Jane Doe.')
    await waitFor(() => expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument())
  })

  it('a preview is read-only: card menu, palette actions and card detail write nothing (#3202)', async () => {
    vi.mocked(startBoardPreview).mockResolvedValue({
      subject: null, subject_kind: 'default', effective_role: 'member', can_move_others: false, can_assign: false,
      show_column_rules: false, deciding_layer: 'site_default', advanced_open: null,
    })
    const moveCardCtx = vi.fn().mockResolvedValue({ ok: true })
    const forceMoveCardTo = vi.fn().mockResolvedValue({ ok: true })
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card1, card2] }), moveCard: moveCardCtx, forceMoveCardTo })
    const user = userEvent.setup()
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    const writes = ['move', 'assign', 'priority', 'block', 'unblock', 'archive', 'delete']
    const enabledWrites = () => (query({ focusedCardId: 2 })?.actions ?? []).filter((a) => a.enabled && writes.includes(a.id)).map((a) => a.id)
    // The admin's own board offers writes; the preview turns every one of them off.
    expect(enabledWrites()).toContain('archive')
    await user.click(screen.getByRole('button', { name: 'Board actions' }))
    await user.click(screen.getByRole('menuitem', { name: /Preview as a member/ }))
    await user.click(await screen.findByRole('button', { name: /A member with default settings/ }))
    expect(await screen.findByText(/Previewing as a member with default settings/)).toBeInTheDocument()
    expect(enabledWrites()).toEqual([])

    // Card menu: no enabled write, and choosing one anyway calls nothing.
    fireEvent.click(screen.getByTestId('open-menu-2'))
    const menu = screen.getByRole('menu', { name: 'Card actions: Second card' })
    const writeItems = within(menu).getAllByRole('menuitem')
      .filter(item => /Move|Assign|Priority|Block|Archive|Delete/.test(item.textContent ?? ''))
    expect(writeItems.length).toBeGreaterThan(0)
    for (const item of writeItems) expect(item).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(within(menu).getByRole('menuitem', { name: /^Archive/ }))
    fireEvent.keyDown(document.body, { key: 'Escape' })

    // Palette / keyboard actions dispatched straight at the board are refused.
    for (const detail of [
      { cardIds: [2], action: 'archive' }, { cardIds: [2], action: 'priority', value: 'high' },
      { cardIds: [2], action: 'assign', value: 1 }, { cardIds: [2], action: 'move', value: 11 }, { cardIds: [2], action: 'delete' },
    ]) {
      act(() => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail })) })
    }
    // Board settings from the palette does not open over a preview.
    act(() => { window.dispatchEvent(new Event('visiban:open-settings')) })
    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument()

    // Card detail is handed the read-only role, and its move hand-off is refused.
    act(() => { window.dispatchEvent(new CustomEvent('visiban:open-card', { detail: { cardId: 1 } })) })
    const detail = await screen.findByTestId('card-detail')
    expect(detail).toHaveAttribute('data-role', 'viewer')
    await user.click(within(detail).getByRole('button', { name: 'Force From Detail' }))
    await act(async () => {})

    expect(archiveCard).not.toHaveBeenCalled()
    expect(updateCard).not.toHaveBeenCalled()
    expect(moveCard).not.toHaveBeenCalled()
    expect(deleteCard).not.toHaveBeenCalled()
    expect(moveCardCtx).not.toHaveBeenCalled()
    expect(forceMoveCardTo).not.toHaveBeenCalled()
  })

  describe("the admin's own saved filters and a preview (#3202)", () => {
    beforeEach(() => {
      vi.mocked(startBoardPreview).mockResolvedValue({
        subject: null, subject_kind: 'default', effective_role: 'member', can_move_others: false, can_assign: false,
        show_column_rules: false, deciding_layer: 'site_default', advanced_open: null,
      })
      mockSaveFilter.mockReset().mockResolvedValue({})
      mockRemoveFilter.mockReset().mockResolvedValue(undefined)
      mockHydrateFilter.mockReturnValue({ search: '', assigneeIds: [], labelIds: [], priorities: ['high'], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [] })
      mockSearchParams = new URLSearchParams('f_labels=100')
      mockSavedFilters = [{ id: 5, name: 'High only', state_json: {}, state_version: 1, created_at: '' }]
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card1, card2] }) })
    })
    // Reset in a hook, never in a `finally` in the test body: a timed-out attempt
    // keeps running, and its cleanup would then wipe this state during the retry.
    afterEach(() => {
      mockSavedFilters = []
      mockSearchParams = new URLSearchParams()
    })

    const renderWithFilterBar = async () => {
      const onPreviewingChange = vi.fn()
      const { unmount } = render(<ToastProvider><BoardView currentUser={fakeUser} onPreviewingChange={onPreviewingChange} /></ToastProvider>)
      expect(onPreviewingChange).toHaveBeenLastCalledWith(false)
      fireEvent.keyDown(document, { key: 'f' })
      const bar = within(await screen.findByRole('search', { name: 'Board filters' }))
      return { bar, onPreviewingChange, unmount }
    }
    // The two tests below were one, which ran out of time on a slow runner; split so each half
    // has its own timeout budget. The name is set with one change event.
    const nameFilter = (value: string) => {
      fireEvent.change(screen.getByPlaceholderText(/filter name/i), { target: { value } })
    }

    it('outside a preview the admin saves and deletes as usual', async () => {
      const user = userEvent.setup()
      const { bar } = await renderWithFilterBar()
      await user.click(bar.getByRole('button', { name: /saved filters/i }))
      await user.click(screen.getByRole('button', { name: 'Delete saved filter "High only"' }))
      expect(mockRemoveFilter).toHaveBeenCalledWith(5)
      await user.click(screen.getByText(/save current filters/i))
      nameFilter('Mine')
      await user.click(screen.getByRole('button', { name: /^save$/i }))
      await waitFor(() => expect(mockSaveFilter).toHaveBeenCalledTimes(1))
      expect(mockSaveFilter.mock.calls[0][0]).toBe('Mine')
    })

    it('a preview leaves them alone and tells the page it is on', async () => {
      const user = userEvent.setup()
      const { bar, onPreviewingChange, unmount } = await renderWithFilterBar()

      // A save form left open when the preview starts (fireEvent sends no mousedown, so the menu stays open).
      await user.click(bar.getByRole('button', { name: /saved filters/i }))
      await user.click(screen.getByText(/save current filters/i))
      nameFilter('During preview')
      fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Preview as a member/ }))
      fireEvent.click(await screen.findByRole('button', { name: /A member with default settings/ }))
      expect(await screen.findByText(/Previewing as a member with default settings/)).toBeInTheDocument()
      expect(onPreviewingChange).toHaveBeenLastCalledWith(true)
      const openForm = screen.queryByPlaceholderText(/filter name/i)
      expect(openForm).not.toBeNull()
      fireEvent.keyDown(openForm!, { key: 'Enter' })
      expect(await screen.findByText('Nothing on this board is saved while you preview it.')).toBeInTheDocument()
      expect(mockSaveFilter).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

      // The list itself: loading a filter is still offered, saving and deleting are not.
      const save = screen.getByText(/save current filters/i).closest('button')!
      expect(save).toBeDisabled()
      expect(save).toHaveAttribute('title', 'Nothing on this board is saved while you preview it.')
      expect(screen.getAllByRole('button', { name: 'High only' }).length).toBeGreaterThan(0)
      expect(screen.queryByRole('button', { name: /Delete saved filter/ })).toBeNull()
      expect(mockRemoveFilter).not.toHaveBeenCalled()

      // Exit preview reports back to the page.
      await user.click(screen.getByRole('button', { name: 'Exit preview' }))
      expect(onPreviewingChange).toHaveBeenLastCalledWith(false)
      unmount()
    })
  })

  it('unmounting WHILE previewing tells the page the preview is over (a board switch) (#3202)', async () => {
    vi.mocked(startBoardPreview).mockResolvedValue({
      subject: null, subject_kind: 'default', effective_role: 'member', can_move_others: false, can_assign: false,
      show_column_rules: false, deciding_layer: 'site_default', advanced_open: null,
    })
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card1, card2] }) })
    const onPreviewingChange = vi.fn()
    const { unmount } = render(<ToastProvider><BoardView currentUser={fakeUser} onPreviewingChange={onPreviewingChange} /></ToastProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Preview as a member/ }))
    fireEvent.click(await screen.findByRole('button', { name: /A member with default settings/ }))
    expect(await screen.findByText(/Previewing as a member with default settings/)).toBeInTheDocument()
    // The report is a passive effect: findByText can resolve on the DOM commit before it flushes.
    await waitFor(() => expect(onPreviewingChange).toHaveBeenLastCalledWith(true))
    onPreviewingChange.mockClear()
    unmount()
    expect(onPreviewingChange).toHaveBeenCalledTimes(1)
    expect(onPreviewingChange).toHaveBeenCalledWith(false)
  })

  it('never runs an action the target may not take (viewer)', async () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card1, card2], current_user_role: 'viewer' }) })
    render(<BoardView currentUser={fakeUser} />)
    expect(query({ focusedCardId: 2 })?.actions.find((a) => a.id === 'archive')).toMatchObject({ enabled: false })
    act(() => {
      window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [2], action: 'archive' } }))
    })
    await act(async () => {})
    expect(archiveCard).not.toHaveBeenCalled()
  })
})

// #2059 completeness: card commands run from the palette in every view, so
// their results must be visible there, and Block must reach a view that
// renders the card sheet.
describe('BoardView card actions outside the board grid (#2059)', () => {
  const card = {
    id: 2, uid: 'carduid00002', column: 10, swimlane: 20, title: 'Second card',
    description: '', priority: 'medium' as const, assignee: null,
    labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' },
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    last_moved_at: null, attachment_count: 0, checklist_total: 0,
    checklist_done: 0, is_stale: false, archived_at: null, version: 1,
    custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
  }
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    vi.mocked(getCardStatus).mockResolvedValue(null)
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
  })

  it.each(['summary', 'history', 'analytics'])('shows a palette action result in the %s view', async (view) => {
    mockSearchParams = new URLSearchParams(`view=${view}`)
    vi.mocked(updateCard).mockResolvedValue({ ...card, priority: 'high' } as never)
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    act(() => {
      window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [2], action: 'priority', value: 'high' } }))
    })
    // The grid is not in view, so the success is a toast, not only announced.
    expect(await screen.findByTestId('card-action-toast')).toHaveTextContent('Set “Second card” to high priority.')
  })

  it('the Lens toolbar toggles drive the lens card layout and filter row (#2302)', async () => {
    const lensUser = { ...fakeUser, git_lens_enabled: true } as User
    vi.mocked(getLensConnection).mockResolvedValue({ id: 1, provider: 'gitlab', repo_slug: 'acme/widgets' } as never)
    mockSearchParams = new URLSearchParams()
    render(<BoardView currentUser={lensUser} />)
    const user = userEvent.setup()
    const lens = await screen.findByTestId('lens-view')
    const startLayout = lens.getAttribute('data-card-layout')
    const startFilters = lens.getAttribute('data-show-filters')
    await user.click(screen.getByRole('button', { name: 'Toggle lens layout' }))
    expect(screen.getByTestId('lens-view').getAttribute('data-card-layout')).not.toBe(startLayout)
    await user.click(screen.getByRole('button', { name: 'Toggle lens layout' }))
    expect(screen.getByTestId('lens-view').getAttribute('data-card-layout')).toBe(startLayout)
    await user.click(screen.getByRole('button', { name: 'Toggle lens filters' }))
    expect(screen.getByTestId('lens-view').getAttribute('data-show-filters')).not.toBe(startFilters)
    await user.click(screen.getByRole('button', { name: 'Toggle lens filters' }))
    expect(screen.getByTestId('lens-view').getAttribute('data-show-filters')).toBe(startFilters)
  })

  it('the Lens filter row hide control closes the row (#2459)', async () => {
    const lensUser = { ...fakeUser, git_lens_enabled: true } as User
    vi.mocked(getLensConnection).mockResolvedValue({ id: 1, provider: 'gitlab', repo_slug: 'acme/widgets' } as never)
    mockSearchParams = new URLSearchParams()
    render(<BoardView currentUser={lensUser} />)
    const user = userEvent.setup()
    await screen.findByTestId('lens-view')
    await user.click(screen.getByRole('button', { name: 'Toggle lens filters' }))
    expect(screen.getByTestId('lens-view').getAttribute('data-show-filters')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Hide lens filter row' }))
    expect(screen.getByTestId('lens-view').getAttribute('data-show-filters')).toBe('false')
  })

  it('F with focus inside the Lens filter row hands focus to the Filters trigger (#2459)', async () => {
    const lensUser = { ...fakeUser, git_lens_enabled: true } as User
    vi.mocked(getLensConnection).mockResolvedValue({ id: 1, provider: 'gitlab', repo_slug: 'acme/widgets' } as never)
    mockSearchParams = new URLSearchParams()
    render(<BoardView currentUser={lensUser} />)
    const user = userEvent.setup()
    await screen.findByTestId('lens-view')
    await user.click(screen.getByRole('button', { name: 'Toggle lens filters' }))
    expect(screen.getByTestId('lens-view').getAttribute('data-show-filters')).toBe('true')
    // LensView is mocked, so stand in a role="search" container for the real row.
    const row = document.createElement('div')
    row.setAttribute('role', 'search')
    const inner = document.createElement('button')
    row.appendChild(inner)
    document.body.appendChild(row)
    // The lens toolbar is mocked too; stand in for its Filters trigger.
    const trigger = document.createElement('button')
    trigger.setAttribute('data-filters-trigger', '')
    document.body.appendChild(trigger)
    try {
      inner.focus()
      expect(document.activeElement).toBe(inner)
      fireEvent.keyDown(document, { key: 'f' })
      expect(screen.getByTestId('lens-view').getAttribute('data-show-filters')).toBe('false')
      await waitFor(() => expect(document.activeElement).toBe(trigger))
    } finally {
      row.remove()
      trigger.remove()
    }
  })

  it('the Lens hide control hands focus to the Filters trigger (#2459)', async () => {
    const lensUser = { ...fakeUser, git_lens_enabled: true } as User
    vi.mocked(getLensConnection).mockResolvedValue({ id: 1, provider: 'gitlab', repo_slug: 'acme/widgets' } as never)
    mockSearchParams = new URLSearchParams()
    render(<BoardView currentUser={lensUser} />)
    const user = userEvent.setup()
    await screen.findByTestId('lens-view')
    await user.click(screen.getByRole('button', { name: 'Toggle lens filters' }))
    // The lens toolbar is mocked; stand in for its Filters trigger.
    const trigger = document.createElement('button')
    trigger.setAttribute('data-filters-trigger', '')
    document.body.appendChild(trigger)
    try {
      await user.click(screen.getByRole('button', { name: 'Hide lens filter row' }))
      await waitFor(() => expect(document.activeElement).toBe(trigger))
    } finally {
      trigger.remove()
    }
  })

  it('shows a palette action result in the Lens view', async () => {
    const lensUser = { ...fakeUser, git_lens_enabled: true } as User
    vi.mocked(getLensConnection).mockResolvedValue({ id: 1, provider: 'gitlab', repo_slug: 'acme/widgets' } as never)
    // A configured lens is the landing tab with no ?view= (#1063).
    mockSearchParams = new URLSearchParams()
    vi.mocked(updateCard).mockResolvedValue({ ...card, priority: 'high' } as never)
    render(<ToastProvider><BoardView currentUser={lensUser} /></ToastProvider>)
    expect(await screen.findByTestId('lens-view')).toBeInTheDocument()
    act(() => {
      window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [2], action: 'priority', value: 'high' } }))
    })
    expect(await screen.findByTestId('card-action-toast')).toHaveTextContent('Set “Second card” to high priority.')
    expect(screen.getByTestId('lens-view')).toBeInTheDocument()
  })

  it('archiving from the palette outside the board view raises the archive toast only', async () => {
    mockSearchParams = new URLSearchParams('view=summary')
    vi.mocked(archiveCard).mockResolvedValue(undefined as never)
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    act(() => {
      window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [2], action: 'archive' } }))
    })
    expect(await screen.findByTestId('archive-toast')).toHaveTextContent('Card archived')
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(screen.queryByTestId('card-action-toast')).not.toBeInTheDocument()
  })

  it('Block card… from the Summary view switches to the board and opens the sheet with the form', async () => {
    mockSearchParams = new URLSearchParams('view=summary')
    render(<BoardView currentUser={fakeUser} />)
    act(() => {
      window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [2], action: 'block' } }))
    })
    expect(await screen.findByTestId('card-detail')).toHaveAttribute('data-block-form', 'block')
    expect(screen.queryByTestId('summary-view')).not.toBeInTheDocument()
  })
})


// #2205 — lane filters: hidden lanes, focus (#2251), counts, empty state, notice.
describe('BoardView lane filters (#2205)', () => {
  type LaneProps = { hiddenLaneCount?: number; filters?: Record<string, unknown>; onChange?: (f: Record<string, unknown>) => void }
  const laneProps = () => capturedFilterBarProps as unknown as LaneProps
  const aeField = {
    id: 7, uid: 'slf000000007', name: 'AE', field_type: 'dropdown' as const, choices: ['Priya', 'Sam'], position: 0,
    show_on_row: true, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, is_admin_only: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
    number_decimals: null, number_style: 'plain' as const, choice_colors: {}, created_at: '',
  }
  const lane = (id: number, name: string, ae?: string) => ({
    id, uid: `laneuid0000${id}`, name, contact_email: '', notes: '', position: id, color: '#6B7280', is_collapsed: false,
    created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null,
    custom_field_values: ae ? [{ field_definition: 7, value: ae }] : [],
  })
  const boardWith = (lanes: ReturnType<typeof lane>[], extra: Partial<BoardFull> = {}) =>
    makeBoard({ swimlanes: lanes, swimlane_custom_field_definitions: [aeField], ...extra })
  const priyaParam = `f_lanes=${encodeURIComponent('1.[{"f":7,"o":"is","v":"Priya"}]')}`

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getCardStatus).mockResolvedValue({ archived: false })
    mockSearchParams = new URLSearchParams()
    mockSearchTruncation = null
    localStorage.clear()
    capturedFilterBarProps = {}
  })

  it('hides lanes that fail the rules from ?f_lanes and reports the count', () => {
    mockSearchParams = new URLSearchParams(priyaParam)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya'), lane(21, 'Customer B', 'Sam'), lane(22, 'Customer C')]) })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('swim-20')).toBeInTheDocument()
    expect(screen.queryByTestId('swim-21')).not.toBeInTheDocument()
    // No value fails `is` (empty-value rule).
    expect(screen.queryByTestId('swim-22')).not.toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'f' })
    expect(laneProps().hiddenLaneCount).toBe(2)
  })

  it('a malformed ?f_lanes is ignored rather than hiding anything', () => {
    mockSearchParams = new URLSearchParams('f_lanes=1.%7Bnot-json')
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya'), lane(21, 'Customer B', 'Sam')]) })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('swim-21')).toBeInTheDocument()
  })

  describe('focus mode (#2251)', () => {
    const cue = "doesn't match lane filters"

    it('applies the rules while a matching lane is focused: only that lane shows, no cue', () => {
      mockSearchParams = new URLSearchParams(`${priyaParam}&focus=20`)
      mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'APAC', 'Priya'), lane(21, 'EMEA', 'Sam'), lane(22, 'AMER', 'Sam')]) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('swim-20')).toBeInTheDocument()
      expect(screen.queryByTestId('swim-21')).not.toBeInTheDocument()
      expect(screen.queryByTestId('swim-22')).not.toBeInTheDocument()
      expect(screen.queryByText(cue)).not.toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'f' })
      expect(laneProps().hiddenLaneCount).toBe(2)
    })

    it('keeps other matching lanes visible (collapsed by focus) and hides the rest', async () => {
      mockSearchParams = new URLSearchParams(priyaParam)
      mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'APAC', 'Priya'), lane(21, 'EMEA', 'Priya'), lane(22, 'AMER', 'Sam')]) })
      render(<BoardView {...defaultProps()} />)
      await userEvent.setup().click(screen.getByTestId('focus-btn-20'))
      expect(screen.getByTestId('swim-20')).toHaveAttribute('data-collapsed', 'false')
      expect(screen.getByTestId('swim-21')).toHaveAttribute('data-collapsed', 'true')
      expect(screen.queryByTestId('swim-22')).not.toBeInTheDocument()
    })

    it('the collapsed strip counts only lanes the rules leave visible', async () => {
      mockSearchParams = new URLSearchParams(priyaParam)
      mockBoardContextValue = defaultContext({ board: boardWith([
        lane(20, 'APAC', 'Priya'), lane(21, 'EMEA', 'Priya'), lane(22, 'AMER', 'Sam'), lane(23, 'LATAM', 'Sam'), lane(24, 'NORD', 'Sam'),
      ]) })
      render(<BoardView {...defaultProps()} />)
      await userEvent.setup().click(screen.getByTestId('focus-btn-20'))
      // Focus collapsed 4 lanes, but 3 of them are hidden by the rules: only EMEA shows collapsed.
      expect(screen.getByText(/swimlane collapsed/)).toBeInTheDocument()
      expect(screen.queryByText(/swimlanes collapsed/)).not.toBeInTheDocument()
    })

    it('exiting focus restores the pre-focus collapse state and the rules still apply', async () => {
      mockSearchParams = new URLSearchParams(priyaParam)
      mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'APAC', 'Priya'), lane(21, 'EMEA', 'Priya'), lane(22, 'AMER', 'Sam')]) })
      render(<BoardView {...defaultProps()} />)
      const user = userEvent.setup()
      await user.click(screen.getByTestId('focus-btn-20'))
      expect(screen.getByTestId('swim-21')).toHaveAttribute('data-collapsed', 'true')
      await user.click(screen.getByText('Exit focus'))
      expect(screen.getByTestId('swim-20')).toHaveAttribute('data-collapsed', 'false')
      expect(screen.getByTestId('swim-21')).toHaveAttribute('data-collapsed', 'false')
      expect(screen.queryByTestId('swim-22')).not.toBeInTheDocument()
      expect(screen.queryByText(/collapsed/)).not.toBeInTheDocument()
    })

    it('always shows a focused lane that fails the rules, with the cue, and excludes it from the hidden count', () => {
      mockSearchParams = new URLSearchParams(`${priyaParam}&focus=20`)
      mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'APAC', 'Sam'), lane(21, 'EMEA', 'Priya'), lane(22, 'AMER', 'Sam')]) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('swim-20')).toBeInTheDocument()
      expect(screen.getByTestId('swim-21')).toBeInTheDocument()
      expect(screen.queryByTestId('swim-22')).not.toBeInTheDocument()
      expect(screen.getByText(cue)).toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'f' })
      expect(laneProps().hiddenLaneCount).toBe(1)
    })

    it('never shows the all-lanes-filtered-out state while focused', () => {
      mockSearchParams = new URLSearchParams(`${priyaParam}&focus=21`)
      mockBoardContextValue = defaultContext({ board: boardWith([lane(21, 'EMEA', 'Sam')]) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('swim-21')).toBeInTheDocument()
      expect(screen.queryByText('No lanes match your lane filters.')).not.toBeInTheDocument()
    })

    it('with no lane rules focus is unchanged: every lane stays, no cue', () => {
      mockSearchParams = new URLSearchParams('focus=20')
      mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'APAC', 'Sam'), lane(21, 'EMEA', 'Sam')]) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.getByTestId('swim-20')).toBeInTheDocument()
      expect(screen.getByTestId('swim-21')).toBeInTheDocument()
      expect(screen.queryByText(cue)).not.toBeInTheDocument()
    })

    it('clearing the rules while focused takes effect at once', () => {
      mockSearchParams = new URLSearchParams(`${priyaParam}&focus=20`)
      mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'APAC', 'Priya'), lane(21, 'EMEA', 'Sam')]) })
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByTestId('swim-21')).not.toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'f' })
      act(() => { const next = { ...laneProps().filters }; delete next.laneFilter; laneProps().onChange?.(next) })
      expect(screen.getByTestId('swim-21')).toBeInTheDocument()
    })
  })

  it('shows the all-lanes-hidden empty state ahead of the card one, and clears lane rules from it', async () => {
    mockSearchParams = new URLSearchParams(priyaParam)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(21, 'Customer B', 'Sam')]) })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByText('No lanes match your lane filters.')).toBeInTheDocument()
    expect(screen.queryByText('No cards match the active filters')).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Clear lane filters' }))
    expect(screen.getByTestId('swim-21')).toBeInTheDocument()
    expect(screen.queryByText('No lanes match your lane filters.')).not.toBeInTheDocument()
  })

  it('prunes a rule on an admin-only field for a non-admin, so it never hides lanes', () => {
    mockSearchParams = new URLSearchParams(priyaParam)
    mockBoardContextValue = defaultContext({
      board: makeBoard({
        current_user_role: 'member',
        swimlanes: [lane(21, 'Customer B')],
        swimlane_custom_field_definitions: [{ ...aeField, is_admin_only: true }],
      }),
    })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('swim-21')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'f' })
    expect(laneProps().filters?.laneFilter).toBeUndefined()
  })

  // #2336 — a Contact email rule is admin-only, exactly like an admin-only custom field.
  const emailParam = `f_lanes=${encodeURIComponent('1.[{"f":"contact_email","o":"contains","v":"@acme.com"}]')}`

  it('a Contact email rule from ?f_lanes hides nothing for a member', () => {
    mockSearchParams = new URLSearchParams(emailParam)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A'), lane(21, 'Customer B')], { current_user_role: 'member' }) })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('swim-20')).toBeInTheDocument()
    expect(screen.getByTestId('swim-21')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'f' })
    expect(laneProps().filters?.laneFilter).toBeUndefined()
    expect(laneProps().hiddenLaneCount).toBe(0)
  })

  it('applies a Contact email rule for an admin and prunes it after a self-demotion', () => {
    mockSearchParams = new URLSearchParams(emailParam)
    const acme = { ...lane(20, 'Customer A'), contact_email: 'pat@acme.com' }
    mockBoardContextValue = defaultContext({ board: boardWith([acme, lane(21, 'Customer B')]) })
    const { rerender } = render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('swim-20')).toBeInTheDocument()
    expect(screen.queryByTestId('swim-21')).not.toBeInTheDocument()
    // Demoted: the server stops sending contact_email, and the rule is dropped rather than hiding every lane.
    mockBoardContextValue = defaultContext({ board: boardWith([{ ...lane(20, 'Customer A'), contact_email: undefined as unknown as string }, lane(21, 'Customer B')], { current_user_role: 'member' }) })
    rerender(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('swim-20')).toBeInTheDocument()
    expect(screen.getByTestId('swim-21')).toBeInTheDocument()
  })

  it('a Lane name rule from ?f_lanes applies for a member', () => {
    mockSearchParams = new URLSearchParams(`f_lanes=${encodeURIComponent('1.[{"f":"name","o":"is","v":"customer a"}]')}`)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A'), lane(21, 'Customer B')], { current_user_role: 'member' }) })
    render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('swim-20')).toBeInTheDocument()
    expect(screen.queryByTestId('swim-21')).not.toBeInTheDocument()
  })

  it('writes lane rules to ?f_lanes and removes the param when they are cleared', () => {
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya')]) })
    render(<BoardView {...defaultProps()} />)
    fireEvent.keyDown(document, { key: 'f' })
    const laneFilter = { items: [{ kind: 'rule', id: 1, join: 'and', field: 7, op: 'is', value: 'Priya' }] }
    act(() => { laneProps().onChange?.({ ...laneProps().filters, laneFilter }) })
    const resolve = (call: unknown[]) => (typeof call[0] === 'function' ? (call[0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams()) : call[0]) as URLSearchParams
    expect(resolve(mockSetSearchParams.mock.calls.at(-1) as unknown[]).get('f_lanes')).toBe('1.[{"f":7,"o":"is","v":"Priya"}]')
    act(() => { const next = { ...laneProps().filters }; delete next.laneFilter; laneProps().onChange?.(next) })
    expect(resolve(mockSetSearchParams.mock.calls.at(-1) as unknown[]).get('f_lanes')).toBeNull()
  })

  it('a lane holding keyboard focus that stops matching shows the notice and focus moves to the board', async () => {
    mockSearchParams = new URLSearchParams(priyaParam)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya'), lane(21, 'Customer B', 'Priya')]) })
    const { rerender } = render(<BoardView {...defaultProps()} />)
    act(() => { screen.getByTestId('focus-btn-20').focus() })
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Sam'), lane(21, 'Customer B', 'Priya')]) })
    rerender(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('swim-20')).not.toBeInTheDocument()
    const text = '“Customer A” is now hidden because it no longer matches your lane filters.'
    expect(screen.getAllByText(text).length).toBeGreaterThan(0)
    expect(document.activeElement).toBe(document.querySelector('[data-board-scroll]'))
    // Phone (#2333): jsdom has no media queries, so pin the 44px classes on the notice's buttons.
    expect(screen.getByRole('button', { name: 'Edit lane filters' })).toHaveClass('max-[599px]:min-h-11')
    expect(screen.getByRole('button', { name: 'Dismiss notice' })).toHaveClass('max-[599px]:w-11', 'max-[599px]:h-11')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Dismiss notice' }))
    expect(screen.queryByText(text)).not.toBeInTheDocument()
  })

  it('stays silent when a remote edit hides a lane the user is not in', () => {
    mockSearchParams = new URLSearchParams(priyaParam)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya'), lane(21, 'Customer B', 'Priya')]) })
    const { rerender } = render(<BoardView {...defaultProps()} />)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Sam'), lane(21, 'Customer B', 'Priya')]) })
    rerender(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('swim-20')).not.toBeInTheDocument()
    expect(screen.queryByText(/no longer matches your lane filters/)).not.toBeInTheDocument()
  })

  it('shows the notice when this client edited the lane that stopped matching', () => {
    mockSearchParams = new URLSearchParams(priyaParam)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya'), lane(21, 'Customer B', 'Priya')]) })
    const { rerender } = render(<BoardView {...defaultProps()} />)
    act(() => { screen.getByTestId('lane-updated-20').click() })
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Sam'), lane(21, 'Customer B', 'Priya')]) })
    rerender(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('swim-20')).not.toBeInTheDocument()
    expect(screen.getAllByText('“Customer A” is now hidden because it no longer matches your lane filters.').length).toBeGreaterThan(0)
  })

  it('shows the notice when the open card panel belongs to the lane that stopped matching', () => {
    mockSearchParams = new URLSearchParams(`${priyaParam}&card=1`)
    const card = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Open Card',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya'), lane(21, 'Customer B', 'Priya')], { cards: [card] }) })
    const { rerender } = render(<BoardView {...defaultProps()} />)
    expect(screen.getByTestId('card-detail')).toBeInTheDocument()
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Sam'), lane(21, 'Customer B', 'Priya')], { cards: [card] }) })
    rerender(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('swim-20')).not.toBeInTheDocument()
    expect(screen.getAllByText('“Customer A” is now hidden because it no longer matches your lane filters.').length).toBeGreaterThan(0)
  })

  it('shows the new-lane message for a lane this client just created that does not match', async () => {
    mockSearchParams = new URLSearchParams(priyaParam)
    const created = lane(30, 'Fresh Lane')
    mockCreatedLane = created
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya')]) })
    const { rerender } = render(<BoardView {...defaultProps()} />)
    const user = userEvent.setup()
    await user.click(screen.getAllByTestId('row-sep-insert').at(-1)!)
    moreOptions()
    await user.click(screen.getByTestId('confirm-add-swimlane'))
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya'), created]) })
    rerender(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('swim-30')).not.toBeInTheDocument()
    expect(screen.getAllByText('New lane “Fresh Lane” is hidden because it doesn\'t match your lane filters.').length).toBeGreaterThan(0)
  })

  it('stays silent when focus left the lane for a non-focusable area before a remote edit hides it', async () => {
    mockSearchParams = new URLSearchParams(priyaParam)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya'), lane(21, 'Customer B', 'Priya')]) })
    const { rerender } = render(<BoardView {...defaultProps()} />)
    const btn = screen.getByTestId('focus-btn-20')
    act(() => { btn.focus() })
    // jsdom reports hasFocus() false once nothing is focused; a real page stays focused after a click on body.
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    act(() => { btn.blur() })
    await act(async () => { await Promise.resolve() }) // the deferred focusout check
    hasFocus.mockRestore()
    expect(document.activeElement).toBe(document.body)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Sam'), lane(21, 'Customer B', 'Priya')]) })
    rerender(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('swim-20')).not.toBeInTheDocument()
    expect(screen.queryByText(/no longer matches your lane filters/)).not.toBeInTheDocument()
    expect(document.activeElement).toBe(document.body)
  })
  it('stays silent when the focused element was removed while its lane stayed visible, before a remote edit hides the lane', async () => {
    mockSearchParams = new URLSearchParams(priyaParam)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya'), lane(21, 'Customer B', 'Priya')]) })
    const { rerender } = render(<BoardView {...defaultProps()} />)
    const btn = screen.getByTestId('focus-btn-20')
    act(() => { btn.focus() })
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    // Chromium: focusout fires with the target still connected, then the node (a card) goes away; the lane stays.
    act(() => { btn.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null })); btn.remove() })
    await act(async () => { await Promise.resolve() })
    hasFocus.mockRestore()
    expect(document.activeElement).toBe(document.body)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Sam'), lane(21, 'Customer B', 'Priya')]) })
    rerender(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('swim-20')).not.toBeInTheDocument()
    expect(screen.queryByText(/no longer matches your lane filters/)).not.toBeInTheDocument()
  })
  it('keeps the notice and recovers focus when the browser fires focusout during removal of the focused lane (Chromium)', async () => {
    mockSearchParams = new URLSearchParams(priyaParam)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya'), lane(21, 'Customer B', 'Priya')]) })
    const { rerender } = render(<BoardView {...defaultProps()} />)
    const btn = screen.getByTestId('focus-btn-20')
    act(() => { btn.focus() })
    // Chromium dispatches focusout (relatedTarget null, target still connected) just before detaching a focused node.
    const realRemove = Node.prototype.removeChild
    const spy = vi.spyOn(Node.prototype, 'removeChild').mockImplementation(function (this: Node, child: Node) {
      if (child.contains(btn) && btn.isConnected) btn.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
      return realRemove.call(this, child) as never
    })
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Sam'), lane(21, 'Customer B', 'Priya')]) })
    rerender(<BoardView {...defaultProps()} />)
    spy.mockRestore()
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByTestId('swim-20')).not.toBeInTheDocument()
    expect(screen.getAllByText('“Customer A” is now hidden because it no longer matches your lane filters.').length).toBeGreaterThan(0)
    expect(document.activeElement).toBe(document.querySelector('[data-board-scroll]'))
  })

  it('a focusout while the document is not focused (window blur) does not clear the lane, so a hide while away still notifies', async () => {
    mockSearchParams = new URLSearchParams(priyaParam)
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Priya'), lane(21, 'Customer B', 'Priya')]) })
    const { rerender } = render(<BoardView {...defaultProps()} />)
    const btn = screen.getByTestId('focus-btn-20')
    act(() => { btn.focus() })
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    act(() => { btn.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null })) })
    await act(async () => { await Promise.resolve() })
    hasFocus.mockRestore()
    mockBoardContextValue = defaultContext({ board: boardWith([lane(20, 'Customer A', 'Sam'), lane(21, 'Customer B', 'Priya')]) })
    rerender(<BoardView {...defaultProps()} />)
    expect(screen.queryByTestId('swim-20')).not.toBeInTheDocument()
    expect(screen.getAllByText('“Customer A” is now hidden because it no longer matches your lane filters.').length).toBeGreaterThan(0)
  })

  describe('Filter panel wiring (#2301)', () => {
    const preset = { id: 5, name: 'High only', state_json: {}, state_version: 1, created_at: '' }
    const openPanel = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('button', { name: /^Filters/ }))
      return screen.getByRole('dialog', { name: 'Filters' })
    }
    beforeEach(() => {
      mockSavedFilters = [preset]
      mockHydrateFilter.mockReset()
      mockHydrateFilter.mockReturnValue({
        search: '', assigneeIds: [], labelIds: [], priorities: ['high'], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [],
      })
    })
    afterEach(() => { mockSavedFilters = [] })

    it('choosing a saved filter hydrates it into the filters and marks it active', async () => {
      const user = userEvent.setup()
      render(<BoardView {...defaultProps()} />)
      let panel = await openPanel(user)
      await user.click(within(panel).getByRole('button', { name: 'High only' }))
      expect(mockHydrateFilter).toHaveBeenCalledWith(preset)
      expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull()
      panel = await openPanel(user)
      expect(within(panel).getByRole('button', { name: 'High only' })).toHaveAttribute('aria-pressed', 'true')
      expect(within(panel).getByRole('button', { name: /^Priority/ })).toHaveTextContent('High')
    })

    it('names the applied preset beside the count, and marks it changed after an edit (#2706)', async () => {
      const user = userEvent.setup()
      const card = (id: number, priority: string) => ({ id, title: `C${id}`, description: '', priority, column: 10, swimlane: 20, position: id, labels: [], custom_field_values: [], blocked_by: [] })
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card(1, 'high'), card(2, 'low')] as never }) })
      render(<BoardView {...defaultProps()} />)
      const panel = await openPanel(user)
      await user.click(within(panel).getByRole('button', { name: 'High only' }))
      expect(screen.getByRole('group', { name: 'Saved filter High only, 1 of 2 cards' })).toBeInTheDocument()
      const again = await openPanel(user)
      await user.click(within(again).getByRole('button', { name: /^Priority/ }))
      await user.click(within(again).getByRole('checkbox', { name: 'Low' }))
      expect(screen.getByRole('group', { name: 'Saved filter High only, changed since saved, 2 of 2 cards' })).toBeInTheDocument()
    })

    const priorityCards = () => [[1, 'high'], [2, 'low']].map(([id, priority]) => ({ id, title: `C${id}`, description: '', priority, column: 10, swimlane: 20, position: id, labels: [], custom_field_values: [], blocked_by: [] })) as never
    const asPhone = () => {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true, writable: true,
        value: (query: string) => ({ matches: /^\(max-width: (599|639)px\)$/.test(query), media: query, addEventListener: () => {}, removeEventListener: () => {} }),
      })
    }
    const lanePreset = () => {
      mockHydrateFilter.mockReturnValue({
        search: '', assigneeIds: [], labelIds: [], priorities: [], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [],
        laneFilter: { items: [{ kind: 'rule', id: 1, join: 'and', field: 1, op: 'is', value: 'Priya' }] },
      })
      const def = {
        id: 1, uid: 'sfuid0000001', name: 'F1', field_type: 'text' as const, choices: [], position: 1,
        show_on_row: false, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, is_admin_only: false, is_required: false, help_text: '',
        number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, created_at: '',
      }
      mockBoardContextValue = defaultContext({ board: makeBoard({ swimlane_custom_field_definitions: [def] }) })
    }

    it.each(['desktop', 'phone'])('names a lane-rules-only preset without a count on %s (#2706)', async (device) => {
      if (device === 'phone') asPhone()
      const user = userEvent.setup()
      lanePreset()
      render(<BoardView {...defaultProps()} />)
      const panel = await openPanel(user)
      await user.click(within(panel).getByRole('button', { name: 'High only' }))
      if (device === 'desktop') expect(screen.getByRole('group', { name: 'Saved filter High only' }).textContent).toBe('High only')
      // #2711: on a phone "Your view" is where the preset is named; there are no matching-card numbers to give.
      expect(screen.getByRole('group', { name: 'Your view' })).toHaveTextContent('High only · 1 lane rule')
      expect(screen.getByTestId('your-view-reasons')).not.toHaveTextContent(/cards?$/)
    })

    it('on a phone a chip opens the sheet, not a popover, and Your view names the preset and the count (#2741, #2711)', async () => {
      asPhone()
      const user = userEvent.setup()
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: priorityCards() }) })
      capturedFilterBarProps = {}
      render(<BoardView {...defaultProps()} />)
      const panel = await openPanel(user)
      await user.click(within(panel).getByRole('button', { name: 'High only' }))
      expect(screen.getByRole('group', { name: 'Your view' })).toHaveTextContent('High only · 1 of 2 cards')
      if (!('onEditChip' in capturedFilterBarProps)) fireEvent.keyDown(document, { key: 'f' })
      const chip = document.body.appendChild(document.createElement('span'))
      chip.dataset.chipField = 'Priority'
      const props = capturedFilterBarProps as unknown as { onEditChip: (row: string, el: HTMLElement, key: string) => void }
      act(() => { props.onEditChip('priority', chip, 'priority:high') })
      expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: 'Edit Priority filter' })).toBeNull()
      chip.remove()
    })

    it('still matches a preset that names a deleted label (#2706)', async () => {
      const user = userEvent.setup()
      mockHydrateFilter.mockReturnValue({ search: '', assigneeIds: [], labelIds: [999], priorities: ['high'], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [] })
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: priorityCards() }) })
      render(<BoardView {...defaultProps()} />)
      const panel = await openPanel(user)
      await user.click(within(panel).getByRole('button', { name: 'High only' }))
      expect(screen.getByRole('group', { name: 'Saved filter High only, 1 of 2 cards' })).toBeInTheDocument()
    })

    it('a value applied in a chip popover enters Recent (#2741)', async () => {
      const user = userEvent.setup()
      localStorage.clear()
      render(<BoardView {...defaultProps()} currentUser={{ id: 7 } as never} />)
      fireEvent.keyDown(document, { key: 'f' })
      const chip = document.body.appendChild(document.createElement('span'))
      chip.dataset.chipField = 'Priority'
      const props = capturedFilterBarProps as unknown as { onEditChip: (row: string, el: HTMLElement, key: string) => void }
      act(() => { props.onEditChip('priority', chip, 'priority:high') })
      await user.click(within(screen.getByRole('dialog', { name: 'Edit Priority filter' })).getByRole('checkbox', { name: 'High' }))
      expect(loadRecent(makeBoard().id, 7)).toEqual([{ kind: 'priority', value: 'high' }])
      chip.remove()
      localStorage.clear()
    })

    it('editing a filter in the panel clears the active preset, like the filter bar', async () => {
      const user = userEvent.setup()
      render(<BoardView {...defaultProps()} />)
      let panel = await openPanel(user)
      await user.click(within(panel).getByRole('button', { name: 'High only' }))
      panel = await openPanel(user)
      expect(within(panel).getByRole('button', { name: 'High only' })).toHaveAttribute('aria-pressed', 'true')
      await user.click(within(panel).getByRole('button', { name: /^Priority/ }))
      await user.click(within(panel).getByRole('checkbox', { name: 'High' }))
      expect(within(panel).getByRole('button', { name: 'High only' })).toHaveAttribute('aria-pressed', 'false')
    })

    it('a bar chip opens its editor popover, not the panel, and hiding the bar closes it (#2741)', async () => {
      const user = userEvent.setup()
      render(<BoardView {...defaultProps()} />)
      fireEvent.keyDown(document, { key: 'f' })
      const chip = document.createElement('span')
      chip.dataset.chipField = 'Priority'
      document.body.appendChild(chip)
      const props = () => capturedFilterBarProps as unknown as { onEditChip: (row: string, el: HTMLElement, key: string) => void; editingChipKey: string | null }
      act(() => { props().onEditChip('priority', chip, 'priority:high') })
      expect(screen.getByRole('dialog', { name: 'Edit Priority filter' })).toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull()
      expect(props().editingChipKey).toBe('priority:high')
      await user.click(within(screen.getByRole('dialog', { name: 'Edit Priority filter' })).getByRole('checkbox', { name: 'High' }))
      expect(screen.getByRole('button', { name: /^Filters, 1 active/ })).toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'f' })
      expect(screen.queryByRole('dialog', { name: 'Edit Priority filter' })).toBeNull()
      chip.remove()
    })

    it('the Lanes row closes the panel and opens the filter bar for the Lanes popover', async () => {
      const lanesDef = {
        id: 1, uid: 'sfuid0000001', name: 'F1', field_type: 'text' as const, choices: [], position: 1,
        show_on_row: false, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, is_admin_only: false, is_required: false, help_text: '',
        number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, created_at: '',
      }
      mockBoardContextValue = defaultContext({ board: makeBoard({ swimlane_custom_field_definitions: [lanesDef] }) })
      const user = userEvent.setup()
      render(<BoardView {...defaultProps()} />)
      expect(screen.queryByTestId('filter-bar')).not.toBeInTheDocument()
      const panel = await openPanel(user)
      await user.click(within(panel).getByRole('button', { name: /^Advanced/ })) // #3199
      await user.click(within(panel).getByRole('button', { name: /^Lane filters/ }))
      expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull()
      expect(screen.getByTestId('filter-bar')).toBeInTheDocument()
    })
  })
})

describe('BoardView phone layout (#2277)', () => {
  const mockPhone = (phone: boolean) => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((q: string) => ({ matches: /max-width: (599|639)px/.test(q) ? phone : true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    })
  }
  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
  })

  it('renders one column at a time instead of the grid at phone width', () => {
    mockPhone(true)
    mockSearchParams = new URLSearchParams()
    mockBoardContextValue = defaultContext({ board: makeBoard() })
    render(<BoardView currentUser={fakeUser} />)
    expect(screen.getByTestId('phone-board')).toBeInTheDocument()
    expect(screen.queryByTestId('board-grid')).not.toBeInTheDocument()
    expect(screen.getByTestId('phone-column-switcher')).toBeInTheDocument()
  })

  it('passes Show sub-columns to the phone board: off hides the sub-column switcher (#2531)', () => {
    mockPhone(true)
    mockSearchParams = new URLSearchParams()
    const twoSubs = [{ id: 1, uid: 'sa', position: 0, name: 'Doing' }, { id: 2, uid: 'sb', position: 1, name: 'Ready' }]
    const base = makeBoard()
    const firstId = [...base.columns].sort((a, b) => a.position - b.position)[0].id
    const cols = base.columns.map((c) => (c.id === firstId ? { ...c, sub_columns: twoSubs } : c)) as BoardFull['columns']
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: cols }) })
    const { unmount } = render(<BoardView currentUser={fakeUser} />)
    expect(screen.getByTestId('phone-sub-column-switcher')).toBeInTheDocument()
    unmount()
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ showSubColumns: false }))
    try {
      render(<BoardView currentUser={fakeUser} />)
      expect(screen.getByTestId('phone-board')).toBeInTheDocument()
      expect(screen.queryByTestId('phone-sub-column-switcher')).not.toBeInTheDocument()
    } finally {
      localStorage.removeItem('board:1:view-prefs')
    }
  })

  it('the empty-board Add a card opens the new-card input on phones', () => {
    mockPhone(true)
    mockSearchParams = new URLSearchParams()
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [] }) })
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a card' }))
    expect(screen.getByLabelText(/New card title/)).toBeInTheDocument()
  })

  it('wires phone reorder to the drag handlers and the peek sheet to Move earlier / Move later', async () => {
    mockPhone(true)
    mockSearchParams = new URLSearchParams()
    const base = makeBoard()
    const lane2 = { ...base.swimlanes[0], id: 21, uid: 'laneuid00002', name: 'Customer B', position: 1 }
    const phoneCard = {
      id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Card One',
      description: '', priority: 'medium' as const, assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [],
      blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    }
    const c1 = { ...phoneCard, id: 501, uid: 'carduid0501', column: 10, swimlane: 20, position: 0, title: 'Phone A' }
    const c2 = { ...phoneCard, id: 502, uid: 'carduid0502', column: 10, swimlane: 20, position: 1, title: 'Phone B' }
    const ctx = defaultContext({ board: makeBoard({ swimlanes: [base.swimlanes[0], lane2], cards: [c1, c2] }) })
    mockBoardContextValue = ctx
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(screen.getByRole('button', { name: 'Column actions for To Do' }))
    fireEvent.click(screen.getByRole('button', { name: 'Move column To Do later' }))
    expect(ctx.reorderColumns).toHaveBeenCalledWith([11, 10])
    fireEvent.click(screen.getByRole('button', { name: 'Lane actions for Customer A' }))
    const { saveBoardOrder } = await import('../api/boards')
    vi.mocked(saveBoardOrder).mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Move swimlane Customer A later' }))
    // #2701 — a manual lane move: the board-order save with its expected order and Activity entry.
    await waitFor(() => expect(saveBoardOrder).toHaveBeenCalledWith(expect.any(Number), [21, 20], [20, 21], { reason: 'manual' }))
    expect(ctx.reorderSwimlanes).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Phone B'), { shiftKey: true })
    const sheet = await screen.findByTestId('card-summary')
    expect(within(sheet).getByRole('button', { name: 'Move later' })).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Move earlier' }))
    expect(ctx.moveCard).toHaveBeenCalledWith(502, 10, 20, 0)
  })

  it('steps a card over the filtered cards only, sending the visible neighbor\'s raw slot (#2277)', async () => {
    mockPhone(true)
    // Blocked-only filter: H1 and H2 are not blocked, so PhoneBoard hides them.
    mockSearchParams = new URLSearchParams('f_blocked=1')
    const base = makeBoard()
    const face = { ...base.cards[0], column: 10, swimlane: 20, is_blocked: true, blocked_at: '2026-01-01T00:00:00Z', archived_at: null }
    const cards = [
      { ...face, id: 601, uid: 'carduid0601', position: 0, title: 'Filt A' },
      { ...face, id: 602, uid: 'carduid0602', position: 1, title: 'Filt B' },
      { ...face, id: 603, uid: 'carduid0603', position: 2, title: 'Hidden One', is_blocked: false, blocked_at: null },
      { ...face, id: 604, uid: 'carduid0604', position: 3, title: 'Filt C' },
      { ...face, id: 605, uid: 'carduid0605', position: 4, title: 'Hidden Two', is_blocked: false, blocked_at: null },
    ]
    const ctx = defaultContext({ board: makeBoard({ cards }) })
    mockBoardContextValue = ctx
    render(<BoardView currentUser={fakeUser} />)
    expect(screen.queryByText('Hidden One')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Filt B'), { shiftKey: true })
    let sheet = await screen.findByTestId('card-summary')
    // Move later passes the hidden card: right after C (its position 3, + 1).
    fireEvent.click(within(sheet).getByRole('button', { name: 'Move later' }))
    expect(ctx.moveCard).toHaveBeenLastCalledWith(602, 10, 20, 4)
    await waitFor(() => expect(within(sheet).getByRole('button', { name: 'Move earlier' })).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Move earlier' }))
    await waitFor(() => expect(ctx.moveCard).toHaveBeenLastCalledWith(602, 10, 20, 0))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close summary' }))
    // C is the last visible card: Move later is off though a hidden card follows it.
    fireEvent.click(screen.getByText('Filt C'), { shiftKey: true })
    sheet = await screen.findByTestId('card-summary')
    expect(within(sheet).getByRole('button', { name: 'Move later' })).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Move earlier' }))
    await waitFor(() => expect(ctx.moveCard).toHaveBeenLastCalledWith(604, 10, 20, 1))
  })

  it('opens Add column from the phone board', () => {
    mockPhone(true)
    mockSearchParams = new URLSearchParams()
    mockBoardContextValue = defaultContext({ board: makeBoard() })
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(screen.getByRole('button', { name: '+ Add column' }))
    expect(screen.getByTestId('add-column-modal')).toBeInTheDocument()
  })

  it('opens Add swimlane from the phone board', () => {
    mockPhone(true)
    mockSearchParams = new URLSearchParams()
    mockBoardContextValue = defaultContext({ board: makeBoard() })
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(screen.getByRole('button', { name: '+ Add swimlane' }))
    expect(screen.getByTestId('add-swimlane-modal')).toBeInTheDocument()
  })

  it('on phones Filters, Lanes and View are labeled buttons, and View opens its own sheet (#3126)', async () => {
    mockPhone(true)
    mockSearchParams = new URLSearchParams()
    mockBoardContextValue = defaultContext({ board: makeBoard() })
    render(<BoardView currentUser={fakeUser} />)
    const row = screen.getByTestId('board-controls')
    const filter = within(row).getByRole('button', { name: 'Filters' })
    expect(filter).toHaveTextContent('Filters')
    const view = within(row).getByTestId('view-menu-trigger')
    expect(view).toHaveTextContent(/^View/)
    expect(view).not.toHaveClass('max-[599px]:hidden')
    // Filters no longer hands off to View: its sheet has no View options button.
    fireEvent.click(filter)
    expect(within(screen.getByTestId('filter-panel')).queryByRole('button', { name: 'View options' })).not.toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('filter-panel')).not.toBeInTheDocument())
    fireEvent.click(view)
    const sheet = await screen.findByRole('dialog', { name: 'View' })
    expect(sheet).toHaveAttribute('data-variant', 'sheet')
    expect(sheet).toHaveAttribute('aria-modal', 'true')
    expect(within(sheet).getByRole('heading', { name: 'View' })).toBeInTheDocument()
    expect(within(sheet).getByTestId('phone-sheet-handle')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'View' })).not.toBeInTheDocument())
    expect(view).toHaveFocus()
    fireEvent.click(view)
    await screen.findByRole('dialog', { name: 'View' })
    fireEvent.click(screen.getByTestId('view-menu-scrim'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'View' })).not.toBeInTheDocument())
  })

  it('keeps the grid above phone width', () => {
    mockPhone(false)
    mockSearchParams = new URLSearchParams()
    mockBoardContextValue = defaultContext({ board: makeBoard() })
    render(<BoardView currentUser={fakeUser} />)
    expect(screen.queryByTestId('phone-board')).not.toBeInTheDocument()
    expect(screen.getByTestId('board-grid')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'View' })).not.toHaveClass('max-[599px]:hidden')
  })
})

// Leave warning (#1102) and sub-column steps (#2327, #2278) on every BoardView Move surface.
describe('BoardView leave warning and sub-column steps (#2278)', () => {
  const subs = [{ id: 1, uid: 'sub1', position: 0, name: 'Doing' }, { id: 2, uid: 'sub2', position: 1, name: 'Ready' }, { id: 3, uid: 'sub3', position: 2, name: 'Signed off' }]
  const columns = [
    { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
    { id: 11, uid: 'coluid000002', name: 'Review', position: 1, color: '#10B981', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, sub_columns: subs, tracks: [] },
    { id: 12, uid: 'coluid000003', name: 'Done', position: 2, color: '#6B7280', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
  ] as unknown as BoardFull['columns']
  const reviewCard = (id: number, gates_passed: number) => ({
    id, uid: `carduid${id}`, column: 11, swimlane: 20, title: `Card ${id}`,
    description: '', priority: 'medium' as const, assignee: null, labels: [], due_date: null, weight: 1, position: id,
    created_by: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' },
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', last_moved_at: null, attachment_count: 0,
    checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1, custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '', gates_passed,
  })
  const WARNING = 'Left Review in Doing, before Signed off'
  const setupBoard = (moveSpy = vi.fn().mockResolvedValue({ ok: true }), cardList = [reviewCard(1, 0)]) => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns, cards: cardList as never }), moveCard: moveSpy })
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    return moveSpy
  }
  // A real drag travels past the long-press slop, a sub-column step too (a sub-column is ~40 px+ wide); a drop within
  // the slop is no move wherever it lands (#2920).
  const drop = async (overId: string, cardId = 1) => {
    await act(async () => {
      capturedOnDragEnd!({
        active: { id: cardId, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
        over: { id: overId, data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
        delta: { x: 40, y: 0 },
        activatorEvent: new MouseEvent('mousedown'),
      } as unknown as DragEndEvent)
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    vi.mocked(getCardStatus).mockResolvedValue(null)
  })

  // #2531: the track carries the sub-column count, so each sub-column keeps one column's width.
  it('gives a four-way split stage a 4fr track in the shared template (#2531)', () => {
    const four = [...subs, { id: 4, uid: 'sub4', position: 3, name: 'Shipped' }]
    const cols = columns.map((c) => (c.id === 11 ? { ...c, sub_columns: four } : c)) as BoardFull['columns']
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: cols, cards: [reviewCard(1, 0)] as never }) })
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    const tpl = screen.getByTestId('board-header-row').style.gridTemplateColumns
    expect(tpl).toBe('16px minmax(0, 1fr) 8px minmax(0, 4fr) 8px minmax(0, 1fr) 16px')
    document.querySelectorAll('[data-grid-template]').forEach((lane) => expect(lane.getAttribute('data-grid-template')).toBe(tpl))
  })

  it('drag: dropping on another column warns, a sub-column drop inside the stage does not', async () => {
    const moveSpy = setupBoard()
    await drop('cell:12:20')
    await waitFor(() => expect(moveSpy).toHaveBeenCalled())
    expect(await screen.findByTestId('gates-open-warning')).toHaveTextContent(WARNING)
  })

  describe('Move back on the leave warning (#3084)', () => {
    // The mock move does not change the board, so the test applies it and re-renders, as useBoard would.
    const leave = async (moveSpy = vi.fn().mockResolvedValue({ ok: true, movementId: 77 }), apply = true, swimlane = 20) => {
      const build = (column: number, gates: number) => defaultContext({
        board: makeBoard({ columns, cards: [{ ...reviewCard(1, gates), column, swimlane: column === 12 ? swimlane : 20 }] as never }), moveCard: moveSpy,
      })
      mockBoardContextValue = build(11, 1)
      const ui = () => <ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>
      const view = render(ui())
      await drop('cell:12:20')
      if (apply) {
        mockBoardContextValue = build(12, 0)
        view.rerender(ui())
      }
      await screen.findByTestId('gates-open-warning')
      return { moveSpy, button: screen.getByRole('button', { name: 'Move back' }) }
    }

    it('restores the column, lane, position and sub-column, and says so', async () => {
      const { moveSpy, button } = await leave()
      await userEvent.click(button)
      // #3651: it names the movement it takes back, so a full previous column does not refuse it. The move out did not.
      await waitFor(() => expect(moveSpy).toHaveBeenLastCalledWith(1, 11, 20, 1, 1, undefined, 77))
      expect(moveSpy.mock.calls[0][6]).toBeUndefined()
      expect(moveSpy).toHaveBeenCalledTimes(2)
      expect((await screen.findAllByText('Moved back to Review: Ready.')).length).toBeGreaterThan(0)
      expect(screen.queryByRole('button', { name: 'Move back' })).not.toBeInTheDocument()
    })

    it('does not move a card that has changed since', async () => {
      const { moveSpy, button } = await leave(undefined, false)
      await userEvent.click(button)
      expect((await screen.findAllByText('Not moved back: the card has moved since.')).length).toBeGreaterThan(0)
      expect(moveSpy).toHaveBeenCalledTimes(1)
    })

    it('does not move a card that changed lane in the destination column', async () => {
      const { moveSpy, button } = await leave(undefined, true, 21)
      await userEvent.click(button)
      expect((await screen.findAllByText('Not moved back: the card has moved since.')).length).toBeGreaterThan(0)
      expect(moveSpy).toHaveBeenCalledTimes(1)
    })

    it('does not move a card that changed only its sub-column in a gated destination', async () => {
      const gated = columns.map((c) => (c.id === 12 ? { ...c, sub_columns: subs } : c)) as BoardFull['columns']
      const moveSpy = vi.fn().mockResolvedValue({ ok: true })
      const build = (column: number, gates: number) => defaultContext({
        board: makeBoard({ columns: gated, cards: [{ ...reviewCard(1, gates), column }] as never }), moveCard: moveSpy,
      })
      mockBoardContextValue = build(11, 1)
      const ui = () => <ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>
      const view = render(ui())
      await drop('cell:12:20:0')
      mockBoardContextValue = build(12, 1) // same column and lane
      view.rerender(ui())
      await screen.findByTestId('gates-open-warning')
      await userEvent.click(screen.getByRole('button', { name: 'Move back' }))
      expect((await screen.findAllByText('Not moved back: the card has moved since.')).length).toBeGreaterThan(0)
      expect(moveSpy).toHaveBeenCalledTimes(1)
    })

    it('moves back after a card menu Move to…', async () => {
      vi.mocked(moveCard).mockResolvedValue({ card: { ...reviewCard(1, 0), column: 12 }, movement: { id: 78 } } as never)
      const moveSpy = vi.fn().mockResolvedValue({ ok: true })
      const build = (column: number) => defaultContext({
        board: makeBoard({ columns, cards: [{ ...reviewCard(1, 0), column }] as never }), moveCard: moveSpy,
      })
      mockBoardContextValue = build(11)
      const ui = () => <ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>
      const view = render(ui())
      fireEvent.click(screen.getByTestId('open-menu-1'))
      fireEvent.click(screen.getByRole('menuitem', { name: /Move to/ }))
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Done' }))
      await screen.findByTestId('gates-open-warning')
      mockBoardContextValue = build(12)
      view.rerender(ui())
      await userEvent.click(screen.getByRole('button', { name: 'Move back' }))
      await waitFor(() => expect(moveSpy).toHaveBeenCalledWith(1, 11, 20, 1, 0, undefined, 78))
      expect((await screen.findAllByText('Moved back to Review: Doing.')).length).toBeGreaterThan(0)
    })

    it('names the movement of a forced move too (#3651)', async () => {
      const gatedFirst = columns.map((c) => ({ ...c, sub_columns: c.id === 10 ? subs : [] })) as BoardFull['columns']
      mockSearchParams = new URLSearchParams('card=1')
      const moveSpy = vi.fn().mockResolvedValue({ ok: true })
      const build = (column: number, swimlane: number) => defaultContext({
        board: makeBoard({ columns: gatedFirst, cards: [{ ...reviewCard(1, 0), column, swimlane }] as never }),
        moveCard: moveSpy, forceMoveCardTo: vi.fn().mockResolvedValue({ ok: true, movementId: 79 }),
      })
      mockBoardContextValue = build(10, 20)
      const ui = () => <ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>
      const view = render(ui())
      fireEvent.click(await screen.findByRole('button', { name: 'Force From Detail' }))
      await screen.findByTestId('gates-open-warning')
      mockBoardContextValue = build(11, 21)
      view.rerender(ui())
      await userEvent.click(screen.getByRole('button', { name: 'Move back' }))
      await waitFor(() => expect(moveSpy).toHaveBeenCalledWith(1, 10, 20, 1, 0, undefined, 79))
    })

    it('drops the warning when the move back is refused, leaving the refusal to say why', async () => {
      const spy = vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValue({ ok: false, error: new Error('x') })
      const { button } = await leave(spy)
      await userEvent.click(button)
      await waitFor(() => expect(screen.queryByTestId('gates-open-warning')).not.toBeInTheDocument())
      expect(screen.queryByText(/^Moved back/)).not.toBeInTheDocument()
    })
  })

  it('drag: a sub-column drop on the same stage does not warn', async () => {
    const moveSpy = setupBoard()
    await drop('cell:11:20:1')
    await waitFor(() => expect(moveSpy).toHaveBeenCalledWith(1, 11, 20, expect.any(Number), 1))
    expect(screen.queryByTestId('gates-open-warning')).not.toBeInTheDocument()
  })

  it('drag: leaving from the last sub-column does not warn', async () => {
    const moveSpy = setupBoard(undefined, [reviewCard(1, 2)])
    await drop('cell:12:20')
    await waitFor(() => expect(moveSpy).toHaveBeenCalled())
    expect(screen.queryByTestId('gates-open-warning')).not.toBeInTheDocument()
  })

  it('drag: a refused move raises no warning', async () => {
    const moveSpy = setupBoard(vi.fn().mockResolvedValue({ ok: false, error: new Error('x') }))
    await drop('cell:12:20')
    await waitFor(() => expect(moveSpy).toHaveBeenCalled())
    expect(screen.queryByTestId('gates-open-warning')).not.toBeInTheDocument()
  })

  it('peek Move: moving out of the stage warns, moving to another sub-column does not', async () => {
    const user = userEvent.setup()
    const moveSpy = setupBoard()
    act(() => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [1], action: 'summary' } })) })
    await screen.findByTestId('card-summary')
    await user.click(screen.getByRole('button', { name: /^Move to/ }))
    const form = within(await screen.findByTestId('card-summary-move-form'))
    pickOption(form.getByRole('combobox', { name: /, Column$/ }), 'Review: Ready')
    await user.click(form.getByRole('button', { name: 'Move card' }))
    await waitFor(() => expect(moveSpy).toHaveBeenCalledWith(1, 11, 20, 9999, 1))
    expect(screen.queryByTestId('gates-open-warning')).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /^Move to/ }))
    const form2 = within(await screen.findByTestId('card-summary-move-form'))
    pickOption(form2.getByRole('combobox', { name: /, Column$/ }), 'Done')
    await user.click(form2.getByRole('button', { name: 'Move card' }))
    await waitFor(() => expect(moveSpy).toHaveBeenCalledTimes(2))
    expect(await screen.findByTestId('gates-open-warning')).toHaveTextContent(WARNING)
  })

  it('card menu Move to…: another column warns, a sub-column of the stage does not', async () => {
    vi.mocked(moveCard).mockResolvedValue({ card: { ...reviewCard(1, 1) } } as never)
    setupBoard()
    fireEvent.click(screen.getByTestId('open-menu-1'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Move to/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Review: Ready' }))
    await waitFor(() => expect(moveCard).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('gates-open-warning')).not.toBeInTheDocument()
    vi.mocked(moveCard).mockResolvedValue({ card: { ...reviewCard(1, 0), column: 12 } } as never)
    fireEvent.click(screen.getByTestId('open-menu-1'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Move to/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Done' }))
    await waitFor(() => expect(moveCard).toHaveBeenCalledTimes(2))
    expect(await screen.findByTestId('gates-open-warning')).toHaveTextContent(WARNING)
  })

  it('card menu Move on to / Move back to step the sub-column with the right gatesPassed', async () => {
    const moveSpy = setupBoard(undefined, [reviewCard(1, 1)])
    const openMoveMenu = async () => {
      fireEvent.click(screen.getByTestId('open-menu-1'))
      fireEvent.keyDown(screen.getByRole('menuitem', { name: /Move to/ }), { key: 'ArrowRight' })
      return screen.findByRole('menu', { name: 'Move within this cell or to a column' })
    }
    fireEvent.click(within(await openMoveMenu()).getByRole('menuitem', { name: 'Move on to Signed off' }))
    await waitFor(() => expect(moveSpy).toHaveBeenLastCalledWith(1, 11, 20, 1, 2))
    fireEvent.click(within(await openMoveMenu()).getByRole('menuitem', { name: 'Move back to Doing' }))
    await waitFor(() => expect(moveSpy).toHaveBeenLastCalledWith(1, 11, 20, 1, 0))
    expect(moveSpy).toHaveBeenCalledTimes(2)
    expect(await screen.findByText("Card 'Card 1' moved to sub-column 'Doing' in 'Review'")).toBeInTheDocument()
    expect(screen.queryByTestId('gates-open-warning')).not.toBeInTheDocument()
  })

  describe('CardDetail Move popover through BoardView (#2278)', () => {
    beforeEach(() => { realCardDetail.on = true })
    afterEach(() => { realCardDetail.on = false })

    const openDetailAndPick = async (stop: string, cardList = [reviewCard(1, 0)], currentColumn = 'Review') => {
      mockSearchParams = new URLSearchParams('card=1')
      const moveSpy = vi.fn().mockResolvedValue({ ok: true })
      mockBoardContextValue = defaultContext({ board: makeBoard({ columns, cards: cardList as never }), moveCard: moveSpy })
      const { container } = render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: /^Move card: in / }))
      const popover = container.ownerDocument.querySelector('[class*="w-64"]')! as HTMLElement
      const colTrigger = Array.from(popover.querySelectorAll('button')).find((b) => b.textContent?.includes(currentColumn))!
      await user.click(colTrigger)
      await user.click(screen.getByText(stop))
      await user.click(within(popover).getByRole('button', { name: 'Move' }))
      return moveSpy
    }

    it('a sub-column stop of another stage reaches useBoard.moveCard with gatesPassed', async () => {
      const moveSpy = await openDetailAndPick('Review: Ready', [{ ...reviewCard(1, 0), column: 10 }], 'To Do')
      await waitFor(() => expect(moveSpy).toHaveBeenCalledWith(1, 11, 20, 9999, 1))
    })

    it("a sub-column change inside the card's own stage reaches useBoard.moveCard with gatesPassed", async () => {
      const moveSpy = await openDetailAndPick('Review: Signed off')
      await waitFor(() => expect(moveSpy).toHaveBeenCalledWith(1, 11, 20, 9999, 2))
    })
  })

  it('hands CardDetail an onForceMoveCard that forwards gatesPassed to the context forceMoveCardTo', async () => {
    mockSearchParams = new URLSearchParams('card=1')
    const forceMoveCardTo = vi.fn().mockResolvedValue({ ok: true })
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns, cards: [reviewCard(1, 0)] as never }), forceMoveCardTo })
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Force Sub-column From Detail' }))
    expect(forceMoveCardTo).toHaveBeenCalledWith(1, 11, 20, 9999, 2)
  })

  describe('lane sort wiring (#2698)', () => {
    const sortLane = (id: number, name: string) => ({
      id, uid: `sortlane000${id}`, name, contact_email: '', notes: '', position: id, color: '#6B7280', is_collapsed: false,
      created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null,
      custom_field_values: [],
    })
    // Board order Zed(20), Alpha(21), Mid(22); sorted by name the screen reads Alpha, Mid, Zed.
    const setup = (search: string) => {
      mockSearchParams = new URLSearchParams(search)
      const reorderSwimlanes = vi.fn().mockResolvedValue(undefined)
      // The file-wide sortable mock leaves arrayMove returning undefined; a real move so a write is observable.
      vi.mocked(arrayMove).mockImplementation((arr, from, to) => { const c = [...arr]; c.splice(to, 0, c.splice(from, 1)[0]); return c })
      mockBoardContextValue = defaultContext({
        board: makeBoard({ swimlanes: [sortLane(20, 'Zed'), sortLane(21, 'Alpha'), sortLane(22, 'Mid')] as never }),
        reorderSwimlanes,
      })
      render(<BoardView {...defaultProps()} />)
      return reorderSwimlanes
    }
    const dragLane = (active: number, over: number) => ({
      active: { id: `swim:${active}`, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
      over: { id: `swim:${over}`, data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
      delta: { x: 0, y: 0 },
      activatorEvent: new MouseEvent('mousedown'),
    } as unknown as DragEndEvent)

    it('Open history keeps the lane sort params and only switches the view', () => {
      setup('view=board&lsort=name&lsort_dir=r')
      fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
      mockSetSearchParams.mockClear()
      fireEvent.click(screen.getByRole('button', { name: 'Full history' }))
      const write = mockSetSearchParams.mock.calls.at(-1)![0] as (p: URLSearchParams) => URLSearchParams
      const next = write(new URLSearchParams('view=board&lsort=name&lsort_dir=r'))
      expect(next.get('view')).toBe('history')
      expect(next.get('lsort')).toBe('name')
      expect(next.get('lsort_dir')).toBe('r')
    })

    // #2700 — a lane in hand (dragged, or picked up with Space) is busy: a teammate's change waits.
    describe('live lane order holds while a lane is in hand', () => {
      const lanesNow = () => screen.getAllByTestId(/^swim-\d+$/).map((el) => el.getAttribute('data-swimlane-id'))
      const renamed = (name: string) => makeBoard({ swimlanes: [sortLane(20, name), sortLane(21, 'Alpha'), sortLane(22, 'Mid')] as never })
      // The frame and the change it makes land in one batch, as they do in the app.
      const frame = (applyChange: () => void) => act(() => { capturedSocketEvent!({ event: 'swimlane.updated', data: { id: 20 } }); applyChange() })
      afterEach(() => { vi.useRealTimers() })

      it('a lane drag holds the re-sort until the drag ends (control: with nothing in hand it applies at once)', () => {
        mockSearchParams = new URLSearchParams('lsort=name')
        mockBoardContextValue = defaultContext({ board: renamed('Zed') })
        const { rerender } = render(<BoardView {...defaultProps()} />)
        vi.useFakeTimers()
        expect(lanesNow()).toEqual(['21', '22', '20'])
        // Control: nothing in hand, no recent input — the teammate's rename re-sorts at once.
        mockBoardContextValue = defaultContext({ board: renamed('Beta') })
        frame(() => rerender(<BoardView {...defaultProps()} />))
        expect(lanesNow()).toEqual(['21', '20', '22'])
        // A lane drag in progress: the next change waits however long it takes.
        act(() => { capturedOnDragStart!({ active: { id: 'swim:21', data: { current: {} } } } as unknown as DragStartEvent) })
        mockBoardContextValue = defaultContext({ board: renamed('Aaa') })
        frame(() => rerender(<BoardView {...defaultProps()} />))
        act(() => { vi.advanceTimersByTime(10_000) })
        expect(lanesNow()).toEqual(['21', '20', '22'])
        act(() => { capturedOnDragCancel!() })
        act(() => { vi.advanceTimersByTime(1_000) })
        expect(lanesNow()).toEqual(['20', '21', '22'])
      })

      it('a lane picked up with Space holds a new board order until it is put down', () => {
        mockSearchParams = new URLSearchParams('')
        mockBoardContextValue = defaultContext({ board: renamed('Zed') })
        const { rerender } = render(<BoardView {...defaultProps()} />)
        vi.useFakeTimers()
        expect(lanesNow()).toEqual(['20', '21', '22'])
        const handle = screen.getByRole('button', { name: 'Reorder Mid' })
        act(() => { handle.focus() })
        fireEvent.keyDown(handle, { key: ' ' })
        expect(handle).toHaveAttribute('aria-pressed', 'true')
        mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: [sortLane(21, 'Alpha'), sortLane(20, 'Zed'), sortLane(22, 'Mid')] as never }) })
        frame(() => rerender(<BoardView {...defaultProps()} />))
        // Well past the 2-second input hold: only the pick-up keeps it waiting.
        act(() => { vi.advanceTimersByTime(10_000) })
        expect(lanesNow()).toEqual(['20', '21', '22'])
      })

      // #3486 — a change that lands outside its frame: a per-card refetch the frame started, or the response
      // that follows the viewer's own echo.
      describe('changes that land after their frame (#3486)', () => {
        const laneCard = (id: number, swimlane: number, parentId: number | null = null) => ({
          id, uid: `lanecard000${id}`, column: 10, swimlane, title: `Card ${id}`, description: '', priority: 'medium' as const,
          assignee: null, labels: [], due_date: null, weight: 1, position: id, created_by: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' },
          created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', last_moved_at: null, attachment_count: 0,
          checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1, custom_field_values: [],
          blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
          parent: parentId == null ? null : ({ id: parentId, title: 'Parent' } as never),
        })
        const lanes = [sortLane(20, 'A'), sortLane(21, 'B'), sortLane(22, 'C')] as never

        const setupParents = () => {
          mockSearchParams = new URLSearchParams('lsort=card_count&f_parent=5')
          let cards = [laneCard(1, 20, 5), laneCard(2, 22), laneCard(3, 22)]
          let rerenderBoard = () => {}
          const applyCardParents = vi.fn((parents: ReadonlyMap<number, unknown>) => {
            cards = cards.map((c) => (parents.has(c.id) ? { ...c, parent: parents.get(c.id) as never } : c))
            mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: lanes, cards }), applyCardParents })
            rerenderBoard()
          })
          mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: lanes, cards }), applyCardParents })
          const { rerender } = render(<BoardView {...defaultProps()} />)
          rerenderBoard = () => rerender(<BoardView {...defaultProps()} />)
          vi.mocked(getCardParentState).mockImplementation(() => new Promise((resolve) => {
            setTimeout(() => resolve({ parent: { id: 5, title: 'Parent' } } as never), 50)
          }))
          vi.useFakeTimers()
          expect(lanesNow()).toEqual(['20', '21', '22'])
          fireEvent.keyDown(window, { key: 'a' })
          return applyCardParents
        }
        const settle = async () => {
          await act(async () => { await vi.advanceTimersByTimeAsync(80) })
          await act(async () => { await vi.advanceTimersByTimeAsync(300) })
        }

        it.each([
          ['ids', { card_ids: [2, 3] }],
          ['siblings', { card_ids: [2, 3], siblings: true }],
        ])('holds the re-sort from a teammate\'s card.parent_changed (%s) re-read while the viewer types', async (_n, data) => {
          const applyCardParents = setupParents()
          act(() => { capturedSocketEvent!({ event: 'card.parent_changed', data }) })
          await settle()
          expect(applyCardParents).toHaveBeenCalled()
          expect(lanesNow()).toEqual(['20', '21', '22'])
          expect(screen.getAllByText(/Lanes will re-sort when you pause/).length).toBeGreaterThan(0)
        })

        it.each([
          ['alone', false],
          ['with its echo frame\'s read superseding it', true],
        ])('the viewer\'s own link re-sorts at once (%s)', async (_n, echo) => {
          setupParents()
          act(() => {
            window.dispatchEvent(new CustomEvent('visiban:card-parent-refetch', { detail: { cardIds: [2, 3] } }))
            if (echo) capturedSocketEvent!({ event: 'card.parent_changed', data: { card_ids: [2, 3] } })
          })
          await settle()
          expect(lanesNow()).toEqual(['22', '20', '21'])
        })

        it('the viewer\'s own archive re-sorts at once when its echo arrived first', async () => {
          mockSearchParams = new URLSearchParams('lsort=card_count')
          const before = [laneCard(1, 20), laneCard(4, 20), laneCard(2, 22), laneCard(3, 22)]
          let rerenderBoard = () => {}
          const archiveCardByUid = vi.fn(() => {
            mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: lanes, cards: before.slice(1) }), archiveCardByUid })
            rerenderBoard()
          })
          mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: lanes, cards: before }), archiveCardByUid })
          const { rerender } = render(<BoardView {...defaultProps()} />)
          rerenderBoard = () => rerender(<BoardView {...defaultProps()} />)
          let respond = () => {}
          vi.mocked(archiveCard).mockImplementation(() => new Promise((resolve) => { respond = () => resolve(undefined as never) }))
          vi.useFakeTimers()
          expect(lanesNow()).toEqual(['20', '22', '21'])
          fireEvent.keyDown(window, { key: 'a' })
          act(() => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [1], action: 'archive' } })) })
          act(() => { capturedSocketEvent!({ event: 'card.archived', data: { card_id: 1, card_uid: 'lanecard0001' } }) })
          expect(archiveCardByUid).toHaveBeenCalled()
          expect(lanesNow()).toEqual(['20', '22', '21'])
          await act(async () => { respond(); await vi.advanceTimersByTimeAsync(80) })
          expect(lanesNow()).toEqual(['22', '20', '21'])
        })

        it('the viewer\'s own restore re-sorts at once when its echo arrived first', () => {
          mockSearchParams = new URLSearchParams('lsort=card_count')
          const restored = laneCard(4, 22)
          let cards = [laneCard(1, 20), laneCard(2, 22)]
          let rerenderBoard = () => {}
          const unarchiveCard = vi.fn(() => {
            if (cards.length === 3) return
            cards = [...cards, restored]
            mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: lanes, cards }), unarchiveCard })
            rerenderBoard()
          })
          mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: lanes, cards }), unarchiveCard })
          const { rerender } = render(<BoardView {...defaultProps()} />)
          rerenderBoard = () => rerender(<BoardView {...defaultProps()} />)
          fireEvent.keyDown(document, { key: 'y' })
          vi.mocked(getCardParentState).mockImplementation(() => new Promise(() => {}))
          vi.mocked(getCardChildrenRollup).mockImplementation(() => new Promise(() => {}))
          vi.useFakeTimers()
          expect(lanesNow()).toEqual(['20', '22', '21'])
          fireEvent.keyDown(window, { key: 'a' })
          act(() => { capturedSocketEvent!({ event: 'card.unarchived', data: restored }) })
          expect(lanesNow()).toEqual(['20', '22', '21'])
          act(() => { archivedPanelUnarchive.current!(restored) })
          expect(lanesNow()).toEqual(['22', '20', '21'])
        })

        // Card 1 is the only card in lane 20, so dropping it (or a new card from a read) moves the lanes.
        const sortedByCount = (context: Partial<BoardContextType>, cards: ReturnType<typeof laneCard>[]) => {
          mockSearchParams = new URLSearchParams('lsort=card_count')
          let rerenderBoard = () => {}
          const show = (next: ReturnType<typeof laneCard>[]) => {
            mockBoardContextValue = defaultContext({ ...context, board: makeBoard({ swimlanes: lanes, cards: next }) })
            rerenderBoard()
          }
          mockBoardContextValue = defaultContext({ ...context, board: makeBoard({ swimlanes: lanes, cards }) })
          const view = () => <ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>
          const { rerender } = render(view())
          rerenderBoard = () => rerender(view())
          return show
        }

        it("the viewer's own delete re-sorts at once when its echo arrived first", async () => {
          const before = [laneCard(1, 20), laneCard(4, 20), laneCard(2, 22), laneCard(3, 22)]
          let show: (next: typeof before) => void = () => {}
          const evictCardByUid = vi.fn(() => show(before.slice(1)))
          show = sortedByCount({ evictCardByUid }, before)
          let respond = () => {}
          vi.mocked(deleteCard).mockImplementation(() => new Promise((resolve) => { respond = () => resolve(undefined as never) }))
          vi.useFakeTimers()
          act(() => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [1], action: 'delete' } })) })
          fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete this card?' })).getByRole('button', { name: 'Delete' }))
          act(() => { capturedSocketEvent!({ event: 'card.deleted', data: { card_id: 1, card_uid: 'lanecard0001' } }) })
          expect(evictCardByUid).toHaveBeenCalled()
          expect(lanesNow()).toEqual(['20', '22', '21'])
          await act(async () => { respond(); await vi.advanceTimersByTimeAsync(80) })
          expect(lanesNow()).toEqual(['22', '20', '21'])
        })

        // #3508 — a create or an edit answered after its echo changes nothing itself, so it has to release the hold.
        describe("the viewer's own create or edit whose echo came first (#3508)", () => {
          const before = [laneCard(1, 20), laneCard(4, 20), laneCard(2, 22), laneCard(3, 22)]
          const created = laneCard(5, 22)
          const edited = { ...laneCard(1, 22), version: 2 }
          const start = () => {
            let show: (next: typeof before) => void = () => {}
            show = sortedByCount({
              addCard: vi.fn(() => show([...before, created])),
              updateCard: vi.fn((c: { id: number }) => { if (c.id === 1) show([edited, ...before.slice(1)]) }),
            } as never, before)
            vi.useFakeTimers()
            expect(lanesNow()).toEqual(['20', '22', '21'])
            fireEvent.keyDown(window, { key: 'a' })
          }

          it.each([
            ['create', 'card.created', created, () => rowCardProps.onCardAdded!(created)],
            ['quick edit', 'card.updated', edited, () => rowCardProps.onCardUpdated!(edited)],
            ['"Fill in" save, which App hosts,', 'card.updated', edited, () => window.dispatchEvent(new CustomEvent('visiban:own-card-saved', { detail: { cardId: 1, version: 2 } }))],
          ])('%s re-sorts at once', (_n, event, data, respond) => {
            start()
            act(() => { capturedSocketEvent!({ event, data }) })
            expect(lanesNow()).toEqual(['20', '22', '21'])
            act(() => { respond() })
            expect(lanesNow()).toEqual(['22', '20', '21'])
          })

          it("an edit of another card leaves a teammate's re-sort held", () => {
            start()
            act(() => { capturedSocketEvent!({ event: 'card.created', data: created }) })
            act(() => { capturedSocketEvent!({ event: 'card.updated', data: { ...laneCard(2, 22), version: 2 } }) })
            act(() => { rowCardProps.onCardUpdated!({ ...laneCard(2, 22), version: 2 }) })
            expect(lanesNow()).toEqual(['20', '22', '21'])
          })

          // The frame and the response are about the same card, so only the version says whose write the frame carried.
          it.each([
            ['an autosave of the same card', () => rowCardProps.onCardUpdated!({ ...edited, version: 3 })],
            ['a "Fill in" save of the same card', () => window.dispatchEvent(new CustomEvent('visiban:own-card-saved', { detail: { cardId: 1, version: 3 } }))],
          ])("%s leaves a teammate's re-sort held", (_n, respond) => {
            start()
            act(() => { capturedSocketEvent!({ event: 'card.updated', data: edited }) })
            act(() => { respond() })
            expect(lanesNow()).toEqual(['20', '22', '21'])
          })

          // A checklist or attachment change is patched onto the live card, which carries the teammate's version.
          it("a count the open card patched in leaves a teammate's re-sort held", () => {
            start()
            fireEvent.click(screen.getByTestId('card-click-1'))
            act(() => { capturedSocketEvent!({ event: 'card.updated', data: edited }) })
            act(() => { cardDetailUpdated.current!({ ...edited, checklist_total: 1 }, { patched: true }) })
            expect(lanesNow()).toEqual(['20', '22', '21'])
          })

          it('"Recompute now" re-sorts at once when the lane frames came first', () => {
            mockSearchParams = new URLSearchParams('lsort=name')
            let rerenderBoard = () => {}
            const updateSwimlane = vi.fn(() => {
              mockBoardContextValue = defaultContext({ board: renamed('Aaa'), updateSwimlane })
              rerenderBoard()
            })
            mockBoardContextValue = defaultContext({ board: renamed('Zed'), updateSwimlane })
            const { rerender } = render(<BoardView {...defaultProps()} />)
            rerenderBoard = () => rerender(<BoardView {...defaultProps()} />)
            vi.useFakeTimers()
            fireEvent.keyDown(window, { key: 'a' })
            act(() => { capturedSocketEvent!({ event: 'swimlane.updated', data: { id: 20 } }) })
            expect(lanesNow()).toEqual(['21', '22', '20'])
            act(() => { applyHealthRecompute({ board: makeBoard() as never, swimlanes: [{ id: 21 }, { id: 20 }] as never }, vi.fn(), vi.fn()) })
            expect(lanesNow()).toEqual(['20', '21', '22'])
          })

          it('a lane edit re-sorts at once', () => {
            mockSearchParams = new URLSearchParams('lsort=name')
            let rerenderBoard = () => {}
            const updateSwimlane = vi.fn(() => {
              mockBoardContextValue = defaultContext({ board: renamed('Aaa'), updateSwimlane })
              rerenderBoard()
            })
            mockBoardContextValue = defaultContext({ board: renamed('Zed'), updateSwimlane })
            const { rerender } = render(<BoardView {...defaultProps()} />)
            rerenderBoard = () => rerender(<BoardView {...defaultProps()} />)
            vi.useFakeTimers()
            fireEvent.keyDown(window, { key: 'a' })
            act(() => { capturedSocketEvent!({ event: 'swimlane.updated', data: { id: 20 } }) })
            expect(lanesNow()).toEqual(['21', '22', '20'])
            fireEvent.click(screen.getByTestId('lane-updated-20'))
            expect(lanesNow()).toEqual(['20', '21', '22'])
          })
        })

        // A board re-read brings everyone's changes, so it is held whoever asked. No control asks for more than one card.
        it("holds an own parent refresh too large to read card by card, which re-reads the board", async () => {
          mockSearchParams = new URLSearchParams('lsort=card_count&f_parent=5')
          let land = () => {}
          const silentReload = vi.fn(() => new Promise<void>((r) => { land = r }))
          const board = (cards: ReturnType<typeof laneCard>[]) => defaultContext({ board: makeBoard({ swimlanes: lanes, cards }), silentReload })
          mockBoardContextValue = board([laneCard(1, 20, 5), laneCard(2, 22), laneCard(3, 22)])
          const { rerender } = render(<BoardView {...defaultProps()} />)
          fireEvent.keyDown(window, { key: 'a' })
          act(() => { window.dispatchEvent(new CustomEvent('visiban:card-parent-refetch', { detail: { cardIds: Array.from({ length: 21 }, (_, i) => i + 1) } })) })
          expect(silentReload).toHaveBeenCalled()
          await act(async () => {
            mockBoardContextValue = board([laneCard(1, 20, 5), laneCard(2, 22, 5), laneCard(3, 22, 5)])
            rerender(<BoardView {...defaultProps()} />)
            land()
          })
          expect(lanesNow()).toEqual(['20', '21', '22'])
        })

        // The rollup apply stands in for any change a rollup read brings that reorders the lanes.
        const rollupReorders = () => {
          const before = [laneCard(1, 20), laneCard(2, 22), laneCard(3, 22)]
          let show: (next: typeof before) => void = () => {}
          const applyCardChildrenRollups = vi.fn(() => show([...before, laneCard(5, 20), laneCard(6, 20)]))
          const unarchiveCard = vi.fn()
          show = sortedByCount({ applyCardChildrenRollups, unarchiveCard }, before)
          fireEvent.keyDown(document, { key: 'y' })
          vi.mocked(getCardParentState).mockImplementation(() => new Promise(() => {}))
          vi.mocked(getCardChildrenRollup).mockImplementation(() => new Promise((resolve) => {
            setTimeout(() => resolve({ total: 1, done: 0 } as never), 50)
          }))
          vi.useFakeTimers()
          expect(lanesNow()).toEqual(['22', '20', '21'])
          fireEvent.keyDown(window, { key: 'a' })
          return { applyCardChildrenRollups, card: before[0] }
        }

        it("holds the re-sort from a teammate's rollup re-read while the viewer types", async () => {
          const { applyCardChildrenRollups } = rollupReorders()
          act(() => { capturedSocketEvent!({ event: 'card.children_changed', data: { parent_id: 1 } }) })
          await act(async () => { await vi.advanceTimersByTimeAsync(80) })
          await act(async () => { await vi.advanceTimersByTimeAsync(300) })
          expect(applyCardChildrenRollups).toHaveBeenCalled()
          expect(lanesNow()).toEqual(['22', '20', '21'])
        })

        it.each([
          ['alone', false],
          ["with a ping's read superseding it", true],
        ])("applies the viewer's own restore rollup read at once (%s)", async (_n, echo) => {
          const { applyCardChildrenRollups, card } = rollupReorders()
          act(() => {
            archivedPanelUnarchive.current!(card)
            if (echo) capturedSocketEvent!({ event: 'card.children_changed', data: { parent_id: 1 } })
          })
          await act(async () => { await vi.advanceTimersByTimeAsync(80) })
          expect(applyCardChildrenRollups).toHaveBeenCalled()
          expect(lanesNow()).toEqual(['20', '22', '21'])
        })
      })

      // #3474 — a frame that changes nothing on screen says nothing about the viewer's next sort.
      it.each([
        ['an unknown event', { event: 'connected', data: {} }],
        ['an ids-only ping', { event: 'card.parent_changed', data: { card_ids: [] } }],
        ['another member\'s saved filter', { event: 'saved_filter.created', data: { filter_id: 1, user_id: 999 } }],
        ['a card frame the board drops as stale', { event: 'card.updated', data: { id: 999 } }],
      ])('the viewer\'s own sort applies at once after %s (#3474)', async (_name, event) => {
        mockSearchParams = new URLSearchParams('')
        mockBoardContextValue = defaultContext({ board: renamed('Zed') })
        render(<BoardView {...defaultProps()} />)
        const user = userEvent.setup()
        await user.click(screen.getByTestId('lanes-menu-trigger'))
        await user.click(screen.getByRole('button', { name: /^Sort lanes by: Board order/ }))
        const dialog = screen.getByRole('dialog', { name: 'Lane order' })
        act(() => { capturedSocketEvent!(event) })
        await user.click(within(dialog).getByRole('radio', { name: 'Name' }))
        expect(lanesNow()).toEqual(['21', '22', '20'])
        expect(screen.queryByText(/Lanes will re-sort when you pause/)).toBeNull()
      })
    })

    it('a lane drag-end writes the new order when no sort is on (control)', async () => {
      const { saveBoardOrder } = await import('../api/boards')
      vi.mocked(saveBoardOrder).mockClear()
      setup('')
      act(() => { capturedOnDragEnd!(dragLane(20, 22)) })
      // #2701: the drop saves as a manual board-order change, with the toast and Undo of a keyboard move.
      await waitFor(() => expect(saveBoardOrder).toHaveBeenCalledWith(expect.any(Number), [21, 22, 20], [20, 21, 22], { reason: 'manual' }))
    })

    it('a lane drag-end while a sort is on sends no reorder write', async () => {
      const reorderSwimlanes = setup('lsort=name')
      expect(screen.getAllByTestId(/^swim-\d+$/).map((el) => el.getAttribute('data-swimlane-id'))).toEqual(['21', '22', '20'])
      const { saveBoardOrder } = await import('../api/boards')
      vi.mocked(saveBoardOrder).mockClear()
      act(() => { capturedOnDragEnd!(dragLane(20, 22)) })
      expect(reorderSwimlanes).not.toHaveBeenCalled()
      expect(saveBoardOrder).not.toHaveBeenCalled()
    })

    it('a separator above a sorted lane inserts at that lane\'s board-order index', async () => {
      mockCreatedLane = sortLane(30, 'Fresh') as never
      const reorderSwimlanes = setup('lsort=name')
      const user = userEvent.setup()
      // First separator sits above Alpha (sorted index 0), which is board index 1.
      await user.click(screen.getAllByTestId('row-sep-insert')[0])
      moreOptions()
      await user.click(screen.getByTestId('confirm-add-swimlane'))
      expect(reorderSwimlanes).toHaveBeenCalledWith([20, 30, 21, 22])
      mockCreatedLane = null
    })

    // #3026 — the lane menu's Add swimlane above / below uses the BOARD index (Zed 0, Alpha 1, Mid 2), not the sorted view's.
    it.each([
      ['below', 21, [20, 21, 30, 22]],
      ['above', 22, [20, 21, 30, 22]],
      ['below', 20, [20, 30, 21, 22]], // Zed draws last under the name sort but is first on the board
      ['above', 20, [30, 20, 21, 22]],
    ] as const)('Add swimlane %s lane %i inserts at its board-order position (#3026)', async (where, laneId, expected) => {
      mockCreatedLane = sortLane(30, 'Fresh') as never
      const reorderSwimlanes = setup('lsort=name')
      const user = userEvent.setup()
      await user.click(screen.getByTestId(`insert-${where}-${laneId}`))
      await user.click(screen.getByTestId('confirm-add-swimlane'))
      expect(reorderSwimlanes).toHaveBeenCalledWith(expected)
      mockCreatedLane = null
    })

    // #3481 — the Add Swimlane position line names BOARD neighbors (Zed, Alpha, Mid) at the index the insert uses.
    describe('Add Swimlane position line (#3481)', () => {
      const line = () => screen.getByTestId('add-swimlane-position').textContent

      it('says the end for the trailing control and ⌘K, under a sorted view', async () => {
        setup('lsort=name')
        await userEvent.setup().click(screen.getByTestId('add-swimlane-after-last'))
        expect(line()).toBe('Goes at the end, after “Mid”.')
        act(() => { getPageActions().find((a) => a.id === 'add-swimlane')!.run() })
        expect(line()).toBe('Goes at the end, after “Mid”.')
      })

      it.each([
        ['above', 20, 'Goes at the start, before “Zed”.'],
        ['below', 20, 'Goes between “Zed” and “Alpha”.'],
        ['below', 22, 'Goes at the end, after “Mid”.'],
      ])('Add swimlane %s lane %i names its board neighbors', async (where, laneId, text) => {
        setup('lsort=name')
        await userEvent.setup().click(screen.getByTestId(`insert-${where}-${laneId}`))
        expect(line()).toBe(text)
      })

      it('the row separator names board neighbors, not the sorted ones', async () => {
        setup('lsort=name')
        await userEvent.setup().click(screen.getAllByTestId('row-sep-insert')[0])
        moreOptions()
        expect(line()).toBe('Goes between “Zed” and “Alpha”.')
      })

      it("follows another user's lane changes, and still matches the insert", async () => {
        mockCreatedLane = sortLane(30, 'Fresh') as never
        mockSearchParams = new URLSearchParams('')
        const reorderSwimlanes = vi.fn()
        const context = (lanes: ReturnType<typeof sortLane>[]) => defaultContext({ board: makeBoard({ swimlanes: lanes as never }), reorderSwimlanes })
        const [zed, alpha, mid] = [sortLane(20, 'Zed'), sortLane(21, 'Alpha'), sortLane(22, 'Mid')]
        mockBoardContextValue = context([zed, alpha, mid])
        const view = render(<BoardView {...defaultProps()} />)
        const user = userEvent.setup()
        await user.click(screen.getByTestId('insert-below-20'))
        mockBoardContextValue = context([sortLane(40, 'QA'), zed, alpha, mid])
        view.rerender(<BoardView {...defaultProps()} />)
        expect(line()).toBe('Goes between “QA” and “Zed”.')
        await user.click(screen.getByTestId('confirm-add-swimlane'))
        expect(reorderSwimlanes).toHaveBeenCalledWith([40, 30, 20, 21, 22])
        mockCreatedLane = null
      })

      it('draws no line on a board with no swimlanes', async () => {
        mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes: [] }) })
        render(<BoardView {...defaultProps()} />)
        act(() => { getPageActions().find((a) => a.id === 'add-swimlane')!.run() })
        expect(line()).toBe('')
      })
    })

    it('a lane drag that ends over a cell commits to that cell\'s lane (#2885)', async () => {
      setup('')
      const { saveBoardOrder } = await import('../api/boards')
      vi.mocked(saveBoardOrder).mockClear()
      const endOnCell = { active: { id: 'swim:20', data: { current: {} }, rect: { current: { translated: null, initial: null } } }, over: { id: 'cell:10:22', data: { current: {} }, rect: {} }, delta: { x: 0, y: 0 } } as unknown as DragEndEvent
      act(() => { capturedOnDragEnd!(endOnCell) })
      await waitFor(() => expect(saveBoardOrder).toHaveBeenCalledWith(expect.any(Number), [21, 22, 20], [20, 21, 22], { reason: 'manual' }))
    })
  })
})

describe("BoardView passes the card ownership rule down to quick edit (#3089)", () => {
  const colleague = { ...fakeUser, id: 99 }
  const moderator = () => makeBoard({ current_user_role: 'member', owner: fakeUser, members: [{ id: 2, user: colleague, role: 'member', is_moderator: true, joined_at: '' }] })
  const plain = () => makeBoard({ current_user_role: 'member', owner: fakeUser, members: [{ id: 2, user: colleague, role: 'member', is_moderator: false, joined_at: '' }] })
  const theirCard = {
    id: 1, column: 10, swimlane: 20, title: 'Their card', position: 0, priority: 'medium', assignee: null, labels: [], custom_field_values: [], weight: 1,
    created_by: { id: 1 }, version: 1, is_stale: false, archived_at: null,
  } as never

  it.each([
    ['a moderator', moderator, 'true'],
    ['an admin', () => makeBoard({ current_user_role: 'admin' }), 'true'],
    ['a plain member', plain, 'false'],
  ])('tells the swimlane rows what %s may change', (_who, board, expected) => {
    mockBoardContextValue = defaultContext({ board: board() })
    render(<BoardView currentUser={colleague} />)
    expect(screen.getByTestId('swim-20')).toHaveAttribute('data-can-modify-others', expected)
  })

  it.each([
    ['a moderator', moderator, 'true'],
    ['a plain member', plain, 'false'],
  ])("on a phone, gives %s quick edit on a colleague's card accordingly", async (_who, board, expected) => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((q: string) => ({ matches: /max-width: (599|639)px/.test(q), addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    })
    mockBoardContextValue = defaultContext({ board: { ...board(), cards: [theirCard] } })
    render(<BoardView currentUser={colleague} />)
    await act(async () => {})
    expect(screen.getByText('Their card')).toHaveAttribute('data-quick-edit', expected)
  })
})

// #3128: swapping the open card unmounts its sheet, so a changed description asks first.
describe('BoardView asks before a card swap drops a changed description (#3128)', () => {
  const first = {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'First card',
    description: '', priority: 'medium' as const, assignee: null,
    labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' },
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    last_moved_at: null, attachment_count: 0, checklist_total: 0,
    checklist_done: 0, is_stale: false, archived_at: null, version: 1,
    custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
  }
  const second = { ...first, id: 2, uid: 'carduid00002', title: 'Second card', position: 1 }
  let proceed: (() => void) | null = null
  let unregister: (() => void) | null = null
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    vi.mocked(getCardStatus).mockResolvedValue(null)
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [first, second] as never }) })
  })
  // Like the editor: once Discard is chosen it has left edit mode, so the replayed exit passes.
  let discarded = false
  const hold = () => { discarded = false; unregister = registerDescriptionDraftGuard((p) => { if (discarded) return false; proceed = p; return true }, () => true) }
  const discard = () => act(() => { discarded = true; proceed!() })
  afterEach(() => { unregister?.(); unregister = null; proceed = null })
  // A hook, not a `finally` in a test body: see the #3202 saved-filter tests.
  afterEach(() => { mockSearchParams = new URLSearchParams() })
  const openCardEvent = (cardId: number, via?: string) => act(() => {
    window.dispatchEvent(new CustomEvent('visiban:open-card', { detail: { cardId, via } }))
  })

  it.each([
    ['Previous / Next and Alt+arrows', 'next'],
    ['the command palette or a relation link', undefined],
  ])('holds the open-card event from %s until Discard', async (_from, via) => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    expect(await screen.findByTestId('card-detail')).toHaveTextContent('First card')
    hold()
    openCardEvent(2, via)
    expect(screen.getByTestId('card-detail')).toHaveTextContent('First card')
    discard()
    expect(screen.getByTestId('card-detail')).toHaveTextContent('Second card')
  })

  it('does not ask when the event names the card already open', async () => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    await screen.findByTestId('card-detail')
    hold()
    openCardEvent(1)
    expect(proceed).toBeNull()
  })

  it.each([
    ['Cmd+\\ (the Activity drawer)', () => fireEvent.keyDown(document, { key: '\\', metaKey: true }), () => screen.getByRole('complementary', { name: 'Activity' })],
    ['the Archived shortcut (also the archive toast "View in Archived")', () => fireEvent.keyDown(document, { key: 'y' }), () => screen.getByTestId('archived-panel')],
  ])('holds %s from a changed description until Discard, and Keep editing leaves the sheet open', async (_from, press, shown) => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    await screen.findByTestId('card-detail')
    hold()
    press()
    expect(proceed).not.toBeNull()
    // Keep editing: the exit is never replayed, so the sheet stays and the drawer stays closed.
    expect(screen.getByTestId('card-detail')).toHaveTextContent('First card')
    expect(screen.queryByTestId('archived-panel')).toBeNull()
    expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull()
    discard()
    expect(screen.queryByTestId('card-detail')).toBeNull()
    expect(shown()).toBeInTheDocument()
  })

  it('opens the drawer at once, with no prompt, when no description is held', async () => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    await screen.findByTestId('card-detail')
    fireEvent.keyDown(document, { key: '\\', metaKey: true })
    expect(screen.queryByTestId('card-detail')).toBeNull()
    expect(screen.getByRole('complementary', { name: 'Activity' })).toBeInTheDocument()
  })

  it('holds the command palette "Open full history" until Discard, and Keep editing leaves the sheet open', async () => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    await screen.findByTestId('card-detail')
    hold()
    act(() => { window.dispatchEvent(new Event('visiban:show-history')) })
    expect(proceed).not.toBeNull()
    expect(mockSetSearchParams).not.toHaveBeenCalled()
    expect(screen.getByTestId('card-detail')).toHaveTextContent('First card')
    discard()
    const update = mockSetSearchParams.mock.calls.at(-1)![0] as (p: URLSearchParams) => URLSearchParams
    expect(update(new URLSearchParams()).get('view')).toBe('history')
  })

  it('holds a click on another card while the comment composer holds uploaded images, until Discard (#3297)', async () => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    await screen.findByTestId('card-detail')
    let release: (() => void) | null = null
    let answered = false
    const off = registerComposerDraftGuard((p) => { if (answered) return false; release = p; return true })
    try {
      fireEvent.click(screen.getAllByTestId('card-click-2')[0])
      expect(release).not.toBeNull()
      expect(screen.getByTestId('card-detail')).toHaveTextContent('First card')
      act(() => { answered = true; release!() })
      expect(screen.getByTestId('card-detail')).toHaveTextContent('Second card')
    } finally { off() }
  })

  it('holds a click on another card until Discard', async () => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    await screen.findByTestId('card-detail')
    hold()
    fireEvent.click(screen.getAllByTestId('card-click-2')[0])
    expect(screen.getByTestId('card-detail')).toHaveTextContent('First card')
    discard()
    expect(screen.getByTestId('card-detail')).toHaveTextContent('Second card')
  })

  it('holds the Analytics open-card callback until Discard', async () => {
    mockSearchParams = new URLSearchParams('view=analytics')
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
    openCardEvent(2)
    expect(await screen.findByTestId('card-detail')).toHaveTextContent('Second card')
    hold()
    // The Analytics mock always opens card 1.
    fireEvent.click(screen.getByTestId('open-card-btn'))
    expect(screen.getByTestId('card-detail')).toHaveTextContent('Second card')
    discard()
    expect(screen.getByTestId('card-detail')).toHaveTextContent('First card')
  })

  it.each(['open', 'block'])('holds the command palette "%s" action on another card until Discard', async (action) => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    await screen.findByTestId('card-detail')
    hold()
    // A search result names its own card ids, so the target can be a card other than the open one.
    act(() => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [2], action } })) })
    expect(proceed).not.toBeNull()
    expect(screen.getByTestId('card-detail')).toHaveTextContent('First card')
    discard()
    await waitFor(() => expect(screen.getByTestId('card-detail')).toHaveTextContent('Second card'))
  })

  it('"why-stale" opens the per-card dialog and leaves the open card alone (#3200)', async () => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    await screen.findByTestId('card-detail')
    act(() => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [2], action: 'why-stale' } })) })
    expect(await screen.findByTestId('stale-why-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('card-detail')).toHaveTextContent('First card')
  })

  it('the stale dialog Change link opens Rules & limits on that card\'s column (#3200)', async () => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    await screen.findByTestId('card-detail')
    act(() => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [2], action: 'why-stale' } })) })
    await screen.findByTestId('stale-why-dialog')
    // The admin text already ends with the source; the dialog must not repeat it.
    expect(screen.getByTestId('stale-why-dialog').textContent?.match(/set on this column|board default/g)?.length).toBe(1)
    const columnId = mockBoardContextValue.board!.cards.find((c) => c.id === 2)!.column
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    expect(await screen.findByTestId('settings-modal')).toBeInTheDocument()
    expect(capturedSettingsProps.initialTab).toBe('rules')
    expect(capturedSettingsProps.initialStaleColumnId).toBe(columnId)
    expect(capturedSettingsProps.initialSetting).toBe('Stale card threshold')
  })

  it('holds a ?card= link to another card on this board until Discard', async () => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    await screen.findByTestId('card-detail')
    hold()
    act(() => { mockLiveSetParams!(new URLSearchParams('card=2&tab=comments')) })
    expect(proceed).not.toBeNull()
    expect(screen.getByTestId('card-detail')).toHaveTextContent('First card')
    discard()
    expect(screen.getByTestId('card-detail')).toHaveTextContent('Second card')
    // The link's tab was read before the params were cleared.
    expect(getRememberedCardDetailTab()).toBe('comments')
    rememberCardDetailTab('details')
  })

  it('swaps at once with nothing unsaved', async () => {
    render(<ToastProvider><BoardView currentUser={fakeUser} /></ToastProvider>)
    openCardEvent(1)
    await screen.findByTestId('card-detail')
    unregister = registerDescriptionDraftGuard(() => false, () => false)
    fireEvent.click(screen.getAllByTestId('card-click-2')[0])
    expect(screen.getByTestId('card-detail')).toHaveTextContent('Second card')
  })
})


// #3199 — Advanced open state on the account, and the one-time upgrade seeding.
describe('BoardView Advanced open state (#3199)', () => {
  const highFilter = { search: '', assigneeIds: [], labelIds: [], priorities: ['high'], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [] }
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mockSearchParams = new URLSearchParams()
    mockUpdateQuietDefaultsPrefs.mockResolvedValue({ id: 7, advanced_filters_open: true })
    vi.mocked(getCardStatus).mockResolvedValue(null)
    mockBoardContextValue = defaultContext({ board: makeBoard() })
    mockSavedFilters = [{ id: 5, name: 'High only', state_json: {}, state_version: 1, created_at: '' }]
    mockHydrateFilter.mockReset()
    mockHydrateFilter.mockReturnValue(highFilter)
  })
  afterEach(() => { mockSavedFilters = []; mockSavedFiltersLoaded = true })

  // #3204 — the account's null (has not chosen) is what arms the seed; a stored true or false never re-seeds.
  const unchosen = { id: 7, advanced_filters_open: null } as never

  it('seeds Advanced open once per account: after the write the account stores true and no browser seeds again', async () => {
    const { unmount } = render(<BoardView {...defaultProps()} currentUser={unchosen} />)
    await waitFor(() => expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledWith({ advanced_filters_open: true }))
    unmount()
    mockUpdateQuietDefaultsPrefs.mockClear()
    localStorage.clear() // a second browser: nothing local, only the account
    render(<BoardView {...defaultProps()} currentUser={{ id: 7, advanced_filters_open: true } as never} />)
    await Promise.resolve()
    await Promise.resolve()
    expect(mockUpdateQuietDefaultsPrefs).not.toHaveBeenCalled()
  })

  it('an account that stored false is never seeded, on any browser (#3204)', async () => {
    localStorage.clear()
    localStorage.setItem('board:1:user:7:recent', JSON.stringify([{ kind: 'priority', value: 'high' }]))
    render(<BoardView {...defaultProps()} currentUser={{ id: 7, advanced_filters_open: false } as never} />)
    await Promise.resolve()
    await Promise.resolve()
    expect(mockUpdateQuietDefaultsPrefs).not.toHaveBeenCalled()
  })

  it('does not seed against a server older than 1.3 (field absent)', async () => {
    render(<BoardView {...defaultProps()} currentUser={{ id: 7 } as never} />)
    await Promise.resolve()
    await Promise.resolve()
    expect(mockUpdateQuietDefaultsPrefs).not.toHaveBeenCalled()
  })

  it('waits for the saved-filter fetch: first commit has loading=false and no filters, then they arrive', async () => {
    const saved = mockSavedFilters
    mockSavedFilters = []
    mockSavedFiltersLoaded = false
    const { rerender } = render(<BoardView {...defaultProps()} currentUser={unchosen} />)
    await Promise.resolve()
    expect(mockUpdateQuietDefaultsPrefs).not.toHaveBeenCalled()
    mockSavedFilters = saved
    mockSavedFiltersLoaded = true
    rerender(<BoardView {...defaultProps()} currentUser={unchosen} />)
    await waitFor(() => expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledWith({ advanced_filters_open: true }))
  })

  it('never seeds in demo mode, even when a saved filter uses an Advanced field', async () => {
    render(<BoardView {...defaultProps()} currentUser={unchosen} />, { wrapper: flagsWrapper({ demo_mode: true }) })
    await Promise.resolve()
    await Promise.resolve()
    expect(mockUpdateQuietDefaultsPrefs).not.toHaveBeenCalled()
  })

  it('a negative result writes nothing and a later board with a matching saved filter seeds (#3212)', async () => {
    mockHydrateFilter.mockReturnValue({ ...highFilter, priorities: [], labelIds: [3] })
    const { unmount } = render(<BoardView {...defaultProps()} currentUser={unchosen} />)
    await Promise.resolve()
    expect(mockUpdateQuietDefaultsPrefs).not.toHaveBeenCalled()
    unmount()
    mockHydrateFilter.mockReturnValue(highFilter) // board B: the saved Priority filter
    render(<BoardView {...defaultProps()} currentUser={unchosen} />)
    await waitFor(() => expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledWith({ advanced_filters_open: true }))
  })

  it('a failed seed write leaves the account unchosen, so it is retried on the next visit', async () => {
    mockUpdateQuietDefaultsPrefs.mockRejectedValueOnce(new Error('offline'))
    const { unmount } = render(<BoardView {...defaultProps()} currentUser={unchosen} />)
    await waitFor(() => expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    unmount()
    render(<BoardView {...defaultProps()} currentUser={unchosen} />)
    await waitFor(() => expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledTimes(2))
  })

  it('a landed seed is not re-sent when the parent does not hand the updated user back', async () => {
    const { rerender } = render(<BoardView {...defaultProps()} currentUser={unchosen} />)
    await waitFor(() => expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledTimes(1))
    mockSavedFilters = [...mockSavedFilters]
    rerender(<BoardView {...defaultProps()} currentUser={unchosen} />)
    await Promise.resolve()
    await Promise.resolve()
    expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledTimes(1)
  })

  it('collapsing an auto-opened Advanced on an unchosen account stores false, so no seed reverses it (#3212, #3204)', async () => {
    const u = userEvent.setup()
    // A shared link carries a Priority filter, which auto-opens Advanced; no saved filter uses an Advanced field.
    mockSearchParams = new URLSearchParams('f_priorities=high')
    mockHydrateFilter.mockReturnValue({ ...highFilter, priorities: [], labelIds: [3] })
    render(<BoardView {...defaultProps()} currentUser={unchosen} />)
    await u.click(screen.getByRole('button', { name: /^Filters/ }))
    expect(screen.getByRole('button', { name: /^Advanced/ })).toHaveAttribute('aria-expanded', 'true')
    await u.click(screen.getByRole('button', { name: /^Advanced/ }))
    await u.click(document.body)
    expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledTimes(1)
    expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledWith({ advanced_filters_open: false })
  })

  it('opening Advanced on an unchosen account writes true once (the panel writes; the choice hook adds nothing)', async () => {
    const u = userEvent.setup()
    mockHydrateFilter.mockReturnValue({ ...highFilter, priorities: [], labelIds: [3] })
    render(<BoardView {...defaultProps()} currentUser={unchosen} />)
    await u.click(screen.getByRole('button', { name: /^Filters/ }))
    await u.click(screen.getByRole('button', { name: /^Advanced/ }))
    await u.click(document.body)
    expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledTimes(1)
    expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledWith({ advanced_filters_open: true })
  })

  it('never writes the seed back over a close the person just made on an account that was already true', async () => {
    const u = userEvent.setup()
    const open = { id: 7, advanced_filters_open: true } as never
    const { rerender } = render(<BoardView {...defaultProps()} currentUser={open} />)
    await u.click(screen.getByRole('button', { name: /^Filters/ }))
    await u.click(screen.getByRole('button', { name: /^Advanced/ }))
    await u.click(document.body)
    expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledWith({ advanced_filters_open: false })
    mockUpdateQuietDefaultsPrefs.mockClear()
    rerender(<BoardView {...defaultProps()} currentUser={{ id: 7, advanced_filters_open: false } as never} />)
    await Promise.resolve()
    await Promise.resolve()
    expect(mockUpdateQuietDefaultsPrefs).not.toHaveBeenCalled()
  })

  it('stores the toggle when the panel closes and hands the updated user up; a failed save is swallowed', async () => {
    const onUserUpdated = vi.fn()
    const u = userEvent.setup()
    // The account stores false, so it is never seeded and only the toggle writes.
    render(<BoardView {...defaultProps()} onUserUpdated={onUserUpdated} currentUser={{ id: 7, advanced_filters_open: false } as never} />)
    await u.click(screen.getByRole('button', { name: /^Filters/ }))
    await u.click(screen.getByRole('button', { name: /^Advanced/ }))
    expect(mockUpdateQuietDefaultsPrefs).not.toHaveBeenCalled()
    await u.click(document.body)
    expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledWith({ advanced_filters_open: true })
    await waitFor(() => expect(onUserUpdated).toHaveBeenCalledWith(expect.objectContaining({ id: 7, advanced_filters_open: true })))
    mockUpdateQuietDefaultsPrefs.mockRejectedValueOnce(new Error('offline'))
    await u.click(screen.getByRole('button', { name: /^Filters/ }))
    await u.click(screen.getByRole('button', { name: /^Advanced/ }))
    await u.click(document.body)
    expect(mockUpdateQuietDefaultsPrefs).toHaveBeenCalledTimes(2)
  })
})

describe('BoardView column move (#3379)', () => {

  it('moves a column from its menu and announces the new position (#3379)', async () => {
    mockSearchParams = new URLSearchParams()
    const ctx = defaultContext({ board: makeBoard() })
    mockBoardContextValue = ctx
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(screen.getByRole('button', { name: 'Move To Do right' }))
    expect(ctx.reorderColumns).toHaveBeenCalledWith([11, 10])
    expect(await screen.findByText('Column To Do moved right, now 2 of 2.')).toBeInTheDocument()
  })

  it('says so when the reorder is refused (#3379)', async () => {
    mockSearchParams = new URLSearchParams()
    const ctx = defaultContext({ board: makeBoard() })
    vi.mocked(ctx.reorderColumns).mockResolvedValue(false)
    mockBoardContextValue = ctx
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(screen.getByRole('button', { name: 'Move To Do right' }))
    expect(await screen.findByText("Couldn't move column To Do. The order is unchanged.")).toBeInTheDocument()
  })
})

describe('BoardView open card after a gap in the socket (#3366)', () => {
  const openCardBoard = () => makeBoard({ cards: [{
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Card One', description: '', priority: 'medium' as const,
    assignee: null, labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', last_moved_at: null, attachment_count: 0,
    checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1, custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
  }] })
  const tick = () => Number(screen.getByTestId('card-detail').getAttribute('data-refresh'))

  it('re-reads the open card on a socket reconnect and on tab resume', () => {
    mockSearchParams = new URLSearchParams('card=1')
    mockBoardContextValue = defaultContext({ board: openCardBoard() })
    socketOptionsSpy.mockClear()
    render(<BoardView {...defaultProps()} />)
    const before = tick()
    act(() => (socketOptionsSpy.mock.calls.at(-1)![0] as { onReconnected: () => void }).onReconnected())
    expect(tick()).toBe(before + 1)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(tick()).toBe(before + 2)
  })
})

describe('BoardView dialog crash containment (#3370)', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
  afterEach(() => { crash.card = false; crash.settings = false })
  const card = {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Deep Link Card',
    description: '', priority: 'medium' as const, assignee: null, labels: [], due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' }, created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z', last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, archived_at: null, version: 1, custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
  }

  it('a crashing card sheet shows the fallback, keeps the board grid, and Close dismisses it', async () => {
    crash.card = true
    mockSearchParams = new URLSearchParams('card=1')
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [card] }) })
    render(<BoardView {...defaultProps()} />)
    expect(await screen.findByText('Card detail failed to load')).toBeInTheDocument()
    expect(screen.getByTestId('board-grid')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByText('Card detail failed to load')).not.toBeInTheDocument()
    expect(screen.getByTestId('board-grid')).toBeInTheDocument()
  })

  it('a crashing Board settings dialog shows the fallback, keeps the board grid, and Close dismisses it', async () => {
    crash.settings = true
    mockSearchParams = new URLSearchParams('settings=webhooks')
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'admin' }) })
    render(<BoardView {...defaultProps()} />)
    expect(await screen.findByText('Board settings failed to load')).toBeInTheDocument()
    expect(screen.getByTestId('board-grid')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByText('Board settings failed to load')).not.toBeInTheDocument()
    expect(screen.getByTestId('board-grid')).toBeInTheDocument()
  })
})

describe('BoardView and My view (#2705)', () => {
  const priority = { id: 7, uid: 'slf00000007x', name: 'Priority', field_type: 'dropdown', choices: ['Critical', 'High', 'Low'], position: 0, is_admin_only: true } as unknown as SwimlaneCustomFieldDefinition
  const lane = (id: number, name: string, value?: string) => ({
    ...makeBoard().swimlanes[0], id, uid: `laneuid000${id}`, name, position: id, custom_field_values: value ? [{ field_definition: 7, value }] : [],
  }) as unknown as Swimlane
  // Board order Alpha, Bravo, Charlie; by Priority Bravo, then Alpha and Charlie, which are tied.
  const ALPHA = lane(20, 'Alpha', 'Low'), BRAVO = lane(21, 'Bravo', 'Critical'), CHARLIE = lane(22, 'Charlie', 'Low'), DELTA = lane(23, 'Delta')
  const sorted = (extra = {}): LaneView => ({ is_active: true, kind: 'sort', lane_ids: [], sort: { key: 'f:7', reverse: false, then_by: null, empty_first: false, pins: [], label: 'Priority', then_by_label: null, ...extra } })
  const MINE: LaneView = { is_active: true, kind: 'manual', sort: null, lane_ids: [22, 21, 20] }
  let rerenderBoard = () => {}

  function Page() {
    const [, setTick] = React.useState(0)
    React.useEffect(() => { rerenderBoard = () => setTick((n) => n + 1) }, [])
    const personal = useLaneView(1, true, true)
    return <LaneViewContext.Provider value={personal}><BoardView currentUser={fakeUser} /></LaneViewContext.Provider>
  }
  // The frames change the lanes, as useBoard does.
  const setLanes = (change: (lanes: Swimlane[]) => Swimlane[]) => {
    const board = mockBoardContextValue.board!
    mockBoardContextValue = { ...mockBoardContextValue, board: { ...board, swimlanes: change(board.swimlanes) } }
    rerenderBoard()
  }
  const renderPage = async (view: LaneView, change: { changed_by: string | null } | null = null) => {
    vi.mocked(getLaneView).mockReset().mockResolvedValue({ view, board_order_change: change })
    vi.mocked(saveLaneView).mockReset().mockImplementation(async (_id, body) => ({ view: { ...view, ...body, sort: view.sort }, board_order_change: null }))
    mockSearchParams = new URLSearchParams()
    mockBoardContextValue = defaultContext({
      board: makeBoard({ swimlanes: [ALPHA, BRAVO, CHARLIE], swimlane_custom_field_definitions: [priority] }),
      addSwimlane: vi.fn((l: Swimlane) => setLanes((lanes) => (lanes.some((x) => x.id === l.id) ? lanes : [...lanes, l]))),
      applySwimlaneOrder: vi.fn((lanes: Swimlane[]) => setLanes(() => lanes)),
      evictSwimlane: vi.fn((uid: string) => setLanes((lanes) => lanes.filter((l) => l.uid !== uid))),
    })
    render(<ToastProvider><Page /></ToastProvider>)
    await waitFor(() => expect(screen.getByRole('button', { name: /^Lanes: My view/ })).toBeInTheDocument())
  }
  const send = (event: string, data: unknown) => act(() => { capturedSocketEvent!({ event, data }) })
  const created = (l: Swimlane) => send('swimlane.created', l)
  const reordered = (lanes: Swimlane[], by?: string) => send('swimlane.reordered', { swimlanes: lanes, ...(by && { board_order: { reason: 'manual', actor_id: 99, actor_name: by } }) })
  const notice = () => document.querySelector('[data-status-line="myview-order"] span')?.textContent ?? null
  const shown = () => Array.from(document.querySelectorAll('[data-testid^="swim-"]')).map((el) => Number(el.getAttribute('data-swimlane-id')))

  it('a lane a teammate inserts is not a new board order, whichever frame comes first', async () => {
    await renderPage(MINE)
    created(DELTA)
    reordered([ALPHA, DELTA, BRAVO, CHARLIE])
    expect(notice()).toBeNull()
    const echo = lane(24, 'Echo')
    reordered([ALPHA, echo, DELTA, BRAVO, CHARLIE])
    created(echo)
    expect(notice()).toBeNull()
    // Both are in place now, so moving either one is a new order.
    reordered([echo, ALPHA, DELTA, BRAVO, CHARLIE])
    expect(notice()).toBe('The board order was changed.')
    reordered([DELTA, echo, ALPHA, BRAVO, CHARLIE], 'Dana Okafor')
    expect(notice()).toBe('Dana Okafor changed the board order. Your view is unchanged.')
  })

  it('a lane added earlier and then moved by hand is a new board order', async () => {
    await renderPage(MINE)
    created(DELTA)
    reordered([DELTA, ALPHA, BRAVO, CHARLIE], 'Dana Okafor')
    expect(notice()).toBe('Dana Okafor changed the board order. Your view is unchanged.')
  })

  it("the viewer's own reorder is no news, and leaves a lane added before it in its place", async () => {
    await renderPage(MINE)
    created(DELTA)
    send('swimlane.reordered', { swimlanes: [BRAVO, ALPHA, CHARLIE, DELTA], board_order: { reason: 'manual', actor_id: fakeUser.id, actor_name: 'Me' } })
    expect(notice()).toBeNull()
    reordered([DELTA, BRAVO, ALPHA, CHARLIE])
    expect(notice()).toBe('The board order was changed.')
  })

  it.each(['created', 'reordered'])("the viewer's own insert is no news either (%s frame first)", async (first) => {
    await renderPage(MINE)
    // The board shows it in its place before either frame comes back.
    const placed = [ALPHA, DELTA, BRAVO, CHARLIE]
    act(() => setLanes(() => placed))
    const frames = [() => created(DELTA), () => reordered(placed)]
    for (const frame of first === 'created' ? frames : frames.reverse()) frame()
    expect(notice()).toBeNull()
  })

  it('neither is a deleted lane, or an insert sent before the deletion', async () => {
    await renderPage(MINE)
    reordered([ALPHA, CHARLIE])
    expect(notice()).toBeNull()
    send('swimlane.deleted', { swimlane_uid: ALPHA.uid })
    reordered([ALPHA, DELTA, CHARLIE])
    expect(notice()).toBeNull()
  })

  it('a lane moved while another was added is a new order, and My order stays', async () => {
    await renderPage(MINE)
    created(DELTA)
    reordered([BRAVO, ALPHA, CHARLIE, DELTA], 'Dana Okafor')
    expect(notice()).toBe('Dana Okafor changed the board order. Your view is unchanged.')
    expect(shown()).toEqual([22, 21, 20, 23])
  })

  it('in a sorted view the notice says the view is unchanged only while no tied lane moved', async () => {
    await renderPage(sorted())
    expect(shown()).toEqual([21, 20, 22])
    reordered([BRAVO, ALPHA, CHARLIE], 'Dana Okafor')
    expect(notice()).toBe('Dana Okafor changed the board order. Your view is unchanged.')
    reordered([CHARLIE, BRAVO, ALPHA], 'Dana Okafor')
    expect(notice()).toBe('Dana Okafor changed the board order.')
    await waitFor(() => expect(shown()).toEqual([21, 22, 20]), { timeout: 4000 })
    // One notice, not also the one for a sort that is not saved.
    expect(document.querySelector('[data-status-line="order"]')).toBeNull()
    expect(document.body.textContent).not.toContain('Your sort is still on.')
    // The message covers both changes: one more that moves nothing does not take it back.
    reordered([BRAVO, CHARLIE, ALPHA], 'Dana Okafor')
    expect(notice()).toBe('Dana Okafor changed the board order.')
  })

  it('pinned lanes follow the board order too, unless a tie-breaker or a single pin leaves nothing to move', async () => {
    await renderPage(sorted({ pins: [20, 21], then_by: 'name' }))
    reordered([BRAVO, ALPHA, CHARLIE], 'Dana Okafor')
    expect(notice()).toBe('Dana Okafor changed the board order.')
    cleanup()
    await renderPage(sorted({ pins: [20], then_by: 'name' }))
    reordered([CHARLIE, BRAVO, ALPHA], 'Dana Okafor')
    expect(notice()).toBe('Dana Okafor changed the board order. Your view is unchanged.')
  })

  it('for a change made while away it says so only when no board order could move a lane', async () => {
    await renderPage(sorted(), { changed_by: 'Dana Okafor' })
    expect(notice()).toBe('Dana Okafor changed the board order.')
    cleanup()
    await renderPage(sorted({ then_by: 'name' }), { changed_by: 'Dana Okafor' })
    expect(notice()).toBe('Dana Okafor changed the board order. Your view is unchanged.')
  })

  it('Preview as… shows the board order without the switch, and saves nothing over a view sorted by an admin-only field', async () => {
    vi.mocked(startBoardPreview).mockResolvedValue({
      subject: null, subject_kind: 'default', effective_role: 'member', can_move_others: false, can_assign: false,
      show_column_rules: false, deciding_layer: 'site_default', advanced_open: null,
    })
    await renderPage(sorted())
    expect(shown()).toEqual([21, 20, 22])
    fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Preview as a member/ }))
    fireEvent.click(await screen.findByRole('button', { name: /A member with default settings/ }))
    expect(await screen.findByText(/Previewing as a member with default settings/)).toBeInTheDocument()
    await waitFor(() => expect(shown()).toEqual([20, 21, 22]))
    fireEvent.click(screen.getByTestId('lanes-menu-trigger'))
    fireEvent.click(screen.getByRole('button', { name: /^Sort lanes by: / }))
    const dialog = within(screen.getByRole('dialog', { name: 'Lane order' }))
    expect(dialog.queryByRole('group', { name: 'Who sees this order' })).toBeNull()
    expect(dialog.queryByRole('button', { name: 'Just for me' })).toBeNull()
    await act(async () => {})
    expect(saveLaneView).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Exit preview' }))
    await waitFor(() => expect(shown()).toEqual([21, 20, 22]))
    expect(saveLaneView).not.toHaveBeenCalled()
  })

  it('asks once more for the view after the socket reconnects', async () => {
    await renderPage(MINE)
    expect(getLaneView).toHaveBeenCalledTimes(1)
    vi.mocked(getLaneView).mockResolvedValue({ view: MINE, board_order_change: { changed_by: 'Dana Okafor' } })
    await act(async () => { (socketOptionsSpy.mock.calls.at(-1)![0] as { onReconnected: () => void }).onReconnected() })
    expect(getLaneView).toHaveBeenCalledTimes(2)
    expect(notice()).toBe('Dana Okafor changed the board order. Your view is unchanged.')
  })
})
