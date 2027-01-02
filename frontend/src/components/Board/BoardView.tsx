import { parseScrollParam } from "../../utils/parentReturnScroll";
import { OUTSIDE_MOVE_EVENT } from "../../utils/outsideMove";
import type { BoardSlice } from "./flowMetrics/analyticsUrlState";
import type { EntryFillTarget } from "./entryResolve";
import { CardSectionsContext, WeightLimitActiveContext, useResolvedCardSections } from "./cardSections";
import { boardHasEntryRequirements, cardEntryUnmetCount, entryMode, entryWarnSentence, isForwardMove, unmetRequirements } from "../../utils/entryRequirements";
import { inProgressCount, resolveCommitmentColumn } from "../../utils/commitment";
import { parseDueRangeParams } from "../../utils/dueRangeFilter";
import { sanitizeSubColumnIds, sanitizeTrackStates } from "../../utils/stageFilter";
import React, { useState, useCallback, useContext, useEffect, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { useFocusWhenPresent } from "../../hooks/useFocusWhenPresent";
import { shareLinkIssuedAtFromEvent, shareLinkPatchFromEvent, stripPerUserBoardFields } from "../../utils/boardEventPayload";
import { boardColorsInUse } from "../../utils/boardColors";
import { getCardChildrenRollup, getCardParentState, getCardStatus } from "../../api/cards";
import { activeDueDate, plannedStateMovesWithCard, type CardPlannedFields } from "../../utils/plannedFields";
import { classifyCardUrgency } from "../../utils/cardUrgency";
import { CARD_PARENT_REFETCH_EVENT } from "../Card/cardParent";
import { OWN_CARD_SAVED_EVENT } from "./entryResolve";
import { OWN_LANES_SAVED_EVENT } from "../../utils/healthStatus";
import { resetTour, updateQuietDefaultsPrefs } from "../../api/auth";
import { shouldSeedAdvancedOpen } from "../../utils/advancedFiltersSeed";
import { pinnedDimensionStates } from "../../utils/dimensionChips";
import { changedDimension, changedTrackValue, COMPACT_MARKS_TEXT, movedIntoEntryColumn, useFirstMeetMessage } from "../../hooks/useFirstMeetMessage";
import { useOnboardingTourRunning } from "../../utils/onboardingTourRunning";
import { UpgradeLine } from "./FirstMeetMessage";
import { getGroup } from "../../api/groups";
import { clearExampleCards } from "../../api/boards";
import { useLocation, useSearchParams } from "react-router-dom";
import SummaryView from "./SummaryView";
import SummaryWidgets from "./SummaryWidgets";
import { useJoinedToast } from "../Common/useJoinedToast";
import AnalyticsView from "./LazyAnalyticsView";
import { clearAnalyticsParams } from "./flowMetrics/analyticsUrlState";
import HistoryView from "./HistoryView";
import { HISTORY_MODE_PARAM } from "./historyMode";
import { useBoardSocket } from "../../hooks/useBoardSocket";
import { useFirstOpenReplay } from "../../hooks/useFirstOpenReplay";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { markArrival, clearArrivals, arrivalAnnouncement, ANNOUNCE_COALESCE_MS, type RemoteMove } from "../../utils/arrivalCue";
import { useLiveAnnouncer, laneStateMessage, boardStateMessage } from "../../hooks/useLiveAnnouncer";
import { useDragSensors } from "../../hooks/useDragSensors";
import { LONG_PRESS_SLOP_PX } from "../../utils/longPress";
import { markBoardTreePointerEvent } from "../../hooks/useCardSheetPlacement";
import type { BoardEvent } from "../../hooks/useBoardSocket";
import { BoardOfflineBanner, BoardEmptyState, BoardNoMatchState, ViewOnlyNotice } from "./BoardStates";
import { BoardPreviewBanner } from "./BoardPreviewBanner";
import { PreviewAsDialog } from "./PreviewAsDialog";
import { PREVIEW_READ_ONLY_REASON, previewBoard } from "../../utils/boardPreview";
import { noColumnsSentence, noMatchLine } from "./boardStateCopy";
import BoardConnectionStatus from "./BoardConnectionStatus";
import { useIsBoardSocketStale } from "../../hooks/useBoardLastEvent";
import BoardChromeMenu, { BoardTabsRowReveal } from "./BoardChromeMenu";
import { useBoardChromeCollapse } from "../../hooks/useBoardChromeCollapse";
import { useToolbarGiveWay, GIVE_WAY_LAST_STEP } from "../../hooks/useToolbarGiveWay";
import { BoardHeaderPhoneSlotsContext, BoardHeaderSlotContext } from "./boardHeaderSlot";
import {
  DndContext,
  DragOverlay,
  closestCenter,
  useDroppable,
} from "@dnd-kit/core";
import { prefersReducedMotion, useCardSettle, useColumnToggleFade } from "../../hooks/useMotion";
import type { DragEndEvent, DragStartEvent, DragOverEvent, CollisionDetection } from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy, arrayMove } from "@dnd-kit/sortable";
import type { BoardMembership, BoardPreviewDescriptor, Card, ChildrenViewLane, CardMovedEventPayload, CardParent, Column, CustomFieldDefinition, CustomFieldSet, Label, SavedFilter, ShareLinkUpdatedPayload, Swimlane, SwimlaneCustomFieldDefinition, User, WebhookChangedPayload } from "../../types";
import { activityActorName, userDisplayName } from "../../types";
import { mergeSwimlaneFromBroadcast } from "../../utils/swimlaneMerge";
import { hasActiveWeightLimit, placementVerdict, trippedLimitSentence } from "../../utils/placementLimits";
import { canOverride, overrideEligibility } from "../../utils/forceOverride";
import type { CellDrag } from "./BoardCell";
import { cardPickupSentence, moveRefusalsFor, drawnForecastAxes, forecastPickupClause, summarizeForecast } from "../../utils/dropForecast";
import { isOwnMoveBack } from "../../utils/ownMoves";
import { useDropForecast } from "../../hooks/useDropForecast";
import { resolveRollupField } from "../../utils/laneRollup";
import { entryCriteriaFor, entryCriteriaSentence, needsEntryConfirm } from "../../utils/columnPolicy";
import PolicyConfirmModal from "./PolicyConfirmModal";
import { useBoardContext } from "../../contexts/BoardContext";
import ColumnHeader from "./ColumnHeader";
import { useStaleThresholdRefetch } from "../../hooks/useStaleThresholdRefetch";
import { ADD_CARD_EVENT } from "../../utils/addCardEvent";
import ColumnSeparator from "./ColumnSeparator";
import { BAND_MAX_WIDTH, boardGridMinWidth, boardGridTemplate, clampColumnWidth, columnTrack, trackFloor, trackFr, useBoardViewWidthVar, useTallestBandVar, type BoardTrack, type InsertSpot } from "./boardGrid";
import RowSeparator from "./RowSeparator";
import SwimlaneRow from "./SwimlaneRow";
import PhoneBoard from "./PhoneBoard";
import { cellOrderOf } from "../../utils/phoneReorder";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { useFocusAcrossLayoutSwap } from "../../hooks/useFocusAcrossLayoutSwap";
import CardItem from "../Card/CardItem";
import { CARD_FACE_CLOCK_MS, CardFaceClockContext } from "../Card/cardFaceClock";
import { canEditCardContent, canModifyOthersContentInDemo } from "../../utils/cardContentAccess";
import { RollupLoadingContext } from "../Card/rollupLoading";
import { parseCardDetailTab, rememberCardDetailTab, type CardDetailTab } from "../Card/cardDetailTabMemory";
import { adjacentCardIds as computeAdjacentCardIds } from "../../utils/cardSheetAdjacency";
import { type CardNavCell, BOARD_CARD_NAV_KEYS, boardCardNavTarget, revealUnderStickyLayers, type BoardCardNavKey } from "../../utils/boardCardNav";
import { lazyChunk } from "../Common/lazyChunk";

// #3374: the card sheet and board settings are fetched on first open. Quiet: they float over the board,
// so a visible loading line would sit in the wrong place; the live region still announces the load.
const CardDetail = lazyChunk(() => import("../Card/CardDetail"), { label: "the card", quiet: true });
const BoardSettingsModal = lazyChunk(() => import("./BoardSettingsModal"), { label: "Board settings", quiet: true });
import { cardDraftBlocks, descriptionDraftBlocks } from "../Card/descriptionDraftGuard";
import CardSummary from "../Card/CardSummary";
import AddColumnModal from "./AddColumnModal";
import { activeWipLimit } from "../../utils/wipLimit";
import { CARD_ACTIVITY_EVENT, type CardActivityRequest } from "../../utils/cardActivityRequest";
import InlineAddField from "./InlineAddField";
import { publishPageActions } from "../../utils/pageActions";
import AddSwimlaneModal from "../Swimlane/AddSwimlaneModal";

import { canEditSwimlaneFieldOrder } from "../../utils/swimlaneFieldOrder";
import BoardExportModal from "./BoardExportModal";
import { useOverflowSeenPref } from "../../hooks/useOverflowSeenPref";
import { useIsLargeViewport } from "../../hooks/useIsLargeViewport";
import OverflowMenu from "../Layout/OverflowMenu";
import type { OverflowItem } from "../Layout/OverflowMenu";
import { formatShortcut, formatAriaKeyshortcuts } from "../../utils/platform";
import { isCardSheetKey } from "../../utils/keyboard";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";
import { ExportIcon, HistoryIcon, OverlayIcon, PresetIcon } from "./toolbarIcons";
import BoardViewMenu from "./BoardViewMenu";
import AttentionStrip from "./AttentionStrip";
import MovedHereNote from "./MovedHereNote";
import { boardActionsMovedText, movedModes, viewMovedText } from "./movedHereText";
import RelationsView, { type RelationsFocusRequest } from "./RelationsView";
import { useThrottledTick } from "../../hooks/useThrottledTick";
import FilterBar, { countActiveFilters, EMPTY_FILTER } from "./FilterBar";
import LaneOrderControl, { LaneLiveTag, LaneNoValueDivider, LaneSortBandSlot } from "./LaneOrderControl";
import { formatFrozenTime, cardWriteSubject, laneFrameOrigin, laneFrameSubject, useLiveLaneOrder, type LiveLaneOrder } from "../../hooks/useLiveLaneOrder";
import { useLaneReorder } from "./useLaneReorder";

/** Escape during a card, column or lane drag cancels only the drag (above the lane pick-up at 22, below board popovers at 25). */
const BOARD_DRAG_ESCAPE_PRIORITY = 23;
import { useSaveBoardOrder } from "./useSaveBoardOrder";
import { boardOrderFilterLabels, buildFilterChips } from "./filterChips";
import type { BoardOrderEvent } from "../../utils/boardOrder";
import { useLaneSort, type LaneSortState } from "../../hooks/useLaneSort";
import { laneOrderToolbarLabel, myViewAccessibleName, myViewSummary, laneSortBandMeter, laneSortBandValue, laneSortSummary, parseLaneSortParams, serverLaneSortValues, wholeLaneSortKeys, writeLaneSortParams, noValueGroupLabel, noValueGroupPlacement, ordinal as laneOrdinal } from "../../utils/laneSort";
import { laneDropTarget, laneDropLabel, laneDropSentence } from "../../utils/laneDropTarget";
import SavedFiltersDropdown from "./SavedFiltersDropdown";
import SavedFilterTabs from "./SavedFilterTabs";
import FilterPanel, { type FilterPanelRequest } from "./FilterPanel";
import { useFilterUndo, type BoardViewParams } from "../../hooks/useFilterUndo";
import { describeBoardView, hasFilterParams, linkedView } from "../../utils/boardViewDiff";
import YourViewIndicator, { LinkedViewAnnouncer } from "./YourViewIndicator";
import { useAppliedSavedFilter } from "../../hooks/useAppliedSavedFilter";
import FilterBarReveal from "./FilterBarReveal";
import FilterChipEditor, { type ChipEditorRequest } from "./FilterChipEditor";
import { addedValues, recordRecent } from "../../utils/filterRecent";
import { captureMenuAnchor } from "../../utils/menuAnchor";
import KeyboardShortcutsOverlay from "./KeyboardShortcutsOverlay";
import { SHOW_BOARD_SHORTCUTS_EVENT } from "../Layout/shellNavModel";
import Tooltip from "../Common/Tooltip";
import HideFilterBarButton, { focusFiltersTrigger } from "./HideFilterBarButton";
import BulkActionToolbar, { type BulkHeld } from "./BulkActionToolbar";
import { columnHeaderMarks } from "../../utils/columnHeaderMarks";
import { columnRulesById } from "../../utils/columnRulesLine";
import CardContextMenu, { type CardMenuAnchor, type CardMenuCloseReason } from "../Card/CardContextMenu";
import CardDeleteConfirm from "../Card/CardDeleteConfirm";
import { BOARD_SCROLL_SELECTOR, findBoardCardElement } from "../../hooks/useCardSheetPlacement";
import {
  CARD_ACTION_EVENT, CARD_TARGET_QUERY_EVENT, MOVES_PAUSED_REASON, archiveCards, assignCards, cardActionEntries, cardLink,
  cardTargetSummary, contextMenuTargetIds, moveCardsToColumn, parseMoveChoice, reorderChoices, resolveCardTarget, setCardsPriority, successMessage,
  type CardActionContext, type CardActionDetail, type CardActionId, type CardTargetQueryDetail, type ReorderStep, type SubColumnStep, subColumnChoices,
} from "../../utils/cardActions";
import { moveRefusedCardIds, withMoveRefusalSentence } from "../../utils/cardMoveAccess";
import { boardHasColumnRules } from "../../utils/columnRulesVisibility";
import { COLUMN_RULES_LOCKED_REASON, OPEN_ADVANCED_FILTERS_EVENT, TOGGLE_COLUMN_RULES_EVENT, publishAdvancedFiltersBoard, publishColumnRulesSwitch } from "../../utils/columnRulesSwitchStore";
import { ToastRegionSlot } from "../../contexts/ToastContext";
import { useToast } from "../../contexts/useToast";
import { cardMovedActivity, cardSubColumnIndex, movedBetweenSteps, isDimensionField, isGatedStage, isPinnedValueField, notifyLeaveWarning, LEAVE_WARNING_KEY, stageSubColumns, subColumnNeighbors, dimensionFlagChanged } from "../../utils/stages";
import { reappliedRequirementLine, requirementsReappliedByTrackRemoval } from "../../utils/stageSettings";
import ArchivedCardsPanel from "./ArchivedCardsPanel";
import OnboardingTour from "./OnboardingTour";
import ExampleCardsStrip from "./ExampleCardsStrip";
import { clearedExamplesMessage } from "../../utils/exampleCards";
import { hasEmptyAddableCell } from "./onboardingTourSteps";
import { roleCanComment, roleCanEditCards } from "../../utils/boardRoles";
import LensView from "./Lens/LensView";
import LensConnectionModal from "./LensConnectionModal";
import { getLensConnection } from "../../api/gitLens";
import type { LensConnection } from "../../types";
import { useViewPrefs } from "../../hooks/useViewPrefs";
import { useCardLayoutPref } from "../../hooks/useCardLayoutPref";
import { useCardDensityOverride } from "../../hooks/useCardDensityOverride";
import LensToolbar from "./Lens/LensToolbar";
import { isBoardTabDeemphasized, LENS_ONLY_BOARD_TOOLTIP } from "./lensTabState";
import { lensFilterActiveCount } from "./Lens/lensDims";
import { FilterIcon } from "./toolbarIcons";
import { useBoardPan } from "../../hooks/useBoardPan";
import { useBoardEndSpace } from "../../hooks/useBoardEndSpace";
import { usePersistedFilters } from "../../hooks/usePersistedFilters";
import { useSavedFilters } from "../../hooks/useSavedFilters";
import { useBoardResync } from "../../hooks/useBoardResync";
import { useVisibilityResync } from "../../hooks/useVisibilityResync";
import { computedValueEventUpdater, useComputedValueDefinitions } from "../../hooks/useComputedValueDefinitions";
import { useComputedValueResults } from "../../hooks/useComputedValueResults";
import { BAND_DEFAULT_COUNT } from "../../utils/laneBand";
import { computedValueFilterParams } from "../../api/computedValues";
import { COMPUTED_VALUE_BAND_VISIBLE } from "../../utils/computedValues";
import type { BandComputedValues } from "./SwimlaneValues";

/** sessionStorage: the "values now count shown cards" line has been said this session (#1851). */
const VALUES_FILTER_NOTE_KEY = "visiban:swimlane-values-filter-note";
const VALUES_FILTER_NOTE = "Swimlane values now count shown cards only, marked \u201cof shown\u201d.";
/** Socket events that can change a swimlane value (#1851); the rest leave the numbers alone, a card extension's edit (#2452) included. */
const VALUES_EVENT_RE = /^(?!card\.extension_changed$)(card|swimlane|column|label|custom_field|computed_value)\./;
import { useDeferredResync } from "../../hooks/useDeferredResync";
import SectionErrorBoundary from "../SectionErrorBoundary";
import BoardActivityDrawer from "./BoardActivityDrawer";
import type { ActivityEntry, DrawerTab } from "./BoardActivityDrawer";
import { ACTIVITY_FEED_LIMIT, boardOrderActivityEntry, boardOrderEntryId, createEntryId, mergeActivityFeeds, movementEntryId, useBoardActivityHistory } from "./boardActivityHistory";
import { useCardSearch } from "../../hooks/useCardSearch";
import { todayInTimezone } from "../../utils/date";
import { useGridOverlayPref } from "../../hooks/useGridOverlayPref";
import { useAttentionStripPref } from "../../hooks/useAttentionStripPref";
import { useBoardPreset } from "../../hooks/useBoardPreset";
import { formatPresetDifference, getBoardPreset, listBoardPresets, presetSummary } from "../../boardPresets/registry";
import { PRESET_COMMAND_EVENT, type PresetCommand } from "../../boardPresets/activePresetStore";
import type { BoardPresetId, NoticeKey } from "../../types";
import { usePresetNoticeToast } from "./usePresetNoticeToast";
import { useOverlayClock } from "../../hooks/useOverlayClock";
import { useStableMap, useStableSet } from "../../hooks/useStableContents";
import { dwellOverlay } from "../../gridOverlays/builtin/dwell";
import { NONE_OVERLAY_ID, getGridOverlay, listGridOverlays, resolveGridOverlayId } from "../../gridOverlays/registry";
import { buildGridOverlayState } from "../../gridOverlays/slot";
import GridOverlayLegend from "./GridOverlay/GridOverlayLegend";
import { filterCards, unionSearchIds, hasActiveClientFilters, pruneStaleFilters } from "../../utils/filterCards";
import { parseShowChips, writeShowChips, showChipCardIds, showChipCounts, type ShowChipFilter } from "../../utils/showChips";
import { BoardCountStatus, ToolbarShowChips } from "./ShowChips";
import LaneJumpPicker from "./LaneJumpPicker";
import LanesMenu from "./LanesMenu";
import { laneOrderDiffers, lanesInMyOrder, NEW_LANE_TAG } from "../../utils/laneView";
import { useLaneViewContext } from "../../contexts/useLaneViewContext";
import { adjacentLaneId, laneEdgeAnnouncement, laneJumpAnnouncement, laneStatusCounts, type LaneJumpEntry } from "../../utils/laneJump";
import ModalWrapper from "../shared/ModalWrapper";
import StaleWhyDialog from "../Card/StaleWhyDialog";
import { useInstanceFlags } from "../../contexts/InstanceFlagsContext";
import { isImeComposing } from "../../utils/imeComposition";
import { firstNotDoneColumn, wouldBecomeIntakeColumn } from "../../utils/intakeColumn";
import { columnPositionOptions, defaultColumnIndex, newSwimlanePositionText, placementIndex } from "../../utils/newColumnPosition";
import { parseParentFilterParam, parseParentLaneFilterParam } from "../../utils/parentFilter";
import { type LaneFieldKey, countUnusableLaneRules, isLaneFilterActive, laneFilterFields, laneIdsHiddenByFilter, parseLaneFilterParam, pruneLaneFilter, serializeLaneFilterParam, withHideUnmatched, withLaneItems } from "../../utils/laneFilter";
import { useLaneFilterNotice } from "../../hooks/useLaneFilterNotice";
import ChildrenModeView from "./ChildrenModeView";
import DimensionMatrixView from "./DimensionMatrixView";
import { MATRIX_MAX_LANE_IDS, matrixDimensionFilters, matrixLockedDimensionIds, setDimensionKeys, toggleDimensionResolution } from "../../utils/matrixDimensionFilters";
import { InfoIcon } from "../Common/StatusIcons";
import { ignoredFilterNames, shortFilterName } from "../../utils/viewFilters";
import type { MatrixDimensionFilter } from "../../utils/dimensionMatrix";
import type { DimensionFilterResolution } from "../../utils/dimensionFilter";
import { ToggleField } from "../Common/Toggle";
import EditSwimlaneModal from "./EditSwimlaneModal";
import { useChildrenLaneCountsFrom, useChildrenLaneRollups } from "../../hooks/useChildrenLaneCounts";
import { childBoardHint, isChildrenParams, loadChildrenOptions, loadShowMode, nextShowMode, resolveLaneParam, saveChildrenOptions, saveShowMode, writeChildrenParams, type BoardShowMode, type ChildrenModeOptions, type PlannedOption } from "../../utils/childrenMode";
import { WarningIcon } from "../Common/StatusIcons";
import { appendPosition, groupCardsByLane, NO_CARDS } from "../../utils/cardsByCell";
import { parseReauthError, type WebhookTakeOverReturn } from "../../api/webhooks";
import { useBoardNeedsReassignment } from "../../hooks/useBoardNeedsReassignment";
import { useColumnRulesSwitch } from "../../hooks/useColumnRulesSwitch";
import { staleCountsByColumn } from "../../utils/columnStaleCount";
import ColumnFilterChip from "./ColumnFilterChip";
import type { ColumnFilterKind, ColumnQuickFilter } from "../../utils/columnQuickFilter";
import { NeedsReassignmentContext, withoutNeedsReassignment } from "./needsReassignment";
import { PeopleContext } from "../../contexts/PeopleContext";
import { buildPeople } from "../../utils/people";
import { singleKeyShortcutBlocked, useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";

interface Props {
  onBoardDeleted?: () => void;
  userTimezone?: string;
  userDateFormat?: string;
  userTimeFormat?: string;
  closeEditorOnEnter?: boolean;
  currentUser?: User | null;
  onUserUpdated?: (user: User) => void;
  /** "Fill in" on an entry refusal in the card sheet's Move popover or the peek's Move form (#2571). */
  onEntryFillIn?: (target: EntryFillTarget) => void;
  /** #3202: told whenever a Preview as… starts or ends, so the page can turn off the write controls it draws outside this view (the header's star, health status and rename). */
  onPreviewingChange?: (previewing: boolean) => void;
  /**
   * #3122 — Board actions ⋮ opens with "Rename board" for admins. The board name is drawn by the page header
   * (App's BoardPage), so the page owns the inline rename field and passes this to turn the name into it.
   * Absent (a unit test rendering BoardView alone) leaves the item out.
   */
  onRenameBoard?: () => void;
}

function ColumnTrashZone() {
  const { setNodeRef, isOver } = useDroppable({ id: "trash:column" });
  return (
    <div
      ref={setNodeRef}
      aria-label="Drop here to delete column"
      // Absolutely placed so it never adds a track to the shared grid (#2300).
      className={`absolute inset-y-0 right-0 w-20 flex items-center justify-center px-2 border-l transition-colors ${
        isOver
          ? "bg-danger/50 border-danger/60"
          : "bg-danger/30 border-line"
      }`}
    >
      <span className={`text-xs font-medium whitespace-nowrap ${isOver ? "text-fg" : "text-fg-secondary"}`}>
        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 mx-auto mb-0.5" viewBox="0 0 20 20" fill="currentColor">
          <path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" />
        </svg>
        Delete
      </span>
    </div>
  );
}

// All board sub-view tab names. "lens" is conditionally available (only when
// the board has a lens connection and the current user has git_lens_enabled).
type BoardViewName = "board" | "summary" | "history" | "analytics" | "lens";

/**
 * The toolbar's tab strip. On a phone it is narrower than its tabs (#2348), so the active tab is scrolled
 * into view when the view changes and a right-edge fade shows that more tabs sit past the edge. The fade is a
 * mask (no color token needed) and only applies below 600px while the strip is scrolled short of its end.
 * Every view's toolbar (Board, Summary, full history, Analytics, Lens) renders its tabs through this strip
 * (#2395): each view mounts its own toolbar, so a strip only in the board view never saw the active tab
 * change, and the other views clipped a fifth (Lens) tab with no fade.
 */
export function ViewTabStrip({ view, children }: { view: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState(false);
  const measure = useCallback(() => {
    const el = ref.current;
    if (el) setFade(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>('[aria-current="page"]');
    // jsdom has no scrollIntoView.
    if (active && typeof active.scrollIntoView === "function") active.scrollIntoView({ inline: "nearest", block: "nearest" });
    measure();
  }, [view, measure]);
  useEffect(() => {
    window.addEventListener("resize", measure);
    // A tab that mounts late (Lens waits on a connection and a flag) or changes width resizes the
    // content without a scroll or window resize, so watch the strip and its content box (#2395).
    // jsdom has no ResizeObserver; the listeners alone are the fallback.
    let ro: ResizeObserver | undefined;
    const el = ref.current;
    if (el && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measure);
      ro.observe(el);
      if (el.firstElementChild) ro.observe(el.firstElementChild);
    }
    return () => {
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [measure]);
  return (
    <div
      ref={ref}
      onScroll={measure}
      data-testid="view-tab-strip"
      data-fade={fade ? "true" : undefined}
      className={`min-w-0 max-w-full overflow-x-auto max-[599px]:flex-1 max-[599px]:min-w-20 max-[599px]:scroll-pe-6 ${
        fade ? "max-[599px]:[mask-image:linear-gradient(to_right,#000_calc(100%-24px),transparent)]" : ""
      }`}
    >
      {children}
    </div>
  );
}

export function ViewToggle({
  view,
  onChange,
  showLens = false,
  deemphasizeBoard = false,
}: {
  view: BoardViewName;
  onChange: (v: BoardViewName) => void;
  /** Whether to render the read-only "Lens" tab (gated on connection + flag). */
  showLens?: boolean;
  /**
   * Mute the Board tab (lens configured + zero native swimlanes, #1063). Stays a
   * normal, enabled, one-click button — only its weight and a tooltip change.
   */
  deemphasizeBoard?: boolean;
}) {
  const singleKeys = useSingleKeyShortcuts();
  // Bare-letter shortcut per view. Rendered in the tooltip and exposed via
  // `aria-keyshortcuts` so screen readers can announce the binding. Keys are
  // platform-agnostic (single printable character — same on Mac/Linux/Win).
  const btn = (
    label: string,
    val: BoardViewName,
    shortcut: string,
    tourStep?: string,
    muted = false,
  ) => {
    const hint = singleKeys ? ` (${shortcut.toUpperCase()})` : "";
    return (
    <Tooltip
      content={
        muted
          ? `${LENS_ONLY_BOARD_TOOLTIP}${hint}`
          : `${label}${hint}`
      }
    >
      <button
        onClick={() => onChange(val)}
        className={`text-sm px-3 h-10 max-[599px]:h-11 max-[599px]:w-full max-[599px]:px-1 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 border-b-2 transition focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis ${
          view === val
            ? "text-fg font-bold border-primary"
            : muted
              ? "text-fg-secondary italic border-transparent hover:text-fg"
              : "text-fg-secondary border-transparent hover:text-fg"
        }`}
        aria-current={view === val ? "page" : undefined}
        aria-keyshortcuts={singleKeys ? shortcut.toUpperCase() : undefined}
        {...(muted ? { "data-deemphasized": "true" } : {})}
        {...(tourStep ? { "data-tour-step": tourStep } : {})}
      >
        {/* #3257: the active tab is bold, so every tab reserves its bold width with a hidden bold copy; a switch moves no neighbor. */}
        {/* The bold copy is a pseudo-element, so the tab's text content stays the bare label. */}
        <span
          data-label={label}
          className="inline-block after:content-[attr(data-label)] after:block after:h-0 after:overflow-hidden after:invisible after:font-bold after:not-italic"
        >
          {label}
        </span>
      </button>
    </Tooltip>
    );
  };
  return (
    // #3126: on phones the tabs split the width equally (Board | Summary | Analytics), so none is ever clipped.
    <div className="flex w-max items-center gap-1 max-[599px]:grid max-[599px]:grid-flow-col max-[599px]:auto-cols-fr max-[599px]:w-full max-[599px]:gap-0">
      {btn("Board", "board", "b", undefined, showLens && deemphasizeBoard)}
      {showLens && btn("Lens", "lens", "l")}
      {btn("Summary", "summary", "s")}
      {btn("Analytics", "analytics", "a")}
      {/* #2763: History is not a tab any more (Full history lives in Activity and the ⋮ menu), but its URL and
          `h` still open it. While it is open this marker says where you are: styled like the current tab, after
          the tabs so none of them moves, not a button, and absent on every other view. */}
      {view === "history" && (
        <span aria-current="page" data-testid="history-location" className="inline-flex items-center text-sm px-3 h-10 max-[599px]:h-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 border-b-2 text-fg font-bold border-primary">
          History
        </span>
      )}
    </div>
  );
}

// Icon constants for the overflow menu. Kept at module scope so the JSX
// nodes are stable across renders and the items useMemo is not invalidated
// by fresh icon references every render.
// Layout icons live in ./toolbarIcons so the lens toolbar renders the exact
// same nodes — board↔lens parity is a design requirement (#1064).

const ViewMenuIcon = (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16M15 4v16" />
  </svg>
);

const ActivityDrawerIcon = (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <circle cx="5" cy="7" r="1.5" fill="currentColor" stroke="none" />
    <line x1="9" y1="7" x2="20" y2="7" />
    <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
    <line x1="9" y1="12" x2="20" y2="12" />
    <circle cx="5" cy="17" r="1.5" fill="currentColor" stroke="none" />
    <line x1="9" y1="17" x2="16" y2="17" />
  </svg>
);
const RenameIcon = (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <path d="M16.5 3.5l4 4L8 20H4v-4z" />
  </svg>
);
const SettingsIcon = (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06A1.65 1.65 0 0019.32 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" />
  </svg>
);
// #3202 — Preview as a member: an eye.
const PreviewIcon = (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);
// #3336 — Add column…, the stroke plus.
const AddColumnIcon = (
  <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
    <path d="M8 3v10M3 8h10" />
  </svg>
);
const ShortcutsIcon = (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <rect x="2" y="6" width="20" height="12" rx="2" />
    <line x1="6" y1="10" x2="6" y2="10.01" />
    <line x1="10" y1="10" x2="10" y2="10.01" />
    <line x1="14" y1="10" x2="14" y2="10.01" />
    <line x1="18" y1="10" x2="18" y2="10.01" />
    <line x1="8" y1="14" x2="16" y2="14" />
  </svg>
);

// Window in which an event echoing the actor's own member add does not
// trigger a second re-read (#1706).
const MEMBER_ECHO_MS = 2000;

// First-open resync threshold (#1968), used only with a server that sends no
// `event_cursor` on `/full/` (before 1.3). With a cursor the board replays the
// exact gap from the change feed instead (#2089, useFirstOpenReplay). Without
// one, a first open more than this long after the latest `/full/` response
// re-reads once; below it a frame committed between the server's read and the
// socket's join is missed until the next resync, because re-reading on every
// open would double the cost of the heaviest read.
const FIRST_OPEN_RESYNC_MS = 1000;


/** Board events that can change what Relations view draws (#1387); the board store covers titles and columns. */
const RELATIONS_EVENTS = new Set(["card.updated", "card.archived", "card.unarchived", "card.deleted"]);

/**
 * Board events that can change a Children mode lane or row count (#2370 item 9). The child board's own column
 * changes reach this board as `card.children_changed` / `card.children_bulk_changed`; parent cards, lanes and
 * columns changing here are the rest. Not `card.updated`: it fires on every comment and changes no count; a
 * parent's title or assignee edit is caught on its own (`parentRowChanged`).
 */
const CHILDREN_VIEW_EVENTS = new Set([
  // Not `card.created`: a new card has no children yet, so it changes no count (#2370 fix A12). `card.moved`
  // counts only for a card with children (it can change lanes); see `movesChildrenCount`.
  "card.children_changed", "card.children_bulk_changed", "card.parent_changed", "card.moved",
  "card.archived", "card.unarchived", "card.deleted", "swimlane.created", "swimlane.updated", "swimlane.deleted", "swimlane.reordered",
  // A parent column's reorder can release planned children (`release_on_reorder`), a delete drops its rows and
  // releases its planned children, and a rename changes each row's column name (#2370 broadcast audit).
  "column.reordered", "column.deleted", "column.updated",
]);

/**
 * True when a `card.updated` frame changes what a Children mode row shows for a parent (its title or assignee),
 * judged against the card as shown BEFORE the frame applies. A card with no known children has no row, and an
 * unchanged title and assignee (every comment, checklist or attachment frame) re-read nothing (#2370 audit).
 */
function parentRowChanged(shown: Card | undefined, next: Card): boolean {
  if (!shown || (shown.children_rollup?.total ?? 0) <= 0) return false;
  return shown.title !== next.title || (shown.assignee?.id ?? null) !== (next.assignee?.id ?? null);
}
/** At most one children-view re-read per this many ms, trailing: a burst of pings is one read (#2370 item 9). */
export const CHILDREN_VIEW_REFETCH_MS = 2000;
/** The longest `recheck_after_s` (#2849) honored; the server sends 10. */
export const CHILDREN_RECHECK_MAX_S = 60;
/** The server's counts-ping window (`CHILD_COUNTS_PING_WINDOW_S`), for the recheck on load and reconnect (#2849). */
const CHILDREN_RECHECK_WINDOW_S = 10;
/** The matrix re-reads this long after the last card event of a burst (#1924). */
const MATRIX_REFETCH_MS = 1000;
/** Above this many ids, a `card.parent_changed` re-reads the board, not each card (#1104). */
const PARENT_REFETCH_MAX_CARDS = 20;

/** Coalescing key of the "Card archived" toast. */
const ARCHIVE_TOAST_KEY = "archive";
const CARD_NOT_FOUND_TOAST_KEY = "card-not-found";
const CARD_ACTION_TOAST_KEY = "card-action";

const NO_LANE_IDS: ReadonlySet<number> = new Set<number>();
/** The per-card and per-column entry counts on a board with no requirements (#2656). */
const NO_ENTRY_UNMET: ReadonlyMap<number, number> = new Map();
const NO_CHIPS: ShowChipFilter[] = [];

// Lanes are fixed rows during a lane drag (#2885): no neighbor shifts, the drop line says where the
// lane lands. A null strategy is dnd-kit's "no transform for anyone".
const fixedRowsStrategy = () => null;


/**
 * #3317: cards per row in a Compact cell, read at keypress time from the cell's grid (as many across as fit, no cap):
 * the number of tracks in its resolved `grid-template-columns`. 1 when the cell is not drawn.
 */
function compactCellAcross(cell: CardNavCell): number {
  const grid = findBoardCardElement(cell.firstCardId)?.closest<HTMLElement>("[data-compact-grid]");
  if (!grid) return 1;
  const tracks = getComputedStyle(grid).gridTemplateColumns.trim();
  return tracks && tracks !== "none" ? tracks.split(/\s+/).length : 1;
}

export default function BoardView({ onBoardDeleted, userTimezone = "", userDateFormat = "MM/DD/YYYY", userTimeFormat = "12h", closeEditorOnEnter = false, currentUser = null, onUserUpdated, onEntryFillIn, onRenameBoard, onPreviewingChange }: Props) {
  const singleKeys = useSingleKeyShortcuts();
  // #1913: instance flags come from site-config, not the deprecated User copies.
  const { maintenance_mode: maintenanceMode, demo_mode: demoMode } = useInstanceFlags();
  const {
    board: boardOrNull,
    moveCard: onMoveCardRaw,
    forceMoveCardTo: forceMoveCardToRaw,
    moveError,
    clearMoveError,
    addCard: onCardAdded,
    removeCard,
    archiveCard,
    archiveCardByUid,
    unarchiveCard,
    updateCard: onCardUpdated,
    addColumn: onColumnAdded,
    updateColumn: onColumnUpdated,
    removeColumn: onColumnDeleted,
    reorderColumns: onColumnsReordered,
    addSwimlane: onSwimlaneAdded,
    updateSwimlane: onSwimlaneUpdated,
    removeSwimlane: onSwimlaneDeleted,
    reorderSwimlanes: onSwimlanesReordered,
    addLabel: onLabelAdded,
    updateLabel: onLabelUpdated,
    removeLabel: onLabelDeleted,
    applyCustomFieldDefinitions: onCustomFieldDefinitionsApplied,
    applyFieldSets: onFieldSetsApplied,
    applySwimlaneFieldDefinitions: onSwimlaneFieldDefinitionsApplied,
    addMember: onMemberAdded,
    updateMember: onMemberUpdated,
    removeMember: onMemberRemoved,
    applyColumnOrder: onColumnOrderApplied,
    applySwimlaneOrder: onSwimlaneOrderApplied,
    updateBoardSettings: onUpdateBoardSettings,
    evictColumn,
    evictSwimlane,
    evictCardByUid,
    mergeBoardState,
    applyCardParents,
    applyCardChildrenRollups,
    silentReload: silentReloadFromContext,
    getLastFullFetchAt,
    recountArchivedCards,
    dropCardsWithoutPlace,
  } = useBoardContext();
  // #2700 — a refetch no socket frame asked for (tab focus, reconnect resync) brings other people's
  // changes: the live lane order holds them, and never applies them over a frozen order.
  const liveLanesRef = useRef<Pick<LiveLaneOrder, "noteRemote" | "noteFrameApplied" | "noteOwnChange" | "noteReload" | "noteBoardOrderChange"> | null>(null);
  const silentReload = useCallback(() => {
    liveLanesRef.current?.noteReload(silentReloadFromContext());
  }, [silentReloadFromContext]);
  // A change that lands outside its frame but is someone else's all the same (#3486).
  const applyAsRemote = useCallback((apply: () => void) => {
    liveLanesRef.current?.noteRemote();
    apply();
    liveLanesRef.current?.noteFrameApplied();
  }, []);
  // Backstop for #2325: every Move path (drag, menus, bulk, peek/detail forms, the entry
  // checklist, "Move anyway") ends in one of these two. A control that was already open
  // when the socket dropped still reaches them, so they refuse while moves are paused. The ref
  // is read at call time, so a stale closure cannot slip a move through.
  const movesPausedRef = useRef(false);
  const { notify: notifyToast, dismiss: dismissToast } = useToast();
  // #3202 — Preview as… a member. Declared before every mutation path so each can refuse
  // while a preview is on (the banner promises "Nothing you change on this board is saved").
  const [preview, setPreview] = useState<BoardPreviewDescriptor | null>(null);
  const previewing = preview != null;
  const previewingRef = useRef(previewing);
  previewingRef.current = previewing;
  // The board page draws its own write controls in the app header (star, health status, rename), on
  // the real role. It learns about the preview here; the cleanup covers a board switch or unmount
  // while a preview is on.
  useEffect(() => {
    onPreviewingChange?.(previewing);
    return () => { if (previewing) onPreviewingChange?.(false); };
  }, [previewing, onPreviewingChange]);
  // The board at call time, for the leave warning's pre-move copy of the card.
  const latestBoardRef = useRef(boardOrNull);
  latestBoardRef.current = boardOrNull;
  // #3084: the leave warning's Move back. Restores column, lane, position and sub-column through the
  // raw move, so going back never raises a second leave warning; a refusal keeps its own toast.
  // `toLaneId` and `toGates` are where the warned-about move put the card: anything else is a later change.
  const moveBack = useCallback(async (before: Card, toColumnId: number, toLaneId: number = before.swimlane, toGates = 0) => {
    // Dismiss before notifying, so the toast region hands focus back instead of dropping it.
    const answer = (toast: Parameters<typeof notifyToast>[0]) => {
      dismissToast(LEAVE_WARNING_KEY);
      notifyToast({ ...toast, key: LEAVE_WARNING_KEY });
    };
    const b = latestBoardRef.current;
    const now = b?.cards.find((c) => c.id === before.id);
    const column = b?.columns.find((c) => c.id === before.column);
    if (movesPausedRef.current) {
      answer({ variant: "danger", title: MOVES_PAUSED_REASON });
      return;
    }
    // Moved again, archived or deleted since: moving "back" would undo someone else's change.
    const dest = b?.columns.find((c) => c.id === toColumnId);
    if (!now || !column || !dest || now.column !== toColumnId || now.swimlane !== toLaneId
      || cardSubColumnIndex(now, dest) !== cardSubColumnIndex({ gates_passed: toGates }, dest)) {
      answer({ variant: "info", title: "Not moved back: the card has moved since." });
      return;
    }
    const subs = stageSubColumns(column);
    const gatesPassed = subs.length > 0 ? cardSubColumnIndex(before, column) : 0;
    const outcome = await onMoveCardRaw(before.id, before.column, before.swimlane, before.position, gatesPassed);
    if (outcome && outcome.ok === false) {
      dismissToast(LEAVE_WARNING_KEY);
      return;
    }
    const sub = subs[gatesPassed]?.name;
    answer({ variant: "success", title: `Moved back to ${column.name}${sub ? `: ${sub}` : ""}.` });
  }, [onMoveCardRaw, notifyToast, dismissToast]);
  // The toast's Move back acts on this board: it must not outlive it.
  const boardId = boardOrNull?.id;
  useEffect(() => () => dismissToast(LEAVE_WARNING_KEY), [boardId, dismissToast]);
  // These two are also the one place a single-card move raises the leave
  // warning (#1102): drag, entry checklist, peek, phone, card detail and the
  // forced move all end here, and so does one card from the card menu or the palette
  // (#3664). A move of several cards and the bulk toolbar go through moveCardsToColumn
  // and call the same notifyLeaveWarning.
  // #3201 — set once useFirstMeetMessage has run (below): a move between a stage's steps is using sub-columns.
  const retireNoticeRef = useRef<(key: NoticeKey) => void>(() => {});
  const onMoveCard = useCallback<typeof onMoveCardRaw>(async (...args) => {
    if (movesPausedRef.current) return { ok: false, error: new Error(MOVES_PAUSED_REASON) };
    if (previewingRef.current) return { ok: false, error: new Error(PREVIEW_READ_ONLY_REASON) };
    const b = latestBoardRef.current;
    const before = b?.cards.find((c) => c.id === args[0]);
    const outcome = await onMoveCardRaw(...args);
    const moved = !!before && !(outcome && outcome.ok === false);
    const stage = b?.columns.find((c) => c.id === args[1]);
    if (moved && stage && movedBetweenSteps([before], [before], stage, args[4])) retireNoticeRef.current("tip_sub_columns");
    if (moved && stage && movedIntoEntryColumn([before], [before], stage)) retireNoticeRef.current("tip_entry_requirements");
    if (b && before && !(outcome && outcome.ok === false)) notifyLeaveWarning(notifyToast, [before], b.columns, args[1], (c, to) => moveBack(c, to, args[2], args[4]));
    return outcome;
  }, [onMoveCardRaw, notifyToast, moveBack]);
  const forceMoveCardTo = useCallback<typeof forceMoveCardToRaw>(async (...args) => {
    if (movesPausedRef.current) return { ok: false, error: new Error(MOVES_PAUSED_REASON) };
    if (previewingRef.current) return { ok: false, error: new Error(PREVIEW_READ_ONLY_REASON) };
    const b = latestBoardRef.current;
    const before = b?.cards.find((c) => c.id === args[0]);
    const outcome = await forceMoveCardToRaw(...args);
    const forcedStage = b?.columns.find((c) => c.id === args[1]);
    // #3201: a forced move into a stage with entry requirements is using them (the retirement the normal move gets).
    if (before && forcedStage && !(outcome && outcome.ok === false) && movedIntoEntryColumn([before], [before], forcedStage)) retireNoticeRef.current("tip_entry_requirements");
    if (b && before && !(outcome && outcome.ok === false)) notifyLeaveWarning(notifyToast, [before], b.columns, args[1], (c, to) => moveBack(c, to, args[2], args[4]));
    return outcome;
  }, [forceMoveCardToRaw, notifyToast, moveBack]);

  // BoardView is only rendered when board is non-null (guarded by the parent).
  // The non-null assertion keeps the existing contract without changing every
  // downstream reference from BoardFull to BoardFull | null.
  const rawBoard = boardOrNull!;
  // #3202 — while a preview is on, everything below renders the board as a viewer: one rule
  // (`previewBoard`) instead of a `previewing` check at every role read, so card detail, the
  // card menu, keyboard and palette card actions, sub-column steps, archived-card restore and
  // the filter admin controls all go read-only together. The server still enforces the
  // admin's real role; this only keeps the preview from writing.
  const board = useMemo(() => (previewing ? previewBoard(rawBoard) : rawBoard), [previewing, rawBoard]);

  // Mirror the current board into a ref so cross-component event handlers
  // (e.g. GlobalCommandPalette's open-card dispatch) can resolve a card by id
  // without re-registering the listener on every cards-array identity change.
  // The real board (not the preview's), so the admin-only member-flag refresh keeps running.
  const boardRef = useRef(rawBoard);
  boardRef.current = rawBoard;

  // Re-fetch board state when the user returns to a backgrounded tab.
  useBoardResync(silentReload);
  // #2913: a changed threshold changes the server's `is_stale`.
  useStaleThresholdRefetch(board, silentReload);

  // The member add/update response and events omit the site-admin flag unless
  // a site admin made the change (#1706), so a viewer who sees the lock (board
  // admin or site admin) re-reads the board to get it. The actor's own add
  // re-reads once; its echo event within MEMBER_ECHO_MS does not repeat it.
  const memberReloadAtRef = useRef(0);
  // A membership frame never carries `is_active` or `has_all_content_access`
  // (#1301), so an admin reader re-reads `/full/` for any subject whose values
  // are not yet in state, even when the frame carries `is_site_admin`. `/full/`
  // sends `is_active` to every reader (#1392), and sends the
  // all-content flag with it to site admins only, so `is_active` is the one that
  // says whether the row has been read: waiting for the other would make a
  // board admin re-read on every frame.
  const accountFlagsUnknown = useCallback((userId: number) => {
    const row = boardRef.current?.members.find((m) => m.user.id === userId);
    return row?.is_active === undefined;
  }, []);
  // Subjects the latest re-read is known to cover, subjects whose frame arrived
  // inside the window and is waiting for one trailing re-read, and that timer.
  // A frame for a member the latest re-read already covers is an echo and is
  // dropped (#1706). A frame for a different member may postdate that re-read,
  // so it earns a single trailing re-read at the window's end instead of being
  // lost, which would leave that row without its account flags (#1301).
  const memberCoveredRef = useRef<Set<number>>(new Set());
  const memberPendingRef = useRef<Set<number>>(new Set());
  const memberTrailingRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const silentReloadRef = useRef(silentReload);
  silentReloadRef.current = silentReload;
  useEffect(() => () => {
    if (memberTrailingRef.current !== null) clearTimeout(memberTrailingRef.current);
  }, []);
  const reloadForMemberFlag = useCallback((subjects: number[] = []) => {
    const role = boardRef.current?.current_user_role;
    if (role !== "admin" && role !== "site_admin") return;
    const now = Date.now();
    const elapsed = now - memberReloadAtRef.current;
    if (elapsed >= MEMBER_ECHO_MS) {
      memberReloadAtRef.current = now;
      memberCoveredRef.current = new Set(subjects);
      silentReloadRef.current();
      return;
    }
    if (subjects.length > 0 && subjects.every((id) => memberCoveredRef.current.has(id))) return;
    subjects.forEach((id) => memberPendingRef.current.add(id));
    if (memberTrailingRef.current !== null) return;
    memberTrailingRef.current = setTimeout(() => {
      memberTrailingRef.current = null;
      memberReloadAtRef.current = Date.now();
      memberCoveredRef.current = memberPendingRef.current;
      memberPendingRef.current = new Set();
      silentReloadRef.current();
    }, MEMBER_ECHO_MS - elapsed);
  }, []);

  // #1444 — bumped on invite socket events so the Members tab's pending
  // invite list (Board Settings) refetches while it is open.
  const [inviteReloadSignal, setInviteReloadSignal] = useState(0);
  // #1967 — issued_at of the latest share_link.updated that issued a link,
  // passed to BoardSettingsModal so it can tell a rotation made elsewhere.
  const [shareLinkIssuedAt, setShareLinkIssuedAt] = useState<string | null>(null);
  // #2057 — the latest admin-only webhook.changed frame, for an open Webhooks
  // tab. `seq` makes two identical frames two changes.
  const [webhookChange, setWebhookChange] = useState<(WebhookChangedPayload & { seq: number }) | null>(null);
  // #2057 — bumped on each socket reconnect so an open Webhooks tab re-reads
  // its list: webhook.changed is broadcast-only, and frames sent while the
  // socket was down are not in the /full/ resync.
  const [socketReconnectSeq, setSocketReconnectSeq] = useState(0);
  // #1851: computed value definitions, not on /full/. Always read: the swimlane bands show them.
  // A re-read brings what others changed while the socket was down, and re-reads the values too (#3508).
  const computedValues = useComputedValueDefinitions(board.id, true, socketReconnectSeq, applyAsRemote);
  const noteSocketReconnect = useCallback(() => applyAsRemote(() => setSocketReconnectSeq((n) => n + 1)), [applyAsRemote]);
  const applyComputedValues = computedValues.apply;
  // #1851 — card events carry no values: an event that can change a number re-reads them. A ref
  // (set where the results hook is), so the frame adds no render of its own.
  const refreshValuesRef = useRef<() => void>(() => {});
  // #2664 — the definitions as of the last render, so a `computed_value.deleted` frame can name the
  // Summary widget it removes; ids the Summary widgets section is deleting itself are not announced.
  const computedDefinitionsRef = useRef(computedValues.definitions);
  computedDefinitionsRef.current = computedValues.definitions;
  const selfRemovedWidgetIds = useRef(new Set<number>());
  const [summaryWidgetRemoved, setSummaryWidgetRemoved] = useState<{ label: string; seq: number } | null>(null);
  // Registered before the delete request (its socket frame can beat the response); the returned
  // function forgets the id again when the request fails, so a later real removal is still named.
  const onSummaryWidgetSelfRemove = useCallback((id: number) => {
    selfRemovedWidgetIds.current.add(id);
    return () => { selfRemovedWidgetIds.current.delete(id); };
  }, []);

  // #1444 — arriving from a board invite (JoinPage / the OAuth return in
  // App.tsx) carries what happened in navigation state.
  const location = useLocation();
  // Raised once as a persistent `success` toast in the shared region (#2107).
  const [joinedTitle] = useState<string | null>(() => {
    const st = location.state as { joinedBoard?: string; joinedRole?: string; created?: boolean } | null;
    if (!st?.joinedBoard) return null;
    return st.created !== false
      ? `You've joined ${st.joinedBoard} as a ${st.joinedRole ?? "member"}. Welcome!`
      : `You already have access to ${st.joinedBoard}.`;
  });
  useJoinedToast(joinedTitle);

  // Delete and archive both remove the card from local state, but archive also
  // moves it into archived_card_count, which the settings modal's delete gate
  // reads (#1289) — so they are distinct handlers.
  // The socket echo can beat the response; the delete or archive then changes nothing here (#3486).
  // The values re-read consumes the own-change mark, which would otherwise cover a teammate's later read.
  const onCardDeleted = useCallback((id: number) => {
    removeCard(id);
    liveLanesRef.current?.noteOwnChange();
    refreshValuesRef.current();
  }, [removeCard]);
  const onCardArchived = useCallback((id: number) => {
    archiveCard(id);
    liveLanesRef.current?.noteOwnChange();
    refreshValuesRef.current();
  }, [archiveCard]);
  // The same for a card, lane or column the viewer created or edited (#3508), once its response has been applied. These
  // include autosaves from the open card, so only a hold that the echo caused is released, never a teammate's.
  const noteOwnWrite = useCallback((subject: string) => {
    liveLanesRef.current?.noteOwnChange(subject);
    refreshValuesRef.current();
  }, []);
  useEffect(() => {
    const onSaved = (e: Event) => {
      const { cardId: id, version } = (e as CustomEvent<{ cardId?: number; version?: number } | null>).detail ?? {};
      if (typeof id === "number") noteOwnWrite(cardWriteSubject({ id, version }));
    };
    const onLanesSaved = (e: Event) => {
      (e as CustomEvent<{ swimlaneIds?: number[] } | null>).detail?.swimlaneIds?.forEach((id) => noteOwnWrite(`swimlane:${id}`));
    };
    window.addEventListener(OWN_CARD_SAVED_EVENT, onSaved);
    window.addEventListener(OWN_LANES_SAVED_EVENT, onLanesSaved);
    return () => {
      window.removeEventListener(OWN_CARD_SAVED_EVENT, onSaved);
      window.removeEventListener(OWN_LANES_SAVED_EVENT, onLanesSaved);
    };
  }, [noteOwnWrite]);
  const onOwnCardAdded = useCallback((card: Card) => { onCardAdded(card); noteOwnWrite(cardWriteSubject(card)); }, [onCardAdded, noteOwnWrite]);
  // `patched`: a count changed on the live card, whose version may be a teammate's write. Named without it, it claims no frame.
  const onOwnCardUpdated = useCallback((card: Card, { patched = false }: { patched?: boolean } = {}) => {
    onCardUpdated(card);
    noteOwnWrite(cardWriteSubject(patched ? { id: card.id } : card));
  }, [onCardUpdated, noteOwnWrite]);
  // #3202 — Preview as… a member. While a preview is on, the board is read-only: every
  // affordance gated on isAdmin / canEdit / canExport turns off together, and the banner
  // names who is previewed. The descriptor never carries the subject's content; the board
  // stays this user's own read. Cleared when the board changes.
  const [showPreviewPicker, setShowPreviewPicker] = useState(false);
  useEffect(() => { setPreview(null); setShowPreviewPicker(false); }, [board.id]);
  const canPreview = rawBoard.current_user_role === "admin" || rawBoard.current_user_role === "site_admin";
  const isAdmin = canPreview && !previewing;
  // #3203 — the Needs reassignment cue: fetched only for a board admin, from its own endpoint
  // (never a card payload). null for everyone else, which hides the cue and the filter option.
  const needsReassignment = useBoardNeedsReassignment(board, isAdmin);
  // #1392: the directory every person custom field value is named from.
  const people = useMemo(() => buildPeople(board?.members, currentUser?.id ?? null), [board?.members, currentUser?.id]);
  // #3174: View › Show column rules (board lock, then the person's own switch); admins always see the rules.
  const columnRulesAll = useColumnRulesSwitch({ isAdmin, boardLock: board.always_show_column_rules, currentUser, demoMode, onUserUpdated });
  // #3289: the switch is offered only once a column has a rule of its own; the stored choice is kept either way.
  const boardHasRules = useMemo(() => boardHasColumnRules(board.columns), [board.columns]);
  const columnRules = useMemo(() => ({ ...columnRulesAll, switchProps: boardHasRules ? columnRulesAll.switchProps : undefined }), [columnRulesAll, boardHasRules]);
  const needsReassignmentRef = useRef(needsReassignment);
  needsReassignmentRef.current = needsReassignment;
  // The flagged card opened from the board: its sheet opens on Details with focus on Assignee.
  const [assigneeFocusCardId, setAssigneeFocusCardId] = useState<number | null>(null);
  // While the instance is in maintenance mode (#783) every write this user
  // could attempt would come back 503, so fold it into the existing per-board
  // write gate rather than bolting a second one alongside it. Routing it
  // through canEdit means every affordance already gated on "you may edit this
  // board" — drag handles, add-card cells, kebabs, inline editors — turns off
  // together, so people are not invited to compose work that cannot be saved.
  // Site admins are exempt server-side and so are exempt here; their writes
  // genuinely still succeed.
  const blockedByMaintenance =
    maintenanceMode && !(currentUser?.is_site_admin ?? false);
  const canEdit =
    !blockedByMaintenance && !previewing && (isAdmin || board.current_user_role === "member");
  // #843 — mirror of the backend per-board export gate. Owner / site_admin
  // always bypass; everyone else must meet ``board.export_min_role``. When
  // the threshold flips via WebSocket, the Export button re-evaluates on
  // re-render and hides itself, and the auto-close effect below dismisses
  // an open export modal so the user doesn't click into a 403.
  // An unrecognized threshold is treated as admin-only, as on the server (#1725).
  const EXPORT_ROLE_RANK: Record<string, number> = { viewer: 0, collaborator: 1, member: 2, admin: 3 };
  const exportMinRole = board.export_min_role || "viewer";
  const canExport = !previewing && (
    board.current_user_role === "site_admin" ||
    board.current_user_role === "admin" ||
    (board.current_user_role != null &&
      EXPORT_ROLE_RANK[board.current_user_role] >= (EXPORT_ROLE_RANK[exportMinRole] ?? EXPORT_ROLE_RANK.admin)));

  const validColumnIds = useMemo(() => new Set(board.columns.map((c) => c.id)), [board.columns]);
  const validSwimlaneIds = useMemo(() => new Set(board.swimlanes.map((s) => s.id)), [board.swimlanes]);
  const { prefs: viewPrefs, setShowSubColumns, toggleHiddenColumn, toggleCollapsedColumn, expandAllColumns, collapseAllColumns, toggleHiddenSwimlane, toggleCollapsedSwimlane, collapseAllSwimlanes, expandAllSwimlanes, setColumnWidth, setSwimlaneHeight } = useViewPrefs(board.id, validColumnIds, validSwimlaneIds);
  const [cardLayout, setCardLayout] = useCardLayoutPref();
  // #974 — per-user override of the board admin's card_density default,
  // layered on top of it (never mutates board.card_density itself, so an
  // admin flipping the board setting never stomps a user's personal
  // choice). Resolved once here and fed through the same `density` prop
  // that already flows down to SwimlaneRow -> BoardCell -> CardItem.
  const [cardDensityOverride, setCardDensityOverride] = useCardDensityOverride(board.id);
  // #1147 — which grid overlay is shading the cells. Board-scoped, per-user, and
  // `none` by default, so an un-configured board is byte-for-byte the pre-#1147 one.
  const [gridOverlayLocal, setGridOverlayId, clearGridOverlayId] = useGridOverlayPref(board.id);
  const [attentionOn, setAttentionOn] = useAttentionStripPref(board.id);
  // #1146 — board presets. Density and overlay are resolved here, once: a
  // `?preset=` link, then this user's own choices, then the board's default
  // preset, then the board itself. With no board default and no link this is
  // exactly `override ?? board.card_density` and `local ?? none`, as before.
  // Declared here, ahead of its other readers further down, because the preset
  // hook needs it; one instance so two functional updates never race.
  const [searchParams, setSearchParams] = useSearchParams();
  // An in-app link to another board (`/boards/9?card=301`, `?settings=rules`) changes the URL while
  // this, the previous board's view, is still mounted until the new board loads. Its deep-link
  // effects must leave those params for the board they name, or they strip them and report the
  // card as missing here (#2210). A path that names no board (a bare render) means this board.
  const routeBoardId = /^\/boards\/(\d+)/.exec(location.pathname)?.[1];
  const isRouteBoard = routeBoardId === undefined || Number(routeBoardId) === board.id;
  const boardPreset = useBoardPreset({
    boardId: board.id,
    board,
    densityOverride: cardDensityOverride,
    setDensityOverride: setCardDensityOverride,
    localOverlay: gridOverlayLocal,
    setLocalOverlay: setGridOverlayId,
    clearLocalOverlay: clearGridOverlayId,
    searchParams,
    setSearchParams,
  });
  const effectiveCardDensity = boardPreset.display.density;
  const gridOverlayId = boardPreset.display.overlay;
  const gridOverlay = useMemo(() => getGridOverlay(gridOverlayId), [gridOverlayId]);
  const presetOptions = useMemo(
    () =>
      listBoardPresets().map((p) => ({
        value: p.id,
        label: p.name,
        description: p.id === board.default_preset ? `Board default · ${presetSummary(p)}` : presetSummary(p),
      })),
    [board.default_preset],
  );
  const activePreset = boardPreset.activePreset;
  const presetModified = boardPreset.differences.length > 0;
  // The primitive reports a click on the selected option as null. For a preset
  // that means "this one again": a reset when modified, nothing when not.
  // Re-choosing the active, unmodified preset changes nothing, but a silent menu close
  // reads as a dropped click (#2124). Say so in the shared toast region, which also
  // announces it. A separate key from the apply notice so it never replaces that Undo.
  const notifyPresetAlreadyActive = (name: string) => {
    notifyToast({
      key: "preset-already-active",
      variant: "info",
      title: `\u201c${name}\u201d is already applied`,
      durationMs: 4000,
      testId: "preset-already-active",
    });
  };
  const handlePresetChange = (next: BoardPresetId | null) => {
    const id = next ?? activePreset?.id ?? null;
    if (id === null) return;
    const same = id === activePreset?.id;
    if (same && !presetModified) {
      if (activePreset) notifyPresetAlreadyActive(activePreset.name);
      return;
    }
    boardPreset.applyPreset(id, same ? "reset" : "apply");
  };
  // Phone width (#2277): one column at a time, no drag.
  const isPhone = useIsPhoneViewport("board");
  // #3593: View, Filters, the board actions, the connection status, the health pill and the board switcher are drawn anew across 600px.
  useFocusAcrossLayoutSwap(isPhone);
  const presetPickerRef = useRef<HTMLSpanElement>(null);
  const focusPresetTrigger = useCallback(() => {
    // The View button is visible at every width now, phones included (#3126; before, Filters stood in, #2340).
    presetPickerRef.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus();
  }, []);
  const presetNotice = boardPreset.notice;
  const presetMenuActions = [
    ...(presetModified && activePreset
      ? [{ key: "reset", label: `Reset to \u201c${activePreset.name}\u201d`, onSelect: () => boardPreset.applyPreset(activePreset.id, "reset") }]
      : []),
    ...(presetNotice ? [{ key: "undo", label: `Undo: ${presetNotice.message}`, onSelect: boardPreset.undoNotice }] : []),
  ];
  // The preset notice (#1146) is an `info` toast in the shared region (#2107). The
  // hook lives here, not in a view branch, so it survives switching between
  // Board, Summary, History, Analytics and the Lens: a ⌘K command or a
  // ?preset= link can apply a preset in any of them, and its Undo must be offered.
  usePresetNoticeToast({
    notice: boardPreset.notice,
    onUndo: boardPreset.undoNotice,
    onDismiss: boardPreset.dismissNotice,
    onReturnFocus: focusPresetTrigger,
  });

  // ⌘K "Apply preset: …" / "Reset to preset: …" (#1146) arrive from the shell-level
  // palette as a window event and take the picker's own apply path, so they raise
  // the same Undo notice. Read through a ref so the listener subscribes once.
  const presetCommandRef = useRef({ boardPreset, activePreset, presetModified });
  presetCommandRef.current = { boardPreset, activePreset, presetModified };
  const notifyPresetAlreadyActiveRef = useRef(notifyPresetAlreadyActive);
  notifyPresetAlreadyActiveRef.current = notifyPresetAlreadyActive;
  useEffect(() => {
    const onPresetCommand = (e: Event) => {
      const command = (e as CustomEvent<PresetCommand>).detail;
      const { boardPreset: bp, activePreset: active, presetModified: modified } = presetCommandRef.current;
      if (command?.kind === "reset") {
        if (active && modified) bp.applyPreset(active.id, "reset");
      } else if (command?.kind === "apply" && getBoardPreset(command.presetId)) {
        const same = command.presetId === active?.id;
        if (same && !modified) {
          if (active) notifyPresetAlreadyActiveRef.current(active.name);
          return;
        }
        bp.applyPreset(command.presetId, same ? "reset" : "apply");
      }
    };
    window.addEventListener(PRESET_COMMAND_EVENT, onPresetCommand);
    return () => window.removeEventListener(PRESET_COMMAND_EVENT, onPresetCommand);
  }, []);
  const gridOverlayNow = useOverlayClock(gridOverlay?.refreshMs);
  // #3371: re-renders the board and every card face each quarter hour, so clock-derived text (todayStr, overdue) moves on a quiet board.
  const cardFaceClock = useOverlayClock(CARD_FACE_CLOCK_MS, 60_000);
  const gridOverlayOptions = useMemo(
    () => listGridOverlays().map((o) => ({ value: o.id, label: o.label })),
    [],
  );
  // Screen-reader confirmation that the overlay changed — the tint appearing is the
  // only other feedback, and a tint is not available to every user. Disjoint from the
  // drag announcer below it: one fires on a pointer drag, the other on a toolbar click.
  const [overlayAnnouncement, setOverlayAnnouncement] = useState("");
  const handleGridOverlayChange = useCallback(
    (next: string | null) => {
      const resolved = resolveGridOverlayId(next);
      setGridOverlayId(resolved);
      setOverlayAnnouncement(
        resolved === NONE_OVERLAY_ID ? "Overlay off" : `Overlay: ${getGridOverlay(resolved)?.label ?? resolved}`,
      );
    },
    [setGridOverlayId],
  );
  // useCardLayoutPref's setter only accepts a direct value, so keyboard
  // handlers (registered outside cardLayout's dep array) read the latest
  // layout through this ref to avoid closing over a stale value.
  const cardLayoutRef = useRef(cardLayout);
  cardLayoutRef.current = cardLayout;

  // Wrap in useMemo so downstream memos don't re-run on every render due to new Set instances
  const hiddenColumnIds = useMemo(() => new Set(viewPrefs.hiddenColumnIds), [viewPrefs.hiddenColumnIds]);
  const hiddenSwimlaneIds = useMemo(() => new Set(viewPrefs.hiddenSwimlaneIds), [viewPrefs.hiddenSwimlaneIds]);
  // Collapsed = explicitly listed in collapsedColumnIds. All other columns are expanded by default.
  const collapsedColumnIds = useMemo(() => new Set(viewPrefs.collapsedColumnIds), [viewPrefs.collapsedColumnIds]);
  const allColumnsExpanded = board.columns.every((c) => !collapsedColumnIds.has(c.id));
  useColumnToggleFade(board.id, collapsedColumnIds);
  // Swimlane collapsed state — driven by useViewPrefs, seeded from board.swimlanes[*].is_collapsed on first load.
  const collapsedSwimlaneIds = useMemo(() => new Set(viewPrefs.collapsedSwimlaneIds), [viewPrefs.collapsedSwimlaneIds]);
  const allSwimlanesExpanded = board.swimlanes.every((s) => !collapsedSwimlaneIds.has(s.id));
  const allExpanded = allColumnsExpanded && allSwimlanesExpanded;
  // Mirror `allExpanded` into a ref so the single-key `e` shortcut handler
  // in the keydown effect below can read the current value without needing
  // to re-register every time a column or swimlane collapses or expands.
  // Page-level announcer for the bulk lane/column controls that unmount or live outside
  // any menu: the `e` shortcut and the collapsed-lanes strip button (#2338).
  const { message: bulkAnnouncement, announce: announceBulk } = useLiveAnnouncer();
  // #2928 — J / K (next / previous lane). The key listener registers once, so it reads the latest
  // step function through this ref; null whenever Go to lane is not offered (one lane, Children, Matrix).
  const laneStepRef = useRef<((direction: 1 | -1) => void) | null>(null);
  const remoteMovesRef = useRef<RemoteMove[]>([]);
  const remoteMoveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A board change or unmount ends the arrival cues and drops the pending announcement: another board's
  // moves must not announce on this one, nor a timer fire after the view is gone (#2892).
  useEffect(() => () => {
    if (remoteMoveTimerRef.current) clearTimeout(remoteMoveTimerRef.current);
    remoteMoveTimerRef.current = null;
    remoteMovesRef.current = [];
    clearArrivals();
  }, [board.id]);
  const allExpandedRef = useRef(allExpanded);
  allExpandedRef.current = allExpanded;
  // Children mode (#2370 fix A9): the grid's collapse and filter-bar shortcuts act on a hidden grid, so they are off.
  const childrenModeRef = useRef(false);
  // M (#3125): the offered Show as modes, the current one and the setter, read by the keydown handler.
  const showAsRef = useRef<{ modes: BoardShowMode[]; current: BoardShowMode; set: (m: BoardShowMode) => void } | null>(null);


  const {
    savedFilters,
    loading: savedFiltersLoading,
    loaded: savedFiltersLoaded,
    saveFilter: saveFilterNow,
    removeFilter: removeFilterNow,
    hydrateFilter,
    refreshFilters,
    onSavedFilterEvicted,
  } = useSavedFilters(board.id);
  // #3202: a saved filter is the admin's own server row. A preview neither adds nor deletes one; the
  // controls are also off (SavedFiltersDropdown `readOnlyReason`, FilterPanel without `onSaveFilter`).
  const saveFilter = useCallback<typeof saveFilterNow>(
    (name, f) =>
      previewingRef.current ? Promise.resolve({ error: `${PREVIEW_READ_ONLY_REASON}.` }) : saveFilterNow(name, f),
    [saveFilterNow],
  );
  const removeFilter = useCallback(
    (filterId: number) => { if (!previewingRef.current) void removeFilterNow(filterId); },
    [removeFilterNow],
  );

  // Set while this session's own settings modal is deleting the board (#2041).
  const selfDeletingRef = useRef(false);
  // Filled in below, once the drag state and the deferred resync exist.
  const onColumnLeftDoneRef = useRef<() => void>(() => {});
  const boardHasLinkedChildren = useCallback(
    () => !!boardRef.current?.cards.some((c) => c.parent),
    [],
  );
  // Every Add Column entry point. An entry with no spot of its own gets the default, frozen as of now: resolved
  // live, the new column's own socket echo would change it (#3527).
  const placeNewColumn = useCallback((index?: number) => {
    const columns = boardRef.current.columns;
    setPlacement(columns.length === 0 ? null : columns.slice(0, index ?? defaultColumnIndex(columns)).map((c) => c.id));
  }, []);
  const openAddColumn = useCallback((index?: number) => {
    placeNewColumn(index);
    setInlineAdd(null);
    setShowAddColumn(true);
  }, [placeNewColumn]);
  // #749: the separators' "+" opens a name field at that spot instead of the dialog.
  // The inline field's input while it holds a name: another "+" returns to it instead of dropping the text.
  const inlineDraftRef = useRef<HTMLInputElement | null>(null);
  const openInlineColumn = (index: number, spot: InsertSpot) => {
    if (inlineDraftRef.current) { inlineDraftRef.current.focus(); return; }
    setShowAddColumn(false);
    setShowAddSwimlane(false);
    placeNewColumn(index);
    setInlineAdd({ kind: "column", index, spot });
  };
  const openInlineSwimlane = (boardIndex: number | null, spot: InsertSpot) => {
    if (inlineDraftRef.current) { inlineDraftRef.current.focus(); return; }
    setShowAddColumn(false);
    setShowAddSwimlane(false);
    setInsertSwimlanePosition(boardIndex);
    setInlineAdd({ kind: "swimlane", index: boardIndex ?? -1, spot });
  };
  const handleColumnUpdated = useCallback((column: Column) => {
    const wasDone = boardRef.current?.columns.find((c) => c.id === column.id)?.is_done;
    onColumnUpdated(column);
    if (wasDone && !column.is_done) onColumnLeftDoneRef.current();
    // A child's "N of M siblings done" counts cards in done columns, and the server sends the parent
    // board only `card.children_bulk_changed`. A flip here changes every sibling's line (#2443).
    if (!!wasDone !== !!column.is_done && boardHasLinkedChildren()) silentReloadRef.current();
  }, [onColumnUpdated, boardHasLinkedChildren]);
  const onOwnColumnUpdated = useCallback((column: Column) => {
    handleColumnUpdated(column);
    noteOwnWrite(`column:${column.id}`);
  }, [handleColumnUpdated, noteOwnWrite]);
  // The archived-cards panel is not backed by board.cards, so it listens to
  // the card frames directly (#2062).
  const cardEventListeners = useRef(new Set<(event: BoardEvent) => void>());
  const subscribeCardEvents = useCallback((listener: (event: BoardEvent) => void) => {
    cardEventListeners.current.add(listener);
    return () => { cardEventListeners.current.delete(listener); };
  }, []);
  // `card.parent_changed {card_ids}` (#1104) carries ids only: `parent` is
  // computed per reader, so each card is re-read. A long list (a parent with
  // many children was renamed) re-reads the board instead of N cards. The
  // card detail's own link and unlink ask for the same refetch through the
  // `visiban:card-parent-refetch` window event.
  const parentReadSeqRef = useRef(new Map<number, number>());
  // #3486: a read a frame started lands outside that frame, so it is marked as someone else's when applied,
  // or the live lane order would re-sort under a typing viewer. A card the viewer's own action asked about
  // stays theirs, even when the echo frame's later read is the one that answers.
  const ownParentReadsRef = useRef(new Set<number>());
  const ownRollupReadsRef = useRef(new Set<number>());
  const applyRead = useCallback((own: boolean, apply: () => void) => {
    if (own) apply(); else applyAsRemote(apply);
  }, [applyAsRemote]);
  const applyParentReads = useCallback((parents: ReadonlyMap<number, CardParent | null>, planned?: ReadonlyMap<number, CardPlannedFields>) => {
    let own = false;
    for (const id of parents.keys()) if (ownParentReadsRef.current.delete(id)) own = true;
    applyRead(own, () => {
      if (planned && planned.size > 0) applyCardParents(parents, planned);
      else applyCardParents(parents);
    });
  }, [applyRead, applyCardParents]);
  const refetchCardParents = useCallback((ids: readonly number[], own = false) => {
    const boardId = boardRef.current?.id;
    if (boardId === undefined || ids.length === 0) return;
    if (ids.length > PARENT_REFETCH_MAX_CARDS) {
      // Held even when `own`: a board re-read brings everyone's changes. The viewer's own requests name one card each.
      silentReload();
      return;
    }
    // Reads race: a link then a quick unlink, or two pings close together, can
    // land out of order. Each read takes a per-card sequence number and only
    // the latest one for that card is applied, like silentReload's fetchSeqRef.
    const seqs = parentReadSeqRef.current;
    if (own) ids.forEach((id) => ownParentReadsRef.current.add(id));
    const issued = ids.map((id) => {
      const n = (seqs.get(id) ?? 0) + 1;
      seqs.set(id, n);
      return n;
    });
    // The same read carries the planned-child fields (#2371): a parent reaching the column, a column
    // delete or a Needed change pings `card.parent_changed` too, and the frame never carries them.
    void Promise.allSettled(ids.map((id) => getCardParentState(boardId, id))).then((results) => {
      const parents = new Map<number, CardParent | null>();
      const planned = new Map<number, CardPlannedFields>();
      results.forEach((r, i) => {
        if (seqs.get(ids[i]) !== issued[i]) return;
        if (r.status !== "fulfilled") { ownParentReadsRef.current.delete(ids[i]); return; }
        const { parent, ...fields } = r.value;
        parents.set(ids[i], parent);
        if (Object.keys(fields).length > 0) planned.set(ids[i], fields);
      });
      if (parents.size === 0) return;
      applyParentReads(parents, planned);
    });
  }, [applyParentReads, silentReload]);
  // `card.parent_changed {card_ids, siblings: true}` (#2443): a write to one child changed the
  // "N of M siblings done" every other child of the same parent shows. The listed cards share
  // ONE parent, and `parent` is the same object on each of them for this reader (same parent,
  // same board, same roles), so one read is applied to all, however many siblings: no per-card
  // fan-out and no board reload. Only cards on this board are read. A representative that is
  // no longer a child (it was unlinked in between) says nothing about the rest, so they fall
  // back to their own reads.
  const refetchSiblingParents = useCallback((ids: readonly number[]) => {
    const boardId = boardRef.current?.id;
    const shown = new Set(boardRef.current?.cards.map((c) => c.id));
    const onBoard = ids.filter((id) => shown.has(id));
    if (boardId === undefined || onBoard.length === 0) return;
    const seqs = parentReadSeqRef.current;
    const issued = onBoard.map((id) => {
      const n = (seqs.get(id) ?? 0) + 1;
      seqs.set(id, n);
      return n;
    });
    const [first, ...rest] = onBoard;
    // Only `parent` is shared; the planned fields are per card and a sibling ping changes none of them.
    void getCardParentState(boardId, first).then(({ parent }) => {
      if (parent === null) {
        if (seqs.get(first) === issued[0]) applyParentReads(new Map([[first, null]]));
        refetchCardParents(rest);
        return;
      }
      const parents = new Map<number, CardParent | null>();
      onBoard.forEach((id, i) => { if (seqs.get(id) === issued[i]) parents.set(id, parent); });
      if (parents.size > 0) applyParentReads(parents);
    }, () => { /* a failed read keeps the last value; the next ping or resync retries */ });
  }, [applyParentReads, refetchCardParents]);
  // `card.children_changed {parent_id}` (#2210) carries ids only: the rollup
  // is computed per reader, so the parent card is re-read. Same per-card
  // sequence guard as the parent reads: only the latest read is applied.
  const rollupReadSeqRef = useRef(new Map<number, number>());
  // Parents with no rollup yet whose first read is in flight: their card shows
  // the footer skeleton (and announces "Loading children") instead of nothing.
  const [rollupLoadingIds, setRollupLoadingIds] = useState<ReadonlySet<number>>(() => new Set());
  const setRollupLoading = useCallback((id: number, on: boolean) => {
    setRollupLoadingIds((prev) => {
      if (prev.has(id) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
  }, []);
  const refetchChildrenRollup = useCallback((parentId: number, own = false) => {
    const boardId = boardRef.current?.id;
    if (boardId === undefined) return;
    const hasRollup = boardRef.current?.cards.find((c) => c.id === parentId)?.children_rollup !== undefined;
    if (!hasRollup && boardRef.current?.cards_can_have_children === true) setRollupLoading(parentId, true);
    const seqs = rollupReadSeqRef.current;
    const n = (seqs.get(parentId) ?? 0) + 1;
    seqs.set(parentId, n);
    if (own) ownRollupReadsRef.current.add(parentId);
    void getCardChildrenRollup(boardId, parentId).then((r) => {
      if (seqs.get(parentId) !== n) return;
      const mine = ownRollupReadsRef.current.delete(parentId);
      const apply = (value: typeof r | null) => applyRead(mine, () => applyCardChildrenRollups(new Map([[parentId, value ?? null]])));
      if (r !== undefined) apply(r);
      // A leftover parent on a flag-off board (#2446) loses its rollup with its last child:
      // the server stops sending one, so drop the stale footer, tab and chip instead of keeping it.
      else if (hasRollup && boardRef.current?.cards_can_have_children !== true) apply(null);
      setRollupLoading(parentId, false);
    }, () => {
      /* a failed read keeps the last rollup; the next ping or resync retries */
      if (seqs.get(parentId) !== n) return;
      ownRollupReadsRef.current.delete(parentId);
      setRollupLoading(parentId, false);
    });
  }, [applyRead, applyCardChildrenRollups, setRollupLoading]);
  // An unarchived card is appended with no `parent` (frames and write
  // responses never carry it) and applyCardParents skips ids not yet on the
  // board, so read it once the append is queued (#1104).
  // The same payload also carries no `children_rollup` (it is per reader), so
  // a restored or newly created parent card would show no footer until a
  // reload or a ping; read it too, on a parent-tier board only (#2210).
  // On a flag-off board a new card has no children, so card.created skips the
  // read there; an unarchive always reads instead (onCardUnarchived).
  const refetchRollupIfParentTier = useCallback((cardId: number) => {
    const b = boardRef.current;
    if (b?.cards_can_have_children === true || b?.cards.find((c) => c.id === cardId)?.children_rollup !== undefined) refetchChildrenRollup(cardId);
  }, [refetchChildrenRollup]);
  // Always reads the rollup, on any board: a restored leftover parent on a
  // flag-off board (#2446) is not on the board yet (archiving evicted it) and
  // its frame carries no rollup, so gating on a held rollup would drop its
  // Children tab, footer and Add child until a reload. A plain card there gets
  // no rollup back, so the read changes nothing for it.
  const onCardUnarchived = useCallback((card: Card, own = false) => {
    unarchiveCard(card);
    // As for archive: the echo may already have restored it (#3486).
    if (own) {
      liveLanesRef.current?.noteOwnChange();
      refreshValuesRef.current();
    }
    refetchCardParents([card.id], own);
    refetchChildrenRollup(card.id, own);
  }, [unarchiveCard, refetchCardParents, refetchChildrenRollup]);
  useEffect(() => {
    const onRefetch = (e: Event) => {
      const ids = (e as CustomEvent<{ cardIds?: number[] }>).detail?.cardIds;
      if (Array.isArray(ids)) refetchCardParents(ids.filter((id) => typeof id === "number"), true);
    };
    window.addEventListener(CARD_PARENT_REFETCH_EVENT, onRefetch);
    return () => window.removeEventListener(CARD_PARENT_REFETCH_EVENT, onRefetch);
  }, [refetchCardParents]);
  // Children mode live updates (#2370 item 9): the children view and the Cards-mode lane counts re-read on a
  // board event that can change a count, throttled (trailing) so a burst never becomes a refetch storm.
  const [childrenViewTick, setChildrenViewTick] = useState(0);
  const childrenTickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const childrenTickLast = useRef(0);
  // A hidden tab reads nothing; it reads once when shown again (perf-check: no storm from background tabs).
  const childrenTickMissed = useRef(false);
  const bumpChildrenView = useCallback(() => {
    if (boardRef.current?.cards_can_have_children !== true || childrenTickTimer.current) return;
    if (typeof document !== "undefined" && document.hidden) { childrenTickMissed.current = true; return; }
    // Up to 500ms of jitter, so viewers of one busy board don't re-read in lockstep (not security-sensitive).
    const wait = Math.max(0, childrenTickLast.current + CHILDREN_VIEW_REFETCH_MS - Date.now()) + Math.floor(Math.random() * 500);
    childrenTickTimer.current = setTimeout(() => {
      childrenTickTimer.current = null;
      // Hidden since it was scheduled: read once when shown again instead.
      if (typeof document !== "undefined" && document.hidden) { childrenTickMissed.current = true; return; }
      childrenTickLast.current = Date.now();
      setChildrenViewTick((n) => n + 1);
    }, wait);
  }, []);
  // A column-count frame (#2849) says the server sends no other one for `recheck_after_s` seconds, so writes in
  // that window are covered by one more read when it ends. One timer, restarted by each frame: a later frame's
  // window ends later, so its read still covers the earlier window.
  const childrenRecheckTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleChildrenRecheck = useCallback((seconds: number) => {
    if (childrenRecheckTimer.current) clearTimeout(childrenRecheckTimer.current);
    // Capped, so a bad value cannot park a timer for hours. The margin past the window (one throttle period plus
    // its jitter) lets the next window's frame, under a steady stream of writes, restart the timer before it
    // fires, so a steady stream costs one read per window, not two (perf-check, #2849).
    const ms = Math.min(seconds, CHILDREN_RECHECK_MAX_S) * 1000 + CHILDREN_VIEW_REFETCH_MS + 500;
    childrenRecheckTimer.current = setTimeout(() => { childrenRecheckTimer.current = null; bumpChildrenView(); }, ms);
  }, [bumpChildrenView]);
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden && childrenTickMissed.current) { childrenTickMissed.current = false; bumpChildrenView(); }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      if (childrenTickTimer.current) clearTimeout(childrenTickTimer.current);
      childrenTickTimer.current = null;
      if (childrenRecheckTimer.current) clearTimeout(childrenRecheckTimer.current);
      childrenRecheckTimer.current = null;
    };
  }, [bumpChildrenView]);
  // Matrix live updates (#1924): a burst of card events is one trailing re-read, not one per event.
  const [matrixTick, setMatrixTick] = useState(0);
  const matrixModeRef = useRef(false);
  const matrixTickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bumpMatrix = useCallback(() => {
    if (!matrixModeRef.current) return;
    if (matrixTickTimer.current) clearTimeout(matrixTickTimer.current);
    matrixTickTimer.current = setTimeout(() => { matrixTickTimer.current = null; setMatrixTick((n) => n + 1); }, MATRIX_REFETCH_MS);
  }, []);
  useEffect(() => () => { if (matrixTickTimer.current) clearTimeout(matrixTickTimer.current); }, []);
  // Relations view (#1387) re-reads its links the way Children view does, and only while it is shown.
  const relationsModeRef = useRef(false);
  const { tick: relationsTick, bump: bumpRelations } = useThrottledTick(CHILDREN_VIEW_REFETCH_MS, () => relationsModeRef.current);
  const handleSocketEvent = useCallback((event: BoardEvent) => {
    const d = event.data;
    if (event.event === "card.extension_changed") {
      // An id-only ping (#2452): nothing on the board changed. With that card open its sections are read
      // again over REST, where the server decides what this viewer may see.
      const cardId = (d as { card_id?: unknown }).card_id;
      if (typeof cardId === "number" && selectedCardIdRef.current === cardId) setExtensionRefreshTick((t) => t + 1);
      return;
    }
    // The matrix is server-computed, so it also re-reads on what changes its cells (#2830): lane not-applicable
    // marks (`swimlane.updated`), choice resolutions (`custom_field.updated`), entry requirements (`column.updated`).
    if (event.event.startsWith("card.") || event.event === "swimlane.updated" || event.event === "custom_field.updated" || event.event === "column.updated") bumpMatrix();
    // Adding or removing a relation sends `card.updated` for both ends; an archived or deleted card takes its links along.
    if (RELATIONS_EVENTS.has(event.event)) bumpRelations();
    if (CHILDREN_VIEW_EVENTS.has(event.event)) {
      // A card without children moving changes no Children count: no re-read for it (#2370 fix A12). A card
      // whose rollup is unknown (absent) is read as a parent, never skipped.
      const movedId = event.event === "card.moved" ? (d as unknown as CardMovedEventPayload).card?.id : undefined;
      const rollup = movedId != null ? (boardRef.current?.cards.find((c) => c.id === movedId)?.children_rollup ?? (d as unknown as CardMovedEventPayload).card?.children_rollup) : undefined;
      if (movedId == null || rollup == null || rollup.total > 0) bumpChildrenView();
    }
    // Order matters: notify the archived panel BEFORE the branches below evict
    // or archive the card from board.cards. Its card.deleted guard checks
    // board.cards to tell an active card (not its concern) from an archived
    // one, so it must still see the card as active (#2062).
    if (event.event === "card.archived" || event.event === "card.unarchived" || event.event === "card.deleted") {
      cardEventListeners.current.forEach((l) => l(event));
    }
    if (event.event === "card.created") {
      onCardAdded(d as unknown as Card);
      refetchRollupIfParentTier((d as unknown as Card).id);
    } else if (event.event === "card.moved") {
      // card.moved payload is { card, movement } — consistent with the REST
      // response — plus, since 1.3, sibling_positions: the cards the move
      // renumbered (#1890). A frame from an older server has no such key, and
      // only the card is applied, as before. The frame's event_id orders it
      // against other moves that set the same cards' positions.
      const moved = d as unknown as CardMovedEventPayload;
      // A planned or needed-now child's own move pulls it (#2371): the frame carries no planned
      // fields, so re-read them, as a `card.parent_changed` ping would.
      const shownBefore = boardRef.current?.cards.find((c) => c.id === moved.card?.id);
      onCardUpdated(moved.card, moved.sibling_positions, event.event_id);
      // #2892: someone else's move shows the arrival cue and is announced; never the viewer's own (a
      // missing actor is not known to be someone else, so it stays quiet).
      const mover = moved.movement?.moved_by;
      if (moved.card && mover && mover.id !== currentUserIdRef.current) {
        markArrival(moved.card.id);
        remoteMovesRef.current.push({ cardId: moved.card.id, columnName: moved.movement?.to_column_name || "a new column", actorName: mover.display_name || mover.username });
        if (remoteMoveTimerRef.current === null) {
          remoteMoveTimerRef.current = setTimeout(() => {
            const batch = remoteMovesRef.current;
            remoteMovesRef.current = [];
            remoteMoveTimerRef.current = null;
            if (batch.length > 0) announceBulk(arrivalAnnouncement(batch));
          }, ANNOUNCE_COALESCE_MS);
        }
      }
      if (shownBefore && plannedStateMovesWithCard(shownBefore)) refetchCardParents([shownBefore.id]);
    } else if (event.event === "card.updated") {
      const updatedCard = d as unknown as Card;
      // Read before the frame applies: afterwards the shown card already has the new title.
      if (parentRowChanged(boardRef.current?.cards.find((c) => c.id === updatedCard.id), updatedCard)) bumpChildrenView();
      onCardUpdated(updatedCard);
      // card.updated also fires for comment/checklist/attachment mutations
      // (they don't touch the card row itself, so there's no narrower signal
      // to key off) — nudge the open CardDetail panel to refetch those
      // collections when this is the card it has open (#1310).
      if (selectedCardIdRef.current === updatedCard.id) {
        setCardDetailRefreshTick((t) => t + 1);
      }
    } else if (event.event === "card.bulk_updated") {
      // #2234: sent instead of a `card.updated` per card when one write changed more cards than that is worth: a
      // blocker of over 100 cards archived, restored or deleted, a choice rename that updated over 100 cards (#3489), or
      // a dimension turned on that brought back hidden plans, however few (#3488). It names no card, so any frame is a
      // reload, and the open card's detail re-reads too, as a `card.updated` for it would have made it.
      silentReload();
      if (selectedCardIdRef.current != null) setCardDetailRefreshTick((t) => t + 1);
    } else if (event.event === "card.parent_changed") {
      const ids = (d as { card_ids?: unknown }).card_ids;
      // A large container rename (#2416) sends `reload: true` instead of every id.
      if ((d as { reload?: unknown }).reload === true) silentReload();
      else if (Array.isArray(ids) && (d as { siblings?: unknown }).siblings === true) {
        refetchSiblingParents(ids.filter((id): id is number => typeof id === "number"));
      } else if (Array.isArray(ids)) refetchCardParents(ids.filter((id): id is number => typeof id === "number"));
    } else if (event.event === "card.children_changed") {
      const parentId = (d as { parent_id?: unknown }).parent_id;
      if (typeof parentId === "number") {
        refetchChildrenRollup(parentId);
        // An ids-only ping (#2209 row 13): the open parent's Children tab re-reads over REST, where the
        // server resolves what this viewer may see. Nothing from the frame is shown.
        if (selectedCardIdRef.current === parentId) setChildrenRefreshTick((t) => t + 1);
      }
    } else if (event.event === "card.children_bulk_changed") {
      // A child-board column change (#2500): this board's parent ids, or `reload` above the cap.
      // Only ids shown here are read, each once, and above the same cap as the ids-list
      // `card.parent_changed` the board reloads instead of reading card by card.
      const ids = (d as { parent_ids?: unknown }).parent_ids;
      const open = selectedCardIdRef.current;
      if ((d as { reload?: unknown }).reload === true) {
        silentReload();
        // The open card's Children tab shows each child's column `is_done`; it re-reads over REST.
        if (open != null) setChildrenRefreshTick((t) => t + 1);
      } else if (Array.isArray(ids)) {
        const shown = new Set(boardRef.current?.cards.map((c) => c.id));
        const wanted = [...new Set(ids.filter((id): id is number => typeof id === "number" && shown.has(id)))];
        if (wanted.length > PARENT_REFETCH_MAX_CARDS) silentReload();
        else wanted.forEach((id) => refetchChildrenRollup(id));
        const recheck = (d as { recheck_after_s?: unknown }).recheck_after_s;
        const countsOnly = typeof recheck === "number" && recheck > 0;
        if (typeof recheck === "number" && recheck > 0) scheduleChildrenRecheck(recheck);
        // An empty list (#2654) means the child board's name or columns changed. The open parent's Children tab
        // shows column names too, so it re-reads (#2852), unless the card is known to have no children. A
        // column-count frame (#2849) skips it: the tab shows no column counts.
        const openRollup = open != null ? boardRef.current?.cards.find((c) => c.id === open)?.children_rollup : undefined;
        const boardChanged = ids.length === 0 && !countsOnly && (openRollup == null || openRollup.total > 0);
        if (open != null && (wanted.includes(open) || boardChanged)) setChildrenRefreshTick((t) => t + 1);
      }
    } else if (event.event === "card.deleted") {
      const { card_uid } = d as { card_uid: string };
      // A card the board does not hold may be an archived one, so the archived count is read again.
      if (!boardRef.current?.cards.some((c) => c.uid === card_uid)) recountArchivedCards?.();
      evictCardByUid(card_uid);
    } else if (event.event === "card.archived") {
      archiveCardByUid((d as { card_uid: string }).card_uid);
    } else if (event.event === "card.unarchived") {
      onCardUnarchived(d as unknown as Card);
    } else if (event.event === "column.created") {
      onColumnAdded(d as unknown as Column);
    } else if (event.event === "column.updated") {
      handleColumnUpdated(d as unknown as Column);
    } else if (event.event === "column.deleted") {
      // Use state-only eviction — the delete already happened on the server;
      // calling onColumnDeleted would fire a redundant DELETE API request.
      evictColumn((d as { column_uid: string }).column_uid);
    } else if (event.event === "column.reordered") {
      onColumnOrderApplied((d as { columns: Column[] }).columns);
    } else if (event.event === "swimlane.created") {
      onSwimlaneAdded(d as unknown as Swimlane);
    } else if (event.event === "swimlane.updated") {
      // Merge, never replace: the broadcast is built from the *public*
      // SwimlaneSerializer, so a straight replace would blank this admin's
      // contact_email, notes, and every admin-only row field value (#1140).
      onSwimlaneUpdated((b) => mergeSwimlaneFromBroadcast(
        b.swimlanes,
        d as unknown as Swimlane,
        b.swimlane_custom_field_definitions,
      ));
    } else if (event.event === "swimlane.deleted") {
      // Use state-only eviction — the delete already happened on the server;
      // calling onSwimlaneDeleted would fire a redundant DELETE API request.
      evictSwimlane((d as { swimlane_uid: string }).swimlane_uid);
    } else if (event.event === "swimlane.reordered") {
      onSwimlaneOrderApplied((d as { swimlanes: Swimlane[] }).swimlanes);
    } else if (event.event === "label.created") {
      onLabelAdded(d as unknown as Label);
    } else if (event.event === "label.updated") {
      onLabelUpdated(d as unknown as Label);
    } else if (event.event === "label.deleted") {
      onLabelDeleted((d as { label_uid: string }).label_uid);
    } else if (event.event === "custom_field.created") {
      // An upsert, not an append: a `/full/` response replays this updater
      // over its snapshot, which may already list the field (#2130), and the
      // Fields tab may have added it from its own create response.
      const created = d as unknown as CustomFieldDefinition;
      onCustomFieldDefinitionsApplied((prev) => (
        prev.some((f) => f.id === created.id) ? prev.map((f) => (f.id === created.id ? created : f)) : [...prev, created]
      ));
    } else if (event.event === "custom_field.updated") {
      const updated = d as unknown as CustomFieldDefinition;
      onCustomFieldDefinitionsApplied((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
    } else if (event.event === "custom_field.deleted") {
      const { custom_field_uid } = d as { custom_field_uid: string };
      onCustomFieldDefinitionsApplied((prev) => prev.filter((f) => f.uid !== custom_field_uid));
    } else if (event.event === "custom_field.reordered") {
      onCustomFieldDefinitionsApplied((d as { custom_fields: CustomFieldDefinition[] }).custom_fields);
    } else if (event.event === "field_set.created" || event.event === "field_set.updated") {
      // #2570: an upsert by id, so a replay over a `/full/` snapshot is idempotent.
      const fs = d as unknown as CustomFieldSet;
      onFieldSetsApplied((prev) => (
        prev.some((s) => s.id === fs.id) ? prev.map((s) => (s.id === fs.id ? fs : s)) : [...prev, fs]
      ));
    } else if (event.event === "field_set.deleted") {
      const { field_set_uid } = d as { field_set_uid: string };
      onFieldSetsApplied((prev) => prev.filter((s) => s.uid !== field_set_uid));
    } else if (event.event === "field_set.reordered") {
      onFieldSetsApplied((d as { field_sets: CustomFieldSet[] }).field_sets);
    } else if (event.event === "swimlane_custom_field.created") {
      // An upsert, like custom_field.created above (#2130).
      const created = d as unknown as SwimlaneCustomFieldDefinition;
      onSwimlaneFieldDefinitionsApplied((prev) => (
        prev.some((f) => f.id === created.id) ? prev.map((f) => (f.id === created.id ? created : f)) : [...prev, created]
      ));
    } else if (event.event === "swimlane_custom_field.updated") {
      const updated = d as unknown as SwimlaneCustomFieldDefinition;
      onSwimlaneFieldDefinitionsApplied((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
    } else if (event.event === "swimlane_custom_field.deleted") {
      const { swimlane_custom_field_uid } = d as { swimlane_custom_field_uid: string };
      onSwimlaneFieldDefinitionsApplied((prev) => prev.filter((f) => f.uid !== swimlane_custom_field_uid));
    } else if (event.event === "swimlane_custom_field.bulk_updated") {
      // #2712: every row one write changed (today, materializing the board's tiers), in one
      // update. Applied row by row, the board would pass through mixed states where a
      // still-unset Band field takes a Details slot and can push the last field to Hidden
      // for one frame. A replace by id, so the per-row frames that follow, and a replay
      // over a `/full/` snapshot (#2130), restate what is already there.
      const rows = new Map(
        (d as { swimlane_custom_fields: SwimlaneCustomFieldDefinition[] }).swimlane_custom_fields.map((f) => [f.id, f]),
      );
      onSwimlaneFieldDefinitionsApplied((prev) => prev.map((f) => rows.get(f.id) ?? f));
    } else if (event.event === "swimlane_custom_field.reordered") {
      onSwimlaneFieldDefinitionsApplied(
        (d as { swimlane_custom_fields: SwimlaneCustomFieldDefinition[] }).swimlane_custom_fields
      );
    } else if (
      event.event === "computed_value.created" ||
      event.event === "computed_value.updated" ||
      event.event === "computed_value.deleted" ||
      event.event === "computed_value.reordered"
    ) {
      // #1851: definitions only; the numbers are re-read from `results`.
      if (event.event === "computed_value.deleted") {
        // #2664: name a removed Summary widget on Summary, unless this tab's own settings removed it.
        const removedId = (d as { id?: number }).id;
        const gone = computedDefinitionsRef.current?.find((x) => x.id === removedId);
        if (removedId !== undefined && selfRemovedWidgetIds.current.delete(removedId)) {
          // Settings' status line already said it.
        } else if (gone?.placement === "summary" && viewRef.current === "summary") {
          // Only while Summary is open: a removal seen on another tab is not news when Summary mounts later.
          setSummaryWidgetRemoved((prev) => ({ label: gone.label, seq: (prev?.seq ?? 0) + 1 }));
        }
      }
      const updater = computedValueEventUpdater(event.event, d);
      if (updater) applyComputedValues(updater);
    } else if (event.event === "member.added") {
      onMemberAdded(d as unknown as BoardMembership);
      if (!("is_site_admin" in d) || accountFlagsUnknown((d as unknown as BoardMembership).user.id)) reloadForMemberFlag([(d as unknown as BoardMembership).user.id]);
      // Joined through an invite (#1444): that invite is now used.
      if ((d as { invite?: unknown }).invite) setInviteReloadSignal((n) => n + 1);
    } else if (event.event === "invite_link.created" || event.event === "invite_link.revoked") {
      // Refetch signal only ({id}); the admin-only list is re-read by the
      // Members tab when it is open.
      setInviteReloadSignal((n) => n + 1);
    } else if (event.event === "member.updated") {
      const updatedMembership = d as unknown as BoardMembership;
      onMemberUpdated(updatedMembership);
      if (!("is_site_admin" in updatedMembership) || accountFlagsUnknown(updatedMembership.user.id)) reloadForMemberFlag([updatedMembership.user.id]);
      // If the role change affects the current user, sync current_user_role
      // immediately. Without this, canEdit/isAdmin are computed from the stale
      // value set during the last /full/ fetch and the user retains the wrong
      // UI affordances until they reload the page.
      if (currentUser && updatedMembership.user.id === currentUser.id) {
        mergeBoardState({ current_user_role: updatedMembership.role });
        // Refetch on a self-role change (#1140). Swimlane state is *merged*
        // from broadcasts rather than replaced, precisely so an admin does not
        // lose their admin-only row values on an unrelated edit — but that
        // same merge would otherwise keep those values alive in the tab of a
        // user who has just been demoted out of admin, since the socket is
        // only closed on removal from the board, never on a downgrade. A
        // refetch reissues /full/ under the new role, and the server then
        // simply does not send what they may no longer see.
        silentReload();
      }
    } else if (event.event === "member.removed") {
      onMemberRemoved((d as { user_id: number }).user_id);
    } else if (event.event === "board.updated") {
      // Another user changed board-level settings — merge the patch into local
      // state without calling the API. The mutation already happened on the
      // server; onUpdateBoardSettings would fire a redundant PATCH request.
      // is_starred in this payload is the ACTING user's value (#1559); drop it
      // so another user's edit cannot flip this viewer's star.
      mergeBoardState(stripPerUserBoardFields(d as Partial<typeof board>));
    } else if (event.event === "share_link.updated") {
      // Admin-only frame (#1967): the server sends it to admin sockets only,
      // because board.updated never carries the share fields. Merging it
      // keeps this tab's share state current, including an open Sharing tab,
      // when another admin revokes or rotates the link or it lapses
      // server-side. Never carries the token.
      const sharePayload = d as unknown as ShareLinkUpdatedPayload;
      mergeBoardState(shareLinkPatchFromEvent(sharePayload));
      // Rotation signal for an open Sharing tab's one-time reveal: kept beside
      // board state, not in it (BoardFull mirrors the /full/ serializer).
      const issuedAt = shareLinkIssuedAtFromEvent(sharePayload);
      if (issuedAt !== null) setShareLinkIssuedAt(issuedAt);
    } else if (event.event === "webhook.changed") {
      // Admin-only invalidation (#2057): the Webhooks tab refetches its list.
      // Ids and codes only; nothing here is merged into board state.
      const change = d as unknown as WebhookChangedPayload;
      setWebhookChange((prev) => ({ ...change, seq: (prev?.seq ?? 0) + 1 }));
    } else if (event.event === "board.deleted") {
      // Deleted by someone else: re-read over REST so the 404 swaps in the
      // "isn't available" page (#2041). The deleter's own session also gets
      // this event, but it navigates back itself (BoardSettingsModal), so it
      // keeps the old path; otherwise it would flash the unavailable page.
      if (selfDeletingRef.current) onBoardDeleted?.();
      else silentReload();
    } else if (event.event === "board.star_changed") {
      // Star is per-user state; only apply when the event belongs to the
      // current user's session (e.g. another tab for the same user).
      const payload = d as { user_id?: number; is_starred?: boolean };
      if (currentUser && payload.user_id === currentUser.id) {
        mergeBoardState({ is_starred: !!payload.is_starred });
      }
    } else if (event.event === "saved_filter.created") {
      // Broadcast payload is {filter_id, user_id} only — the full state_json is not
      // broadcast to all board members. Refetch the filter list for the owning user's
      // other sessions; other members' lists are unaffected.
      const payload = d as { filter_id: number; user_id: number };
      if (currentUser && payload.user_id === currentUser.id) {
        refreshFilters();
      }
    } else if (event.event === "saved_filter.deleted") {
      const payload = d as { filter_id: number; user_id: number };
      if (currentUser && payload.user_id === currentUser.id) {
        onSavedFilterEvicted(payload.filter_id);
      }
    } else if (event.event === "lens_connection.configured") {
      // Lens config is board-wide; reflect changes from other admins' sessions.
      // Tab visibility (gitLensEnabled && lensConnection !== null) handles the flag.
      setLensConnection(d as unknown as LensConnection);
    } else if (event.event === "lens_connection.removed") {
      setLensConnection(null);
    }
  }, [applyComputedValues, bumpMatrix, bumpRelations, bumpChildrenView, scheduleChildrenRecheck, refetchCardParents, refetchSiblingParents, refetchChildrenRollup, refetchRollupIfParentTier, onCardAdded, onCardUpdated, onCardUnarchived, evictCardByUid, archiveCardByUid, onColumnAdded, handleColumnUpdated, evictColumn, onColumnOrderApplied, onSwimlaneAdded, onSwimlaneUpdated, evictSwimlane, onSwimlaneOrderApplied, onLabelAdded, onLabelUpdated, onLabelDeleted, onCustomFieldDefinitionsApplied, onFieldSetsApplied, silentReload, reloadForMemberFlag, accountFlagsUnknown, onSwimlaneFieldDefinitionsApplied, onMemberAdded, onMemberUpdated, onMemberRemoved, mergeBoardState, onBoardDeleted, currentUser, refreshFilters, onSavedFilterEvicted]);

  // Collect a subset of WS events into the activity feed for the drawer.
  // Runs alongside handleSocketEvent — does not interfere with board state updates.
  const collectActivityEvent = useCallback((event: BoardEvent) => {
    let entry: ActivityEntry | null = null;
    const d = event.data as Record<string, unknown>;
    if (event.event === "card.moved") {
      // In-stage moves carry no `movement` (#1102); the helper names the sub-column.
      // The movement id is the saved row's id too (#2596), so a move already
      // loaded from history is not listed twice.
      const movementId = (d.movement as { id?: number } | undefined)?.id;
      entry = {
        id: movementId !== undefined ? movementEntryId(movementId) : crypto.randomUUID(),
        timestamp: new Date(), kind: "move", ...cardMovedActivity(d),
        cardUid: (d as { card?: { uid?: string } }).card?.uid,
      };
    } else if (event.event === "card.created") {
      const card = d as { uid?: string; title?: string; created_by?: { display_name?: string; username?: string } | null };
      entry = {
        id: card.uid ? createEntryId(card.uid) : crypto.randomUUID(),
        timestamp: new Date(),
        kind: "create",
        actor: activityActorName(card.created_by),
        headline: `created ${card.title ?? "a card"}`,
        subject: card.title,
        detail: "",
        cardUid: card.uid,
      };
    } else if (event.event === "member.added") {
      const m = d as { user?: { display_name?: string; username?: string } | null };
      entry = {
        id: crypto.randomUUID(),
        timestamp: new Date(),
        kind: "member",
        actor: activityActorName(m.user),
        headline: "joined the board",
        detail: "",
      };
    } else if (event.event === "swimlane.reordered" && (d as { board_order?: unknown }).board_order) {
      // #2699 — a change to the shared order is recorded; a personal sort never reaches the server.
      const bo = (d as { board_order: BoardOrderEvent }).board_order;
      entry = boardOrderActivityEntry(bo, {
        id: event.event_id !== undefined ? boardOrderEntryId(event.event_id) : crypto.randomUUID(),
        timestamp: new Date(),
      });
    } else if (event.event === "member.removed") {
      entry = {
        id: crypto.randomUUID(),
        timestamp: new Date(),
        kind: "member",
        actor: "A member",
        headline: "was removed from the board",
        detail: "",
      };
    }
    if (entry) {
      setActivityFeed((prev) => [entry!, ...prev].slice(0, ACTIVITY_FEED_LIMIT));
    }
  }, []);

  // #2700 — a frame's change to the lane order is someone else's: held under the live hold rule.
  const pickedLaneRef = useRef<number | null>(null);
  const laneView = useLaneViewContext();
  const laneViewRef = useRef(laneView);
  laneViewRef.current = laneView;
  const laneSortRef = useRef<Pick<LaneSortState, "movesWith"> | null>(null);
  // Lanes added since the last reorder frame. Inserting a lane adds it at the end and then sends a reorder that puts it
  // in place, and that is not a change of the board order.
  const unplacedLanesRef = useRef(new Set<number>());
  const currentUserIdRef = useRef<number | undefined>(undefined);
  currentUserIdRef.current = currentUser?.id;
  const combinedSocketHandler = useCallback((event: BoardEvent) => {
    const origin = laneFrameOrigin(event, currentUserIdRef.current);
    const reorder = event.event === "swimlane.reordered" ? event.data as { swimlanes?: { id: number }[]; board_order?: unknown } : null;
    const reorderedIds = (reorder?.swimlanes ?? []).map((l) => l.id);
    if (origin.remote) {
      liveLanesRef.current?.noteRemote(laneFrameSubject(event));
      if (origin.boardOrderAuthor !== undefined) {
        liveLanesRef.current?.noteBoardOrderChange(origin.boardOrderAuthor);
        // Placing a new lane sends no `board_order`. A move by hand or a saved sort does, and a new lane can be what it moves.
        const before = (boardRef.current?.swimlanes ?? []).map((l) => l.id).filter((id) => reorder?.board_order || !unplacedLanesRef.current.has(id));
        if (laneOrderDiffers(before, reorderedIds)) laneViewRef.current?.noteBoardOrderChange(origin.boardOrderAuthor, laneSortRef.current?.movesWith(reorderedIds));
      }
    }
    // The viewer's own reorder leaves every lane in its place as well.
    for (const id of reorderedIds) unplacedLanesRef.current.delete(id);
    if (event.event === "swimlane.created") {
      // The reorder can come first; then the lane is on the board, in its place.
      const { id } = event.data as { id: number };
      if (!boardRef.current?.swimlanes.some((l) => l.id === id)) unplacedLanesRef.current.add(id);
    }
    if (VALUES_EVENT_RE.test(event.event)) refreshValuesRef.current();
    handleSocketEvent(event);
    collectActivityEvent(event);
    if (origin.remote) liveLanesRef.current?.noteFrameApplied();
  }, [handleSocketEvent, collectActivityEvent]);

  // Lens filter-row visibility (mirrors the board's local `showFilters`). Opens on
  // mount when a shared link already carries an active lens filter.
  const [lensShowFilters, setLensShowFilters] = useState(() => lensFilterActiveCount(searchParams) > 0);
  const [lensLaneCount, setLensLaneCount] = useState<number | undefined>(undefined);
  const [activeCard, setActiveCard] = useState<Card | null>(null);
  const [activeColumn, setActiveColumn] = useState<Column | null>(null);
  // Alt-gating for the column trash zone (#965). The destructive drop target
  // only appears while a column drag is in progress *and* the user holds ⌥
  // (Alt). Reorder and delete should not look like the same gesture.
  const [altHeldDuringColumnDrag, setAltHeldDuringColumnDrag] = useState(false);
  const [activeSwimlane, setActiveSwimlane] = useState<Swimlane | null>(null);
  // Card-drag state the cells read as props instead of dnd-kit's context (#2945): the picked-up
  // card's height (read once at pickup) and the droppable under the pointer (set only when it changes).
  const [pickupHeight, setPickupHeight] = useState(40);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  // The droppable under a lane drag (#2885): cleared by resetDragState with the rest of the drag state.
  const [overLaneId, setOverLaneId] = useState<string | null>(null);
  const laneDropOrdinalRef = useRef<number | null>(null);
  // Reconnect resync (#1463) waits for any in-flight drag to finish so the
  // refetch cannot replace board state under the dragged item.
  const reconnectResync = useDeferredResync(
    silentReload,
    activeCard !== null || activeColumn !== null || activeSwimlane !== null,
  );
  // #2830: turning a dimension off or on changes plans and `dimension_states` on the cards with no card
  // frame. Watching the definitions covers every path that applies them: another user's
  // `custom_field.updated`, this tab's Fields tab save, and the replay over a `/full/` snapshot.
  const dimensionDefsRef = useRef({ boardId: board.id, defs: board.custom_field_definitions });
  useEffect(() => {
    const prev = dimensionDefsRef.current;
    dimensionDefsRef.current = { boardId: board.id, defs: board.custom_field_definitions };
    if (prev.boardId === board.id && dimensionFlagChanged(prev.defs, board.custom_field_definitions)) reconnectResync();
  }, [board.id, board.custom_field_definitions, reconnectResync]);
  // Cards in a done column carry no `column_entered_at`, and no card event follows a
  // change to the column's flag, so the dwell overlay (#459) would leave a column blank
  // after it stops being done. Nothing else reads the field, so with the overlay off this
  // only remembers that a re-read is owed, and the reload waits for a drag like any other.
  const dwellOverlayActive = gridOverlay?.id === dwellOverlay.id;
  const columnEntryStaleRef = useRef(false);
  onColumnLeftDoneRef.current = () => {
    if (dwellOverlayActive) reconnectResync();
    else columnEntryStaleRef.current = true;
  };
  useEffect(() => {
    if (dwellOverlayActive && columnEntryStaleRef.current) {
      columnEntryStaleRef.current = false;
      reconnectResync();
    }
  }, [dwellOverlayActive, reconnectResync]);
  // The server closes with a plain 1000 when this user is removed from the
  // board; re-read so the REST 404 swaps in the unavailable page (#2041). Not
  // while this session is itself deleting the board.
  const onServerClose = useCallback(() => {
    if (!selfDeletingRef.current) silentReload();
  }, [silentReload]);
  // First open: the snapshot predates this socket's join, so what committed in
  // between is replayed from the change feed (#2089, useFirstOpenReplay), or
  // the board re-reads through the reconnect path when that cannot be proved
  // complete. A server without the cursor keeps the #1968 rule: re-read when
  // the gap was longer than FIRST_OPEN_RESYNC_MS; an unknown fetch time counts
  // as long. A slow first open also keeps that rule when a card here has a
  // parent: the sibling-count forms of `card.parent_changed` have no feed row,
  // so a replay cannot return them. The re-read then replaces the replay.
  // The re-read also has to refresh what `/full/` does not carry, as a reconnect does (below).
  const replayFallback = useCallback(() => {
    reconnectResync();
    noteSocketReconnect();
    bumpChildrenView();
    bumpRelations();
    bumpMatrix();
  }, [reconnectResync, noteSocketReconnect, bumpChildrenView, bumpRelations, bumpMatrix]);
  const { onEvent: onSocketFrame, start: startReplay, giveUp: giveUpReplay } = useFirstOpenReplay({
    boardId: board.id, apply: combinedSocketHandler, resync: replayFallback, onReplayed: dropCardsWithoutPlace, recountArchived: recountArchivedCards,
  });
  const lastFullFetchAtRef = useRef(getLastFullFetchAt);
  lastFullFetchAtRef.current = getLastFullFetchAt;
  const onFirstConnected = useCallback(() => {
    // A counts frame sent before the socket joined is lost (#2849): restart the one recheck from here.
    if (childrenModeRef.current) scheduleChildrenRecheck(CHILDREN_RECHECK_WINDOW_S);
    const cursor = boardRef.current?.event_cursor;
    const fetchedAt = lastFullFetchAtRef.current?.() ?? null;
    const slow = fetchedAt === null || Date.now() - fetchedAt > FIRST_OPEN_RESYNC_MS;
    if (cursor === undefined) {
      if (slow) reconnectResync();
    } else if (slow && boardRef.current?.cards.some((c) => c.parent)) {
      replayFallback();
    } else {
      void startReplay(cursor);
    }
  }, [reconnectResync, replayFallback, scheduleChildrenRecheck, startReplay]);
  const onReconnected = useCallback(() => {
    reconnectResync();
    void laneViewRef.current?.refreshBoardOrderChange();
    // After the re-read starts, so its response keeps the frames a dropped replay was holding.
    giveUpReplay();
    noteSocketReconnect();
    // #3366: the open card's comments, checklist and attachments missed the frames too.
    setCardDetailRefreshTick((t) => t + 1);
    // `card.extension_changed` is never replayed (#2452).
    setExtensionRefreshTick((t) => t + 1);
    // Events missed while offline can change Children mode and the lane counts (#2370 perf-check), and the
    // server-computed Relations and Matrix rows (#3552).
    bumpChildrenView();
    bumpRelations();
    bumpMatrix();
    // A counts window already open sends this viewer nothing more (#2849).
    if (childrenModeRef.current) scheduleChildrenRecheck(CHILDREN_RECHECK_WINDOW_S);
  }, [reconnectResync, giveUpReplay, noteSocketReconnect, bumpChildrenView, bumpRelations, bumpMatrix, scheduleChildrenRecheck]);
  const { status: socketStatus, reconnectAttempt: socketReconnectAttempt } = useBoardSocket(board.id, onSocketFrame, { onReconnected, onFirstConnected, onServerClose });
  // Access loss reaches the client as a 4001/4003 close (status "failed") or,
  // for a direct member removal, a server-sent 1000 (onServerClose above).
  // Re-read the board over REST so a revoked or deleted board swaps in the
  // "isn't available" page (#2041) instead of sitting on a dead, stale board;
  // a 200 means the failure was something else (the session probe owns
  // sign-out) and changes nothing. Skipped while this session is deleting the
  // board itself, whose own flow navigates away.
  useEffect(() => {
    if (socketStatus === "failed" && !selfDeletingRef.current) silentReload();
  }, [socketStatus, silentReload]);
  // Offline pauses moves (#2325, spec § States): while the socket is down, drag is off
  // and every Move path (card menu, bulk toolbar, card detail and peek Move) is disabled
  // with this reason in text, so a move never lands on a board others changed meanwhile.
  // Same states as the offline banner, which says so.
  const movesPaused = socketStatus === "reconnecting" || socketStatus === "failed";
  movesPausedRef.current = movesPaused;
  // The "Move anyway" toast lives in App, outside this socket's reach: dismiss a held refusal
  // when moves pause so its override cannot retry on a board that may have changed.
  useEffect(() => {
    if (movesPaused && moveError) clearMoveError();
  }, [movesPaused, moveError, clearMoveError]);
  const [dndAnnouncement, setDndAnnouncement] = useState("");
  const dndHoverThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectedCard, setSelectedCard] = useState<Card | null>(null);
  const [historySheet, setHistorySheet] = useState(false);
  const [sheetStep, setSheetStep] = useState<{ cardId: number; via: "previous" | "next" } | null>(null);
  useEffect(() => { if (!selectedCard) setSheetStep(null); }, [selectedCard]);
  // Card summary (#2273, #2892): the editable or read-only side sheet that Shift+click, Shift+Enter and the
  // menu's Summary action open (it replaced the peek sheet; the state keeps the "peek" name). Open card
  // hands the card to selectedCard (the full detail sheet); the two never show
  // together, and neither does the summary with the activity drawer.
  const [peekCardId, setPeekCardId] = useState<number | null>(null);
  // Bumped whenever a `card.updated` socket event arrives for the currently
  // open card, so CardDetail can refetch its comments/checklist/attachments
  // without the whole panel remounting (#1310).
  const [cardDetailRefreshTick, setCardDetailRefreshTick] = useState(0);
  // #3366: a resumed tab re-reads the open card as it does the board (same throttle).
  useVisibilityResync(useCallback(() => { setCardDetailRefreshTick((t) => t + 1); setExtensionRefreshTick((t) => t + 1); }, []));
  // Bumped by a `card.children_changed` or `card.children_bulk_changed` (#2500) ping for the open card, so only its Children tab re-reads (#2209).
  const [childrenRefreshTick, setChildrenRefreshTick] = useState(0);
  // Bumped by a `card.extension_changed` ping for the open card, so only its extension sections and history re-read (#2452).
  const [extensionRefreshTick, setExtensionRefreshTick] = useState(0);
  // Mirrors selectedCard's id into a ref so handleSocketEvent (defined above,
  // before selectedCard exists) can consult it without joining the callback's
  // dependency array — the same forward-reference pattern focusedSwimlaneIdRef
  // uses below for the "e" shortcut handler.
  const selectedCardIdRef = useRef<number | null>(null);
  selectedCardIdRef.current = selectedCard?.id ?? null;
  const [highlightedCardId, setHighlightedCardId] = useState<number | null>(null);
  // Refs for the two card-lookup timers (fade + not-found banner). Cleaned up on
  // unmount so setState never runs after teardown (#870).
  const highlightedCardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A `warning` toast for 4 s (#2107, was an in-flow notice). Used for a deep link
  // to a card that is not on the board, and when the open card leaves the board
  // (#1615). Keyed so a second one replaces the first.
  const showCardNotFound = useCallback((msg: string) => {
    notifyToast({ key: CARD_NOT_FOUND_TOAST_KEY, variant: "warning", title: msg, durationMs: 4000, testId: "card-not-found-toast" });
  }, [notifyToast]);
  useEffect(() => {
    return () => {
      if (highlightedCardTimerRef.current !== null) {
        clearTimeout(highlightedCardTimerRef.current);
        highlightedCardTimerRef.current = null;
      }
      // #1305 — found via the timer-ref audit: this one's callback only nulls
      // itself out (no setState), so it was never a setState-after-unmount
      // risk, but it's still a dangling timer left running past teardown.
      if (dndHoverThrottleRef.current !== null) {
        clearTimeout(dndHoverThrottleRef.current);
        dndHoverThrottleRef.current = null;
      }
    };
  }, []);

  // Alt key tracking during a column drag (#965). The listeners only register
  // while a column drag is in progress, keeping the global key handler footprint
  // empty at rest. `keydown` fires repeatedly while held — we still toggle once
  // and let `keyup` flip back. Drop on `blur` to handle Cmd-Tab away mid-drag.
  useEffect(() => {
    if (!activeColumn) {
      if (altHeldDuringColumnDrag) setAltHeldDuringColumnDrag(false);
      return;
    }
    const onDown = (e: KeyboardEvent) => {
      if (e.altKey) setAltHeldDuringColumnDrag(true);
    };
    const onUp = (e: KeyboardEvent) => {
      if (!e.altKey) setAltHeldDuringColumnDrag(false);
    };
    const onBlur = () => setAltHeldDuringColumnDrag(false);
    document.addEventListener("keydown", onDown);
    document.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onDown);
      document.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onDown/onUp/onBlur are recreated each run but only read activeColumn via closure
  }, [activeColumn]);

  // --- Focus mode ---
  // Parse ?focus= param; validate against board.swimlanes; null if absent or invalid (silent ignore).
  const rawFocus = searchParams.get("focus");
  const focusedSwimlaneId: number | null = (() => {
    if (!rawFocus) return null;
    const id = parseInt(rawFocus, 10);
    if (isNaN(id)) return null;
    return board.swimlanes.some((s) => s.id === id) ? id : null;
  })();
  const focusedSwimlane = focusedSwimlaneId !== null ? board.swimlanes.find((s) => s.id === focusedSwimlaneId) ?? null : null;
  // Mirror focusedSwimlaneId into a ref so the `e` shortcut can consult the
  // current focus state without forcing the keydown listener to re-subscribe
  // every time the URL changes.
  const focusedSwimlaneIdRef = useRef(focusedSwimlaneId);
  focusedSwimlaneIdRef.current = focusedSwimlaneId;

  // Snapshot of collapsed swimlane and column IDs at the moment focus is entered —
  // restored on exit. Stored in refs so they don't trigger re-renders.
  const preFocusCollapsedSwimlaneIds = useRef<number[] | null>(null);
  const preFocusCollapsedColumnIds = useRef<number[] | null>(null);

  const enterFocus = useCallback((swimlaneId: number) => {
    // Only snapshot on the first focus entry — switching focus to a different
    // swimlane while already focused must not overwrite the original snapshot,
    // otherwise exitFocus restores the wrong (already-focused) state.
    if (preFocusCollapsedSwimlaneIds.current === null) {
      preFocusCollapsedSwimlaneIds.current = viewPrefs.collapsedSwimlaneIds.slice();
      preFocusCollapsedColumnIds.current = viewPrefs.collapsedColumnIds.slice();
    }
    // Collapse all swimlanes except the focused one so they disappear from DOM.
    collapseAllSwimlanes(board.swimlanes.filter((s) => s.id !== swimlaneId).map((s) => s.id));
    // Expand all columns so the focused swimlane shows full card content.
    expandAllColumns();
    setSearchParams((prev) => { prev.set("focus", String(swimlaneId)); return prev; });
  }, [board.swimlanes, collapseAllSwimlanes, expandAllColumns, viewPrefs.collapsedSwimlaneIds, viewPrefs.collapsedColumnIds, setSearchParams]);

  const exitFocus = useCallback(() => {
    // Restore the pre-focus collapse state if we have a snapshot.
    if (preFocusCollapsedSwimlaneIds.current !== null) {
      collapseAllSwimlanes(preFocusCollapsedSwimlaneIds.current);
      preFocusCollapsedSwimlaneIds.current = null;
    }
    if (preFocusCollapsedColumnIds.current !== null) {
      collapseAllColumns(preFocusCollapsedColumnIds.current);
      preFocusCollapsedColumnIds.current = null;
    }
    setSearchParams((prev) => { prev.delete("focus"); return prev; });
  }, [collapseAllSwimlanes, collapseAllColumns, setSearchParams]);

  // Keep a stable ref to exitFocus so the deletion-detection effect below always calls the
  // latest version of exitFocus without needing to re-run the effect when exitFocus changes.
  const exitFocusRef = useRef<() => void>(exitFocus);
  exitFocusRef.current = exitFocus;

  // When a focused swimlane is deleted via WebSocket, board.swimlanes no longer contains it, so
  // focusedSwimlaneId resolves to null. This effect detects that transition and exits focus cleanly.
  const prevFocusedSwimlaneIdRef = useRef<number | null>(null);
  useEffect(() => {
    const prev = prevFocusedSwimlaneIdRef.current;
    prevFocusedSwimlaneIdRef.current = focusedSwimlaneId;
    if (prev !== null && focusedSwimlaneId === null) {
      exitFocusRef.current();
    }
  }, [focusedSwimlaneId]);

  // Open Board settings → Webhooks from ?settings=webhooks, the deep link a
  // webhook_disabled notification carries (#863). The param is always
  // stripped; a non-admin (or the demo, where the tab does not exist) sees no
  // error, just the board.
  useEffect(() => {
    // ?settings=rules (#2448) is the "Change on X" link in another board's Child
    // cards blockers: it opens this board's Rules tab, same admin-only silence.
    const target = searchParams.get("settings");
    if (target !== "webhooks" && target !== "rules") return;
    if (!isRouteBoard) return;
    if (isAdmin && !demoMode) {
      setSettingsInitialTab(target);
      if (target === "webhooks") {
        // `&webhook=<id>&takeover=1` is the way back from a provider
        // re-authentication (#2065); without it this is the notification link.
        const webhookId = Number(searchParams.get("webhook"));
        if (searchParams.get("takeover") === "1" && Number.isInteger(webhookId) && webhookId > 0) {
          setWebhookTakeOverReturn({ webhookId, error: parseReauthError(searchParams.get("reauth_error")) });
        } else {
          setWebhookDeepLink(true);
        }
      }
      setShowSettings(true);
    }
    setSearchParams((prev) => {
      for (const key of ["settings", "webhook", "takeover", "reauth_error"]) prev.delete(key);
      return prev;
    }, { replace: true });
  }, [isAdmin, demoMode, isRouteBoard, searchParams, setSearchParams]);

  // Auto-open card from ?card= query param (e.g. from notification deep-link).
  // When the card is not in the active board view, call the /status/ endpoint to
  // distinguish "archived" (show targeted message) from "deleted/missing" (generic).
  useEffect(() => {
    const cardId = Number(searchParams.get("card"));
    if (!cardId || !isRouteBoard) return;
    const card = board.cards.find((c) => c.id === cardId);
    const clearDeepLink = () => setSearchParams((prev) => { prev.delete("card"); prev.delete("tab"); prev.delete("from_parent"); prev.delete("focus_child"); prev.delete("from_scroll"); if (!prev.has("view")) prev.set("view", "board"); return prev; }, { replace: true });
    if (card) {
      // Read before clearDeepLink: the router hands its own params object to the updater, which edits it.
      const linkParams = new URLSearchParams(searchParams);
      const openFromLink = () => {
        // `&tab=comments|history|details` (#967) overrides the session's
        // remembered card tab; an unknown value keeps it, silently.
        const deepLinkTab = parseCardDetailTab(linkParams.get("tab"));
        if (deepLinkTab) {
          rememberCardDetailTab(deepLinkTab);
          setTabRequest((r) => ({ tab: deepLinkTab, n: (r?.n ?? 0) + 1 }));
        }
        // Children tab round trip (#2209): `from_parent` names the parent whose Children tab opened this
        // card, so its header offers "‹ <parent>"; `focus_child` is the child that link returns focus to.
        const fromParent = Number(linkParams.get("from_parent")) || null;
        const focusChild = Number(linkParams.get("focus_child")) || null;
        // `from_scroll` (#2740) is the parent board's scroll position, handed back through "‹ parent" as `restore_scroll`.
        const rawScroll = linkParams.get("from_scroll");
        const fromScroll = parseScrollParam(rawScroll) ? rawScroll : null;
        setChildrenNav(fromParent || focusChild ? { cardId, fromParent, focusChild, fromScroll } : null);
        setSelectedCard(card);
        setHighlightedCardId(cardId);
        if (highlightedCardTimerRef.current !== null) {
          clearTimeout(highlightedCardTimerRef.current);
        }
        highlightedCardTimerRef.current = setTimeout(() => {
          setHighlightedCardId(null);
          highlightedCardTimerRef.current = null;
        }, 1500);
      };
      clearDeepLink();
      // #3128: a link to another card on this board (a notification opened by keyboard, the
      // Parent link) swaps the open card, so a changed description asks first and Discard opens it.
      // A link that left this board has already unmounted the sheet: its draft is kept instead.
      if (selectedCardIdRef.current != null && selectedCardIdRef.current !== card.id && cardDraftBlocks(openFromLink)) return;
      openFromLink();
    } else {
      clearDeepLink();
      // Check whether the card is archived so we can show a contextual message.
      getCardStatus(board.id, cardId)
        .then((status) => {
          showCardNotFound(
            status?.archived
              ? "This card has been archived."
              : "Card not found — it may have been deleted.",
          );
        })
        // Status lookup itself failed (e.g. network error) — fall back to the
        // generic missing-card message rather than leaving the user with no
        // feedback at all for their deep link.
        .catch(() => showCardNotFound("Card not found — it may have been deleted."));
    }
  }, [board.cards, board.id, isRouteBoard, searchParams, setSearchParams, showCardNotFound]);
  const [showAddColumn, setShowAddColumn] = useState(false);
  // Where the dialog's new column goes: the ids left of the chosen spot ([] = start); see utils/newColumnPosition.
  // Null when the board had no columns at open, so the default rule applies.
  const [placement, setPlacement] = useState<number[] | null>(null);
  const [inlineAdd, setInlineAdd] = useState<{ kind: "column" | "swimlane"; index: number; spot: InsertSpot } | null>(null);
  // The name "More options…" carries from the inline field into the dialog (#749).
  const [addDialogName, setAddDialogName] = useState("");
  const [showAddSwimlane, setShowAddSwimlane] = useState(false);
  // A dialog opened by another route takes over: it sets the same position state the field would use.
  if (inlineAdd && (showAddColumn || showAddSwimlane)) setInlineAdd(null);
  // When non-null, new swimlane is inserted at this index (0 = first)
  const [insertSwimlanePosition, setInsertSwimlanePosition] = useState<number | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  // Set only by the lane band shortcuts that open Board settings on the Swimlane fields tab: the lane menu's
  // "Change field order…" (#1458) and the lane details' manage link (#2439; the "N fields" grid's link went in #2658); every other opener
  // leaves it undefined so Board settings opens on Members as before.
  const [settingsInitialTab, setSettingsInitialTab] = useState<"swimlane-fields" | "webhooks" | "fields" | "field-sets" | "rules" | "summary-widgets" | "cards" | undefined>(undefined);
  // #2664: Summary's "Add a widget" and "Edit {label}" open the Summary widgets section with its form open.
  const [summaryWidgetsOpen, setSummaryWidgetsOpen] = useState<{ openAdd?: boolean; editId?: number }>({});
  const openSummaryWidgetSettings = useCallback((opts?: { openAdd?: boolean; editId?: number }) => {
    setSettingsInitialTab("summary-widgets");
    setSummaryWidgetsOpen(opts ?? {});
    setShowSettings(true);
  }, []);
  // #1923, #3115: Column settings › Entering's "Edit in Board settings › Rules" link opens Rules & limits with that column selected.
  const [settingsEntryColumnId, setSettingsEntryColumnId] = useState<number | undefined>(undefined);
  const openEntryRequirements = useCallback((columnId: number) => {
    setSettingsInitialTab("rules");
    setSettingsEntryColumnId(columnId);
    setShowSettings(true);
  }, []);
  // #2931: the commitment popover's "Change in board settings" opens Rules & limits with the
  // "Cycle time starts at" select highlighted, the same highlight Find a setting gives.
  const [settingsInitialSetting, setSettingsInitialSetting] = useState<string | undefined>(undefined);
  const openCommitmentSetting = useCallback(() => {
    setSettingsInitialTab("rules");
    setSettingsInitialSetting("Cycle time starts at");
    setShowSettings(true);
  }, []);
  // #2913: "Edit all columns" and the heatmap's "Edit column thresholds".
  const openStalenessSetting = useCallback(() => {
    setSettingsInitialTab("rules");
    setSettingsInitialSetting("Stale card threshold");
    setSettingsStaleColumnId(undefined);
    setShowSettings(true);
  }, []);
  // #3200: the "Why is this stale?" dialog's Change link opens the same section on that column's field.
  const [settingsStaleColumnId, setSettingsStaleColumnId] = useState<number | undefined>(undefined);
  const openStalenessForColumn = useCallback((columnId: number) => {
    setSettingsInitialTab("rules");
    setSettingsInitialSetting("Stale card threshold");
    setSettingsStaleColumnId(columnId);
    setShowSettings(true);
  }, []);
  // #863: set only by the ?settings=webhooks deep link from a webhook_disabled notification.
  const [webhookDeepLink, setWebhookDeepLink] = useState(false);
  const [webhookTakeOverReturn, setWebhookTakeOverReturn] = useState<WebhookTakeOverReturn | null>(null);
  // #1456: the lane whose "Change field order…" (or phone "Field order") opened the Swimlane fields tab.
  const [settingsSwimlaneId, setSettingsSwimlaneId] = useState<number | undefined>(undefined);
  const closeSettings = useCallback(() => {
    setShowSettings(false);
    setSettingsSwimlaneId(undefined);
    setSettingsInitialTab(undefined);
    setSettingsEntryColumnId(undefined);
    setSettingsStaleColumnId(undefined);
    setSettingsInitialSetting(undefined);
    setSummaryWidgetsOpen({});
    setWebhookDeepLink(false);
    setWebhookTakeOverReturn(null);
  }, []);
  // #2388 — the View menu's "On the card: ... Change" opens Board settings on Card fields.
  const openCardFields = useCallback(() => {
    setSettingsInitialTab("fields");
    setShowSettings(true);
  }, []);
  const openSwimlaneFieldOrder = useCallback((laneId: number) => {
    setSettingsInitialTab("swimlane-fields");
    setSettingsSwimlaneId(laneId);
    setShowSettings(true);
  }, []);
  // "Manage swimlane fields" is about every lane, so it opens on All swimlanes.
  const openSwimlaneFields = useCallback(() => {
    setSettingsInitialTab("swimlane-fields");
    setSettingsSwimlaneId(undefined);
    setShowSettings(true);
  }, []);

  // --- Issue board lens (read-only GitHub/GitLab mirror) ---
  // The Lens tab is shown only when the board has a lens connection AND the
  // current user has the git_lens_enabled feature flag. We fetch the connection
  // once per board (skipped entirely when the flag is off) so the tab and the
  // Board Settings entry know whether a lens exists.
  const gitLensEnabled = currentUser?.git_lens_enabled ?? false;
  const [lensConnection, setLensConnection] = useState<LensConnection | null>(null);
  const [showLensModal, setShowLensModal] = useState(false);
  useEffect(() => {
    if (!gitLensEnabled) {
      setLensConnection(null);
      return;
    }
    let cancelled = false;
    getLensConnection(board.id)
      .then((conn) => { if (!cancelled) setLensConnection(conn); })
      .catch(() => { if (!cancelled) setLensConnection(null); }); // 404 = no lens configured
    return () => { cancelled = true; };
  }, [board.id, gitLensEnabled]);
  const showLensTab = gitLensEnabled && lensConnection !== null;
  // #1063: mute the Board tab only for a lens-only board (zero native swimlanes).
  const deemphasizeBoardTab = showLensTab && isBoardTabDeemphasized(lensConnection, board.swimlanes.length);
  // Mirror into a ref so the bare-letter `l` shortcut handler (registered with a
  // narrow dep array) can consult the latest availability without re-subscribing.
  const showLensTabRef = useRef(showLensTab);
  showLensTabRef.current = showLensTab;

  // If the Lens tab disappears while it's active (flag flipped off, or the
  // connection was removed), fall back to the board view. Done in an effect so
  // we never call setState during render. `view` and `setView` are read from the
  // searchParams-derived values below; this effect is intentionally placed after
  // they are available (see the view derivation a few lines down).

  const { filters: persistedFilters, setFilters: setPersistedFilters } = usePersistedFilters(
    board.id,
    board.custom_field_definitions.filter(isPinnedValueField).map((d) => d.id),
  );

  // Parse filter state from URL params on mount; URL params override localStorage when present.
  const initialFilters = useMemo<typeof persistedFilters>(() => {
    const fAssignees = searchParams.get("f_assignees");
    const fLabels = searchParams.get("f_labels");
    const fPriorities = searchParams.get("f_priorities");
    const fDue = searchParams.get("f_due");
    const fSearch = searchParams.get("f_search");
    // #1149 — "Blocked only" travels in a shared filter link as f_blocked=1.
    const fBlocked = searchParams.get("f_blocked");
    // #2205 — lane rules travel as f_lanes=1.<compact JSON>, parsed defensively.
    const fLanes = searchParams.get("f_lanes");
    // #2214 — "Hide lanes with no matching cards" travels as its own param, so the
    // versioned f_lanes format (and older clients reading it) is untouched.
    const fHideUnmatched = searchParams.get("f_hide_unmatched");
    // #2209 — the Parent filter travels as f_parent=<card id>|any|none: the Children tab's "Open on <board>".
    const fParent = searchParams.get("f_parent");
    // #2370 — the Parent lane filter travels as f_parent_lane=<lane id>.
    const fParentLane = searchParams.get("f_parent_lane");
    // #2742 — the Due date Custom range travels as f_due_from / f_due_to (YYYY-MM-DD, either optional).
    const fDueFrom = searchParams.get("f_due_from");
    const fDueTo = searchParams.get("f_due_to");
    // #3083 — the Sub-column and Track state filters travel as f_sub=<ids> and f_tracks=<states>.
    const fSub = searchParams.get("f_sub");
    const fTracks = searchParams.get("f_tracks");
    // #1309 — "Match any" travels as f_join=or ("and" is the default and is never written).
    const fJoin = searchParams.get("f_join");
    // #3048 — labels matching any travels as f_label_join=or ("and" is the default and is never written).
    const fLabelJoin = searchParams.get("f_label_join");
    const joins = { ...(fJoin === "or" ? { cardJoin: "or" as const } : {}), ...(fLabelJoin === "or" ? { labelJoin: "or" as const } : {}) };
    // f_join alone is not a filter: custom-field filters never travel in the URL, so letting it count
    // would replace every stored filter with an empty set on reload.
    const hasUrlFilters = hasFilterParams(searchParams);
    if (!hasUrlFilters) return fJoin === "or" || fLabelJoin === "or" ? { ...persistedFilters, ...joins } : persistedFilters;
    const laneFilter = withHideUnmatched(parseLaneFilterParam(fLanes), fHideUnmatched === "1");
    const parentFilter = parseParentFilterParam(fParent);
    const parentLaneFilter = parseParentLaneFilterParam(fParentLane);
    const dueRange = parseDueRangeParams(fDueFrom, fDueTo);
    const subColumnIds = sanitizeSubColumnIds(fSub?.split(",").filter(Boolean).map(Number));
    const trackStates = sanitizeTrackStates(fTracks?.split(","));
    // A reload of one's own stage filters keeps the stored set whole: custom-field, Planned and Entry
    // requirement filters never travel in the URL and would otherwise be dropped.
    const p = persistedFilters;
    const onlyStage = [fAssignees, fLabels, fPriorities, fDue, fSearch, fBlocked, fLanes, fHideUnmatched, fParent, fParentLane, fDueFrom, fDueTo].every((x) => x === null)
      && !p.search && p.assigneeIds.length === 0 && p.labelIds.length === 0 && p.priorities.length === 0 && p.dueDate === null && !p.blockedOnly
      && !p.laneFilter && p.parentFilter === undefined && p.parentLaneFilter === undefined && !p.dueRange;
    if (onlyStage && String(subColumnIds ?? "") === String(p.subColumnIds ?? "") && String(trackStates ?? "") === String(p.trackStates ?? "")
      && (p.cardJoin === "or") === (fJoin === "or") && (p.labelJoin === "or") === (fLabelJoin === "or")) {
      return p;
    }
    const duePreset = (["overdue", "today", "this_week", "none"] as const).includes(fDue as never)
      ? (fDue as typeof persistedFilters["dueDate"])
      : null;
    return {
      ...(parentLaneFilter !== undefined ? { parentLaneFilter } : {}),
      // A hand-edited link naming both: the preset wins, the same exclusivity the panel keeps.
      ...(dueRange && duePreset === null ? { dueRange } : {}),
      ...(laneFilter ? { laneFilter } : {}),
      ...(parentFilter !== undefined ? { parentFilter } : {}),
      ...(subColumnIds ? { subColumnIds } : {}),
      ...(trackStates ? { trackStates } : {}),
      search: fSearch ?? "",
      assigneeIds: fAssignees ? fAssignees.split(",").map(Number).filter((n) => !isNaN(n)) : [],
      labelIds: fLabels ? fLabels.split(",").map(Number).filter((n) => !isNaN(n)) : [],
      priorities: fPriorities
        ? (fPriorities.split(",").filter((v) => ["low", "medium", "high", "urgent"].includes(v)) as typeof persistedFilters["priorities"])
        : [],
      dueDate: duePreset,
      // #371 — custom field filters aren't URL-shareable in this phase; a
      // URL-driven filter link never carries one, so it always starts empty.
      // The visible-controls set still carries over from localStorage so an
      // incoming filter link doesn't collapse whichever custom-field
      // controls the user already had open.
      customFields: {},
      visibleCustomFieldFilterIds: persistedFilters.visibleCustomFieldFilterIds,
      blockedOnly: fBlocked === "1",
      ...joins,
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only run on mount; searchParams and persistedFilters are stable on first render
  }, []);

  const [filters, setFiltersState] = useState(initialFilters);
  // setFilters accepts only a resolved value (it syncs to localStorage and
  // URL params), so palette-event handlers registered with a narrow dep array
  // read the latest filter state through this ref. It holds the pruned
  // (effective) filters so a handler that spreads them into a write cannot
  // copy a deleted label/field reference back to the URL or storage (#1928).
  const effectiveFiltersRef = useRef(filters);

  // Sync filter changes to both localStorage and URL params.
  // `toView` switches tab, and `alsoView` (#2711) sets the sort and the quick filters, in the same URL update: a
  // second setSearchParams in one tick would overwrite this one.
  const setFilters = useCallback((next: typeof filters, toView?: "board", alsoView?: BoardViewParams) => {
    setPersistedFilters(next);
    setFiltersState(next);
    setSearchParams((prev) => {
      const isEmptyFilter =
        next.search === "" &&
        next.assigneeIds.length === 0 &&
        next.labelIds.length === 0 &&
        next.priorities.length === 0 &&
        next.dueDate === null &&
        !next.blockedOnly;
      if (isEmptyFilter) {
        prev.delete("f_blocked");
        prev.delete("f_assignees");
        prev.delete("f_labels");
        prev.delete("f_priorities");
        prev.delete("f_due");
        prev.delete("f_search");
      } else {
        if (next.assigneeIds.length > 0) prev.set("f_assignees", next.assigneeIds.join(","));
        else prev.delete("f_assignees");
        if (next.labelIds.length > 0) prev.set("f_labels", next.labelIds.join(","));
        else prev.delete("f_labels");
        if (next.priorities.length > 0) prev.set("f_priorities", next.priorities.join(","));
        else prev.delete("f_priorities");
        if (next.dueDate !== null) prev.set("f_due", next.dueDate);
        else prev.delete("f_due");
        if (next.search !== "") prev.set("f_search", next.search);
        else prev.delete("f_search");
        if (next.blockedOnly) prev.set("f_blocked", "1");
        else prev.delete("f_blocked");
      }
      if (next.cardJoin === "or") prev.set("f_join", "or");
      else prev.delete("f_join");
      if (next.labelJoin === "or" && next.labelIds.length > 0) prev.set("f_label_join", "or");
      else prev.delete("f_label_join");
      const lanes = serializeLaneFilterParam(next.laneFilter);
      if (lanes) prev.set("f_lanes", lanes);
      else prev.delete("f_lanes");
      if (next.laneFilter?.hideUnmatched) prev.set("f_hide_unmatched", "1");
      else prev.delete("f_hide_unmatched");
      if (next.parentFilter !== undefined) prev.set("f_parent", String(next.parentFilter));
      else prev.delete("f_parent");
      if (next.parentLaneFilter !== undefined) prev.set("f_parent_lane", String(next.parentLaneFilter));
      else prev.delete("f_parent_lane");
      if (next.dueRange?.from !== undefined) prev.set("f_due_from", next.dueRange.from);
      else prev.delete("f_due_from");
      if (next.dueRange?.to !== undefined) prev.set("f_due_to", next.dueRange.to);
      else prev.delete("f_due_to");
      if (next.subColumnIds?.length) prev.set("f_sub", next.subColumnIds.join(","));
      else prev.delete("f_sub");
      if (next.trackStates?.length) prev.set("f_tracks", next.trackStates.join(","));
      else prev.delete("f_tracks");
      if (alsoView) {
        writeLaneSortParams(prev, alsoView.sort);
        // Children mode has no quick filters, and its old `show=children` alias shares the param: an Undo pressed there leaves both alone.
        if (!isChildrenParams(prev)) writeShowChips(prev, alsoView.showChips);
      }
      if (toView) {
        prev.set("view", toView);
        clearAnalyticsParams(prev);
      }
      return prev;
    }, { replace: true });
  }, [setPersistedFilters, setSearchParams]);
  // Latest-render `setFilters` for the palette's filter-my-cards listener, which is registered with narrow
  // deps: `setFilters` changes with `setSearchParams`, so a captured copy would rebuild the URL from stale params.
  const setFiltersRef = useRef(setFilters);
  setFiltersRef.current = setFilters;
  // #852 — search scope ("board" | "all"). URL-persisted via ?scope=all so the
  // selection is link-shareable; absent ⇒ default "board". Selecting "all"
  // opens the command palette (handled in FilterBar) until #191 ships a
  // dedicated global search popover.
  const [scope, setScopeState] = useState<"board" | "all">(() => {
    return searchParams.get("scope") === "all" ? "all" : "board";
  });
  const setScope = useCallback((next: "board" | "all") => {
    setScopeState(next);
    setSearchParams((prev) => {
      if (next === "all") prev.set("scope", "all");
      else prev.delete("scope");
      return prev;
    }, { replace: true });
  }, [setSearchParams]);

  const [showFilters, setShowFilters] = useState(false);
  const filterBarFirstRef = useRef<HTMLButtonElement>(null);
  // Forwarded to SavedFiltersDropdown so the "+ Save current" pill in SavedFilterTabs can
  // programmatically open the dropdown's save flow without duplicating the save-form UI.
  const savedFiltersDropdownTriggerRef = useRef<HTMLButtonElement>(null);
  // #2274 — one drawer, two tabs. null = closed. Archived cards live in its
  // Archived tab, so Y / the View menu / the archive toast open that tab.
  const [drawerView, setDrawerView] = useState<DrawerTab | null>(null);
  // Structural exclusion with the card sheet (#2274): the drawer is never open
  // while a card is selected, whatever order the two states change in.
  const drawerOpen = drawerView !== null && selectedCard === null;
  // #3128: the drawer and the card sheet never show together, so opening the drawer closes an open sheet
  // (the effect below). That is an exit like any other: with a changed description held, ask first and open
  // the drawer only after Discard. Guarded here, where the drawer is requested, not in the effect, which
  // cannot ask. With no card open (or nothing held) this is the plain setter.
  const setDrawerOpen = useCallback(
    (v: boolean | ((p: boolean) => boolean)) => {
      const apply = () => setDrawerView((cur) => ((typeof v === "function" ? v(cur !== null) : v) ? (cur ?? "recent") : null));
      // With a card open the drawer is closed, so the request is "open" exactly when v(false) is true.
      if (selectedCardIdRef.current != null && (typeof v === "function" ? v(false) : v) && cardDraftBlocks(apply)) return;
      apply();
    },
    [],
  );
  const [activityFeed, setActivityFeed] = useState<ActivityEntry[]>([]);
  // Saved moves and creations (#2596), loaded on the drawer's first open so
  // Recent is never empty on a fresh page load; live socket rows merge on top.
  const savedActivity = useBoardActivityHistory(board.id, drawerOpen);
  const drawerFeed = useMemo(() => mergeActivityFeeds(savedActivity.entries, activityFeed), [savedActivity.entries, activityFeed]);
  const [showShortcuts, setShowShortcuts] = useState(false);
  // #761 — Recent narrowed to one card (Shift+A on its summary); dropped when the drawer closes.
  const [activityCard, setActivityCard] = useState<CardActivityRequest | null>(null);
  if (!drawerOpen && activityCard) setActivityCard(null);
  const showArchived = drawerView === "archived" && selectedCard === null;
  const setShowArchived = useCallback(
    (v: boolean | ((p: boolean) => boolean)) => {
      const apply = () => setDrawerView((cur) => ((typeof v === "function" ? v(cur === "archived") : v) ? "archived" : cur === "archived" ? null : cur));
      // #3128: the same guard as setDrawerOpen (the archive toast's "View in Archived" lands here).
      if (selectedCardIdRef.current != null && (typeof v === "function" ? v(false) : v) && cardDraftBlocks(apply)) return;
      apply();
    },
    [],
  );
  const [showExport, setShowExport] = useState(false);
  // #843 — close the standalone export modal if a board.updated broadcast
  // raises the threshold above the user's role while they have the modal
  // open. Without this, a non-admin sees an Export button that silently
  // 403s when clicked.
  useEffect(() => {
    if (showExport && !canExport) setShowExport(false);
  }, [showExport, canExport]);
  const [overflowSeen, markOverflowSeen] = useOverflowSeenPref();
  const [overflowOpen, setOverflowOpen] = useState(false);
  const isLargeViewport = useIsLargeViewport();
  const [confirmDeleteColumn, setConfirmDeleteColumn] = useState<Column | null>(null);
  // A drop into a confirm-on-entry column waiting on its checklist (#1101).
  const [pendingPolicyMove, setPendingPolicyMove] = useState<{
    cardId: number; columnId: number; swimlaneId: number; gatesPassed?: number;
  } | null>(null);
  // Name-typed confirmation input for column delete (#965). Only required when the
  // column has cards — empty columns keep the simple Cancel/Delete flow. Reset on
  // every open/close of the dialog.
  const [deleteColumnInput, setDeleteColumnInput] = useState("");
  // Derive view from ?view= search param; any unrecognised value falls back to "board".
  // Using replace: true when switching tabs so the browser Back button skips tab transitions
  // and users can bookmark/share a specific sub-view URL.
  const VALID_VIEWS = ["board", "summary", "history", "analytics", "lens"] as const;
  const rawView = searchParams.get("view");
  // #1063: with no explicit ?view=, land on the Lens when one is configured; an
  // explicit ?view=board (the user clicked Board) is always honored.
  // A ?card= / ?focus= deep link targets native content, so it keeps the Board default.
  const hasNativeDeepLink = searchParams.has("card") || searchParams.has("focus");
  const defaultView: BoardViewName = showLensTab && !hasNativeDeepLink ? "lens" : "board";
  const view: BoardViewName = (VALID_VIEWS as readonly string[]).includes(rawView ?? "") ? (rawView as BoardViewName) : defaultView;
  // Assign-on-render ref (same pattern as cardLayoutRef) so the keydown handler
  // can route `f` to the lens filter row when the lens tab is showing without
  // re-subscribing. Must sit AFTER `view` is derived — `view` is a plain const,
  // so reading it earlier is a temporal-dead-zone crash that tsc cannot see.
  const viewRef = useRef(view);
  viewRef.current = view;
  const setView = (v: BoardViewName) =>
    setSearchParams(
      (prev) => {
        prev.set("view", v);
        // The Analytics filters, breakdown and sub-view belong to that tab (#2318): leaving it resets them, as before.
        if (v !== "analytics") clearAnalyticsParams(prev);
        // So does History's list (#446): the view opens on Moves again.
        if (v !== "history") prev.delete(HISTORY_MODE_PARAM);
        return prev;
      },
      { replace: true }
    );
  // Latest-render `setView`, for every callback that outlives a render: the keydown handler's view keys
  // (b/s/h/a/l), the palette's window-event listeners (open-card, show-history) and the once-built ⋮ menu.
  // react-router's `setSearchParams` is recreated on every search-params change and its updater starts
  // from the params of the render it was created in, so a copy captured once would rebuild the URL from stale
  // params and resurrect a closed card, a stripped ?settings= link or a lane focus the user has since changed.
  const setViewRef = useRef(setView);
  setViewRef.current = setView;
  // Fall back to the board view if the Lens tab vanishes while it's active.
  useEffect(() => {
    if (view === "lens" && !showLensTab) {
      setSearchParams((prev) => { prev.set("view", "board"); return prev; }, { replace: true });
    }
    // setSearchParams is stable; view + showLensTab are the decision inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setSearchParams intentionally excluded, see comment above
  }, [view, showLensTab]);
  // The drawer mounts on every tab (#2763) and is full screen on a phone, so arriving at Full history closes it.
  useEffect(() => {
    if (view === "history") setDrawerView(null);
  }, [view]);
  // History draws the sheet only for a card opened from it: a sheet that was open on the board when `h` or the
  // palette came here stays out of the way, as before #446.
  useEffect(() => {
    if (view !== "history" || !selectedCard) setHistorySheet(false);
  }, [view, selectedCard]);
  const [selectedCardIds, setSelectedCardIds] = useState<Set<number>>(new Set());
  const [hoveredSepIndex, setHoveredSepIndex] = useState<number | null>(null);
  // The lane under the pointer, which `c` collapses or expands (#3658).
  const lastHoveredSwimlaneId = useRef<number | null>(null);
  const handleLaneHoverEnter = useCallback((id: number) => { lastHoveredSwimlaneId.current = id; }, []);
  // A leave that arrives after the next lane's enter must not clear the new lane.
  const handleLaneHoverLeave = useCallback((id: number) => {
    if (lastHoveredSwimlaneId.current === id) lastHoveredSwimlaneId.current = null;
  }, []);
  // Filled below, once the lane toggle exists; the key listener is registered once.
  const toggleShownSwimlaneRef = useRef<(id: number) => void>(() => {});
  const searchRef = useRef<HTMLInputElement>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  useBoardPan(scrollEl);
  const boardEndSpaceRef = useBoardEndSpace(scrollEl);

  // Back on the parent board from "‹ parent" (#2740): put the scroll back where Open board left it, then strip
  // the param so a reload or a shared link never re-applies it (the same rule as `from_parent`).
  useEffect(() => {
    const raw = searchParams.get("restore_scroll");
    if (!raw || !isRouteBoard) return;
    const pos = parseScrollParam(raw);
    if (pos && !scrollEl) return;
    if (pos && scrollEl) {
      const target = scrollEl;
      requestAnimationFrame(() => target.scrollTo?.({ left: pos.left, top: pos.top }));
    }
    setSearchParams((prev) => { prev.delete("restore_scroll"); return prev; }, { replace: true });
  }, [isRouteBoard, scrollEl, searchParams, setSearchParams]);

  // "Card archived" is a `success` toast in the shared region (#2060,
  // frontend/CLAUDE.md § Toasts), keyed so a second archive replaces it. It
  // keeps its shipped 5 s rather than the 4 s success default, since it
  // carries an action to read and reach.
  const showArchiveToast = useCallback(() => {
    notifyToast({
      key: ARCHIVE_TOAST_KEY,
      variant: "success",
      title: "Card archived",
      durationMs: 5000,
      action: {
        label: "View in Archived",
        onAction: () => { setShowArchived(true); dismissToast(ARCHIVE_TOAST_KEY); },
      },
      testId: "archive-toast",
    });
  }, [notifyToast, dismissToast]);

  const toggleCardSelection = useCallback((cardId: number) => {
    setSelectedCardIds((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedCardIds(new Set()), []);

  // A card can leave board.cards without this client acting on it: another
  // user deletes or archives it, or deletes the column or swimlane it was in
  // (the server sends only the container's *.deleted event for a cascade, no
  // per-card card.deleted, #1615). Close the detail panel on such a card, so
  // it does not keep editing a card that is gone (the bulk selection is pruned
  // the same way further down), and say why, since any unsaved draft in the
  // panel goes with it. Every path that opens CardDetail takes its card from
  // board.cards, which always holds every unarchived card on the board
  // (filters and search narrow what is rendered, not board.cards, and /full/
  // is not paginated), so a card absent from it has really left the board. A
  // delete or archive made from the panel itself closes it first, so this
  // effect does not fire for it.
  const selectedCardId = selectedCard?.id ?? null;
  // selectedCard is a snapshot taken when the panel opened. Hand CardDetail the
  // live copy from board.cards so a conflict refresh or forced move that
  // replaces the card reaches it (#1773); falls back to the snapshot for the
  // render before the not-found effect below closes the panel.
  const liveSelectedCard = selectedCard ? (board.cards.find((c) => c.id === selectedCard.id) ?? selectedCard) : null;
  const peekCard = peekCardId !== null ? (board.cards.find((c) => c.id === peekCardId) ?? null) : null;
  // Exclusivity (#2273): the detail sheet or the activity drawer opening closes
  // the peek; a card removed remotely closes it too.
  useEffect(() => {
    if (selectedCard || drawerOpen || showArchived || (peekCardId !== null && !peekCard)) setPeekCardId(null);
  }, [selectedCard, drawerOpen, showArchived, peekCardId, peekCard]);
  // The peek renders only in the board branch; leaving the board view ends it,
  // so returning does not reopen it and steal focus.
  useEffect(() => {
    if (view !== "board") setPeekCardId(null);
  }, [view]);
  useEffect(() => {
    if (selectedCardId === null) return;
    if (board.cards.some((c) => c.id === selectedCardId)) return;
    setSelectedCard(null);
    showCardNotFound("The card you had open was deleted or archived, so it was closed.");
  }, [board.cards, selectedCardId, showCardNotFound]);

  // ── Card context menu and ⌘K card actions (#2059) ──────────────────────
  // One executor for both surfaces. The menu opens from CardItem; the palette
  // reaches it through window events (§ Command palette ownership), asking
  // which cards it would act on with CARD_TARGET_QUERY_EVENT and dispatching
  // CARD_ACTION_EVENT. Availability comes from cardActionEntries(), the same
  // role gating as the bulk toolbar and the card detail sheet.
  const [cardMenu, setCardMenu] = useState<{ cardIds: number[]; originId: number; anchor: CardMenuAnchor; submenu?: "move" } | null>(null);
  // Bumped by a ?card=&tab= deep link so an already-open card switches tab (#967).
  const [tabRequest, setTabRequest] = useState<{ tab: CardDetailTab; n: number } | undefined>(undefined);
  // The card the onboarding tour opened to show the comment box (#3183). The tour closes only this card, never one
  // the user opened, and it opens on Comments and history without changing the session's remembered tab.
  const [tourCardId, setTourCardId] = useState<number | null>(null);
  const tourCardIdRef = useRef<number | null>(null);
  const openTourCard = useCallback((cardId: number): boolean => {
    // A card the user already has open (a restart by hand over it, #3676) is reused, not swapped away: it only
    // switches to Comments and history, and stays open when the tour ends.
    if (selectedCardIdRef.current != null) {
      setTabRequest((r) => ({ tab: "comments", n: (r?.n ?? 0) + 1 }));
      return true;
    }
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) return false;
    tourCardIdRef.current = card.id;
    setTourCardId(card.id);
    setSelectedCard(card);
    return true;
  }, [board.cards]);
  const closeTourCard = useCallback(() => {
    const id = tourCardIdRef.current;
    if (id == null) return;
    tourCardIdRef.current = null;
    setTourCardId(null);
    setSelectedCard((open) => (open && open.id === id ? null : open));
  }, []);
  // The tour card closed some other way (a swap, a delete, the card going away over the socket): forget it, so the
  // same card opened later by hand opens on the remembered tab and the tour never closes it.
  useEffect(() => {
    if (tourCardIdRef.current != null && selectedCard?.id !== tourCardIdRef.current) {
      tourCardIdRef.current = null;
      setTourCardId(null);
    }
  }, [selectedCard]);
  const [childrenNav, setChildrenNav] = useState<{ cardId: number; fromParent: number | null; focusChild: number | null; fromScroll: string | null } | null>(null);
  const [blockFormRequest, setBlockFormRequest] = useState<{ mode: "block" | "unblock"; seq: number } | null>(null);
  // #3200: the card whose "Why is this stale?" dialog is open (the menu entry no longer opens the card).
  const [whyStaleCardId, setWhyStaleCardId] = useState<number | null>(null);
  const [deleteTargetIds, setDeleteTargetIds] = useState<number[] | null>(null);
  // Outcome of a menu/palette action (#2059, #2107). A failure is a `danger`
  // toast (persists until dismissed, WCAG 2.2.1); a `shown` success is a
  // `success` toast, for an effect not visible on the board (Copy link, a delete
  // that removes the card). An `announced` success (Move, Assign, Priority,
  // Archive: the board itself changed in view) raises no toast, only the sr-only
  // status below. One key, so a later result replaces an earlier one.
  const [cardActionAnnouncement, setCardActionAnnouncement] = useState("");
  const cardActionStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The bulk toolbar's status slot (#2173), controlled here so a context-menu
  // or palette result over this same selection reports where the user is
  // already looking instead of in a toast above the toolbar.
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);
  // #2571: the cards a bulk move held at an entry-requirements column, keyed by
  // its summary text; the toolbar offers "Select held cards" while that text shows.
  const [bulkHeld, setBulkHeld] = useState<BulkHeld | null>(null);
  // A refusal describes the selection it was written for, so it is retired when
  // the selection gains a card it was not written for. A selection that only
  // SHRINKS keeps it: after a partial archive/delete the succeeded cards leave
  // the board, the prune effect drops them from the selection, and clearing
  // here would wipe the very failure text the user needs to read. (Deselecting
  // a card by hand also keeps it; emptying the selection unmounts the toolbar,
  // and a fresh selection starts from an empty slot because the ref is empty.)
  const prevSelectedIdsRef = useRef<Set<number>>(new Set());
  // Bumped whenever the selection gains a card or empties: an action that
  // started over an earlier selection compares it after its await and falls
  // back to the toast instead of writing its result under a different selection.
  const selectionGenRef = useRef(0);
  useEffect(() => {
    const prev = prevSelectedIdsRef.current;
    prevSelectedIdsRef.current = selectedCardIds;
    if (selectedCardIds.size === 0 || [...selectedCardIds].some((id) => !prev.has(id))) {
      selectionGenRef.current += 1;
      setBulkMessage(null);
    }
  }, [selectedCardIds]);
  useEffect(() => () => {
    if (cardActionStatusTimerRef.current !== null) clearTimeout(cardActionStatusTimerRef.current);
  }, []);
  // These two toasts belong to this board's view: they must not follow the user to
  // the next board or the dashboard (a danger toast never times out).
  useEffect(() => () => {
    dismissToast(CARD_ACTION_TOAST_KEY);
    dismissToast(CARD_NOT_FOUND_TOAST_KEY);
  }, [dismissToast]);
  // The toolbar is up exactly while a selection exists and the user can edit
  // (the render condition below); mirrored in a ref for the stable callbacks.
  const toolbarUpRef = useRef(false);
  // The clear-then-set tick of the toolbar message; cleared on unmount so a
  // pending set never lands on an unmounted board.
  const bulkMessageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (bulkMessageTimerRef.current !== null) clearTimeout(bulkMessageTimerRef.current);
  }, []);
  toolbarUpRef.current = selectedCardIds.size > 0 && canEdit;
  const reportCardAction = useCallback((text: string, requested: "failed" | "shown" | "announced", selectionResult = false) => {
    // A failure or partial result of an action whose target set is the whole
    // selection goes to the toolbar's slot while it is up. A full success
    // clears the selection (unmounting the toolbar), so success still goes to
    // the toast or the announcer; a single card outside the selection keeps
    // the toast.
    if (selectionResult && requested === "failed" && toolbarUpRef.current) {
      dismissToast(CARD_ACTION_TOAST_KEY);
      // Clear first, then set on the next tick: an identical repeat message
      // would change nothing in the live region and so not be announced again.
      setBulkMessage(null);
      if (bulkMessageTimerRef.current !== null) clearTimeout(bulkMessageTimerRef.current);
      bulkMessageTimerRef.current = setTimeout(() => {
        bulkMessageTimerRef.current = null;
        setBulkMessage(text);
      }, 0);
      return;
    }
    // Announce-only is for a change visible on the board grid; from Summary,
    // History, Analytics or Lens the grid is not in view, so show it too.
    const kind = requested === "announced" && viewRef.current !== "board" ? "shown" : requested;
    if (cardActionStatusTimerRef.current !== null) clearTimeout(cardActionStatusTimerRef.current);
    cardActionStatusTimerRef.current = null;
    if (kind === "announced") {
      dismissToast(CARD_ACTION_TOAST_KEY);
      setCardActionAnnouncement(text);
      cardActionStatusTimerRef.current = setTimeout(() => {
        setCardActionAnnouncement("");
        cardActionStatusTimerRef.current = null;
      }, 4000);
      return;
    }
    setCardActionAnnouncement("");
    notifyToast({
      key: CARD_ACTION_TOAST_KEY,
      variant: kind === "failed" ? "danger" : "success",
      title: text,
      testId: "card-action-toast",
      // The failure sentence ends in the next step, which the phone clamp would cut off (#3262).
      fullText: kind === "failed",
    });
  }, [notifyToast, dismissToast]);

  // #3089: whose cards this user may edit in place (quick edit on the card face).
  const canModifyOthers = canModifyOthersContentInDemo(board, currentUser?.id, demoMode);
  const isBoardModerator = board.members.some(
    (m) => currentUser != null && m.user.id === currentUser.id && m.is_moderator,
  );
  const cardActionContext: CardActionContext = {
    role: board.current_user_role,
    currentUserId: currentUser?.id ?? null,
    isModerator: isBoardModerator && !previewing,
    demoMode,
    maintenanceBlocked: blockedByMaintenance,
    movesPaused,
    columns: board.columns,
    swimlanes: board.swimlanes,
    stalenessDays: board.staleness_threshold_days ?? 14,
    staleWarningPct: board.stale_warning_pct ?? 50,
  };
  // #3174: cards this Member may not drag (assigned to someone else, not theirs), by the menu's rule.
  const moveRefusedIds = useStableSet(useMemo(
    () => moveRefusedCardIds(board.cards, cardActionContext),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cardActionContext is rebuilt each render; these are the fields cardRefusal reads
    [board.cards, board.current_user_role, currentUser?.id, isBoardModerator, demoMode],
  ));
  // #970: every board payload carries a fresh array, so the set keeps its identity while its uids are the same.
  const exampleCardUids = useStableSet(useMemo(() => new Set(board.example_card_uids ?? []), [board.example_card_uids]));
  const hasExampleCards = useMemo(() => board.cards.some((c) => exampleCardUids.has(c.uid)), [board.cards, exampleCardUids]);
  const clearExamples = useCallback(async () => {
    // Read before the request: the socket echo can take the cards off the board before the answer arrives.
    const idByUid = new Map(board.cards.map((c) => [c.uid, c.id]));
    const result = await clearExampleCards(board.id);
    if (latestBoardRef.current?.id === board.id) {
      for (const uid of result.deleted_card_uids) {
        const id = idByUid.get(uid);
        if (id !== undefined) onCardDeleted(id);
      }
      // A deleted example that was not on the board was archived.
      if (result.deleted_card_uids.some((uid) => !idByUid.has(uid))) recountArchivedCards?.();
      mergeBoardState({ example_card_uids: null });
    }
    notifyToast({ key: "example-cards-cleared", variant: result.deleted_card_uids.length === 0 && result.kept_card_uids.length > 0 ? "info" : "success", title: clearedExamplesMessage(result) });
  }, [board.id, board.cards, onCardDeleted, mergeBoardState, notifyToast, recountArchivedCards]);
  // Latest state for the stable callbacks and window listeners below.
  const cardActionStateRef = useRef({ selectedCardIds, selectedCard, peekCardId, cardActionContext });
  cardActionStateRef.current = { selectedCardIds, selectedCard, peekCardId, cardActionContext };

  const openCardMenu = useCallback((card: Card, anchor: CardMenuAnchor, submenu?: "move") => {
    setCardMenu({ cardIds: contextMenuTargetIds(card.id, cardActionStateRef.current.selectedCardIds), originId: card.id, anchor, submenu });
  }, []);

  // Card face click (#2358): a plain click opens the detail panel (swapping it when
  // open), Shift+click opens the read-only peek. While the peek is open a plain
  // click swaps the peek; "Open card" is the way into the detail panel from it.
  // A useCallback because every BoardCell takes it as a prop (#2955): a new function per BoardView
  // render would defeat the cells' memo and re-render all of them on each drag target change.
  // The focus-Assignee request belongs to one open of the sheet (#3203): consume it as soon as the
  // sheet closes or swaps to another card, so Previous/Next, a deep link or the palette reopening the
  // same card never forces Details + Assignee over the remembered tab or the #2905 focus restore.
  useEffect(() => {
    if (assigneeFocusCardId !== null && selectedCard?.id !== assigneeFocusCardId) setAssigneeFocusCardId(null);
  }, [selectedCard?.id, assigneeFocusCardId]);
  const handleCardClick = useCallback((card: Card, opts?: { peek?: boolean }) => {
    // #3128: swapping the open card unmounts its sheet; a changed description asks first.
    if (selectedCard && selectedCard.id !== card.id && cardDraftBlocks(() => handleCardClick(card, opts))) return;
    clearSelection();
    setAssigneeFocusCardId(!opts?.peek && needsReassignmentRef.current?.has(card.id) ? card.id : null);
    if (selectedCard) { setSelectedCard(card); return; }
    setDrawerOpen(false);
    setShowArchived(false);
    if (opts?.peek || peekCardId !== null) { setPeekCardId(card.id); return; }
    setSelectedCard(card);
  }, [clearSelection, selectedCard, peekCardId, setDrawerOpen, setShowArchived]);

  // Relations view knows its cards by id (#1387).
  // Stable, so opening a card does not re-render every card on the map.
  const handleCardClickRef = useRef(handleCardClick);
  useEffect(() => { handleCardClickRef.current = handleCardClick; }, [handleCardClick]);
  const openCardById = useCallback((id: number) => {
    const card = boardRef.current?.cards.find((c) => c.id === id);
    if (card) handleCardClickRef.current(card);
  }, []);

  // Focus goes back to the card the menu was opened on (or the board region
  // when the action removed it), so a surface the action opens captures the
  // card as its opener and returns focus there on close (#1775).
  const focusCardOrBoard = (cardId: number, options?: FocusOptions) => {
    (findBoardCardElement(cardId) ?? document.querySelector<HTMLElement>(BOARD_SCROLL_SELECTOR))?.focus(options);
  };

  const runCardActionRef = useRef<(cardIds: number[], action: CardActionId, value?: number | string | null) => Promise<void>>(async () => {});
  runCardActionRef.current = async (cardIds, action, value) => {
    const current = boardRef.current;
    if (!current) return;
    const cards = cardIds.map((id) => current.cards.find((c) => c.id === id)).filter((c): c is Card => !!c);
    if (cards.length === 0) return;
    // Never run what the menu shows disabled; the server is still the authority.
    const entry = cardActionEntries(cards, cardActionStateRef.current.cardActionContext).find((e) => e.id === action);
    if (!entry?.enabled) return;
    const selected = cardActionStateRef.current.selectedCardIds;
    const startedGen = selectionGenRef.current;
    const wasWholeSelection = cards.length === selected.size && cards.every((c) => selected.has(c.id));
    // Evaluated when the result lands: a card added to the selection while the
    // request ran makes the selection a different one, so the result must not
    // be written under it (nor clear it).
    const isWholeSelection = () => wasWholeSelection && selectionGenRef.current === startedGen;
    const finish = (failure: string | null, success: string, alreadyShown = false) => {
      if (failure) { reportCardAction(failure, "failed", isWholeSelection()); return; }
      // Skip the result when another toast already reported and announced the same
      // outcome ("Card archived"), on the board view (a second live announcement) and
      // off it (a second toast).
      if (!alreadyShown) reportCardAction(success, "announced");
      // § Bulk operations rule 1: a selection clears only on full success.
      if (isWholeSelection()) clearSelection();
    };
    switch (action) {
      case "why-stale":
        setWhyStaleCardId(cards[0].id);
        return;
      case "open":
      case "block":
      case "unblock": {
        // #3128: on a search result (`detail.cardIds`) the target can be a card other than the open
        // one; swapping unmounts the sheet, so a changed description asks and Discard reruns this.
        const openNow = cardActionStateRef.current.selectedCard;
        if (openNow && openNow.id !== cards[0].id && cardDraftBlocks(() => { void runCardActionRef.current(cardIds, action, value); })) return;
        clearSelection();
        setSelectedCard(cards[0]);
        // The board and Analytics show the sheet in place; from any other view the card opens on the board.
        if (viewRef.current !== "board" && viewRef.current !== "analytics") setView("board");
        if (action !== "open") setBlockFormRequest({ mode: action, seq: Date.now() });
        return;
      }
      case "summary": {
        // The editable summary (#2358): the touch and menu path to what Shift+click opens.
        clearSelection();
        setDrawerOpen(false);
        setShowArchived(false);
        setPeekCardId(cards[0].id);
        return;
      }
      case "copy-link": {
        try {
          await navigator.clipboard.writeText(cardLink(current.id, cards[0].id));
          reportCardAction(successMessage("copy-link", cards), "shown");
        } catch {
          reportCardAction("Couldn't copy the link. The browser blocked clipboard access.", "failed");
        }
        return;
      }
      case "move": {
        // A column id, or a sub-column stop of a split stage (MoveStop).
        const target = parseMoveChoice(value as number | string | null);
        const column = target ? current.columns.find((c) => c.id === target.columnId) : undefined;
        if (!target || !column) return;
        // One card goes the way a drop does (#3664): onMoveCard raises the refusal with its reason, Fill in and
        // Move anyway, the Warn notice and the leave warning. Only a move of several cards is a bulk move.
        if (cards.length === 1) {
          const [card] = cards;
          // The menu hands focus back to the card before the move runs (closeCardMenu). The move
          // remounts the card in its new cell and the old element takes focus with it, so a keyboard
          // user was left on <body> with no card to arrow from (#3139). Follow the card when focus was on it.
          const onCard = () => !!document.activeElement?.closest?.(`[data-card-id="${card.id}"]`);
          const followFocus = onCard();
          // An open Move form did not send this move and will not report its refusal, so it closes first.
          window.dispatchEvent(new Event(OUTSIDE_MOVE_EVENT));
          // The fifth argument only when a sub-column was chosen, so plain moves keep their call shape.
          const sent = target.gatesPassed === undefined
            ? onMoveCard(card.id, column.id, card.swimlane, 9999)
            : onMoveCard(card.id, column.id, card.swimlane, 9999, target.gatesPassed);
          if (followFocus) focusCardSoon(card.id);
          const outcome = await sent;
          // A refusal puts the card back in its old cell, which remounts it again. Never take focus back from
          // where the person moved it meanwhile, or from the phone's refusal sheet.
          if (followFocus && (onCard() || !document.activeElement || document.activeElement === document.body)) focusCardSoon(card.id);
          // The refusal's own toast or sheet is announced and carries the cause; say nothing twice (#2060).
          if (outcome && outcome.ok === false) return;
          finish(null, successMessage("move", cards, column.name));
          return;
        }
        const r = await moveCardsToColumn(current.id, cards, column, cardActionStateRef.current.cardActionContext, target.gatesPassed);
        if (movedBetweenSteps(cards, r.done, column, target.gatesPassed)) retireNoticeRef.current("tip_sub_columns");
        if (movedIntoEntryColumn(cards, r.done, column)) retireNoticeRef.current("tip_entry_requirements");
        r.done.forEach((c) => onOwnCardUpdated(c));
        // Offered only where the summary lands in the toolbar slot (the whole selection).
        if (r.held?.length && r.failureMessage && isWholeSelection()) setBulkHeld({ text: r.failureMessage, ids: r.held.map((c) => c.id) });
        notifyLeaveWarning(notifyToast, cards.filter((c) => r.done.some((d) => d.id === c.id)), current.columns, column.id, (c, to) => moveBack(c, to, c.swimlane, target.gatesPassed));
        finish(r.failureMessage, successMessage("move", cards, column.name));
        return;
      }
      case "assign": {
        const userId = value == null ? null : Number(value);
        const member = current.members.find((m) => m.user.id === userId);
        const r = await assignCards(current.id, cards, userId, cardActionStateRef.current.cardActionContext);
        r.done.forEach((c) => onOwnCardUpdated(c));
        finish(r.failureMessage, successMessage("assign", cards, member ? userDisplayName(member.user) : undefined));
        return;
      }
      case "priority": {
        const priority = String(value) as Card["priority"];
        const r = await setCardsPriority(current.id, cards, priority, cardActionStateRef.current.cardActionContext);
        r.done.forEach((c) => onOwnCardUpdated(c));
        finish(r.failureMessage, successMessage("priority", cards, priority));
        return;
      }
      case "archive": {
        const r = await archiveCards(current.id, cards, cardActionStateRef.current.cardActionContext);
        r.done.forEach((id) => onCardArchived(id));
        if (r.done.length > 0) {
          showArchiveToast();
          // The archived face took focus with it; land on the board, not <body>.
          setTimeout(() => {
            if (document.activeElement === document.body) document.querySelector<HTMLElement>(BOARD_SCROLL_SELECTOR)?.focus();
          }, 0);
        }
        finish(r.failureMessage, successMessage("archive", cards), r.done.length > 0);
        return;
      }
      case "delete":
        setDeleteTargetIds(cards.map((c) => c.id));
        return;
    }
  };
  const runCardAction = useCallback(
    (cardIds: number[], action: CardActionId, value?: number | string | null) => runCardActionRef.current(cardIds, action, value),
    [],
  );

  const cardMenuRef = useRef(cardMenu);
  cardMenuRef.current = cardMenu;
  // Synchronous focus: on Tab the browser moves on from the card itself.
  // An outside press leaves focus wherever the press put it.
  const closeCardMenu = useCallback((reason: CardMenuCloseReason) => {
    const menu = cardMenuRef.current;
    // After a resize or a scroll the focus call must not move the page back to the card (#3630).
    if (menu && reason !== "outside") focusCardOrBoard(menu.originId, reason === "layout" ? { preventScroll: true } : undefined);
    setCardMenu(null);
  }, []);

  // The palette's side of the contract: answer target queries, run actions.
  useEffect(() => {
    const onQuery = (ev: Event) => {
      const detail = (ev as CustomEvent<CardTargetQueryDetail>).detail;
      const current = boardRef.current;
      if (!detail || !current) return;
      const { selectedCardIds: sel, selectedCard: open, peekCardId: peeked, cardActionContext: ctx } = cardActionStateRef.current;
      const target = detail.cardIds
        ? { cardIds: detail.cardIds, source: "result" as const }
        : resolveCardTarget({
            // The peek withholds the context menu and the bulk selection, so the
            // peeked card is the palette's target while it is open (#2273).
            openCardId: open?.id ?? peeked,
            // A focused card counts only if it is on this board.
            focusedCardId: detail.focusedCardId != null && current.cards.some((c) => c.id === detail.focusedCardId) ? detail.focusedCardId : null,
            selectedIds: sel,
          });
      if (!target) { detail.response = null; return; }
      const cards = target.cardIds.map((id) => current.cards.find((c) => c.id === id)).filter((c): c is Card => !!c);
      if (cards.length === 0) { detail.response = null; return; }
      detail.response = {
        cardIds: cards.map((c) => c.id),
        source: target.source,
        summary: cardTargetSummary(cards, target.source),
        actions: withMoveRefusalSentence(cardActionEntries(cards, ctx), cards, current, ctx),
      };
    };
    const onAction = (ev: Event) => {
      const detail = (ev as CustomEvent<CardActionDetail>).detail;
      if (!detail || !Array.isArray(detail.cardIds)) return;
      void runCardAction(detail.cardIds, detail.action, detail.value);
    };
    window.addEventListener(CARD_TARGET_QUERY_EVENT, onQuery);
    window.addEventListener(CARD_ACTION_EVENT, onAction);
    return () => {
      window.removeEventListener(CARD_TARGET_QUERY_EVENT, onQuery);
      window.removeEventListener(CARD_ACTION_EVENT, onAction);
    };
  }, [runCardAction]);

  // The menu is never left open over a card that is gone or a sheet that opened.
  useEffect(() => {
    if (cardMenu && (selectedCard || !board.cards.some((c) => c.id === cardMenu.originId))) setCardMenu(null);
  }, [cardMenu, selectedCard, board.cards]);
  // #2274 — the drawer and the card sheet (peek) never show together: opening
  // either closes the other. Each effect fires only on its own change, so the
  // one that was opened last wins.
  useEffect(() => { if (drawerView !== null) setSelectedCard(null); }, [drawerView]);
  useEffect(() => { if (selectedCard) setDrawerView(null); }, [selectedCard]);
  // Closing the drawer returns focus to the Activity button, or to the board
  // region if that button is not on the toolbar. A card opening closes it too;
  // then the sheet owns focus, and focus is left alone unless it was dropped.
  const activityButtonRef = useRef<HTMLButtonElement>(null);
  const drawerWasOpenRef = useRef(false);
  useEffect(() => {
    const wasOpen = drawerWasOpenRef.current;
    drawerWasOpenRef.current = drawerOpen;
    if (!wasOpen || drawerOpen || selectedCard) return;
    const a = document.activeElement;
    if (a && a !== document.body) return;
    const btn = activityButtonRef.current;
    if (btn && btn.isConnected) btn.focus();
    else document.querySelector<HTMLElement>("[data-board-scroll]")?.focus();
  }, [drawerOpen, selectedCard]);
  // A sheet closing ends its block-form request.
  useEffect(() => { if (!selectedCard) { setBlockFormRequest(null); } }, [selectedCard]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // ⌘\ / Ctrl+\ — toggle activity drawer (fires even from input fields)
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        // #2927: the row comes back first (the drawer also holds it open), then the drawer toggles as usual.
        expandChromeRef.current();
        setDrawerOpen((v) => !v);
        return;
      }
      // ⌘K handling lives in GlobalCommandPalette at the shell / board-page
      // level so it fires on every sub-tab and every authenticated route.
      // Do not re-register it here — the listener would fire twice. (#869)
      const tag = (e.target as HTMLElement).tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        (e.target as HTMLElement).closest?.('[contenteditable="true"]')
      ) return;
      // An open Filter panel or View menu is a dialog over the board: focus on a
      // row or button inside it must not fire the board's single-key shortcuts
      // (h, a, e, y, f, /, .) behind it (#2301). Scoped to those popovers, not
      // every role="dialog".
      // The card sheet and the peek are aria-modal (#2767), and their Children tab owns E and O (#2738),
      // so no single-key shortcut may act on the board behind them. They skip the single keys only:
      // the modifier chords below stay global.
      const inCardSheet = isCardSheetKey(e) || !!(e.target as HTMLElement).closest?.('[data-shortcut-scope="children-previews"]');
      if ((e.target as HTMLElement).closest?.('[data-shortcut-scope="popover"]')) return;
      // ⌘⇧E / Ctrl+Shift+E — open export modal (only when export is permitted)
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === "e" || e.key === "E")) {
        if (!canExport) return;
        e.preventDefault();
        setShowExport(true);
        return;
      }
      // ⌘, / Ctrl+, — open board settings (admins only)
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === ",") {
        if (!isAdmin) return;
        e.preventDefault();
        setShowSettings(true);
        return;
      }
      // ⌘⇧L / Ctrl+Shift+L — toggle card layout (compact ↔ expanded). Uses
      // two modifiers deliberately: the `L` unshifted is a plain letter and
      // would clash with any future single-key shortcut, and card layout is
      // a low-frequency action where a richer chord is acceptable.
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === "l" || e.key === "L")) {
        e.preventDefault();
        setCardLayout(cardLayoutRef.current === "compact" ? "expanded" : "compact");
        return;
      }
      // A modified letter belongs to the browser or OS (Ctrl/Cmd+C, F, S, A, L...), never to a
      // single-key shortcut: without this, copy and find were swallowed on the board (#2710).
      if (inCardSheet || e.metaKey || e.ctrlKey || e.altKey || singleKeyShortcutBlocked(e)) return;
      // As in shouldIgnoreGlobalShortcut: with a modal dialog open (shortcuts help, board settings,
      // export, Analytics drill-down), a single key must not act on the board behind it. The card
      // sheet and peek are excepted: the board stays usable beside them, so only keys from inside
      // them are held back (above), and a view key from the board still closes the peek (#2273).
      // The onboarding tour is excepted for the two keys its copy says to press.
      const tourKey = e.key === "f" || e.key === "c";
      const otherModal = Array.from(document.querySelectorAll('[aria-modal="true"]'))
        .some((el) => !el.closest('[data-shortcut-scope="card-sheet"]') && !(tourKey && el.hasAttribute("data-tour-keys")));
      if (otherModal) return;
      if (e.key === "b") {
        // View tabs: `b` Board, `s` Summary, `h` History, `a` Analytics.
        // Reuses setView's replace-history behavior so tab switching doesn't
        // pollute the browser back-button stack. Through setViewRef: this listener
        // outlives the render that registered it (see setViewRef).
        e.preventDefault();
        setViewRef.current("board");
        return;
      } else if (e.key === "s") {
        e.preventDefault();
        setViewRef.current("summary");
        return;
      } else if (e.key === "h") {
        e.preventDefault();
        setViewRef.current("history");
        return;
      } else if (e.key === "a" && !e.defaultPrevented) {
        // defaultPrevented: a card summary took Shift+A, which reads as "a" with Caps Lock on (#761).
        e.preventDefault();
        setViewRef.current("analytics");
        return;
      } else if (e.key === "l") {
        // `l` switches to the read-only Lens view — only when the tab is
        // actually available (lens connection present + git_lens_enabled).
        if (!showLensTabRef.current) return;
        e.preventDefault();
        setViewRef.current("lens");
        return;
      } else if (e.key === "m" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // M (#3125) cycles View › Show as: Cards → Children → Matrix → Relations, skipping modes this board doesn't offer.
        const showAs = showAsRef.current;
        const next = showAs && viewRef.current === "board" ? nextShowMode(showAs.modes, showAs.current) : null;
        if (!showAs || !next) return;
        e.preventDefault();
        showAs.set(next);
        return;
      } else if (((childrenModeRef.current || relationsModeRef.current) && (e.key === "e" || e.key === "c" || e.key === "j" || e.key === "k"))
        || (childrenModeRef.current && ((e.key === "f" && viewRef.current !== "lens") || e.key === "/"))) {
        // Children and Relations view never honor the grid's collapse state, nor Children view the filter bar (#2370 fix
        // A8, A9). The Lens tab has its own filter row, so `f` reaches it while Children is the board's view (#1387).
        return;
      } else if (e.key === "e") {
        // `e` collapses/expands everything — mirrors the SplitButton primary
        // (onCollapsePrimary) so there is a single source of "what does the
        // default collapse action do right now?". Uses refs so the listener
        // doesn't re-subscribe on every board or view-prefs identity change.
        e.preventDefault();
        const latestBoard = boardRef.current;
        if (focusedSwimlaneIdRef.current !== null) exitFocusRef.current();
        const collapsing = allExpandedRef.current;
        announceBulk(boardStateMessage(collapsing, latestBoard.swimlanes.length, latestBoard.columns.length));
        if (collapsing) {
          collapseAllColumns(latestBoard.columns.map((c) => c.id));
          collapseAllSwimlanes(latestBoard.swimlanes.map((s) => s.id));
        } else {
          expandAllColumns();
          expandAllSwimlanes();
        }
        return;
      } else if (e.key === "y") {
        // `y` toggles the Archived tab of the Activity drawer. Avoids `a` because that's
        // reserved for the Analytics view tab above.
        e.preventDefault();
        setShowArchived((v) => !v);
        return;
      } else if (e.key === "j" || e.key === "k") {
        // #2928 — next / previous lane, in the drawn order. Does nothing where Go to lane is not offered.
        if (!laneStepRef.current) return;
        e.preventDefault();
        laneStepRef.current(e.key === "j" ? 1 : -1);
        return;
      }
      if (e.key === "f") {
        // #3537: only where a filter bar is drawn. Elsewhere it would be found open on return to the Board tab.
        if (viewRef.current !== "board" && viewRef.current !== "lens") return;
        e.preventDefault();
        // The lens has its own filter row on the shared Row 2; `f` must toggle
        // whichever one is actually on screen. Without this the shortcut
        // silently toggled the hidden board row while the lens was showing.
        // Closing with focus inside the row would drop it to <body>; hand it to the
        // toolbar Filters trigger, matching the row's own hide button (#2459). The saved-filter
        // tab pills sit outside role="search" but unmount with the row, so they carry data-filter-row.
        const focusInRow = !!document.activeElement?.closest('[role="search"], [data-filter-row]');
        if (viewRef.current === "lens") {
          setLensShowFilters((v) => !v);
          if (focusInRow) focusFiltersTrigger();
          return;
        }
        setShowFilters((v) => {
          if (!v) {
            // Opening: focus first interactive element in the filter bar
            setTimeout(() => filterBarFirstRef.current?.focus(), 0);
          } else if (focusInRow) {
            focusFiltersTrigger();
          }
          return !v;
        });
      } else if (e.key === "c") {
        e.preventDefault();
        const id = lastHoveredSwimlaneId.current;
        // The same toggle as the lane's collapse button, so a lane a column filter holds open closes too.
        if (id !== null) toggleShownSwimlaneRef.current(id);
      } else if (e.key === "/") {
        // The Lens filter row has no search box.
        if (viewRef.current !== "board") return;
        e.preventDefault();
        setShowFilters(true);
        setTimeout(() => searchRef.current?.focus(), 0);
      } else if (e.key === ".") {
        // Bare `.` — open the overflow menu. Guarded by the input-tag check
        // above so a period typed into a text field does not fire. 
        e.preventDefault();
        // #3122: Board actions ⋮ lives in the board header row (or, with no page header, at the end of the toolbar
        // row), neither of which the #2927 scroll rule collapses, so it opens at once in every state.
        setOverflowOpen((v) => !v);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
    // The view-switch keys and `e`'s focus exit write the URL, so they go through
    // setViewRef / exitFocusRef: react-router's setSearchParams is recreated on every
    // URL change and rebuilds from the params of the render that created it, so a copy
    // captured at registration would resurrect old URL state. The collapse, archived and
    // card-layout handlers consume stable setState setters or board-pref functions, and
    // board + focus state is read through refs, so the listener never needs to
    // re-subscribe when those inputs change. We pin only the deps that actually change
    // the handler's decision surface.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see comment above; only the decision-surface deps are pinned
  }, [toggleCollapsedSwimlane, canExport, isAdmin, announceBulk]);

  useEffect(() => {
    const open = (e: Event) => {
      setActivityCard((e as CustomEvent<CardActivityRequest>).detail);
      // #2927: the tabs row comes back with the drawer, as for Ctrl/Cmd+\.
      expandChromeRef.current();
      setDrawerOpen(true);
      setDrawerView("recent");
    };
    window.addEventListener(CARD_ACTIVITY_EVENT, open);
    return () => window.removeEventListener(CARD_ACTIVITY_EVENT, open);
  }, [setDrawerOpen]);

  // `?`, the account menu and the palette all go through the shell's one
  // shortcuts-help handler (#2473, ShortcutsHelpHost). On a board it asks here
  // first with a cancelable event; claiming it shows the board's full list,
  // so the shell's off-board help never opens on top of it.
  useEffect(() => {
    const open = (e: Event) => {
      e.preventDefault();
      setShowShortcuts(true);
    };
    window.addEventListener(SHOW_BOARD_SHORTCUTS_EVENT, open);
    return () => window.removeEventListener(SHOW_BOARD_SHORTCUTS_EVENT, open);
  }, []);

  // Replay the onboarding tour — best-effort reset on the server, then flip
  // the local user's has_completed_tour flag so the tour re-arms. Shared by
  // the Shortcuts overlay "Restart tour" button (the overflow menu no longer
  // carries a replay item); Settings has its own reset path.
  // A restart asked for by hand starts at once, even over an open card: only the first-visit tour waits (#3676).
  const [tourReplayed, setTourReplayed] = useState(false);
  const replayTour = useCallback(async () => {
    if (!currentUser) return;
    try {
      await resetTour();
    } catch {
      // Best-effort — proceed even if the API call fails so the tour restarts locally.
    }
    setTourReplayed(true);
    if (onUserUpdated) {
      onUserUpdated({ ...currentUser, has_completed_tour: false });
    }
  }, [currentUser, onUserUpdated]);

  // Board-scoped palette actions are dispatched by GlobalCommandPalette as
  // window events so the palette owner does not need to reach into BoardView
  // internals. Each handler corresponds to an action surfaced in the palette
  // result list. (#869)
  useEffect(() => {
    const openCard = (ev: Event) => {
      const detail = (ev as CustomEvent<{ cardId: number; via?: "previous" | "next" }>).detail;
      if (!detail) return;
      const card = boardRef.current?.cards.find((c) => c.id === detail.cardId);
      // #3128: Previous / Next, Alt+arrows, the command palette and a relation link all swap the open
      // card here; a changed description asks first and Discard replays this event.
      if (card && card.id !== selectedCardIdRef.current && cardDraftBlocks(() => openCard(ev))) return;
      if (card) {
        // Previous / Next (#2905): the remounted sheet restores focus to the button that stepped.
        setSheetStep(detail.via === "previous" || detail.via === "next" ? { cardId: card.id, via: detail.via } : null);
        clearSelection();
        setSelectedCard(card);
        setHistorySheet(viewRef.current === "history");
        // The lens branch renders no CardDetail; a native card must open on the board.
        if (viewRef.current === "lens") setViewRef.current("board");
      }
    };
    const filterMyCards = () => {
      // #3543: elsewhere the filter would be invisible, and the bar found open on return to the Board tab.
      if (!currentUser || !filterPanelDrawnRef.current) return;
      setFiltersRef.current({ ...effectiveFiltersRef.current, assigneeIds: [currentUser.id] });
      setShowFilters(true);
    };
    // #3128: Full history unmounts the open card sheet, so a held description asks first.
    const showHistory = () => {
      if (selectedCardIdRef.current != null && cardDraftBlocks(() => setViewRef.current("history"))) return;
      setViewRef.current("history");
    };
    // #3202: the palette reads the real role from context; a preview stays read-only.
    const openSettings = () => { if (!previewingRef.current) setShowSettings(true); };
    window.addEventListener("visiban:open-card", openCard);
    window.addEventListener("visiban:filter-my-cards", filterMyCards);
    window.addEventListener("visiban:show-history", showHistory);
    window.addEventListener("visiban:open-settings", openSettings);
    return () => {
      window.removeEventListener("visiban:open-card", openCard);
      window.removeEventListener("visiban:filter-my-cards", filterMyCards);
      window.removeEventListener("visiban:show-history", showHistory);
      window.removeEventListener("visiban:open-settings", openSettings);
    };
    // `openCard`, `showHistory` and `filterMyCards` write the URL through setViewRef / setFiltersRef: a
    // `setView` or `setFilters` captured at registration holds a stale `setSearchParams` that rebuilds the
    // URL from old params. setSelectedCard/setShowFilters/setShowSettings are stable useState setters. boardRef tracks the latest board state so card
    // resolution works without re-registering on every cards-array change.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see comment above; setViewRef/setFiltersRef/etc. are stable or ref-backed
  }, [currentUser?.id, clearSelection]);

  useEscapeStack(() => {
    if (view === "analytics" || view === "history" || view === "summary") { setView("board"); return; }
    return false;
  }, 15);

  // A card, column or lane drag in progress owns Escape. dnd-kit's mouse and touch sensors cancel
  // the drag from their own window keydown listener, which the escape stack never sees, so without
  // this entry the same press fell through to the page-level handler (0) and navigated back,
  // leaving the board mid-drag. Above the lane pick-up (22) and every board layer below it, so one
  // Escape cancels the drag and nothing else.
  useEscapeStack(() => {
    if (activeCard === null && activeColumn === null && activeSwimlane === null) return false;
  }, BOARD_DRAG_ESCAPE_PRIORITY);

  // Priority 12 — above selection-clear (10), below view-toggle (15).
  useEscapeStack(() => {
    // Relations view draws no lanes and no Focus banner (#1387), so there is nothing on screen to leave.
    if (focusedSwimlaneId === null || relationsModeRef.current) return false;
    exitFocus();
  }, 12);

  useEscapeStack(() => {
    if (selectedCardIds.size === 0) return false;
    clearSelection();
  }, 10);

  // Prune selection when cards are removed (e.g. by another user via WebSocket)
  useEffect(() => {
    const cardIds = new Set(board.cards.map((c) => c.id));
    setSelectedCardIds((prev) => {
      const pruned = new Set([...prev].filter((id) => cardIds.has(id)));
      return pruned.size === prev.size ? prev : pruned;
    });
  }, [board.cards]);

  // Seed collapsed swimlane state from server defaults on first board load.
  // Only applies when localStorage has no stored preference for this board
  // (collapsedSwimlaneIds.size === 0) and the server has at least one swimlane
  // marked is_collapsed=true. Runs only when board.id changes to avoid
  // infinite loops — toggleCollapsedSwimlane writes to localStorage, which
  // triggers viewPrefs to update, but this effect is gated on board.id alone.
  useEffect(() => {
    if (collapsedSwimlaneIds.size > 0) return;
    const defaultCollapsed = board.swimlanes.filter((s) => s.is_collapsed).map((s) => s.id);
    if (defaultCollapsed.length > 0) {
      defaultCollapsed.forEach((id) => toggleCollapsedSwimlane(id));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately gated on board.id alone, see comment above (avoids the toggleCollapsedSwimlane <-> viewPrefs write loop)
  }, [board.id]);

  // Server-side text search — debounced 300ms, aborts stale requests.
  // searchMatchIds is null when query is empty or on error (silent fallback → show all cards).
  const { searchMatchIds, isSearching, truncation: searchTruncation, settledQuery: searchSettledQuery, pending: searchPending } = useCardSearch(board.id, filters.search);

  // Search is handled server-side (useCardSearch → GET /api/boards/{id}/cards/?search=)
  // because it uses trigram indexes (migration 0030) for efficient title+description matching.
  // Assignee/label/priority/due-date filters run client-side against board.cards since all
  // cards are already loaded via the /full/ endpoint. The two results are intersected here.
  // Note: server search matches title+description only; client-side filterCards additionally
  // matches assignee name and label name — this is intentional (client has richer context).
  // Use the user's stored timezone so that "Today" / "Overdue" boundaries are computed
  // at midnight in their local time, not the browser's locale. Read on every render and
  // passed into the memo below as a dependency rather than called inside it: it is a
  // clock read, and caching it would freeze the day boundary for a session left open
  // across local midnight with a due-date filter active.
  const todayStr = todayInTimezone(userTimezone);

  // Memoized (#1147): this used to be a bare IIFE that allocated a fresh Set on every
  // render whenever a filter was active, which silently defeated any downstream useMemo
  // keyed on it — including the grid overlay's per-cell map.
  // A label, custom-field (#1928) or sub-column (#2367) filter naming one that no longer exists on the board (deleted
  // here or by another session; saved/persisted/URL filters can carry one)
  // would match no card and show no chip to dismiss (#1888). Ignore such ids
  // as a derived value only; they are never written back to the URL or
  // persisted state (BoardView stays mounted across a board switch with the
  // previous board's filters, so a write-back would copy them to the new board).
  const boardLabels = board.labels;
  const boardCustomFieldDefs = board.custom_field_definitions;
  // #2367 — a sub-column filter naming a removed sub-column is pruned like a deleted label.
  const boardColumns = board.columns;
  // #2205 — the swimlane fields this viewer may rule on; a lane rule on any
  // other field (deleted, or admin-only for a non-admin) is pruned the same way.
  const swimlaneFieldDefs = board.swimlane_custom_field_definitions;
  // #3133 — the board's lanes too: they are the Lane built-in's choices, so a Lane rule is never pruned here.
  const laneFields = useMemo(() => laneFilterFields(swimlaneFieldDefs ?? [], isAdmin, board.swimlanes), [swimlaneFieldDefs, isAdmin, board.swimlanes]);
  const pruneFilters = useCallback((raw: typeof filters) => {
    const pruned = pruneStaleFilters(raw, {
      labels: boardLabels,
      custom_field_definitions: boardCustomFieldDefs,
      columns: boardColumns,
    });
    const laneFilter = pruneLaneFilter(pruned.laneFilter, laneFields);
    // #3203 — Needs reassignment (-2) is a board-admin value. A link or saved filter that carries it
    // to anyone else shows no chip, row or count (the URL keeps it). An admin whose first read has not
    // returned yet keeps the chip while filterCards ignores the value, as before.
    const assigneeIds = isAdmin ? pruned.assigneeIds : withoutNeedsReassignment(pruned.assigneeIds);
    if (laneFilter === pruned.laneFilter && assigneeIds === pruned.assigneeIds) return pruned;
    const next = { ...pruned, laneFilter, assigneeIds };
    if (!laneFilter) delete next.laneFilter;
    return next;
  }, [boardLabels, boardCustomFieldDefs, boardColumns, laneFields, isAdmin]);
  const effectiveFilters = useMemo(() => pruneFilters(filters), [pruneFilters, filters]);
  // #2706 — a saved filter is compared after the same pruning the live filters get.
  const savedAsFilters = useCallback((saved: SavedFilter) => pruneFilters(hydrateFilter(saved)), [pruneFilters, hydrateFilter]);
  // #3199 — store the Filters panel's Advanced open state on the account. Not in the demo: PATCH /auth/me/ is
  // outside DEMO_ALLOWED_WRITES there, so the panel keeps the state locally.
  const storeAdvancedOpen = useCallback((open: boolean) => {
    if (!currentUser) return;
    updateQuietDefaultsPrefs({ advanced_filters_open: open })
      .then((u) => onUserUpdated?.({ ...currentUser, advanced_filters_open: u.advanced_filters_open ?? open }))
      .catch(() => { /* best effort: the panel keeps the state for this session */ });
  }, [currentUser, onUserUpdated]);
  // #3212, #3204 — while the account has not chosen (null), the panel shows Advanced closed and writes only a change
  // from that. A choice that lands on closed (collapsing an auto-opened Advanced) is written here instead, so the
  // account records it and the seed below never overrides it, on this browser or any other.
  const recordAdvancedChoice = useCallback((open: boolean) => {
    if (!open && currentUser?.advanced_filters_open === null) storeAdvancedOpen(false);
  }, [currentUser, storeAdvancedOpen]);
  // #3199, #3204 seeding: while the account has not chosen (null), open Advanced if a board's saved filters or this
  // browser's Recent rows use a field that moved behind Advanced. Recents never reach the server, so this is decided
  // here; the account's null is what makes it run once per account rather than once per browser: the write (or any
  // toggle) stores true or false, and a stored value is never re-seeded. A negative result writes nothing (#3212):
  // saved filters are fetched per board, so the first board's answer is not the account's. `undefined` is a server
  // older than 1.3, which has nothing to store.
  const seedingUserId = currentUser && !demoMode && currentUser.advanced_filters_open === null ? currentUser.id : null;
  const seedInFlight = useRef(false);
  const seededUserId = useRef<number | null>(null);
  useEffect(() => {
    // `loaded`, not `!loading`: the hook starts with loading=false, so the first commit would otherwise decide from recents alone.
    if (seedingUserId === null || !savedFiltersLoaded || seedInFlight.current || seededUserId.current === seedingUserId) return;
    if (!shouldSeedAdvancedOpen(seedingUserId, savedFilters.map((sf) => hydrateFilter(sf)))) return;
    // A failed PATCH leaves the account null, so it is retried on the next visit. The in-flight ref keeps StrictMode's
    // double effect from sending it twice; the seeded ref keeps a parent that never updates the user from re-sending.
    seedInFlight.current = true;
    const userId = seedingUserId;
    updateQuietDefaultsPrefs({ advanced_filters_open: true })
      .then((u) => { seededUserId.current = userId; if (currentUser) onUserUpdated?.({ ...currentUser, advanced_filters_open: u.advanced_filters_open ?? true }); })
      .catch(() => { /* retried next visit */ })
      .finally(() => { seedInFlight.current = false; });
  }, [seedingUserId, savedFiltersLoaded, savedFilters, hydrateFilter, currentUser, onUserUpdated]);
  const { activeFilterId, appliedId: appliedFilterId, setAppliedId: setAppliedFilterId, display: appliedFilter } =
    useAppliedSavedFilter(effectiveFilters, savedFilters, savedAsFilters);

  // #2205 / #2251 — lanes the lane rules reject. The rules decide WHICH lanes show; focus
  // mode decides which one is expanded. The focused lane always shows, even when it fails
  // the rules, so it is dropped from the hidden set (and from the "N lanes hidden" count).
  const laneRuleRejectedIds = useMemo(
    () => laneIdsHiddenByFilter(board.swimlanes, effectiveFilters.laneFilter, laneFields, people),
    [board.swimlanes, effectiveFilters.laneFilter, laneFields, people],
  );
  const focusedLaneFailsRules = focusedSwimlaneId !== null && laneRuleRejectedIds.has(focusedSwimlaneId);
  const laneFilterHiddenIds = useMemo(() => {
    if (!focusedLaneFailsRules) return laneRuleRejectedIds;
    const next = new Set(laneRuleRejectedIds);
    next.delete(focusedSwimlaneId as number);
    return next;
  }, [laneRuleRejectedIds, focusedLaneFailsRules, focusedSwimlaneId]);
  // #2337 — rules the stored filter carries on fields this viewer cannot use;
  // effectiveFilters drops them, and the lane filter popover says so.
  const ignoredLaneRuleCount = useMemo(
    () => countUnusableLaneRules(filters.laneFilter, swimlaneFieldDefs ?? [], isAdmin),
    [filters.laneFilter, swimlaneFieldDefs, isAdmin],
  );
  const laneFilterKey = useMemo(() => serializeLaneFilterParam(effectiveFilters.laneFilter) ?? "", [effectiveFilters.laneFilter]);
  const lanesTriggerRef = useRef<HTMLButtonElement>(null);
  const { notice: laneNotice, dismiss: dismissLaneNotice, markLocalEdit: markLaneLocalEdit } = useLaneFilterNotice({
    swimlanes: board.swimlanes,
    hiddenIds: laneFilterHiddenIds,
    filterKey: laneFilterKey,
    focusedSwimlaneId,
    // The peeked card counts too: focus sits in the sheet while it is open, so its lane would otherwise hide silently.
    openCardSwimlaneId: liveSelectedCard?.swimlane ?? peekCard?.swimlane ?? null,
  });
  // A lane edited from this client (row rename, field values) is "mine" for the notice.
  const handleLocalSwimlaneUpdated = useCallback((s: Swimlane) => {
    markLaneLocalEdit(s.id);
    onSwimlaneUpdated(s);
    noteOwnWrite(`swimlane:${s.id}`);
  }, [markLaneLocalEdit, onSwimlaneUpdated, noteOwnWrite]);
  // #2660 — a swimlane field row in the Filter panel opens the Lanes popover on that field's rule.
  const [lanePreselect, setLanePreselect] = useState<LaneFieldKey | null>(null);
  const openLaneFilters = useCallback((fieldId?: LaneFieldKey) => {
    setLanePreselect(typeof fieldId === "number" || typeof fieldId === "string" ? fieldId : null);
    setShowFilters(true);
    setTimeout(() => {
      // The request is cleared by the popover's onPreselectConsumed once it has opened. It must not be
      // cleared here: that update would batch with the click's open and the popover would mount without
      // it. Only a missing trigger (nothing will consume it) clears it now.
      if (lanesTriggerRef.current) lanesTriggerRef.current.click();
      else setLanePreselect(null);
    }, 0);
  }, []);

  effectiveFiltersRef.current = effectiveFilters;

  // Show chips (#2272): a quick view in the URL (`?show=`), deliberately not in
  // the persisted or saved filter state. It narrows the Filter panel's result
  // further, so both apply; column and lane counts keep reading the whole board.
  // `?show=children` is the old spelling of Children mode (#2370, #3609), not a chip: parseShowChips
  // reads it as no chip, and the chip setter never clears it.
  // Several chips can be on (#2934): `?show=overdue,stale`; a single value still reads.
  const showParamRaw = searchParams.get("show");
  const showChips = useMemo(() => parseShowChips(showParamRaw), [showParamRaw]);
  // #3123 — the one toolbar row: the chips sit in line at every desktop width and give way on measured overflow
  // (useToolbarGiveWay), never at a breakpoint. The lane-order status host is a line under the toolbar that
  // LaneOrderControl portals into only when it has something to say.
  // #2927, #3123 — the tabs fold into `● Board ▾` while the user scrolls deep into the board (useBoardChromeCollapse).
  // A drag (mouse or keyboard: dnd-kit sets the active item for both) freezes it; open menus and dialogs, Move to
  // among them, are found by the hook's DOM probe. Only the Board tab on a desktop can collapse, and a degraded
  // connection or the Activity drawer keeps the row shown.
  const [chromeEl, setChromeEl] = useState<HTMLDivElement | null>(null);
  const [boardMenuOpen, setBoardMenuOpen] = useState(false);
  const toolbarNavRef = useRef<HTMLElement>(null);
  const [liveRegionHost, setLiveRegionHost] = useState<HTMLDivElement | null>(null);
  // Board ▾ only ever shows a connected, fresh socket: anything else (or stale) keeps the row, and its status, shown.
  const isStale = useIsBoardSocketStale(board.id, socketStatus);
  const chromeCollapse = useBoardChromeCollapse({
    scrollEl,
    chromeEl,
    frozen: activeCard !== null || activeColumn !== null || activeSwimlane !== null,
    forceExpanded: isPhone || view !== "board" || movesPaused || drawerOpen || socketStatus !== "connected" || isStale,
    resetKey: `${board.id}:${view}`,
  });
  const chromeCollapsed = chromeCollapse.collapsed;
  // Board ▾ unmounts as the row comes back. When focus was on its trigger or in its open menu, whatever brought the
  // row back (a tab pick, Show board tabs, a wheel back to the top, a dropped connection forcing it open), it goes
  // to the current tab instead of falling to <body> (BoardChromeMenu's onUnmountWithFocus). Focus elsewhere is left
  // alone. A frame later, once the row is no longer inert; focus inside the row then holds it open (the hook's
  // focus freeze).
  const focusCurrentTabSoon = () => {
    window.requestAnimationFrame(() => {
      // #3123: through the nav, not chromeEl: with the tabs inline in the toolbar row, Board ▾ takes their place, so
      // the tabs' box this closure saw may not be the one that just mounted.
      toolbarNavRef.current?.querySelector<HTMLElement>('[data-testid="board-toolbar"] [aria-current="page"]')?.focus({ preventScroll: true });
    });
  };
  const focusCurrentTabSoonRef = useRef(focusCurrentTabSoon);
  focusCurrentTabSoonRef.current = focusCurrentTabSoon;
  /** #1358 — the strip unmounts with the Board tab, so focus goes to the Analytics tab. Stable: the strip is memoized. */
  const openAnalyticsFromStrip = useCallback(() => { setViewRef.current("analytics"); focusCurrentTabSoonRef.current(); }, []);
  // The menu never outlives the collapsed state it belongs to.
  useEffect(() => { if (!chromeCollapsed) setBoardMenuOpen(false); }, [chromeCollapsed]);
  const expandChromeRef = useRef(chromeCollapse.expand);
  expandChromeRef.current = chromeCollapse.expand;
  // #3122: on a desktop board page, Live, Activity and Board actions ⋮ are portaled into the board header row,
  // which never collapses; on a phone (and with no page header) they stay in the toolbar row.
  const boardHeaderSlot = useContext(BoardHeaderSlotContext);
  const phoneHeaderSlots = useContext(BoardHeaderPhoneSlotsContext);
  // #3126: on phones too, split across the two-line header's slots (BoardHeaderPhoneSlotsContext).
  const actionsInHeader = boardHeaderSlot !== null;
  // #3123: the desktop toolbar row, measured for the give-way order (useToolbarGiveWay).
  const [controlsRowEl, setControlsRowEl] = useState<HTMLDivElement | null>(null);
  const [laneStatusHost, setLaneStatusHost] = useState<HTMLDivElement | null>(null);
  const setShowChips = useCallback((next: readonly ShowChipFilter[]) => {
    setSearchParams((prev) => writeShowChips(prev, next), { replace: true });
  }, [setSearchParams]);
  // #3056: "Show stale cards" turns the Stale chip on beside whichever Show chips are already on (several can be).
  const showStaleChip = useCallback(() => {
    setShowChips(showChips.includes("stale") ? showChips : [...showChips, "stale"]);
  }, [showChips, setShowChips]);
  // #3174: the column header's stale count shows that column's stale cards at once, a quick filter with its
  // own chip (ColumnFilterChip), cleared by Escape or the chip's x. Not in the URL: a glance, not a view.
  // #3652: the unmet-entry marker is the same kind of filter; only one of the two is on at a time.
  const [columnFilter, setColumnFilter] = useState<ColumnQuickFilter | null>(null);
  // Set when a column filter is turned on: its first match is revealed once the filtered board has rendered.
  const revealPending = useRef(false);
  const [reveal, setReveal] = useState<{ cardId: number } | null>(null);
  // #3652: lanes Focus keeps closed that the filter had opened and the viewer closed again.
  const [filterClosedLaneIds, setFilterClosedLaneIds] = useState<ReadonlySet<number>>(NO_LANE_IDS);
  const showColumnFilter = useCallback((columnId: number, kind: ColumnFilterKind) => {
    revealPending.current = true;
    setFilterClosedLaneIds(NO_LANE_IDS);
    // The unmet marker is a toggle (#3652); the stale count only turns its filter on.
    setColumnFilter((prev) => (kind === "entry" && prev?.kind === "entry" && prev.columnId === columnId ? null : { columnId, kind }));
  }, []);
  const showColumnStale = useCallback((columnId: number) => showColumnFilter(columnId, "stale"), [showColumnFilter]);
  const showColumnUnmet = useCallback((columnId: number) => showColumnFilter(columnId, "entry"), [showColumnFilter]);
  const clearColumnFilter = useCallback(() => setColumnFilter(null), []);

  // Children mode (#2370): `?layout=children&lane=<lane id>` (#3609; `?show=children` still reads), remembered per board. Only where cards can have
  // children; BoardView never renders on a public share link, so a shared board has no Show as.
  const childrenModeAvailable = board.cards_can_have_children === true;
  const childrenInUrl = isChildrenParams(searchParams);
  const urlNamesView = searchParams.get("show") !== null || searchParams.get("layout") !== null;
  // The remembered mode is restored by the effect below; until it lands, this render is already Children mode, so
  // the Cards-mode lane counts never read once for nothing (#2370 fix A12).
  // Picking Cards clears the stored mode, so this is true only until the restore below lands.
  const restoringChildren = useMemo(
    () => childrenModeAvailable && !urlNamesView && loadShowMode(board.id) === "children",
    [childrenModeAvailable, urlNamesView, board.id],
  );
  const childrenMode = childrenModeAvailable && (childrenInUrl || restoringChildren);
  childrenModeRef.current = childrenMode;
  // Opening Children mode inside a counts window gets no frame for it (#2849), so one recheck follows the load.
  useEffect(() => {
    if (childrenMode && view === "board") scheduleChildrenRecheck(CHILDREN_RECHECK_WINDOW_S);
  }, [board.id, childrenMode, view, scheduleChildrenRecheck]);
  // Matrix layout (#1924): `?layout=matrix`, remembered per board like Children mode. Offered only when the board has a
  // dimension field, for every role and width (#3285): a board with none has nothing to show in it, and an admin
  // finds the setup under Board settings > Card fields. A remembered or URL Matrix choice on such a board falls back
  // to Cards without erasing the stored value.
  const matrixAvailable = board.custom_field_definitions.some((d) => isDimensionField(d));
  const matrixMode = matrixAvailable && !childrenMode && searchParams.get("layout") === "matrix";
  matrixModeRef.current = matrixMode;
  // Relations view (#1387): `?layout=relations`, remembered per board. Offered while a card is blocked by another, so
  // boards without relations get no extra view; `/full/` does not say which cards only relate, so those open it from a card (#3551).
  // Once open it stays offered, even when its last relation goes. A board with the Relations card section off has none.
  const cardSections = useResolvedCardSections(board.card_sections);
  const relationsEnabled = cardSections.relations;
  const relationsMode = relationsEnabled && !childrenMode && !matrixMode && searchParams.get("layout") === "relations";
  relationsModeRef.current = relationsMode;
  const relationsAvailable = relationsMode || (relationsEnabled && board.cards.some((c) => c.blocker_count > 0));
  const boardLayouts: BoardShowMode[] = [
    "cards", ...(childrenModeAvailable ? ["children" as const] : []), ...(matrixAvailable ? ["matrix" as const] : []),
    ...(relationsAvailable ? ["relations" as const] : []),
  ];
  const currentLayout: BoardShowMode = childrenMode ? "children" : matrixMode ? "matrix" : relationsMode ? "relations" : "cards";
  // Children and Relations view draw no lanes, so the lane controls are absent there. Children view applies no filters
  // either, so the filter controls are absent there too; Relations view applies them (#3550).
  const ownView = childrenMode || relationsMode;
  // The Filter panel rows the matrix endpoint can apply server-side (#1924, #2746): search, assignee, label,
  // priority and each dimension's Resolution, Unassigned and Stale. The rest has no matrix query param and is named in the note.
  // #3075 — the lane filter reaches the matrix as the lanes it keeps (the endpoint's `lane`), the same set
  // the grid shows. Past the endpoint's 100-id cap it stays in the matrix's "Not applied" note instead.
  // It reads effectiveFilters, like the grid: a rule on a field this viewer cannot use filters nothing.
  const matrixLaneIds = useMemo(() => {
    if (!isLaneFilterActive(effectiveFilters.laneFilter)) return null;
    const kept = board.swimlanes.filter((l) => !laneFilterHiddenIds.has(l.id)).map((l) => l.id);
    return kept.length <= MATRIX_MAX_LANE_IDS ? kept : null;
  }, [effectiveFilters.laneFilter, board.swimlanes, laneFilterHiddenIds]);
  const matrixFilters = useMemo(
    () => ({
      // #3203: the matrix endpoint does not know the Needs reassignment value (-2).
      search: effectiveFilters.search, assigneeIds: withoutNeedsReassignment(effectiveFilters.assigneeIds), labelIds: effectiveFilters.labelIds, priorities: effectiveFilters.priorities as string[],
      dimension: matrixDimensionFilters(effectiveFilters.customFields, board.custom_field_definitions),
      // #3075 — the rest of the Filter panel the matrix endpoint applies.
      labelJoin: effectiveFilters.labelJoin, dueDate: effectiveFilters.dueDate, dueRange: effectiveFilters.dueRange, blockedOnly: effectiveFilters.blockedOnly,
      plannedFilter: effectiveFilters.plannedFilter, cardJoin: effectiveFilters.cardJoin, laneIds: matrixLaneIds,
    }),
    [effectiveFilters.search, effectiveFilters.assigneeIds, effectiveFilters.labelIds, effectiveFilters.priorities, effectiveFilters.customFields, board.custom_field_definitions,
      effectiveFilters.labelJoin, effectiveFilters.dueDate, effectiveFilters.dueRange, effectiveFilters.blockedOnly, effectiveFilters.plannedFilter, effectiveFilters.cardJoin, matrixLaneIds],
  );
  // A header count segment toggles that resolution on the shared Filter panel's dimension filter for the field (#2746),
  // so the chip, the panel row and a saved filter all see it.
  const toggleMatrixResolution = useCallback((fieldId: number, res: DimensionFilterResolution) => {
    setFilters(toggleDimensionResolution(filters, fieldId, res));
  }, [filters, setFilters]);
  const matrixLockedDims = useMemo(() => matrixLockedDimensionIds(filters.customFields, board.custom_field_definitions), [filters.customFields, board.custom_field_definitions]);
  // Focus (the band's Focus, the View menu's Show lanes) is the board's `?focus=` lane filter, honored by Children mode
  // too; it never touches the grid's collapse state. `?lane=` only picks the lane that opens expanded (#2370 fix A1).
  // Clearing it here ("All lanes", un-pressing Focus) needs no restore of its own: the `focusedSwimlaneId` effect
  // runs `exitFocus` on every focused-to-none change, which puts back the collapse state Cards-mode Focus saved.
  const setChildrenFocus = useCallback((laneId: number | null) => {
    setSearchParams((prev) => {
      if (laneId === null) prev.delete("focus");
      else { prev.set("focus", String(laneId)); prev.delete("lane"); }
      return prev;
    }, { replace: true });
  }, [setSearchParams]);
  // The Children lane action's lane: scrolled to, with focus on its collapse button (#2370 fix A2).
  const [childrenLaneFocus, setChildrenLaneFocus] = useState<number | null>(null);
  const clearChildrenLaneFocus = useCallback(() => setChildrenLaneFocus(null), []);
  // A `?lane=` that names no lane the viewer was served (deleted, another board's) is simply absent (#2370 item 1).
  const childrenLane = resolveLaneParam(searchParams.get("lane"), board.swimlanes.map((l) => l.id));
  // The Children lane action's counts (#2370 way in 1), read only in Cards mode on the Board tab.
  const childrenLaneRollups = useChildrenLaneRollups(board.id, childrenModeAvailable && !childrenMode && view === "board", null, childrenViewTick);
  const childrenLaneCounts = useChildrenLaneCountsFrom(childrenLaneRollups);
  // #3125: Children mode reports its own lane rollups (it reads no counts_only, #2370 fix A12). The hint keeps the
  // last lanes either source served for this board, so a mode switch never drops it for the frame in between.
  const [childrenModeLanes, setChildrenModeLanes] = useState<ChildrenViewLane[] | null>(null);
  const [hintLanes, setHintLanes] = useState<{ boardId: number; lanes: ChildrenViewLane[] } | null>(null);
  useEffect(() => {
    const fresh = childrenMode ? childrenModeLanes : childrenLaneRollups.length > 0 ? childrenLaneRollups : null;
    if (fresh) setHintLanes({ boardId: board.id, lanes: fresh });
  }, [board.id, childrenMode, childrenModeLanes, childrenLaneRollups]);
  const childBoards = childrenModeAvailable && hintLanes?.boardId === board.id ? childBoardHint(hintLanes.lanes) : null;
  // The lane action quoted under Show as: the first lane with a count, as its band shows it.
  const laneExampleCount = (hintLanes?.boardId === board.id ? hintLanes.lanes : []).find((l) => l.in_progress > 0)?.in_progress ?? null;
  const [childrenEditLaneId, setChildrenEditLaneId] = useState<number | null>(null);
  const [childrenTotal, setChildrenTotalState] = useState<number | null>(null);
  // "none blocked" / "3 blocked" / "All blocked" for tier 2's board-wide count (#2763).
  const [childrenBlocked, setChildrenBlocked] = useState<string | null>(null);
  const setChildrenTotal = useCallback((n: number | null, blocked?: string | null) => {
    setChildrenTotalState(n);
    setChildrenBlocked(blocked ?? null);
  }, []);
  const childrenEditLane = childrenMode && isAdmin ? board.swimlanes.find((l) => l.id === childrenEditLaneId) ?? null : null;
  const [childrenOptions, setChildrenOptionsState] = useState<ChildrenModeOptions>(() => loadChildrenOptions(board.id));
  const setChildrenOptions = useCallback((next: ChildrenModeOptions) => {
    setChildrenOptionsState(next);
    saveChildrenOptions(board.id, next);
  }, [board.id]);
  // Remembered Relations is restored only as the board opens: a card that gets blocked later must not switch the view.
  const relationsRestoreFor = useRef<number | null>(null);
  useEffect(() => {
    const opening = relationsRestoreFor.current !== board.id;
    relationsRestoreFor.current = board.id;
    if (searchParams.get("show") !== null || searchParams.get("layout") !== null) return;
    const remembered = loadShowMode(board.id);
    if (remembered === "children" && childrenModeAvailable) setSearchParams((prev) => writeChildrenParams(prev), { replace: true });
    else if (remembered === "matrix" && matrixAvailable) setSearchParams((prev) => { prev.set("layout", "matrix"); return prev; }, { replace: true });
    else if (remembered === "relations" && relationsAvailable && opening) setSearchParams((prev) => { prev.set("layout", "relations"); return prev; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restore the remembered mode once per board, not per URL change
  }, [board.id, childrenModeAvailable, matrixAvailable]);
  // #3495 — quick filters live in `?show=`, which Children and Matrix view clear, by Show as, M, a
  // lane action or a link. The set last seen is kept while another view is shown and written back on return; Cards
  // view with none forgets it. A page reload drops it (URL only).
  const cardsShown = currentLayout === "cards";
  const lastShowChips = useRef<{ boardId: number; chips: ShowChipFilter[] }>({ boardId: board.id, chips: NO_CHIPS });
  if (cardsShown || showChips.length > 0) lastShowChips.current = { boardId: board.id, chips: showChips };
  const heldChips = !cardsShown && lastShowChips.current.boardId === board.id ? lastShowChips.current.chips : NO_CHIPS;
  const setShowMode = useCallback((mode: BoardShowMode) => {
    saveShowMode(board.id, mode);
    setSearchParams((prev) => {
      if (mode === "children") writeChildrenParams(prev);
      else if (mode === "matrix" || mode === "relations") { prev.set("layout", mode); prev.delete("show"); prev.delete("lane"); }
      else {
        const chips = parseShowChips(prev.get("show"));
        prev.delete("show"); prev.delete("lane"); prev.delete("layout");
        writeShowChips(prev, chips.length > 0 ? chips : heldChips);
      }
      return prev;
    }, { replace: true });
  }, [board.id, setSearchParams, heldChips]);
  // The Children lane action: Children mode at that lane (`?layout=children&lane=<id>`), remembered like the switch.
  const openChildrenLane = useCallback((laneId: number) => {
    saveShowMode(board.id, "children");
    setChildrenLaneFocus(laneId);
    // The link opens that lane expanded with the others collapsed, every lane still drawn: Focus is cleared.
    setSearchParams((prev) => { writeChildrenParams(prev); prev.set("lane", String(laneId)); prev.delete("focus"); return prev; }, { replace: true });
  }, [board.id, setSearchParams]);
  // A card's "Show in Relations view" (#3551): that view with the card in focus, remembered like the switch. The request
  // is dropped on leaving the view or changing a filter, so coming back never pulls focus and no group stays for good.
  const [relationsFocus, setRelationsFocus] = useState<RelationsFocusRequest | null>(null);
  const relationsFocusSeq = useRef(0);
  const relationsShown = relationsMode && view === "board";
  const relationsFilterKey = JSON.stringify(effectiveFilters);
  useEffect(() => { if (!relationsShown) setRelationsFocus(null); }, [relationsShown]);
  useEffect(() => { setRelationsFocus(null); }, [relationsFilterKey]);
  // One update for the whole link: a second setSearchParams in the same tick starts from the old params and undoes the
  // first. Through a ref, because a held draft runs it renders later.
  const openRelationsAtRef = useRef<(cardId: number) => void>(() => {});
  openRelationsAtRef.current = (cardId) => {
    saveShowMode(board.id, "relations");
    setRelationsFocus({ cardId, nonce: ++relationsFocusSeq.current });
    setSearchParams((prev) => {
      prev.set("view", "board");
      prev.set("layout", "relations");
      prev.delete("show");
      prev.delete("lane");
      // As `setView` does on leaving Analytics or History, whose sheet has the link too.
      clearAnalyticsParams(prev);
      prev.delete(HISTORY_MODE_PARAM);
      return prev;
    }, { replace: true });
  };
  const showChipCountsValue = useMemo(
    () => showChipCounts(board.cards, board.columns),
    // todayStr: the clock read that moves the overdue boundary at local midnight.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- todayStr is a re-compute trigger, not an input
    [board.cards, board.columns, todayStr],
  );

  // The Filter panel and search result alone, before the Show chip narrows it.
  // `hiddenCount` and its "Clear" control belong to this set: a chip is cleared
  // from the quick filters or the count's Clear, not from the filter bar.
  // Unmet entry requirements per card (#2656), for its own column and lane:
  // the card face line, from the board payload with no request. Empty (and
  // nothing computed) on a board with no column mode set.
  // Each lane's cards, grouped once per card list (#2955): a per-render `board.cards.filter(...)`
  // hands every SwimlaneRow a new array, so its per-column grouping and every BoardCell's memo
  // would miss on each BoardView render, including each drag target change.
  // The previous arrays are kept for the lanes a card event did not touch (#3373).
  const prevByLane = useRef<ReturnType<typeof groupCardsByLane>>(undefined);
  const cardsByLane = useMemo(() => (prevByLane.current = groupCardsByLane(board.cards, prevByLane.current)), [board.cards]);
  const entryUnmetByCard = useStableMap(useMemo(() => {
    // perf-check: one shared empty map, so a board with no requirements hands
    // the cells and filters the same reference on every card change.
    if (!boardHasEntryRequirements(board.columns)) return NO_ENTRY_UNMET;
    const m = new Map<number, number>();
    const ctx = { customFieldDefinitions: board.custom_field_definitions, customFieldSets: board.custom_field_sets };
    for (const c of board.cards) {
      if (c.archived_at) continue;
      const n = cardEntryUnmetCount(c, board.columns, board.swimlanes, ctx);
      if (n > 0) m.set(c.id, n);
    }
    return m;
  }, [board.cards, board.columns, board.swimlanes, board.custom_field_definitions, board.custom_field_sets]));
  // The header's "N unmet" per column, counted once from the per-card map
  // (perf-check): the header's own fallback re-evaluates every card of its
  // column whenever its `cards` array changes, which is every board render.
  const entryUnmetByColumn = useMemo(() => {
    if (entryUnmetByCard.size === 0) return NO_ENTRY_UNMET;
    const m = new Map<number, number>();
    for (const c of board.cards) {
      if (entryUnmetByCard.has(c.id)) m.set(c.column, (m.get(c.column) ?? 0) + 1);
    }
    return m;
  }, [entryUnmetByCard, board.cards]);

  const panelFilteredCardIds: Set<number> | null = useMemo(() => {
    const filters = effectiveFilters;
    const clientFiltersActive = hasActiveClientFilters(filters);
    if (!clientFiltersActive && searchMatchIds === null) return null;
    // #1849 — the server search sees title and description only; custom-field value
    // matches are added client-side, from the cards already loaded.
    const cfCtx = { definitions: board.custom_field_definitions, userDateFormat, people };
    const searchIds = unionSearchIds(searchMatchIds, board.cards, filters.search, cfCtx);
    // Only server search is active — use its result directly as a Set.
    if (!clientFiltersActive && searchIds !== null) return searchIds;
    // filterCards handles the server search intersection via its searchResults param.
    return new Set(filterCards(board.cards, filters, searchIds ? [...searchIds] : null, todayStr, board.custom_field_definitions, new Set(board.columns.filter((c) => c.is_done).map((c) => c.id)), { columns: board.columns, swimlanes: board.swimlanes, definitions: board.custom_field_definitions }, { stalenessThresholdDays: board.staleness_threshold_days ?? 14, now: Date.now() }, entryUnmetByCard, cfCtx, needsReassignment, people));
  }, [effectiveFilters, searchMatchIds, userDateFormat, board.cards, board.columns, board.swimlanes, todayStr, board.custom_field_definitions, board.staleness_threshold_days, entryUnmetByCard, needsReassignment, people]);

  const chipFilteredCardIds: Set<number> | null = useMemo(() => {
    if (showChips.length === 0) return panelFilteredCardIds;
    const chipIds = showChipCardIds(board.cards, board.columns, showChips);
    if (panelFilteredCardIds === null) return chipIds;
    return new Set([...chipIds].filter((id) => panelFilteredCardIds.has(id)));
  }, [panelFilteredCardIds, board.cards, board.columns, showChips]);
  // #3174: the quick filter follows its column. Once the column is gone (deleted here or by someone else) the
  // chip and its Escape listener go with it, so the filter must too: it would otherwise hold the board on an
  // empty set with nothing left to clear it from. #3652: the unmet filter also goes once nothing is unmet.
  // `activeColumnFilter` drops it in the same render, and the effect forgets it.
  const filterColumn = columnFilter === null ? undefined : board.columns.find((c) => c.id === columnFilter.columnId);
  const columnFilterGone = columnFilter !== null && (!filterColumn || (columnFilter.kind === "entry" && !entryUnmetByColumn.get(columnFilter.columnId)));
  const heldColumnFilter = columnFilterGone ? null : columnFilter;
  // #3495: outside Cards view it is held, not applied, and returns with Cards.
  const activeColumnFilter = cardsShown ? heldColumnFilter : null;
  useEffect(() => {
    if (columnFilterGone) setColumnFilter(null);
  }, [columnFilterGone]);
  const staleFilterColumnName = heldColumnFilter?.kind === "stale" ? filterColumn?.name ?? null : null;
  const unmetFilterColumnName = heldColumnFilter?.kind === "entry" ? filterColumn?.name ?? null : null;
  // #3550 — the cards Relations view counts as matching: the Filter panel's result, less the lanes the lane rules hide. Uses the set without the focused-lane exception: Relations view does not show Focus.
  // Not `filteredCardIds`, which also holds the quick filters this view does not apply. Null with no filter on.
  const relationsMatchIds = useMemo(() => {
    if (!relationsMode || (panelFilteredCardIds === null && !isLaneFilterActive(effectiveFilters.laneFilter))) return null;
    return new Set(board.cards.filter((c) => (panelFilteredCardIds?.has(c.id) ?? true) && !laneRuleRejectedIds.has(c.swimlane)).map((c) => c.id));
  }, [relationsMode, panelFilteredCardIds, effectiveFilters.laneFilter, board.cards, laneRuleRejectedIds]);
  // #3495 — what Children, Matrix and Relations views leave out, for View > Show as and each view's own note.
  const viewFilterInput = {
    filters: effectiveFilters, defs: board.custom_field_definitions, laneFilterApplied: matrixLaneIds !== null,
    quickFilters: showChips.length > 0 ? showChips : heldChips, staleColumnName: staleFilterColumnName, unmetColumnName: unmetFilterColumnName,
  };
  const childrenIgnoredFilters = ignoredFilterNames("children", viewFilterInput);
  const matrixIgnoredFilters = ignoredFilterNames("matrix", viewFilterInput);
  const relationsIgnoredFilters = ignoredFilterNames("relations", viewFilterInput);
  const childrenNote = childrenIgnoredFilters.length > 0
    ? `Filters not applied in Children view: ${childrenIgnoredFilters.join(", ")}. They apply again in Cards view.`
    : null;
  // Read once on each entry into Children view; a view switch with M moves no focus, so this is the feedback.
  const { message: childrenAnnouncement, announce: announceChildren } = useLiveAnnouncer();
  const childrenAnnounced = useRef(false);
  const childrenShown = childrenMode && view === "board";
  useEffect(() => {
    if (!childrenShown) { childrenAnnounced.current = false; announceChildren(""); return; }
    if (childrenAnnounced.current || childrenNote === null) return;
    childrenAnnounced.current = true;
    announceChildren(childrenNote);
  }, [childrenShown, childrenNote, announceChildren]);
  // A column quick filter shows every stale (or unmet) card in it, the ones other filters hid included.
  const filteredCardIds: Set<number> | null = useStableSet(useMemo(() => {
    if (activeColumnFilter === null) return chipFilteredCardIds;
    const matches = (c: Card) => (activeColumnFilter.kind === "stale" ? c.is_stale : entryUnmetByCard.has(c.id));
    return new Set(board.cards.filter((c) => c.column === activeColumnFilter.columnId && !c.archived_at && matches(c)).map((c) => c.id));
  }, [chipFilteredCardIds, activeColumnFilter, board.cards, entryUnmetByCard]));
  // #3652: a column quick filter shows every match, so a lane holding one is drawn even when View or the lane
  // filter hides it, and open even when Focus closed it. Derived only: the saved choices return with the filter.
  const columnFilterLaneIds = useMemo(() => {
    if (activeColumnFilter === null || filteredCardIds === null) return NO_LANE_IDS;
    return new Set(board.cards.filter((c) => filteredCardIds.has(c.id)).map((c) => c.swimlane));
  }, [activeColumnFilter, filteredCardIds, board.cards]);
  const filterOpenedLaneIds = useMemo(() => {
    if (focusedSwimlaneId === null) return NO_LANE_IDS;
    return new Set([...columnFilterLaneIds].filter((id) => collapsedSwimlaneIds.has(id) && !filterClosedLaneIds.has(id)));
  }, [focusedSwimlaneId, columnFilterLaneIds, collapsedSwimlaneIds, filterClosedLaneIds]);
  const shownCollapsedSwimlaneIds = useMemo(
    () => (filterOpenedLaneIds.size === 0 ? collapsedSwimlaneIds : new Set([...collapsedSwimlaneIds].filter((id) => !filterOpenedLaneIds.has(id)))),
    [collapsedSwimlaneIds, filterOpenedLaneIds],
  );
  // A lane the filter holds open closes and reopens for this filter only, so Focus keeps its saved state.
  const toggleShownSwimlane = useCallback((id: number) => {
    if (filterOpenedLaneIds.has(id)) setFilterClosedLaneIds((prev) => new Set([...prev, id]));
    else if (focusedSwimlaneId !== null && filterClosedLaneIds.has(id) && columnFilterLaneIds.has(id)) {
      setFilterClosedLaneIds((prev) => new Set([...prev].filter((x) => x !== id)));
    } else toggleCollapsedSwimlane(id);
  }, [filterOpenedLaneIds, focusedSwimlaneId, filterClosedLaneIds, columnFilterLaneIds, toggleCollapsedSwimlane]);
  toggleShownSwimlaneRef.current = toggleShownSwimlane;
  // #3174: stale cards per column. "3 stale cards, 1 shown" counts what is on screen, so it reads the same set
  // the grid draws (`filteredCardIds`, the column quick filter included), not the Show chips' set before it.
  const staleCounts = useMemo(() => staleCountsByColumn(board.cards, board.columns, filteredCardIds), [board.cards, board.columns, filteredCardIds]);
  // #1851 — swimlane values on the bands, always from the server. "Shown" is every card left on
  // screen: the Filter panel, Show chips and search text all count (owner decision 3, 2026-11-27).
  const valuesFilterActive = filteredCardIds !== null;
  const liveCardIds = useMemo(() => board.cards.filter((c) => !c.archived_at).map((c) => c.id), [board.cards]);
  // Undefined: no filter. Null: the filtered read is impossible (too many cards shown and hidden), so
  // follow-the-filter values are left off rather than shown unfiltered under "of shown".
  const valuesFilter = useMemo(
    () => (filteredCardIds === null ? undefined : computedValueFilterParams(liveCardIds, filteredCardIds)),
    [filteredCardIds, liveCardIds],
  );
  const valuesFilterUnavailable = valuesFilter === null;
  // Card events carry no values: any change to what the numbers read re-reads them (coalesced in the hook).
  const valuesTrigger = useMemo(
    () => ({}),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the deps are the trigger: a new object whenever cards, lanes, columns, labels, fields, definitions or the socket change
    [board.cards, board.swimlanes, board.columns, board.labels, board.custom_field_definitions, computedValues.definitions, socketReconnectSeq],
  );
  // The filter itself (not the cards it matches) keys the results, so a card change under the same
  // filter keeps the numbers on screen while it re-reads. The search's matches arrive after its text,
  // so the key names the query they answer (`searchSettledQuery`), and while a search is pending
  // (typed, matches not back) the read is held: its ids are the previous query's, or none, so any
  // number read from them would sit beside an "of shown" (or no suffix) it does not match.
  const valuesFilterCriteria = useMemo(
    () => JSON.stringify([effectiveFilters, showChips, searchSettledQuery]),
    [effectiveFilters, showChips, searchSettledQuery],
  );
  // The band shows only swimlane values; Summary widgets (#2664) arrive on the same list and socket.
  const swimlaneValueDefinitions = useMemo(
    () => computedValues.definitions?.filter((d) => d.placement === "swimlane") ?? null,
    [computedValues.definitions],
  );
  // #2664 — the band's read is off while Summary is open (Summary shows no band), so Summary makes at
  // most two computed-value reads; switching back re-enables it, which reads once.
  const valueResults = useComputedValueResults(board.id, searchPending || view === "summary" ? null : swimlaneValueDefinitions, valuesFilter, valuesFilterCriteria, valuesTrigger);
  // #2664 — Summary widgets: read only while the Summary tab is open (the Board tab makes no request).
  const summaryValueDefinitions = useMemo(
    () => computedValues.definitions?.filter((d) => d.placement === "summary") ?? null,
    [computedValues.definitions],
  );
  const summaryResults = useComputedValueResults(
    board.id, view === "summary" && !searchPending ? summaryValueDefinitions : null,
    valuesFilter, valuesFilterCriteria, valuesTrigger, "summary",
  );
  refreshValuesRef.current = () => { valueResults.refresh(); summaryResults.refresh(); };
  const valuesFailed = computedValues.failed || valueResults.failed;
  const bandValueDefinitions = useMemo(() => {
    const defs = swimlaneValueDefinitions ?? [];
    return valuesFilterUnavailable ? defs.filter((d) => d.filter_mode === "whole_lane") : defs;
  }, [swimlaneValueDefinitions, valuesFilterUnavailable]);
  // A failed read shows no values and no dashes (a dash means "no numbers", not "unknown").
  const bandComputedValues: BandComputedValues | null = useMemo(
    () => (valuesFailed || bandValueDefinitions.length === 0 ? null : {
      definitions: bandValueDefinitions,
      results: valueResults.results,
      filterActive: valuesFilterActive,
      changed: valueResults.changed,
      fields: board.custom_field_definitions,
    }),
    [valuesFailed, bandValueDefinitions, valueResults.results, valueResults.changed, valuesFilterActive, board.custom_field_definitions],
  );
  const retryValues = computedValues.failed ? computedValues.reload : valueResults.retry;
  // The first filter of the session says once that values now count shown cards (role=status beside the Show chips).
  const followValuesShown = bandValueDefinitions.some((d) => d.filter_mode === "follow");
  const [valuesFilterNote, setValuesFilterNote] = useState(false);
  useEffect(() => {
    if (!valuesFilterActive) { setValuesFilterNote(false); return; }
    if (!followValuesShown || valuesFilterUnavailable) return;
    try {
      if (sessionStorage.getItem(VALUES_FILTER_NOTE_KEY)) return;
      sessionStorage.setItem(VALUES_FILTER_NOTE_KEY, "1");
    } catch {
      // sessionStorage unavailable: say it this once anyway
    }
    setValuesFilterNote(true);
  }, [valuesFilterActive, followValuesShown, valuesFilterUnavailable]);
  // One always-mounted live region (role="status") holds both notices, so their text is announced
  // when it appears. Retry stays (busy) until the read lands: it never unmounts under its own click.
  // On success focus moves to the board region ("Board"), not to <body>.
  const [valuesRetrying, setValuesRetrying] = useState(false);
  const valuesRetryRef = useRef<HTMLButtonElement>(null);
  // The definitions' reload clears `failed` only when its read starts, so a retry ends in failure
  // only once `failed` has been seen clear since the click.
  const valuesRetryClearedRef = useRef(false);
  const valuesLoaded = swimlaneValueDefinitions !== null && (swimlaneValueDefinitions.length === 0 || valueResults.results !== null);
  useEffect(() => {
    if (!valuesRetrying) return;
    if (valuesFailed) {
      if (valuesRetryClearedRef.current) setValuesRetrying(false);
      return;
    }
    valuesRetryClearedRef.current = true;
    if (!valuesLoaded) return;
    setValuesRetrying(false);
    if (document.activeElement === valuesRetryRef.current) scrollEl?.focus({ preventScroll: true });
  }, [valuesRetrying, valuesFailed, valuesLoaded, scrollEl]);
  const onRetryValues = () => {
    if (valuesRetrying) return;
    valuesRetryClearedRef.current = false;
    setValuesRetrying(true);
    retryValues();
  };
  const showValuesFailed = (valuesFailed || valuesRetrying) && (computedValues.failed || valuesRetrying || (swimlaneValueDefinitions?.length ?? 0) > 0);
  // #2664 — Summary widgets' Retry: busy until the read lands, like the band's.
  const summaryFailed = computedValues.failed || summaryResults.failed;
  const [summaryRetrying, setSummaryRetrying] = useState(false);
  const summaryRetryClearedRef = useRef(false);
  const summaryLoaded = summaryValueDefinitions !== null && (summaryValueDefinitions.length === 0 || summaryResults.results !== null);
  useEffect(() => {
    if (!summaryRetrying) return;
    if (summaryFailed) {
      if (summaryRetryClearedRef.current) setSummaryRetrying(false);
      return;
    }
    summaryRetryClearedRef.current = true;
    if (summaryLoaded) setSummaryRetrying(false);
  }, [summaryRetrying, summaryFailed, summaryLoaded]);
  // A removal line belongs to the Summary visit it happened in: leaving Summary forgets it, so the
  // next visit does not name it again.
  useEffect(() => { if (view !== "summary") setSummaryWidgetRemoved(null); }, [view]);
  const onRetrySummary = () => {
    if (summaryRetrying) return;
    summaryRetryClearedRef.current = false;
    setSummaryRetrying(true);
    if (computedValues.failed) computedValues.reload(); else summaryResults.retry();
  };
  const showValuesUnfiltered = !showValuesFailed && valuesFilterUnavailable && (swimlaneValueDefinitions ?? []).some((d) => d.filter_mode === "follow");
  // The notice is drawn at a different place on a phone, so crossing 600px swaps its Retry button. Read during
  // render, before the commit removes the focused one (#3590). No media query hides it, so nothing blurs it earlier.
  const valuesDrawnPhone = useRef(isPhone);
  const valuesLostFocus = useRef(false);
  if (valuesDrawnPhone.current !== isPhone) {
    valuesDrawnPhone.current = isPhone;
    valuesLostFocus.current = !!valuesRetryRef.current && document.activeElement === valuesRetryRef.current;
  }
  useEffect(() => {
    if (!valuesLostFocus.current) return;
    valuesLostFocus.current = false;
    valuesRetryRef.current?.focus({ preventScroll: true });
  }, [isPhone]);
  const valuesNoticeBox = "sticky left-4 mx-4 my-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-line bg-surface px-3 py-2 text-sm text-fg-secondary";
  const valuesNotice = (
    <div role="status" data-testid="swimlane-values-notice">
      {showValuesFailed ? (
        <div data-testid="swimlane-values-failed" className={valuesNoticeBox} style={isPhone ? undefined : { maxWidth: BAND_MAX_WIDTH }}>
          <span>Swimlane values didn't load. Cards and counts are up to date.</span>
          <button
            ref={valuesRetryRef}
            type="button"
            onClick={onRetryValues}
            aria-disabled={valuesRetrying || undefined}
            aria-busy={valuesRetrying || undefined}
            className="inline-flex items-center min-h-8 [@media(pointer:coarse)]:min-h-11 px-2 rounded text-sm font-semibold text-info-on-tint hover:underline aria-disabled:cursor-wait aria-disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            {valuesRetrying ? "Retrying\u2026" : "Retry"}
          </button>
        </div>
      ) : showValuesUnfiltered ? (
        <p data-testid="swimlane-values-unfiltered" className={valuesNoticeBox} style={isPhone ? undefined : { maxWidth: BAND_MAX_WIDTH }}>
          Swimlane values that follow the filter are not shown: this board has too many cards to count only the shown ones. Clear the filter to see them. Whole-lane values still show.
        </p>
      ) : null}
    </div>
  );

  // #2324 — filters or a Show chip match no card: every lane shrinks to its band
  // ("No matching cards") and a panel below the lanes offers Show all cards.
  // Never on an empty board ("No cards yet" owns that) or when the lane rules hide
  // every lane ("No lanes match" owns that), so the three notices exclude each other.
  // #2214 — "Hide lanes with no matching cards": while a card filter or chip is
  // active, a lane with no matching card is hidden instead of shown empty (or as a
  // "No matching cards" band; one predicate, so the two cannot disagree). Kept apart
  // from laneFilterHiddenIds, which counts lanes the lane RULES hide. The focused
  // lane always shows, as it does for the rules.
  const hideUnmatchedLanes = effectiveFilters.laneFilter?.hideUnmatched === true;
  const unmatchedLaneIds = useMemo(() => {
    if (!hideUnmatchedLanes || filteredCardIds === null) return null;
    const matched = new Set(board.cards.filter((c) => filteredCardIds.has(c.id)).map((c) => c.swimlane));
    return new Set(board.swimlanes.filter((s) => !matched.has(s.id) && s.id !== focusedSwimlaneId).map((s) => s.id));
  }, [hideUnmatchedLanes, filteredCardIds, board.cards, board.swimlanes, focusedSwimlaneId]);
  const renderHiddenSwimlaneIds = useMemo(() => {
    if (columnFilterLaneIds.size === 0 && laneFilterHiddenIds.size === 0 && !unmatchedLaneIds?.size) return hiddenSwimlaneIds;
    return new Set([...hiddenSwimlaneIds, ...laneFilterHiddenIds, ...(unmatchedLaneIds ?? [])].filter((id) => !columnFilterLaneIds.has(id)));
  }, [hiddenSwimlaneIds, laneFilterHiddenIds, unmatchedLaneIds, columnFilterLaneIds]);
  // #2926 — "Showing X of N": X is the cards drawn after the chip and the Filters (archived excluded,
  // like N; cards in lanes the lane rules or View hide are not drawn, so not counted; collapsed lanes still draw squares,
  // and a column hidden through View or collapsed still draws its count in each lane, so both are counted); null with no chip and no filter, when the count text reads the whole board instead.
  const drawnCardCount = useMemo(
    () => (filteredCardIds === null ? null : board.cards.reduce((n, c) => n + (!c.archived_at && !renderHiddenSwimlaneIds.has(c.swimlane) && filteredCardIds.has(c.id) ? 1 : 0), 0)),
    [filteredCardIds, board.cards, renderHiddenSwimlaneIds],
  );

  // #3225 — a Card count or Sum sort reads the number the band draws (the server's), not the loaded cards.
  // A failed re-read keeps the last good numbers (#3508): the loaded cards could give another order, and lanes would
  // move because a request failed. With no good read for this filter there are none, and the cards stand in.
  const laneSortServerValues = useMemo(
    () => serverLaneSortValues(bandValueDefinitions, valueResults.results),
    [bandValueDefinitions, valueResults.results],
  );
  const laneSortWholeLane = useMemo(() => wholeLaneSortKeys(bandValueDefinitions), [bandValueDefinitions]);
  // #2698 — the per-viewer lane order: the URL's sort, then My view (#2705), then the board order. Preview as… (#3202)
  // shows the board as someone else, so the admin's own My view is off in it.
  const laneSort = useLaneSort({
    personal: previewing ? null : laneView,
    swimlanes: board.swimlanes,
    laneFieldDefs: board.swimlane_custom_field_definitions,
    cardFieldDefs: board.custom_field_definitions,
    isAdmin,
    cards: board.cards,
    columns: board.columns,
    shownCardIds: filteredCardIds,
    serverValues: laneSortServerValues,
    serverWholeLane: laneSortWholeLane,
    people,
    searchParams,
    setSearchParams,
  });
  laneSortRef.current = laneSort;
  const laneSortOption = laneSort.sort ? laneSort.options.find((o) => o.key === laneSort.sort?.key) : undefined;
  // #3486: the column's stale quick filter is the viewer's own but sits outside `valuesFilterCriteria`, so it
  // re-reads under the same filter key; marking it as their change keeps its re-sort from being held.
  const laneDataKey = useMemo(() => ({ valuesTrigger, activeColumnFilter }), [valuesTrigger, activeColumnFilter]);
  // #2700 — the order on screen: own changes at once, others' held while the viewer is busy.
  const liveLanes = useLiveLaneOrder({
    ordered: laneSort.ordered,
    sortOn: !!laneSort.sort,
    quietBoardOrder: !!laneSort.mine,
    boardOrderIds: useMemo(() => board.swimlanes.map((s) => s.id), [board.swimlanes]),
    valuesReadAt: valueResults.readAt,
    dataKey: laneDataKey,
    // A lane in hand (dragged, or picked up with Space) is busy too: another admin's order must not move it.
    isBusy: () => activeCard !== null || selectedCard !== null || activeSwimlane !== null || pickedLaneRef.current !== null,
    resetToBoardOrder: () => laneSort.setSort(null),
  });
  liveLanesRef.current = liveLanes;
  // #2705 — a My view lane picked up with Space moves here only, over whatever order is shown, so Escape brings that back.
  const [lanePreview, setLanePreview] = useState<number[] | null>(null);
  const displayedLanes = useMemo(() => (lanePreview ? lanesInMyOrder(liveLanes.displayed, lanePreview) : liveLanes.displayed), [lanePreview, liveLanes.displayed]);
  // Every lane is hidden by the rules, by "hide unmatched", or one each. Requires the rules to hide at
  // least one lane: with none hidden by rules, an all-unmatched board is the no-match panel's job.
  // "Hide unmatched" completes the set only while some card matches: when no card matches, the no-match
  // panel (chip line, Show all cards) is the right recovery, not "No lanes match" with only Clear lane filters.
  const unmatchedCompletesLanes = (filteredCardIds?.size ?? 0) > 0;
  const laneHiddenByRulesOrUnmatched = (id: number) =>
    !columnFilterLaneIds.has(id) && (laneFilterHiddenIds.has(id) || (unmatchedCompletesLanes && (unmatchedLaneIds?.has(id) ?? false)));
  const allLanesFilteredOut = board.swimlanes.length > 0 && laneFilterHiddenIds.size > 0
    && board.swimlanes.every((s) => laneHiddenByRulesOrUnmatched(s.id));
  const hiddenLaneTotal = board.swimlanes.filter((s) => laneHiddenByRulesOrUnmatched(s.id)).length;
  // #2699 — "Save as board order": the lanes the filters hide are saved too, and the dialog names the card filters.
  const hiddenLaneIdSet = useMemo(
    () => new Set(board.swimlanes.filter((s) => laneHiddenByRulesOrUnmatched(s.id)).map((s) => s.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- laneHiddenByRulesOrUnmatched is rebuilt each render from these inputs
    [board.swimlanes, laneFilterHiddenIds, unmatchedLaneIds, unmatchedCompletesLanes, columnFilterLaneIds],
  );
  const cardFilterLabels = useMemo(
    () => boardOrderFilterLabels(buildFilterChips(board, effectiveFilters, () => {}, userDateFormat), effectiveFilters.parentFilter),
    [board, effectiveFilters, userDateFormat],
  );
  const saveBoardOrder = useSaveBoardOrder({
    boardId: board.id,
    swimlanes: board.swimlanes,
    laneSort,
    memberCount: board.members?.length ?? 0,
    hiddenLaneIds: hiddenLaneIdSet,
    cardFilterLabels: cardFilterLabels.shown,
    cardFilterRecord: cardFilterLabels.sent,
    applySwimlaneOrder: onSwimlaneOrderApplied,
    notify: notifyToast,
    // #2700 — a held or frozen live order is the order shown, so it is the order saved.
    shownOrder: liveLanes.displayed,
  });
  // #2701 — manual lane reorder from the handle: keys, announced results, Undo, the sorted prompt.
  // The lanes as drawn (hidden removed, lane sort applied): Previous / Next in the card sheet step in this order (#2905).
  const renderedLanes = useMemo(() => displayedLanes.filter((s) => !renderHiddenSwimlaneIds.has(s.id)), [displayedLanes, renderHiddenSwimlaneIds]);
  // #3652: a column quick filter was just turned on. Its first match is the first in an open lane; with every
  // match in a collapsed lane, the first one's lane is expanded. The ref says when.
  useEffect(() => {
    if (!revealPending.current) return;
    revealPending.current = false;
    if (activeColumnFilter === null || filteredCardIds === null) return;
    const column = board.columns.find((c) => c.id === activeColumnFilter.columnId);
    if (!column) return;
    const laneOrder = new Map(renderedLanes.map((l, i) => [l.id, i]));
    const matches = board.cards
      .filter((c) => filteredCardIds.has(c.id) && laneOrder.has(c.swimlane))
      .sort((a, b) => laneOrder.get(a.swimlane)! - laneOrder.get(b.swimlane)! || cardSubColumnIndex(a, column) - cardSubColumnIndex(b, column) || a.position - b.position);
    // Under Focus the focused lane's match comes first.
    const first = matches.find((c) => c.swimlane === focusedSwimlaneId)
      ?? matches.find((c) => !shownCollapsedSwimlaneIds.has(c.swimlane)) ?? matches[0];
    if (!first) return;
    if (shownCollapsedSwimlaneIds.has(first.swimlane)) toggleShownSwimlane(first.swimlane);
    setReveal({ cardId: first.id });
  }, [activeColumnFilter, filteredCardIds, board.columns, board.cards, renderedLanes, shownCollapsedSwimlaneIds, toggleShownSwimlane, focusedSwimlaneId]);
  useEffect(() => {
    if (!reveal) return;
    const at = `[data-card-id="${reveal.cardId}"]`;
    // jsdom has no scrollIntoView.
    const inGrid = document.querySelector<HTMLElement>(`[data-board-cell] ${at}`);
    inGrid?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    // An open lane details panel is sticky too, and scroll padding does not cover it.
    const scroller = inGrid?.closest<HTMLElement>(".board-scroll");
    if (inGrid && scroller) revealUnderStickyLayers(inGrid, scroller);
    // The phone's column tabs are sticky over the top of the list, so its card is centered instead.
    document.querySelector<HTMLElement>(`[data-testid="phone-board"] ${at}`)?.scrollIntoView?.({ block: "center", inline: "nearest" });
  }, [reveal]);
  // #2928 — Go to lane: the picker's rows (drawn order, sorted orders included; lanes hidden by View or
  // the lane rules are not drawn, so not listed) and the jump itself, shared by the picker and J / K.
  const laneJumpShown = view === "board" && cardsShown && board.columns.length > 0 && board.swimlanes.length > 1;
  const laneJumpEntries: LaneJumpEntry[] = useMemo(() => {
    if (!laneJumpShown) return [];
    const byLane = new Map<number, Card[]>();
    for (const c of board.cards) {
      const list = byLane.get(c.swimlane);
      if (list) list.push(c); else byLane.set(c.swimlane, [c]);
    }
    return renderedLanes.map((s) => {
      const cards = byLane.get(s.id) ?? [];
      return {
        id: s.id,
        name: s.name,
        ...laneStatusCounts(cards, board.columns),
        // Only while a card filter or quick filter is on: then a lane none of whose cards match says so.
        noMatch: filteredCardIds !== null && !cards.some((c) => filteredCardIds.has(c.id)),
        collapsed: shownCollapsedSwimlaneIds.has(s.id),
        // #3124: the Lanes menu draws each lane's color dot and card count.
        color: s.color,
        cardCount: cards.length,
      };
    });
  }, [laneJumpShown, renderedLanes, board.cards, board.columns, filteredCardIds, shownCollapsedSwimlaneIds]);
  const laneJumpEntriesRef = useRef(laneJumpEntries);
  laneJumpEntriesRef.current = laneJumpEntries;
  // The lane the board is on: the one holding focus, else the first whose row reaches below the stuck column headers.
  // The lane a jump just chose, until its deferred focus lands: a second J/K pressed before then
  // would otherwise read the stale focused lane and repeat the jump instead of stepping or stopping.
  const pendingJumpLaneRef = useRef<number | null>(null);
  const currentJumpLaneId = useCallback((): number | null => {
    if (pendingJumpLaneRef.current !== null) return pendingJumpLaneRef.current;
    const scroller = document.querySelector<HTMLElement>("[data-board-scroll]");
    const ids = laneJumpEntriesRef.current.map((e) => e.id);
    const focused = (document.activeElement as HTMLElement | null)?.closest?.("[data-swimlane-id]")?.getAttribute("data-swimlane-id");
    if (focused && ids.includes(Number(focused))) return Number(focused);
    if (!scroller) return ids[0] ?? null;
    const headerH = parseFloat(getComputedStyle(scroller).getPropertyValue("--board-header-h")) || 0;
    const line = scroller.getBoundingClientRect().top + headerH;
    for (const id of ids) {
      const row = scroller.querySelector<HTMLElement>(`[data-lane-row="${id}"]`);
      if (row && row.getBoundingClientRect().bottom > line + 1) return id;
    }
    return ids[0] ?? null;
  }, []);
  // Put the lane's band where it sticks (its top just under the column headers), instantly: a smooth
  // scroll across 50 lanes is slow and fights the focus call. A collapsed lane stays collapsed.
  const jumpToLane = useCallback((laneId: number) => {
    const entries = laneJumpEntriesRef.current;
    const index = entries.findIndex((e) => e.id === laneId);
    if (index === -1) return;
    const scroller = document.querySelector<HTMLElement>("[data-board-scroll]");
    const row = scroller?.querySelector<HTMLElement>(`[data-lane-row="${laneId}"]`);
    if (scroller && row) {
      const headerH = parseFloat(getComputedStyle(scroller).getPropertyValue("--board-header-h")) || 0;
      scroller.scrollTop = Math.max(0, row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - headerH);
    }
    pendingJumpLaneRef.current = laneId;
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-lane-row="${laneId}"] [data-lane-jump-target="${laneId}"]`)?.focus({ preventScroll: true });
      pendingJumpLaneRef.current = null;
    });
    announceBulk(laneJumpAnnouncement(entries[index], index, entries.length));
  }, [announceBulk]);
  laneStepRef.current = laneJumpShown ? (direction) => {
    const ids = laneJumpEntriesRef.current.map((e) => e.id);
    const { id, atEdge } = adjacentLaneId(ids, currentJumpLaneId(), direction);
    if (id === null) return;
    if (atEdge) {
      const entry = laneJumpEntriesRef.current.find((e) => e.id === id);
      if (entry) announceBulk(laneEdgeAnnouncement(direction, entry.name));
      return;
    }
    jumpToLane(id);
  } : null;
  const laneJumpHidden = board.swimlanes.length - renderedLanes.length;
  const laneReorderVisibleIds = useMemo(() => renderedLanes.map((s) => s.id), [renderedLanes]);
  const displayedLaneIds = useMemo(() => displayedLanes.map((s) => s.id), [displayedLanes]);
  const laneReorder = useLaneReorder({
    boardId: board.id,
    swimlanes: board.swimlanes,
    visibleIds: laneReorderVisibleIds,
    shownIds: displayedLaneIds,
    previewOrder: setLanePreview,
    laneSort,
    memberCount: board.members?.length ?? 0,
    applySwimlaneOrder: onSwimlaneOrderApplied,
    notify: notifyToast,
  });
  pickedLaneRef.current = laneReorder.pickedLaneId;
  // A sorted board does not take a lane drag, except in My view (#2705), where the drop makes it "My order".
  const laneDragOff = !!laneSort.sort && !laneSort.mine;
  // Where the dragged lane would land (#2885). Null (no line) with no lane drag, no over, the lane
  // itself under the pointer, or a lane sort on (a sorted board never writes positions).
  const laneDrop = useMemo(
    () => (activeSwimlane && !laneDragOff ? laneDropTarget(`swim:${activeSwimlane.id}`, overLaneId, renderedLanes) : null),
    [activeSwimlane, overLaneId, renderedLanes, laneDragOff],
  );
  const laneDragCue = useMemo(() => {
    if (!activeSwimlane || laneDragOff) return undefined;
    const at = renderedLanes.findIndex((l) => l.id === activeSwimlane.id);
    return at === -1 ? undefined : { was: `Was ${laneOrdinal(at + 1)}` };
  }, [activeSwimlane, renderedLanes, laneDragOff]);
  // The collapsed-lanes strip counts only lanes the reader can see collapsed:
  // focus collapses every other lane, including ones the lane rules or "hide unmatched" hide (#2251).
  const visibleCollapsedLaneCount = useMemo(
    () => [...shownCollapsedSwimlaneIds].filter((id) => columnFilterLaneIds.has(id) || (!laneFilterHiddenIds.has(id) && !(unmatchedLaneIds?.has(id) ?? false))).length,
    [shownCollapsedSwimlaneIds, columnFilterLaneIds, laneFilterHiddenIds, unmatchedLaneIds],
  );
  const noCardMatch = !allLanesFilteredOut && board.cards.length > 0 && filteredCardIds !== null && filteredCardIds.size === 0;
  const activeFilterCount = countActiveFilters(effectiveFilters);
  // #2711 — the sort as the URL names it, not as this board resolves it: Undo restores the link's own params.
  const viewParams = useMemo<BoardViewParams>(() => ({ sort: parseLaneSortParams(searchParams), showChips }), [searchParams, showChips]);
  const setFiltersAndView = useCallback((next: typeof filters, alsoView?: BoardViewParams) => setFilters(next, undefined, alsoView), [setFilters]);
  // #2696 — one undo toast for every clear or removal (bar chips and Clear all, the panel, Show all cards).
  const { changeWithUndo, endRun: endFilterUndoRun } = useFilterUndo({
    filters, setFilters: setFiltersAndView, view: viewParams,
    activeFilterId: appliedFilterId, setActiveFilterId: setAppliedFilterId, notify: notifyToast, dismiss: dismissToast,
  });
  // #2711 — "Opened from a link" is decided by the visit's first render and dropped at the first change of the view.
  const [linked] = useState(() => linkedView(searchParams, location));
  const viewSignature = JSON.stringify([laneSort.urlSort, filters, showChips, columnFilter]);
  const [firstViewSignature] = useState(viewSignature);
  const [viewChanged, setViewChanged] = useState(false);
  if (!viewChanged && viewSignature !== firstViewSignature) setViewChanged(true);
  // A matrix toolbar chip's remove and the matrix's Clear filters take the Filter bar's undo path (#2696).
  const setMatrixDimensionFilter = useCallback((fieldId: number, next: MatrixDimensionFilter, undoMessage?: string) => {
    const nextFilters = setDimensionKeys(filters, fieldId, next);
    if (undoMessage) changeWithUndo(nextFilters, undoMessage); else setFilters(nextFilters);
  }, [filters, setFilters, changeWithUndo]);
  const clearMatrixFilters = useCallback((activeCount: number) => {
    changeWithUndo(EMPTY_FILTER, `${activeCount} filter${activeCount === 1 ? "" : "s"} cleared`);
  }, [changeWithUndo]);
  // Relations view's "no match" state (#3550) clears the lane rules too: there they narrow the cards like any filter.
  // The button goes with the state, so focus lands on the toolbar's Filters button.
  const clearRelationsFilters = useCallback(() => {
    const next = { ...EMPTY_FILTER, laneFilter: withLaneItems(filters.laneFilter, []) };
    if (!next.laneFilter) delete next.laneFilter;
    const cleared = countActiveFilters(effectiveFilters);
    changeWithUndo(next, `${cleared} filter${cleared === 1 ? "" : "s"} cleared`);
    focusFiltersTrigger();
  }, [filters.laneFilter, effectiveFilters, changeWithUndo]);
  // #2696 — a bar chip or "+N more" asks the panel to open; `seq` makes each ask a new one.
  const [panelRequest, setPanelRequest] = useState<FilterPanelRequest | null>(null);
  const panelSeq = useRef(0);
  const requestPanel = useCallback((target: FilterPanelRequest["target"], rowId: string, returnTo: HTMLElement | null) => {
    setPanelRequest({ seq: ++panelSeq.current, target, rowId, returnTo });
  }, []);
  // #3537: dropped once the panel has taken it. Phone and desktop toolbars are different trees, so crossing 600px
  // mounts a new FilterPanel, which would replay a kept request.
  const panelRequestHandled = useCallback(() => setPanelRequest(null), []);
  // #3174 — ⌘K: the viewer's Show column rules switch (published for the palette; null for admins, who get
  // no switch), and "Open Advanced filters", which opens Filters on Advanced as the "Matching any" chip does.
  // #3534: only where the rule pills are drawn (the Board tab's column grid; Children and Matrix mode draw none). Off
  // it the switch does nothing visible, so neither Board actions nor the palette offer it. The saved choice is kept.
  const columnRulesDrawn = view === "board" && cardsShown;
  const columnRulesSwitch = columnRules.switchProps;
  const columnRulesSwitchOffered = columnRulesDrawn ? columnRulesSwitch : undefined;
  useEffect(() => {
    publishColumnRulesSwitch(columnRulesSwitchOffered ? { boardId: board.id, checked: columnRulesSwitchOffered.checked, locked: columnRulesSwitchOffered.locked } : null);
  }, [board.id, columnRulesSwitchOffered?.checked, columnRulesSwitchOffered?.locked, columnRulesSwitchOffered]);
  useEffect(() => () => publishColumnRulesSwitch(null), []);
  const columnRulesDrawnRef = useRef(columnRulesDrawn);
  columnRulesDrawnRef.current = columnRulesDrawn;
  const columnRulesSwitchRef = useRef(columnRulesSwitch);
  columnRulesSwitchRef.current = columnRulesSwitch;
  // #3537: the Filters panel is drawn on the Board tab in Cards, Matrix and Relations views (not Children). Elsewhere the
  // palette offers neither "Open Advanced filters" nor (#3543) "Filter: assigned to me", and both events are ignored.
  const filterPanelDrawn = view === "board" && !childrenMode;
  const filterPanelDrawnRef = useRef(filterPanelDrawn);
  filterPanelDrawnRef.current = filterPanelDrawn;
  useEffect(() => {
    publishAdvancedFiltersBoard(filterPanelDrawn ? board.id : null);
  }, [board.id, filterPanelDrawn]);
  useEffect(() => () => publishAdvancedFiltersBoard(null), []);
  // #3537: a panel request dies with the panel. A newly mounted FilterPanel would otherwise replay the last one and
  // open Filters unprompted on return to the Board tab.
  useEffect(() => {
    if (!filterPanelDrawn) setPanelRequest(null);
  }, [filterPanelDrawn, panelRequest]);
  useEffect(() => {
    const toggle = () => {
      const sw = columnRulesSwitchRef.current;
      if (sw && !sw.locked && columnRulesDrawnRef.current) sw.onChange(!sw.checked);
    };
    const openAdvanced = () => {
      if (!filterPanelDrawnRef.current) return;
      setShowFilters(true);
      requestPanel("join", "join", null);
    };
    window.addEventListener(TOGGLE_COLUMN_RULES_EVENT, toggle);
    window.addEventListener(OPEN_ADVANCED_FILTERS_EVENT, openAdvanced);
    return () => {
      window.removeEventListener(TOGGLE_COLUMN_RULES_EVENT, toggle);
      window.removeEventListener(OPEN_ADVANCED_FILTERS_EVENT, openAdvanced);
    };
  }, [requestPanel]);
  // #2741 — a chip edits in a popover anchored to it. Lane rules keep their own popover, and a phone keeps the
  // Filters sheet: the bar there scrolls sideways and a soft keyboard would resize an anchored popover away.
  const [chipEditor, setChipEditor] = useState<ChipEditorRequest | null>(null);
  const closeChipEditor = useCallback(() => setChipEditor(null), []);
  const editChip = useCallback((rowId: string, from: HTMLElement, chipKey: string) => {
    const anchor = captureMenuAnchor(from);
    if (isPhone || rowId === "lanes" || !anchor) return requestPanel("editor", rowId, from);
    setChipEditor((open) => (open?.chipKey === chipKey ? null : { rowId, chipKey, field: from.dataset.chipField ?? "Filter", chip: from, anchor }));
  }, [isPhone, requestPanel]);
  // The popover belongs to the bar: hiding the bar, or leaving the board's cards, takes it with it.
  useEffect(() => {
    if (!showFilters || childrenMode || view !== "board") setChipEditor(null);
  }, [showFilters, childrenMode, view]);
  // "Show filter bar" in the no-match state lands on the bar's first chip, so one filter can go instead of all.
  const focusFirstChipRef = useRef(false);
  const showFilterBarFromNoMatch = useCallback(() => {
    focusFirstChipRef.current = true;
    setShowFilters(true);
  }, []);
  useEffect(() => {
    if (!showFilters || !focusFirstChipRef.current) return;
    focusFirstChipRef.current = false;
    document.querySelector<HTMLElement>('[role="group"][aria-label="Active filters"] [role="button"]')?.focus();
  }, [showFilters]);
  // Polite status when the bar hides while filters keep applying (#2696); skipped on the first render.
  const [barAnnouncement, setBarAnnouncement] = useState("");
  const barShownBefore = useRef(showFilters);
  useEffect(() => {
    if (barShownBefore.current === showFilters) return;
    barShownBefore.current = showFilters;
    setBarAnnouncement(showFilters ? "Filter bar shown." : activeFilterCount > 0 ? `Filter bar hidden. ${activeFilterCount} filter${activeFilterCount === 1 ? "" : "s"} still on.` : "Filter bar hidden.");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the count is read at the moment of the toggle
  }, [showFilters]);
  // #3103: Summary rows and Analytics' Open on board land on the board narrowed to what was being
  // read. Each value the slice carries REPLACES its board counterpart: a swimlane replaces the lane
  // rules (with one "Lane is" rule on its id, #3133: names are not unique, so a name rule showed
  // every lane of that name), a label replaces the selected labels, a parent replaces the
  // Parent filter. A value the slice does not carry leaves its counterpart alone, and every other
  // filter stays. Replacing a filter the reader had set raises the shared Undo toast.
  // The control that was used unmounts with its view: focus lands on the board, never <body>.
  const focusBoardRef = useRef(false);
  useEffect(() => {
    if (!focusBoardRef.current || view !== "board") return;
    focusBoardRef.current = false;
    // Children and matrix modes have no grid scroller: their wrapper takes the focus. A separate attribute,
    // so what measures or scrolls [data-board-scroll] never picks them up.
    document.querySelector<HTMLElement>("[data-board-scroll], [data-board-mode-region]")?.focus();
  }, [view]);
  const openBoardSlice = useCallback((slice?: BoardSlice) => {
    focusBoardRef.current = true;
    const current = effectiveFiltersRef.current;
    const lane = slice?.swimlaneId == null ? undefined : board.swimlanes.find((s) => s.id === slice.swimlaneId);
    const next = {
      ...current,
      ...(slice?.labelId != null && { labelIds: [slice.labelId] }),
      ...(slice?.parentId != null && { parentFilter: slice.parentId }),
      ...(lane && { laneFilter: withLaneItems(current.laneFilter, [{ kind: "rule", id: 1, join: "and", field: "lane", op: "is", value: String(lane.id) }]) }),
    };
    const replaced = (had: boolean, before: unknown, after: unknown) => had && JSON.stringify(before) !== JSON.stringify(after);
    if (replaced(current.labelIds.length > 0, current.labelIds, next.labelIds)
      || replaced(current.parentFilter !== undefined, current.parentFilter, next.parentFilter)
      || replaced((current.laneFilter?.items.length ?? 0) > 0, current.laneFilter?.items, next.laneFilter?.items)) {
      changeWithUndo(next, "Board filters replaced", { apply: (value) => setFilters(value, "board") });
    } else {
      setFilters(next, "board");
    }
  }, [board.swimlanes, setFilters, changeWithUndo]);
  // #2664 — Show all cards and Summary's Clear filter: the same clear and Undo toast, each landing focus on its own target.
  const clearCardFilters = useCallback((focusTarget: () => HTMLElement | null) => {
    // Lane rules and "hide unmatched" are lane settings, not card filters: clearing keeps them,
    // so the toast counts without them.
    const clearedCount = countActiveFilters({ ...effectiveFilters, laneFilter: undefined });
    changeWithUndo(
      filters.laneFilter ? { ...EMPTY_FILTER, laneFilter: filters.laneFilter } : EMPTY_FILTER,
      `${clearedCount} filter${clearedCount === 1 ? "" : "s"} cleared`,
      { view: { showChips: [] } },
    );
    setTimeout(() => focusTarget()?.focus(), 0);
  }, [changeWithUndo, effectiveFilters, filters.laneFilter]);
  // The button unmounts; land on the toolbar's Filters button (#2926: there is no All cards chip on
  // desktop or, since #3126, a phone), else the first quick filter, else the board, never <body>.
  const showAllCards = useCallback(() => clearCardFilters(() =>
    document.querySelector<HTMLElement>('[data-testid="board-controls"] [data-filters-trigger]')
      ?? document.querySelector<HTMLElement>("[data-show-chip]")
      ?? document.querySelector<HTMLElement>("[data-board-scroll]")), [clearCardFilters]);
  // Summary's notice unmounts with the filter: land on the widgets' heading, never <body>.
  const clearSummaryFilter = useCallback(() => clearCardFilters(() =>
    document.querySelector<HTMLElement>("[data-summary-widgets-heading]")), [clearCardFilters]);

  /**
   * #1147 — the active overlay's per-cell values for the whole grid, built once per
   * board render and handed down to every `SwimlaneRow`.
   *
   * Scope choices, both deliberate:
   *  - *hidden* columns/swimlanes are excluded, so a card parked in a column the user
   *    hid cannot inflate the scale and wash out every visible tint;
   *  - *collapsed* columns/swimlanes are NOT excluded — collapsing is a reading
   *    gesture, and re-scaling the whole board because a lane folded would make the
   *    tints untrustworthy.
   * Cards are the filtered (visible) set, so the overlay never contradicts the grid.
   * The previous cells are kept where a card event did not change the reading (#3373).
   */
  const prevOverlayCells = useRef<NonNullable<ReturnType<typeof buildGridOverlayState>>["cells"]>(undefined);
  const gridOverlayState = useMemo(
    () => {
      const state = buildGridOverlayState(gridOverlay, {
        columns: board.columns.filter((c) => !hiddenColumnIds.has(c.id)),
        swimlanes: board.swimlanes.filter((s) => !renderHiddenSwimlaneIds.has(s.id)),
        cards: filteredCardIds ? board.cards.filter((c) => filteredCardIds.has(c.id)) : board.cards,
        isFiltered: filteredCardIds !== null,
        now: gridOverlayNow,
        staleness: { boardDays: board.staleness_threshold_days ?? 14 },
      }, prevOverlayCells.current);
      prevOverlayCells.current = state?.cells;
      return state;
    },
    [gridOverlay, gridOverlayNow, board.columns, board.swimlanes, board.cards, hiddenColumnIds, renderHiddenSwimlaneIds, filteredCardIds, board.staleness_threshold_days],
  );

  // The intake column (#2298) comes from the full column list in array order, never a view-filtered one.
  const intakeColumnId = useMemo(() => firstNotDoneColumn(board.columns)?.id ?? null, [board.columns]);

  // The one index the Position select, the intake note (#2298) and the insert all read, so they agree (#3527).
  const newColumnIndex = placement === null ? defaultColumnIndex(board.columns) : placementIndex(board.columns, placement);

  // #749: the separators beside a column over its WIP limit (separator i is left of column i).
  const overWipSeparators = useMemo(() => {
    const seps = new Set<number>();
    board.columns.forEach((c, i) => {
      const limit = activeWipLimit(c.wip_limit);
      if (limit === null || hiddenColumnIds.has(c.id) || board.cards.filter((card) => card.column === c.id).length <= limit) return;
      seps.add(i);
      seps.add(i + 1);
    });
    return seps;
  }, [board.columns, board.cards, hiddenColumnIds]);

  const handleColumnAdded = useCallback((col: Column) => {
    onColumnAdded(col);
    // The ref, not `board`: the dialog calls the handler it captured before the create request, and another
    // user may have added, deleted or reordered columns since. The WS `column.created` event can also land
    // before the API response, so leave the new column out before splicing it in (#2964).
    const current = boardRef.current.columns;
    const others = current.filter((c) => c.id !== col.id);
    const at = placement === null ? defaultColumnIndex(others) : placementIndex(others, placement);
    const ids = others.map((c) => c.id);
    const newOrder = [...ids.slice(0, at), col.id, ...ids.slice(at)];
    // "Add and add another" goes on to the right of this one. Before the await, and only over the placement this
    // add used, so a slow save never overwrites a reopened dialog's choice.
    setPlacement((p) => (p === placement ? [...ids.slice(0, at), col.id] : p));
    // Where the create left it: already on the board (echo), or appended.
    const createdOrder = current.map((c) => c.id);
    if (!createdOrder.includes(col.id)) createdOrder.push(col.id);
    if (newOrder.join() === createdOrder.join()) return;
    // onColumnsReordered (useBoard.reorderColumns) does its own optimistic update + rollback on failure and
    // never rejects. Its rollback restores the old order only, so the column just added stays (#2964).
    return onColumnsReordered(newOrder);
  }, [placement, onColumnAdded, onColumnsReordered]);

  // #3379: the column menu's Move left/right. It swaps with the nearest column on screen, so a column
  // hidden by view preferences never makes a press look like it did nothing.
  const handleMoveColumn = useCallback((columnId: number, direction: -1 | 1) => {
    const shown = board.columns.filter((c) => !hiddenColumnIds.has(c.id));
    const neighbor = shown[shown.findIndex((c) => c.id === columnId) + direction];
    const from = board.columns.findIndex((c) => c.id === columnId);
    if (!neighbor || from === -1) return;
    const to = board.columns.findIndex((c) => c.id === neighbor.id);
    const { name } = board.columns[from];
    const total = board.columns.length;
    // Announced once the outcome is known: a refused reorder rolls back.
    return Promise.resolve(onColumnsReordered(arrayMove(board.columns, from, to).map((c) => c.id))).then((ok) => {
      announceBulk(ok === false
        ? `Couldn't move column ${name}. The order is unchanged.`
        : `Column ${name} moved ${direction < 0 ? "left" : "right"}, now ${to + 1} of ${total}.`);
    });
  }, [board.columns, hiddenColumnIds, onColumnsReordered, announceBulk]);

  const handleSwimlaneAdded = useCallback((swimlane: Swimlane) => {
    markLaneLocalEdit(swimlane.id);
    laneViewRef.current?.ownLane(swimlane.id);
    onSwimlaneAdded(swimlane);
    noteOwnWrite(`swimlane:${swimlane.id}`);
    if (insertSwimlanePosition !== null) {
      // Filter the new swimlane's ID out of currentIds before splicing it in.
      // If the WS `swimlane.created` event fires before the API response,
      // board.swimlanes may already contain the new swimlane, which would
      // produce a duplicate in newOrder and corrupt the board state.
      const currentIds = board.swimlanes.filter((s) => s.id !== swimlane.id).map((s) => s.id);
      const newOrder = [
        ...currentIds.slice(0, insertSwimlanePosition),
        swimlane.id,
        ...currentIds.slice(insertSwimlanePosition),
      ];
      // onSwimlanesReordered (useBoard.reorderSwimlanes) does its own optimistic
      // update + rollback on failure and never rejects.
      void onSwimlanesReordered(newOrder);
    }
  }, [board.swimlanes, insertSwimlanePosition, onSwimlaneAdded, onSwimlanesReordered, markLaneLocalEdit, noteOwnWrite]);


  // Mouse drags start after 5px; touch drags on press-and-hold (#1287).
  // Drag-and-drop is suspended while the card detail sheet or summary is open
  // (#1914): the board behind it stays clickable so a click swaps the open card,
  // but nothing starts a drag. (The old full-screen backdrop blocked drags too.)
  // It is also off on phone and while moves are paused (#2325). The sensors stay
  // in the list and are disabled, never swapped for an empty one (#2963).
  const sensors = useDragSensors({ enabled: !(selectedCard || peekCardId !== null || isPhone || movesPaused) });

  // Unique 3-char abbreviations for collapsed column headers.
  // Algorithm: strip spaces, take first 3 chars uppercased; if two columns share
  // the same base, suffix the later ones with a digit (e.g. "DON", "DO2").
  // Colors already in use, offered by the four column / swimlane modals' custom color popover (#2098).
  const boardColors = useMemo(
    () => boardColorsInUse({ columns: board.columns, swimlanes: board.swimlanes, labels: board.labels }),
    [board.columns, board.swimlanes, board.labels],
  );

  const columnAbbreviations = useCallback((): Map<number, string> => {
    const result = new Map<number, string>();
    const seen = new Map<string, number>();
    for (const col of board.columns) {
      const base = col.name.replace(/\s+/g, "").slice(0, 3).toUpperCase() || "COL";
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      result.set(col.id, n === 1 ? base : `${base.slice(0, 2)}${n}`);
    }
    return result;
  }, [board.columns])();

  // The left label panel is gone (#2271): swimlane bands span the grid, so grid math starts at 0.
  // `viewPrefs.swimlaneColumnWidth` is still read and written for old saved prefs, but unused.

  // Header "add card" (#2270, #2317): opens the new-card input in the chosen lane's cell for this
  // column, through the cell's own listener, so the cell keeps owning its draft and its focus return.
  // A collapsed lane has no cells, so it is expanded first and the request waits for them to render.
  const [pendingAddCard, setPendingAddCard] = useState<{ columnId: number; swimlaneId: number } | null>(null);
  const dispatchAddCard = useCallback((columnId: number, swimlaneId: number) => {
    const cell = document.querySelector<HTMLElement>(
      `[data-board-cell][data-column-id="${columnId}"][data-swimlane-id="${swimlaneId}"]`,
    );
    if (!cell) return false;
    cell.dispatchEvent(new CustomEvent(ADD_CARD_EVENT));
    return true;
  }, []);
  // Phone layout (#2277): there are no cells to dispatch to, so the request is handed to PhoneBoard.
  const [phoneAddRequest, setPhoneAddRequest] = useState<{ columnId: number; swimlaneId: number; nonce: number } | null>(null);
  const clearPhoneAddRequest = useCallback(() => setPhoneAddRequest(null), []);
  const requestAddCard = useCallback((columnId: number, swimlaneId: number) => {
    if (isPhone) {
      setPhoneAddRequest({ columnId, swimlaneId, nonce: Date.now() });
      return;
    }
    if (shownCollapsedSwimlaneIds.has(swimlaneId)) {
      toggleShownSwimlane(swimlaneId);
      setPendingAddCard({ columnId, swimlaneId });
      return;
    }
    dispatchAddCard(columnId, swimlaneId);
  }, [isPhone, shownCollapsedSwimlaneIds, toggleShownSwimlane, dispatchAddCard]);
  useEffect(() => {
    if (!pendingAddCard || shownCollapsedSwimlaneIds.has(pendingAddCard.swimlaneId)) return;
    const { columnId, swimlaneId } = pendingAddCard;
    // Cells commit with the expand render, so the first try normally lands; one frame of grace
    // covers a lane that mounts its cells a tick later.
    if (dispatchAddCard(columnId, swimlaneId)) {
      setPendingAddCard(null);
      return;
    }
    const raf = requestAnimationFrame(() => {
      dispatchAddCard(columnId, swimlaneId);
      setPendingAddCard(null);
    });
    return () => cancelAnimationFrame(raf);
  }, [pendingAddCard, shownCollapsedSwimlaneIds, dispatchAddCard]);
  // Lanes the header "+" can target, in board order (lanes hidden by the user or a lane filter have no cells).
  const addCardLanes = useMemo(
    () => board.swimlanes
      .filter((s) => !renderHiddenSwimlaneIds.has(s.id))
      .map((s) => ({ id: s.id, name: s.name, color: s.color, collapsed: shownCollapsedSwimlaneIds.has(s.id) })),
    [board.swimlanes, renderHiddenSwimlaneIds, shownCollapsedSwimlaneIds],
  );

  const noMatchPanel = noCardMatch ? (
    <BoardNoMatchState
      line={noMatchLine(showChips, panelFilteredCardIds?.size ?? null)}
      onShowAll={showAllCards}
      hiddenBarFilterCount={showFilters ? 0 : activeFilterCount}
      onShowFilterBar={showFilterBarFromNoMatch}
    />
  ) : null;

  // #2324 — Import cards links to the group's import flow (owner ruling 2026-11-16),
  // offered only when the server says this viewer may place boards in the group
  // (the same can_place_boards that gates GroupDetail's Import). Fetched only while
  // the board is empty; any failure means no button. The server enforces it again.
  const boardIsEmpty = board.cards.length === 0;
  const [importGroup, setImportGroup] = useState<{ id: number; ok: boolean } | null>(null);
  useEffect(() => {
    const gid = board.group;
    if (!boardIsEmpty || gid == null) return;
    let live = true;
    getGroup(gid).then(
      (g) => { if (live) setImportGroup({ id: gid, ok: g.can_place_boards === true }); },
      () => { if (live) setImportGroup({ id: gid, ok: false }); },
    );
    return () => { live = false; };
  }, [board.group, boardIsEmpty]);
  const importHref = importGroup?.ok && importGroup.id === board.group ? `/groups/${board.group}?import=1` : undefined;
  const emptyBoardPanel = view === "board" && boardIsEmpty && !allLanesFilteredOut && board.columns.length > 0 ? (
    <BoardEmptyState
      firstColumnName={board.columns[0].name}
      onAddCard={canEdit && board.columns[0].allow_card_creation && addCardLanes.length > 0
        ? () => requestAddCard(board.columns[0].id, addCardLanes[0].id)
        : undefined}
      importHref={importHref}
    />
  ) : null;
  // Saved per-column widths (#1990 resize), clamped to 160..600. Under the shared
  // grid template they are track weights, not px widths: see `columnTrack`.
  const colWidths = useMemo(() => {
    const map = new Map<number, number>();
    for (const col of board.columns) map.set(col.id, clampColumnWidth(viewPrefs.columnWidths[col.id]));
    return map;
  }, [board.columns, viewPrefs.columnWidths]);
  const isNarrowColumn = useCallback(
    (colId: number) => hiddenColumnIds.has(colId) || collapsedColumnIds.has(colId),
    [hiddenColumnIds, collapsedColumnIds],
  );

  // One shared grid template for the header row, every lane and every row
  // separator (#2300): one fr track per column, weighted by its saved width
  // (`minmax(0, 1fr)` at the default 220px), 40px for a hidden or collapsed
  // stub, 8px between. Every row reads this one string, so a resize moves the
  // header cell and every lane cell of that column together.
  // A gated stage (#1102) takes one column's width per sub-column (#2531) while "Show sub-columns"
  // is on (#2278); off, it renders at normal width with progress bars.
  const showSubColumns = viewPrefs.showSubColumns !== false;
  // #3201 — the one first-meet message this visit may show (tour → upgrade line → tips).
  const [phoneColumnId, setPhoneColumnId] = useState<number | null>(null);
  // #3317: Compact cards that draw a mark (overdue, due soon, stale, needs a new owner) are on screen, so the one-time
  // note that explains the marks may show. The same reads the card face makes: a Done column or an archived card is
  // never overdue or due soon, and a planned child's date is inactive (#2371). The phone board ignores the Compact pref
  // (it draws Expanded faces), so there the note would explain marks that are not on screen, and claiming the visit
  // would retire it on the account before the viewer ever meets Compact on a desktop.
  const compactMarksOnScreen = useMemo(() => {
    if (isPhone || view !== "board" || !cardsShown || cardLayout !== "compact") return false;
    const doneIds = new Set(board.columns.filter((c) => c.is_done).map((c) => c.id));
    const now = Date.now();
    return board.cards.some((c) => {
      if (c.archived_at || hiddenColumnIds.has(c.column) || collapsedColumnIds.has(c.column)) return false;
      if (filteredCardIds !== null && !filteredCardIds.has(c.id)) return false;
      if (needsReassignment?.has(c.id)) return true;
      if (doneIds.has(c.column)) return false;
      const kind = classifyCardUrgency({ due_date: activeDueDate(c), closed: false, is_stale: false, last_moved_at: null }, now)?.kind;
      return c.is_stale || kind === "overdue" || kind === "due-soon";
    });
  }, [isPhone, view, cardsShown, cardLayout, board.columns, board.cards, hiddenColumnIds, collapsedColumnIds, filteredCardIds, needsReassignment]);
  // #3494: the dimensions and child cards tips anchor only under a column whose cards draw the concept: chips need
  // a pinned dimension outside Compact and Dense (tracks have their own chips and tip), a child count needs the full face.
  const { dimensionsByColumn, childCardColumnIds } = useMemo(() => {
    const dimensionsByColumn = new Map<number, string[]>();
    const childCardColumnIds = new Set<number>();
    const compact = !isPhone && cardLayout === "compact";
    if (view !== "board" || compact || effectiveCardDensity === "dense") return { dimensionsByColumn, childCardColumnIds };
    const columnById = new Map(board.columns.map((c) => [c.id, c]));
    for (const card of board.cards) {
      if (card.archived_at || (filteredCardIds !== null && !filteredCardIds.has(card.id))) continue;
      // A card in a collapsed or hidden swimlane is not drawn, so a tip under its column would point at nothing.
      if (shownCollapsedSwimlaneIds.has(card.swimlane) || renderHiddenSwimlaneIds.has(card.swimlane)) continue;
      // The child tip promises a done count and a Children tab list, which a hidden rollup does not give.
      if (card.children_rollup?.visible && card.children_rollup.total > 0) childCardColumnIds.add(card.column);
      if (!cardSections.dimensions || dimensionsByColumn.has(card.column)) continue;
      const tracks = columnById.get(card.column)?.tracks ?? [];
      const names = pinnedDimensionStates(card, board.custom_field_definitions, tracks.map((t) => ({ id: t.field_id }))).map((d) => d.name);
      if (names.length > 0) dimensionsByColumn.set(card.column, names);
    }
    return { dimensionsByColumn, childCardColumnIds };
  }, [view, isPhone, cardLayout, effectiveCardDensity, cardSections.dimensions, board.columns, board.cards, board.custom_field_definitions, filteredCardIds, shownCollapsedSwimlaneIds, renderHiddenSwimlaneIds]);
  const firstMeet = useFirstMeetMessage({
    board,
    currentUser,
    role: isAdmin ? "admin" : (board.current_user_role === "member" || board.current_user_role === "collaborator" ? board.current_user_role : "viewer"),
    demoMode,
    showSubColumns,
    hiddenColumnIds,
    collapsedColumnIds,
    onUserUpdated,
    // #3494: tips anchor under Cards view's column headers. Any other view or layout (Children, Matrix) draws
    // none, so none may claim the visit's one message.
    onlyColumnId: view !== "board" || !cardsShown ? null : isPhone ? phoneColumnId : undefined,
    // #3127: the "Moved here" notes are first-meet messages too. Board actions ⋮ is drawn in every view; View's note
    // names the Show as modes, so it is a candidate only where View shows them.
    boardActionsOnScreen: true,
    viewMenuOnScreen: view === "board" && movedModes(boardLayouts).length > 1,
    compactMarksOnScreen,
    // #3174: the entry tip only where the header draws the entry marker for this viewer.
    columnRulesShown: columnRules.show,
    entryUnmetByColumn,
    dimensionsByColumn,
    childCardColumnIds,
  });
  retireNoticeRef.current = firstMeet.retire;
  // #3492: the card sheet's pointer to the child cards switch. Every condition must be positively known, so a
  // missing flag, role or notice list hides it. Admin here is BoardView's (board admin or site admin, the people
  // the switch is enabled for); a "Preview as" member sees nothing, as dismissing would write to the account.
  // #3502: the server says whether it would refuse the switch (child cards here, archived ones included, or another
  // board's default). That value is as old as the last board load, so a child card that arrived since is checked too.
  const childCardsPointer = board.cards_can_have_children === false
    && board.cards_can_have_children_blocked === false
    && !board.cards.some((c) => c.parent)
    && !previewing
    && roleCanEditCards(board.current_user_role)
    && Array.isArray(currentUser?.dismissed_notices)
    && !firstMeet.isDismissed("tip_child_cards")
    ? {
        isAdmin,
        onSetUp: () => {
          setSettingsInitialTab("rules");
          setSettingsInitialSetting("Cards on this board can have children");
          setShowSettings(true);
        },
        onDismiss: () => firstMeet.retire("tip_child_cards"),
      }
    : undefined;
  // #3201: a card sheet save that sets a track on the card is using tracks, which retires that tip.
  const onCardDetailUpdated = useCallback((c: Card, opts?: { patched?: boolean }) => {
    const b = latestBoardRef.current;
    if (b && changedTrackValue(b.cards.find((x) => x.id === c.id), c, b.columns)) retireNoticeRef.current("tip_tracks");
    if (b && changedDimension(b.cards.find((x) => x.id === c.id), c, b.custom_field_definitions)) retireNoticeRef.current("tip_dimensions");
    onOwnCardUpdated(c, opts);
  }, [onOwnCardUpdated]);
  const movedNote = firstMeet.message?.kind === "moved" ? firstMeet.message : null;
  const tourRunning = useOnboardingTourRunning();
  const movedNoteRef = useRef(movedNote);
  movedNoteRef.current = movedNote;
  // Opening Board actions is finding it: its note is spent, but only when that note was the one showing. A View note, or
  // a note held back by the tour, was not shown, so opening this menu does not mark it seen. Runs on the open
  // transition only, so a note that becomes current while the menu is already open is not spent unseen.
  useEffect(() => {
    if (overflowOpen && movedNoteRef.current?.key === "moved_board_actions") retireNoticeRef.current("moved_board_actions");
  }, [overflowOpen]);
  const firstMeetTip = firstMeet.message?.kind === "tip" ? firstMeet.message : null;
  const firstMeetUpgrade = firstMeet.message?.kind === "upgrade" ? firstMeet.message : null;
  // What the board draws with a face, for Previous / Next in the card sheet (#2905): the same hidden / collapsed state the grid renders from.
  const cardStepDrawn = useMemo(
    () => ({ hiddenColumnIds, collapsedColumnIds, collapsedLaneIds: shownCollapsedSwimlaneIds, showSubColumns }),
    [hiddenColumnIds, collapsedColumnIds, shownCollapsedSwimlaneIds, showSubColumns],
  );
  // Keys on a focused board card (#3139): the arrows, Home and End move focus to another card
  // (`boardCardNavTarget`), and V opens the card actions menu at Move to…. One handler on the
  // board region instead of a callback per card, so no cell re-renders for it. It acts only on a
  // key pressed on a card root itself: a checkbox, chip or menu button inside the face keeps its
  // own keys, and so do text fields (they are never a card root). The phone board, Children mode
  // and the Matrix have their own keys. Not with Ctrl, ⌘ or Alt (Alt+arrow is the card sheet's,
  // the rest the browser's), not mid-drag, and not while the card sheet or peek is open: those
  // own the keyboard, and the context menu is withheld then too.
  const cardMenuColumnRules = useMemo(() => columnRulesById(board), [board]);
  const onBoardCardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || isImeComposing(e)) return;
    if (isPhone || !cardsShown || view !== "board" || activeCard || activeColumn || activeSwimlane) return;
    if (selectedCard || peekCardId !== null) return;
    const el = e.target;
    // Absent input (#1075): no card root, or one outside a grid cell (a portaled face), does nothing.
    if (!(el instanceof HTMLElement) || !el.hasAttribute("data-card-id") || !el.closest("[data-board-cell]")) return;
    const card = board.cards.find((c) => c.id === Number(el.dataset.cardId));
    if (!card) return;
    if (e.key === "v" || e.key === "V") {
      // Shift+V is not V: a shifted letter is left free, as for every single-key shortcut.
      // A viewer gets the menu too: Move shows why it is not offered, as from Shift+F10.
      if (e.shiftKey || singleKeyShortcutBlocked(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const r = el.getBoundingClientRect();
      openCardMenu(card, { top: r.top, bottom: r.bottom, left: r.left }, "move");
      return;
    }
    if (e.shiftKey || !BOARD_CARD_NAV_KEYS.has(e.key)) return;
    // Always claimed, even at an edge: otherwise the scroll box would scroll by the same key.
    e.preventDefault();
    const targetId = boardCardNavTarget(board.cards, board.columns, renderedLanes, card, e.key as BoardCardNavKey, filteredCardIds, cardStepDrawn, cardLayout === "compact" ? compactCellAcross : 1);
    if (targetId == null) return;
    const next = findBoardCardElement(targetId);
    if (!next) return;
    next.focus({ preventScroll: true });
    // `nearest`, so a step inside the view never moves the board; the scroller's scroll-padding
    // keeps the card clear of the sticky column header and lane band when it does.
    next.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    // An open lane details panel is sticky too, and scroll-padding does not cover it.
    revealUnderStickyLayers(next, e.currentTarget);
  };
  // Drop forecast (#2930): when a card drag starts, every drawn cell that would refuse the card,
  // looked up by the cells (never recomputed per cell or per pointer move). Drawn = the same
  // hidden / collapsed rule as above, so the marks and the announced count match the screen.
  const forecastAxes = useMemo(
    () => drawnForecastAxes(board.columns, renderedLanes, cardStepDrawn),
    [board.columns, renderedLanes, cardStepDrawn],
  );
  // #3174: the viewer's own override right for the card in hand. The chips, the hover pill and the pickup
  // sentence all read it, so a Member who may not override is never told they can.
  const activeCardCanOverride = useMemo(
    () => activeCard != null && canOverride(overrideEligibility({
      // A previewed board reads as the previewed member (#3202), never as the admin looking at it.
      role: currentUser?.is_site_admin && !previewing ? "site_admin" : board.current_user_role,
      userId: currentUser?.id,
      allowAssigneeOverride: board.allow_assignee_override,
      card: activeCard,
    })),
    [activeCard, currentUser, board.current_user_role, board.allow_assignee_override, previewing],
  );
  const cellDrag = useMemo<CellDrag | null>(
    () => (activeCard ? { cardId: activeCard.id, height: pickupHeight, canOverride: activeCardCanOverride } : activeColumn || activeSwimlane ? { cardId: null, height: 40 } : null),
    [activeCard, pickupHeight, activeColumn, activeSwimlane, activeCardCanOverride],
  );
  const dropForecast = useDropForecast(board, activeCard?.id, forecastAxes.columns, forecastAxes.lanes);
  const gridTracks = useMemo<BoardTrack[]>(
    () => board.columns.map((col) => (isNarrowColumn(col.id) ? "narrow" : columnTrack(colWidths.get(col.id), showSubColumns && isGatedStage(col) ? stageSubColumns(col).length : false))),
    [board.columns, isNarrowColumn, colWidths, showSubColumns],
  );
  const gridTemplate = useMemo(() => boardGridTemplate(gridTracks), [gridTracks]);
  // #2931 — the commitment point's edge bar sits in the separator LEFT of the commitment column,
  // whose index in the full column list is also that separator's index (0 = the outer gutter, so
  // the first column needs no special case). Resolved from the FULL `board.columns`, so a stale uid
  // or a done column draws nothing; a column the viewer hid draws nothing either (its 40px stub is
  // not the column). A number, so SwimlaneRow's props stay stable.
  const commitmentColumnId = useMemo(
    () => resolveCommitmentColumn(board.columns, board.commitment_column_uid)?.id ?? null,
    [board.columns, board.commitment_column_uid],
  );
  const commitmentSepIndex = useMemo(() => {
    if (commitmentColumnId === null || hiddenColumnIds.has(commitmentColumnId)) return null;
    return board.columns.findIndex((c) => c.id === commitmentColumnId);
  }, [board.columns, commitmentColumnId, hiddenColumnIds]);
  // #2931 / #2952 — cards in progress at or past the commitment point, counted ONCE from the full
  // columns and the UNFILTERED cards (a filter never changes it), null when no point is set. The header
  // glyph's popover reads it, and the board stats line (#2952) reads the same number.
  const commitmentInProgress = useMemo(
    () => inProgressCount(board.columns, board.cards, board.commitment_column_uid),
    [board.columns, board.cards, board.commitment_column_uid],
  );
  const gridMinWidth = useMemo(() => boardGridMinWidth(gridTracks), [gridTracks]);
  // Each column track's floor, read by a separator drag (measureTrackLeftOf) to
  // keep the resized edge under the pointer when the min width holds the grid open.
  const gridTrackFloors = useMemo(() => gridTracks.map((gridTrack) => trackFloor(gridTrack)).join(" "), [gridTracks]);
  // Unrounded fr weights for the column-resize preview, so it computes the min width the commit will (#3378).
  const gridTrackWeights = useMemo(() => gridTracks.map((gridTrack) => trackFr(gridTrack)).join(" "), [gridTracks]);
  const bandSlots = useBoardViewWidthVar(scrollEl);
  // #2663 / #1851 — lane fields yield first: K comes from the width the visible values leave (one slot each).
  const laneBandSlots = Math.max(BAND_DEFAULT_COUNT, bandSlots - Math.min(bandValueDefinitions.length, COMPUTED_VALUE_BAND_VISIBLE));
  // #1851 — a band with values can wrap past --board-band-h, so the scroll padding reads the tallest band.
  // A fresh token whenever the set of mounted bands, or what they show, may have changed; lanes the lane
  // filter rules hide are not mounted, so clearing a rule must re-collect the bands that reappear (#3226).
  const bandLayoutKey = useMemo(() => ({}), [bandComputedValues, board.swimlanes, viewPrefs, filteredCardIds, renderHiddenSwimlaneIds]); // eslint-disable-line react-hooks/exhaustive-deps -- the deps are the trigger; the token carries no data
  useTallestBandVar(scrollEl, bandComputedValues !== null, bandLayoutKey);

  // Custom collision detection: restrict candidates by the type of item being dragged
  // so that cell droppables don't steal hits from col: or swim: sortable targets.
  const collisionDetection = useCallback<CollisionDetection>((args) => {
    const activeId = String(args.active.id);
    if (activeId.startsWith("swim:")) {
      return closestCenter({
        ...args,
        droppableContainers: args.droppableContainers.filter((c) => String(c.id).startsWith("swim:")),
      });
    }
    if (activeId.startsWith("col:")) {
      return closestCenter({
        ...args,
        droppableContainers: args.droppableContainers.filter(
          (c) => String(c.id).startsWith("col:") || String(c.id).startsWith("cell:") || c.id === "trash:column"
        ),
      });
    }
    // Card drag — restrict to cell: drop zones; col: and swim: headers are not valid card targets
    return closestCenter({
      ...args,
      droppableContainers: args.droppableContainers.filter((c) => String(c.id).startsWith("cell:")),
    });
  }, []);

  // What dropping a card into a cell would trip (#1150), strictest first. The
  // board's own state is the input, so the prediction matches the server's
  // rules (utils/placementLimits) but never replaces its answer.
  const getDropVerdict = useCallback(
    (cardId: number, column: Column, swimlane: Swimlane) => {
      const card = board.cards.find((c) => c.id === cardId);
      // #3651: taking back your own last move trips nothing, as in the drop forecast.
      if (!card || isOwnMoveBack(card, column.id, swimlane.id, board.class_of_service_field)) return [];
      return placementVerdict({
        flags: board, columns: board.columns, cards: board.cards, card, column, lane: swimlane,
        // #2656: a predicted Block or Hard entry refusal is a verdict too.
        entry: { customFieldDefinitions: board.custom_field_definitions, customFieldSets: board.custom_field_sets },
      });
    },
    [board],
  );

  // The Warn-mode drag sentence (#2656): a forward move into a Warn column the
  // card does not meet goes through and is flagged; say so, with no verdict.
  const entryWarnSentenceFor = useCallback(
    (cardId: number, column: Column, swimlane: Swimlane) => {
      const card = board.cards.find((c) => c.id === cardId);
      if (!card || entryMode(column) !== "warn" || !isForwardMove(board.columns, card.column, column)) return "";
      const unmet = unmetRequirements(card, column, swimlane, { customFieldDefinitions: board.custom_field_definitions, customFieldSets: board.custom_field_sets });
      return entryWarnSentence(column.name, unmet.length);
    },
    [board],
  );

  // Entry criteria a dragged card would meet in *column* (#1101): none when it
  // is already there. The memoized cells take it as a prop, so it changes only with the card in hand
  // (its live copy), not with every other card on the board (#3373).
  const cardInHand = activeCard ? board.cards.find((c) => c.id === activeCard.id) : undefined;
  const getEntryCriteria = useCallback(
    (cardId: number, column: Column) => (cardInHand?.id === cardId ? entryCriteriaFor(cardInHand, column) : []),
    [cardInHand],
  );

  // Send a drag-and-drop move and announce its outcome once known. Shared by
  // a plain drop and a drop confirmed through the entry checklist (#1101).
  const commitCardMove = (card: Card, targetColumnId: number, targetSwimlaneId: number, position: number, gatesPassed?: number) => {
    // The entry checklist can be open when the socket drops (#2325).
    if (movesPausedRef.current) {
      setDndAnnouncement("Move canceled, moves are paused while the board is offline");
      return;
    }
    const targetCol = board.columns.find((c) => c.id === targetColumnId);
    const targetSwim = board.swimlanes.find((s) => s.id === targetSwimlaneId);
    // onMoveCard (useBoard.moveCard) does its own optimistic update, rollback,
    // and visible error surfacing (moveError) on failure and never rejects. Only
    // announce the outcome once known: announcing "moved" up front told screen
    // reader users a failed move had succeeded (#1761).
    // Warn and record only (#1102 phase 1): onMoveCard raises the leave warning.
    const subName = gatesPassed !== undefined && targetCol ? stageSubColumns(targetCol)[gatesPassed]?.name : undefined;
    // The fifth argument only when a sub-column was chosen, so plain moves keep their call shape.
    const sent = gatesPassed === undefined
      ? onMoveCard(card.id, targetColumnId, targetSwimlaneId, position)
      : onMoveCard(card.id, targetColumnId, targetSwimlaneId, position, gatesPassed);
    void Promise.resolve(sent).then((outcome) => {
      if (outcome && outcome.ok === false) {
        // The move_failed / limit toast is announced assertively by the shared
        // toast region and already carries the cause; blank this status region
        // so the failure is read once (#1761, #2060).
        setDndAnnouncement("");
      } else if (targetCol && targetSwim) {
        setDndAnnouncement(`Card '${card.title}' moved to column '${targetCol.name}'${subName ? `, sub-column '${subName}'` : ""}, swimlane '${targetSwim.name}'`);
      }
    });
  };


  // Sub-columns as keyboard stops (#2327): the card menu's Move to… steps to
  // the neighboring sub-column through the same Move path, keeping the cell
  // (no column change, so no WIP check and no CardMovement on the server).
  const stepCardSubColumn = (card: Card, step: SubColumnStep) => {
    if (!cardActionEntries([card], cardActionContext).find((e) => e.id === "move")?.enabled) return;
    const col = board.columns.find((c) => c.id === card.column);
    const subs = stageSubColumns(col);
    if (!col || subs.length === 0) return;
    const from = cardSubColumnIndex(card, col);
    const to = step === "sub-previous" ? from - 1 : from + 1;
    if (to < 0 || to >= subs.length) return;
    void Promise.resolve(onMoveCard(card.id, card.column, card.swimlane, card.position, to)).then((outcome) => {
      if (outcome && outcome.ok === false) { setDndAnnouncement(""); return; }
      setDndAnnouncement(`Card '${card.title}' moved to sub-column '${subs[to].name}' in '${col.name}'`);
      focusCardSoon(card.id);
    });
  };

  // Keyboard reorder within a cell (#2327): the card menu's Move to… offers
  // "Move earlier / later in this cell" (no new shortcut keys). Same slots and
  // visible-neighbor rule as the phone peek sheet's steps (`cellOrderOf`), so a
  // step never passes a card the filter hides.
  const reorderCardInCell = (card: Card, step: ReorderStep) => {
    // The menu's own gate, re-read: the board may have gone offline since it opened.
    if (!cardActionEntries([card], cardActionContext).find((e) => e.id === "move")?.enabled) return;
    const order = cellOrderOf(board.cards, card, filteredCardIds, board.columns.find((c) => c.id === card.column));
    const position = step === "earlier" ? order.earlier : order.later;
    if (position === null) return;
    const place = step === "earlier" ? order.index : order.index + 2;
    void Promise.resolve(onMoveCard(card.id, card.column, card.swimlane, position)).then((outcome) => {
      // A refusal raises its own announced toast (#2060); say nothing twice.
      if (outcome && outcome.ok === false) { setDndAnnouncement(""); return; }
      setDndAnnouncement(`Card '${card.title}' moved to place ${place} of ${order.count} in its cell`);
      focusCardSoon(card.id);
    });
  };

  // Focus returns to the moved card after the checklist closes either way
  // (#1101). After the modal's own focus restore, which only acts when focus
  // would otherwise be lost.
  // A confirmed move re-renders the card in its new cell, so the element may
  // not exist yet: useFocusWhenPresent focuses it in a layout effect and watches
  // for a late mount instead of polling per frame (focus rule 3, #2632).
  const requestFocus = useFocusWhenPresent();
  const focusCardSoon = (cardId: number) => {
    requestFocus(() => document.querySelector<HTMLElement>(`[data-card-id="${cardId}"]`));
  };

  // #1219: a dropped card settles where it landed; DragOverlay's own fly-back would hide it for 250 ms.
  const settleCard = useCardSettle((id) => `[data-board-cell] [data-card-id="${id}"]`);
  // Kept after the drag ends: DragOverlay reads `dropAnimation` once the dragged item is already cleared.
  const [draggingCard, setDraggingCard] = useState(false);
  const handleDragStart = (e: DragStartEvent) => {
    clearSelection();
    const id = String(e.active.id);
    setDraggingCard(!id.startsWith("col:") && !id.startsWith("swim:"));
    if (id.startsWith("col:")) {
      const col = board.columns.find((c) => c.id === Number(id.slice(4))) ?? null;
      setActiveColumn(col);
      if (col) setDndAnnouncement(`Column '${col.name}' picked up`);
    } else if (id.startsWith("swim:")) {
      const swim = board.swimlanes.find((s) => s.id === Number(id.slice(5))) ?? null;
      setActiveSwimlane(swim);
      // The column-separator highlight must not sit under a lane drag's line (z-order, board-grid.md).
      setHoveredSepIndex(null);
      if (swim) setDndAnnouncement(`Swimlane '${swim.name}' picked up`);
    } else {
      // The card's pickup sentence carries the forecast (#2930), so the effect below says it once
      // the forecast for this card exists.
      setActiveCard(board.cards.find((c) => c.id === Number(id)) ?? null);
      // Measured in the page: dnd-kit fills active.rect.current.initial in a layout effect that runs
      // after onDragStart, so it is still null here. 40 when the card is not in the DOM (a test).
      const cardEl = document.querySelector<HTMLElement>(`[data-card-id="${Number(id)}"]`);
      setPickupHeight(Math.round(cardEl?.getBoundingClientRect().height ?? 0) || 40);
    }
  };

  // Pickup announcement (#2930): "Card 'T' picked up. 2 columns will refuse it." Once per pickup
  // (keyed on the card id): a socket update that recomputes the forecast mid-drag does not repeat it.
  const announcedPickupRef = useRef<number | null>(null);
  useEffect(() => {
    if (!activeCard) {
      announcedPickupRef.current = null;
      return;
    }
    if (announcedPickupRef.current === activeCard.id) return;
    announcedPickupRef.current = activeCard.id;
    const summary = summarizeForecast(dropForecast, forecastAxes.columns, forecastAxes.lanes, { column: activeCard.column, swimlane: activeCard.swimlane });
    setDndAnnouncement(cardPickupSentence(activeCard.title, forecastPickupClause(summary, dropForecast, activeCardCanOverride)));
  }, [activeCard, dropForecast, forecastAxes, activeCardCanOverride]);

  // One reset for every way a drag ends (drop, cancel, Escape, the paused-move cancel in
  // handleDragEnd): clears the drag state that the drop forecast, the hover highlight and the drag
  // overlay derive from, and the hover throttle. It does not touch the live region: each caller says
  // what happened after calling it.
  const resetDragState = () => {
    setActiveCard(null);
    setActiveColumn(null);
    setActiveSwimlane(null);
    setDragOverId(null);
    setOverLaneId(null);
    laneDropOrdinalRef.current = null;
    setHoveredSepIndex(null);
    if (dndHoverThrottleRef.current) {
      clearTimeout(dndHoverThrottleRef.current);
      dndHoverThrottleRef.current = null;
    }
  };

  const handleDragOver = (e: DragOverEvent) => {
    if (String(e.active.id).startsWith("swim:")) {
      // Lane drag (#2885): say the slot as the line shows it, only when the ordinal changes.
      const over = e.over ? String(e.over.id) : null;
      setOverLaneId(over);
      const target = laneDragOff ? null : laneDropTarget(String(e.active.id), over, renderedLanes);
      if (!target) {
        laneDropOrdinalRef.current = null;
      } else if (laneDropOrdinalRef.current !== target.ordinal) {
        laneDropOrdinalRef.current = target.ordinal;
        setDndAnnouncement(laneDropSentence(target));
      }
      return;
    }
    // Cells learn the over target as a prop (#2945); setState bails out while it is unchanged.
    setDragOverId(e.over ? String(e.over.id) : null);
    if (!e.over) return;
    const overId = String(e.over.id);
    if (!overId.startsWith("cell:")) return;
    const [, colId, swimId] = overId.split(":");
    const col = board.columns.find((c) => c.id === Number(colId));
    const swim = board.swimlanes.find((s) => s.id === Number(swimId));
    if (!col || !swim) return;
    // The cell's verdict (#1150): a keyboard drag hears what a pointer drag
    // sees as the drop ring, e.g. "Swimlane "Payouts" is at its WIP limit
    // (5/5), admins can override."
    const cardId = Number(e.active.id);
    const verdict = Number.isNaN(cardId) ? [] : getDropVerdict(cardId, col, swim);
    // Entry criteria (#1101) are read only when no limit blocks the drop: a
    // blocked move is refused before anyone would check them.
    const dragged = board.cards.find((c) => c.id === cardId);
    const criteria = verdict.length > 0 || !dragged ? [] : entryCriteriaFor(dragged, col);
    // #2656: a Warn column gives no verdict, but the live region still says
    // the move will be flagged.
    const warn = verdict.length > 0 || Number.isNaN(cardId) ? "" : entryWarnSentenceFor(cardId, col, swim);
    // #2656: "You can override." only for a viewer the server would let force this move.
    const viewerCanOverrideEntry = canOverride(overrideEligibility({
      role: currentUser?.is_site_admin && !previewing ? "site_admin" : board.current_user_role,
      userId: currentUser?.id,
      allowAssigneeOverride: board.allow_assignee_override,
      card: dragged ?? null,
    }));
    const suffix = verdict.length > 0
      ? `. ${verdict.map((element) => trippedLimitSentence(element, board.allow_assignee_override, viewerCanOverrideEntry)).join(" ")}`
      : (() => {
          const parts = [warn, criteria.length > 0 ? entryCriteriaSentence(col.name, criteria) : ""].filter(Boolean);
          return parts.length > 0 ? `. ${parts.join(" ")}` : "";
        })();
    // The throttle keeps a fast pointer drag from flooding the live region,
    // but it must never swallow a blocked cell's verdict, which is the only
    // non-visual carrier of the drop ring: a cell with a verdict always
    // announces (ux-review on #1150). Entry criteria are the only non-visual
    // carrier of the drop message the same way (#1101).
    if (dndHoverThrottleRef.current && verdict.length === 0 && criteria.length === 0 && !warn) return;
    if (dndHoverThrottleRef.current) clearTimeout(dndHoverThrottleRef.current);
    dndHoverThrottleRef.current = setTimeout(() => {
      dndHoverThrottleRef.current = null;
    }, 300);
    setDndAnnouncement(`Over column '${col.name}', swimlane '${swim.name}'${suffix}`);
  };

  // Escape (or a lost pointer) ends a drag with no drop. Without this the drag state stays set: every
  // lane stays collapsed under a lane drag, and the drag overlay stays on screen.
  const handleDragCancel = () => {
    const wasCard = activeCard !== null;
    resetDragState();
    setDndAnnouncement(wasCard ? "Move canceled, card returned to original position" : "Move canceled");
  };

  const handleDragEnd = (e: DragEndEvent) => {
    const { over, active } = e;
    const activeId = String(active.id);
    const draggedColumn = activeColumn;
    resetDragState();

    if (activeId.startsWith("col:")) {
      if (!over) return;
      const overId = String(over.id);

      // Dropped on trash zone — confirm before deleting
      if (overId === "trash:column" && draggedColumn) {
        setConfirmDeleteColumn(draggedColumn);
        return;
      }

      // Cells cover a larger area than column headers, so closestCenter may
      // resolve to "cell:{colId}:{swimlaneId}" — map back to the column id.
      let mappedOverId = overId;
      if (mappedOverId.startsWith("cell:")) {
        mappedOverId = `col:${mappedOverId.split(":")[1]}`;
      }
      if (activeId === mappedOverId) return;
      const oldIndex = board.columns.findIndex((c) => `col:${c.id}` === activeId);
      const newIndex = board.columns.findIndex((c) => `col:${c.id}` === mappedOverId);
      if (oldIndex === -1 || newIndex === -1) return;
      const reordered = arrayMove(board.columns, oldIndex, newIndex);
      // onColumnsReordered (useBoard.reorderColumns) does its own optimistic
      // update + rollback on failure and never rejects. Its rollback restores
      // the old order only, so the column just added stays (#2964).
      void onColumnsReordered(reordered.map((c) => c.id));
      return;
    }

    if (activeId.startsWith("swim:")) {
      if (!over) return;
      const overId = String(over.id);

      // Cells cover a larger area than swimlane sidebars, so closestCenter may
      // resolve to "cell:{colId}:{swimlaneId}" — map back to the swimlane id.
      let mappedOverId = overId;
      if (mappedOverId.startsWith("cell:")) {
        mappedOverId = `swim:${mappedOverId.split(":")[2]}`;
      }

      if (!mappedOverId.startsWith("swim:")) return;
      if (activeId === mappedOverId) return;
      // #2698 — while a lane sort is on the screen order is not the board
      // order, so a lane drag never writes positions (prompt: #2701). In My view (#2705) the drag
      // moves the lanes as shown, and commitDrag saves only the viewer's own order.
      if (laneDragOff) return;
      // The same helper as the drop line: it maps a cell to its lane, so a cell under the pointer
      // commits to the lane the line showed (the old read used the unmapped id).
      const target = laneDropTarget(activeId, overId, renderedLanes);
      if (!target) return;
      const lanes = laneSort.mine ? displayedLanes : board.swimlanes;
      const oldIndex = lanes.findIndex((s) => `swim:${s.id}` === activeId);
      const newIndex = lanes.findIndex((s) => `swim:${s.id}` === target.overId);
      if (oldIndex === -1 || newIndex === -1) return;
      const reordered = arrayMove(lanes, oldIndex, newIndex);
      // #2701 — the same save, Activity entry, toast and Undo as a keyboard move.
      laneReorder.commitDrag(Number(activeId.slice(5)), reordered.map((s) => s.id));
      return;
    }

    if (!over) {
      setDndAnnouncement("Move canceled, card returned to original position");
      return;
    }
    // A drag that started before the socket dropped must not land while moves are paused (#2325).
    if (movesPaused) {
      setDndAnnouncement("Move canceled, moves are paused while the board is offline");
      return;
    }
    // Guard: card drops must land on a cell: zone. col:/swim: zones are not valid targets for cards.
    // Without this, over.id like "col:3" causes swimId = undefined → NaN → null → backend 404.
    if (!String(over.id).startsWith("cell:")) {
      setDndAnnouncement("Move canceled, card returned to original position");
      return;
    }
    // A card drop that barely moved is no move, whatever the target (#2920). A touch long-press is a held drag released
    // where it started, and the target is not reliably the card's own cell: card drops pick it by closestCenter from
    // the card's center, so the top card of a tall cell can resolve to the cell above, and a drop into the own cell
    // commits at its end, which would reorder a card that is not last. Same slop as the long-press itself, so every
    // release that opens the summary is also one that moves nothing. A real drag is far past it: a mouse drag needs
    // 5 px just to start, and the board grid has no keyboard sensor (useDragSensors() without `keyboard`), so no
    // card drag ends a few pixels from where it began. This precedes the entry-confirm hold so it opens no checklist.
    if (Math.hypot(e.delta.x, e.delta.y) <= LONG_PRESS_SLOP_PX) {
      setDndAnnouncement("Move canceled, card returned to original position");
      return;
    }
    // A split cell's targets are its sub-columns: `cell:{col}:{lane}:{index}` (#2278).
    const [, colId, swimId, gateSeg] = String(over.id).split(":");
    const gatesPassed = gateSeg !== undefined ? Number(gateSeg) : undefined;
    const cardId = Number(activeId);
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) return;

    const targetColumnId = Number(colId);
    const targetSwimlaneId = Number(swimId);
    const targetCol = board.columns.find((c) => c.id === targetColumnId);
    const targetSwim = board.swimlanes.find((s) => s.id === targetSwimlaneId);

    const siblings = board.cards
      .filter((c) => c.column === targetColumnId && c.swimlane === targetSwimlaneId && c.id !== cardId);
    const endPosition = appendPosition(siblings);

    // Confirm on entry (#1101): hold the move for the checklist. A limit block
    // wins, in the same order the server applies: when the drop would trip a
    // limit, send it as is so the refusal raises MoveBlockedToast, and open
    // no checklist for a move that will not happen.
    if (
      targetCol && targetSwim && needsEntryConfirm(card, targetCol)
      && getDropVerdict(cardId, targetCol, targetSwim).length === 0
    ) {
      setPendingPolicyMove({ cardId, columnId: targetColumnId, swimlaneId: targetSwimlaneId, gatesPassed });
      return;
    }

    // A drop into the card's own sub-column within its own cell changes nothing.
    if (
      gatesPassed !== undefined && card.column === targetColumnId && card.swimlane === targetSwimlaneId
      && targetCol && cardSubColumnIndex(card, targetCol) === gatesPassed
    ) {
      setDndAnnouncement("Move canceled, card returned to original position");
      return;
    }
    // A drop into the card's own cell lands it last (endPosition): when it already is last, nothing changes. (A drop
    // that barely moved is caught above, #2920, wherever it resolved; this is a real drag within the own cell.)
    if (
      gatesPassed === undefined && card.column === targetColumnId && card.swimlane === targetSwimlaneId
      && siblings.every((c) => c.position < card.position)
    ) {
      setDndAnnouncement("Move canceled, card returned to original position");
      return;
    }
    commitCardMove(card, targetColumnId, targetSwimlaneId, endPosition, gatesPassed);
    settleCard(cardId);
  };

  // A held drop goes stale when, over the socket, its card or target column
  // disappears or the column stops asking for confirmation (#1101). Cancel it
  // rather than leave a checklist for a move that no longer applies.
  useEffect(() => {
    if (!pendingPolicyMove) return;
    const card = board.cards.find((c) => c.id === pendingPolicyMove.cardId);
    const target = board.columns.find((c) => c.id === pendingPolicyMove.columnId);
    if (card && target && needsEntryConfirm(card, target)) return;
    setPendingPolicyMove(null);
    setDndAnnouncement("Move canceled, the column or its policy changed");
    focusCardSoon(pendingPolicyMove.cardId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focusCardSoon only calls the stable requestFocus from useFocusWhenPresent; re-run only when the inputs to the check change
  }, [pendingPolicyMove, board.cards, board.columns]);

  const activeCount = countActiveFilters(effectiveFilters);
  // #2696 — "N of M cards" while a filter is active. Beside the Filters button on a desktop; on a phone it is its
  // "Your view" line under the toolbar ends with it (#2697, #2711), with the filter bar open or hidden.
  const filterResultCount = useMemo(() => (activeCount > 0 && panelFilteredCardIds !== null
    ? { shown: panelFilteredCardIds.size, total: board.cards.filter((c) => !c.archived_at).length }
    : null), [activeCount, panelFilteredCardIds, board.cards]);

  const hiddenCount = panelFilteredCardIds !== null
    ? board.cards.filter((c) => !c.archived_at).length - panelFilteredCardIds.size
    : 0;

  // Overflow menu items are computed unconditionally — the memo must sit above
  // the early-return branches for summary/history/analytics views so the hook
  // order stays stable across re-renders.
  // #2891: the card section switches every card face on this board reads.
  // Memoized on the map (and above the view early returns, hook order): a fresh
  // object each render would change the context value and re-render every
  // CardItem past its memo.
  // #2887: cards show weight only while a limit that uses it is enforced (columns already loaded).
  const weightLimitActive = useMemo(
    () => hasActiveWeightLimit(
      { enforce_wip_limits: board.enforce_wip_limits, enforce_wip_hard: board.enforce_wip_hard, enforce_weight_limits: board.enforce_weight_limits },
      board.columns,
      board.swimlanes,
    ),
    [board.enforce_wip_limits, board.enforce_wip_hard, board.enforce_weight_limits, board.columns, board.swimlanes],
  );
  // #3233: on a phone the board menu (Board actions) carries View › Show column rules too, as the #3174 spec puts it at
  // 390. Non-admins only, like the View item (admins always see the rules, so they get no switch). #3534: and only
  // where the pills are drawn (`columnRulesDrawn`: Board tab, Cards mode); on Summary or Analytics it changed nothing.
  // Read as primitives (switchProps is a new object each render) so the memo below holds.
  const rulesSwitchOn = columnRules.switchProps ? columnRules.switchProps.checked : null;
  const rulesSwitchLocked = columnRules.switchProps?.locked === true;
  const rulesSwitchChange = columnRules.switchProps?.onChange;
  // #3336 — who is offered "Add column…" (Board actions ⋮, every width) and the ⌘K "Add column…" / "Add swimlane…"
  // commands: an admin who can write (not maintenance mode, not Preview as…), on the Board tab's grid. Children and
  // Matrix mode draw no column grid. A board with no columns qualifies: the dialogs apply there too.
  const canAddStructure = view === "board" && isAdmin && canEdit && cardsShown;
  // The palette lives in the shell and cannot open these dialogs itself; published as page commands (#3024), so it
  // inherits the "Close the open dialog first" guard and the focus handoff.
  useEffect(() => {
    if (!canAddStructure) return;
    return publishPageActions([
      { id: "add-column", label: "Add column…", onBoard: true, run: () => openAddColumn() },
      { id: "add-swimlane", label: "Add swimlane…", onBoard: true, run: () => { setInsertSwimlanePosition(null); setShowAddSwimlane(true); } },
    ]);
  }, [canAddStructure, openAddColumn]);
  const overflowItems: OverflowItem[] = useMemo(() => {
    const items: OverflowItem[] = [];
    if (isPhone && columnRulesDrawn && rulesSwitchOn !== null && rulesSwitchChange) {
      items.push({
        id: "show-column-rules",
        label: "Show column rules",
        toggle: true,
        checked: rulesSwitchLocked || rulesSwitchOn,
        disabled: rulesSwitchLocked,
        disabledReason: COLUMN_RULES_LOCKED_REASON,
        onSelect: () => rulesSwitchChange(!rulesSwitchOn),
      });
    }

    // #2763: the menu holds only what the toolbar does not show. Export and Board settings stay labeled
    // toolbar buttons (#2435), so their #2450 copies are gone on a desktop; Full history replaces the History tab.
    // #2907: a phone toolbar shows neither (at 320px, offline, they left the view tab strip 0px wide), so there
    // the menu is where they live. Same gating as the toolbar buttons: canExport, isAdmin.
    // #3122: Board actions ⋮ holds the board-wide actions at every width, now that the toolbar's labeled Export and
    // Settings buttons are gone: Board settings (admins), Export board (when export is allowed), then Full history and
    // Keyboard shortcuts. Rename board (admins) comes first, and it is the only rename path (the pencil beside the
    // name was removed by owner decision, 2026-12-13).
    if (isAdmin && onRenameBoard) {
      items.push({
        id: "rename-board",
        label: "Rename board",
        icon: RenameIcon,
        onSelect: onRenameBoard,
      });
    }
    // #3527: defaults to just before the trailing done columns. The toolbar's "+ Column" is gone; this, ⌘K and the column menu are the keyboard paths.
    if (canAddStructure) {
      items.push({
        id: "add-column",
        label: "Add column…",
        icon: AddColumnIcon,
        onSelect: () => openAddColumn(),
      });
    }
    if (isAdmin) {
      items.push({
        id: "board-settings",
        label: "Board settings",
        icon: SettingsIcon,
        shortcut: formatShortcut({ mod: true, key: "," }),
        onSelect: () => setShowSettings(true),
      });
    }
    if (canExport) {
      items.push({
        id: "export-board",
        label: "Export board",
        icon: ExportIcon,
        shortcut: formatShortcut({ mod: true, shift: true, key: "E" }),
        onSelect: () => setShowExport(true),
      });
    }
    if (canPreview && !previewing) {
      items.push({
        id: "preview-as-member",
        label: "Preview as a member…",
        icon: PreviewIcon,
        onSelect: () => setShowPreviewPicker(true),
      });
    }
    items.push({
      id: "full-history",
      label: "Full history",
      icon: HistoryIcon,
      separatorBefore: items.length > 0,
      shortcut: singleKeys ? "H" : undefined,
      onSelect: () => setViewRef.current("history"),
    });
    items.push({
      id: "shortcuts",
      label: "Keyboard shortcuts",
      icon: ShortcutsIcon,
      shortcut: singleKeys ? "?" : undefined,
      onSelect: () => {
        setShowShortcuts(true);
      },
    });

    return items;
    // setView is read through setViewRef, so the memo never holds a stale copy (see setViewRef); the state
    // setters are stable.
  }, [canExport, isAdmin, onRenameBoard, canPreview, previewing, isPhone, columnRulesDrawn, rulesSwitchOn, rulesSwitchLocked, rulesSwitchChange, canAddStructure, openAddColumn, singleKeys]);

  // Screen-reader-only announcement for card-action results that change the
  // board in view (#2059); every other result is a toast (#2107). Rendered by
  // EVERY view branch below. Always mounted so the text swap is announced.
  // The Lanes control (#2698) also owns the lane-filter notice's visible copy, so a phone shows one status line (#2702).
  const laneOrderShown = view === "board" && !ownView && board.columns.length > 0 && board.swimlanes.length > 1;
  // #2711 — the one line that says this viewer's board differs from the shared one, and why. Children mode ignores
  // sort and filters; Matrix draws no quick filters, so they (and the stale chip) hide nothing there.
  const yourViewShown = view === "board" && !ownView;
  const staleColumnName = matrixMode ? null : staleFilterColumnName;
  const unmetColumnName = matrixMode ? null : unmetFilterColumnName;
  const viewFrozenAt = laneSort.urlSort ? liveLanes.frozenAt : null;
  const yourView = useMemo(() => (yourViewShown ? describeBoardView({
    sort: laneSort.urlSort,
    sortOptions: laneSort.options,
    frozenTime: viewFrozenAt ? formatFrozenTime(viewFrozenAt) : null,
    filters: effectiveFilters,
    savedFilter: appliedFilter,
    quickFilters: matrixMode ? [] : showChips,
    staleColumnName,
    unmetColumnName,
    phoneCount: isPhone ? filterResultCount : null,
    linked: viewChanged ? undefined : linked,
  }) : null), [yourViewShown, laneSort.urlSort, laneSort.options, viewFrozenAt, effectiveFilters, appliedFilter, matrixMode, showChips, staleColumnName, unmetColumnName, isPhone, filterResultCount, viewChanged, linked]);
  const pressedClear = useRef<{ button: HTMLButtonElement; target: "lanes" | "filters" } | null>(null);
  const clearYourView = (button: HTMLButtonElement) => {
    if (!yourView) return;
    pressedClear.current = { button, target: yourView.focusTarget };
    // "Hide lanes with no matching cards" is a lane setting, not a filter: it stays (#2214).
    const laneFilter = withHideUnmatched(undefined, filters.laneFilter?.hideUnmatched === true);
    changeWithUndo(laneFilter ? { ...EMPTY_FILTER, laneFilter } : EMPTY_FILTER, yourView.undoMessage, { view: { sort: null, showChips: [] } });
    // The column filter chip is a glance, not part of the view: cleared, and not brought back by Undo. In Matrix
    // view it is only held (#3495), like the quick filters, so a Clear there leaves it.
    if (!matrixMode) setColumnFilter(null);
    laneSort.dismissNotice();
  };
  // Clear unmounts its own button once the URL commits, which can be a render later than the filters. Focus then goes
  // to the control that owns what was cleared, unless the person has already moved on.
  useEffect(() => {
    const pressed = pressedClear.current;
    if (!pressed || pressed.button.isConnected) return;
    pressedClear.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const lanes = pressed.target === "lanes" ? document.querySelector<HTMLElement>('[data-testid="lanes-menu-trigger"]') : null;
    if (lanes) lanes.focus();
    else focusFiltersTrigger();
  });
  const yourViewLine = yourView ? <YourViewIndicator view={yourView} onClear={clearYourView} /> : null;
  const cardActionNotice = (
    <div className="sr-only">
      <p role="status" aria-live="polite" aria-atomic="true" data-testid="card-action-status">{cardActionAnnouncement}</p>
      <p role="status" aria-live="polite" aria-atomic="true" data-testid="bulk-lane-status">{bulkAnnouncement}</p>
    </div>
  );

  // #3123: the desktop Board-tab toolbar's measured give-way step (0 = nothing given up). The key carries the quick-filter
  // set too: turning a chip on widens the count ("Showing X of N · Clear"), and Clear must let the recorded widths go. Called before the per-tab
  // early returns; only the Board tab on a desktop draws the measured row, so every other state reads 0.
  const giveWayStep = useToolbarGiveWay(
    controlsRowEl,
    view === "board" && !isPhone,
    // Not chromeCollapsed (#3123 regression-check): a content-key change clears the hook's step-back memory, so at
    // step 4 a scroll collapse stepped back to 3 and unmounted the tabs' own line mid-collapse, which tore down the
    // #2927 scrollTop compensation with it and the cards jumped by the line's height. Board ▾ is narrower than the
    // tabs it replaces, and a widening on expand is caught by the ResizeObserver, so the step needs no key change.
    `${view}|${currentLayout}|${childBoards ? childBoards.count ?? "some" : "none"}|${board.swimlanes.length}|${board.columns.length}|${activeCount}|${isAdmin}|${showChips.join(",")}`,
  );
  // #2763 tier 1: the board-wide controls render on EVERY tab (Board, Lens, Summary, Analytics and the full
  // history view), so the Activity drawer, the Export and Settings modals and the shortcuts overlay they open are
  // built here, above the per-tab branches, and every branch mounts them. Before, only the Board branch mounted
  // them, and on the other tabs the toolbar held the view tabs alone.
  // #2763, #3122: one name in both states, "Activity", matching its visible label; aria-pressed carries
  // open/closed. The drawer still holds the Full history entry point. It is also the tour's history step.
  // #3126: on a phone board page Activity and ⋮ are portaled apart (Activity to the end of the header's line 2, ⋮ to
  // the end of line 1), so each is its own element.
  const activityButton = (
      <Tooltip content={`Activity (${formatShortcut({ mod: true, key: "\\" })})`}>
        <button type="button"
          ref={activityButtonRef}
          data-focus-key="activity"
          onClick={() => setDrawerOpen((v) => !v)}
          aria-pressed={drawerOpen}
          aria-label="Activity"
          aria-keyshortcuts={formatAriaKeyshortcuts({ mod: true, key: "\\" })}
          data-tour-step="history"
          className={`inline-flex items-center justify-center gap-1.5 h-9 px-2.5 max-[899px]:px-0 max-[899px]:w-9 max-[599px]:h-11 max-[599px]:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 text-sm rounded transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
            drawerOpen ? "text-info-on-tint bg-info/10" : "text-fg-secondary hover:text-fg hover:bg-surface-hover"
          }`}
        >
          {ActivityDrawerIcon}
          {/* Icon-only below 900px (#2333, #3122); the text stays in the DOM as the accessible name. */}
          <span className="max-[899px]:sr-only">Activity</span>
        </button>
      </Tooltip>
  );
  const boardActionsMenu = (
    <div className="relative shrink-0">
      <OverflowMenu
        triggerFocusKey="board-actions"
        // #3126: no Keyboard shortcuts item on phones (no keyboard to use them with).
        items={isPhone ? overflowItems.filter((item) => item.id !== "shortcuts") : overflowItems}
        showDot={!overflowSeen}
        onDismissDot={markOverflowSeen}
        externalOpen={overflowOpen}
        onExternalOpenChange={setOverflowOpen}
        coarseTarget
        // #3122: attached to its trigger in the header (8px gap, notch, open tint), left-aligned.
        align="left"
        attached
        // #3126: on a phone ⋮ opens the shared bottom sheet, with no shortcut hint in its footer. #3253: the sheet
        // follows the board scope (below 600px), the same check as `isPhone` here, so its items and footer match it.
        phoneSheetTitle="Board actions"
        phoneScope="board"
        triggerAriaKeyshortcuts={isPhone || !singleKeys ? undefined : "."}
        footer={isAdmin ? (isPhone || !singleKeys ? undefined : "Opens with . from anywhere on the board.") : "Rename and Board settings are for board admins."}
      />
      {movedNote?.key === "moved_board_actions" && !overflowOpen && boardActionsMovedText(overflowItems, isPhone) !== null && (
        <MovedHereNote
          id="moved_board_actions"
          text={boardActionsMovedText(overflowItems, isPhone) ?? ""}
          phone={isPhone}
          onDismiss={() => firstMeet.retire("moved_board_actions")}
        />
      )}
    </div>
  );
  const tierOneButtons = (
    <>
      {activityButton}
      {boardActionsMenu}
    </>
  );
  const liveStatus = (
      <BoardConnectionStatus
        boardId={board.id}
        hideWhenHealthyOnPhone
        // #3126: in the phone header's line 2, Live is always drawn, dot and word.
        keepHealthyOnPhone={actionsInHeader}
        iconOnlyOnPhone={!actionsInHeader}
        // A phone hides the healthy status; `contents` keeps its empty wrapper from taking a flex gap in the one
        // row, where 4px decides whether the Board tab fits at 320px (#2395).
        className={actionsInHeader ? "min-[600px]:mr-1" : "min-[600px]:mr-1 max-[599px]:contents"}
        status={socketStatus}
        reconnectAttempt={socketReconnectAttempt}
        reconnectingLabel="Offline"
        onRefresh={silentReload}
        // The live region lives outside the tabs row, which is aria-hidden and inert while collapsed (#2927).
        liveRegionHost={liveRegionHost}
      />
  );
  const activityDrawer = drawerOpen && (
    <BoardActivityDrawer
      feed={drawerFeed.entries}
      historyStatus={savedActivity.status}
      onRetryHistory={savedActivity.retry}
      truncated={savedActivity.truncated || drawerFeed.truncated}
      onRestoreBoardOrder={isAdmin ? saveBoardOrder.openRestore : undefined}
      cardFilter={activityCard ? { ...activityCard, onRemove: () => setActivityCard(null) } : undefined}
      onClose={() => setDrawerOpen(false)}
      // Keep every other param: the lane sort (lsort*) survives a view switch (#2698).
      onOpenHistory={() => { setDrawerView(null); setSearchParams((prev) => { prev.set("view", "history"); return prev; }, { replace: true }); }}
      tab={drawerView ?? "recent"}
      onTabChange={setDrawerView}
      archivedContent={
        <ArchivedCardsPanel
          board={board}
          onClose={() => setDrawerView(null)}
          onUnarchived={(card) => { onCardUnarchived(card, true); }}
          currentUser={currentUser}
          subscribeCardEvents={subscribeCardEvents}
        />
      }
    />
  );
  const boardWideOverlays = (
    <>
    {showPreviewPicker && (
      <PreviewAsDialog
        boardId={board.id}
        members={board.members}
        ownerId={board.owner?.id}
        callerId={currentUser?.id}
        onClose={() => setShowPreviewPicker(false)}
        onStarted={(d) => { setShowPreviewPicker(false); setShowSettings(false); setPreview(d); }}
      />
    )}
    {showSettings && (
      <SectionErrorBoundary section="Board settings" onDismiss={closeSettings}>
      <BoardSettingsModal
        board={board}
        // #3492: the pointer that opened Settings is gone once the switch is on; focus the checklist heading instead.
        restoreFocusTo={() => document.querySelector<HTMLElement>("[data-card-checklist-toggle]")}
        isAdmin={isAdmin}
        onPreviewAsMember={canPreview ? () => setShowPreviewPicker(true) : undefined}
        computedValues={computedValues}
        summaryWidgetsOpenAdd={summaryWidgetsOpen.openAdd}
        summaryWidgetsEditId={summaryWidgetsOpen.editId}
        onSummaryWidgetSelfRemove={onSummaryWidgetSelfRemove}
        bandSlots={laneBandSlots}
        onFieldSetsUpdated={onFieldSetsApplied}
        onClose={closeSettings}
        initialTab={settingsInitialTab}
        initialSwimlaneId={settingsSwimlaneId}
        initialEntryColumnId={settingsEntryColumnId}
        initialStaleColumnId={settingsStaleColumnId}
        initialSetting={settingsInitialSetting}
        focusFirstStoppedWebhook={webhookDeepLink}
        webhookTakeOverReturn={webhookTakeOverReturn}
        webhookChange={webhookChange}
        webhookReconnectSignal={socketReconnectSeq}
        webhookSocketStatus={socketStatus}
        currentUserHasPassword={currentUser?.has_usable_password !== false}
        viewPrefs={viewPrefs}
        onToggleHiddenColumn={toggleHiddenColumn}
        onToggleHiddenSwimlane={toggleHiddenSwimlane}
        onBoardDeleted={onBoardDeleted}
        onBoardDeleting={() => { selfDeletingRef.current = true; }}
        onBoardDeleteFailed={() => { selfDeletingRef.current = false; }}
        currentUserId={currentUser?.id ?? null}
        onDeleteForbidden={silentReload}
        onUpdateBoardSettings={onUpdateBoardSettings}
        onShowChildCards={() => { closeSettings(); setFilters({ ...effectiveFiltersRef.current, parentFilter: "any" }, "board"); }}
        onMergeBoardFields={mergeBoardState}
        cardDensityOverride={cardDensityOverride}
        onSetCardDensityOverride={setCardDensityOverride}
        densityPresetSource={boardPreset.densitySource}
        effectiveCardDensity={effectiveCardDensity}
        gitLensEnabled={gitLensEnabled}
        lensConnection={lensConnection}
        onManageLens={() => { closeSettings(); setShowLensModal(true); }}
        onFieldsUpdated={onCustomFieldDefinitionsApplied}
        onSwimlaneFieldsUpdated={onSwimlaneFieldDefinitionsApplied}
        onUpdateSwimlane={onSwimlaneUpdated}
        demoMode={demoMode}
        currentUserIsSiteAdmin={currentUser?.is_site_admin === true}
        inviteReloadSignal={inviteReloadSignal}
        onMembersAdded={reloadForMemberFlag}
        // #1935: share-link state (never the token) back into board state.
        onShareChanged={mergeBoardState}
        shareLinkIssuedAt={shareLinkIssuedAt}
        onColumnUpdated={onOwnColumnUpdated}
      />
      </SectionErrorBoundary>
    )}
  
    {showLensModal && isAdmin && gitLensEnabled && (
      <LensConnectionModal
        boardId={board.id}
        connection={lensConnection}
        onSaved={(conn) => { setLensConnection(conn); setShowLensModal(false); }}
        onRemoved={() => {
          setLensConnection(null);
          setShowLensModal(false);
          // No explicit view fallback needed: clearing the connection flips
          // showLensTab false, and the effect above redirects lens → board.
        }}
        onClose={() => setShowLensModal(false)}
      />
    )}
  
    {showShortcuts && (
      <KeyboardShortcutsOverlay
        onClose={() => setShowShortcuts(false)}
        onRestartTour={currentUser ? async () => {
          await replayTour();
          // The tour mounts on the Board tab only, and the overlay opens from every tab (#2763).
          setViewRef.current("board");
          setShowShortcuts(false);
        } : undefined}
        showLens={showLensTab}
        canOpenSettings={isAdmin}
        canExport={canExport}
        canSwitchShowAs={!isPhone && boardLayouts.length > 1}
        hasChildrenMode={childrenModeAvailable}
        hasMatrix={matrixAvailable}
        hasRelations={relationsAvailable}
      />
    )}
  
    {/* CommandPalette is owned by GlobalCommandPalette at the BoardPage /
        shell level. BoardView consumes its events via the window listener
        registered above (visiban:open-card / filter-my-cards / show-history /
        open-settings / open-shortcuts). See #869. */}
  
    {showExport && (
      <BoardExportModal
        boardId={board.id}
        onClose={() => setShowExport(false)}
      />
    )}
    </>
  );
  // The tab shell every non-Board branch shares: the tabs row over the tab's content, which the Activity drawer
  // overlays as it does the board grid. The board-wide controls are Live, then the borderless Activity, then Board
  // actions ⋮ (#3122): portaled into the board header on a desktop board page, after the tabs on a phone (where Live
  // shows only when the connection is not healthy, hideWhenHealthyOnPhone) or when there is no page header.
  const tierOneControls = (
    <div data-testid="board-actions" className="flex items-center gap-1 max-[899px]:gap-0.5 shrink-0">
      {liveStatus}
      {tierOneButtons}
    </div>
  );
  // #3122: in the board header row on a desktop board page (a portal keeps their state, handlers and overlays here).
  // #3126: a phone board page splits them across the two-line header's slots, in drawn order: ⋮ ends line 1, Live
  // follows star and health on line 2, Activity ends line 2 (after Notifications). DOM order is then the Tab order.
  const phoneSplit = actionsInHeader && isPhone && phoneHeaderSlots.live && phoneHeaderSlots.activity ? phoneHeaderSlots : null;
  const tierOneRight = actionsInHeader && boardHeaderSlot
    ? phoneSplit
      ? (
        <>
          {createPortal(boardActionsMenu, boardHeaderSlot, "board-actions")}
          {createPortal(liveStatus, phoneSplit.live as HTMLElement, "live")}
          {createPortal(activityButton, phoneSplit.activity as HTMLElement, "activity")}
        </>
      )
      : createPortal(tierOneControls, boardHeaderSlot)
    : tierOneControls;
  // The card sheet's ways out to the board (#2905), shared by both of its hosts (the Analytics view and the board).
  const openCardSections = isAdmin ? () => { setSettingsInitialTab("cards"); setShowSettings(true); } : undefined;
  const openBoardHistory = () => {
    // The full history is the `?view=history` view, the same entry as the H key (showHistory); it unmounts the sheet, so a held description asks first.
    const openHistory = () => { setSelectedCard(null); setViewRef.current("history"); };
    if (descriptionDraftBlocks(openHistory)) return;
    openHistory();
  };
  const showCardInRelations = (cardId: number) => {
    const open = () => { setSelectedCard(null); setPeekCardId(null); openRelationsAtRef.current(cardId); };
    if (cardDraftBlocks(open)) return;
    open();
  };
  // `withTierOne` false drops the board-wide controls: Summary and Analytics on a phone draw none, as before #2763
  // (the tab's content needs the width; the strip alone fits the 320px row).
  const tabShell = (content: React.ReactNode, tabControls?: React.ReactNode, withTierOne = true) => (
    <PeopleContext.Provider value={people}>
    <div className="relative flex-1 flex flex-col min-h-0">
      <nav ref={toolbarNavRef} aria-label="Board toolbar" className="shrink-0 bg-surface border-b border-line">
        {/* From 600px this row matches the Board view's (padding and height), and on a phone its padding (#3257), so the tabs do not move between views. */}
        <div data-testid="board-toolbar" className={`min-h-10 min-[600px]:min-h-12 min-[600px]:[@media(pointer:coarse)]:min-h-14 min-[600px]:py-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 px-3 max-[599px]:px-4 max-[599px]:gap-x-1 ${tabControls ? "" : "max-[599px]:flex-nowrap"}`}>
          <ViewTabStrip view={view}>
            <ViewToggle view={view} onChange={setView} showLens={showLensTab} deemphasizeBoard={deemphasizeBoardTab} />
          </ViewTabStrip>
          <div className="flex-1 max-[599px]:hidden" />
          {/* On a phone the tab's own controls take a full row under tier 1, so they come last in the DOM too (#2861). */}
          {!isPhone && tabControls}
          {(withTierOne || actionsInHeader) && tierOneRight}
          {isPhone && tabControls}
        </div>
      </nav>
      {cardActionNotice}
      <div className="relative flex-1 flex flex-col min-h-0">
        {content}
        {activityDrawer}
      </div>
      {boardWideOverlays}
    </div>
    </PeopleContext.Provider>
  );

  // Lens view — read-only GitHub/GitLab issue mirror. If the tab disappears
  // while it's active (flag flipped off, or connection removed), fall back to
  // the board view rather than rendering a dead tab.
  if (view === "lens") {
    // The fallback-to-board redirect is handled by the effect above; render
    // nothing for the frame before the URL updates.
    if (!showLensTab || !lensConnection) {
      return null;
    }
    // Shared tier 1 (#2302, #2763): the same structure as the board's toolbar, so switching tabs does not shift the
    // tabs and the row never scrolls sideways. The Lens toolbar sits between the tabs and the board-wide controls.
    return tabShell(<>
        <SectionErrorBoundary section="Lens">
          <LensView
            boardId={board.id}
            connection={lensConnection}
            cardLayout={cardLayout}
            showFilters={lensShowFilters}
            onHideFilters={() => { setLensShowFilters(false); focusFiltersTrigger(); }}
            onLaneCountChange={setLensLaneCount}
          />
        </SectionErrorBoundary>
      </>, (
        <div className="contents max-[599px]:block max-[599px]:w-full">
              <SectionErrorBoundary section="Lens">
                <LensToolbar
                  connection={lensConnection}
                  cardLayout={cardLayout}
                  onToggleLayout={() => setCardLayout(cardLayout === "compact" ? "expanded" : "compact")}
                  showFilters={lensShowFilters}
                  onToggleFilters={() => setLensShowFilters((v) => !v)}
                  laneCount={lensLaneCount}
                />
              </SectionErrorBoundary>
            </div>
      ));
  }

  if (view === "summary") {
    return (
      tabShell(<>
        <SectionErrorBoundary section="Summary">
          <SummaryView
            boardId={board.id}
            columns={board.columns.map((c) => c.name)}
            onOpenSwimlane={(swimlaneId) => openBoardSlice({ swimlaneId })}
            before={
              <SummaryWidgets
                board={board}
                definitions={summaryValueDefinitions}
                definitionsFailed={computedValues.failed}
                results={summaryResults.results}
                resultsFailed={summaryResults.failed}
                retrying={summaryRetrying}
                onRetry={onRetrySummary}
                changed={summaryResults.changed}
                filterActive={valuesFilterActive}
                filterUnavailable={valuesFilterUnavailable}
                resultCount={filteredCardIds === null ? null : { shown: filteredCardIds.size, total: liveCardIds.length }}
                onClearFilter={clearSummaryFilter}
                isAdmin={isAdmin}
                onOpenSettings={openSummaryWidgetSettings}
                removed={summaryWidgetRemoved}
              />
            }
          />
        </SectionErrorBoundary>
      </>, undefined, !isPhone)
    );
  }

  // Analytics and History open the card sheet over themselves, so closing it leaves you where you were.
  const openCardOverTab = (cardId: number) => {
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) return;
    const open = () => { clearSelection(); setSelectedCard(card); setHistorySheet(view === "history"); };
    if (card.id !== selectedCard?.id && cardDraftBlocks(open)) return;
    open();
  };
  const tabCardSheet = () => selectedCard && (
    <SectionErrorBoundary section="Card detail" key={selectedCard.id} onDismiss={() => setSelectedCard(null)}>
      <CardDetail
        // Remount on card change (#449). CardDetail seeds localCard and its
        // collapsible-section state from useState(card) initializers. Its only
        // prop-sync is a version-keyed effect for the Move popover and the
        // card's location (#1773), so without a key, opening a different card from
        // a relation row would render the previous card's title, weight and
        // relations while the new card's data loads.
        key={selectedCard.id}
        card={liveSelectedCard ?? selectedCard}
        board={board}
        onOpenCardSections={openCardSections}
        childCardsPointer={childCardsPointer}
        onOpenBoardHistory={openBoardHistory}
        onShowRelations={() => showCardInRelations(selectedCard.id)}
        onClose={() => setSelectedCard(null)}
        onDeleted={(id) => { onCardDeleted(id); setSelectedCard(null); }}
        onUpdated={onCardDetailUpdated}
        onArchived={(id) => { onCardArchived(id); setSelectedCard(null); showArchiveToast(); }}
        // Forward every argument: the fifth, gatesPassed, is the chosen sub-column stop (#1102).
        onMoveCard={async (...args) => onMoveCard(...args)}
        onForceMoveCard={(...args) => forceMoveCardTo(...args)}
        onEntryFillIn={onEntryFillIn}
        movesPaused={movesPaused}
        // Phone only (#2359): the summary's reorder, in the detail panel a tap opens (#2358).
        cellOrder={isPhone ? cellOrderOf(board.cards, liveSelectedCard ?? selectedCard, filteredCardIds, board.columns.find((c) => c.id === (liveSelectedCard ?? selectedCard)?.column)) : undefined}
        // Previous / Next (Alt+↑ / Alt+↓, #2905): the visible cards in board order.
        adjacentCardIds={computeAdjacentCardIds(board.cards, board.columns, renderedLanes, liveSelectedCard ?? selectedCard, filteredCardIds, cardStepDrawn)}
        stepFocus={sheetStep && sheetStep.cardId === (liveSelectedCard ?? selectedCard)?.id ? sheetStep.via : null}
        userDateFormat={userDateFormat}
        userTimeFormat={userTimeFormat}
        userTimezone={userTimezone}
        currentUser={currentUser}
        closeEditorOnEnter={closeEditorOnEnter}
        refreshSignal={cardDetailRefreshTick}
        childrenRefreshSignal={childrenRefreshTick}
        extensionRefreshSignal={extensionRefreshTick}
        blockFormRequest={blockFormRequest}
        tabRequest={tabRequest}
        backToParentId={childrenNav?.cardId === selectedCard.id ? childrenNav.fromParent : null}
        backScroll={childrenNav?.cardId === selectedCard.id ? childrenNav.fromScroll : null}
        focusChildId={childrenNav?.cardId === selectedCard.id ? childrenNav.focusChild : null}
      />
    </SectionErrorBoundary>
  );

  if (view === "history") {
    return (
      tabShell(<>
        <SectionErrorBoundary section="History">
          <HistoryView board={board} urlSource={{ searchParams, setSearchParams }} currentUser={currentUser} onOpenCard={openCardOverTab} cardOpen={historySheet} />
        </SectionErrorBoundary>
        {historySheet && tabCardSheet()}
      </>)
    );
  }

  if (view === "analytics") {
    return (
      tabShell(<>
        <SectionErrorBoundary section="Analytics">
          <AnalyticsView
            boardId={board.id}
            urlSource={{ searchParams, setSearchParams }}
            currentUserRole={board.current_user_role}
            onEditThresholds={isAdmin && !demoMode ? openStalenessSetting : undefined}
            onOpenCard={openCardOverTab}
            swimlanes={board.swimlanes}
            labels={board.labels}
            columns={board.columns}
            customFields={board.custom_field_definitions}
            boardName={board.name}
            timeZone={board.time_zone}
            commitmentColumnName={resolveCommitmentColumn(board.columns, board.commitment_column_uid)?.name ?? null}
            // The server 400s on an admin-only grouping field for a non-admin, so offer
            // exactly the fields the lane filter offers (same helper, same rule).
            // The lane filter's built-ins (#2336) are text, never a grouping field.
            swimlaneFields={laneFields.flatMap((f) => (typeof f.id === "number" && (f.field_type === "dropdown" || f.field_type === "checkbox") ? [{ id: f.id, name: f.name }] : []))}
            onGoToBoard={openBoardSlice}
          />
        </SectionErrorBoundary>
        {tabCardSheet()}
      </>, undefined, !isPhone)
    );
  }

  // Primary click on the Collapse split button performs the dominant action —
  // if anything is expanded, collapse all; otherwise, expand all. Preserves
  // the 1.0 single-button behavior so muscle memory is not disturbed.
  // Rendered in the card-layout tooltip and in the overflow-menu label so the
  // chord display stays consistent with the rest of the shortcut tooltips.

  const onHideAllSwimlanes = () => {
    if (focusedSwimlaneId !== null) exitFocus();
    collapseAllSwimlanes(board.swimlanes.map((s) => s.id));
  };
  const onHideAllColumns = () => {
    if (focusedSwimlaneId !== null) exitFocus();
    collapseAllColumns(board.columns.map((c) => c.id));
  };
  const onShowAllSwimlanes = () => expandAllSwimlanes();
  const onShowAllColumns = () => expandAllColumns();
  const allLanesCollapsed = board.swimlanes.length > 0 && collapsedSwimlaneIds.size >= board.swimlanes.length;

  // View › Show as (#3125): Cards / Children / Matrix (and since #1387 Relations) left the toolbar for the View menu's first section; it is
  // offered only where the board has more than one mode, and only on the Board tab. M cycles it from anywhere.
  const showAsModes = view === "board" && boardLayouts.length > 1 ? boardLayouts : null;
  showAsRef.current = showAsModes ? { modes: showAsModes, current: currentLayout, set: setShowMode } : null;

  // Filters and View open panels over the board, so they stay bordered and live in tier 2 (#2763); on a phone they
  // stay in the one toolbar row (#2348).
  const filtersControl = (
    <>
              {childrenMode ? (
                // Children mode honors none of the Filter panel's rows (its options live in View), so the panel and
                // its chips are absent (#2370 fix A8). On phones View is its own labeled button now (#3126).
                null
              ) : (
              <PeopleContext.Provider value={people}>
              <FilterPanel
                phoneOrder={isPhone}
                currentUserId={currentUser?.id ?? null}
                advancedOpenSaved={currentUser?.advanced_filters_open}
                onAdvancedOpenChange={demoMode || !currentUser ? undefined : storeAdvancedOpen}
                onAdvancedChoice={demoMode || !currentUser ? undefined : recordAdvancedChoice}
                board={board}
                filters={effectiveFilters}
                onChange={(next) => { endFilterUndoRun(); setFilters(next); }}
                onChangeUndoable={changeWithUndo}
                request={panelRequest}
                onRequestHandled={panelRequestHandled}
                resultCount={filterResultCount}
                appliedFilter={appliedFilter}
                activeCount={activeCount}
                icon={FilterIcon}
                savedFilters={savedFilters}
                savedFiltersLoading={savedFiltersLoading}
                activeFilterId={activeFilterId}
                onLoadSaved={(sf) => { endFilterUndoRun(); setFilters(hydrateFilter(sf)); setAppliedFilterId(sf.id); }}
                filterBarShown={showFilters}
                onToggleFilterBar={() => setShowFilters((v) => !v)}
                onOpenLaneFilters={openLaneFilters}
                laneCardFilterActive={filteredCardIds !== null}
                ignoredLaneRuleCount={ignoredLaneRuleCount}
                onSaveFilter={previewing ? undefined : (name) => { endFilterUndoRun(); return saveFilter(name, effectiveFilters); }}
                userDateFormat={userDateFormat}
              />
              </PeopleContext.Provider>
              )}
    </>
  );
  // #1358 — the "Needs attention" strip: the Board tab in Cards mode only, and off until turned on in View.
  const attentionOffered = view === "board" && cardsShown;
  const viewControl = (
    <>
              <span ref={presetPickerRef} className="contents">
                <BoardViewMenu
                  icon={ViewMenuIcon}
                  columnRules={columnRulesSwitchOffered}
                  phone={isPhone}
                  movedHereNote={movedNote?.key === "moved_view" && showAsModes ? (
                    <MovedHereNote
                      id="moved_view"
                      text={viewMovedText(showAsModes, isPhone || !singleKeys)}
                      phone={isPhone}
                      onDismiss={() => firstMeet.retire("moved_view")}
                    />
                  ) : firstMeet.message?.kind === "marks" ? (
                    <MovedHereNote
                      id="tip_compact_marks"
                      heading="Card marks"
                      text={COMPACT_MARKS_TEXT}
                      phone={isPhone}
                      onDismiss={() => firstMeet.retire("tip_compact_marks")}
                    />
                  ) : undefined}
                  onOpened={() => { if (movedNoteRef.current?.key === "moved_view") retireNoticeRef.current("moved_view"); }}
                  showAs={showAsModes ? {
                    modes: showAsModes, current: currentLayout, onChange: setShowMode,
                    ignored: { children: childrenIgnoredFilters.map((n) => shortFilterName(n)), matrix: matrixIgnoredFilters.map((n) => shortFilterName(n)), relations: relationsIgnoredFilters.map((n) => shortFilterName(n)) },
                  } : undefined}
                  showAsOnly={relationsMode}
                  childBoards={childBoards}
                  childBoardsBadge={giveWayStep >= 2}
                  laneExampleCount={laneExampleCount}
                  childrenOptions={childrenMode ? (
                    <div role="group" aria-label="Children" className="space-y-2">
                      <div>
                      <span aria-hidden="true" className="block text-xs text-fg-secondary mb-1">Show lanes</span>
                      <SingleSelectDropdown<number>
                        label="Show lanes"
                        ariaLabel="Show lanes"
                        portalMenu
                        className="w-full"
                        escapePriority={26}
                        options={[{ value: 0, label: "All lanes" }, ...board.swimlanes.map((l) => ({ value: l.id, label: l.name }))]}
                        selected={focusedSwimlaneId ?? 0}
                        onChange={(v) => setChildrenFocus(v ? v : null)}
                      />
                      </div>
                      {/* Phone: switches in the Filter and view sheet (canvas 2f g); desktop: the View menu's checkbox rows. */}
                      {([["showDone", "Show done cards"], ["blockedOnly", "Blocked only"]] as const).map(([key, label]) => isPhone ? (
                        <div key={key} className="flex min-h-11 flex-col justify-center">
                          <ToggleField label={label} checked={childrenOptions[key]} onChange={(v) => setChildrenOptions({ ...childrenOptions, [key]: v })} />
                        </div>
                      ) : (
                        <label key={key} className="flex items-center gap-2 text-sm text-fg min-h-11 sm:[@media(pointer:fine)]:min-h-8">
                          <input type="checkbox" className="accent-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis" checked={childrenOptions[key]} onChange={(e) => setChildrenOptions({ ...childrenOptions, [key]: e.target.checked })} />
                          {label}
                        </label>
                      ))}
                      <div>
                      <span aria-hidden="true" className="block text-xs text-fg-secondary mb-1">Planned</span>
                      <SingleSelectDropdown<PlannedOption>
                        label="Planned"
                        ariaLabel="Planned"
                        portalMenu
                        className="w-full"
                        escapePriority={26}
                        options={[{ value: "any", label: "Any" }, { value: "hide", label: "Hide planned" }, { value: "only", label: "Only planned" }]}
                        selected={childrenOptions.planned}
                        onChange={(v) => setChildrenOptions({ ...childrenOptions, planned: v ?? "any" })}
                      />
                      </div>
                    </div>
                  ) : undefined}
                  presetPicker={
                    <SingleSelectDropdown<BoardPresetId>
                      label="Preset"
                      ariaLabel={activePreset ? "Preset" : undefined}
                      ariaLabelDetail={presetModified ? "modified" : undefined}
                      optionRole="menuitemradio"
                      triggerPrefix={PresetIcon}
                      portalMenu
                      className="w-full"
                      labelClassName="truncate min-w-0"
                      triggerTitle={activePreset?.name}
                      escapePriority={26}
                      options={presetOptions}
                      selected={activePreset?.id ?? null}
                      onChange={handlePresetChange}
                      triggerSuffix={
                        presetModified ? (
                          <span data-testid="preset-modified-tag" className="shrink-0 border border-dashed border-line-strong rounded px-1 text-fg-secondary">
                            Modified
                          </span>
                        ) : undefined
                      }
                      menuHeader={
                        presetModified && activePreset ? (
                          <>
                            <span className="block font-medium text-fg-secondary">Modified from “{activePreset.name}”</span>
                            {boardPreset.differences.map((d) => (
                              <span key={d.element} className="block">{formatPresetDifference(d)}</span>
                            ))}
                          </>
                        ) : undefined
                      }
                      menuActions={presetMenuActions}
                    />
                  }
                  density={effectiveCardDensity}
                  onDensityChange={setCardDensityOverride}
                  cardLayout={cardLayout}
                  onCardLayoutChange={setCardLayout}
                  overlayPicker={
                    <SingleSelectDropdown
                      label="Overlay"
                      triggerPrefix={OverlayIcon}
                      portalMenu
                      className="w-full"
                      escapePriority={26}
                      unselectedLabel="None"
                      ariaLabel="Overlay"
                      options={gridOverlayOptions}
                      selected={gridOverlayId === NONE_OVERLAY_ID ? null : gridOverlayId}
                      onChange={handleGridOverlayChange}
                    />
                  }
                  attention={attentionOffered ? { checked: attentionOn, onChange: setAttentionOn } : undefined}
                  allColumnsCollapsed={board.columns.length > 0 && collapsedColumnIds.size >= board.columns.length}
                  allColumnsExpanded={allColumnsExpanded}
                  columnCount={board.columns.length}
                  onCollapseColumns={onHideAllColumns}
                  onExpandColumns={onShowAllColumns}
                  showArchived={showArchived}
                  onToggleArchived={() => setShowArchived((v) => !v)}
                  showSubColumns={showSubColumns}
                  onShowSubColumnsChange={board.columns.some((element) => isGatedStage(element)) ? setShowSubColumns : undefined}
                  cardFieldNames={board.custom_field_definitions.filter(isPinnedValueField).map((d) => d.name)}
                  onChangeCardFields={isAdmin ? openCardFields : undefined}
                />
              </span>
    </>
  );

  // #3124 — the Lanes menu: one home for the lane controls. Shown on the Board tab of a board with columns and lanes
  // in Cards and Matrix modes (Children mode has its own lane picker in View).
  const lanesMenuShown = view === "board" && !ownView && board.columns.length > 0 && board.swimlanes.length > 0;
  const myViewShown = laneOrderShown && !!laneSort.mine;
  const lanesMenuLabel = myViewShown ? myViewSummary(laneSort.sort, laneSort.options, laneSort.sort?.pins.length ?? 0) : laneSort.sort
    ? laneOrderToolbarLabel(laneSortSummary(laneSort.sort, laneSort.options, laneSort.sort.pins.length), true)
    : "Lanes";
  // #3590 — the key keeps one instance across 600px, where the control's place in the row changes: LaneOrderControl
  // inside it owns the status lines, and a new instance would redraw them and drop the focus in them.
  const lanesMenu = (
    <LanesMenu
      key="lanes-menu"
      label={lanesMenuLabel}
      accessibleName={myViewShown ? myViewAccessibleName(laneSort.sort, laneSort.options, laneSort.sort?.pins.length ?? 0) : undefined}
      mine={myViewShown}
      sortActive={!!laneSort.sort || myViewShown}
      phone={isPhone}
      laneCount={board.swimlanes.length}
      cardCount={showChipCountsValue.all}
      inProgress={commitmentInProgress}
      renderJump={laneJumpShown ? (active) => (
        <LaneJumpPicker inline active={active} touchRows={isPhone} entries={laneJumpEntries} hiddenCount={laneJumpHidden} hideUnmatched={!!unmatchedLaneIds?.size} currentLaneId={currentJumpLaneId} onJump={jumpToLane} />
      ) : undefined}
      onFilterByLane={childrenMode ? undefined : () => openLaneFilters()}
      laneOrder={laneOrderShown ? (
        <LaneOrderControl variant="menu" statusHost={laneStatusHost} state={laneSort} lanes={board.swimlanes} isAdmin={isAdmin} viewLine={yourViewLine} memberCount={board.members?.length} filterNotice={laneNotice ? { text: laneNotice, onEdit: () => openLaneFilters(), onDismiss: dismissLaneNotice } : null} onReorderLanes={laneReorder.commitOrder} onSaveAsBoardOrder={isAdmin ? saveBoardOrder.open : undefined} live={liveLanes} />
      ) : undefined}
      isAdmin={isAdmin}
      allCollapsed={allLanesCollapsed}
      allExpanded={allSwimlanesExpanded}
      onCollapseAll={onHideAllSwimlanes}
      onExpandAll={onShowAllSwimlanes}
      hideUnmatched={hideUnmatchedLanes}
      onHideUnmatchedChange={(on) => { endFilterUndoRun(); setFilters({ ...effectiveFilters, laneFilter: withHideUnmatched(effectiveFilters.laneFilter, on) }); }}
    />
  );

  // #2926 — the column header row is a fixed height for the whole board: 56px when any column draws a
  // sub-column line, else 36px (60/80 under a coarse pointer, 44px more with a touch line, below). The heights
  // are CSS variables on the scroller, so the sticky lane bands and the scroll padding read the same value.
  const headerWithSubLine = showSubColumns && board.columns.some((c) => stageSubColumns(c).length > 0);
  // #3174 — an open column with no sub-column line draws its stale count on a second line (fine pointer only;
  // ColumnHeader `staleOnOwnLine`), which takes the same 56px row: on line 1 the count left a 160px header's name a
  // letter or none.
  const headerWithStaleLine = !isPhone && board.columns.some((c) =>
    staleCounts.has(c.id) && !collapsedColumnIds.has(c.id) && !hiddenColumnIds.has(c.id) && !(showSubColumns && stageSubColumns(c).length > 0));
  // #3659 — at a coarse pointer an open column's marks (stale count, threshold pill, entry marker, commitment glyph)
  // take a 44px second line (ColumnHeader `touchLine`, the same `columnHeaderMarks`), so the row grows by 44px there.
  // A phone held sideways has no height for that: there the line is in the row's top 49px (`--board-header-fold`: the
  // line, plus the row's padding and the header's border above it) and scrolls away with the board. `--board-header-h` is always the part that stays stuck, which is what every reader
  // of it (lane bands, scroll padding, lane jump, end space) needs.
  const headerWithTouchLine = !isPhone && board.columns.some((c) =>
    !collapsedColumnIds.has(c.id) && !hiddenColumnIds.has(c.id) && columnHeaderMarks(c, {
      rulesShown: isAdmin || columnRules.show,
      entryUnmet: entryUnmetByColumn.get(c.id) ?? 0,
      hasStaleCount: staleCounts.has(c.id),
      isCommitmentPoint: c.id === commitmentColumnId,
    }).any);
  const headerHeightClass = `${headerWithSubLine || headerWithStaleLine ? "[--board-header-h:56px]" : "[--board-header-h:36px]"} ${
    headerWithTouchLine
      ? headerWithSubLine ? "[@media(pointer:coarse)]:[--board-header-h:124px]" : "[@media(pointer:coarse)]:[--board-header-h:104px]"
      : headerWithSubLine ? "[@media(pointer:coarse)]:[--board-header-h:80px]" : "[@media(pointer:coarse)]:[--board-header-h:60px]"}${
    headerWithTouchLine ? ` ${headerWithSubLine ? "phone-land:![--board-header-h:80px]" : "phone-land:![--board-header-h:60px]"} phone-land:[--board-header-fold:49px]` : ""}`;
  // #2926 — the toolbar's quick filters (on phones too since #3126, which removed the phone Show row); hidden in every other view.
  const quickFiltersShown = board.columns.length > 0 && cardsShown;
  // #3026 — the always-visible "+ Add swimlane" after the last lane: desktop grid only, and only once there is a
  // column and a lane (with none, the empty state's control is the one).
  const openAddSwimlaneAt = (boardIndex: number | null) => { setInsertSwimlanePosition(boardIndex); setShowAddSwimlane(true); };
  const addSwimlaneShown = canAddStructure && !isPhone && board.columns.length > 0 && board.swimlanes.length > 0;
  // #3123 give-way steps 3 and 1/5 (see useToolbarGiveWay).
  const toolbarChips = (
    <>
      {heldColumnFilter && filterColumn && <ColumnFilterChip kind={heldColumnFilter.kind} columnName={filterColumn.name} onClear={clearColumnFilter} />}
      <ToolbarShowChips active={showChips} counts={showChipCountsValue} onChange={setShowChips} compact={giveWayStep >= 3} />
    </>
  );
  const tabsOwnLine = giveWayStep >= 4;
  const tabStrip = (
    <ViewTabStrip view={view}>
      <ViewToggle view={view} onChange={setView} showLens={showLensTab} deemphasizeBoard={deemphasizeBoardTab} />
    </ViewTabStrip>
  );
  // #2927/#3123: `● Board ▾` in the tabs' own spot while the scroll rule folds them. The board-wide actions live in the
  // board header row now (#3122), so the menu holds only the tabs and "Show board tabs".
  const boardMenu = (
    <BoardChromeMenu
      holdHint={tourRunning || firstMeet.message !== null}
      view={view}
      showLens={showLensTab}
      canExport={canExport}
      isAdmin={isAdmin}
      open={boardMenuOpen}
      onOpenChange={setBoardMenuOpen}
      onView={(v) => { setViewRef.current(v); focusCurrentTabSoon(); }}
      onActivity={actionsInHeader ? undefined : () => setDrawerOpen(true)}
      onExport={actionsInHeader ? undefined : () => setShowExport(true)}
      onSettings={actionsInHeader ? undefined : () => setShowSettings(true)}
      onShortcuts={actionsInHeader ? undefined : () => setShowShortcuts(true)}
      onShowTabs={() => { chromeCollapse.expand(); focusCurrentTabSoon(); }}
      onUnmountWithFocus={focusCurrentTabSoon}
    />
  );
  const toolbarCount = (
    <span className="inline-flex items-center gap-1.5 min-w-0">
      <BoardCountStatus inProgress={commitmentInProgress} active={showChips} drawn={drawnCardCount} total={showChipCountsValue.all} laneCount={board.swimlanes.length} onClear={() => setShowChips([])} short={giveWayStep >= 1} hideText={giveWayStep >= GIVE_WAY_LAST_STEP} />
      {/* #1851 — once per session, the first time a filter is applied (phone: its own line under the toolbar). */}
      {!isPhone && (
        <span role="status" className="text-xs text-fg-secondary" data-testid="swimlane-values-filter-note">
          {valuesFilterNote ? VALUES_FILTER_NOTE : ""}
        </span>
      )}
    </span>
  );

  return (
    <PeopleContext.Provider value={people}>
    <NeedsReassignmentContext.Provider value={needsReassignment}>
    <CardSectionsContext.Provider value={cardSections}>
    <WeightLimitActiveContext.Provider value={weightLimitActive}>
    <RollupLoadingContext.Provider value={rollupLoadingIds}>
    <CardFaceClockContext.Provider value={cardFaceClock}>
      {/* Toolbar (#2269, #3122, #3123): on a desktop board page Live, Activity and Board actions (`tierOneRight`) are
          portaled into the board header, and the Board tab's toolbar is the one measured row below. Nothing folds by
          viewport and the page never scrolls sideways. On a phone the status is drawn only when not healthy. */}
      {/* Phone (#3126): equal-width tabs, then labeled Filters, Lanes and View (each a bottom sheet), the quick filters and the counts caption; Live, Activity and Board actions are in the two-line header. */}
      {/* Show as (Cards / Children / Matrix / Relations) lives in View (#3125), on a phone too (the View sheet, #3126). */}
      {/* #975: the tour's first step spotlights this whole row. */}
      <nav ref={toolbarNavRef} aria-label="Board toolbar" data-tour-step="toolbar" className="shrink-0 bg-surface border-b border-line">
        {/* The connection status's one live region (#2927): outside the reveal, so it is never aria-hidden or inert. */}
        <div ref={setLiveRegionHost} data-testid="connection-live-region-host" />
        {isPhone ? (
          // #3126 (fixes #3079): below 600px the toolbar is an equal-width tab bar, then an action row of labeled
          // buttons that each open a bottom sheet (Filters, Lanes, View, then + for admins), the quick filters, and
          // the counts as a caption. Every row wraps; nothing scrolls sideways. Phones never fold the tabs (#2927).
          <>
          <BoardTabsRowReveal ref={setChromeEl} collapsed={chromeCollapsed}>
            <div data-testid="board-toolbar" className="min-h-11 flex items-center px-4 border-b border-line">{tabStrip}</div>
          </BoardTabsRowReveal>
          <div ref={setControlsRowEl} data-testid="board-controls" className="flex flex-wrap items-center gap-1 px-4 pt-2 pb-2.5">
            {!childrenMode && filtersControl}
            {lanesMenuShown && lanesMenu}
            {viewControl}
            {quickFiltersShown && <div data-testid="board-phone-quick-filters" className="basis-full min-w-0 pt-1 [&>*]:flex-wrap [&>*]:gap-y-1.5">{toolbarChips}</div>}
            {quickFiltersShown && (
              <div data-testid="board-phone-caption" className="basis-full pt-1 text-xs text-fg-secondary">
                <BoardCountStatus inProgress={commitmentInProgress} active={showChips} drawn={drawnCardCount} total={showChipCountsValue.all} laneCount={board.swimlanes.length} onClear={() => setShowChips([])} />
              </div>
            )}
          </div>
          <div ref={setLaneStatusHost} data-testid="lane-order-status-host" className="px-4 pb-1.5 empty:hidden" />
          {tierOneRight}
          </>
        ) : (
          <>
            {/* #3123 give-way step 4: the shown tabs take their own line above the row. This line is what the #2927
                scroll rule collapses; Board ▾ then starts the row below. */}
            {tabsOwnLine && (
              <BoardTabsRowReveal ref={setChromeEl} collapsed={chromeCollapsed}>
                <div data-testid="board-toolbar" className="min-h-10 flex items-center gap-x-2 px-3">
                  {tabStrip}
                </div>
              </BoardTabsRowReveal>
            )}
            {/* #3123: one row, "what I see": the tabs (or Board ▾ in the same spot while the #2927 scroll
                rule folds them), quick filters, Filters, the lane controls, View, then the counts after a
                spacer. DOM order is drawn order and tab order. It never wraps by breakpoint: on measured overflow the
                controls give way one step at a time (useToolbarGiveWay), and only past the last step may it wrap. */}
            <div
              ref={setControlsRowEl}
              data-testid="board-controls"
              data-give-way={giveWayStep}
              className={`min-h-12 [@media(pointer:coarse)]:min-h-14 flex items-center gap-x-2 gap-y-1 px-3 py-1.5 ${giveWayStep >= GIVE_WAY_LAST_STEP ? "flex-wrap" : "flex-nowrap"}${tabsOwnLine ? " border-t border-line" : ""}`}
            >
              {chromeCollapsed ? (
                <div data-testid="board-toolbar-board-menu" className="flex shrink-0">{boardMenu}</div>
              ) : !tabsOwnLine && (
                <div ref={setChromeEl} data-testid="board-toolbar" className="flex items-center shrink-0">{tabStrip}</div>
              )}
              {/* Children mode only (board-grid Rule 19): the board-wide count, labeled, from board_total. */}
              {childrenMode && childrenTotal != null && (
                <span data-testid="children-board-total" className="text-sm text-fg-secondary shrink-0 whitespace-nowrap">
                  <span className="font-semibold text-fg">{childrenTotal}</span> in progress{childrenBlocked ? ` · ${childrenBlocked}` : ""}
                </span>
              )}
              {quickFiltersShown && toolbarChips}
              <div className="flex items-center gap-2 shrink-0">{filtersControl}</div>
              {/* #3124: Go to lane, Sort lanes by, Collapse all and Hide lanes with no matching cards have one home, the
                  Lanes menu, between Filters and View. */}
              {lanesMenuShown && lanesMenu}
              <div className="flex items-center gap-2 shrink-0">{viewControl}</div>
              <div className="flex-1 min-w-0" />
              {quickFiltersShown && <div className="flex items-center shrink-0">{toolbarCount}</div>}
              {/* A portal into the board header on a board page (#3122); with no page header (a BoardView rendered
                  alone) the board-wide controls end the row. */}
              {tierOneRight}
            </div>
            {/* The lane-order status ("Your view" and the notices) is a line under the row, outside it: inside the
                nowrap row it squeezed in beside the controls and pushed give-way steps that never came back (#3123). */}
            <div ref={setLaneStatusHost} data-testid="lane-order-status-host" className="px-3 pb-1.5 empty:hidden" />
          </>
        )}
        {attentionOffered && attentionOn && (
          <AttentionStrip
            boardId={board.id} userId={currentUser?.id ?? null} phone={isPhone}
            cards={board.cards} columns={board.columns} swimlanes={board.swimlanes}
            onOpenCard={handleCardClick} onOpenAnalytics={openAnalyticsFromStrip}
          />
        )}
      </nav>

      {firstMeetUpgrade && (
        <UpgradeLine
          admin={firstMeetUpgrade.key === "upgrade_line_admin"}
          onDismiss={() => firstMeet.retire(firstMeetUpgrade.key)}
          onShowEverything={() => {
            firstMeet.showEverything("upgrade_line");
            requestPanel("join", "join", null);
          }}
          // #3201: the admin line's two links. Following one is using the line, so it retires it.
          onPreview={canPreview && !previewing ? () => { firstMeet.retire("upgrade_line_admin"); setShowPreviewPicker(true); } : undefined}
          onOpenSettings={isAdmin ? () => { firstMeet.retire("upgrade_line_admin"); setSettingsInitialTab("rules"); setShowSettings(true); } : undefined}
        />
      )}

      {/* #1851 — the once-per-session values line, on a phone its own line under the toolbar. Always mounted
          (a live region announces text added to it); empty, it takes no space. */}
      {isPhone && (
        <p role="status" data-testid="swimlane-values-filter-note" className="px-3 py-1 bg-surface border-b border-line shrink-0 text-xs text-fg-secondary empty:p-0 empty:border-0">
          {valuesFilterNote ? VALUES_FILTER_NOTE : ""}
        </p>
      )}
      {/* #2711 — with no Lanes order control to carry it (one lane, or none), "Your view" renders itself under the toolbar. */}
      {yourViewLine && !laneOrderShown && laneStatusHost && createPortal(<div className="pt-0.5">{yourViewLine}</div>, laneStatusHost)}
      <LinkedViewAnnouncer text={yourView?.fromLink ? yourView.srText : ""} />

      {/* Filter row — own row so it doesn't compress the toolbar. Children mode never honors it (#2370 fix A8). */}
      {/* #2744 — shown and hidden with a 150ms height animation; Children mode drops it at once. */}
      {!childrenMode && (
        <FilterBarReveal shown={showFilters}>
          {/* Preset tab pills — one-click load of saved filters, above the chip row */}
          {savedFilters.length > 0 && (
            <div data-filter-row className="px-3 pt-1.5 bg-surface border-t border-line shrink-0 max-[599px]:[&_button]:min-h-11">
              <SavedFilterTabs
                savedFilters={savedFilters}
                activeFilterId={activeFilterId}
                onLoad={(saved) => {
                  setFilters(hydrateFilter(saved));
                  setAppliedFilterId(saved.id);
                }}
                onClearAll={() => {
                  setFilters(EMPTY_FILTER);
                }}
                onSaveCurrentClick={() => {
                  // Delegate to the existing SavedFiltersDropdown save flow by clicking
                  // its trigger button programmatically — avoids duplicating the save-form UI.
                  savedFiltersDropdownTriggerRef.current?.click();
                }}
                hasActiveFilters={activeCount > 0}
                onShowMore={(id, from) => requestPanel("saved", String(id), from)}
              />
            </div>
          )}
          {/* Phone (#2333): every control in the bar is a 44px target; the text inputs are lifted but a checkbox or radio is not (its row is the target); the facet menus are CheckboxDropdown and carry their own rules (#2350); the Lane filters popover is portaled (#2697) and lifts its own controls. */}
          {/* #2697 — on a phone the bar is one line: the saved-filters menu, controls and chips scroll sideways together
              and the hide chevron stays fixed at the right edge, outside the scroller. */}
          <div role="search" data-filter-row aria-label="Board filters" className="px-3 py-1.5 bg-surface border-b border-line shrink-0 flex items-start max-[599px]:items-center gap-2 flex-nowrap max-[599px]:[&_button]:min-h-11 max-[599px]:[&_input:not([type=checkbox]):not([type=radio])]:min-h-11">
            <div data-filter-bar-scroll className="contents max-[599px]:flex max-[599px]:items-center max-[599px]:gap-2 max-[599px]:flex-1 max-[599px]:min-w-0 max-[599px]:overflow-x-auto">
            <SavedFiltersDropdown
              boardId={board.id}
              filters={effectiveFilters}
              savedFilters={savedFilters}
              loading={savedFiltersLoading}
              onLoad={(sf) => {
                endFilterUndoRun();
                setFilters(hydrateFilter(sf));
                setAppliedFilterId(sf.id);
              }}
              onSave={(name) => { endFilterUndoRun(); return saveFilter(name, effectiveFilters); }}
              onDelete={removeFilter}
              readOnlyReason={previewing ? `${PREVIEW_READ_ONLY_REASON}.` : undefined}
              firstElementRef={(el) => { filterBarFirstRef.current = el; }}
              externalTriggerRef={(el) => { (savedFiltersDropdownTriggerRef as React.MutableRefObject<HTMLButtonElement | null>).current = el; }}
            />
            <FilterBar
              board={board}
              filters={effectiveFilters}
              onChange={(next) => {
                endFilterUndoRun();
                setFilters(next);
              }}
              onChangeUndoable={changeWithUndo}
              onEditChip={editChip}
              editingChipKey={chipEditor?.chipKey ?? null}
              onOpenJoin={(from) => requestPanel("join", "join", from)}
              onShowMoreChips={(rowId, from) => requestPanel("active", rowId, from)}
              searchRef={searchRef}
              isSearching={isSearching}
              currentUser={currentUser}
              // Relations view draws some cards that do not match, and no lanes, and has its own count (#3550).
              hiddenCount={relationsMode ? 0 : hiddenCount}
              hiddenLaneCount={relationsMode ? 0 : hiddenLaneTotal}
              cardFilterActive={filteredCardIds !== null}
              ignoredLaneRuleCount={ignoredLaneRuleCount}
              lanesTriggerRef={lanesTriggerRef}
              lanePreselectField={lanePreselect}
              onLanePreselectConsumed={() => setLanePreselect(null)}
              scope={scope}
              onScopeChange={setScope}
              userDateFormat={userDateFormat}
            />
            </div>
            <HideFilterBarButton onHide={() => { setShowFilters(false); focusFiltersTrigger(); }} />
          </div>
          {chipEditor && (
            <FilterChipEditor
              key={chipEditor.chipKey}
              board={board}
              request={chipEditor}
              filters={effectiveFilters}
              onChange={(next) => {
                endFilterUndoRun();
                // #2693 — a value applied in an editor enters Recent, as one applied in the panel's row does.
                const added = addedValues(effectiveFilters, next);
                if (added.length > 0) recordRecent(board.id, currentUser?.id ?? null, added, () => true);
                setFilters(next);
              }}
              onClose={closeChipEditor}
            />
          )}
        </FilterBarReveal>
      )}
      {/* Always-mounted live region (text swapped inside) so the notice is announced reliably;
          margins live on the inner div so the empty wrapper takes no layout space. */}
      <div role="status" aria-live="polite" aria-atomic="true">
        <span className="sr-only" data-testid="filter-bar-announcement">{barAnnouncement}</span>
        {searchTruncation && (
          <div className="mx-4 mt-2 px-4 py-2 bg-surface border border-line rounded-lg text-fg-tertiary text-sm">
            Showing the first {searchTruncation.shown.toLocaleString()} of {searchTruncation.total.toLocaleString()} matches; the rest are hidden. Narrow your search to see them.
          </div>
        )}
        {laneNotice && <span className="sr-only">{laneNotice}</span>}
      </div>
      {/* #2205 — a lane that stopped matching the lane filters (useLaneFilterNotice).
          The text is announced through the live region above; this row is the visible copy. */}
      {laneNotice && !laneOrderShown && (
        <div className="flex items-center gap-2 px-3 py-1 text-xs text-fg-secondary bg-surface border-b border-line shrink-0">
          <span aria-hidden="true" className="min-w-0">{laneNotice}</span>
          <button type="button" onClick={() => openLaneFilters()} className="text-fg-secondary hover:text-fg hover:bg-surface-hover px-2 py-0.5 min-h-6 max-[599px]:min-h-11 max-[599px]:px-3 rounded text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
            Edit lane filters
          </button>
          <button type="button" aria-label="Dismiss notice" onClick={dismissLaneNotice} className="w-6 h-6 max-[599px]:w-11 max-[599px]:h-11 rounded hover:bg-surface-hover text-fg-tertiary hover:text-fg flex items-center justify-center shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
            <span aria-hidden="true">×</span>
          </button>
        </div>
      )}
      {laneReorder.prompt}
      {saveBoardOrder.dialog}
      {/* #2205 — every lane filtered out; takes precedence over the card empty state. */}
      {/* Relations view draws no lanes and says for itself when nothing matches (#3550). */}
      {allLanesFilteredOut && !relationsMode && (
        <div role="status" className="mx-4 mt-2 px-4 py-2 bg-surface border border-line rounded-lg text-fg-tertiary text-sm flex items-center gap-3">
          No lanes match your lane filters.
          <button
            type="button"
            onClick={() => {
              // Clears the rules; "Hide lanes with no matching cards" is a setting and stays (#2214).
              const next = { ...effectiveFilters, laneFilter: withLaneItems(effectiveFilters.laneFilter, []) };
              if (!next.laneFilter) delete next.laneFilter;
              setFilters(next);
            }}
            className="text-fg-secondary hover:text-fg hover:bg-surface-hover px-2 py-1 max-[599px]:min-h-11 max-[599px]:px-3 rounded text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Clear lane filters
          </button>
        </div>
      )}
      {(socketStatus === "reconnecting" || socketStatus === "failed") && <BoardOfflineBanner failed={socketStatus === "failed"} />}
      {preview && <BoardPreviewBanner preview={preview} onExit={() => setPreview(null)} />}
      {!canEdit && !blockedByMaintenance && !previewing && <ViewOnlyNotice />}
      {cardActionNotice}
      {/* #970: from board.cards, not the filtered set, so a filter that hides the examples does not hide the way out. */}
      {view === "board" && cardsShown && isAdmin && !blockedByMaintenance && hasExampleCards && <ExampleCardsStrip paused={movesPaused} onClear={clearExamples} />}

      {/* Collapsed swimlanes strip — shows count and "Expand all swimlanes" button */}
      {/* Grid-only controls are absent in Children mode, which never honors them (#2370 regression-check). */}
      {view === "board" && !ownView && visibleCollapsedLaneCount > 0 && (
        <div className="bg-primary/15 border-b border-primary-emphasis/40 px-4 py-1.5 flex items-center gap-3 text-sm text-info-on-tint shrink-0">
          <svg className="w-3.5 h-3.5 text-info-on-tint shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <line x1="2" y1="5" x2="14" y2="5" />
            <line x1="2" y1="11" x2="14" y2="11" />
            <polyline points="10,2 13,5 10,8" />
          </svg>
          <span>
            <span className="font-medium text-info-on-tint">{visibleCollapsedLaneCount}</span>
            {" "}
            {visibleCollapsedLaneCount === 1 ? "swimlane" : "swimlanes"} collapsed
          </span>
          <div className="flex-1" />
          <button
            onClick={() => { announceBulk(laneStateMessage(false, board.swimlanes.length)); expandAllSwimlanes(); }}
            className="text-fg-secondary hover:text-fg hover:bg-surface-hover px-2 py-1 max-[599px]:min-h-11 max-[599px]:px-3 rounded text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Expand all swimlanes
          </button>
        </div>
      )}

      {/* Focus mode banner — sits outside the scroll container so it does not scroll away */}
      {focusedSwimlaneId !== null && !ownView && (
        <div className="bg-primary/15 border-b border-primary-emphasis/40 px-4 py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-info-on-tint transition-opacity duration-150">
          <svg className="w-3.5 h-3.5 text-info-on-tint shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="8" cy="8" r="3" />
            <line x1="8" y1="1" x2="8" y2="4" />
            <line x1="8" y1="12" x2="8" y2="15" />
            <line x1="1" y1="8" x2="4" y2="8" />
            <line x1="12" y1="8" x2="15" y2="8" />
          </svg>
          <span className="text-info-on-tint">Focused on:</span>
          <span className="font-medium text-info-on-tint min-w-[8ch] max-w-[24rem] break-words">{focusedSwimlane?.name}</span>
          {/* Persistent live region (only its text is conditional) so the cue is announced when rules change. */}
          <span role="status" className="text-xs text-fg-tertiary shrink-0 whitespace-nowrap">
            {focusedLaneFailsRules && (
              <>
                <span aria-hidden="true">·</span> doesn't match lane filters
              </>
            )}
          </span>
          <button onClick={exitFocus} className="ml-auto text-fg-secondary hover:text-fg hover:bg-surface-hover px-2 py-1 max-[599px]:min-h-11 max-[599px]:px-3 rounded text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
            Exit focus
          </button>
        </div>
      )}

      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{dndAnnouncement}</div>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{overlayAnnouncement}</div>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="children-view-announcement">{childrenAnnouncement}</div>

      {childrenMode ? (
        <div data-board-mode-region data-focus-group="board" data-focus-fallback="board" role="region" aria-label="Board" tabIndex={-1} className="relative flex-1 flex flex-col min-h-0 focus:outline-none">
        {/* The Activity drawer opens over Children mode as it does over the grid (#2763). */}
        {childrenNote && (
          <p role="note" data-testid="children-ignored-filters" className="px-3 max-[599px]:px-4 py-1 text-xs text-fg-secondary border-b border-line bg-surface break-words">
            <span aria-hidden="true" className="inline-flex align-text-bottom mr-1"><InfoIcon size={12} /></span>
            {childrenNote}
          </p>
        )}
        <SectionErrorBoundary section="Children view">
          <ChildrenModeView
            boardId={board.id}
            laneId={childrenLane}
            focusLaneId={focusedSwimlaneId}
            laneFocusRequest={childrenLaneFocus}
            onLaneFocusDone={clearChildrenLaneFocus}
            options={childrenOptions}
            onOptionsChange={setChildrenOptions}
            onOpenParent={(id) => { const c = board.cards.find((x) => x.id === id); if (c) handleCardClick(c); }}
            phone={isPhone}
            laneColors={isPhone ? Object.fromEntries(board.swimlanes.map((s) => [s.id, s.color])) : undefined}
            boardName={board.name}
            loadedBoard={board}
            stalenessDays={board.staleness_threshold_days ?? 14}
            onBoardTotal={setChildrenTotal}
            onLanes={setChildrenModeLanes}
            onFocusLane={setChildrenFocus}
            onEditLane={isAdmin ? setChildrenEditLaneId : undefined}
            onEditFieldOrder={canEditSwimlaneFieldOrder(isAdmin, board.swimlane_custom_field_definitions.length) ? openSwimlaneFieldOrder : undefined}
            refreshKey={childrenViewTick}
            currentUserId={currentUser?.id ?? null}
            userTimezone={userTimezone}
            movesPaused={movesPaused}
            dragDisabled={!!selectedCard || peekCardId !== null}
          />
          {childrenEditLane && (
            <EditSwimlaneModal
              boardId={board.id}
              swimlane={childrenEditLane}
              cardCount={board.cards.filter((c) => c.swimlane === childrenEditLane.id).length}
              columns={board.columns}
              laneCards={board.cards.filter((c) => c.swimlane === childrenEditLane.id)}
              boardColors={boardColors}
              limitFlags={board}
              members={board.members}
              onUpdated={(sl) => { handleLocalSwimlaneUpdated(sl); setChildrenEditLaneId(null); }}
              onDeleted={(id) => { void onSwimlaneDeleted(id); setChildrenEditLaneId(null); }}
              onClose={() => setChildrenEditLaneId(null)}
              swimlaneFieldDefinitions={board.swimlane_custom_field_definitions}
              perSwimlaneFieldOrder={board.per_swimlane_field_order}
              userDateFormat={userDateFormat}
              userTimezone={userTimezone}
            />
          )}
        </SectionErrorBoundary>
        {activityDrawer}
        </div>
      ) : matrixMode ? (
        <div data-board-mode-region data-focus-group="board" data-focus-fallback="board" role="region" aria-label="Board" tabIndex={-1} className="flex-1 flex flex-col min-h-0 focus:outline-none">
        <SectionErrorBoundary section="Matrix">
          <DimensionMatrixView
            board={board}
            isAdmin={isAdmin}
            filters={matrixFilters}
            todayStr={todayStr}
            ignoredFilters={matrixIgnoredFilters}
            refreshKey={matrixTick}
            onOpenCard={(id) => { const c = board.cards.find((x) => x.id === id); if (c) handleCardClick(c); }}
            onBackToCards={() => setShowMode("cards")}
            onSetUpDimensions={isAdmin ? openCardFields : undefined}
            onClearFilters={clearMatrixFilters}
            onToggleResolution={toggleMatrixResolution}
            onSetDimensionFilter={setMatrixDimensionFilter}
            lockedDimensionIds={matrixLockedDims}
            userDateFormat={userDateFormat}
            phone={isPhone}
          />
        </SectionErrorBoundary>
        </div>
      ) : relationsMode ? (
        <div data-board-mode-region data-focus-group="board" data-focus-fallback="board" role="region" aria-label="Board" tabIndex={-1} className="relative flex-1 flex flex-col min-h-0 focus:outline-none">
        <SectionErrorBoundary section="Relations view">
          <RelationsView
            key={board.id}
            board={board}
            canAddRelations={canEdit && !demoMode}
            matchIds={relationsMatchIds}
            onClearFilters={clearRelationsFilters}
            ignoredNote={relationsIgnoredFilters.length > 0 ? `Filters not applied in Relations view: ${relationsIgnoredFilters.join(", ")}. They apply again in Cards view.` : null}
            refreshKey={relationsTick}
            focusRequest={relationsFocus}
            phone={isPhone}
            onOpenCard={openCardById}
            onBackToCards={() => setShowMode("cards")}
          />
        </SectionErrorBoundary>
        {activityDrawer}
        </div>
      ) : (
      <SectionErrorBoundary section="Board grid">
      <DndContext sensors={sensors} onDragStart={handleDragStart} onDragOver={handleDragOver} onDragEnd={handleDragEnd} onDragCancel={handleDragCancel} collisionDetection={collisionDetection}>
        {/* flex-row wrapper lets the activity drawer sit alongside the scroll container */}
        <div className="relative flex flex-row flex-1 min-h-0 overflow-hidden">
        {/*
          Single scroll container — header and body share the same horizontal
          scroll so fixed-width columns always line up.
        */}
        {/* `relative` wrapper around the scroll container ONLY (#1147) — it is what
            the floating overlay legend anchors to. Anchoring to the flex-row above
            would put the legend on top of the activity drawer, and anchoring inside
            the scroller would make it scroll away from the grid it explains. Net
            geometry is unchanged: `flex-1` moves out here, the scroller keeps its own
            inside the new column. */}
        <div className="relative flex-1 min-w-0 flex flex-col min-h-0">
        {/* data-board-scroll: the card detail sheet measures cards inside it (#1914).
            Focusable from script only (tabIndex -1): focus returns here when the
            sheet closes and its card is no longer on the board. */}
        <div ref={setScrollEl} data-board-scroll data-focus-group="board" data-focus-fallback="board" role="region" aria-label="Board" tabIndex={-1} onPointerDownCapture={markBoardTreePointerEvent} onKeyDown={onBoardCardKeyDown} className={`board-scroll flex-1 relative overflow-auto bg-sunken focus:outline-none ${headerHeightClass} [--board-band-h:38px] [@media(pointer:coarse)]:[--board-band-h:46px] scroll-pt-[calc(var(--board-header-h)+var(--board-band-scroll-h,var(--board-band-h))+8px)]`}
          data-header-touch-line={headerWithTouchLine || undefined}
          data-header-variant={headerWithSubLine ? "sub-line" : headerWithStaleLine ? "stale-line" : "one-line"}>
          {/*
            Grid wrapper (#2300) — gives the sticky header row and every lane the
            same width: the scroll box's width, or the grid's minimum when that is
            wider (then the grid scrolls sideways inside this box, never the page).
            Every row below uses the same `gridTemplate`, so tracks line up.
          */}
          {isPhone && emptyBoardPanel}
          {isPhone && noMatchPanel}
          {isPhone && valuesNotice}
          {isPhone && board.columns.length > 0 ? (
            <PhoneBoard
              onCurrentColumn={setPhoneColumnId}
              tip={firstMeetTip ? { columnId: firstMeetTip.columnId, text: firstMeetTip.text, onDismiss: () => firstMeet.retire(firstMeetTip.key) } : undefined}
              entryUnmetByCard={entryUnmetByCard}
              moveRefusedIds={moveRefusedIds}
              exampleCardUids={exampleCardUids}
              onOpenEntryRequirements={isAdmin && !demoMode ? openEntryRequirements : undefined}
              columns={board.columns.filter((c) => !hiddenColumnIds.has(c.id))}
              // The order the grid draws, a lane sort included (#2705).
              swimlanes={renderedLanes}
              cards={board.cards}
              boardId={board.id}
              canEdit={canEdit}
              canModifyOthers={canModifyOthers}
              filteredCardIds={filteredCardIds}
              collapsedSwimlaneIds={shownCollapsedSwimlaneIds}
              showSubColumns={showSubColumns}
              commitmentColumnId={commitmentColumnId}
              commitmentInProgress={commitmentInProgress}
              onOpenCommitmentSetting={isAdmin && !demoMode ? openCommitmentSetting : undefined}
              onOpenStalenessSetting={isAdmin && !demoMode ? openStalenessSetting : undefined}
              onShowStale={showStaleChip}
              staleCounts={staleCounts}
              onShowColumnStale={showColumnStale}
              onShowColumnUnmet={showColumnUnmet}
              unmetFilterColumnId={activeColumnFilter?.kind === "entry" ? activeColumnFilter.columnId : null}
              reveal={reveal}
              showColumnRules={columnRules.show}
              onToggleSwimlane={toggleShownSwimlane}
              selectedCardIds={selectedCardIds}
              highlightedCardId={highlightedCardId}
              currentCardId={selectedCard?.id ?? peekCardId}
              onToggleCardSelection={toggleCardSelection}
              onOpenCardMenu={selectedCard || peekCardId !== null ? undefined : openCardMenu}
              contextTargetCardId={cardMenu && cardMenu.cardIds.length === 1 && !selectedCardIds.has(cardMenu.originId) ? cardMenu.originId : null}
              onCardClick={handleCardClick}
              onCardUpdated={onCardDetailUpdated}
              density={effectiveCardDensity}
              userTimezone={userTimezone}
              currentUserId={currentUser?.id}
              userDateFormat={userDateFormat}
              staleness_threshold_days={board.staleness_threshold_days ?? 14}
              stale_warning_pct={board.stale_warning_pct ?? 50}
              customFieldDefinitions={board.custom_field_definitions}
              isAdmin={isAdmin}
              allColumns={board.columns}
              onEditFieldOrder={canEditSwimlaneFieldOrder(isAdmin, board.swimlane_custom_field_definitions.length) ? openSwimlaneFieldOrder : undefined}
              onManageSwimlaneFields={isAdmin ? openSwimlaneFields : undefined}
              boardColors={boardColors}
              limitFlags={board}
              members={board.members}
              swimlaneFieldDefinitions={board.swimlane_custom_field_definitions}
              laneDetailsCap={board.lane_details_cap}
              perSwimlaneFieldOrder={board.per_swimlane_field_order}
              intakeColumnId={intakeColumnId}
              onCardAdded={onOwnCardAdded}
              onColumnUpdated={onOwnColumnUpdated}
              onRequestDeleteColumn={(col) => setConfirmDeleteColumn(col)}
              onSwimlaneUpdated={handleLocalSwimlaneUpdated}
              onSwimlaneDeleted={onSwimlaneDeleted}
              onAddColumn={() => openAddColumn()}
              onAddSwimlane={() => { setInsertSwimlanePosition(null); setShowAddSwimlane(true); }}
              focusedSwimlaneId={focusedSwimlaneId}
              onFocusLane={enterFocus}
              childrenAction={childrenModeAvailable ? { counts: childrenLaneCounts, onOpen: openChildrenLane } : undefined}
              onExitFocus={exitFocus}
              addRequest={phoneAddRequest}
              onAddRequestHandled={clearPhoneAddRequest}
              allSwimlanes={board.swimlanes}
              // The drag handlers' reorder paths: same endpoints, optimistic update and rollback.
              onColumnsReordered={(ids) => { void onColumnsReordered(ids); }}
              // #2701 — a manual lane move: Activity entry, expected order and 409 handling, as a drag.
              // Not under a sort, as a drag: one place in the sorted view is not one place in the board order.
              onSwimlanesReordered={laneDragOff ? undefined : laneReorder.commitOrder}
              ownLaneOrder={laneSort.mine ? displayedLaneIds : undefined}
              newLaneIds={laneSort.newLaneIds}
              hardWipEnforced={board.enforce_wip_hard}
              healthAutoEnabled={board.health_auto_enabled}
              showWipAtLimit={board.show_wip_at_limit}
              rollupField={resolveRollupField(board.swimlane_rollup_field, board.custom_field_definitions)}
              // #1851 — as the grid band: when the filter matches no card, the bands drop their values.
              computedValues={noCardMatch ? null : bandComputedValues}
              hideRowChipFieldNames={board.show_row_chip_field_names === false}
            />
          ) : (
          <div style={{ minWidth: gridMinWidth }} data-testid="board-grid" data-track-floors={gridTrackFloors} data-track-weights={gridTrackWeights}>
          {isAdmin && inlineAdd && (
            <InlineAddField
              key={`${inlineAdd.kind}-${inlineAdd.index}-${inlineAdd.spot.x}-${inlineAdd.spot.y}`}
              draftRef={inlineDraftRef}
              kind={inlineAdd.kind}
              boardId={board.id}
              spot={inlineAdd.spot}
              positionText={inlineAdd.kind === "column"
                ? (board.columns.length === 0 ? null : `Position: ${columnPositionOptions(board.columns)[newColumnIndex]?.label}.`)
                : newSwimlanePositionText(board.swimlanes, insertSwimlanePosition)}
              note={inlineAdd.kind === "column" && wouldBecomeIntakeColumn(board.columns, newColumnIndex) ? "This will be the board's intake column." : null}
              onColumnAdded={(column) => { void handleColumnAdded(column); announceBulk(`Column ${column.name} added`); }}
              onSwimlaneAdded={(swimlane) => { handleSwimlaneAdded(swimlane); announceBulk(`Swimlane ${swimlane.name} added`); }}
              onClose={() => setInlineAdd(null)}
              onReopen={() => (inlineAdd.kind === "column"
                ? openInlineColumn(inlineAdd.index, inlineAdd.spot)
                : openInlineSwimlane(inlineAdd.index < 0 ? null : inlineAdd.index, inlineAdd.spot))}
              onMoreOptions={(name) => {
                setAddDialogName(name);
                setInlineAdd(null);
                if (inlineAdd.kind === "column") setShowAddColumn(true);
                else setShowAddSwimlane(true);
              }}
              fallbackFocus={() => scrollEl}
            />
          )}
          {/* Header row: sticky to the top of the scroll container, less the fold (#3659). Keyboard focus on a mark in
              the fold brings it back. */}
          <div className="grid sticky top-[calc(-1*var(--board-header-fold,0px))] has-[[data-testid=column-touch-line]_:focus-visible]:top-0 z-[25] border-b border-line bg-sunken py-1 box-border h-[calc(var(--board-header-h)+var(--board-header-fold,0px))]" style={{ gridTemplateColumns: gridTemplate }} data-testid="board-header-row">
            {/* Far-left separator: click inserts column at pos 0 (nothing to its left resizes) */}
            <ColumnSeparator
              isAdmin={isAdmin}
              onOpenAdd={(spot) => openInlineColumn(0, spot)}
              persistPlus={overWipSeparators.has(0)}
              sepIndex={0}
              hoveredSepIndex={hoveredSepIndex}
              onSepHoverChange={setHoveredSepIndex}
              commitment={commitmentSepIndex === 0}
            />

            <SortableContext items={board.columns.map((c) => `col:${c.id}`)} strategy={horizontalListSortingStrategy}>
              {board.columns.map((col, idx) => (
                <React.Fragment key={col.id}>
                  <ColumnHeader
                    entryUnmet={entryUnmetByColumn.get(col.id) ?? 0}
                    showSubColumns={showSubColumns}
                    column={col}
                    cards={board.cards.filter((c) => c.column === col.id)}
                    boardId={board.id}
                    boardColors={boardColors}
                    isIntakeColumn={col.id === intakeColumnId}
                    swimlanes={board.swimlanes}
                    customFieldDefinitions={board.custom_field_definitions}
                    customFieldSets={board.custom_field_sets}
                    isAdmin={isAdmin}
                    columnIndex={idx}
                    onAddColumnAt={isAdmin ? openAddColumn : undefined}
                    onMoveColumn={isAdmin ? handleMoveColumn : undefined}
                    canMoveLeft={board.columns.slice(0, idx).some((c) => !hiddenColumnIds.has(c.id))}
                    canMoveRight={board.columns.slice(idx + 1).some((c) => !hiddenColumnIds.has(c.id))}
                    onColumnUpdated={onOwnColumnUpdated}
                    onOpenEntryRequirements={isAdmin && !demoMode ? openEntryRequirements : undefined}
                    isCommitmentPoint={col.id === commitmentColumnId}
                    commitmentInProgress={commitmentInProgress ?? 0}
                    onOpenCommitmentSetting={isAdmin && !demoMode ? openCommitmentSetting : undefined}
                    boardStalenessDays={board.staleness_threshold_days ?? 14}
                    onOpenStalenessSetting={isAdmin && !demoMode ? openStalenessSetting : undefined}
                    onShowStale={showStaleChip}
                    tip={firstMeetTip?.columnId === col.id ? { text: firstMeetTip.text, onDismiss: () => firstMeet.retire(firstMeetTip.key) } : undefined}
                    staleCount={staleCounts.get(col.id)}
                    onShowColumnStale={() => showColumnStale(col.id)}
                    onShowColumnUnmet={() => showColumnUnmet(col.id)}
                    unmetFilterOn={activeColumnFilter?.kind === "entry" && activeColumnFilter.columnId === col.id}
                    showColumnRules={columnRules.show}
                    onRequestDelete={(col) => setConfirmDeleteColumn(col)}
                    collapsed={collapsedColumnIds.has(col.id)}
                    hidden={hiddenColumnIds.has(col.id)}
                    abbreviation={columnAbbreviations.get(col.id)}
                    onToggleCollapse={() => toggleCollapsedColumn(col.id)}
                    hardWipEnforced={board.enforce_wip_hard}
                    wipEnforced={board.enforce_wip_limits || board.enforce_wip_hard}
                    classOfServiceField={board.class_of_service_field}
                    showWipAtLimit={board.show_wip_at_limit}
                    // No lane at all (every lane hidden or filtered out) means nothing could hear the
                    // request, so the control is withheld rather than left dead. Collapsed lanes still
                    // count: picking one expands it first (#2317).
                    addCardLanes={addCardLanes}
                    onAddCard={canEdit && col.allow_card_creation && addCardLanes.length > 0
                      ? (swimlaneId) => requestAddCard(col.id, swimlaneId ?? addCardLanes[0].id)
                      : undefined}
                  />
                  <ColumnSeparator
                    isAdmin={isAdmin}
                    onOpenAdd={(spot) => openInlineColumn(idx + 1, spot)}
                    persistPlus={overWipSeparators.has(idx + 1)}
                    // A hidden or collapsed 40px stub has no width to drag.
                    currentWidth={isNarrowColumn(col.id) ? undefined : colWidths.get(col.id)}
                    setWidth={isNarrowColumn(col.id) ? undefined : (w) => setColumnWidth(col.id, w)}
                    sepIndex={idx + 1}
                    hoveredSepIndex={hoveredSepIndex}
                    onSepHoverChange={setHoveredSepIndex}
                    commitment={commitmentSepIndex === idx + 1}
                  />
                </React.Fragment>
              ))}
            </SortableContext>

            {activeColumn && altHeldDuringColumnDrag && <ColumnTrashZone />}
          </div>

          {/* #2324 — the empty board's panel sits below the column headers, above the lanes. */}
          {emptyBoardPanel}
          {/* #1851 — one board-level notice for the swimlane values, above the first lane. */}
          {!isPhone && valuesNotice}

          {/* Empty state: no columns */}
          {board.columns.length === 0 && (
            <div className="flex flex-col items-center justify-center h-64 gap-3 text-fg-tertiary">
              <p className="text-sm">{noColumnsSentence(isAdmin)}</p>
              {isAdmin && (
                <button
                  onClick={() => openAddColumn()}
                  className="text-sm bg-button-primary text-on-primary px-4 py-2 rounded font-medium hover:bg-button-primary-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                >
                  + Add column
                </button>
              )}
            </div>
          )}

          {/* Swimlane rows */}
          {board.columns.length > 0 && (
            // SortableContext always receives the full swimlanes array regardless of focus mode
            // so that DnD reordering remains functional even in focus mode.
            <SortableContext items={(laneSort.mine ? displayedLanes : board.swimlanes).map((s) => `swim:${s.id}`)} strategy={fixedRowsStrategy}>
              {(() => {
                const visible = displayedLanes.filter((s) => !renderHiddenSwimlaneIds.has(s.id));
                // #2714 — the no-value group's label, above its first lane. Pinned lanes ignore the
                // sort, so they are not in the group; and a frozen or held order (#2700) can leave the
                // group split, in which case no label is drawn rather than a wrong one.
                const noValuePlace = laneSort.sort ? noValueGroupPlacement(visible.map((s) => s.id), laneSort.noValueIds, laneSort.sort.pins, laneSort.sort.emptyFirst) : null;
                const noValueFirstIdx = noValuePlace ? noValuePlace.firstIdx : -1;
                const noValueLabel = noValuePlace ? noValueGroupLabel(laneSortOption, noValuePlace.count, laneSort.sort!.emptyFirst) : null;
                return visible.map((swimlane, idx) => (
                  <React.Fragment key={swimlane.id}>
                    {idx === noValueFirstIdx && noValueLabel && <LaneNoValueDivider label={noValueLabel} />}
                    <RowSeparator
                      isAdmin={isAdmin}
                      // #2698 — idx indexes the viewer's (sorted, filtered) list; the insert
                      // writes board order, so map it to the board index of the lane below.
                      onInsert={(spot) => openInlineSwimlane(board.swimlanes.findIndex((s) => s.id === swimlane.id), spot)}
                      currentHeight={idx > 0 ? (viewPrefs.swimlaneHeights[visible[idx - 1].id] ?? undefined) : undefined}
                      setHeight={idx > 0 ? (h) => setSwimlaneHeight(visible[idx - 1].id, h) : undefined}
                      gridTemplate={gridTemplate}
                      columnCount={board.columns.length}
                      hoveredSepIndex={hoveredSepIndex}
                      dropLabel={laneDrop && laneDrop.beforeLaneId === swimlane.id ? laneDropLabel(laneDrop) : null}
                      dropLabelFirst={idx === 0}
                    />
                    <SwimlaneRow
                      healthAutoEnabled={board.health_auto_enabled}
                      swimlane={swimlane}
                      outlined={liveLanes.outlined.has(swimlane.id)}
                      reorder={{
                        sorted: laneDragOff,
                        own: !!laneSort.mine,
                        pinKey: !!laneSort.sort,
                        picked: laneReorder.pickedLaneId === swimlane.id,
                        onKeyDown: (e) => laneReorder.onHandleKeyDown(e, swimlane),
                        onPress: (anchor) => laneReorder.onHandlePress(swimlane, anchor),
                        onBlur: () => laneReorder.onHandleBlur(swimlane),
                      }}
                      sortBand={laneSort.sort ? (band) => {
                        const wip = laneSortBandMeter(swimlane, laneSortOption, laneSort.ctx);
                        return (
                        <LaneSortBandSlot
                          lane={swimlane}
                          value={laneSortBandValue(swimlane, laneSortOption, laneSort.ctx, { fieldIds: band.fieldIds, wipShown: band.wipShown, valueKeysShown: band.valueKeysShown, healthWordShown: band.healthWordShown, fieldDefs: board.swimlane_custom_field_definitions, userDateFormat })}
                          position={band.collapsed ? { n: idx + 1, total: visible.length } : undefined}
                          meter={band.collapsed ? wip ?? undefined : undefined}
                          overLimit={!!wip && wip.count > wip.limit}
                          pinned={laneSort.sort!.pins.includes(swimlane.id)}
                          onTogglePin={() => laneSort.togglePin(swimlane)}
                          liveTag={liveLanes.tags.get(swimlane.id)}
                          outlined={liveLanes.outlined.has(swimlane.id)}
                        />
                        );
                      } : liveLanes.tags.has(swimlane.id) ? <LaneLiveTag text={liveLanes.tags.get(swimlane.id)!} outlined={liveLanes.outlined.has(swimlane.id)} /> : laneSort.newLaneIds.has(swimlane.id) ? <LaneLiveTag text={NEW_LANE_TAG} /> : undefined}
                      gridTemplate={gridTemplate}
                      colWidths={colWidths}
                      setColumnWidth={setColumnWidth}
                      onInsertColumn={(colId, spot) => {
                        openInlineColumn(board.columns.findIndex((c) => c.id === colId), spot);
                      }}
                      // #3026 — the lane menu's Add swimlane above / below; board index, not the viewer's sorted/filtered one (#2698).
                      onInsertSwimlane={addSwimlaneShown ? (where) => {
                        const at = board.swimlanes.findIndex((s) => s.id === swimlane.id);
                        openAddSwimlaneAt(where === "above" ? at : at + 1);
                      } : undefined}
                      hoveredSepIndex={hoveredSepIndex}
                      onSepHoverChange={setHoveredSepIndex}
                      commitmentSepIndex={commitmentSepIndex}
                      minHeight={viewPrefs.swimlaneHeights[swimlane.id]}
                      setSwimlaneHeight={(h) => setSwimlaneHeight(swimlane.id, h)}
                      columns={board.columns}
                      cards={cardsByLane.get(swimlane.id) ?? NO_CARDS}
                      boardId={board.id}
                      isAdmin={isAdmin}
                      canEdit={canEdit}
                      canModifyOthers={canModifyOthers}
                      closeEditorOnEnter={closeEditorOnEnter}
                      collapsedColumnIds={collapsedColumnIds}
                      hiddenColumnIds={hiddenColumnIds}
                      filteredCardIds={filteredCardIds}
                      noMatch={noCardMatch}
                      selectedCardIds={selectedCardIds}
                      highlightedCardId={highlightedCardId}
                      currentCardId={selectedCard?.id ?? peekCardId}
                      onToggleCardSelection={toggleCardSelection}
                      // No context menu while the card sheet is open (#2059): the
                      // menu would take focus out of the aria-modal sheet, the same
                      // reason the selection checkbox is withheld (#1914). ⌘K acts
                      // on the open card instead.
                      onOpenCardMenu={selectedCard || peekCardId !== null ? undefined : openCardMenu}
                      contextTargetCardId={cardMenu && cardMenu.cardIds.length === 1 && !selectedCardIds.has(cardMenu.originId) ? cardMenu.originId : null}
                      showSubColumns={showSubColumns}
                      onCardClick={handleCardClick}
                      onCardAdded={onOwnCardAdded}
                      onSwimlaneUpdated={handleLocalSwimlaneUpdated}
                      onSwimlaneDeleted={onSwimlaneDeleted}
                      // #2701 — lanes collapse to their headers during a lane drag, so a long board fits on screen.
                      collapsed={shownCollapsedSwimlaneIds.has(swimlane.id) || activeSwimlane !== null}
                      onToggleCollapse={() => toggleShownSwimlane(swimlane.id)}
                      onHoverEnter={handleLaneHoverEnter}
                      onHoverLeave={handleLaneHoverLeave}
                      onFocus={enterFocus}
                      onExitFocus={exitFocus}
                      childrenAction={childrenModeAvailable ? { inProgress: childrenLaneCounts.get(swimlane.id) ?? null, onOpen: () => openChildrenLane(swimlane.id) } : undefined}
                      isFocused={focusedSwimlaneId === swimlane.id}
                      density={effectiveCardDensity}
                      userTimezone={userTimezone} currentUserId={currentUser?.id}
                      userDateFormat={userDateFormat}
                      compact={cardLayout === "compact"}
                      staleness_threshold_days={board.staleness_threshold_days ?? 14}
                      stale_warning_pct={board.stale_warning_pct ?? 50}
                      customFieldDefinitions={board.custom_field_definitions}
                      swimlaneFieldDefinitions={board.swimlane_custom_field_definitions}
              laneDetailsCap={board.lane_details_cap}
              perSwimlaneFieldOrder={board.per_swimlane_field_order}
                      bandSlots={laneBandSlots}
                      computedValues={bandComputedValues}
                      hideRowChipFieldNames={board.show_row_chip_field_names === false}
                      onEditFieldOrder={canEditSwimlaneFieldOrder(isAdmin, board.swimlane_custom_field_definitions.length) ? openSwimlaneFieldOrder : undefined}
                      onManageSwimlaneFields={isAdmin ? openSwimlaneFields : undefined}
                      onCardUpdated={onCardDetailUpdated}
                      overlayCells={gridOverlayState?.cells}
                      overlayLabel={gridOverlayState?.label}
                      limitFlags={board}
                      members={board.members}
                      boardColors={boardColors}
                      showWipAtLimit={board.show_wip_at_limit}
                      rollupField={resolveRollupField(board.swimlane_rollup_field, board.custom_field_definitions)}
                      dropForecast={dropForecast}
                      drag={cellDrag}
                      dragOverId={dragOverId}
                      laneDragCue={activeSwimlane?.id === swimlane.id ? laneDragCue : undefined}
                      getEntryCriteria={getEntryCriteria}
                      entryUnmetByCard={entryUnmetByCard}
                      moveRefusedIds={moveRefusedIds}
                      exampleCardUids={exampleCardUids}
                    />
                  </React.Fragment>
                ));
              })()}
              {/* Bottom separator — resizes the last swimlane */}
              {(() => {
                const visible = liveLanes.displayed.filter((s) => !renderHiddenSwimlaneIds.has(s.id));
                const last = visible[visible.length - 1];
                return (
                  <RowSeparator
                    isAdmin={isAdmin}
                    onInsert={(spot) => openInlineSwimlane(null, spot)}
                    currentHeight={last ? (viewPrefs.swimlaneHeights[last.id] ?? undefined) : undefined}
                    setHeight={last ? (h) => setSwimlaneHeight(last.id, h) : undefined}
                    gridTemplate={gridTemplate}
                    columnCount={board.columns.length}
                    hoveredSepIndex={hoveredSepIndex}
                    // The last slot, after the final lane (#2885).
                    dropLabel={laneDrop && laneDrop.beforeLaneId === null ? laneDropLabel(laneDrop) : null}
                  />
                );
              })()}
              {/* #3026 — the always-visible, focusable way to add a lane once one exists (the separators' "+" is
                  mouse-only). Admin-only; PhoneBoard has its own button. Pinned to the left
                  edge so it stays in view when the board scrolls sideways. */}
              {addSwimlaneShown && (
                <div className="sticky left-4 w-fit py-2">
                  <button
                    type="button"
                    data-testid="add-swimlane-after-last"
                    onClick={() => openAddSwimlaneAt(null)}
                    className="inline-flex items-center justify-center gap-1 h-9 px-2.5 [@media(pointer:coarse)]:min-h-11 text-sm rounded border border-line-strong text-fg hover:bg-surface-hover transition motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                  >
                    <span aria-hidden="true">+</span>
                    <span>Add swimlane</span>
                  </button>
                </div>
              )}
            </SortableContext>
          )}
          {/* #2324 — below the lanes, each shrunk to its band. */}
          {noMatchPanel}

          {/* Empty state: has columns but no swimlanes */}
          {board.columns.length > 0 && board.swimlanes.length === 0 && (
            <div className="flex flex-col items-center justify-center h-64 gap-3 text-fg-tertiary">
              <p className="text-sm">No swimlanes — add one to continue.</p>
              {isAdmin && (
                <button
                  onClick={() => setShowAddSwimlane(true)}
                  className="text-sm bg-button-primary text-on-primary px-4 py-2 rounded font-medium hover:bg-button-primary-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                >
                  + Add swimlane
                </button>
              )}
            </div>
          )}
          {/* #3554 — room to scroll the last lane up under the column headers. Must stay the grid's last child. */}
          <div ref={boardEndSpaceRef} aria-hidden="true" data-testid="board-end-space" />
          </div>
          )}{/* end grid wrapper */}
        </div>{/* end board-scroll */}
        {gridOverlayState && (
          <GridOverlayLegend
            state={gridOverlayState}
            isDragging={activeCard !== null || activeColumn !== null || activeSwimlane !== null}
            isLargeViewport={isLargeViewport}
          />
        )}
        {/* #1146 — bottom-centered in the same anchor as the legend, above it
            (z-50 vs z-30), so it never covers the activity drawer. */}
        </div>{/* end legend anchor */}

        {activityDrawer}
        </div>{/* end flex-row wrapper */}

        <DragOverlay dropAnimation={draggingCard || prefersReducedMotion() ? null : { duration: 200, easing: "ease" }}>
          {activeCard && <CardItem card={activeCard} overlay isExample={exampleCardUids.has(activeCard.uid)} canEdit={canEdit && canEditCardContent(activeCard, currentUser?.id, canModifyOthers)} density={effectiveCardDensity} userTimezone={userTimezone} currentUserId={currentUser?.id} userDateFormat={userDateFormat} compact={cardLayout === "compact"} staleness_threshold_days={board.staleness_threshold_days ?? 14} stale_warning_pct={board.stale_warning_pct ?? 50} canConfigureColumns={isAdmin} staleColumn={board.columns.find((c) => c.id === activeCard.column)} inDoneColumn={board.columns.find((c) => c.id === activeCard.column)?.is_done ?? false} customFieldDefinitions={board.custom_field_definitions} laneNotApplicableIds={board.swimlanes.find((s) => s.id === activeCard.swimlane)?.not_applicable_field_ids} />}
          {activeColumn && (
            // No width of its own: DragOverlay sizes its wrapper from the dragged header
            // cell's rect, and a saved width is a track weight, not px (#2300).
            <div className="w-full px-3 py-3 border border-info bg-surface rounded shadow-xl opacity-90 overflow-hidden" data-testid="column-drag-overlay">
              <div className="flex items-center gap-2 min-w-0">
                <span className="color-dot w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: activeColumn.color }} />
                <span className="font-semibold text-fg-secondary text-sm truncate" title={activeColumn.name}>{activeColumn.name}</span>
              </div>
              {/* Discoverability hint for the ⌥-gated trash zone (#965). The hint
                  flips colour when Alt is held so the user knows the gesture is
                  armed. Reorder is the default; deletion is a deliberate opt-in. */}
              {altHeldDuringColumnDrag ? (
                <div className="text-xs text-danger mt-1.5" aria-live="polite">Drop on trash to delete</div>
              ) : (
                <div className="text-xs text-fg-muted mt-1.5">Hold ⌥ to delete</div>
              )}
            </div>
          )}
          {activeSwimlane && (
            <div data-testid="swimlane-drag-overlay" className="px-3 py-3 border border-info bg-surface rounded shadow-xl opacity-90 flex items-center gap-2 w-64">
              <span className="w-3 h-3 rounded-[3px] shrink-0" style={{ backgroundColor: activeSwimlane.color }} />
              <span className="font-semibold text-fg text-sm truncate">{activeSwimlane.name}</span>
            </div>
          )}
        </DragOverlay>
      </DndContext>
      </SectionErrorBoundary>
      )}

      {cardMenu && (() => {
        const menuCards = cardMenu.cardIds.map((id) => board.cards.find((c) => c.id === id)).filter((c): c is Card => !!c);
        if (menuCards.length === 0) return null;
        return (
          <CardContextMenu
            anchor={cardMenu.anchor}
            label={menuCards.length === 1 ? `Card actions: ${menuCards[0].title}` : `Actions for ${menuCards.length} cards`}
            header={menuCards.length > 1 ? `${menuCards.length} cards` : undefined}
            entries={withMoveRefusalSentence(cardActionEntries(menuCards, cardActionContext), menuCards, board, cardActionContext)}
            columns={board.columns}
            members={board.members}
            moveRefusals={menuCards.length === 1 ? moveRefusalsFor(board, menuCards[0]) : undefined}
            moveCanOverride={menuCards.length === 1 && canOverride(overrideEligibility({
              role: currentUser?.is_site_admin ? "site_admin" : board.current_user_role,
              userId: currentUser?.id,
              allowAssigneeOverride: board.allow_assignee_override,
              card: menuCards[0],
            }))}
            columnRules={cardMenuColumnRules}
            initialSubmenu={cardMenu.submenu}
            reorder={menuCards.length === 1 ? [
              ...reorderChoices(cellOrderOf(board.cards, menuCards[0], filteredCardIds, board.columns.find((c) => c.id === menuCards[0].column))),
              ...subColumnChoices(subColumnNeighbors(menuCards[0], board.columns)),
            ] : []}
            onAction={(action, value) => {
              const ids = menuCards.map((c) => c.id);
              closeCardMenu("action");
              if (action === "move" && (value === "earlier" || value === "later")) {
                reorderCardInCell(menuCards[0], value);
                return;
              }
              if (action === "move" && (value === "sub-previous" || value === "sub-next")) {
                stepCardSubColumn(menuCards[0], value);
                return;
              }
              void runCardAction(ids, action, value);
            }}
            onClose={closeCardMenu}
          />
        );
      })()}

      {whyStaleCardId !== null && (() => {
        const whyCard = board.cards.find((c) => c.id === whyStaleCardId);
        const whyColumn = whyCard && board.columns.find((c) => c.id === whyCard.column);
        // The card or column vanished (a live update): close instead of leaving a dead id.
        if (!whyCard || !whyColumn) { queueMicrotask(() => setWhyStaleCardId(null)); return null; }
        return (
          <StaleWhyDialog
            card={whyCard}
            column={whyColumn}
            boardStalenessDays={board.staleness_threshold_days ?? 14}
            userDateFormat={userDateFormat}
            canConfigureColumns={isAdmin}
            onClose={() => setWhyStaleCardId(null)}
            onChange={isAdmin ? () => openStalenessForColumn(whyColumn.id) : undefined}
          />
        );
      })()}
      {deleteTargetIds && (() => {
        const delCards = deleteTargetIds.map((id) => board.cards.find((c) => c.id === id)).filter((c): c is Card => !!c);
        return (
          <CardDeleteConfirm
            boardId={board.id}
            cards={delCards}
            canModifyAll={isAdmin || isBoardModerator}
            currentUserId={currentUser?.id ?? null}
            actionContext={cardActionContext}
            onDeleted={(ids) => {
              ids.forEach((id) => onCardDeleted(id));
              const sel = cardActionStateRef.current.selectedCardIds;
              if (ids.length === deleteTargetIds.length && deleteTargetIds.every((id) => sel.has(id)) && sel.size === ids.length) clearSelection();
            }}
            onClose={(failure, canceled) => {
              const firstId = deleteTargetIds[0];
              setDeleteTargetIds(null);
              const sel = cardActionStateRef.current.selectedCardIds;
              const wholeSelection = delCards.length === sel.size && delCards.every((c) => sel.has(c.id));
              if (failure) reportCardAction(failure, "failed", wholeSelection);
              else if (!canceled && delCards.length > 0) reportCardAction(successMessage("delete", delCards), "shown");
              setTimeout(() => focusCardOrBoard(firstId), 0);
            }}
          />
        );
      })()}
      {/* The shared toast region renders here: the next DOM sibling after the
          grid and before BulkActionToolbar, so one Tab from the focused card
          reaches the first toast action (frontend/CLAUDE.md § Toasts). */}
      <ToastRegionSlot />

      {selectedCardIds.size > 0 && canEdit && (
        <BulkActionToolbar
          board={board}
          selectedCardIds={selectedCardIds}
          onCardsUpdated={(cards) => cards.forEach((c) => onCardDetailUpdated(c))}
          onCardsDeleted={(ids) => ids.forEach((id) => { onCardDeleted(id); })}
          onCardsArchived={(ids) => { ids.forEach((id) => { onCardArchived(id); }); if (ids.length > 0) showArchiveToast(); }}
          onClearSelection={clearSelection}
          currentUser={currentUser}
          cardActionCtx={cardActionContext}
          message={bulkMessage}
          onMessageChange={setBulkMessage}
          held={bulkHeld}
          onHeldChange={setBulkHeld}
          onSelectCards={(ids) => setSelectedCardIds(new Set(ids))}
          onMoveBack={moveBack}
          onStepMove={() => retireNoticeRef.current("tip_sub_columns")}
          onEntryMove={() => retireNoticeRef.current("tip_entry_requirements")}
        />
      )}

      {peekCard && !selectedCard && (
        <SectionErrorBoundary section="Card summary">
          <CardSummary
            key={peekCard.id}
            card={peekCard}
            board={board}
            canEdit={canEdit}
            onClose={() => setPeekCardId(null)}
            onOpenCard={(card) => { setPeekCardId(null); setSelectedCard(card); }}
            onMoveCard={async (...args) => onMoveCard(...args)}
            onForceMoveCard={(...args) => forceMoveCardTo(...args)}
            onEntryFillIn={onEntryFillIn}
            currentUserId={currentUser?.id}
            onCardUpdated={onCardDetailUpdated}
            movesPaused={movesPaused}
            // Phone only (#2277): reorder within the cell, which on the grid is a drag.
            // Over the cards the filter shows, as PhoneBoard does.
            cellOrder={isPhone ? cellOrderOf(board.cards, peekCard, filteredCardIds, board.columns.find((c) => c.id === peekCard.column)) : undefined}
            userDateFormat={userDateFormat}
            userTimezone={userTimezone}
          />
        </SectionErrorBoundary>
      )}

      {selectedCard && (
        <SectionErrorBoundary section="Card detail" key={selectedCard.id} onDismiss={() => setSelectedCard(null)}>
          <CardDetail
            // Remount on card change (#449). CardDetail seeds localCard and its
            // collapsible-section state from useState(card) initializers. Its only
            // prop-sync is a version-keyed effect for the Move popover and the
            // card's location (#1773), so without a key, opening a different card from
            // a relation row would render the previous card's title, weight and
            // relations while the new card's data loads.
            key={selectedCard.id}
            card={liveSelectedCard ?? selectedCard}
            board={board}
            initialTab={selectedCard.id === tourCardId ? "comments" : assigneeFocusCardId === selectedCard.id ? "details" : undefined}
            focusAssignee={assigneeFocusCardId === selectedCard.id}
            onOpenBoardSettings={isAdmin ? () => { setSettingsInitialTab("field-sets"); setShowSettings(true); } : undefined}
            onOpenCardSections={openCardSections}
            childCardsPointer={childCardsPointer}
            onOpenBoardHistory={openBoardHistory}
            onShowRelations={() => showCardInRelations(selectedCard.id)}
            onClose={() => setSelectedCard(null)}
            onDeleted={(id) => { onCardDeleted(id); setSelectedCard(null); }}
            onUpdated={onCardDetailUpdated}
            onArchived={(id) => { onCardArchived(id); setSelectedCard(null); showArchiveToast(); }}
            // Forward every argument: the fifth, gatesPassed, is the chosen sub-column stop (#1102).
            onMoveCard={async (...args) => onMoveCard(...args)}
            onForceMoveCard={(...args) => forceMoveCardTo(...args)}
            onEntryFillIn={onEntryFillIn}
            movesPaused={movesPaused}
            // Phone only (#2359): the peek sheet's reorder, in the detail panel a tap opens (#2358).
            cellOrder={isPhone ? cellOrderOf(board.cards, liveSelectedCard ?? selectedCard, filteredCardIds, board.columns.find((c) => c.id === (liveSelectedCard ?? selectedCard)?.column)) : undefined}
            // Previous / Next (Alt+↑ / Alt+↓, #2905): the visible cards in board order.
            adjacentCardIds={computeAdjacentCardIds(board.cards, board.columns, renderedLanes, liveSelectedCard ?? selectedCard, filteredCardIds, cardStepDrawn)}
            stepFocus={sheetStep && sheetStep.cardId === (liveSelectedCard ?? selectedCard)?.id ? sheetStep.via : null}
            userDateFormat={userDateFormat}
            userTimeFormat={userTimeFormat}
            userTimezone={userTimezone}
            currentUser={currentUser}
            closeEditorOnEnter={closeEditorOnEnter}
            refreshSignal={cardDetailRefreshTick}
            childrenRefreshSignal={childrenRefreshTick}
            extensionRefreshSignal={extensionRefreshTick}
            blockFormRequest={blockFormRequest}
            tabRequest={tabRequest}
            backToParentId={childrenNav?.cardId === selectedCard.id ? childrenNav.fromParent : null}
            backScroll={childrenNav?.cardId === selectedCard.id ? childrenNav.fromScroll : null}
            focusChildId={childrenNav?.cardId === selectedCard.id ? childrenNav.focusChild : null}
          />
        </SectionErrorBoundary>
      )}

      {isAdmin && showAddColumn && (
        <AddColumnModal
          boardId={board.id}
          boardColors={boardColors}
          positionOptions={columnPositionOptions(board.columns)}
          position={newColumnIndex === 0 ? "start" : String(board.columns[newColumnIndex - 1].id)}
          onPositionChange={(value) => setPlacement(value === "start" ? [] : board.columns.slice(0, board.columns.findIndex((c) => String(c.id) === value) + 1).map((c) => c.id))}
          willBecomeIntake={wouldBecomeIntakeColumn(board.columns, newColumnIndex)}
          replacesIntake={intakeColumnId !== null}
          onAdded={handleColumnAdded}
          initialName={addDialogName}
          onClose={() => { setShowAddColumn(false); setPlacement(null); setAddDialogName(""); }}
          // #3336: the opener can be gone (empty state button, ⌘K from nowhere); never drop focus to <body>.
          restoreFocusTo={() => scrollEl}
        />
      )}

      {isAdmin && showAddSwimlane && (
        <AddSwimlaneModal
          boardId={board.id}
          boardColors={boardColors}
          positionText={newSwimlanePositionText(board.swimlanes, insertSwimlanePosition)}
          initialName={addDialogName}
          onAdded={(swimlane) => { handleSwimlaneAdded(swimlane); setShowAddSwimlane(false); setInsertSwimlanePosition(null); setAddDialogName(""); }}
          onClose={() => { setShowAddSwimlane(false); setInsertSwimlanePosition(null); setAddDialogName(""); }}
          restoreFocusTo={() => scrollEl}
        />
      )}

      {boardWideOverlays}

      {currentUser && !currentUser.has_completed_tour && (
        <OnboardingTour
          // #3676: a card in the address counts before the effect above has opened it, so the tour never flashes first.
          // A missing or archived card clears the address and opens nothing, so the tour then starts.
          waitForCard={!tourReplayed && (selectedCard != null || peekCard != null || (isRouteBoard && Boolean(Number(searchParams.get("card")))))}
          canMoveCards={roleCanEditCards(board.current_user_role)}
          // #975: the column menu's copy is role-specific; Children and Matrix mode leave out what they do not draw, and
          // Add a card is left out where no cell takes a card (the same predicate as BoardCell and PhoneBoard).
          canManageColumns={isAdmin}
          hasExampleCards={hasExampleCards}
          mode={currentLayout}
          hasAddTarget={hasEmptyAddableCell({
            canEdit,
            phone: isPhone,
            columns: board.columns,
            laneIds: board.swimlanes.filter((s) => !renderHiddenSwimlaneIds.has(s.id)).map((s) => s.id),
            cards: board.cards,
            hiddenColumnIds,
            collapsedColumnIds,
            collapsedLaneIds: shownCollapsedSwimlaneIds,
          })}
          // Demo refuses comments (#1179): its comment box is drawn disabled, so the tour does not point at it.
          canComment={roleCanComment(board.current_user_role) && !demoMode}
          hasOpenCard={selectedCard != null && selectedCard.id !== tourCardId}
          onOpenTourCard={openTourCard}
          onCloseTourCard={closeTourCard}
          onComplete={() => {
            if (currentUser && onUserUpdated) {
              onUserUpdated({ ...currentUser, has_completed_tour: true });
            }
          }}
        />
      )}

      {pendingPolicyMove && (() => {
        const { cardId, columnId, swimlaneId } = pendingPolicyMove;
        const card = board.cards.find((c) => c.id === cardId);
        const target = board.columns.find((c) => c.id === columnId);
        const source = card ? board.columns.find((c) => c.id === card.column) : undefined;
        // The card or a column went away over the socket: the effect above
        // cancels the held move on this same commit.
        if (!card || !target || !source) return null;
        return (
          <PolicyConfirmModal
            // The criteria text is in the key: an admin editing the policy
            // over the socket while this is open remounts it with every box
            // unchecked, so a new criterion can never be skipped.
            key={`${cardId}:${columnId}:${entryCriteriaFor(card, target).join("\u0001")}`}
            cardTitle={card.title}
            targetColumnName={target.name}
            sourceColumnName={source.name}
            criteria={entryCriteriaFor(card, target)}
            onConfirm={() => {
              setPendingPolicyMove(null);
              // The end of the cell as it is now, not at the drop: a card added while the checklist was open
              // would otherwise end up below this one (#3360).
              const position = appendPosition(
                board.cards.filter((c) => c.column === columnId && c.swimlane === swimlaneId && c.id !== cardId),
              );
              commitCardMove(card, columnId, swimlaneId, position, pendingPolicyMove.gatesPassed);
              settleCard(card.id);
              focusCardSoon(cardId);
            }}
            onCancel={() => {
              setPendingPolicyMove(null);
              setDndAnnouncement(`Move canceled, card '${card.title}' stays in column '${source.name}'`);
              focusCardSoon(cardId);
            }}
          />
        );
      })()}

      {confirmDeleteColumn && (() => {
        const cardCount = board.cards.filter((c) => c.column === confirmDeleteColumn.id).length;
        // Name-typed confirmation is required when the column has cards (#965).
        // Empty columns keep the simple Cancel/Delete flow because there's nothing
        // destructive to mistype against. Pattern mirrors the board-deletion
        // danger-zone in BoardSettingsModal.
        const requireType = cardCount > 0;
        const canConfirm = !requireType || deleteColumnInput === confirmDeleteColumn.name;
        const reapplied = requirementsReappliedByTrackRemoval({
          column: confirmDeleteColumn,
          columns: board.columns,
          swimlanes: board.swimlanes,
          keptFieldIds: new Set(),
          deleting: true,
          fieldName: (id) => board.custom_field_definitions?.find((d) => d.id === id)?.name,
          definitions: board.custom_field_definitions,
          fieldSets: board.custom_field_sets,
        });
        const closeDialog = () => {
          setConfirmDeleteColumn(null);
          setDeleteColumnInput("");
        };
        return (
          <ModalWrapper
            open
            onClose={closeDialog}
            title="Delete column?"
            maxWidth="max-w-sm"
            // #2204 class: the column header (the opener) unmounts with the column, so focus goes
            // to the stable board scroll region (tabIndex -1) instead of <body>.
            restoreFocusTo={() => scrollEl}
          >
            <p className="text-fg-tertiary text-sm mb-1 break-words">
              <span className="text-fg font-medium">{confirmDeleteColumn.name}</span> will be permanently deleted.
            </p>
            {cardCount > 0 && (
              <p className="text-danger text-sm mb-1">
                {cardCount} active card{cardCount !== 1 ? "s" : ""} in this column will also be deleted.
              </p>
            )}
            <p className="text-danger text-sm mb-1">
              If the column contains any archived cards, they will also be permanently deleted.
            </p>
            {/* #2836: the column's tracks go with it; a field left with no track loses its lane exceptions (#2832). */}
            {reapplied.length > 0 && (
              <ul id="delete-column-reapplied-list" data-testid="delete-column-reapplied-requirements" className="mb-1 rounded border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-on-tint">
                {reapplied.map((w) => (
                  <li key={w.fieldId} className="flex gap-2"><WarningIcon size={12} className="mt-1" /><span className="min-w-0">{reappliedRequirementLine(w)}</span></li>
                ))}
              </ul>
            )}
            {/* #2788: done columns are read as they are now, so a deleted one's completions leave past analytics. Warned, never refused. */}
            {confirmDeleteColumn.is_done && (
              <p className="text-fg-tertiary text-sm mb-1" data-testid="delete-done-column-analytics-warning">
                Analytics will stop counting the cards finished here, so past throughput, cycle time and cumulative flow will change.
              </p>
            )}
            <p className="text-fg-muted text-sm mb-5">This cannot be undone.</p>
            {requireType && (
              <div className="mb-5">
                <label htmlFor="delete-column-confirm-input" className="block text-xs text-fg-muted mb-1 break-words">
                  Type <span className="text-fg-secondary font-mono">{confirmDeleteColumn.name}</span> to confirm deletion.
                </label>
                <input
                  id="delete-column-confirm-input"
                  type="text"
                  autoFocus
                  value={deleteColumnInput}
                  onChange={(e) => setDeleteColumnInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !isImeComposing(e) && canConfirm) {
                      e.preventDefault();
                      // onColumnDeleted (useBoard.removeColumn) does its own
                      // optimistic update + reload-on-failure and never rejects.
                      void onColumnDeleted(confirmDeleteColumn.id);
                      closeDialog();
                    }
                  }}
                  placeholder={confirmDeleteColumn.name}
                  className="w-full bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-danger-emphasis focus:border-transparent placeholder-fg-muted"
                />
              </div>
            )}
            <div className="flex items-center justify-end gap-3">
              <button
                onClick={closeDialog}
                className="text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 text-sm rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  // onColumnDeleted (useBoard.removeColumn) does its own
                  // optimistic update + reload-on-failure and never rejects.
                  void onColumnDeleted(confirmDeleteColumn.id);
                  closeDialog();
                }}
                disabled={!canConfirm}
                aria-describedby={reapplied.length > 0 ? "delete-column-reapplied-list" : undefined}
                className="bg-danger-bg hover:bg-danger-bg-hover text-on-danger px-3 py-1.5 text-sm rounded font-medium focus:outline-none focus:ring-2 focus:ring-danger-emphasis disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Delete
              </button>
            </div>
          </ModalWrapper>
        );
      })()}
    </CardFaceClockContext.Provider>
    </RollupLoadingContext.Provider>
    </WeightLimitActiveContext.Provider>
    </CardSectionsContext.Provider>
    </NeedsReassignmentContext.Provider>
    </PeopleContext.Provider>
  );
}
