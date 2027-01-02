import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useResolvedCardSections } from "../Board/cardSections";
import { Link, useInRouterContext } from "react-router-dom";
import { flushSync } from "react-dom";
import { chartTint } from "../../utils/chartScale";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { BOARD_SCROLL_SELECTOR, classifyTransition, findBoardCardElement, isBoardTreePointerEvent, useCardSheetPlacement } from "../../hooks/useCardSheetPlacement";
import type { SheetPlacement } from "../../hooks/useCardSheetPlacement";
import { useCardSheetDockedPref } from "../../hooks/useCardSheetDockedPref";
import { useCardSectionsOpenPref } from "../../hooks/useCardSectionsOpenPref";
import { claimDeparture, departSheet, dropOwnDeparture, playTransition, prefersReducedMotion } from "./cardSheetMotion";
import CardKeyFacts from "./CardKeyFacts";
import CardDimensionsSection from "./CardDimensionsSection";
import { buildKeyFacts, suggestedWeight } from "../../utils/cardKeyFacts";
import { columnLimitModes, hasActiveWeightLimit } from "../../utils/placementLimits";
import { canEditCardContent, canModifyOthersContent, canModifyOthersContentInDemo } from "../../utils/cardContentAccess";
import type { KeyFactTarget } from "../../utils/cardKeyFacts";
import { useConfirmFocusReturn } from "../../hooks/useConfirmFocusReturn";
import { useConfirmAnnouncement } from "../../hooks/useConfirmAnnouncement";
import { useAutosaveStatus } from "../../hooks/useAutosaveStatus";
import { POPOVER_VIEWPORT_MARGIN, visibleMaxHeight } from "../../hooks/useAnchoredPlacement";
import AutosaveIndicator from "../Common/AutosaveIndicator";
import ActiveMark from "../Common/ActiveMark";
import { sendFromMoveForm } from "../../utils/refusalOrigin";
import { entryNeedsLine, entryNextStep, entryRefusal, isHardLimit, limitBlockedMessage, limitCounts, limitNextStep, limitRefusal } from "../Board/moveBlockedMessages";
import { unmetEditors, type EntryFillTarget } from "../Board/entryResolve";
import type { LimitRefusal } from "../Board/moveBlockedMessages";
import type { BoardFull, Card, CardAttachment, CardChecklistItem, CardComment, CardExtensionField, CardExtensionSection, Label, Priority, User } from "../../types";
import { userDisplayName } from "../../types";
import SelectDropdown from "../Common/SelectDropdown";
import LinksAndFiles from "./LinksAndFiles";
import { InlineRenameContext, type InlineRename } from "./RichInline";
import CardPinnedStrip from "./CardPinnedStrip";
import CardWeightPrompt from "./CardWeightPrompt";
import InlineOverride from "../Board/InlineOverride";
import type { LinkItem } from "./linksAndFilesItems";
import type { LinksCommand } from "./LinksAndFiles";
import { useCardUploads } from "./useCardUploads";
import { dragFileCount, fieldName, inlineUploadErrorCopy, isFileDrag, pasteTarget, readTransfer, routeDrop, routePaste, screenshotName } from "./cardPaste";
import type { PasteTarget } from "./cardPaste";
import { REMOVE_UNDO_MS } from "./linksAndFilesItems";

// The rich editors that take pasted and dropped images themselves (#3268).
const INLINE_PASTE_TARGETS: ReadonlySet<PasteTarget> = new Set<PasteTarget>(["description", "comment"]);
import type { PasteAction } from "./cardPaste";
import { useToast } from "../../contexts/useToast";
import { useMountedRef } from "../../hooks/useMountedRef";
import { hiddenAttachmentIds, useLinkRemoval } from "./useLinkRemoval";
import { getCard, deleteCard, archiveCard, getCardTimeline, getCardComments, addCardComment, deleteComment, editComment, updateCard, getCardAttachments, uploadCardAttachment, deleteCardAttachment, updateCardAttachment, getChecklist, addChecklistItem, updateChecklistItem, deleteChecklistItem } from "../../api/cards";
import type { AttachmentUploadOptions } from "../../api/cards";
import type { AttachmentUploadDetails, CardOverrideRequest, CardPatch, TimelineCounts, TimelinePage } from "../../api/cards";
import { moveChoices, parseMoveChoice } from "../../utils/cardActions";
import { cardSubColumnIndex, currentStopIndex, isGatedStage, movesBackWithinColumn, moveStopKey, moveStops, stageSubColumns } from "../../utils/stages";
import { createLabel } from "../../api/boards";
import { PALETTE_COLORS, PRIORITY_COLORS, readableTextOn } from "../../constants/colors";
import ColorSwatchPicker from "../Common/ColorSwatchPicker";
import { focusEnclosingDialog } from "../../utils/focusEnclosingDialog";
import { hasOpenDismissLayer } from "../../utils/dismissLayer";
import ActivityTabPanel from "./ActivityTabPanel";
import { ALL_TOGGLES, historyToggleOf, type HistoryToggle } from "./historyToggles";
import SectionLoadFailure from "./SectionLoadFailure";
import CommentEditForm from "./CommentEditForm";
import CommentBody from "./CommentBody";
import { NextActionPanel } from "./NextActionPanel";
import { resolveNextAction } from "./nextAction";
import { CARD_DETAIL_TAB_LABELS, HISTORY_PAGE_LIMIT, cardDetailTabsFor, getRememberedCardDetailTab, rememberCardDetailTab, type CardDetailTab, cardCanHaveChildren } from "./cardDetailTabMemory";
import { roleCanComment, roleCanEditCards } from "../../utils/boardRoles";
import ChildCardsPointer, { type ChildCardsPointerProps } from "./ChildCardsPointer";
import CardChildrenTab from "./CardChildrenTab";
import { childrenCount, useCardChildren } from "./cardChildren";
import { lastActivitySummary } from "../../utils/cardTimelineLabels";
import { usePeople } from "../../contexts/PeopleContext";
import { dropUnknownLabels } from "../../utils/cardLabels";
import { isStaleCard } from "../../utils/cardVersion";
import { formatDateStr, formatDateTimeUser, formatRelativeTime, isPlausibleDateInput, onPageHide, todayInTimezone } from "../../utils/date";
import { ChangedElsewhereError, fieldSaveFailureReason, lateActionFailureToast, lateSaveFailureToast, removalRefusalReason, type ReportActionFailure } from "../../utils/fieldSaveFailure";
import { OUTSIDE_MOVE_EVENT } from "../../utils/outsideMove";
import { useSharedMinuteClock } from "../../hooks/useSharedMinuteClock";
import PlannedMoveWarning, { firstColumnId, plannedMoveWarningText } from "./PlannedMoveWarning";
import CardNeededField from "./CardNeededField";
import type { UserDatePrefs } from "../../utils/date";
import { isOverdue } from "../../utils/cardUrgency";
import { carryReadOnlyParts, keepUnsaved, undoRefusedPatch, useLiveCardFields } from "./useLiveCardFields";
import { buttonClasses } from "../Page/buttonClasses";
import RichTextEditor from "./RichTextEditor";
import { descriptionDraftBlocks, descriptionDraftUnsaved, registerComposerDraftGuard } from "./descriptionDraftGuard";
import { beginCommentPost, commentDraftKey, editDraftKey, finishCommentPost, mayHaveSaved, onCommentPosted, readCommentDraft, readEditDraft, unusedBy, writeCommentDraft, writeEditDraft } from "./commentDraft";
import KeptCommentText from "./KeptCommentText";
import { plainToMarkdown } from "../../utils/richComment";
import Avatar from "../Common/Avatar";
import ModalWrapper from "../shared/ModalWrapper";
import CustomFieldEditRow from "./CustomFieldEditRow";
import FieldSetBlocks, { RequiredToEnter } from "./FieldSetBlocks";
import { CardExtensionFailure, CardExtensionSectionList } from "./CardExtensionSections";
import { useCardExtensionSections } from "./useCardExtensionSections";
import CardHiddenValuesRow from "./CardHiddenValuesRow";
import { cardAddActions, cardSectionPresence, type CardAddActionKey } from "./cardSectionPresence";
import SectionSkeleton from "./SectionSkeleton";
import { useKeyboardUp } from "../../hooks/useKeyboardUp";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { usePhoneLandscape } from "../../hooks/usePhoneLandscape";
import CardPhoneBar from "./CardPhoneBar";
import { columnRulesById } from "../../utils/columnRulesLine";
import { cardMoveAccess } from "../../utils/cardMoveAccess";
import CardCommentComposer from "./CardCommentComposer";
import CardSectionChips, { type SectionChip } from "./CardSectionChips";
import CardSectionHeading from "./CardSectionHeading";
import { progressSummary } from "./cardSectionSummary";
import CardTimePerStage from "./CardTimePerStage";
import CardStaleStatus from "./CardStaleStatus";
import type { CardTabSectionKey } from "./cardTabSections";
import CardRelationsSection from "./CardRelationsSection";
import CardParentSection from "./CardParentSection";
import CardExternalRefSection from "./CardExternalRefSection";
import CardBlockSection, { type BlockFormMode } from "./CardBlockSection";
import { openNativeDatePicker } from "../../utils/nativeDatePicker";
import { failureReason, isLimitFailure } from "../../utils/moveFailure";
import { canOverride, inlineOverrideHint, overrideEligibility, overrideHint, overrideLabel } from "../../utils/forceOverride";
import { boardHasEntryRequirements, cardEntryDetailLine, cardEntryUnmetCount, cardEntryUnmetFieldIds, entryMode, entryNeedLabel } from "../../utils/entryRequirements";
import GateReasonField from "./GateReasonField";
import OverrideReasonForm from "../Board/OverrideReasonForm";
import type { MoveOutcome } from "../../hooks/useBoard";
import { importedNote } from "../../utils/importedHistory";
import { DEMO_COMMENT_REASON, DEMO_UPLOAD_REASON, DEMO_DELETE_COMMENT_REASON, DEMO_CARD_DETAIL_NOTE, DEMO_EXTERNAL_REF_REASON, DEMO_CARD_FOOTER_NOTE, DEMO_LINK_REASON } from "../../constants/demoCopy";
import { useInstanceFlags } from "../../contexts/InstanceFlagsContext";
import { colorChipStyle } from "../../utils/colorContrast";
import { isImeComposing } from "../../utils/imeComposition";
import { markCardSheetKey, shouldIgnoreShortcut } from "../../utils/keyboard";
import { formatShortcut, formatAriaKeyshortcuts } from "../../utils/platform";
import { isAssignableMember } from "../../utils/assignableMembers";
import CardSheetDockToggle from "./CardSheetDockToggle";
import HelpLink from "../Common/HelpLink";
import ChecklistItemControls from "./ChecklistItemControls";
import { checklistToday } from "../../utils/checklistFaceSuffix";
import { parentSingular } from "../../utils/parentItemNames";
import { activeDueDate } from "../../utils/plannedFields";
import { CheckIcon } from "../Common/StatusIcons";
import MoveRefusalNote from "./MoveRefusalNote";
import { forecastFullLabel, moveRefusalsFor } from "../../utils/dropForecast";
import { ChevronDownIcon } from "../Layout/shellIcons";
import { singleKeyShortcutBlocked } from "../../utils/singleKeyShortcuts";
import { countedWeight } from "../../utils/weight";

/** How a save that fails after the sheet closed names its field (#3508). A custom field uses its own name. */
const PATCH_FIELD_LABELS: Readonly<Record<string, string | undefined>> = {
  title: "Title", description: "Description", next_action: "Next action", assignee_id: "Assignee", priority: "Priority",
  due_date: "Due date", weight: "Weight", label_ids: "Labels", external_ref: "Pull request link",
};

/** The #445 card-face fields, recomputed from the detail sheet's checklist so
 *  the face suffix updates at once after a local edit. Mirrors the server's
 *  _checklist_open_due_dates / _checklist_open_assignee_ids. */
/** The sections an empty card collapses into the "Add to this card" row (#3305). */
type AddRowSection = "checklist" | "links" | "connected";
const NO_ADD_ROW_SECTIONS: ReadonlySet<AddRowSection> = new Set();
/** Marks `key` as shown for `cardId`; a state for another card starts from none. */
const withShownSection = (cardId: number, key: AddRowSection) =>
  (prev: { cardId: number; keys: ReadonlySet<AddRowSection> }) => {
    const keys = prev.cardId === cardId ? prev.keys : NO_ADD_ROW_SECTIONS;
    return keys.has(key) && prev.cardId === cardId ? prev : { cardId, keys: new Set(keys).add(key) };
  };
/** Dashed, labeled-by-text add button, the "+ Add relation" style (exempt from the boundary-token rule: its text names it). */
const ADD_ROW_BUTTON =
  "max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 inline-flex items-center gap-1 text-xs text-fg-secondary hover:text-fg border border-dashed border-line-strong hover:border-line-emphasis rounded px-2.5 py-1 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

/** The sections CardDetail reads itself (Links and files and Relations read their own lists). */
type SheetRead = "comments" | "attachments" | "checklist";

function checklistFaceFields(items: CardChecklistItem[]) {
  const open = items.filter((i) => !i.is_checked);
  return {
    checklist_open_due_dates: open.flatMap((i) => (i.due_date ? [i.due_date] : [])).sort((a, b) => a.localeCompare(b)),
    checklist_open_assignee_ids: open.flatMap((i) => (i.assignee ? [i.assignee.id] : [])),
  };
}

interface Props {
  card: Card;
  /** Opens Board settings → Field sets (#2570); omitted where the host has no settings modal. */
  onOpenBoardSettings?: () => void;
  /** Opens Board settings → Cards (#2905); passed to board admins only. It is the "Turn back on" of the Hidden on this board row. */
  onOpenCardSections?: () => void;
  /** #3492: the "Set up child cards" line under the checklist. BoardView passes it only while the board has child
   *  cards off, the viewer can edit cards and has not dismissed it; omitted, the line never shows. */
  childCardsPointer?: ChildCardsPointerProps;
  /** Closes this sheet and opens the board's Full history view, `?view=history` (#2905). Omitted where the host has none. */
  onOpenBoardHistory?: () => void;
  /** Closes this sheet and opens Relations view with this card in focus (#3551). Omitted where the host has none. */
  onShowRelations?: () => void;
  board: BoardFull;
  onClose: () => void;
  onDeleted: (id: number) => void;
  /** `patched`: not a saved card from the server but the live one with a new count, so its version is not this write's (#3508). */
  onUpdated: (card: Card, opts?: { patched?: boolean }) => void;
  onArchived: (cardId: number) => void;
  /** `gatesPassed` only for a chosen sub-column stop of a split stage (#1102); omitted is the server default. */
  onMoveCard?: (cardId: number, columnId: number, swimlaneId: number, position: number, gatesPassed?: number, gateReason?: string) => Promise<MoveOutcome | void>;
  // Admin override for a limit-refused move, with the popover's own target
  // (useBoard.forceMoveCardTo). The Move-blocked toast's override is outside
  // this panel's focus trap (#1732), so keyboard users cannot reach it while
  // the panel is open; the popover offers it itself (#1772). Omitted: no
  // override is shown.
  onForceMoveCard?: (cardId: number, columnId: number, swimlaneId: number, position: number, gatesPassed?: number, reason?: string) => Promise<MoveOutcome>;
  /**
   * "Fill in" on an entry refusal in the Move popover (#2571): opens the board's EntryResolveDialog for the
   * refused target column, which lists every unmet item and sends the move again. Omitted, Fill in jumps to
   * the first unmet field on this sheet.
   */
  onEntryFillIn?: (target: EntryFillTarget) => void;
  /**
   * The board is offline (#2325, spec § States): the Move button and the column
   * fact stay in place but are disabled, with the reason in text.
   */
  movesPaused?: boolean;
  /**
   * The card's place in its cell (#2359, phone only; `cellOrderOf`). Given, the panel
   * offers Move earlier / Move later with the summary's handler: the phone has no drag.
   */
  cellOrder?: { index: number; count: number; earlier: number | null; later: number | null };
  userDateFormat?: string;
  userTimeFormat?: string;
  userTimezone?: string;
  currentUser?: User | null;
  closeEditorOnEnter?: boolean;
  // Bumped by BoardView whenever a `card.updated` WebSocket event arrives for
  // this card (e.g. another user added a comment, toggled a checklist item,
  // or uploaded an attachment). The card's own fields (title, description,
  // etc.) are intentionally NOT live-synced here — see the `key`-based
  // remount note in BoardView — but comments/checklist/attachments are
  // fetched collections with no in-progress-edit risk, so they refetch.
  refreshSignal?: number;
  /** Bumped by BoardView on a `card.children_changed` ping for this card: re-reads the Children tab only (#2209). */
  childrenRefreshSignal?: number;
  /** Bumped by BoardView on a `card.extension_changed` ping for this card, and on a reconnect: re-reads the extension sections and the history, which gained a row (#2452). */
  extensionRefreshSignal?: number;
  /**
   * Opens the block (or unblock) form with its field focused, as requested by
   * the card context menu or the ⌘K palette (#2059). `seq` changes per
   * request, so asking again for the card already open re-opens the form.
   * Ignored when this user cannot block the card or the card is already in
   * the requested state.
   */
  /** A deep link asking an open card to switch tab; `n` changes on every request (#967). */
  tabRequest?: { tab: CardDetailTab; n: number };
  /**
   * The tab to open on, without touching the session's remembered tab (#3183: the onboarding tour opens a card on
   * Comments and history to show the comment box, and must not change where the user's next card opens).
   */
  initialTab?: CardDetailTab;
  /**
   * The cards Previous and Next (Alt+↑ / Alt+↓) open (#2905), from `adjacentCardIds`. Absent: no
   * step controls and the keys do nothing (a caller with no board order to step through).
   */
  adjacentCardIds?: { previous: number | null; next: number | null };
  /**
   * Set when this card was opened by Previous or Next (#2905): focus starts on the button that was
   * used, so a second Enter steps again instead of landing on Close. Any other open focuses Close.
   */
  stepFocus?: "previous" | "next" | null;
  /**
   * The parent card whose Children tab opened this card (#2209): when it is this card's visible parent, the
   * header shows "‹ <parent title>" (named "Back to <parent title>"), which reopens that Children tab with
   * focus on this card. Any other value, or a parent the viewer cannot open, shows the ordinary header.
   */
  backToParentId?: number | null;
  /** The parent board's scroll (`from_scroll`, #2740), handed back through "‹ parent" as `restore_scroll`. */
  backScroll?: string | null;
  /** On a parent: the child the Children tab focuses when it opens (the child's Back link returns here). */
  focusChildId?: number | null;
  /** #3203: opened from a card with the Needs reassignment cue; focus lands on Assignee instead of Close. */
  focusAssignee?: boolean;
  blockFormRequest?: { mode: "block" | "unblock"; seq: number } | null;
}

// eslint-disable-next-line react-refresh/only-export-components -- intentional utility export, used by tests and co-located with the component for cohesion
export function formatCommentTime(iso: string, user?: UserDatePrefs | null): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  // For dates older than 24 hours use the user's preferred format so the
  // timestamp matches the format they see everywhere else in the app.
  return formatDateTimeUser(iso, user);
}


const PRIORITY_OPTIONS: { value: Priority; label: string; color: string }[] = [
  { value: "low",    label: "Low",    color: PRIORITY_COLORS.low },
  { value: "medium", label: "Medium", color: PRIORITY_COLORS.medium },
  { value: "high",   label: "High",   color: PRIORITY_COLORS.high },
  { value: "urgent", label: "Urgent", color: PRIORITY_COLORS.urgent },
];

/**
 * The server's own reason for a 400 refusal that carries a string `detail`
 * (a per-card cap reached: attachments #2007, comments and checklist items
 * #2376), else null so the caller falls back to its generic message. A field
 * validation 400 has no top-level `detail` and also answers null.
 */
function refusalDetail(err: unknown): string | null {
  const res = (err as { response?: { status?: number; data?: { detail?: unknown } } } | null)?.response;
  if (res?.status === 400 && typeof res.data?.detail === "string" && res.data.detail) return res.data.detail;
  return null;
}

/** Controls whose click still works when it also dismisses the card detail sheet (#1914). */
const OUTSIDE_CONTROL_SELECTOR = 'button, a[href], input, select, textarea, label, summary, [role="button"], [role="tab"], [role="link"], [role="menuitem"]';

/** How long scroll tracking pauses after a chip jump starts its smooth scroll. */
const CHIP_JUMP_SETTLE_MS = 1000;
/** #3175: the chip row hides only when the card fits with this much room to spare, so rounding never makes it flicker. */
const CHIP_ROW_HIDE_SLACK_PX = 4;
/** A section is "in view" once its top is this far below the scroll body's top (under the chip bar). */
const SECTION_ACTIVE_OFFSET_PX = 72;

const TAB_LABELS = CARD_DETAIL_TAB_LABELS;
/** The timeline groups the Comments and history tab leaves to the comment thread (stable reference). */
const COMMENT_GROUP = ["comment"] as const;

/** The columns after `columnId` in board order (#2371): what Add child's "Needed" offers. */
function laterParentColumns(columns: { id: number; name: string; position: number }[], columnId: number) {
  const sorted = [...columns].sort((a, b) => a.position - b.position);
  const at = sorted.findIndex((c) => c.id === columnId);
  return at < 0 ? [] : sorted.slice(at + 1).map((c) => ({ id: c.id, name: c.name }));
}

export default function CardDetail({ childCardsPointer, onOpenBoardSettings, onOpenCardSections, onOpenBoardHistory, onShowRelations, card, board, onClose, onDeleted, onUpdated, onArchived, onMoveCard, onForceMoveCard, onEntryFillIn, movesPaused = false, cellOrder, userDateFormat = "MM/DD/YYYY", userTimeFormat: _userTimeFormat = "12h", userTimezone = "", currentUser = null, closeEditorOnEnter = false, refreshSignal = 0, childrenRefreshSignal = 0, extensionRefreshSignal = 0, blockFormRequest = null, tabRequest, initialTab, adjacentCardIds, stepFocus = null, backToParentId = null, backScroll = null, focusChildId = null, focusAssignee = false }: Props) {
  const people = usePeople();
  useSharedMinuteClock(); // comment, history, blocked and dimension times in the sheet and its panels keep ticking (#3375)
  const [localCard, setLocalCard] = useState<Card>(card);
  const duePlannedHelpId = `${useId()}-due-planned-help`;
  const [comments, setComments] = useState<CardComment[]>([]);
  // The comment this sheet just posted, for the line above the Card tab's composer (#3198).
  const [justPosted, setJustPosted] = useState<CardComment | null>(null);
  const keyboardUp = useKeyboardUp();
  const isPhone = useIsPhoneViewport();
  // The two never overlap (639px and 640px); a portrait phone wins if a test mocks every query as matching.
  const isPhoneLandscape = usePhoneLandscape() && !isPhone;
  const latestComment = comments.reduce<CardComment | null>((a, c) => (!a || c.created_at > a.created_at ? c : a), null);
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState<number | null>(null);
  const deleteCommentTriggerRef = useConfirmFocusReturn(confirmDeleteCommentId);
  useConfirmAnnouncement(confirmDeleteCommentId === null ? null : "Delete this comment?");
  // Manual block form (#1149): the header's Block… and the banner's Unblock
  // open it; focus returns to whichever opened it on Cancel or Escape.
  const [blockFormMode, setBlockFormMode] = useState<BlockFormMode>(null);
  const blockTriggerRef = useConfirmFocusReturn(blockFormMode);
  // A successful unblock removes the banner's Unblock button, which
  // useConfirmFocusReturn would return focus to; the header's Block…
  // replaces it, so focus goes there instead of dropping to <body>.
  const blockButtonRef = useRef<HTMLButtonElement | null>(null);
  const focusBlockButtonNext = useRef(false);
  // In-flight + error state for the inline comment-delete confirm (#1421).
  const [deletingCommentId, setDeletingCommentId] = useState<number | null>(null);
  // #3136: the comment being edited inline (your own only).
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [commentDeleteError, setCommentDeleteError] = useState<string | null>(null);
  // Re-reads storage after a kept edit is discarded outside the edit form (#3700).
  const [, setKeptDiscards] = useState(0);
  // #3135: an unsent comment is kept for this tab, per account and card, and comes back on reopen.
  const commentKey = commentDraftKey(currentUser?.id, card.id);
  const [commentBody, setCommentBody] = useState(() => readCommentDraft(commentKey));
  useEffect(() => writeCommentDraft(commentKey, commentBody), [commentKey, commentBody]);
  // #3268: inline images uploaded into the new-comment draft and not posted yet. Closing the sheet,
  // or emptying the box, with any of them asks "Discard the draft and its N images?" as a comment
  // edit does, and Discard deletes them, so no unposted "From a comment" file is left behind.
  const composerUploads = useRef<number[]>([]);
  const [composerDiscard, setComposerDiscard] = useState<{ proceed: () => void; keep: () => void } | null>(null);
  // Read by the close paths, which are bound once: true when the close is held for the question.
  const composerDraftBlocksRef = useRef<(proceed: () => void) => boolean>(() => false);
  const composerDraftHeldRef = useRef<() => boolean>(() => false);
  // #3297: the board's card swap asks through the shared guard too, not only close and clear.
  useEffect(() => registerComposerDraftGuard((proceed) => composerDraftBlocksRef.current(proceed)), []);
  useEffect(() => setJustPosted(null), [card.id]);
  useEffect(() => onCommentPosted((key, posted) => {
    if (key === commentKey) setCommentBody((body) => (body === posted ? "" : body));
  }), [commentKey]);
  // Opens on the tab chosen last this session, or a deep link's (#967).
  const [rawTab, setTab] = useState<CardDetailTab>(() => initialTab ?? getRememberedCardDetailTab());
  // Children is only on a card with the parent capability (#2209): every card on a
  // parent-tier board, or a leftover parent on a board whose switch was turned off
  // (#2446). A remembered or linked Children tab on any other card opens Details.
  const canHaveChildren = cardCanHaveChildren(board, card);
  const visibleTabs = cardDetailTabsFor(board, card);
  const tab: CardDetailTab = visibleTabs.includes(rawTab) ? rawTab : "details";
  const childrenState = useCardChildren(board.id, card.id, canHaveChildren, refreshSignal + childrenRefreshSignal);
  // False when a changed description held the switch for its Discard prompt (#3128).
  const selectTab = (t: CardDetailTab): boolean => {
    // After Discard, focus goes to the tab asked for, not left on the panel.
    if (t !== tab && descriptionDraftBlocks(() => { if (selectTab(t)) tabRefs.current[t]?.focus(); })) return false;
    if (t !== tab && bodyScrollRef.current) {
      bodyScrollRef.current.scrollTop = 0;
      // Scroll tracking ignores this reset on another tab, so the current chip follows it here.
      setActiveSection("about");
    }
    setTab(t);
    rememberCardDetailTab(t);
    return true;
  };
  // The mount already honors the request (the remembered tab was set with it), so only later ones switch.
  const handledTabRequest = useRef(tabRequest?.n);
  useEffect(() => {
    if (!tabRequest || handledTabRequest.current === tabRequest.n) return;
    handledTabRequest.current = tabRequest.n;
    const switchTab = () => setTab(tabRequest.tab);
    if (tabRequest.tab !== tab && descriptionDraftBlocks(switchTab)) return;
    switchTab();
  }, [tabRequest, tab]);
  const tabRefs = useRef<Partial<Record<CardDetailTab, HTMLButtonElement | null>>>({});
  // First unfiltered History page, fetched on open (#967, architect R1): it
  // gives the Comments and history tab its count and the Card tab its Last activity
  // line without opening History, and the tab then shows it with no wait.
  const [historyPage, setHistoryPage] = useState<TimelinePage | null>(null);
  // The three History toggles (#2905), owned here because ActivityTabPanel unmounts with its tab:
  // the Comments toggle and the thread it hides read this one value, and all three toggles keep
  // their state across a tab round trip. Every toggle on by default, reset per card (the sheet
  // remounts per card).
  const [historyShownTypes, setHistoryShownTypes] = useState<readonly HistoryToggle[]>(ALL_TOGGLES);
  const threadShown = historyShownTypes.includes("comment");
  /** Turns a toggle back on before a jump to something it may be hiding; the others keep their setting. */
  const showHistoryType = (type: HistoryToggle) =>
    setHistoryShownTypes((prev) => (prev.includes(type) ? prev : ALL_TOGGLES.filter((t) => t === type || prev.includes(t))));
  const [historyCounts, setHistoryCounts] = useState<TimelineCounts | null>(null);
  const [historyReload, setHistoryReload] = useState(0);
  const [focusFirstHistoryEntry, setFocusFirstHistoryEntry] = useState(false);
  const clearHistoryFocusRequest = useCallback(() => setFocusFirstHistoryEntry(false), []);
  const [addingLabel, setAddingLabel] = useState(false);
  const [newLabelName, setNewLabelName] = useState("");
  const [newLabelColor, setNewLabelColor] = useState(PALETTE_COLORS[0]);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<CardAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const { status: descStatus, fadingOut: descFadingOut, runSave: descRunSave } = useAutosaveStatus();
  const { status: weightStatus, fadingOut: weightFadingOut, runSave: weightRunSave } = useAutosaveStatus();
  // Reason for a weight save refused by the column's weight limit (#1428).
  // After a limit refusal the AutosaveIndicator is held at idle until the next
  // save starts, so the refusal is announced once — by the reason line — and
  // not also as "Couldn't save", even after the reason is cleared by the next
  // +/- click during the debounce.
  const [weightLimitReason, setWeightLimitReason] = useState<string | null>(null);
  const [weightPromptError, setWeightPromptError] = useState<string | null>(null);
  const [weightLimitRefused, setWeightLimitRefused] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"delete" | "archive" | null>(null);
  // In-flight + error state for the card delete/archive confirm modal (#1437).
  const [cardActionBusy, setCardActionBusy] = useState(false);
  const [cardActionError, setCardActionError] = useState<string | null>(null);
  // Synchronous re-entry guards (#1437): refs flip immediately, so a double-fire
  // before React re-renders still sends only one request.
  const cardActionInFlight = useRef(false);
  // Per attachment (#2890): a second DELETE of the same file is dropped, but a
  // removal of another file (or Replace file's delete) still goes through.
  const attachDeleteInFlight = useRef(new Set<number>());
  // Per checklist item (#3367): a second toggle or delete of the same item is dropped while the
  // first is in flight, but another item's tick still goes through.
  const checklistDeleteInFlight = useRef(new Set<number>());
  const commentInFlight = useRef(false);
  const uploadInFlight = useRef(false);
  const checklistToggleInFlight = useRef(new Set<number>());
  const checklistAddInFlight = useRef(false);
  const labelCreateInFlight = useRef(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  // #3561: the Card tab's composer is in use, on a phone in landscape (`composerShown`).
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerUploading, setComposerUploading] = useState(false);
  const tabComposerRef = useRef<HTMLDivElement>(null);
  const pressOutsideComposer = useRef(false);
  const openedComposerByPress = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dueDateRef = useRef<HTMLInputElement>(null);
  // #3363: what the due-date input holds until blur or Enter saves it; null when it shows the card's date.
  const [dueDraft, setDueDraft] = useState<string | null>(null);
  // #3364: why the last title, label, assignee, due date or priority save failed; cleared by the next one that lands.
  const [fieldSaveError, setFieldSaveError] = useState<string | null>(null);
  // Counts failures so the alert remounts for each one: a repeat of the same message is announced again.
  const [fieldSaveFailures, setFieldSaveFailures] = useState(0);
  const [checklist, setChecklist] = useState<CardChecklistItem[]>([]);
  // The newest list for saves that resolve before a re-render (#3367): two overlapping toggles must
  // each build on the other's result, never on the list their own click saw.
  const checklistRef = useRef(checklist);
  checklistRef.current = checklist;
  const [newItemText, setNewItemText] = useState("");
  const [showBulkAdd, setShowBulkAdd] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [checklistOpen, setChecklistOpen] = useState(true);
  // Section chips (#2905): the section in view, and the two counts the
  // sections' own panels load (null while unknown).
  const [activeSection, setActiveSection] = useState<CardTabSectionKey>("about");
  const [linksCount, setLinksCount] = useState<number | null>(null);
  const [connectedCount, setConnectedCount] = useState<number | null>(null);
  // #3210: collapsed-heading summaries, reported by the panels that own the lists.
  const [linksSummary, setLinksSummary] = useState<string | null>(null);
  // #2905: the pinned items LinksAndFiles reports (one read, no second fetch); null until its list has loaded.
  const [pinnedItems, setPinnedItems] = useState<LinkItem[] | null>(null);
  const [weightPromptOpen, setWeightPromptOpen] = useState(false);
  const focusWeightPromptNext = useRef(false);
  // The card whose Assign to me failed; per card, so a card swap does not carry the line over.
  const [assignMeFailedFor, setAssignMeFailedFor] = useState<number | null>(null);
  const [connectedSummary, setConnectedSummary] = useState<string | null>(null);
  const sectionRefs = useRef<Partial<Record<CardTabSectionKey, HTMLElement | null>>>({});
  const chipJumpUntil = useRef(0);
  // #3175: which sections are open. The user's own choice (About only until
  // they change it) is remembered per user; a section a jump opened (a chip,
  // a key fact) stays open for this card only, because
  // reaching a section is not choosing to keep it open.
  const [storedOpenSections, setStoredSectionOpen] = useCardSectionsOpenPref(currentUser?.id);
  const [revealedSections, setRevealedSections] = useState<ReadonlySet<CardTabSectionKey>>(() => new Set());
  // Rule A (#3175): a section that can surface an error or a required-field
  // state opens itself, for this card only and unstored, while that state is
  // present; a collapsed section must never hide something to act on. The
  // child panels report their own failures up (`onErrorChange`), as they do
  // their counts.
  const [timePerStageFailed, setTimePerStageFailed] = useState(false);
  const [linksPanelError, setLinksPanelError] = useState(false);
  const [connectedPanelError, setConnectedPanelError] = useState(false);
  // Extension sections (#2212), fetched once and placed by their `group` (#2905). A failed read shows its line in About.
  const { sections: extensionSections, failed: extensionsFailed, retry: retryExtensions, save: saveExtension } = useCardExtensionSections(board.id, localCard.id, extensionRefreshSignal);
  // #2891: the board's card section switches (display only; a missing map is all on).
  const cardSections = useResolvedCardSections(board.card_sections);
  const forcedOpenSection = (key: CardTabSectionKey): boolean => {
    if (key === "about") return (entryRequiredFor?.fieldIds.size ?? 0) > 0 || labelError !== null || extensionsFailed;
    if (key === "progress") return checklistError !== null || (checklistLoadFailed && cardSections.checklist) || timePerStageFailed;
    // A failed or refused upload row is something to act on (Retry, Add as link), so it holds the section open.
    if (key === "links") return linksPanelError || cardUploads.rows.some((r) => r.status !== "queued" && r.status !== "uploading" && r.status !== "done");
    if (key === "connected") return connectedPanelError;
    return false;
  };
  const isSectionOpen = (key: CardTabSectionKey) => storedOpenSections.has(key) || revealedSections.has(key) || forcedOpenSection(key);
  const revealSection = (key: CardTabSectionKey) =>
    setRevealedSections((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
  // #3305: an empty Checklist, Links and files or Connected collapses into the "Add to this card"
  // row (#2893): no heading, no empty line. One the user opened from that row, or that had
  // something in it while this card was open, stays shown when empty, so removing the last item
  // never pulls the section (and focus) out from under the user. Keyed by card: a swap starts over.
  const [emptyShown, setEmptyShown] = useState<{ cardId: number; keys: ReadonlySet<AddRowSection> }>(() => ({ cardId: card.id, keys: NO_ADD_ROW_SECTIONS }));
  const shownEmpty = emptyShown.cardId === card.id ? emptyShown.keys : NO_ADD_ROW_SECTIONS;
  const keepSectionShown = (key: AddRowSection) => setEmptyShown(withShownSection(card.id, key));
  const toggleSection = (key: CardTabSectionKey) => {
    // Held open by Rule A: a click changes nothing and must not overwrite the stored choice.
    if (forcedOpenSection(key)) return;
    const open = !isSectionOpen(key);
    setStoredSectionOpen(key, open);
    if (!open) setRevealedSections((prev) => { if (!prev.has(key)) return prev; const next = new Set(prev); next.delete(key); return next; });
  };
  // #3175: the chip row shows only when the Card tab's content is taller than
  // the body. Measured with the body shadows below, on the same observer.
  const [chipsNeeded, setChipsNeeded] = useState(false);
  // #3536: once the About disclosure has been used it stays for this card, so it
  // never vanishes from under the focus or the finger (reopening it, say).
  const [aboutHeadingUsed, setAboutHeadingUsed] = useState(false);
  // The row the About heading takes (its height and the gap under it), read while shown.
  const aboutHeadingRowPx = useRef(0);
  // #445: session-only (never persisted), so a returning user sees every item.
  const [hideCompleted, setHideCompleted] = useState(false);
  // The Attachments count is unknown, not 0, until a fetch has succeeded (#1916).
  // Failed reads in a row per section, back to 0 on success (#1375, #2905). A failed section shows its own
  // failure with Retry, never its empty state or a 0; the failure stays while a retry runs.
  const [readFailures, setReadFailures] = useState<Record<SheetRead, number>>({ comments: 0, attachments: 0, checklist: 0 });
  const commentsLoadFailed = readFailures.comments > 0;
  // Checklist-only error slot for handleAddChecklistItem / handleBulkAdd.
  const [checklistError, setChecklistError] = useState<string | null>(null);
  // #3305: a failed checklist READ (distinct from checklistError, which is a failed mutation).
  // An unknown list must not read as an empty one, so it keeps the block and says so.
  const checklistLoadFailed = readFailures.checklist > 0;
  // #371 — expanded by default only when the card already has ≥1 populated
  // custom-field value; a board with fields defined but none filled in on
  // this card starts collapsed so an empty structure doesn't dominate the
  // panel, while still surfacing populated data without an extra click.
  const [customFieldsOpen, setCustomFieldsOpen] = useState(
    () => card.custom_field_values.some((v) => v.value !== "")
      // #2571: open when the card's column still requires a field, so the
      // collapsed section never hides the marker (`entryNeedLabel`).
      || cardEntryUnmetFieldIds(card, board.columns, board.swimlanes, { customFieldDefinitions: board.custom_field_definitions, customFieldSets: board.custom_field_sets }).size > 0
  );
  const panelRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  // Placement (#1914): anchored beside the card's column at >= 1280px, docked
  // to the right edge below that (or when there is no room or no card element
  // to anchor to), full-screen at <= 640px and on a phone in landscape (#3561). Re-placed when the card moves,
  // including between sub-columns of one stage (gates_passed, #2540).
  // "Dock to edge" (#1915) pins the sheet to the right edge at any width above 640px.
  const [dockedPref, setDockedPref] = useCardSheetDockedPref();
  const sheet = useCardSheetPlacement(card.id, `${card.column}:${card.swimlane}:${card.gates_passed ?? 0}`, dockedPref, undefined, isPhoneLandscape);
  const { placement } = sheet;

  // Focus moves to the close button on open (#1914); the dialog is announced
  // through it. Passive effect: placement has already run, before paint.
  // After Previous / Next the sheet remounts for the new card; focus returns to the button used so the
  // key can be pressed again (#2905). Without that button (full screen) it falls back to Close.
  useEffect(() => {
    const stepButton = stepFocus ? panelRef.current?.querySelector<HTMLElement>(`[data-testid="card-sheet-${stepFocus}"]`) : null;
    (stepButton ?? closeButtonRef.current ?? panelRef.current)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only: the sheet remounts per card
  }, []);
  // #1732 — aria-modal panel must keep Tab inside and restore focus on close.
  // Focus returns to the opener (the card that was clicked), else to the
  // card's board element (opened from the command palette or a relation
  // link, whose opener is gone), else to the board region: never to the top
  // of the page (#1914).
  // Resolved when the sheet closes, not at render: archiving or deleting the
  // card removes its face in the same commit that closes the sheet.
  useFocusTrap(panelRef, true, () =>
    findBoardCardElement(card.id) ?? document.querySelector<HTMLElement>(BOARD_SCROLL_SELECTOR));

  // Click-catcher (#1914): no overlay. A primary click outside the sheet
  // closes it; a click on a board card is left to the card's own onClick,
  // which swaps the open card (panels replace, never stack). "Inside" is the
  // React tree, not the DOM, so a portaled dropdown or tooltip rendered from
  // this component counts as inside: the sheet's onPointerDownCapture marks
  // the native event, and React dispatches at its root before this
  // document-level bubble listener runs. Classified at pointerdown, acted on
  // at the following click, so a touch swipe, a scrollbar drag or a text
  // selection that started in the sheet never closes it, and the dismissing
  // click is consumed instead of also activating what was under it. Keyboard
  // and screen-reader users close with Escape, then pick a card.
  const insidePointerEvents = useRef(new WeakSet<Event>());
  const markPointerInside = (e: React.PointerEvent) => { insidePointerEvents.current.add(e.nativeEvent); };
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Every close control (×, phone "Board", the breadcrumbs, a press outside) asks first while the
  // description holds a changed draft, and closes only on Discard (#3128). Escape asks in the editor.
  const requestClose = useCallback(() => {
    if (descriptionDraftBlocks(() => onCloseRef.current())) return;
    if (composerDraftBlocksRef.current(() => onCloseRef.current())) return;
    onCloseRef.current();
  }, []);
  useEffect(() => {
    // `consume`: the dismissing click is swallowed and the press keeps focus
    // where it is. True for board space (an empty cell's "+ Add card" must not
    // also fire) and for anything that is not a control. A control elsewhere
    // in the app (toolbar, sidebar, navbar) closes the sheet AND works, in one
    // click, and takes focus as it normally would.
    // `closes`: false while the custom color popover is open in the sheet: this press
    // dismisses it alone, as Escape would, and still behaves as a press outside otherwise.
    // Only the color popovers opt in so far; see utils/dismissLayer.ts.
    let pending: { x: number; y: number; consume: boolean; closes: boolean } | null = null;
    // A press on the open card's own face: its click re-selects the same card,
    // so keep focus in the sheet instead of letting the press move it there.
    let keepFocus = false;
    const onPointerDown = (e: PointerEvent) => {
      pending = null;
      keepFocus = false;
      if (insidePointerEvents.current.has(e)) return;
      if (e.button !== 0) return;
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (t.closest(`[data-card-id="${card.id}"]`)) { keepFocus = true; return; }
      // #3153: another card asks through its own click (BoardView); keep its press from taking focus first.
      if (t.closest("[data-card-id]") && descriptionDraftUnsaved()) { keepFocus = true; return; }
      // A popover a card face portaled to document.body (custom-field quick
      // edit, its dropdowns, the hover peek): part of the board, not outside.
      if (isBoardTreePointerEvent(e) && !t.closest(BOARD_SCROLL_SELECTOR)) return;
      // A card swaps through its own onClick; a toast stays usable; another
      // dialog opened over the sheet (the command palette, the shortcuts
      // overlay) handles its own clicks.
      if (t.closest('[data-card-id], [data-keeps-card-sheet-open], [data-card-sheet-ghost], [aria-modal="true"], [role="dialog"]')) return;
      // A press on a scrollbar targets the scroll container itself.
      if (t instanceof HTMLElement && t.clientWidth > 0 && (e.offsetX > t.clientWidth || e.offsetY > t.clientHeight)) return;
      const control = t.closest(OUTSIDE_CONTROL_SELECTOR);
      pending = {
        x: e.clientX,
        y: e.clientY,
        consume: !control || !!t.closest(BOARD_SCROLL_SELECTOR),
        closes: !hasOpenDismissLayer(panelRef.current),
      };
    };
    const onClick = (e: MouseEvent) => {
      const p = pending;
      pending = null;
      if (!p || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) return;
      // The press kept focus in the sheet, so a save-on-blur field (the title)
      // has not blurred, and React runs no onBlur on a node it unmounts: blur
      // it now so its edit is saved before the sheet closes.
      const close = () => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && panelRef.current?.contains(active)) active.blur();
        onCloseRef.current();
      };
      // #3128: a changed description holds the close for its Discard prompt, and the press is
      // consumed so an outside control (a nav link) does not act either.
      const held = p.closes && (descriptionDraftBlocks(close) || composerDraftBlocksRef.current(close));
      if (p.consume || held) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (!p.closes || held) return;
      close();
    };
    const onCancel = () => { pending = null; };
    // A press that may dismiss must not move focus first (mousedown's default
    // action), or focus would not return to the card on close.
    // #3153: so is one the unsaved description will hold, outside controls included.
    const onMouseDown = (e: MouseEvent) => {
      if (pending?.consume || keepFocus || (pending?.closes && (descriptionDraftUnsaved() || composerDraftHeldRef.current()))) e.preventDefault();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("click", onClick, true);
    document.addEventListener("pointercancel", onCancel);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("pointercancel", onCancel);
    };
    // card.id is fixed for this instance (`key={selectedCard.id}`).
  }, [card.id]);

  // Transitions (#1914, cardSheetMotion.ts). Visual only: nothing here delays
  // a close or a swap. The first measured placement is an open, or the
  // second half of a swap when a different card's sheet just departed.
  const placementRef = useRef<SheetPlacement>(placement);
  placementRef.current = placement;
  const shownPlacementRef = useRef<SheetPlacement | null>(null);
  const shownRectRef = useRef<DOMRect | null>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!sheet.measured || !panel) return;
    let from = shownPlacementRef.current;
    let fromRect = shownRectRef.current;
    let ghost: HTMLElement | null = null;
    let reason: Parameters<typeof classifyTransition>[2] = sheet.reason;
    if (!from) {
      const departed = claimDeparture(card.id);
      if (departed) {
        from = departed.placement;
        fromRect = departed.rect;
        ghost = departed.ghost;
        reason = "swap";
      }
    }
    playTransition(classifyTransition(from, placement, reason), panel, { placement, from: fromRect, ghost });
    shownPlacementRef.current = placement;
    shownRectRef.current = panel.getBoundingClientRect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the placement object: each re-place is a new object, a no-op re-measure keeps the old one
  }, [placement, sheet.measured]);
  // Leaves a ghost of the sheet for the close (or swap) transition. Dropping
  // our own pending departure on setup undoes React StrictMode's simulated
  // unmount in development.
  useLayoutEffect(() => {
    dropOwnDeparture(card.id);
    const panel = panelRef.current;
    return () => {
      if (panel) departSheet(card.id, placementRef.current, panel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- card.id is fixed for this instance (`key={selectedCard.id}`)
  }, []);
  const bulkAddRef = useRef<HTMLDivElement>(null);
  useFocusTrap(bulkAddRef, showBulkAdd);
  // Debounce weight saves: rapid +/- clicks coalesce into one PATCH so the
  // activity feed shows a single net change (e.g. "Weight: 3 → 8") rather
  // than an entry per click.
  const weightSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // #1305 — cancel (not flush) a pending weight-save debounce on unmount.
  // Unlike the typed custom fields, which flush the same debounce
  // (CustomFieldValueInput, #3478), Weight only changes via +/-1 button clicks,
  // so a cancelled debounce loses at most a single increment the user can
  // immediately redo — not a typed edit — so cancelling is the right choice
  // here, unlike (say) a free-text field.
  useEffect(() => {
    return () => {
      if (weightSaveTimer.current) clearTimeout(weightSaveTimer.current);
    };
  }, []);
  const moveButtonRef = useRef<HTMLButtonElement>(null);
  // The Column key fact that opened Move (#1916); focus returns there on close. Null when the Move button opened it.
  const moveOpenerRef = useRef<HTMLElement | null>(null);
  const movePopoverRef = useRef<HTMLDivElement>(null);
  const [showMovePopover, setShowMovePopover] = useState(false);
  // #3155 — the Move button's hover tooltip: "dismissed" (by Escape) lasts until the pointer leaves.
  // Every close path (Escape, Cancel, no-op submit, success, version bump)
  // goes through here so focus never drops to <body>: it returns to whatever
  // opened the popover (the Column fact), else to the Move button.
  const closeMovePopover = (restoreFocus = true) => {
    setShowMovePopover(false);
    if (restoreFocus) {
      const opener = moveOpenerRef.current?.isConnected ? moveOpenerRef.current : moveButtonRef.current;
      opener?.focus({ preventScroll: true });
    }
    moveOpenerRef.current = null;
  };
  // A move from the palette or a menu closes the popover, so its refusal is reported by the board (#3664).
  // Focus inside the popover goes back to its opener. The command palette holds focus during its own move and
  // restores it to the removed picker afterwards: the focus marks on the popover and the Move button send that
  // restore to the button (useFocusTrap).
  useEffect(() => {
    const close = () => closeMovePopover(movePopoverRef.current?.contains(document.activeElement) === true);
    window.addEventListener(OUTSIDE_MOVE_EVENT, close);
    return () => window.removeEventListener(OUTSIDE_MOVE_EVENT, close);
  }, []);
  // The socket dropping while the popover is open hides it (the render is gated on
  // !movesPaused); close it for real so Escape and focus are not left pointing at a popover
  // that is not there, and hand focus back to the Move button (#2325).
  useEffect(() => {
    if (movesPaused && showMovePopover) closeMovePopover(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- closeMovePopover only touches refs and a stable setter
  }, [movesPaused]);
  const [movePopoverAnchor, setMovePopoverAnchor] = useState<{ top: number; left: number } | null>(null);
  // The Move button's viewport position when the popover was anchored, so a
  // scroll dismisses only when it actually displaced the anchor (#1171).
  const moveAnchorRectRef = useRef<{ top: number; left: number } | null>(null);
  // The picked stop, by moveStopKey (#3471): a plain column, or one sub-column of a split stage (#1102).
  const [moveTargetKey, setMoveTargetKey] = useState<string | null>(null);
  const moveStopList = useMemo(() => moveStops(board.columns), [board.columns]);
  const ownStop = moveStopList[currentStopIndex(localCard, board.columns, moveStopList)];
  const ownMoveKey = ownStop ? moveStopKey(board.columns, ownStop) : String(localCard.column);
  const moveTarget = moveStopList.find((s) => moveStopKey(board.columns, s) === moveTargetKey);
  const moveTargetColumn = moveTargetKey === null ? null : moveTarget?.columnId ?? localCard.column;
  // Undefined for a plain column.
  const moveTargetGates = moveTarget?.gatesPassed;
  const [moveTargetSwimlane, setMoveTargetSwimlane] = useState<number | null>(null);
  // #1102: offered, and sent, only while the chosen place sends the card back within its column and lane. A lane
  // change is a movement, whose history entry has no place for the reason.
  const [gateReason, setGateReason] = useState("");
  const movesBack = moveTargetSwimlane === localCard.swimlane
    && movesBackWithinColumn(localCard, board.columns.find((c) => c.id === moveTargetColumn), moveTargetGates);
  const sentGateReason = movesBack ? gateReason.trim() : "";
  // #2956: the columns the chosen swimlane would refuse for this card (the drag's own rule, via
  // moveRefusalsFor); only the open popover pays for it. A prediction: the server still decides.
  const moveRefusals = useMemo(
    () => (showMovePopover && moveTargetSwimlane !== null ? moveRefusalsFor(board, { id: localCard.id, swimlane: moveTargetSwimlane }) : null),
    [showMovePopover, board, localCard.id, moveTargetSwimlane],
  );
  const [moveSubmitting, setMoveSubmitting] = useState(false);
  const [movePopoverError, setMovePopoverError] = useState<string | null>(null);
  // The limit body behind movePopoverError, when it is a column-limit refusal:
  // drives the numbers line and the admin override (#1772). Set and cleared
  // together with movePopoverError.
  const [moveRefusal, setMoveRefusalState] = useState<LimitRefusal | null>(null);
  // #2571: an entry-requirements refusal, kept apart from the limit body: the
  // popover lists what is unmet, offers Fill in, and its override needs a reason.
  const [moveEntryRefusal, setMoveEntryRefusal] = useState<ReturnType<typeof entryRefusal>>(null);
  // Every popover refusal is read through here, so the two never disagree.
  const setMoveRefusalFrom = (err: unknown) => {
    setMoveRefusalState(err === null ? null : limitRefusal(err));
    setMoveEntryRefusal(err === null ? null : entryRefusal(err));
  };
  // In-flight state for the popover's admin override; the ref is the
  // synchronous re-entry guard (a double-fire before re-render sends one request).
  const [moveForcing, setMoveForcing] = useState(false);
  const moveForcingRef = useRef(false);
  const moveSubmitRef = useRef<HTMLButtonElement>(null);
  // Set when a failed override leaves no override link: the popover's Move
  // button takes focus once moveForcing clears and it is enabled again.
  const focusMoveSubmitRef = useRef(false);
  // Cancelling the inline new-label input (Escape or the x button) returns focus to the "+ New
  // label" trigger it replaced (#2036); a successful create does not steal focus.
  const newLabelTriggerRef = useRef<HTMLButtonElement>(null);
  const focusNewLabelTriggerRef = useRef(false);
  const moveErrorId = useId();
  // The assignee override's inline reason box (#1923).
  const [overrideReasonOpen, setOverrideReasonOpen] = useState(false);
  const overrideLinkRef = useRef<HTMLButtonElement>(null);
  // Cancel or Escape on the reason form: the override link is not in the DOM until that commit, so focus moves
  // in a layout effect (focus rule 3), never a frame later.
  const refocusOverride = useRef(false);
  useLayoutEffect(() => {
    if (overrideReasonOpen || !refocusOverride.current) return;
    refocusOverride.current = false;
    overrideLinkRef.current?.focus();
  }, [overrideReasonOpen]);
  const checklistHintId = useId();
  const checklistInputRef = useRef<HTMLInputElement>(null);
  // Shown in the panel header (always-mounted status line) when a refresh
  // replaced the card out from under a failed move, because the popover that
  // showed the failure closes with it (#1773).
  const [moveNotice, setMoveNotice] = useState("");
  // Loading (#1914, design frame 6): the sheet opens at once with the title,
  // breadcrumb and tabs from the board card; the three fetched sections show
  // skeletons until they settle (success or failure), the body is
  // aria-busy, and Archive waits until everything has loaded.
  const [pendingSections, setPendingSections] = useState({ comments: true, attachments: true, checklist: true });
  const loading = pendingSections.comments || pendingSections.attachments || pendingSections.checklist;
  // "Loading card details" is announced once: set after mount, so it lands in
  // an already-mounted live region, and cleared for good when loading ends.
  const [loadingAnnouncement, setLoadingAnnouncement] = useState("");
  // #3203 — a card flagged Needs reassignment opens with focus on the Assignee control, once,
  // after the Close-button focus above (the control may mount only once the sections load).
  const assigneeFocusDone = useRef(false);
  // StrictMode (dev, e2e) re-runs the mount effects with refs kept: without this reset the Close-button
  // focus above would land after the Assignee focus and win.
  useEffect(() => () => { assigneeFocusDone.current = false; }, []);
  useEffect(() => {
    if (!focusAssignee || assigneeFocusDone.current || tab !== "details") return;
    const section = panelRef.current?.querySelector<HTMLElement>('[data-fact-section="assignee"]');
    if (!section) return;
    const control = section.querySelector<HTMLElement>('button:not([disabled]), [role="combobox"]');
    (control ?? section).focus();
    assigneeFocusDone.current = true;
  }, [focusAssignee, tab, loading]);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const [bodyShadows, setBodyShadows] = useState({ above: false, below: false });
  const updateBodyShadows = () => {
    const el = bodyScrollRef.current;
    if (!el) return;
    const above = el.scrollTop > 0;
    const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setBodyShadows((p) => (p.above === above && p.below === below ? p : { above, below }));
    // #3175: does the content, without the chip row, overflow the body? While
    // the row is shown, the height it adds (its box, its negative margins and
    // the column gap) is taken off first, so a card that fits only without the
    // row loses it. Hiding needs a few pixels of room to spare
    // (CHIP_ROW_HIDE_SLACK_PX), so rounding can never toggle the row back and
    // forth at the boundary.
    const bar = el.querySelector<HTMLElement>('[data-testid="card-section-chips"]');
    let added = 0;
    if (bar) {
      const cs = getComputedStyle(bar);
      const gap = bar.parentElement ? parseFloat(getComputedStyle(bar.parentElement).rowGap) || 0 : 0;
      added = bar.offsetHeight + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0) + gap;
    }
    // #3536: the About heading is hidden while the row shows. Count it as shown
    // either way, or hiding it could make the card fit and flip the row back.
    const about = sectionRefs.current.about;
    const aboutHeading = about?.querySelector<HTMLElement>(":scope > h3");
    if (aboutHeading) {
      if (aboutHeading.classList.contains("sr-only")) added -= aboutHeadingRowPx.current;
      else aboutHeadingRowPx.current = aboutHeading.offsetHeight + (parseFloat(getComputedStyle(about!).rowGap) || 0);
    }
    const content = el.scrollHeight - added;
    // Never remove the row while a chip holds focus (rule #2575): focus would
    // fall to <body>. The measurement runs again when focus leaves the row.
    const chipHasFocus = !!bar && bar.contains(document.activeElement);
    const needed = chipHasFocus || (bar ? content > el.clientHeight - CHIP_ROW_HIDE_SLACK_PX : content > el.clientHeight + 1);
    setChipsNeeded((p) => (p === needed ? p : needed));
  };
  // Content height changes (a section loads, the history timeline fills in)
  // without a scroll event; observe it rather than measuring every render.
  useLayoutEffect(() => {
    updateBodyShadows();
    const scroller = bodyScrollRef.current;
    if (!scroller?.firstElementChild || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => updateBodyShadows());
    ro.observe(scroller);
    // Every child: the tab's content is not always the first (a failed comments read leads it in landscape, #3561).
    for (const child of scroller.children) ro.observe(child);
    return () => ro.disconnect();
  }, [tab]);
  useEffect(() => {
    setLoadingAnnouncement(loading ? "Loading card details" : "");
  }, [loading]);

  // One section's read, for the mount, a refresh and Retry (#2905). Each section settles on its own, so a slow or
  // failed one never holds back the other two. Only the newest read of a section lands: an older overlapping one
  // must not put back a stale list, or a failure a later read already cleared.
  const readSeq = useRef<Record<SheetRead, number>>({ comments: 0, attachments: 0, checklist: 0 });
  const readSection = useCallback((section: SheetRead, first = false) => {
    const seq = ++readSeq.current[section];
    const land = (apply: () => void, failures: (n: number) => number) => {
      if (seq !== readSeq.current[section]) return;
      apply();
      setReadFailures((p) => (failures(p[section]) === p[section] ? p : { ...p, [section]: failures(p[section]) }));
      setPendingSections((p) => (p[section] ? { ...p, [section]: false } : p));
    };
    const run = <T,>(read: Promise<T>, apply: (data: T) => void) => {
      read.then((data) => land(() => apply(data), () => 0)).catch(() => land(() => {}, (n) => n + 1));
    };
    if (section === "comments") run(getCardComments(board.id, card.id), setComments);
    else if (section === "attachments") run(getCardAttachments(board.id, card.id), setAttachments);
    else run(getChecklist(board.id, card.id), (data) => {
      setChecklist(data);
      // Not on a later read: a background refresh never snaps a collapsed list back open.
      if (first) setChecklistOpen(data.length > 0);
    });
  }, [board.id, card.id]);
  const retriedRead = useRef(false);
  const checklistToggleRef = useRef<HTMLButtonElement>(null);
  /** Retry on a failed section: the caller has moved focus off the button, which a success removes. */
  const retryRead = (section: SheetRead) => {
    retriedRead.current = true;
    readSection(section);
  };
  const commentsFailure = (
    <SectionLoadFailure what="comments" attempt={readFailures.comments} onRetry={() => { tabRefs.current[tab]?.focus({ preventScroll: true }); retryRead("comments"); }} />
  );
  useEffect(() => {
    readSection("comments", true);
    readSection("attachments", true);
    readSection("checklist", true);
  }, [readSection]);

  // Refetch comments/checklist/attachments when another session mutates this
  // card while the panel is open (#1310 — none of these live-update without a
  // manual refresh otherwise). Keyed on whether the signal CHANGED (not a
  // "skip first run" flag, which StrictMode's ref-preserving remount defeats and
  // turns into an extra mount fetch, #1479); the effect above covers the mount
  // load. Deliberately does not touch the *Open collapse
  // state, so a background refresh never snaps a collapsed section back open.
  const lastSignalRef = useRef(refreshSignal);
  useEffect(() => {
    if (lastSignalRef.current === refreshSignal) return;
    lastSignalRef.current = refreshSignal;
    readSection("comments");
    readSection("attachments");
    readSection("checklist");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally re-fetches only in response to refreshSignal; board.id/card.id are stable for this instance's lifetime (BoardView remounts CardDetail via `key={selectedCard.id}` on card change)
  }, [refreshSignal]);
  // Refetched on another session's change, on any saved edit (card.version),
  // and after this session posts a comment, so the count and line stay true.
  // A failure leaves the count unknown (no number, never 0); the Comments and history tab
  // reports its own load error.
  // Aborted on cleanup, so arrowing past cards or a burst of updates does
  // not leave the server working on pages nobody will see.
  useEffect(() => {
    const controller = new AbortController();
    getCardTimeline(board.id, card.id, { limit: HISTORY_PAGE_LIMIT, offset: 0, include_counts: true }, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        setHistoryPage(page);
        if (page.counts) setHistoryCounts(page.counts);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [board.id, card.id, card.version, refreshSignal, extensionRefreshSignal, historyReload]);

  // Dismiss confirm overlay before closing the panel so Escape has two stages:
  // first press dismisses the confirm, second press closes the panel.
  // The inline comment-delete prompt shares this priority: Escape cancels it
  // instead of closing the panel (#1365).
  useEscapeStack(() => {
    // Only consume Escape when the prompt is actually visible: a refetch can remove
    // the comment while its prompt is open, and a stale id must not swallow the key.
    if (confirmDeleteCommentId !== null && comments.some((c) => c.id === confirmDeleteCommentId)) {
      setConfirmDeleteCommentId(null);
      return;
    }
    if (!confirmAction) return false;
    // Swallow Escape while the request is in flight: dismissing would hide its outcome.
    if (cardActionInFlight.current) return;
    setConfirmAction(null);
    setCardActionError(null);
  }, 35);
  // Resolve the Move popover when a REMOTE change replaces the card underneath
  // it (#1773): another session's edit or move, or a version-conflict reload.
  // The popover's own admin override (#1772) is not remote: it is guarded like
  // a plain Move through moveSubmittingRef below. BoardView hands us the
  // live card from board.cards, but localCard and the popover targets are
  // seeded once, so without this the popover keeps the pre-refresh target and
  // error. Keyed on version alone: useBoard's optimistic relocation and the
  // rollback of a failed move change the location but never the version, so
  // they cannot close the popover or erase the error of our own failed move.
  // Every save bumps the version server-side and returns through onUpdated, so
  // versions this component caused itself (ownVersionsRef) are not remote. Only
  // version and location are synced into localCard: the rest can hold
  // in-progress edits a refresh must not clobber, and the version must follow
  // so the checklist/attachment onUpdated payloads do not write a stale one back.
  const lastSeenVersionRef = useRef(card.version);
  const ownVersionsRef = useRef(new Set<number>());
  /** What this component's own saves on their way have sent. */
  const ownSavesRef = useRef<CardPatch[]>([]);
  // Read through refs so the effect sees the state at the moment the version
  // changed without re-running when the popover opens or closes.
  const showMovePopoverRef = useRef(showMovePopover);
  showMovePopoverRef.current = showMovePopover;
  const moveSubmittingRef = useRef(moveSubmitting || moveForcing);
  // A forced move from the popover (#1772) is ours too: the version bump it
  // causes syncs version and location but must not reset the popover.
  moveSubmittingRef.current = moveSubmitting || moveForcing;
  const moveTargetRef = useRef({ column: moveTargetColumn, swimlane: moveTargetSwimlane, key: moveTargetKey });
  moveTargetRef.current = { column: moveTargetColumn, swimlane: moveTargetSwimlane, key: moveTargetKey };
  // Latest live card and localCard, read by async handlers AFTER their await so
  // an onUpdated payload never reflects the render the click happened in (#1777).
  const liveCardRef = useRef(card);
  liveCardRef.current = card;
  const localCardRef = useRef(localCard);
  localCardRef.current = localCard;
  // Base for every onUpdated payload that changes one field (checklist counts,
  // attachment count). Built from the live `card` prop, NOT from localCard:
  // localCard is seeded once and only follows version/location, so spreading it
  // wrote a remotely renamed title, labels, weight or assignee back into
  // board.cards (#1777). The version takes the higher of the two because an own
  // move/save may have synced it into localCard before the prop catches up.
  const liveCardBase = (): Card => ({
    ...liveCardRef.current,
    version: Math.max(liveCardRef.current.version, localCardRef.current.version),
  });
  // label.deleted strips the label from the live card without a version bump,
  // so the version-gated sync below never sees it (#1888). Drop a label from
  // localCard when it vanished from both the live card and the board, so the
  // chip goes and no later label_ids PATCH can carry the deleted id.
  const prevLiveLabelsRef = useRef(card.labels);
  useEffect(() => {
    const prevLabels = prevLiveLabelsRef.current;
    prevLiveLabelsRef.current = card.labels;
    const gone = prevLabels.filter(
      (l) => !card.labels.some((n) => n.id === l.id) && !board.labels.some((b) => b.id === l.id),
    );
    if (gone.length === 0) return;
    setLocalCard((c) => (
      c.labels.some((l) => gone.some((g) => g.id === l.id))
        ? { ...c, labels: c.labels.filter((l) => !gone.some((g) => g.id === l.id)) }
        : c
    ));
  }, [card.labels, board.labels]);
  const localLocationRef = useRef({ column: localCard.column, swimlane: localCard.swimlane });
  localLocationRef.current = { column: localCard.column, swimlane: localCard.swimlane };
  useEffect(() => {
    // Only a version that goes UP is a change. A copy older than one already
    // seen (useBoard drops those since #1969, and a failed move's rollback now
    // keeps a newer copy, but a full board reload still delivers one for a card
    // nothing wrote while it was in flight: it stays authoritative there, #2038)
    // is not a remote change and must not close the popover or erase its error.
    if (card.version <= lastSeenVersionRef.current) return;
    lastSeenVersionRef.current = card.version;
    // Our own save, or our own move: handleMoveSubmit and save() apply their
    // results themselves. Just keep the version current. A bump that lands while
    // one of our saves or moves is still in flight is treated as ours too: the
    // board's socket echo of our own PATCH can arrive before the HTTP response
    // has registered its version in ownVersionsRef. A save never changes the
    // location though, so a bump that comes with a different location is
    // remote even while a save is in flight (a move is guarded unconditionally:
    // useBoard relocates the card optimistically).
    const sameLocation = localLocationRef.current.column === card.column && localLocationRef.current.swimlane === card.swimlane;
    if (moveSubmittingRef.current) {
      // The location is synced too: it is our own target on success (a no-op next
      // to handleMoveSubmit), and the real location if a remote move or the
      // conflict reload lands before our request settles.
      // #3471: a target that is still the card's own place (a removed pick was reset to it) follows the card,
      // or a refusal would leave Move offering to undo the remote move. The key is read from what localCard
      // will hold: gates_passed is not synced here.
      if (moveTargetRef.current.key === ownMoveKey) {
        const at = { ...localCardRef.current, column: card.column };
        const stop = moveStopList[currentStopIndex(at, board.columns, moveStopList)];
        setMoveTargetKey(stop ? moveStopKey(board.columns, stop) : String(card.column));
      }
      if (moveTargetRef.current.swimlane === localLocationRef.current.swimlane) setMoveTargetSwimlane(card.swimlane);
      setLocalCard((c) => (
        c.version === card.version && c.column === card.column && c.swimlane === card.swimlane
          ? c
          : { ...c, version: card.version, column: card.column, swimlane: card.swimlane, labels: card.labels, custom_field_values: card.custom_field_values, dimension_plans: card.dimension_plans ?? c.dimension_plans, dimension_states: card.dimension_states ?? c.dimension_states, weight: weightSaveTimer.current ? c.weight : card.weight, blocked_at: card.blocked_at, blocked_reason: card.blocked_reason, blocked_until: card.blocked_until }
      ));
      return;
    }
    if (ownVersionsRef.current.delete(card.version) || (ownSavesRef.current.length > 0 && sameLocation)) {
      // The plan parts still follow a newer copy (#2617): plan saves are not counted here, so a bump that
      // lands during another own save can be a teammate's plan change, and it is not offered again.
      setLocalCard((c) => {
        if (c.version === card.version) return c;
        if (card.version < c.version) return { ...c, version: card.version };
        return { ...c, version: card.version, dimension_plans: card.dimension_plans ?? c.dimension_plans, dimension_states: card.dimension_states ?? c.dimension_states };
      });
      return;
    }
    // Custom field values and weight follow it as well (#1840): the custom field
    // inputs show localCard's values and the weight buttons step from
    // localCard.weight, so a stale copy hides another session's edit or writes it back.
    // Dimension plans too (#2617): their Keep mine / Use theirs notice only
    // shows when the other change lands here.
    // Labels follow the live card here too (#1840): label toggle/create build
    // their label_ids from localCard.labels, and the label buttons render their
    // active state from it, so a label another session added or removed must
    // land in localCard or the next toggle PATCHes a stale list over it.
    setLocalCard((c) => (
      c.version === card.version && c.column === card.column && c.swimlane === card.swimlane
        ? c
        : { ...c, version: card.version, column: card.column, swimlane: card.swimlane, labels: card.labels, custom_field_values: card.custom_field_values, dimension_plans: card.dimension_plans ?? c.dimension_plans, dimension_states: card.dimension_states ?? c.dimension_states, weight: weightSaveTimer.current ? c.weight : card.weight, blocked_at: card.blocked_at, blocked_reason: card.blocked_reason, blocked_until: card.blocked_until }
    ));
    // An open popover closes with the user's selection or error in it. Say so
    // in the panel, unless the card landed exactly where the popover was
    // aiming (another session placed it exactly there): that is the user's
    // own outcome. A refresh with the popover closed clears any older notice
    // instead (its "current location" may be stale).
    const wasOpen = showMovePopoverRef.current;
    const target = moveTargetRef.current;
    const landedOnTarget = target.column === card.column && target.swimlane === card.swimlane;
    setMoveNotice(wasOpen && !landedOnTarget ? "This card was changed elsewhere. Its current location is shown." : "");
    // Closing unmounts the focused control: hand focus back to the opener,
    // but only when the popover was open and focus was inside it (or lost to
    // body). A version bump while the popover is closed must never move focus.
    if (wasOpen) {
      const active = document.activeElement;
      const focusInside = !active || active === document.body || movePopoverRef.current?.contains(active);
      closeMovePopover(focusInside);
    } else {
      setShowMovePopover(false);
    }
  }, [card.version, card.column, card.swimlane]);

  // Close move popover before panel — priority 36 sits above confirmAction (35) so
  // it fires first when both are open, and above panel close (30) in the normal case.
  useEscapeStack(() => {
    if (!showMovePopover) return false;
    // Swallow Escape while the admin override is in flight: closing would hide
    // its outcome (#1772).
    if (moveForcingRef.current) return;
    closeMovePopover();
  }, 36);
  // Bulk-add overlay is a modal over the panel: Escape closes it first (priority 37, above
  // the move popover) instead of closing the whole card panel (#1376).
  useEscapeStack(() => {
    if (!showBulkAdd) return false;
    setShowBulkAdd(false);
    setChecklistError(null);
  }, 37);
  // The inline new-label input: Escape cancels it (priority 34, above the panel's 30) instead of
  // closing the whole panel and discarding other unsaved edits (#1972).
  useEscapeStack(() => {
    if (!addingLabel) return false;
    focusNewLabelTriggerRef.current = true;
    setAddingLabel(false);
    setLabelError(null);
  }, 34);
  useEffect(() => {
    if (addingLabel || !focusNewLabelTriggerRef.current) return;
    focusNewLabelTriggerRef.current = false;
    newLabelTriggerRef.current?.focus();
  }, [addingLabel]);
  // The title input: Escape reverts an in-progress edit and moves focus to the panel (priority 43, above the panel's
  // 30) instead of also closing the panel. Returns false unless the input has focus, so Escape
  // still closes the panel when no title edit is in progress (#2036, #2082).
  useEscapeStack(() => {
    const input = titleInputRef.current;
    const active = document.activeElement;
    // "Use theirs" is part of the title edit (#3361): Escape there must not close the card either.
    if (!input || (active !== input && !(active instanceof HTMLElement && active.dataset.titleTheirs !== undefined))) return false;
    // flushSync: the blur handler must see the reverted title, or it saves the half-typed one.
    flushSync(() => setLocalCard((c) => ({ ...c, title: newestTitle() })));
    focusEnclosingDialog(input);
  }, 43);
  // A new-comment draft with uploaded images holds Escape's close for its question too (#3268).
  useEscapeStack(() => {
    if (composerDraftBlocksRef.current(() => onCloseRef.current())) return;
    onClose();
  }, 30);

  // The title the field was last in sync with: seeded from the card, then the
  // server's title after this component's own saves. The blur check compares
  // against this, not the live card prop, so another session's rename cannot
  // turn a plain focus+blur into a PATCH that writes the old title back.
  const titleBaselineRef = useRef(card.title);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleFocused = useRef(false);
  const { noteSent, titleChangedElsewhere, dueChangedElsewhere } = useLiveCardFields(card, localCardRef, setLocalCard, titleBaselineRef, { draft: dueDraft, setDraft: setDueDraft });
  // Takes the server's copy after one of this component's own saves and
  // remembers its version as ours, so the reset effect does not read the bump
  // as a remote change (#1773).
  // A save's continuation runs in the render it started in, so read the board's
  // labels through a ref to see a label.deleted that landed meanwhile (#1888).
  const boardLabelsRef = useRef(board.labels);
  boardLabelsRef.current = board.labels;
  // Undo a refused save: only what it sent, never the whole pre-save card, which would put back
  // values a teammate has replaced since (#3361). The live card is the source unless localCard
  // already holds a newer copy.
  const rollback = (prev: Card, patch: CardPatch) => {
    const othersPending = ownSavesRef.current.some((sent) => sent !== patch);
    setLocalCard((c) => {
      const live = liveCardRef.current;
      const liveIsCurrent = !isStaleCard(live, c);
      const next = { ...c, ...undoRefusedPatch(c, liveIsCurrent ? live : prev, patch) };
      // The reset effect syncs none of these while a save of ours is pending and is not offered that
      // version again, so the last save to settle catches up.
      if (liveIsCurrent && !othersPending) {
        Object.assign(next, {
          labels: live.labels, custom_field_values: live.custom_field_values, blocked_at: live.blocked_at, blocked_reason: live.blocked_reason,
          ...(weightSaveTimer.current ? {} : { weight: live.weight }),
        });
      }
      return dropUnknownLabels(next, boardLabelsRef.current);
    });
  };
  // A newer version can reach localCard while the save is in flight (#1969): a
  // remote edit's frame, which the reset effect syncs as a version-only bump
  // while a save is pending, or a later save of ours that returned first. The
  // older response must not replace it. The live card is then taken instead
  // when it is at least as new, since a higher version was committed after
  // this save and so includes it, keeping localCard's location (the live card
  // can hold useBoard's optimistic one for a move still in flight); otherwise
  // localCard already holds the newer copy and is kept.
  // A title typed since (it differs from the baseline, and is not the one this
  // save sent) stays in its field: another field's save must not erase it (#3361).
  // So does what a later save has sent and this reply cannot hold yet, and a weight about to be sent (#3509).
  const adoptSaved = (updated: Card, own?: CardPatch) => {
    const baseline = titleBaselineRef.current;
    const unsaved = ownSavesRef.current.filter((sent) => sent !== own);
    const steppingWeight = weightSaveTimer.current !== null;
    const keepNewer = (c: Card, saved: Card): Card => {
      const next = keepUnsaved(steppingWeight ? { ...saved, weight: c.weight } : saved, c, unsaved);
      const typed = c.title.trim();
      return c.title !== baseline && typed !== next.title && typed !== own?.title ? { ...next, title: c.title } : next;
    };
    if (isStaleCard(updated, localCardRef.current)) {
      const live = liveCardRef.current;
      if (isStaleCard(live, localCardRef.current)) return;
      titleBaselineRef.current = live.title;
      setLocalCard((c) => keepNewer(c, { ...dropUnknownLabels(live, boardLabelsRef.current), column: c.column, swimlane: c.swimlane }));
      return;
    }
    titleBaselineRef.current = updated.title;
    ownVersionsRef.current.add(updated.version);
    // A response can carry a label deleted while the save was in flight (#1888).
    setLocalCard((c) => keepNewer(c, carryReadOnlyParts(dropUnknownLabels(updated, boardLabelsRef.current), c)));
  };

  // Custom field saves send only the field that changed: the whole list would put back the old value of another
  // field whose save is still in flight (#3491).
  const toast = useToast();
  const mountedRef = useMountedRef();
  const save = async (patch: CardPatch, override?: CardOverrideRequest) => {
    // Snapshot pre-save state so we can roll back if the API call fails.
    const prev = localCard;
    ownSavesRef.current.push(patch);
    const forgetSent = noteSent(patch);
    try {
      const updated = await (override ? updateCard(board.id, localCard.id, patch, override) : updateCard(board.id, localCard.id, patch));
      adoptSaved(updated, patch);
      onUpdated(updated);
    } catch (err) {
      forgetSent();
      rollback(prev, patch);
      // The sheet closed before the answer, so its own alert is gone (#3508).
      if (!mountedRef.current) {
        const fieldId = patch.custom_field_values?.[0]?.field_definition;
        const name = board.custom_field_definitions?.find((d) => d.id === fieldId)?.name ?? PATCH_FIELD_LABELS[Object.keys(patch)[0]];
        toast.notify(lateSaveFailureToast(card, name ?? "Change", err, viewerIsAdmin)); // `card`: the saved title, not one typed here.
      }
      throw err;
    } finally {
      ownSavesRef.current = ownSavesRef.current.filter((sent) => sent !== patch);
    }
  };

  // #1103: a limit refusal points an admin, site admins included, at the setting instead of at "a board admin".
  const viewerIsAdmin = board.current_user_role === "admin" || board.current_user_role === "site_admin";
  const descriptionFailure = (err: unknown) => `Couldn't save the description. ${fieldSaveFailureReason(err, "card", viewerIsAdmin)}`;
  // The field or action the header alert is about, when its next success should clear it (#3508, #3528); else null.
  const lateFailureOf = useRef<string | null>(null);
  const showFieldSaveError = (subject: string, err: unknown) => {
    setFieldSaveError(`Couldn't save ${subject}. ${fieldSaveFailureReason(err, "card", viewerIsAdmin)}`);
    setFieldSaveFailures((n) => n + 1);
  };
  const reportFieldSaveFailure = (what: string, err: unknown) => {
    lateFailureOf.current = null;
    showFieldSaveError(`the ${what}`, err);
  };
  /**
   * For an editor that shows its own error: a custom field row, Next action, the pull request link. A tab switch or
   * a collapsed section unmounts it while the sheet stays open, and a save that fails after that has only the header
   * alert left to say so (#3508). With the sheet closed too, `save` has already raised a toast. `key` names the
   * field, so that only this field's next save clears the alert.
   */
  const reportLateFailure = (key: string, subject: string, err: unknown) => {
    if (!mountedRef.current) return;
    showFieldSaveError(subject, err);
    lateFailureOf.current = key;
  };
  /**
   * #3528: see `ReportActionFailure`. A section calls this only once its own inline message is unmounted; the
   * handlers here call it only once the sheet is, so an open sheet never gets a second message.
   */
  const reportActionFailure: ReportActionFailure = Object.assign((failed: string, err: unknown, reason?: string) => {
    const why = reason ?? fieldSaveFailureReason(err, "card", viewerIsAdmin);
    if (!mountedRef.current) {
      toast.notify(lateActionFailureToast(card, failed, why));
      return;
    }
    lateFailureOf.current = `action:${failed}`;
    setFieldSaveError(`${failed}. ${why}`);
    setFieldSaveFailures((n) => n + 1);
  }, { succeeded: (failed: string) => clearLateFailure(`action:${failed}`) });
  const reportLateCustomField = (definitionId: number, err: unknown) =>
    reportLateFailure(`field:${definitionId}`, board.custom_field_definitions?.find((d) => d.id === definitionId)?.name ?? "the field", err);
  /**
   * The save for such an editor. Once it settles, an older header alert about the same field goes: the save landed,
   * or it failed and the open editor (or a new alert, raised after this) says so.
   */
  const saveWithOwnError = (key: string, patch: CardPatch) => save(patch).finally(() => clearLateFailure(key));
  const clearLateFailure = (key: string) => {
    if (lateFailureOf.current !== key) return;
    lateFailureOf.current = null;
    setFieldSaveError(null);
  };
  // Extension fields (#2452) are saved outside the card PATCH, with the same two places for a late failure.
  const extensionKey = (section: CardExtensionSection, field: CardExtensionField) => `extension:${section.id}:${field.key}`;
  const extensionEdit = {
    onSave: (section: CardExtensionSection, field: CardExtensionField, value: string | number | null) =>
      saveExtension(section.id, field.key, value)
        .catch((err: unknown) => {
          if (!mountedRef.current) toast.notify(lateSaveFailureToast(card, field.label, err));
          throw err;
        })
        .finally(() => clearLateFailure(extensionKey(section, field))),
    onLateFailure: (section: CardExtensionSection, field: CardExtensionField, err: unknown) =>
      reportLateFailure(extensionKey(section, field), field.label, err),
  };
  /**
   * A field save that says why it failed (#3364). `save` has already rolled the value back; without
   * this the value flipped back offline, or on a 403 or 429, and nothing explained why.
   */
  const saveField = (patch: CardPatch, what: string, onSaved?: () => void) =>
    save(patch).then(() => { onSaved?.(); setFieldSaveError(null); }, (err: unknown) => reportFieldSaveFailure(what, err));

  // Only the edited field: the server leaves fields a PATCH does not name alone. Sending the whole list let two
  // fields flushed together as the sheet closes undo each other, or one refused value take the other with it (#3478).
  const saveCustomField = (definitionId: number, value: string) =>
    saveWithOwnError(`field:${definitionId}`, { custom_field_values: [{ field_definition: definitionId, value }] });

  /**
   * #3465: with their date in the notice, focus moving to this field's Use theirs or Clear button
   * (or back to the input) is not leaving it, so the held draft is not saved.
   */
  const holdingDueDraft = (e: React.FocusEvent) => {
    const next = e.relatedTarget as HTMLElement | null;
    return dueChangedElsewhere && !!next && (next === dueDateRef.current || next.dataset.dueDraftAction !== undefined);
  };
  /** Leaving a due-date button while the draft is held against their date is leaving the field. */
  const leaveDueAction = (e: React.FocusEvent) => {
    const input = dueDateRef.current;
    if (input && dueChangedElsewhere && !holdingDueDraft(e)) commitDueDate(input);
  };
  /** Saves the due-date input's draft (#3363): on blur or Enter, never per keystroke. */
  const commitDueDate = (input: HTMLInputElement) => {
    setDueDraft(null);
    // A half-entered date reads as "" with badInput set: that is not a request to clear the date.
    if (input.validity?.badInput) return;
    const next = input.value || null;
    if (next === (localCard.due_date ?? null)) return;
    setLocalCard((c) => ({ ...c, due_date: next }));
    void saveField({ due_date: next }, "due date");
  };
  // Leaving without a blur (the sheet closing for a route, card or board switch; the page hidden or
  // unloaded) saves the picked date: unmount effects do not run on unload, so page hide flushes too.
  // Only a whole date: a year still being typed ("0002-12-31") is dropped, not saved (#3363).
  // Nor a draft held against a change elsewhere, which only leaving the field or Enter saves (#3465).
  const dueDraftFlushRef = useRef<() => void>(() => {});
  dueDraftFlushRef.current = () => {
    if (dueChangedElsewhere || dueDraft === null || dueDraft === (localCard.due_date ?? "") || !isPlausibleDateInput(dueDraft)) return;
    // visibilitychange and pagehide can both fire before the next render renews this function.
    dueDraftFlushRef.current = () => {};
    setDueDraft(null);
    setLocalCard((c) => ({ ...c, due_date: dueDraft }));
    void saveField({ due_date: dueDraft }, "due date");
  };
  useEffect(() => {
    const stop = onPageHide(() => dueDraftFlushRef.current());
    return () => { stop(); dueDraftFlushRef.current(); };
  }, []);
  // Escape in the focused due-date input puts the saved date back and keeps the sheet open, as in a
  // custom date field and the title (priority 44, the custom fields' level): closing the sheet on
  // Escape saved whatever the input held, a partly typed year included (#3363).
  useEscapeStack(() => {
    const input = dueDateRef.current;
    // Escape from Use theirs (#3465) works as from the input (#3361).
    const onTheirs = (document.activeElement as HTMLElement | null)?.dataset.dueDraftAction === "theirs";
    if (!input || (document.activeElement !== input && !onTheirs)) return false;
    // flushSync: the blur that follows must see the saved date, or it saves the draft.
    flushSync(() => setDueDraft(null));
    focusEnclosingDialog(input);
  }, 44);
  // #3368: the earliest date offered for a card with none is today where the user is, not in UTC
  // (in the evening west of UTC the UTC date is already tomorrow). A card that has a date keeps no
  // minimum, so an overdue date is not shown as invalid.
  const dueDateMin = localCard.due_date ? undefined : todayInTimezone(userTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone);

  // The sentences of a failed description and weight save, for the header when the Card tab is not open (#3528).
  const [descFailure, setDescFailure] = useState<string | null>(null);
  const clearDescFailure = useCallback(() => setDescFailure(null), []);
  const [weightFailure, setWeightFailure] = useState<string | null>(null);
  // #3663: the weight a soft limit refused, which who may can raise to anyway.
  const [weightOverrideTo, setWeightOverrideTo] = useState<number | null>(null);
  const [weightForcing, setWeightForcing] = useState(false);
  const [weightReasonOpen, setWeightReasonOpen] = useState(false);
  const clearWeightRefusal = () => { setWeightLimitReason(null); setWeightOverrideTo(null); };
  // A refusal names the limit of the place the card was in; past a move, forcing would pass one never shown.
  useEffect(() => {
    setWeightLimitReason(null);
    setWeightOverrideTo(null);
    setWeightPromptError(null);
  }, [localCard.column, localCard.swimlane]);
  const saveWeight = async (weight: number, override?: CardOverrideRequest) => {
    setWeightLimitRefused(false);
    // Kept while an override runs: its reason box must survive a failure.
    if (!override) setWeightOverrideTo(null);
    try {
      await save({ weight }, override);
      clearWeightRefusal();
    } catch (err) {
      // save() has already rolled the weight back. Only a limit refusal gets
      // a reason; any other failure keeps the indicator's "Couldn't save".
      const refusal = limitRefusal(err);
      const reason = limitBlockedMessage(err, board.custom_field_definitions, false)
        ?? (override ? `Couldn't raise the weight. ${fieldSaveFailureReason(err, "card", viewerIsAdmin)}` : null);
      if (refusal) setWeightOverrideTo(isHardLimit(refusal.code) ? null : weight);
      setWeightLimitReason(reason);
      setWeightLimitRefused(reason !== null);
      setWeightFailure(`Couldn't save the weight. ${fieldSaveFailureReason(err, "card", viewerIsAdmin)}`);
      throw err;
    }
  };

  const increaseWeightRef = useRef<HTMLButtonElement>(null);
  const forceWeight = async (weight: number, reason?: string) => {
    setWeightForcing(true);
    // Emptied, so that the same answer again is announced again. "" keeps the hint's override in place.
    setWeightLimitReason(null);
    setWeightPromptError((shown) => (shown === null ? null : ""));
    setLocalCard((c) => ({ ...c, weight }));
    const saved = saveWeight(weight, { reason });
    void weightRunSave(saved);
    try {
      await saved;
      // The control leaves with the refusal: focus goes to a named one, never <body>.
      const hadFocus = document.activeElement?.closest("[data-inline-override]") != null;
      if (weightPromptOpen) { setWeightPromptOpen(false); setWeightPromptError(null); if (hadFocus) focusFact("weight"); }
      else if (hadFocus) increaseWeightRef.current?.focus();
    } catch (err) {
      if (weightPromptOpen) setWeightPromptError(limitBlockedMessage(err, board.custom_field_definitions, false) ?? `Couldn't raise the weight. ${fieldSaveFailureReason(err, "card", viewerIsAdmin)}`);
    } finally {
      setWeightForcing(false);
    }
  };

  // Names the column for limit refusals (the 409 body carries column_name).
  const moveFailureMessage = (err: unknown): string => {
    const reason = failureReason(err);
    const body = (err as { response?: { data?: { column_name?: unknown; swimlane_name?: unknown; class_name?: unknown } } } | null)?.response?.data;
    // A swimlane limit (#1150) is named as the swimlane: the column it also
    // carries is only the target cell's.
    if (isLimitFailure(err) && typeof body?.swimlane_name === "string") {
      return `Card could not be moved — swimlane "${body.swimlane_name}" has reached its limit.`;
    }
    // An entry refusal carries column_name too and counts as a limit failure;
    // it must not read as a full column.
    if (entryRefusal(err) && typeof body?.column_name === "string") {
      return `Card could not be moved — "${body.column_name}" has entry requirements this card doesn't meet.`;
    }
    if (isLimitFailure(err) && typeof body?.column_name === "string") {
      // #1103: a class limit names the class; the column itself may have room.
      if (typeof body.class_name === "string") return `Card could not be moved — "${body.column_name}" has reached its ${body.class_name} limit.`;
      return `Card could not be moved — "${body.column_name}" has reached its limit.`;
    }
    return `Card could not be moved — ${reason}.`;
  };

  // A change of sub-column alone is a move, never a silent close (frontend/CLAUDE.md § Gated stages and tracks).
  const moveIsNoop = moveTargetKey === ownMoveKey && moveTargetSwimlane === localCard.swimlane;

  // A refusal that answers after the target changed (another pick, or the pick was removed, #3471) is about a place
  // the popover no longer names. Its message still shows (it names that place, and the board's toast leaves the
  // announcement to this popover), but never its override: that would force the card into a place never refused.
  const outdatedRefusal = (sent: typeof moveTargetRef.current, err: unknown) =>
    (sent.key !== moveTargetRef.current.key || sent.swimlane !== moveTargetRef.current.swimlane)
    && (limitRefusal(err) !== null || entryRefusal(err) !== null);

  const handleMoveSubmit = async () => {
    if (!onMoveCard || moveTargetColumn === null || moveTargetSwimlane === null) return;
    // No-op if the card is already in this location.
    if (moveIsNoop) {
      closeMovePopover();
      return;
    }
    setMoveSubmitting(true);
    setMovePopoverError(null);
    setMoveRefusalFrom(null);
    const sent = moveTargetRef.current;
    try {
      // position 9999 appends the card to the end of the target cell.
      // useBoard.moveCard never rejects; it reports failure in its result. Only
      // commit the new location to localCard on success, and name the real cause
      // (limit wording only for limit codes, #1761).
      const gates = moveTargetGates;
      const form = movePopoverRef.current;
      // The fifth argument only for a sub-column stop, so plain moves keep their call shape.
      const result = await sendFromMoveForm(() => !!form?.isConnected, () => sentGateReason
        ? onMoveCard(localCard.id, moveTargetColumn, moveTargetSwimlane, 9999, gates, sentGateReason)
        : gates === undefined
        ? onMoveCard(localCard.id, moveTargetColumn, moveTargetSwimlane, 9999)
        : onMoveCard(localCard.id, moveTargetColumn, moveTargetSwimlane, 9999, gates));
      if (result && result.ok === false) {
        if (outdatedRefusal(sent, result.error)) { setMovePopoverError(moveFailureMessage(result.error)); return; }
        setMovePopoverError(moveFailureMessage(result.error));
        setMoveRefusalFrom(result.error);
        return;
      }
      setLocalCard((c) => ({ ...c, column: moveTargetColumn, swimlane: moveTargetSwimlane, ...(gates !== undefined ? { gates_passed: gates } : {}) }));
      // #2550: focus goes back to the moved card's own Move control, never to the page body.
      closeMovePopover();
    } catch (err) {
      if (outdatedRefusal(sent, err)) { setMovePopoverError(moveFailureMessage(err)); return; }
      setMovePopoverError(moveFailureMessage(err));
      setMoveRefusalFrom(err);
    } finally {
      setMoveSubmitting(false);
    }
  };

  // #2359 — the summary's Move earlier / Move later (CardSummary.reorder): the endpoint's
  // raw slot for the step (`cellOrderOf`), not index + 1, since a same-cell move does not compact.
  const [reordering, setReordering] = useState(false);
  const [reorderError, setReorderError] = useState<string | null>(null);
  const reorder = async (dir: -1 | 1) => {
    const position = !cellOrder ? null : dir === -1 ? cellOrder.earlier : cellOrder.later;
    if (!onMoveCard || position === null || reordering) return;
    setReordering(true);
    setReorderError(null);
    try {
      const result = await onMoveCard(localCard.id, localCard.column, localCard.swimlane, position);
      if (result && result.ok === false) setReorderError(moveFailureMessage(result.error));
    } catch (err) {
      setReorderError(moveFailureMessage(err));
    } finally {
      setReordering(false);
    }
  };

  // Changing the target invalidates the last failure's message and override.
  const clearMoveFailure = () => {
    setMovePopoverError(null);
    setMoveRefusalFrom(null);
    setOverrideReasonOpen(false);
  };

  // #3471: the picked column, sub-column or swimlane was removed while the popover is open. Back to the card's own
  // place, with any refusal for the old pick (and its override) gone, as in CardSummary. Set during render, so no
  // frame offers a move the person did not pick.
  const staleMoveTarget = moveTargetKey !== null && moveTargetKey !== ownMoveKey && !moveTarget;
  const staleMoveSwimlane = moveTargetSwimlane !== null && moveTargetSwimlane !== localCard.swimlane
    && !board.swimlanes.some((s) => s.id === moveTargetSwimlane);
  const moveColumnRef = useRef<HTMLButtonElement | null>(null);
  const [staleMoveResets, setStaleMoveResets] = useState(0);
  if (showMovePopover && (staleMoveTarget || staleMoveSwimlane)) {
    setStaleMoveResets((n) => n + 1);
    if (staleMoveTarget) setMoveTargetKey(ownMoveKey);
    if (staleMoveSwimlane) setMoveTargetSwimlane(localCard.swimlane);
    clearMoveFailure();
  }
  // That reset can take focus with it: it removes the override link or the reason box, and disables Move (the card
  // is back on its own place). The Column picker takes focus in the same commit, never <body>; a forced move
  // disables the picker, so then it takes focus once the answer enables it again.
  const staleResetsFocused = useRef(0);
  useLayoutEffect(() => {
    if (moveForcing || staleResetsFocused.current === staleMoveResets) return;
    staleResetsFocused.current = staleMoveResets;
    const active = document.activeElement;
    if (!active || active === document.body || active === moveSubmitRef.current) moveColumnRef.current?.focus();
  }, [staleMoveResets, moveForcing]);

  // Admin override from the popover (#1772): force the popover's own target,
  // never the toast's shared pendingMove. Success closes the popover silently
  // (the outcome is visible in the breadcrumb) and hands focus to the Move
  // trigger; failure names its cause inline like a plain Move.
  const handleForceMove = async (reason?: string) => {
    if (!onForceMoveCard || moveForcingRef.current || moveTargetColumn === null || moveTargetSwimlane === null) return;
    const columnId = moveTargetColumn;
    const swimlaneId = moveTargetSwimlane;
    const gates = moveTargetGates;
    const sent = moveTargetRef.current;
    moveForcingRef.current = true;
    setMoveForcing(true);
    const form = movePopoverRef.current;
    try {
      const result = await sendFromMoveForm(() => !!form?.isConnected, () => reason !== undefined
        ? onForceMoveCard(localCard.id, columnId, swimlaneId, 9999, gates, reason)
        : gates === undefined
          ? onForceMoveCard(localCard.id, columnId, swimlaneId, 9999)
          : onForceMoveCard(localCard.id, columnId, swimlaneId, 9999, gates));
      if (result.ok === false) {
        if (outdatedRefusal(sent, result.error)) { setMovePopoverError(moveFailureMessage(result.error)); return; }
        const refusal = limitRefusal(result.error);
        const entryAgain = entryRefusal(result.error);
        setMovePopoverError(moveFailureMessage(result.error));
        setMoveRefusalFrom(result.error);
        // The link the user activated is gone unless the new failure is again
        // an overridable limit: move focus to the popover's Move button rather
        // than letting it drop to the panel. The reason box stays open, with
        // what was typed, unless the new refusal cannot be overridden (#1923).
        const hard = (refusal !== null && isHardLimit(refusal.code)) || entryAgain?.mode === "hard";
        if (hard) setOverrideReasonOpen(false);
        if (hard || (refusal === null && entryAgain === null && reason === undefined)) focusMoveSubmitRef.current = true;
        return;
      }
      setLocalCard((c) => ({ ...c, column: columnId, swimlane: swimlaneId, ...(gates !== undefined ? { gates_passed: gates } : {}) }));
      setMovePopoverError(null);
      setMoveRefusalFrom(null);
      // The panel may have closed while the request was in flight.
      closeMovePopover();
    } catch (err) {
      // Defensive: useBoard.forceMoveCardTo never rejects (it reports failure in
      // its result), but the prop is a plain Promise, so a rejecting caller still
      // gets its cause shown instead of an unhandled rejection.
      if (outdatedRefusal(sent, err)) { setMovePopoverError(moveFailureMessage(err)); return; }
      setMovePopoverError(moveFailureMessage(err));
      setMoveRefusalFrom(err);
      if (reason === undefined) focusMoveSubmitRef.current = true;
    } finally {
      moveForcingRef.current = false;
      setMoveForcing(false);
    }
  };

  useEffect(() => {
    if (!showMovePopover) setOverrideReasonOpen(false);
  }, [showMovePopover]);

  // The popover's Move button is disabled while the override is in flight, so it can only take focus after the
  // render that re-enables it. A layout effect: that commit also drops the focused reason-form submit (#2608).
  useLayoutEffect(() => {
    if (moveForcing || !focusMoveSubmitRef.current) return;
    focusMoveSubmitRef.current = false;
    moveSubmitRef.current?.focus();
  }, [moveForcing]);

  // The title last sent, until it is saved. `pending` while its request runs; a refused one stays, not pending.
  const titleSentRef = useRef<{ title: string; pending: boolean } | null>(null);
  /**
   * The title on its way, or the saved one. What is typed is compared with this (#3509): the saved title put back
   * while another one is on its way has to be sent too, or the other one stays.
   */
  const newestTitle = () => (titleSentRef.current?.pending ? titleSentRef.current.title : titleBaselineRef.current);
  const saveTitle = async (title: string) => {
    if (titleSentRef.current?.pending && titleSentRef.current.title === title) return;
    const sent = { title, pending: true };
    titleSentRef.current = sent;
    let saved = false;
    await saveField({ title }, "title", () => { saved = true; });
    sent.pending = false;
    if (saved && titleSentRef.current === sent) titleSentRef.current = null;
  };
  // #3478: leaving without a blur (the sheet closing; the page hidden or unloaded, where unmount effects do
  // not run) saves the typed title, as the due date does (#3363). Not a title held against a rename elsewhere,
  // not an empty one, and not one a blur has already sent, whether or not that save landed. Not an untouched
  // one either: a stored title can carry outer spaces (JSON import does not strip), so compare it untrimmed too.
  const titleFlushRef = useRef<() => void>(() => {});
  titleFlushRef.current = () => {
    const title = localCard.title.trim();
    if (!canEditContent || titleChangedElsewhere || localCard.title === newestTitle()) return;
    if (!title || title === newestTitle()) return;
    if (titleSentRef.current?.title === title) return;
    void saveTitle(title);
  };
  useEffect(() => {
    const stop = onPageHide(() => titleFlushRef.current());
    return () => { stop(); titleFlushRef.current(); };
  }, []);

  const handleTitleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !isImeComposing(e)) {
      e.preventDefault();
      (e.target as HTMLInputElement).blur(); // blur triggers save
      if (closeEditorOnEnter) requestClose(); // #3128: a changed description still asks
    }
    // Escape is handled by the useEscapeStack registration (priority 43), not here (#2036).
  };

  const handleTitleBlur = async (e?: React.FocusEvent) => {
    // #3361: moving to "Use theirs" (or back into the title) must not save the typed title first.
    const next = e?.relatedTarget as HTMLElement | null | undefined;
    if (next && (next === titleInputRef.current || next.dataset.titleTheirs !== undefined)) return;
    const trimmed = localCard.title.trim();
    if (!trimmed) {
      // Restore if user cleared the title entirely
      setLocalCard((c) => ({ ...c, title: newestTitle() }));
    } else if (trimmed !== newestTitle()) {
      await saveTitle(trimmed);
    }
  };

  /** The whole list goes out, so it is on screen from the start: the next change is built on what is shown. */
  const saveLabels = (labels: Label[]) => {
    setLocalCard((c) => ({ ...c, labels }));
    return save({ label_ids: labels.map((l) => l.id) });
  };

  const toggleLabel = async (label: Label) => {
    const { labels } = localCard;
    try {
      await saveLabels(labels.some((l) => l.id === label.id) ? labels.filter((l) => l.id !== label.id) : [...labels, label]);
      setFieldSaveError(null);
    } catch (err) {
      reportFieldSaveFailure("labels", err);
    }
  };

  const handleCreateLabel = async (colorOverride?: string) => {
    if (!newLabelName.trim()) return;
    // Ref guard (#1498): Enter+click or a double click on a color swatch would
    // otherwise create the label twice.
    if (labelCreateInFlight.current) return;
    labelCreateInFlight.current = true;
    setLabelError(null);
    const color = colorOverride ?? newLabelColor;
    let created = false;
    try {
      const label = await createLabel(board.id, { name: newLabelName.trim(), color });
      created = true;
      // Do not call onLabelAdded here — the WebSocket label.created broadcast is
      // the source of truth for board.labels and will add it once. Calling it here
      // too produces a duplicate label in the board's label list.
      // Read now: a label toggled while the new one was being made is in it (#3509).
      await saveLabels([...localCardRef.current.labels, label]);
      setNewLabelName("");
      focusNewLabelTriggerRef.current = true;
      setAddingLabel(false);
    } catch (err) {
      // #3528. A label that was made but not put on the card is reported by `save`.
      if (!created && !mountedRef.current) reportActionFailure("Label not created", err);
      setLabelError("Failed to create label. Only board admins can create labels.");
    } finally {
      labelCreateInFlight.current = false;
    }
  };

  const handleComment = async () => {
    // Demo (#1179): never attempted, so the typed text is simply kept.
    if (demoMode) return;
    if (!commentBody.trim()) return;
    // Ref guard (#1498): a double click or Enter+click before React re-renders
    // would otherwise post the same comment twice.
    if (commentInFlight.current) return;
    if (!beginCommentPost(commentKey, commentBody)) return;
    commentInFlight.current = true;
    setCommentError(null);
    try {
      const c = await addCardComment(board.id, card.id, commentBody.trim(), "markdown");
      // The sheet may have closed while this posted: the state reset below never reaches storage then.
      finishCommentPost(commentKey, commentBody, true);
      // The posted comment shows its images now: none is left to discard.
      composerUploads.current = [];
      setComments((prev) => [...prev, c]);
      setJustPosted(c);
      // A comment posted with the Comments toggle off would land in the hidden thread.
      showHistoryType("comment");
      // Text typed while the post was in flight is a new draft and stays (#3135).
      setCommentBody((body) => (body === commentBody ? "" : body));
      setHistoryReload((n) => n + 1);
      // The composer is pinned: bring the new comment, at the thread's end, into view.
      requestAnimationFrame(() => {
        const el = bodyScrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    } catch (err) {
      finishCommentPost(commentKey, commentBody, false);
      // A lost answer may have posted it: its images are no longer the draft's to discard (#3700).
      if (mayHaveSaved(err)) composerUploads.current = unusedBy(composerUploads.current, commentBody);
      // Typed text is kept so the user can retry without retyping. A refusal
      // that says why (the card's comment cap, #2376) is shown as sent.
      // With the sheet closed (#3528) the draft is still stored for this card: only the message is missing.
      if (!mountedRef.current) reportActionFailure("Comment not posted", err, refusalDetail(err) ?? undefined);
      setCommentError(refusalDetail(err) ?? "Could not post comment.");
    } finally {
      commentInFlight.current = false;
    }
  };

  /** Uploads one file and adds it to the list and the card's count; rejects with the API error. */
  const uploadAttachment = async (file: File, details?: AttachmentUploadDetails, options?: AttachmentUploadOptions) => {
    const attachment = options
      ? await uploadCardAttachment(board.id, localCard.id, file, details, options)
      : await uploadCardAttachment(board.id, localCard.id, file, details);
    setAttachments((prev) => [attachment, ...prev]);
    setLocalCard((c) => ({ ...c, attachment_count: c.attachment_count + 1 }));
    const base = liveCardBase();
    const next = { ...base, attachment_count: base.attachment_count + 1 };
    // Replace file deletes right after this; it must count from the card just
    // handed to the board, not the prop that has not re-rendered yet.
    liveCardRef.current = next;
    onUpdated(next, { patched: true });
    return attachment;
  };

  // The server's refusals say why (over the card quota, file type does not
  // match its content, #2007); show that rather than a generic failure.
  const uploadErrorText = (err: unknown): string => {
    const detail = refusalDetail(err);
    if (detail) return detail;
    const res = (err as { response?: { status?: number } } | null)?.response;
    if (res?.status === 429) return "Too many uploads. Please wait a while and try again.";
    return "Could not upload attachment.";
  };

  /**
   * Replace file (#2890) is upload-then-delete: two requests, never one that
   * could lose the old file. The new file is uploaded first with the old
   * one's title and description; only once it is stored is the old one
   * deleted. An upload refusal (quota full, bad type) keeps the old file and
   * says why; a failed delete leaves both files and tells the user which one
   * to remove. Returns the message to show, or null on success.
   */
  const handleReplaceAttachment = async (old: CardAttachment, file: File): Promise<string | null> => {
    if (uploadInFlight.current) return "An upload is already in progress. Try again when it finishes.";
    uploadInFlight.current = true;
    setUploading(true);
    try {
      const added = await uploadAttachment(file, { title: old.title ?? undefined, description: old.description || undefined });
      // The upload has no pin field; a failed pin leaves the new file unpinned, never lost.
      if (old.pinned_at) {
        await updateCardAttachment(board.id, localCard.id, added.id, { pinned: true })
          .then((next) => setAttachments((prev) => prev.map((a) => (a.id === next.id ? next : a))))
          .catch(() => {});
      }
    } catch (err) {
      return uploadErrorText(err);
    } finally {
      uploadInFlight.current = false;
      setUploading(false);
    }
    try {
      await handleDeleteAttachment(old.id);
      return null;
    } catch {
      return `Added the new file, but could not remove the old ${old.title || old.filename}. Remove it from the list.`;
    }
  };

  // The section's Upload buttons and Alt+U (#2895): the same rows, progress, Cancel and Undo as a drop.
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (fileInputRef.current) fileInputRef.current.value = "";
    cardUploads.start(files);
  };

  const handleDeleteAttachment = async (id: number) => {
    if (attachDeleteInFlight.current.has(id)) return;
    attachDeleteInFlight.current.add(id);
    try {
      await deleteCardAttachment(board.id, localCard.id, id);
      setAttachments((prev) => prev.filter((a) => a.id !== id));
      setLocalCard((c) => ({ ...c, attachment_count: Math.max(0, c.attachment_count - 1) }));
      {
        const base = liveCardBase();
        onUpdated({ ...base, attachment_count: Math.max(0, base.attachment_count - 1) }, { patched: true });
      }
    } finally {
      // No catch (#2890): a rejection reaches LinksAndFiles, which reports it
      // with the item's title.
      attachDeleteInFlight.current.delete(id);
    }
  };

  // Held here, not in the list: the list unmounts on a tab switch.
  const linkRemoval = useLinkRemoval(board.id, card.id, handleDeleteAttachment, reportActionFailure);
  // Paste, drop and the phone Add sheet (#2895): held here so an upload in flight survives a tab switch.
  const cardUploads = useCardUploads({
    cardId: card.id,
    upload: uploadAttachment,
    rename: (id, patch) => updateCardAttachment(board.id, localCard.id, id, patch)
      .then((next) => setAttachments((prev) => prev.map((a) => (a.id === next.id ? next : a)))),
    remove: handleDeleteAttachment,
    defaultName: () => screenshotName(formatDateTimeUser(new Date(), currentUser)),
  });
  const [linksCommand, setLinksCommand] = useState<LinksCommand | null>(null);
  const linksSeq = useRef(0);
  const dragDepth = useRef(0);
  const [dropCount, setDropCount] = useState<number | null>(null);

  // Checklist changes save on their own, so closing the card can hide the line that would say one failed (#3508).
  const reportChecklistFailure = (message: string, err: unknown) => {
    if (mountedRef.current) setChecklistError(message);
    else toast.notify(lateSaveFailureToast(card, "Checklist", err));
  };

  const handleAddChecklistItem = async () => {
    if (!newItemText.trim()) return;
    // Ref guard (#1498), shared with handleBulkAdd so the two cannot overlap.
    if (checklistAddInFlight.current) return;
    checklistAddInFlight.current = true;
    setChecklistError(null);
    try {
      // Previously unhandled (#1375): a rejected add left the typed text in
      // place with the input otherwise unresponsive — nothing told the user
      // it had failed, so the keystroke looked lost.
      const item = await addChecklistItem(board.id, card.id, newItemText.trim());
      setChecklist((prev) => [...prev, item]);
      setNewItemText("");
      {
        const base = liveCardBase();
        onUpdated({ ...base, checklist_total: base.checklist_total + 1 }, { patched: true });
      }
    } catch (err) {
      // The card's checklist cap (#2376) says why; show it as sent.
      reportChecklistFailure(refusalDetail(err) ?? "Could not add item.", err);
    } finally {
      checklistAddInFlight.current = false;
    }
  };

  const handleBulkAdd = async () => {
    const items = bulkText.split("\n").map((s) => s.trim()).filter(Boolean);
    if (!items.length) return;
    if (checklistAddInFlight.current) return;
    checklistAddInFlight.current = true;
    setChecklistError(null);
    const added: CardChecklistItem[] = [];
    try {
      // Previously unhandled (#1375): a mid-loop rejection left every item
      // already persisted on the server but never applied to local state —
      // they'd only reappear on the next full reload, with no error shown and
      // the "Add checklist items" dialog stuck open with no explanation.
      for (const text of items) {
        const item = await addChecklistItem(board.id, card.id, text);
        added.push(item);
      }
      setBulkText("");
      setShowBulkAdd(false);
    } catch (err) {
      // Rewrite the textarea to only the items that didn't make it in yet —
      // the failed one plus anything after it that was never attempted — so a
      // literal retry (clicking "Add items" again without editing) resubmits
      // only the remainder instead of re-posting the ones already committed.
      const remaining = items.slice(added.length);
      setBulkText(remaining.join("\n"));
      // A cap refusal (#2376) is the usual mid-loop stop: say why.
      const reason = refusalDetail(err);
      reportChecklistFailure(
        added.length > 0
          ? `Added ${added.length} of ${items.length} items — ${reason ?? "the rest failed."}`
          : reason ?? "Could not add items.",
        err,
      );
    } finally {
      checklistAddInFlight.current = false;
      if (added.length > 0) {
        setChecklist((prev) => [...prev, ...added]);
        {
          const base = liveCardBase();
          onUpdated({ ...base, checklist_total: base.checklist_total + added.length }, { patched: true });
        }
      }
    }
  };

  /** Applies a change to the newest checklist and reports the new counts to the board (#3367). */
  const applyChecklistChange = (change: (items: CardChecklistItem[]) => CardChecklistItem[]) => {
    const newChecklist = change(checklistRef.current);
    checklistRef.current = newChecklist;
    setChecklist((prev) => change(prev));
    const done = newChecklist.filter((i) => i.is_checked).length;
    onUpdated({ ...liveCardBase(), checklist_done: done, checklist_total: newChecklist.length, ...checklistFaceFields(newChecklist) }, { patched: true });
  };

  const handleToggleChecklistItem = async (item: CardChecklistItem) => {
    if (checklistToggleInFlight.current.has(item.id)) return;
    checklistToggleInFlight.current.add(item.id);
    setChecklistError(null);
    try {
      const updated = await updateChecklistItem(board.id, card.id, item.id, { is_checked: !item.is_checked });
      // Built on the newest list, not this click's snapshot: a toggle of another item that resolved
      // meanwhile must survive, and delta math against localCard.checklist_done would drift. Only the
      // tick is taken from the reply: an assignment of this same item that landed meanwhile stays.
      applyChecklistChange((items) => items.map((i) => (i.id === item.id ? { ...i, is_checked: updated.is_checked } : i)));
    } catch (err) {
      reportChecklistFailure("Could not update item.", err);
    } finally {
      checklistToggleInFlight.current.delete(item.id);
    }
  };

  const checklistDoneCount = checklist.filter((i) => i.is_checked).length;
  const assignableChecklistMembers = board.members.filter(isAssignableMember).map((m) => m.user);

  const handleDeleteChecklistItem = async (itemId: number) => {
    if (checklistDeleteInFlight.current.has(itemId)) return;
    checklistDeleteInFlight.current.add(itemId);
    setChecklistError(null);
    try {
      await deleteChecklistItem(board.id, card.id, itemId);
      applyChecklistChange((items) => items.filter((i) => i.id !== itemId));
    } catch (err) {
      reportChecklistFailure("Could not delete item.", err);
    } finally {
      checklistDeleteInFlight.current.delete(itemId);
    }
  };

  // #3523: counts the saves of each item field, so only the newest one reports a failure.
  const checklistSaveCounts = useRef(new Map<string, number>());

  // #445: assign or date one item. The server limits the assignee to the
  // board's assignable members and keeps the creator-only edit gate.
  const handleChecklistItemFields = async (
    item: CardChecklistItem,
    patch: { assignee_id?: number | null; due_date?: string | null },
  ) => {
    setChecklistError(null);
    const field = `${item.id}:${"assignee_id" in patch ? "assignee_id" : "due_date"}`;
    const mine = (checklistSaveCounts.current.get(field) ?? 0) + 1;
    checklistSaveCounts.current.set(field, mine);
    try {
      const updated = await updateChecklistItem(board.id, card.id, item.id, patch);
      // Built on the newest list, as toggle and delete are (#3367), and only the keys this request
      // changed are taken from the reply: a tick of this same item that resolved meanwhile must survive.
      applyChecklistChange((items) => items.map((i) => (i.id === item.id ? {
        ...i,
        ...("assignee_id" in patch ? { assignee: updated.assignee } : {}),
        ...("due_date" in patch ? { due_date: updated.due_date } : {}),
      } : i)));
      return true;
    } catch (err) {
      // Deleted, or being deleted, while this save waited its turn: nothing to report about it.
      if (checklistDeleteInFlight.current.has(item.id) || !checklistRef.current.some((i) => i.id === item.id)) return false;
      // A newer pick of this field replaced the refused one: its own result is the one to report.
      if (checklistSaveCounts.current.get(field) !== mine) return false;
      const what = "assignee_id" in patch ? "Failed to assign checklist item." : "Failed to set checklist item due date.";
      reportChecklistFailure(`${what} ${err instanceof ChangedElsewhereError ? fieldSaveFailureReason(err) : "Please try again."}`, err);
      return false;
    }
  };

  const openCardAction = (action: "delete" | "archive") => {
    setCardActionError(null);
    setConfirmAction(action);
  };
  const handleDelete = () => openCardAction("delete");
  // Archive waits for the sheet to finish loading (#1914, frame 6): it is
  // aria-disabled, not `disabled`, so it keeps its Tab stop.
  const handleArchive = () => { if (!loading) openCardAction("archive"); };

  const closeCardAction = () => {
    // Ignore dismissal while the request is in flight so the outcome is never hidden.
    if (cardActionInFlight.current) return;
    setConfirmAction(null);
    setCardActionError(null);
  };

  // Delete/archive share one flow: keep the modal open until the request succeeds so a
  // failure can be shown (and retried) in place, matching the comment-delete prompt (#1421).
  const runCardAction = async (request: () => Promise<unknown>, onSuccess: () => void, errorMessage: string) => {
    if (cardActionInFlight.current) return;
    cardActionInFlight.current = true;
    setCardActionBusy(true);
    setCardActionError(null);
    try {
      await request();
      setConfirmAction(null);
      onSuccess();
    } catch {
      setCardActionError(errorMessage);
    } finally {
      cardActionInFlight.current = false;
      setCardActionBusy(false);
    }
  };

  const executeDelete = () =>
    runCardAction(() => deleteCard(board.id, card.id), () => onDeleted(card.id), "Could not delete card.");

  const executeArchive = () =>
    runCardAction(
      () => archiveCard(board.id, card.id),
      () => { onArchived(card.id); onClose(); },
      "Could not archive card.",
    );

  const column = board.columns.find((c) => c.id === localCard.column);
  const columnSubName = column && isGatedStage(column)
    ? stageSubColumns(column)[cardSubColumnIndex(localCard, column)]?.name
    : undefined;
  // #2571: "1 entry requirement for Proposal not met" / "Moved in anyway · 2 not met".
  const entryDetailLine = cardEntryDetailLine(
    column && boardHasEntryRequirements(board.columns)
      ? cardEntryUnmetCount(localCard, board.columns, board.swimlanes, { customFieldDefinitions: board.custom_field_definitions, customFieldSets: board.custom_field_sets })
      : 0,
    column?.name ?? "", !!localCard.entry_override_at,
  );
  // #2571: each field the column still requires is marked on the sheet.
  const entryRequiredFor = column && entryDetailLine
    ? { label: entryNeedLabel(column.name, entryMode(column) === "warn"), fieldIds: cardEntryUnmetFieldIds(localCard, board.columns, board.swimlanes, { customFieldDefinitions: board.custom_field_definitions, customFieldSets: board.custom_field_sets }) }
    : null;
  // Rule A (#3175): a section held open also counts as revealed on this card
  // (never stored), so it stays open when the state clears. Otherwise filling
  // the required field, or a retry that succeeds, would collapse the section
  // under the user's focus and drop it to the page. Here, below `entryRequiredFor`,
  // the last value `forcedOpenSection` reads, so every one is initialized.
  const heldOpenKeys = (["about", "progress", "links", "connected"] as const).filter((k) => forcedOpenSection(k)).join(",");
  useEffect(() => {
    if (!heldOpenKeys) return;
    setRevealedSections((prev) => {
      const held = heldOpenKeys.split(",") as CardTabSectionKey[];
      if (held.every((k) => prev.has(k))) return prev;
      return new Set([...prev, ...held]);
    });
  }, [heldOpenKeys]);
  const cardHasTracks = (column?.tracks?.length ?? 0) > 0;
  const swimlane = board.swimlanes.find((s) => s.id === localCard.swimlane);

  const role = board.current_user_role;
  const canEdit = roleCanEditCards(role);
  // The popover's admin override (#1772): only a soft limit can be forced, so
  // never for wip_hard_blocked, and never without a refusal body.
  const eligibility = overrideEligibility({
    role: board.current_user_role,
    userId: currentUser?.id,
    allowAssigneeOverride: board.allow_assignee_override,
    card: localCard,
  });
  const softRefusal = onForceMoveCard !== undefined && (
    (moveRefusal !== null && !isHardLimit(moveRefusal.code))
    // #2571: a Block column's entry refusal can be overridden; a Hard one never.
    || (moveEntryRefusal !== null && moveEntryRefusal.mode !== "hard")
  );
  const canForceMove = softRefusal && canOverride(eligibility);
  // #3231: overrideHint speaks for self_assigned / other_member. Everyone else falls back to the shared
  // next step: entryNextStep for an entry refusal (#3626), limitNextStep for a limit.
  const nextStep = moveEntryRefusal
    ? entryNextStep(moveEntryRefusal.mode, eligibility)
    : moveRefusal ? limitNextStep(moveRefusal, eligibility) : null;
  const forceHint = (softRefusal ? overrideHint(eligibility) : null) ?? nextStep;
  // An assignee override, and any override past entry requirements, asks for a reason first (#1923, #2571).
  const overrideNeedsReason = eligibility.kind === "assignee" || moveEntryRefusal !== null;
  // "Fill in" without a dialog host (#2571): the first unmet field this card can fill on its own sheet. Its
  // marker (`entryNeedLabel`) names the card's current column, so with a host the dialog is used instead.
  const firstUnmetFieldId = moveEntryRefusal && canEdit
    ? unmetEditors(moveEntryRefusal.unmet, localCard, board.custom_field_definitions, board.custom_field_sets).find((e) => e.fields.length > 0)?.fields[0].id ?? null
    : null;
  // #3663: raising a weight past a soft limit. Gone once the card has that weight from elsewhere.
  const weightOverridable = weightOverrideTo !== null && (weightForcing || weightOverrideTo > localCard.weight);
  const weightOverrideHint = weightOverridable ? inlineOverrideHint(eligibility, "weight") : null;
  const weightOverride = (describedBy: string, escapePriority: number) => weightOverridable && canEditContent && (
    <InlineOverride
      action={{ kind: "weight", to: weightOverrideTo }}
      eligibility={eligibility}
      busy={weightForcing}
      onForce={(reason) => void forceWeight(weightOverrideTo, reason)}
      describedBy={describedBy}
      escapePriority={escapePriority}
      onReasonOpenChange={setWeightReasonOpen}
    />
  );
  const canManageLabels = role === "site_admin" || role === "admin";
  const canComment = roleCanComment(role);
  // Hosted demo (#1179): the server fence refuses comments and uploads, so
  // those controls are aria-disabled up front with the reason — never native
  // `disabled`, which would drop them from the tab order and hide the reason
  // from keyboard users. Copy uses the fixed demo lead (frontend/CLAUDE.md).
  const demoMode = useInstanceFlags().demo_mode;
  const uploadsBlockedReason = demoMode
    ? DEMO_UPLOAD_REASON
    : currentUser?.uploads_enabled === false
      ? "File uploads are disabled by the site administrator."
      : null;

  // Ownership gating: members can only delete/archive cards they created,
  // unless they are the board owner or have admin, site_admin, or is_moderator
  // entitlement (the server's `can_modify_others_content`).
  const canModifyOthers = canModifyOthersContent(board, currentUser?.id);
  const isCardOwner =
    currentUser != null && localCard.created_by?.id === currentUser.id;
  // Hosted demo (#1179): the server lets the published visitor archive,
  // unarchive and reassign others' cards. Since #1914 the sheet offers no
  // Archive in the demo, so here the widening only affects reassigning.
  const canModifyInDemo = canModifyOthersContentInDemo(board, currentUser?.id, demoMode);
  // Card content (#3089): everything saved by the card PATCH or a dimension
  // plan goes through the server's `_require_own_content`, so members edit only
  // their own cards. Move, checklist, comments, links and relations have their
  // own rules and keep `canEdit`. An unknown user or creator denies.
  const canEditContent = canEdit && canEditCardContent(localCard, currentUser?.id, canModifyInDemo);
  const readOnlyNoteId = `card-readonly-${card.id}`;
  // #3528: a checklist, description, weight, label or comment failure says so beside its control. While that tab is not the
  // open one the same failure is shown under the header instead, so only one of the two is ever on screen.
  const cardTabError = tab === "details" ? null
    : checklistError !== null ? `Checklist: ${checklistError}`
      : descStatus === "error" ? descFailure
        : weightStatus === "error" || weightLimitReason !== null ? weightFailure
          : labelError !== null ? `Label: ${labelError}` : null;
  // A failed post shows in the composer, on the Card tab and on Comments and history; a failed delete only on the latter.
  const offCardTabError = cardTabError
    ?? (tab === "children" && commentError !== null ? `Comment: ${commentError}` : null)
    ?? (tab !== "comments" ? commentDeleteError : null);
  // Both when there are two: an older alert must not hide a newer failure from another tab.
  const headerErrors = [fieldSaveError, offCardTabError].filter((message): message is string => !!message);
  const readOnlyDescribedBy = canEdit && !canEditContent && tab === "details" ? readOnlyNoteId : undefined;
  // Shared demo (#1914, design frame 7): the footer note replaces Archive.
  // A UI restriction only: the demo fence would allow the archive itself.
  const canArchive = !demoMode && canEdit && (isCardOwner || canModifyInDemo);
  const canAssign = canEdit && (isCardOwner || canModifyInDemo);
  // Delete is NOT widened, and is hidden outright in demo mode: card DELETE is
  // not on DEMO_ALLOWED_WRITES, so the fence refuses it even for the visitor's
  // own cards — showing it would only produce a refusal.
  const canDelete = !demoMode && canEdit && (isCardOwner || canModifyOthers);
  // Block / unblock (#1149): the edit rule (member+, own card unless a
  // moderator or admin), as the server enforces it. Not offered in the shared
  // demo, whose write fence does not allow it.
  const canBlock = !demoMode && canEdit && (isCardOwner || canModifyOthers);
  // The block state shown is the newer of the live card (another session's
  // block arrives there) and localCard (our own response, before the board
  // store has it).
  const blockSource = localCard.version > card.version ? localCard : card;
  const manuallyBlocked = blockSource.blocked_at != null;
  // Declared after the open-focus effect above, so on open the form's own
  // focus (CardBlockSection, on formMode) lands last and wins over Close.
  const handledBlockRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!blockFormRequest || handledBlockRequest.current === blockFormRequest.seq) return;
    handledBlockRequest.current = blockFormRequest.seq;
    if (!canBlock || (blockFormRequest.mode === "unblock") !== manuallyBlocked) return;
    setTab("details");
    setBlockFormMode(blockFormRequest.mode);
  }, [blockFormRequest, canBlock, manuallyBlocked]);
  useEffect(() => {
    if (!manuallyBlocked && focusBlockButtonNext.current) {
      focusBlockButtonNext.current = false;
      blockButtonRef.current?.focus();
    }
  }, [manuallyBlocked]);

  const canDeleteComment = (c: CardComment): boolean =>
    (c.author !== null && currentUser !== null && c.author.id === currentUser.id) ||
    canModifyOthers;

  // Mirrors the server's checklist ownership gate (#692, #1943): PATCH/DELETE
  // on an item is allowed for its creator or a moderator/admin. A null creator
  // (legacy row or deleted account) is moderator-only, so a plain member sees
  // the controls disabled instead of a failed request.
  const canModifyChecklistItem = (item: CardChecklistItem): boolean =>
    (item.created_by !== null && item.created_by !== undefined && currentUser !== null &&
      item.created_by.id === currentUser.id) ||
    // The hosted-demo visitor (a plain member) may tick/remove any checklist
    // item server-side (demo-data.md), so mirror it like card reassignment.
    canModifyInDemo;

  // #3136: only the author may edit, with no moderator override (server-enforced too).
  const canEditComment = (c: CardComment): boolean =>
    !demoMode && c.author !== null && currentUser !== null && c.author.id === currentUser.id;

  const handleEditComment = async (commentId: number, body: string) => {
    const key = editDraftKey(currentUser?.id, card.id, commentId);
    let updated: CardComment;
    try {
      updated = await editComment(board.id, card.id, commentId, body, "markdown");
    } catch (err) {
      // Also with the sheet closed: a lost answer may have stored `body`, so its images stay (#3700).
      const sent = readEditDraft(key);
      if (sent && mayHaveSaved(err)) writeEditDraft(key, { ...sent, uploads: unusedBy(sent.uploads, body) });
      throw err;
    }
    // Also with the sheet closed (#3700). Text typed on while it saved stays, as an edit of what was just stored.
    const kept = readEditDraft(key);
    if (kept) writeEditDraft(key, kept.draft === body ? null : { ...kept, base: updated.body, uploads: unusedBy(kept.uploads, updated.body) });
    setComments((prev) => prev.map((x) => (x.id === commentId ? updated : x)));
    setEditingCommentId(null);
  };

  const handleDeleteComment = async (commentId: number) => {
    // Re-entry guard: the disabled Confirm covers clicks, this covers a
    // double-fire before React re-renders, so only one DELETE is ever sent.
    if (deletingCommentId !== null) return;
    setDeletingCommentId(commentId);
    setCommentDeleteError(null);
    try {
      await deleteComment(board.id, card.id, commentId);
      writeEditDraft(editDraftKey(currentUser?.id, card.id, commentId), null);
      setComments((prev) => prev.filter((x) => x.id !== commentId));
      setConfirmDeleteCommentId(null);
    } catch (err) {
      // Keep the prompt open so the user can retry or Cancel; never leave it stuck.
      // With the card closed there is no prompt, so a toast says it instead (#3528).
      if (!mountedRef.current) reportActionFailure("Comment not deleted", err, removalRefusalReason(err));
      else setCommentDeleteError("Failed to delete comment. Please try again.");
    } finally {
      setDeletingCommentId(null);
    }
  };

  const cancelCommentDelete = () => {
    setConfirmDeleteCommentId(null);
    setCommentDeleteError(null);
  };

  const allLabels = [...board.labels];
  localCard.labels.forEach((l) => {
    if (!allLabels.find((bl) => bl.id === l.id)) allLabels.push(l);
  });

  // Shared by the Move button and the Column key fact (#1916), so both open
  // the same popover the same way.
  const toggleMovePopover = () => {
    // Inert while the popover's admin override is in flight: toggling
    // would close the popover and hide the pending outcome (#1772).
    if (moveForcingRef.current) return;
    // Offline pauses moves (#2325): nothing opens; the reason line under the header says why.
    if (movesPaused && !showMovePopover) return;
    moveOpenerRef.current = null;
    // Calculate fixed position from the button's viewport rect so the
    // popover isn't clipped by the panel's overflow-hidden container.
    // On the phone Card tab the button scrolls with the card (#2905): bring it on screen first, or
    // the bar's Move would anchor the list above the viewport.
    if (!showMovePopover) moveButtonRef.current?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
    const rect = moveButtonRef.current?.getBoundingClientRect();
    moveAnchorRectRef.current = rect ? { top: rect.top, left: rect.left } : null;
    if (rect) {
      // Right-align to button, clamped so the popover never clips the left edge.
      const popoverWidth = 256; // w-64
      const left = Math.max(8, window.innerWidth - (window.innerWidth - rect.right) - popoverWidth);
      setMovePopoverAnchor({ top: rect.bottom + 4, left });
    }
    setMoveTargetKey(ownMoveKey);
    setGateReason("");
    setMoveTargetSwimlane(localCard.swimlane);
    setMovePopoverError(null);
    setMoveRefusalFrom(null);
    setMoveNotice("");
    setShowMovePopover((v) => !v);
  };

  // Key-facts jump (#1916): switch to Details if needed, open a collapsed
  // section, then (after the render that makes the target exist) scroll it to
  // the top of the body, under the fixed header, and focus its first control.
  const [pendingJump, setPendingJump] = useState<{ target: KeyFactTarget; n: number } | null>(null);
  const focusMovePopoverNext = useRef(false);
  // Short windows (design 1.2): below 720px tall a non-fullscreen sheet shows
  // one line of facts so the body keeps at least half the sheet.
  const [windowHeight, setWindowHeight] = useState(() => (typeof window === "undefined" ? 800 : window.innerHeight));
  useEffect(() => {
    const onResize = () => setWindowHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Once shown, the blocks stay for this open card even if the last set is
  // deleted, so focus and the "was removed" announcement are not lost (#2570).
  const [hadFieldSets, setHadFieldSets] = useState(false);
  if (!hadFieldSets && (board.custom_field_sets?.length ?? 0) > 0) setHadFieldSets(true);
  const [revealFieldId, setRevealFieldId] = useState<number | null>(null);
  const jumpRetriedFor = useRef(-1);
  const jumpTo = (target: KeyFactTarget, opener?: HTMLElement) => {
    if (target === "move") {
      if (!canEdit || !onMoveCard) return;
      focusMovePopoverNext.current = !showMovePopover;
      toggleMovePopover();
      if (focusMovePopoverNext.current && opener) moveOpenerRef.current = opener;
      return;
    }
    if (target.startsWith("field:")) {
      setCustomFieldsOpen(true);
      setRevealFieldId(Number(target.slice("field:".length)));
    }
    if (tab !== "details") selectTab("details");
    setPendingJump((j) => ({ target, n: (j?.n ?? 0) + 1 }));
  };
  useEffect(() => {
    if (!pendingJump || tab !== "details") return;
    const { target } = pendingJump;
    setPendingJump(null);
    const run = () => {
    const section = bodyScrollRef.current?.querySelector<HTMLElement>(`[data-fact-section="${target}"]`);
    if (!section) return;
    // #3175: a target in a collapsed section opens that section for this card,
    // then the jump runs again after the render that shows it.
    const collapsedBody = section.closest<HTMLElement>("[data-card-section-body]");
    // One retry per jump: if the section is still hidden after it was opened, give up rather than loop.
    if (collapsedBody?.hidden && jumpRetriedFor.current !== pendingJump.n) {
      const key = collapsedBody.dataset.cardSectionBody as CardTabSectionKey;
      jumpRetriedFor.current = pendingJump.n + 1;
      setRevealedSections((prev) => new Set(prev).add(key));
      setPendingJump({ target, n: pendingJump.n + 1 });
      return;
    }
    if (typeof section.scrollIntoView === "function") {
      // Instant under reduced motion; the body's scroll-padding keeps the
      // target clear of the top fade.
      section.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
    // A viewer's disabled control cannot take focus, and a read-only field has
    // no control at all: fall back to the section itself (tabIndex -1).
    // The Readiness fact lands on the Dimensions heading, not its first control (#2617).
    if (target === "dimensions") { section.querySelector<HTMLElement>("h3")?.focus({ preventScroll: true }); return; }
    const control = section.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])");
    (control ?? section).focus({ preventScroll: true });
    };
    // A field inside a set block only exists after the block has expanded (#2570).
    if (target.startsWith("field:") && hadFieldSets) requestAnimationFrame(() => requestAnimationFrame(run));
    else run();
  }, [pendingJump, tab, hadFieldSets]);
  useEffect(() => {
    if (!showMovePopover || !focusMovePopoverNext.current) return;
    focusMovePopoverNext.current = false;
    movePopoverRef.current?.querySelector<HTMLElement>("button, [tabindex]")?.focus();
  }, [showMovePopover]);

  // #1171: the popover is anchored once, from the Move button's rect at toggle
  // time. The card sheet moves itself on resize (#1914), so dismiss rather than
  // re-measure (frontend/CLAUDE.md, anchored-popover rule). A scroll inside the
  // popover itself is not a dismissal, and neither is one that leaves the Move
  // button where it was: the button sits in the sheet header, so a body scroll
  // (including the tail of a key-fact jump's smooth scroll, which can still be
  // firing when the Column fact opens this popover) does not move the anchor.
  // Focus returns to the opener only when it was inside the popover, so a page
  // scroll never steals it.
  useEffect(() => {
    if (!showMovePopover) return;
    const dismiss = () => {
      const active = document.activeElement;
      closeMovePopover(!!active && movePopoverRef.current?.contains(active) === true);
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && movePopoverRef.current?.contains(e.target)) return;
      const was = moveAnchorRectRef.current;
      const now = moveButtonRef.current?.getBoundingClientRect();
      if (was && now && Math.abs(now.top - was.top) < 1 && Math.abs(now.left - was.left) < 1) return;
      dismiss();
    };
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [showMovePopover]);

  // #3305: empty sections collapse into the "Add to this card" row, for every role. Loading
  // (an unknown count) and a failed read are never empty: they keep their heading and state line.
  // The collapsed panels stay mounted (hidden) so their counts, uploads and commands still arrive.
  const checklistHasItems = checklist.length > 0;
  const linksHasItems = (linksCount ?? 0) > 0;
  const connectedHasItems = (connectedCount ?? 0) > 0;
  useEffect(() => { if (checklistHasItems) setEmptyShown(withShownSection(card.id, "checklist")); }, [checklistHasItems, card.id]);
  useEffect(() => { if (linksHasItems) setEmptyShown(withShownSection(card.id, "links")); }, [linksHasItems, card.id]);
  useEffect(() => { if (connectedHasItems) setEmptyShown(withShownSection(card.id, "connected")); }, [connectedHasItems, card.id]);
  const checklistCollapsed = cardSections.checklist && !pendingSections.checklist && !checklistHasItems
    && checklistError === null && !checklistLoadFailed && !showBulkAdd && !shownEmpty.has("checklist");
  const linksCollapsed = linksCount === 0 && !forcedOpenSection("links") && cardUploads.rows.length === 0 && !shownEmpty.has("links");
  // A reader's panel renders nothing while loading, so for a reader an unknown count is collapsed
  // too (no heading that appears and then goes away), unless the read failed: that is shown (#2905).
  const connectedCollapsed = canEdit
    ? connectedCount === 0 && !forcedOpenSection("connected") && !shownEmpty.has("connected")
    : !connectedHasItems && !connectedPanelError;
  const showConnectedHeading = !connectedCollapsed;
  // #2905: Retry leaves focus on a section heading. A read that comes back empty collapses that section into the
  // Add row, heading and all, so focus goes to the sheet rather than the page.
  useEffect(() => {
    if (!retriedRead.current) return;
    const active = document.activeElement;
    if (!active || active === document.body || active.closest("[hidden]")) panelRef.current?.focus({ preventScroll: true });
  }, [checklistCollapsed, linksCollapsed, connectedCollapsed]);
  // The Add row's buttons, each only for someone who could add there (the section's own rule).
  const addChecklistOn = checklistCollapsed && canComment;
  // #3305: "File or image" unmounts its own button when the first upload row opens the section;
  // focus would fall to the page, so it goes to the section's heading button instead.
  const uploadRowCount = cardUploads.rows.length;
  const prevUploadRowCount = useRef(uploadRowCount);
  useEffect(() => {
    const was = prevUploadRowCount.current;
    prevUploadRowCount.current = uploadRowCount;
    if (was === 0 && uploadRowCount > 0 && (!document.activeElement || document.activeElement === document.body)) {
      document.querySelector<HTMLElement>('[data-testid="card-section-toggle-links"]')?.focus();
    }
  }, [uploadRowCount]);
  const addLinkOn = linksCollapsed && canComment && !demoMode;
  const addFileOn = addLinkOn && !uploadsBlockedReason;
  const addRelationOn = cardSections.relations && connectedCollapsed && canEdit && !demoMode;
  const [relationAddRequest, setRelationAddRequest] = useState(0);
  const addChecklistFromRow = () => {
    flushSync(() => {
      keepSectionShown("checklist");
      setChecklistOpen(true);
      revealSection("progress");
    });
    checklistInputRef.current?.focus();
  };
  const addLinkFromRow = () => sendLinksCommand("add-link");
  // The file chooser alone: a canceled choice leaves the section collapsed; an upload's row shows it.
  const addFileFromRow = () => {
    revealSection("links");
    fileInputRef.current?.click();
  };
  const addRelationFromRow = () => {
    keepSectionShown("connected");
    revealSection("connected");
    setRelationAddRequest((n) => n + 1);
  };
  // Section chips (#2905). Counts are left out while unknown, never shown as 0.
  // A section collapsed into the Add row has no chip.
  const sectionChips: SectionChip[] = [
    { key: "about", label: "About" },
    {
      key: "progress",
      label: "Progress",
      count: cardSections.checklist && !pendingSections.checklist && checklist.length > 0 ? `${checklistDoneCount}/${checklist.length}` : undefined,
    },
    ...(linksCollapsed ? [] : [{ key: "links" as const, label: "Links and files", count: linksCount === null ? undefined : String(linksCount) }]),
    ...(cardSections.relations && showConnectedHeading
      ? [{ key: "connected" as const, label: "Connected", count: connectedCount === null ? undefined : String(connectedCount) }]
      : []),
  ];
  const showSectionChips = chipsNeeded && !keyboardUp;
  // #3536: the chip says "About" already. A collapsed About keeps its heading (the only way to
  // reopen it), and so does a failed extension read, whose Retry hands focus to that button.
  const aboutHeadingHidden = showSectionChips && isSectionOpen("about") && !aboutHeadingUsed && !extensionsFailed;
  const jumpToSection = (key: CardTabSectionKey) => {
    setActiveSection(key);
    // The scroll this starts must not hand aria-current back to the section
    // it passes on the way (or to the last one, for a section that cannot
    // reach the top), so scroll tracking pauses briefly.
    chipJumpUntil.current = Date.now() + CHIP_JUMP_SETTLE_MS;
    // A chip leads to a section's content (#3175): a collapsed one opens for
    // this card, committed before the scroll so the target has its height.
    if (!isSectionOpen(key)) flushSync(() => revealSection(key));
    const el = sectionRefs.current[key];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
  };
  // The phone bar's Add list (#2905): the add actions of the sections that read empty, the same
  // set and rules as the "Add to this card" row (#3305, which owns the row). Unknown (loading) and
  // failed reads offer nothing (`cardSectionPresence`). Checklist, Link and File or image follow
  // who can comment (the checklist input and Links and files do); Related card needs card edit
  // rights, like "+ Add relation". Demo mode offers no Link, File or image or Related card.
  const addActions = cardAddActions({
    canAdd: canComment,
    demoMode,
    uploadsOff: uploadsBlockedReason !== null,
    checklistOn: cardSections.checklist,
    relationsOn: cardSections.relations && canEdit,
    checklist: cardSectionPresence({ loading: pendingSections.checklist, failed: checklistLoadFailed, count: checklist.length }),
    links: cardSectionPresence({ failed: linksPanelError, count: linksCount }),
    connected: cardSectionPresence({ failed: connectedPanelError, count: connectedCount }),
  });
  // Each action leads to its section's own add control; nothing is added from the list itself.
  const runAddAction = (key: CardAddActionKey) => {
    if (key === "link" || key === "file") {
      sendLinksCommand(key === "link" ? "add-link" : "upload");
      return;
    }
    // Checklist and Related card reuse #3305's row handlers: they keep the emptied section shown
    // (so it does not collapse under the focus) and open its own add control.
    if (key === "checklist") addChecklistFromRow();
    else addRelationFromRow();
    jumpToSection(key === "checklist" ? "progress" : "connected");
  };
  // The phone bar's Comment (#2905): the composer on this tab, else the Comments and history tab's.
  const focusComposer = () => {
    const find = () => panelRef.current?.querySelector<HTMLElement>(
      '[data-testid^="comment-composer-"] textarea, [data-testid^="comment-composer-"] [contenteditable="true"]',
    );
    const box = find();
    if (box) {
      // #3561: in landscape the box is `sr-only` until used; show it first, so focus lands on a box that is on screen.
      if (phoneLandscape && tab === "details") {
        openedComposerByPress.current = pressOutsideComposer.current;
        flushSync(() => setComposerOpen(true));
      }
      box.focus();
      return;
    }
    selectTab("comments");
    setTimeout(() => find()?.focus(), 0);
  };
  const dimensionIds = useMemo(
    () => new Set((board.custom_field_definitions ?? []).filter((d) => d.is_dimension === true).map((d) => d.id)),
    [board.custom_field_definitions],
  );
  // The chip for the last section whose top has passed under the chip bar;
  // the last chip once the body is scrolled to the end.
  const updateActiveSection = () => {
    const scroller = bodyScrollRef.current;
    if (tab !== "details" || !scroller || Date.now() < chipJumpUntil.current) return;
    const keys = sectionChips.map((c) => c.key);
    let next: CardTabSectionKey = keys[0];
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1 && scroller.scrollTop > 0) {
      next = keys[keys.length - 1];
    } else {
      const top = scroller.getBoundingClientRect().top + SECTION_ACTIVE_OFFSET_PX;
      for (const k of keys) {
        const el = sectionRefs.current[k];
        if (el && el.getBoundingClientRect().top <= top) next = k;
      }
    }
    setActiveSection((cur) => (cur === next ? cur : next));
  };
  // Who can move this card (#3198): the Review ▾ button, plain text with the reason, or plain text.
  const moveAccess = cardMoveAccess(
    localCard, board,
    { role, currentUserId: currentUser?.id ?? null, isModerator: canModifyOthers, demoMode, maintenanceBlocked: false },
    canEdit && !!onMoveCard,
  );
  const moveRules = useMemo(() => columnRulesById(board), [board]);
  // #2905: the Weight fact and its Set weight button exist only while an enforced limit uses weight.
  const weightLimitActive = hasActiveWeightLimit(
    { enforce_wip_limits: board.enforce_wip_limits, enforce_wip_hard: board.enforce_wip_hard, enforce_weight_limits: board.enforce_weight_limits },
    board.columns,
    board.swimlanes,
  );
  const canAssignToMe = canEditContent && currentUser != null && board.members.some((m) => m.user.id === currentUser.id && isAssignableMember(m));
  const keyFacts = buildKeyFacts({
    card: localCard, board, userTimezone, userDateFormat, omitColumn: moveAccess.kind === "can" && !!column,
    emptyFor: canEditContent ? "editor" : "viewer", canAssignToMe, weightLimitActive,
  });
  const handleEmptyFactAction = (action: "assign-me" | "add-due" | "set-weight") => {
    if (action === "set-weight") {
      // The hint lives on the Card tab, so Set weight from another tab switches to it and opens (never toggles shut).
      if (tab !== "details") {
        if (!selectTab("details")) return;
        focusWeightPromptNext.current = true;
        setWeightPromptOpen(true);
        return;
      }
      focusWeightPromptNext.current = !weightPromptOpen;
      setWeightPromptOpen(!weightPromptOpen);
      return;
    }
    // The chip is replaced by the assignee fact on success, so focus follows it. A failed save keeps
    // the chip (and focus) and says so: a silent failure reads as a click that did nothing.
    if (action === "assign-me" && currentUser) {
      const failedId = localCard.id;
      setAssignMeFailedFor(null);
      save({ assignee_id: currentUser.id }).then(() => focusFact("assignee"), () => setAssignMeFailedFor(failedId));
    }
  };
  // The opened hint is brought into view and focused, so a keyboard or screen-reader user lands in it,
  // even when the Card tab body was scrolled down or Set weight was pressed from another tab.
  useEffect(() => {
    if (!weightPromptOpen || tab !== "details" || !focusWeightPromptNext.current) return;
    focusWeightPromptNext.current = false;
    const prompt = document.getElementById("card-weight-prompt");
    if (prompt && typeof prompt.scrollIntoView === "function") {
      prompt.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
    prompt?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [weightPromptOpen, tab]);
  // #2905: a set button that unmounts its own trigger hands focus to the fact that takes its place.
  const focusFact = (key: string) => {
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-fact-key="${key}"] button`)?.focus());
  };
  const weightPromptStage = column ?? null;
  // Counted as the column header and placementVerdict count it: this card included. Shown only while the
  // column's own limits are enforced; a lane-only weight limit is not this column's limit.
  const weightPromptUsage = weightPromptStage?.weight_limit != null && columnLimitModes(board).weight !== null
    ? `${board.cards.filter((c) => c.column === weightPromptStage.id && c.id !== localCard.id && !c.archived_at).reduce((n, c) => n + countedWeight(c.weight), 0)
      + (localCard.column === weightPromptStage.id && !localCard.archived_at ? countedWeight(localCard.weight) : 0)} of ${weightPromptStage.weight_limit}`
    : null;
  const anchored = placement.mode === "anchored";
  const fullscreen = placement.mode === "fullscreen";
  // The phone layout (#2905): the sheet is full-screen below 640px, with the section chip row, 48px key-fact rows and the bottom bar.
  const phoneSheet = isPhone && fullscreen;
  // The landscape phone layout (#3561): full screen too, but with the docked sheet's DOM order (title before the
  // actions) and only two fixed lines, title and tabs. `stackedHeader` is the portrait order: actions, then title.
  const phoneLandscape = isPhoneLandscape && fullscreen;
  const stackedHeader = fullscreen && !phoneLandscape;
  // On the phone sheet's Card tab the 48px key-fact rows scroll with the card (#2905): fixed in the
  // header they left the body 63px tall at 375x667.
  const keyFactsInBody = (phoneSheet || phoneLandscape) && tab === "details";
  const reviewButton = moveAccess.kind === "can" && column ? (
    <button
      ref={moveButtonRef}
      data-focus-fallback={`card-detail-move-${card.id}`}
      type="button"
      data-testid="card-move-button"
      // Pressing opens the existing Move list; the list is not a dialog of its own, so aria-haspopup stays generic.
      onClick={(e) => jumpTo("move", e.currentTarget)}
      aria-haspopup="listbox"
      aria-expanded={showMovePopover}
      aria-disabled={movesPaused || undefined}
      aria-describedby={movesPaused ? "card-detail-moves-paused" : undefined}
      aria-label={`Move card: in ${column.name}`}
      // On the phone sheet the column is the first of the 48px key-fact rows (#2905), not a chip.
      className={`${phoneSheet
        ? "flex w-full min-h-12 gap-2 px-3 text-sm"
        : "inline-flex gap-1 max-w-[14rem] min-h-11 min-w-11 sm:[@media(pointer:fine)]:min-h-6 sm:[@media(pointer:fine)]:min-w-0 px-2 text-xs phone-land:max-w-[10rem] phone-land:shrink-0"} items-center border border-line-strong rounded py-0.5 font-medium text-fg hover:bg-surface-hover aria-disabled:opacity-40 aria-disabled:cursor-not-allowed transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
    >
      <span className="truncate">{column.name}</span>
      <ChevronDownIcon className="w-3 h-3" />
    </button>
  ) : null;

  const commentCount = pendingSections.comments || commentsLoadFailed ? undefined : comments.length;
  const historyCount = historyCounts ? Object.values(historyCounts).reduce((a, b) => a + b, 0) : undefined;
  // The Comments and history tab's number (#2905): the timeline's total, with its comment count swapped
  // for the thread's live length so a comment posted here counts at once. Unknown until both are known.
  const commentsAndHistoryCount = historyCounts && commentCount !== undefined ? (historyCount ?? 0) - (historyCounts.comment ?? 0) + commentCount : undefined;
  // Previous / Next card (#2905): the same window event the command palette dispatches, so BoardView's
  // `key={card.id}` remount swaps the sheet and every per-card state starts fresh.
  const stepCard = (dir: "previous" | "next") => {
    const id = adjacentCardIds?.[dir];
    if (id == null) return;
    window.dispatchEvent(new CustomEvent("visiban:open-card", { detail: { cardId: id, via: dir } }));
  };
  // Alt+↑ / Alt+↓ anywhere in the sheet (#2893 § Keys), never while a text field, select or popover
  // has the key: Alt+↓ opens a native select, and a text field owns its arrows (#2767).
  /** An event from a dialog opened over the sheet (portaled or nested): it is that dialog's, not the sheet's. */
  const fromOtherDialog = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) return false;
    const owner = target.closest('[aria-modal="true"], [role="dialog"]');
    return !!owner && owner !== panelRef.current;
  };
  // Paste and drop (#2895): one handler for the whole sheet, routed by where focus is (cardPaste.ts).
  const pasteContext = {
    canAdd: canComment && !demoMode, demoMode, uploadsOff: currentUser?.uploads_enabled === false,
    inlineTargets: INLINE_PASTE_TARGETS,
  };
  const showLinks = () => {
    if (tab !== "details") selectTab("details");
    revealSection("links");
  };
  const sendLinksCommand = (type: LinksCommand["type"], url?: string) => {
    showLinks();
    // The add form lives in the section: an empty one must show to hold it (#3305).
    keepSectionShown("links");
    linksSeq.current += 1;
    setLinksCommand({ type, url, seq: linksSeq.current });
  };
  const pasteToastKey = `paste:${card.id}`;
  // Inline images (#3268): a paste, drop or the Image button in the description or a comment
  // uploads at once (owner ruling 2026-12-19, no confirm), and the toast's Undo deletes the row and
  // the file at once, so it stops being served. The image then leaves the draft it was put in.
  const inlineUploadsOn = pasteContext.canAdd && !pasteContext.uploadsOff;
  // Ids whose inline upload was undone: the drafts drop those images (#3268).
  const [undoneInlineIds, setRemovedInlineIds] = useState<ReadonlySet<number>>(() => new Set());
  // An upload's Undo and a "Remove file" answer both take the image out of the drafts (#3268). Only
  // ids that came through removeInlineFiles count for the second: a plain Remove on a Links and files
  // row also hides its `a<id>` key, but must not touch a draft. The id stays in the set only while
  // the removal's hidden key does, so that removal's Undo brings it back out.
  const [fileAnsweredIds, setFileAnsweredIds] = useState<ReadonlySet<number>>(() => new Set());
  const removedInlineIds = useMemo(() => {
    const out = new Set(undoneInlineIds);
    for (const id of hiddenAttachmentIds(linkRemoval.hidden)) if (fileAnsweredIds.has(id)) out.add(id);
    return out as ReadonlySet<number>;
  }, [undoneInlineIds, fileAnsweredIds, linkRemoval.hidden]);
  useEffect(() => {
    const live = new Set(hiddenAttachmentIds(linkRemoval.hidden));
    setFileAnsweredIds((prev) => (prev.size === 0 || [...prev].every((id) => live.has(id)) ? prev : new Set([...prev].filter((id) => live.has(id)))));
  }, [linkRemoval.hidden]);
  const uploadInline = (source: "description" | "comment") => async (file: File): Promise<CardAttachment | null> => {
    try {
      const att = await uploadAttachment(file, { source });
      const name = att.title || att.filename;
      // One toast per image, keyed by its id: a paste of several images keeps an Undo for each,
      // where a shared key would leave only the last one undoable.
      const undoKey = `${pasteToastKey}:inline:${att.id}`;
      toast.notify({
        key: undoKey,
        variant: "success",
        title: `Added ${name} · also in Links and files`,
        durationMs: REMOVE_UNDO_MS,
        action: { label: "Undo", undo: true, onAction: () => { void handleDeleteAttachment(att.id).then(() => setRemovedInlineIds((prev) => new Set(prev).add(att.id))).catch(() => toast.notify({ key: undoKey, variant: "danger", title: `Could not remove ${name}. Remove it from Links and files.` })); } },
        testId: "card-paste-toast",
      });
      return att;
    } catch (err) {
      toast.notify({ key: pasteToastKey, variant: "danger", title: inlineUploadErrorCopy(err, file.name), testId: "card-paste-toast" });
      return null;
    }
  };
  const uploadListed = (files: File[]) => {
    showLinks();
    cardUploads.start(files, { source: "paste" });
  };
  // Rename in an inline image's caption (#3268): the Links and files rule (a writer who owns the file,
  // or may modify others'), through the same attachment title PATCH (#2890).
  const inlineRename: InlineRename = {
    canRename: (att) => canComment && !demoMode && (canModifyOthers || (att.uploaded_by?.id != null && att.uploaded_by.id === currentUser?.id)),
    rename: async (att, title) => {
      const next = await updateCardAttachment(board.id, localCard.id, att.id, { title });
      setAttachments((prev) => prev.map((a) => (a.id === next.id ? next : a)));
    },
  };
  // "Also remove the file from Links and files?" answered Remove (#3268), once the description saved
  // without the image (#3309): the list's own undoable removal.
  const removeInlineFiles = (atts: CardAttachment[]) => {
    setFileAnsweredIds((prev) => new Set([...prev, ...atts.map((a) => a.id)]));
    linkRemoval.remove(...atts.map((att) => ({ key: `a${att.id}`, type: "attachment" as const, att })));
  };
  // The one place a draft's images are deleted: never one a saved comment or the description uses (#3700).
  const savedBodies = () => [...comments.map((c) => c.body), localCard.description ?? ""];
  const discardInline = (ids: number[]) => {
    for (const id of unusedBy(ids, ...savedBodies())) void handleDeleteAttachment(id).catch(() => {});
  };
  // The new-comment draft's own uploads (#3268), minus any whose Undo already deleted them.
  const composerImageIds = () => unusedBy(composerUploads.current, ...savedBodies()).filter((id) => !removedInlineIds.has(id));
  // Never held without a composer to ask in (#3700): a viewer's close would wait on a question nobody sees.
  const composerHeld = () => canComment && composerImageIds().length > 0 && commentBody.trim() !== "";
  composerDraftHeldRef.current = composerHeld;
  composerDraftBlocksRef.current = (proceed) => {
    if (!composerHeld()) return false;
    // The question shows in the composer: on a tab without one, go to the Card tab's.
    if (tab !== "details" && tab !== "comments") setTab("details");
    setComposerDiscard({ proceed, keep: () => {} });
    return true;
  };
  const uploadComposerImage = async (file: File): Promise<CardAttachment | null> => {
    const att = await uploadInline("comment")(file);
    if (att) composerUploads.current.push(att.id);
    return att;
  };
  // Emptying a draft that uploaded images asks too; Keep editing puts the text back.
  const changeComposer = (next: string) => {
    const previous = commentBody;
    setCommentBody(next);
    if (next.trim() === "" && previous.trim() !== "" && composerImageIds().length) {
      setComposerDiscard({ proceed: () => {}, keep: () => setCommentBody(previous) });
    }
  };
  const discardComposerDraft = () => {
    const ask = composerDiscard;
    discardInline(composerImageIds());
    composerUploads.current = [];
    setComposerDiscard(null);
    setCommentBody("");
    // Written now: a close right after unmounts the sheet before the effect would store it.
    writeCommentDraft(commentKey, "");
    ask?.proceed();
  };
  // #3700: unsent text left behind by a role drop.
  const keptComposer = !canComment && commentBody.trim() !== "" ? (
    <KeptCommentText
      text={commentBody}
      kind="comment"
      onDiscard={() => {
        // The block unmounts with the button that holds focus: the open tab takes it, never <body>.
        tabRefs.current[tab]?.focus();
        composerUploads.current = [];
        setComposerDiscard(null);
        setCommentBody("");
        writeCommentDraft(commentKey, "");
      }}
    />
  ) : null;
  const keepComposerDraft = () => {
    composerDiscard?.keep();
    setComposerDiscard(null);
  };
  // Landscape phone (#3561): the Card tab's composer takes no height until it is used. It stays mounted (`sr-only`),
  // so R and Tab reach it and focus reveals it; a draft, an error, an upload or an open question keeps it on screen.
  const composerShown = !phoneLandscape || composerOpen || commentBody.trim() !== "" || !!commentError || !!composerDiscard || composerUploading;
  // Hiding the box makes the body taller and can shift it under the finger, so an outside press hides it only once the
  // press is over: after its click, or when it turns into a swipe. Hiding on the press sent the tap to another control.
  useEffect(() => {
    if (!phoneLandscape || !composerOpen) return;
    const box = () => tabComposerRef.current;
    const onDown = (e: PointerEvent) => { pressOutsideComposer.current = e.target instanceof Node && !box()?.contains(e.target); };
    const onEnd = () => {
      if (!pressOutsideComposer.current) return;
      // Next task, so the pressed control's own click handler runs first.
      setTimeout(() => {
        pressOutsideComposer.current = false;
        const active = document.activeElement;
        // The press opened the box itself (the Comment button).
        if (openedComposerByPress.current) { openedComposerByPress.current = false; return; }
        const focused = active instanceof HTMLElement && box()?.contains(active);
        // Still typing: closing now would hide the focused box the moment its text is deleted to start again.
        if (focused && commentBody.trim() !== "") return;
        setComposerOpen(false);
        // A swipe or a tap on plain text moves no focus: without this the keyboard would type into a hidden box.
        if (focused) active.blur();
      }, 0);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("click", onEnd, true);
    window.addEventListener("pointercancel", onEnd, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("click", onEnd, true);
      window.removeEventListener("pointercancel", onEnd, true);
    };
  }, [phoneLandscape, composerOpen, commentBody]);
  const composerDiscardProps = composerDiscard
    ? { discardImageCount: composerImageIds().length, onDiscardDraft: discardComposerDraft, onKeepEditing: keepComposerDraft }
    : {};
  // `source` records a paste on the stored file (#2890); a drop is an ordinary upload.
  const runPasteAction = (action: PasteAction, e: { preventDefault: () => void }, source?: "paste") => {
    if (action.type === "default") return;
    e.preventDefault();
    if (action.type === "notice") {
      toast.notify({ key: pasteToastKey, variant: action.variant, title: action.message, testId: "card-paste-toast" });
    } else if (action.type === "upload") {
      showLinks();
      cardUploads.start(action.files, { nameStep: action.nameStep, source });
    } else if (action.type === "offer") {
      const files = action.files;
      toast.notify({
        key: pasteToastKey,
        variant: "info",
        title: `Images can't go in ${action.field}. Add to Links and files?`,
        action: { label: "Add", onAction: () => { toast.dismiss(pasteToastKey); showLinks(); cardUploads.start(files, { source }); } },
        testId: "card-paste-toast",
      });
    } else if (action.type === "add-link") {
      sendLinksCommand("add-link", action.url);
    }
  };
  const handleSheetPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || fromOtherDialog(e.target)) return;
    const target = pasteTarget(e.target);
    runPasteAction(routePaste(readTransfer(e.clipboardData), target, pasteContext, fieldName(e.target)), e, "paste");
  };
  const canDropFiles = pasteContext.canAdd && !pasteContext.uploadsOff;
  const handleSheetDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(e.dataTransfer) || fromOtherDialog(e.target)) return;
    e.preventDefault();
    dragDepth.current += 1;
    // No overlay where a drop adds nothing (demo, view only, uploads off): the drop explains why.
    if (canDropFiles) setDropCount(dragFileCount(e.dataTransfer));
  };
  const handleSheetDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(e.dataTransfer)) return;
    // Always accept, so a refused drop still reaches the handler and says why instead of opening the file.
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };
  const handleSheetDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(e.dataTransfer)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDropCount(null);
  };
  const handleSheetDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(e.dataTransfer)) return;
    // A rich editor took the drop itself (#3268): images inline, other files listed.
    const handledInline = e.defaultPrevented;
    e.preventDefault();
    e.stopPropagation();
    dragDepth.current = 0;
    setDropCount(null);
    if (handledInline || fromOtherDialog(e.target)) return;
    runPasteAction(routeDrop(Array.from(e.dataTransfer.files ?? []), pasteContext), e);
  };
  const dropCopy = dropCount === 1
    ? "Drop 1 file to add it to Links and files"
    : `Drop ${dropCount ? `${dropCount} ` : ""}files to add them to Links and files`;
  // The description editor and a comment editor take a dropped image inline (#3268).
  const dropSubCopy = "Drop on the description or a comment to put an image there instead";

  const handleSheetKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Alt+L add link, Alt+U upload (#2895): only while no text field has focus.
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === "KeyL" || e.code === "KeyU")) {
      if (e.defaultPrevented || shouldIgnoreShortcut(e.target) || fromOtherDialog(e.target) || !pasteContext.canAdd) return;
      e.preventDefault();
      sendLinksCommand(e.code === "KeyL" ? "add-link" : "upload");
      return;
    }
    // R and V (#3198), plain letters only: R focuses the Card tab's composer, V opens the Move list.
    // Never while a text field, select or popover has the key, nor from a dialog opened over the sheet.
    if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !singleKeyShortcutBlocked(e) && !isImeComposing(e) && !e.defaultPrevented && !shouldIgnoreShortcut(e.target)) {
      const key = e.key.toLowerCase();
      const inOwnPanel = !(e.target instanceof HTMLElement) || (() => {
        const owner = e.target.closest('[aria-modal="true"], [role="dialog"]');
        return (!owner || owner === panelRef.current) && !e.target.closest('[data-shortcut-scope="popover"], [role="listbox"], [role="menu"], [role="combobox"], [data-move-popover]');
      })();
      if (key === "r" && inOwnPanel && tab === "details" && canComment) {
        // The rich composer is a contenteditable (#3268); a textarea stands in for it in unit tests.
        const box = panelRef.current?.querySelector<HTMLElement>(
          '[data-testid="comment-composer-pinned"] [contenteditable="true"], [data-testid="comment-composer-pinned"] textarea',
        );
        if (box) {
          e.preventDefault();
          box.focus();
          return;
        }
      }
      if (key === "v" && inOwnPanel && moveAccess.kind === "can" && !showMovePopover && !movesPaused) {
        e.preventDefault();
        focusMovePopoverNext.current = true;
        toggleMovePopover();
        return;
      }
    }
    if (!adjacentCardIds || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    if (e.defaultPrevented || shouldIgnoreShortcut(e.target)) return;
    // A dialog opened from the sheet (Delete confirmation, bulk add) is portaled or nested but its
    // events still bubble here through React: only the sheet's own panel may step.
    if (e.target instanceof HTMLElement) {
      const owner = e.target.closest('[aria-modal="true"], [role="dialog"]');
      if (owner && owner !== panelRef.current) return;
    }
    // A listbox, menu or combobox owns its arrows (Alt+↓ opens a combobox), even one portaled without the popover scope.
    if (e.target instanceof HTMLElement && e.target.closest('[data-shortcut-scope="popover"], [role="listbox"], [role="menu"], [role="combobox"], [role="option"], [role="menuitem"], [role="grid"]')) return;
    e.preventDefault();
    stepCard(e.key === "ArrowUp" ? "previous" : "next");
  };
  const lastHistoryEntry = historyPage?.results[0] ?? null;
  // The timeline leaves comments to the thread (#2905), so when the newest activity is a comment the
  // line's jump focuses that comment in the thread; otherwise the newest entry the timeline shows.
  const [focusNewestComment, setFocusNewestComment] = useState(false);
  const goToLatestHistory = () => {
    if (!lastHistoryEntry || !selectTab("comments")) return;
    const type = historyToggleOf(lastHistoryEntry);
    showHistoryType(type);
    if (type === "comment") setFocusNewestComment(true);
    else setFocusFirstHistoryEntry(true);
  };
  useEffect(() => {
    if (!focusNewestComment || tab !== "comments" || pendingSections.comments) return;
    const newest = comments.reduce<CardComment | null>((a, c) => (!a || c.created_at > a.created_at ? c : a), null);
    const el = newest ? panelRef.current?.querySelector<HTMLElement>(`[data-comment-id="${newest.id}"]`) : null;
    // No comment to land on (the read failed, or the newest activity deleted the only one): the tab keeps focus.
    (el ?? tabRefs.current.comments)?.focus();
    setFocusNewestComment(false);
  }, [focusNewestComment, tab, comments, pendingSections.comments]);
  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const i = visibleTabs.indexOf(tab);
    const last = visibleTabs.length - 1;
    const next =
      e.key === "ArrowRight" ? visibleTabs[i === last ? 0 : i + 1]
      : e.key === "ArrowLeft" ? visibleTabs[i === 0 ? last : i - 1]
      : e.key === "Home" ? visibleTabs[0]
      : e.key === "End" ? visibleTabs[last]
      : null;
    if (!next) return;
    e.preventDefault();
    if (selectTab(next)) tabRefs.current[next]?.focus();
  };
  // Geometry per mode (#1914). Anchored: 540px beside the column, below the
  // board toolbar, rounded and elevated. Docked: full height at the right
  // edge, square with a left border. Full-screen: the whole viewport.
  const panelModeClass = anchored
    ? "rounded-lg border border-primary-emphasis shadow-2xl"
    : fullscreen
      // In landscape the sheet is fixed, so #root's side insets do not reach it: it pads both (#3254, #3561).
      ? `inset-0 ${phoneLandscape ? "pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]" : ""}`
      : "top-0 bottom-0 right-0 w-[540px] pr-[env(safe-area-inset-right)] border-l border-line shadow-2xl";
  const panelStyle: React.CSSProperties | undefined = anchored
    ? { left: placement.left ?? undefined, top: placement.top, bottom: placement.bottom, width: 540 }
    : undefined;
  const notch = anchored ? placement.notch : null;

  // Title and breadcrumb block (#2410). Declared once and placed by `stackedHeader`: after Close on a portrait phone, so the
  // tab order matches the paint order, and before Block… on larger screens, where the title is painted first.
  const inRouter = useInRouterContext();
  const backParent = backToParentId != null && card.parent && !card.parent.hidden && card.parent.id === backToParentId ? card.parent : null;
  // #3213: the header's controls sit in one `shrink-0` cluster (below) that never wraps, so the title block takes
  // whatever width is left and wraps its own lines instead. No width here depends on font metrics: an earlier
  // 6rem back link plus a 9.5rem title floor fitted the row by a few pixels on macOS and pushed Close to a second
  // row with CI's wider Linux fonts.
  // Opened from a parent's Children tab (#2209 Back link): "‹ <parent>" in place of "‹ Board". Full-screen it leads the
  // first row and may shrink (`min-w-0`, its title wraps) so Block… and Close never leave that row; on the sheet it
  // is its own line above the title, as wide as the title column, so a long parent title wraps there (#3213).
  // #3219: two lines at rest, all of it while the link has keyboard focus (the #2646 focus reveal). The clip is never
  // title-only: the Parent row on the Card tab shows the same title in full, on touch too.
  const backLink = backParent && (
    <BackLink
      inRouter={inRouter}
      to={`/boards/${backParent.board_id}?card=${backParent.id}&tab=children&focus_child=${card.id}${backScroll ? `&restore_scroll=${backScroll}` : ""}`}
      aria-label={`Back to ${backParent.title}`}
      data-testid="back-to-parent"
      // #3128: a changed description holds the link; Discard follows it.
      onClick={(e: React.MouseEvent<HTMLAnchorElement>) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return; const link = e.currentTarget; if (descriptionDraftBlocks(() => link.click())) e.preventDefault(); }}
      className={`${stackedHeader ? "min-h-11 -my-2 -ml-2 py-1 max-w-[14rem] min-w-0" : "min-h-6 py-1 -ml-1 [@media(pointer:coarse)]:min-h-11 self-start max-w-full phone-land:max-w-[9rem] phone-land:self-center"} px-2 flex items-center gap-1 group/back rounded text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
    >
      <span aria-hidden="true">‹</span><span className={`min-w-[8ch] break-words ${phoneLandscape ? "line-clamp-1" : "line-clamp-2"} group-focus-visible/back:line-clamp-none`}>{backParent.title}</span>
    </BackLink>
  );
  // The title block in parts (#3561): portrait and larger screens stack them all in the header; a phone in landscape
  // keeps only the title there and moves the rest into the scrolling body and the notice strip.
  const titleField = (
    <>
        <input
          id="card-detail-title"
          aria-label="Card title"
          ref={titleInputRef}
          value={localCard.title}
          readOnly={!canEditContent}
          aria-describedby={readOnlyDescribedBy}
          onChange={(e) => setLocalCard((c) => ({ ...c, title: e.target.value }))}
          onKeyDown={handleTitleKeyDown}
          onFocus={() => { titleFocused.current = true; }}
          onBlur={(e) => { titleFocused.current = false; void handleTitleBlur(e); }}
          className="max-sm:min-h-11 phone-land:min-h-11 phone-land:text-ellipsis text-base font-semibold text-fg w-full outline-none rounded px-1 -ml-1 border border-transparent focus:border-primary-soft focus:bg-primary-emphasis/20 read-only:focus:bg-transparent bg-transparent transition"
        />
        <p role="status" className="px-1 text-xs text-warning-on-tint break-words">
          {titleChangedElsewhere ? `Changed elsewhere to "${card.title}". Saving replaces it.` : ""}
        </p>
        {titleChangedElsewhere && (
          <button
            type="button"
            data-title-theirs=""
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { flushSync(() => setLocalCard((c) => ({ ...c, title: titleBaselineRef.current }))); titleInputRef.current?.focus(); }}
            onBlur={handleTitleBlur}
            className={buttonClasses("quiet")}
          >
            Use theirs
          </button>
        )}
    </>
  );
  const breadcrumb = (
    <>
        {/* Breadcrumb row — swimlane and column names close the panel so the user
            lands back on the board at that location. The move icon sits immediately
            after the column name so it reads as part of the same affordance. */}
        <div className={`flex flex-wrap items-center gap-x-0.5 mt-1 px-1 min-w-0 ${stackedHeader ? "max-sm:mt-0" : ""} phone-land:mt-0`}>
          {/* The separator shares a wrapper with the lane name so a wrapped row never starts with a lone ›. */}
          <span className="inline-flex items-center max-w-full">
          <button
            onClick={requestClose}
            className="max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 text-xs text-fg-muted hover:text-fg-secondary transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded min-w-[8ch] max-w-[10rem] text-left break-words"
            title={swimlane?.name}
          >
            {swimlane?.name}
          </button>
          <span className="text-xs text-fg-faint mx-1 shrink-0" aria-hidden="true">›</span>
          </span>
          <button
            onClick={requestClose}
            className="max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 max-w-full flex items-center text-left text-xs text-fg-muted hover:text-fg-secondary transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
            title={columnSubName ? `${column?.name} · ${columnSubName}` : column?.name}
          >
            <span className="min-w-[8ch] max-w-[10rem] break-words">{column?.name}</span>
            {/* #3082: the sub-column of a split stage, wrapped on its own so a long stage name never hides it. */}
            {columnSubName && <span className="min-w-[8ch] max-w-[8rem] break-words whitespace-pre-wrap">{` · ${columnSubName}`}</span>}
          </button>
        </div>
    </>
  );
  const placeLines = (
    <>
        {/* #2571: why the card is flagged, under the column name (no request: the board payload). */}
        {entryDetailLine && <p className="mt-0.5 px-1 text-xs text-warning-on-tint" data-testid="card-entry-status">{entryDetailLine}</p>}
        {/* Parent chip (#2455): on a card that has children, named by the board's
            parent_name_singular. The count is the live rollup's total (#2210), never
            a second field; it also counts children on boards the viewer cannot open.
            The chip opens the Children tab; 44px on a phone. */}
        {canHaveChildren && card.children_rollup && card.children_rollup.total > 0 && (
          <button
            type="button"
            data-testid="card-detail-parent-chip"
            onClick={() => selectTab("children")}
            className="mt-1.5 ml-1 inline-flex max-w-full items-center text-left gap-1.5 rounded border border-line-strong px-2 py-0.5 text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover transition max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            <span className="font-semibold text-fg min-w-[8ch] break-words">{parentSingular(board.parent_name_singular)}</span>
            <span aria-hidden="true">·</span>
            <span className="sr-only">, </span>
            <span className="shrink-0 tabular-nums">{card.children_rollup.total} {card.children_rollup.total === 1 ? "child" : "children"}</span>
          </button>
        )}
    </>
  );
  const moveNotices = (
    <>
        {/* Mounted only while moves are paused; it is the Move button's aria-describedby text, not a live region (the move-notice below is the live one, #1773). */}
        {canEdit && onMoveCard && movesPaused && (
          <p id="card-detail-moves-paused" className="text-xs text-fg-secondary mt-1 px-1">Moves are paused while the board is offline.</p>
        )}
        <div role="status" aria-live="polite" aria-atomic="true" data-testid="move-notice">
          {moveNotice && <p className="text-xs text-warning mt-1 px-1">{moveNotice}</p>}
        </div>
    </>
  );
  const reorderButtons = (
    <>
        {/* Phone (#2359): the summary's reorder, one step earlier or later in the cell, since there is no drag. */}
        {canEdit && onMoveCard && cellOrder !== undefined && cellOrder.count > 1 && (
          <div className="mt-2 flex gap-2 px-1" data-testid="card-detail-reorder">
            <button type="button" aria-disabled={movesPaused || reordering || cellOrder.earlier === null || undefined} aria-describedby={movesPaused ? "card-detail-moves-paused" : undefined} onClick={movesPaused ? undefined : () => void reorder(-1)} className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent focus:outline-none focus:ring-2 focus:ring-primary-emphasis border border-line-strong text-fg hover:bg-surface-hover rounded px-4 py-2 text-sm min-h-11">Move earlier</button>
            <button type="button" aria-disabled={movesPaused || reordering || cellOrder.later === null || undefined} aria-describedby={movesPaused ? "card-detail-moves-paused" : undefined} onClick={movesPaused ? undefined : () => void reorder(1)} className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent focus:outline-none focus:ring-2 focus:ring-primary-emphasis border border-line-strong text-fg hover:bg-surface-hover rounded px-4 py-2 text-sm min-h-11">Move later</button>
          </div>
        )}
    </>
  );
  const reorderFailure = <p role="alert" className={reorderError ? "mt-2 text-sm text-danger px-1" : "sr-only"}>{reorderError}</p>;
  const titleBlock = (
    <div className={`flex-1 min-w-0 ${stackedHeader ? "basis-full" : ""}`} data-testid="card-detail-title-block">
      {titleField}
      {!phoneLandscape && (
        <>
          {breadcrumb}
          {placeLines}
          {moveNotices}
          {reorderButtons}
          {reorderFailure}
        </>
      )}
    </div>
  );
  // Rotating a phone moves the title input to the other side of the actions, which remounts it: put focus back, or its
  // save on blur would never run (#3561). Everything else keeps its place in the tree.
  const lastStackedHeader = useRef(stackedHeader);
  useLayoutEffect(() => {
    if (lastStackedHeader.current === stackedHeader) return;
    lastStackedHeader.current = stackedHeader;
    if (titleFocused.current) titleInputRef.current?.focus({ preventScroll: true });
    // The composer's open state is only kept up to date in landscape: a box in use keeps its place on screen.
    if (!stackedHeader) setComposerOpen(!!tabComposerRef.current?.contains(document.activeElement));
  }, [stackedHeader]);

  // In the scroll body the rows cost no fixed height, and removing them above a focused field would make it jump.
  const keyFactsRow = (keyFactsInBody || !keyboardUp) && <CardKeyFacts leading={phoneLandscape ? null : reviewButton} facts={keyFacts} maxLines={windowHeight < 720 && !fullscreen ? 1 : 2} rows={phoneSheet && keyFactsInBody} onJump={jumpTo} onEmptyAction={handleEmptyFactAction} weightPromptOpen={weightPromptOpen} inertTargets={[...(moveAccess.kind === "can" && !movesPaused ? [] : ["move" as const]), ...(cardSections.due_date ? [] : ["due" as const]), ...(cardSections.relations ? [] : ["relations" as const])]} />;

  const moveRefusedLine = moveAccess.kind === "refused" && <p data-testid="card-move-refused" className={`${phoneLandscape ? "px-1" : "px-5 pt-2"} text-xs text-fg-secondary`}>{moveAccess.sentence}</p>;

  // #3530: on the phone sheet's Card and Children tabs (the ones with the phone bar) the footer ends the scrolling
  // body instead of pinning one more row under the bar, which left the Card tab's body under half the sheet. Comments
  // and history has no bar and its composer sticks to the body's foot, so its footer stays pinned.
  // In landscape nothing pins at the sheet's foot, so it ends the body on every tab (#3561).
  const footerInBody = phoneLandscape || (phoneSheet && tab !== "comments");
  // #3539: a pinned footer is the sheet's last row, so on a phone it pads the home indicator (keeping its 12px floor).
  const footerFrame = footerInBody ? "-mx-5 mt-6 px-5 pt-3 border-t border-line" : "px-5 py-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-line";
  const sheetFooter = demoMode ? (
    // Shared demo (frame 7): no destructive or removing action here.
    <div className={footerFrame}>
      <p className="text-xs text-fg-muted" data-testid="card-demo-footer">{DEMO_CARD_FOOTER_NOTE}</p>
    </div>
  ) : (canArchive || canDelete) && (
    <div className={`${footerFrame} flex items-center justify-between`} data-testid="card-sheet-footer">
      {canArchive ? (
        <button
          onClick={handleArchive}
          aria-disabled={loading || undefined}
          title={loading ? "Available once the card has loaded" : undefined}
          className={`max-sm:min-h-11 phone-land:min-h-11 text-xs text-fg-muted transition focus:outline-none focus:ring-2 focus:ring-warning rounded ${loading ? "opacity-40 cursor-not-allowed" : "hover:text-warning"}`}
        >
          Archive card
        </button>
      ) : <span />}
      {canDelete && (
        <button
          onClick={handleDelete}
          className="max-sm:min-h-11 phone-land:min-h-11 text-xs text-fg-muted hover:text-danger transition focus:outline-none focus:ring-2 focus:ring-danger-emphasis rounded"
        >
          Delete card
        </button>
      )}
    </div>
  );
  // With a footer pinned under the body, nothing above it may pad the home indicator a second time (#3539).
  const footerPinned = !footerInBody && !!sheetFooter;

  return (
    <InlineRenameContext.Provider value={inlineRename}>
    {/* `contents`: no box of its own, so each layer below positions itself;
        the wrapper only marks pointer events from this React tree as inside. */}
    <div className="contents" onPointerDownCapture={markPointerInside} onKeyDownCapture={markCardSheetKey} onKeyDown={handleSheetKeyDown} data-shortcut-scope="card-sheet"
      onPaste={handleSheetPaste} onDragEnter={handleSheetDragEnter} onDragOver={handleSheetDragOver} onDragLeave={handleSheetDragLeave} onDrop={handleSheetDrop}>
      {/* Docked only: a light dimming layer that is visual, not a click
          target, so the cards behind stay clickable to swap (#1914). Anchored
          and full-screen sheets have none. */}
      {placement.mode === "docked" && (
        <div className="fixed inset-0 z-50 bg-backdrop/20 pointer-events-none" aria-hidden="true" data-testid="card-detail-backdrop" />
      )}

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        // Named from the card title directly: the title input carries aria-label="Card title" (#2468), and
        // aria-labelledby on an input resolves to that label, not the card's text.
        aria-label={localCard.title.trim() || 'Card'}
        data-testid="card-detail-dialog"
        tabIndex={-1}
        data-sheet-mode={placement.mode}
        data-sheet-side={anchored ? placement.side ?? undefined : undefined}
        style={panelStyle}
        className={`fixed z-50 bg-surface outline-none ${panelModeClass}`}
      >
        {/* Drop overlay (#2895). The sub-line about dropping on the description or a comment, the
            inline drop targets, came with #3268. */}
        {dropCount !== null && (
          <div aria-hidden="true" data-testid="card-drop-overlay"
            className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-primary bg-primary/10 px-6 text-center">
            <svg viewBox="0 0 24 24" className="h-8 w-8 text-primary" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
            </svg>
            <p className="text-sm font-medium text-fg">{dropCopy}</p>
            {/* Only when a drop there would put the image inline (#3268 ux-review). */}
            {inlineUploadsOn && <p className="text-xs text-fg-muted" data-testid="card-drop-overlay-sub">{dropSubCopy}</p>}
          </div>
        )}
        {/* Notch (#1946): a speech-bubble tail on the sheet's outer edge. A
            child of the root, which is overflow-visible so the tail can sit
            outside it; the clip moves to the wrapper below. Tracking: an
            isosceles triangle. Clamped: a right-triangle wedge whose apex
            points toward the card, so shape alone shows direction.
            Decorative: the card's 2px border and aria-current carry the link. */}
        {notch && (
          <svg
            aria-hidden="true"
            focusable="false"
            width={7}
            height={24}
            viewBox="0 0 7 24"
            data-testid="card-sheet-notch"
            data-clamped={notch.clamped ? "true" : "false"}
            data-direction={notch.clamped ? notch.direction : undefined}
            className={`pointer-events-none absolute z-20 fill-primary-emphasis ${
              placement.side === "right" ? "-left-[7px]" : "-right-[7px] -scale-x-100"
            }`}
            style={{ top: notch.y - 13 }}
          >
            <path d={notch.clamped ? (notch.direction === "up" ? "M7 6H1L7 18Z" : "M7 6L1 18H7Z") : "M7 6L1 12L7 18Z"} />
          </svg>
        )}
        {/* Clip wrapper: rounds the content to the border's inner radius when
            anchored only (a docked or full-screen panel is flush and square). */}
        <div className={`flex h-full flex-col overflow-hidden ${anchored ? "rounded-[7px]" : ""}`}>
        {/* Header */}
        {/* Phone (#2401): the header wraps. Back to board, Block… and Close share the first line, and
            the title and breadcrumb take the full second line, so a long lane or column name wraps
            with room beside Move instead of fighting three 44px controls. #2410: the title block is
            rendered after Close on a portrait phone (`stackedHeader`) and before Block… elsewhere, so the DOM and tab
            order equal the paint order in both layouts, with no `order-*` class (WCAG 2.4.3). */}
        {/* #3530: below 640px the header's padding and row gap tighten (16px to 8px, 12px to 8px); every control
            keeps its 44px box, and the -my-2 hit areas (Back, Close, Block…) reach 8px past a 28px row, so the 8px row gap
            keeps the title input from painting over them. */}
        <div className={`flex ${stackedHeader ? "items-center" : "items-start"} gap-3 px-5 py-4 border-b border-line max-sm:flex-wrap max-sm:items-center phone-land:items-center phone-land:pr-3 phone-land:pb-0.5 phone-land:pt-[max(0.125rem,env(safe-area-inset-top))] ${stackedHeader ? "flex-wrap pt-[max(1rem,env(safe-area-inset-top))] max-sm:gap-y-2 max-sm:pb-0.5 max-sm:pt-[max(0.5rem,env(safe-area-inset-top))]" : ""}`}>
          {/* #3213: the first row never wraps. On a phone the header wraps only to put the title block on its own line:
              a wrapping row breaks lines by each item's unshrunk width, so the back link and the controls share this
              non-wrapping row, where the link shrinks and wraps its own text instead of pushing Close down. */}
          <div className={`flex min-w-0 flex-1 basis-full gap-3 ${stackedHeader ? "items-center" : "items-start phone-land:items-center"}`}>
          {stackedHeader && backLink}
          {stackedHeader && !backParent && (
            // Full-screen (<= 640px, frame 4): a 44px "Board" back control.
            // It closes the sheet like Close and Escape do.
            <button
              type="button"
              onClick={requestClose}
              // Distinct from the toolbar's "Board" view tab; still contains the visible text (label-in-name).
              aria-label="Back to board"
              className="h-11 -my-2 -ml-2 px-2 flex items-center gap-1 rounded text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              <span aria-hidden="true">‹</span> Board
            </button>
          )}
          {!stackedHeader && (
            // The title column takes the width the controls leave and wraps its own lines (#3213).
            <div className="flex-1 min-w-0 flex flex-col gap-0.5 phone-land:flex-row phone-land:items-center phone-land:gap-1" data-testid="card-detail-heading">
              {backLink}
              {titleBlock}
            </div>
          )}
          {/* #3213: Block…, Previous/Next, Dock and Close form one cluster that never wraps or shrinks, pinned to the
              row's right edge, so they stay on the first row whatever the fonts, the back link or the title. */}
          <div className="ml-auto flex shrink-0 self-start phone-land:self-center items-center gap-3 [@media(pointer:coarse)]:gap-0.5" data-testid="card-detail-header-actions">
          {canBlock && !manuallyBlocked && (
            <button
              ref={(el) => { blockTriggerRef("block")(el); blockButtonRef.current = el; }}
              type="button"
              onClick={() => { setTab("details"); setBlockFormMode((m) => (m === "block" ? null : "block")); }}
              aria-expanded={blockFormMode === "block"}
              className={`max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-3 py-1.5 -my-1 [@media(pointer:coarse)]:-my-2 text-sm rounded text-fg-secondary hover:text-fg hover:bg-surface-hover transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
            >
              Block…
            </button>
          )}
          {!stackedHeader && adjacentCardIds && (
            // Previous / Next (#2905), before Dock and Close. At either end the button stays in the tab
            // order, aria-disabled with the reason in its name, so the row does not shift under the pointer.
            <>
              <button
                type="button"
                data-testid="card-sheet-previous"
                aria-keyshortcuts={formatAriaKeyshortcuts({ alt: true, key: "ArrowUp" })}
                aria-disabled={adjacentCardIds.previous == null || undefined}
                aria-label={adjacentCardIds.previous == null ? "Previous card, this is the first card" : "Previous card"}
                title={`Previous card (${formatShortcut({ alt: true, key: "↑" })})${adjacentCardIds.previous == null ? ", this is the first card" : ""}`}
                onClick={() => stepCard("previous")}
                className="w-7 h-7 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:-my-2 flex items-center justify-center rounded text-fg-tertiary hover:text-fg hover:bg-surface-hover aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-tertiary transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                  <path fillRule="evenodd" d="M14.77 12.79a.75.75 0 01-1.06-.02L10 8.832 6.29 12.77a.75.75 0 11-1.08-1.04l4.25-4.5a.75.75 0 011.08 0l4.25 4.5a.75.75 0 01-.02 1.06z" clipRule="evenodd" />
                </svg>
              </button>
              <button
                type="button"
                data-testid="card-sheet-next"
                aria-keyshortcuts={formatAriaKeyshortcuts({ alt: true, key: "ArrowDown" })}
                aria-disabled={adjacentCardIds.next == null || undefined}
                aria-label={adjacentCardIds.next == null ? "Next card, this is the last card" : "Next card"}
                title={`Next card (${formatShortcut({ alt: true, key: "↓" })})${adjacentCardIds.next == null ? ", this is the last card" : ""}`}
                onClick={() => stepCard("next")}
                className="w-7 h-7 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:-my-2 flex items-center justify-center rounded text-fg-tertiary hover:text-fg hover:bg-surface-hover aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-tertiary transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                  <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
                </svg>
              </button>
            </>
          )}
          {!fullscreen && (
            // Dock toggle (#1915): DOM order equals visual order (Dock, then Close) and focus
            // opens on Close, so Shift+Tab reaches it. The pressed state is not tint alone:
            // ActiveUnderline (#2188) plus the icon swap and border as reinforcement.
            <CardSheetDockToggle docked={dockedPref} onToggle={setDockedPref} />
          )}
          <button type="button"
            ref={closeButtonRef}
            onClick={requestClose}
            className={`${stackedHeader ? "w-11 h-11 -my-2 -mr-2" : "w-7 h-7 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:-my-2"} flex items-center justify-center rounded text-fg-tertiary hover:text-fg hover:bg-surface-hover transition text-lg leading-none shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
            title="Close"
            aria-label="Close"
          >×</button>
          </div>
          </div>
          {stackedHeader && titleBlock}
        </div>

        {/* Key facts (#1916): row 3 of the header, so it stays put while the body
            scrolls. Read-only viewers keep it: navigation is reading. The Column
            fact has nothing to open for someone who cannot move the card. */}
        {!phoneLandscape && moveRefusedLine}
        {!keyFactsInBody && !phoneLandscape && keyFactsRow}
        {/* #3561: the header's live notices, between the two fixed lines. No height while empty; always mounted there. */}
        {phoneLandscape && <div className="px-4" data-testid="card-landscape-notices">{moveNotices}{reorderFailure}</div>}
        <p role="alert" data-testid={(!keyboardUp && assignMeFailedFor === localCard.id && localCard.assignee == null) ? "card-assign-me-error" : undefined} className={(!keyboardUp && assignMeFailedFor === localCard.id && localCard.assignee == null) ? "px-5 pt-1 text-xs text-danger" : "sr-only"}>{(!keyboardUp && assignMeFailedFor === localCard.id && localCard.assignee == null) ? <>Couldn't assign you.</> : null}</p>
        {/* #3364: in the header, so it shows wherever the failed field is scrolled to. */}
        {/* The key is inside the slot: a repeat of the same message is a new node in an alert that was already there. */}
        <p role="alert" data-testid={headerErrors.length ? "card-field-save-error" : undefined} className={headerErrors.length ? "px-5 pt-1 text-xs text-danger break-words" : "sr-only"}>{headerErrors.map((message, i) => <span key={`${i}:${fieldSaveFailures}`} className="block">{message}</span>)}</p>

        {/* Tabs (#967): full tablist pattern with roving tabIndex. A count
            is part of the tab's name ("Comments, 4") and is left out while
            unknown, never shown as 0. */}
        {/* #3561: the wrapper is always there (`contents` when it does nothing), so rotating remounts nothing. In
            landscape it is the second and last fixed line: the tabs scroll sideways, Move and Comment never shrink. */}
        <div className={phoneLandscape ? "flex items-center gap-1.5 border-b border-line pr-3" : "contents"} data-testid="card-tab-line">
        <div role="tablist" aria-label="Card sections" data-testid="card-tablist" className={phoneLandscape ? "flex flex-1 min-w-0 overflow-x-auto text-sm" : phoneSheet ? "flex gap-1.5 overflow-x-auto border-b border-line px-3 py-0.5 text-sm" : "flex border-b border-line text-sm"}>
          {visibleTabs.map((t) => {
            const count = t === "comments" ? commentsAndHistoryCount : t === "children" ? childrenCount(childrenState.data) : undefined;
            return (
              <button
                key={t}
                ref={(el) => { tabRefs.current[t] = el; }}
                type="button"
                role="tab"
                id={`card-tab-${t}-${card.id}`}
                aria-selected={tab === t}
                // "Comments and history, 4": an explicit name, because a visually hidden
                // comma span gets padded with spaces by name computation.
                aria-label={count !== undefined ? `${TAB_LABELS[t]}, ${count}` : undefined}
                aria-controls={`card-tabpanel-${card.id}`}
                tabIndex={tab === t ? 0 : -1}
                onClick={() => selectTab(t)}
                onKeyDown={handleTabKeyDown}
                className={phoneSheet
                  // #2905 phone: an always-visible chip row (it scrolls sideways when the labels do not fit); the active chip is filled.
                  ? `shrink-0 min-h-11 px-2 whitespace-nowrap rounded-full border font-medium transition focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis ${tab === t ? "border-info bg-info/10 text-info-on-tint" : "border-line text-fg-muted hover:text-fg-secondary"}`
                  : `${phoneLandscape ? "px-3 min-h-11 shrink-0" : `${fullscreen ? "px-3" : "px-5"} py-2.5 max-sm:min-h-11`} whitespace-nowrap font-medium transition focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis rounded-t ${
                  tab === t ? "border-b-2 border-info text-info" : "text-fg-muted hover:text-fg-secondary"
                }`}
              >
                {TAB_LABELS[t]}
                {/* A real space, not ml-1: the aria-label above must contain the visible "Comments and history 0" (#2467). */}
                {count !== undefined && " "}
                {count !== undefined && (
                  // The active phone chip is tinted: its count takes the on-tint text, never text-fg-tertiary (#2905 ux-review).
                  <span className={`font-normal ${phoneSheet && tab === t ? "text-info-on-tint" : "text-fg-tertiary"}`} data-testid={`card-tab-count-${t}`}>{count}</span>
                )}
              </button>
            );
          })}
        </div>
        {phoneLandscape && reviewButton}
        {phoneLandscape && canComment && (
          <button type="button" onClick={focusComposer} data-testid="card-landscape-comment" className="inline-flex shrink-0 items-center min-h-11 px-3 rounded border border-line-strong text-xs font-medium text-fg hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
            Comment
          </button>
        )}
        </div>

        {/* The comments read is the sheet's own, but its thread is on one tab: the other tabs say it failed here (#2905). */}
        {commentsLoadFailed && !phoneLandscape && tab !== "comments" && <div className="px-5 pt-2">{commentsFailure}</div>}

        {/* Always mounted, so the one-time "Loading card details" text lands in an existing live region. */}
        <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">{loadingAnnouncement}</p>

        <div className="relative flex-1 overflow-hidden">
          <div ref={bodyScrollRef} onScroll={() => { updateBodyShadows(); updateActiveSection(); }} aria-busy={loading} role="tabpanel" id={`card-tabpanel-${card.id}`} aria-labelledby={`card-tab-${tab}-${card.id}`} className={`h-full relative overflow-y-auto px-5 py-4 scroll-pb-10 ${tab === "details" ? "scroll-pt-16" : "scroll-pt-6"} ${footerPinned || (canComment && (tab === "details" || tab === "comments")) ? "" : "max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]"} ${phoneLandscape && !(tab === "details" && canComment && composerShown) ? "pb-[max(1rem,env(safe-area-inset-bottom))]" : ""}`}>
          {phoneLandscape && commentsLoadFailed && tab !== "comments" && <div className="-mt-2 mb-6">{commentsFailure}</div>}
          {tab === "details" ? (
            <div className="flex flex-col gap-6 phone-land:gap-4">
              {phoneSheet && keyFactsInBody && keyFactsRow && <div className="-mx-5 -mt-4">{keyFactsRow}</div>}
              {/* #3561: where the card is, beside its key facts, then the lines the header holds elsewhere. */}
              {phoneLandscape && (
                <div className="-mx-5 -mt-4 border-b border-line" data-testid="card-landscape-place">
                  <div className="flex items-start">
                    <div className="shrink-0 max-w-[40%] pl-4 py-1">{breadcrumb}</div>
                    <div className="flex-1 min-w-0">{keyFactsRow}</div>
                  </div>
                  <div className="px-4 pb-1 empty:hidden">{placeLines}{moveRefusedLine}</div>
                </div>
              )}

              {/* The hint sits at the top of the scrolling body, not the fixed header, so it never squeezes the body on a phone (#2905). */}
              {weightPromptOpen && (
                <CardWeightPrompt
                  stageName={weightPromptStage?.name ?? null}
                  usage={weightPromptUsage}
                  suggested={suggestedWeight(board.cards)}
                  reasonOpen={weightReasonOpen}
                  error={weightPromptError && [weightPromptError, weightOverrideHint].filter(Boolean).join(" ")}
                  override={weightPromptError !== null ? weightOverride("card-weight-prompt-error", 41.6) : null}
                  onAccept={(w) => {
                    setLocalCard((c) => ({ ...c, weight: w }));
                    setWeightPromptError(null);
                    const saved = saveWeight(w);
                    void weightRunSave(saved);
                    // Closes only on success; on failure save() has rolled the weight back and the hint stays, showing why.
                    saved.then(
                      () => { setWeightPromptOpen(false); focusFact("weight"); },
                      (err: unknown) => setWeightPromptError(limitBlockedMessage(err, board.custom_field_definitions, false) ?? "Couldn't save weight."),
                    );
                  }}
                  onChoose={() => { setWeightPromptOpen(false); setWeightPromptError(null); jumpTo("weight"); }}
                  onClose={() => { setWeightPromptOpen(false); setWeightPromptError(null); focusFact("weight"); }}
                />
              )}
              {demoMode && (
                // Shared demo (frame 7): one note at the top of the body; each
                // section that is off here still carries its own reason.
                <p className="text-xs text-fg-muted -mb-3">{DEMO_CARD_DETAIL_NOTE}</p>
              )}

              {!canEdit && !demoMode && (
                // #2905 States: why no set buttons, Add row or hover-only controls show.
                <p data-testid="card-view-only-note" className="text-xs text-fg-muted -mb-3">
                  {canComment ? "You can read and comment on this card" : "View only: you can read"}
                </p>
              )}

              {/* #3700: on a phone, upright or sideways, the kept comment scrolls with the body (#3561: nothing
                  of this height pins at the sheet's foot) and sits up here so it is seen first. */}
              {(phoneSheet || phoneLandscape) && keptComposer}

              {canEdit && !canEditContent && (
                // #3089: says why the content controls below are read-only.
                <p id={readOnlyNoteId} data-testid="card-content-readonly-note" className="text-xs text-fg-muted -mb-3">
                  Only the card's creator or an admin can edit this card's details.
                </p>
              )}

              {/* Parent link, child side (#1104): above everything else, per
                  the canvas "The child's side". Renders nothing on a parent
                  board, or with no parent and nothing to link to. Reads the
                  live `card`, whose `parent` the store refreshes. */}
              <CardParentSection board={board} card={card} canEdit={canEdit} demoMode={demoMode} onLateFailure={reportActionFailure} />

              {/* Manual blocked state (#1149): first in the body, because a
                  blocked card's most important fact is that it is blocked. */}
              <CardBlockSection
                boardId={board.id}
                card={blockSource}
                canBlock={canBlock}
                formMode={blockFormMode}
                onFormModeChange={setBlockFormMode}
                unblockTriggerRef={blockTriggerRef("unblock")}
                changeDateTriggerRef={blockTriggerRef("change-date")}
                onCardUpdated={(updated) => {
                  if (updated.blocked_at == null) focusBlockButtonNext.current = true;
                  adoptSaved(updated);
                  onUpdated(updated);
                }}
                userPrefs={currentUser}
                refreshSignal={refreshSignal}
              />

              {/* #3561: two columns in landscape; `contents` elsewhere, so the wrapper adds no box and no remount. */}
              <div className="contents phone-land:grid phone-land:grid-cols-2 phone-land:gap-x-6 phone-land:gap-y-4 phone-land:items-start phone-land:[&>*:only-child]:col-span-2 phone-land:[&>*:nth-child(3)]:col-span-2" data-testid="card-first-fields">
              {/* Next action (#2893): typed value, else the first open checklist
                  item, else the first open child the viewer can open. */}
              <NextActionPanel
                action={resolveNextAction({
                  typed: localCard.next_action,
                  checklist,
                  ownerId: localCard.assignee?.id,
                  children: childrenState.data,
                })}
                typed={localCard.next_action ?? ""}
                canEdit={canEditContent}
                canCheck={(id) => canEdit && checklist.some((i) => i.id === id && canModifyChecklistItem(i))}
                loading={loading || childrenState.loading}
                failed={childrenState.error}
                withChildren={canHaveChildren}
                onRetry={childrenState.reload}
                onSave={(value) => saveWithOwnError("next_action", { next_action: value })}
                onLateFailure={(err) => reportLateFailure("next_action", "the next action", err)}
                onCheckItem={canEdit ? (id) => {
                  const item = checklist.find((i) => i.id === id);
                  if (item) void handleToggleChecklistItem(item);
                } : undefined}
              />

              {/* Pinned (#2905): up to two pinned items from Links and files; nothing when none is pinned. */}
              <CardPinnedStrip pinned={pinnedItems} onMore={() => {
                jumpToSection("links");
                // Like a key-fact jump, focus lands on the target: the section's heading button.
                document.getElementById(`card-section-links-${card.id}`)?.closest<HTMLElement>("button")?.focus({ preventScroll: true });
              }} />

              {/* Assignee + Due date */}
              <div className="grid grid-cols-2 gap-4">
                <div data-fact-section="assignee" tabIndex={-1} className="focus:outline-none">
                  <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Assignee</p>
                  <SelectDropdown
                    value={String(localCard.assignee?.id ?? "")}
                    onChange={(v) => {
                      const id = v ? Number(v) : null;
                      void saveField({ assignee_id: id }, "assignee");
                    }}
                    options={[
                      { value: "", label: "Unassigned" },
                      ...board.members
                        .filter(isAssignableMember)
                        .map((m) => ({
                          value: String(m.user.id),
                          label: userDisplayName(m.user),
                        })),
                      // The member list omits users with all-content access for
                      // readers who are not site admins (#1714), and the filter
                      // leaves out viewers and deactivated accounts; a card already
                      // assigned to one still shows that assignee by name.
                      ...(localCard.assignee && !board.members.some((m) => m.user.id === localCard.assignee?.id && isAssignableMember(m))
                        ? [{ value: String(localCard.assignee.id), label: userDisplayName(localCard.assignee) }]
                        : []),
                    ]}
                    ariaLabel="Assignee"
                    disabled={!canAssign}
                    // Never shown to the demo visitor: canAssign is widened for
                    // a demo member (canModifyInDemo), so this
                    // moderator-only reason cannot misdescribe the demo.
                    disabledReason="Assigning cards requires Moderator or Admin access"
                    className="w-full"
                  />
                </div>
                {/* #2891: hidden while the board's switch is off; the value stays saved. */}
                {cardSections.due_date && (
                <div data-fact-section="due" tabIndex={-1} className="focus:outline-none">
                  <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Due date</p>
                  {/* The native <input type="date"> always displays in the browser's locale
                      format (e.g. mm/dd/yyyy on en-US) regardless of user settings.
                      When a date is already set, overlay an invisible native input over a
                      styled display so the user always sees their chosen format. */}
                  {(() => {
                    // #3363: one input for both states, saved on blur or Enter. Saving on every change
                    // sent each partial year (0002, 0020, ...) and swapped the empty input for the filled
                    // one mid-typing, which took focus away.
                    const shownDue = dueDraft ?? localCard.due_date ?? "";
                    const overdue = !!localCard.due_date && isOverdue(activeDueDate(localCard), !!board.columns.find((c) => c.id === localCard.column)?.is_done || !!localCard.archived_at);
                    return (
                      <>
                      <div className="flex items-center gap-1.5">
                        {/* The transparent input sits over the styled display and receives clicks
                            directly. On Chrome/Firefox the opacity-0 input is enough; on Safari,
                            opacity:0 inputs don't trigger the native calendar, so the container
                            onClick explicitly calls showPicker() / focus() as a fallback. */}
                        <div className={`max-sm:min-h-11 relative flex-1 rounded-lg focus-within:ring-2 focus-within:ring-primary-emphasis ${canEditContent ? "cursor-pointer" : "opacity-60"}`}>
                          <div className={`max-sm:min-h-11 text-sm border rounded-lg px-2.5 py-1.5 w-full select-none flex items-center justify-between pointer-events-none ${overdue ? "bg-danger/10 border-danger/40 text-danger-on-tint" : `bg-surface-hover border-line-strong ${shownDue ? "text-fg" : "text-fg-secondary"}`}`}>
                            <span>{shownDue ? formatDateStr(shownDue, userDateFormat) : canEditContent ? userDateFormat.toLowerCase() : "No due date"}</span>
                            <svg className={`w-4 h-4 ${shownDue ? "opacity-70" : "opacity-50"} shrink-0`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="1.5" y="2.5" width="13" height="12" rx="1.5"/><path d="M5 1v3M11 1v3M1.5 6h13"/></svg>
                          </div>
                          <input
                            ref={dueDateRef}
                            type="date"
                            aria-label="Due date"
                            aria-describedby={localCard.planned ? duePlannedHelpId : undefined}
                            value={shownDue}
                            disabled={!canEditContent}
                            min={dueDateMin}
                            onChange={(e) => setDueDraft(e.target.value)}
                            onBlur={(e) => { if (!holdingDueDraft(e)) commitDueDate(e.currentTarget); }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                e.currentTarget.blur(); // blur saves
                              }
                            }}
                            onClick={() => openNativeDatePicker(dueDateRef.current)}
                            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-default"
                          />
                        </div>
                        {canEditContent && localCard.due_date && <button type="button"
                          data-due-draft-action="clear"
                          onBlur={leaveDueAction}
                          onClick={() => { setDueDraft(null); setLocalCard((c) => ({ ...c, due_date: null })); void saveField({ due_date: null }, "due date"); }}
                          className="max-sm:min-h-11 max-sm:min-w-11 text-fg-muted hover:text-danger transition text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-danger-emphasis rounded"
                          title="Clear due date"
                          aria-label="Clear due date"
                        >
                          ✕
                        </button>}
                      </div>
                      {/* #3465: mounted empty while a draft is held, so the notice is announced when it fills. */}
                      {dueDraft !== null && dueDraft !== (localCard.due_date ?? "") && (
                        <p role="status" className={dueChangedElsewhere ? "mt-1 break-words text-xs text-warning-on-tint" : "sr-only"}>
                          {dueChangedElsewhere ? `${localCard.due_date ? `Changed elsewhere to "${formatDateStr(localCard.due_date, userDateFormat)}".` : "Cleared elsewhere."} Saving replaces it.` : ""}
                        </p>
                      )}
                      {dueChangedElsewhere && canEditContent && (
                        <button
                          type="button"
                          data-due-draft-action="theirs"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => { flushSync(() => setDueDraft(null)); dueDateRef.current?.focus(); }}
                          onBlur={leaveDueAction}
                          className={buttonClasses("quiet")}
                        >
                          Use theirs
                        </button>
                      )}
                      </>
                    );
                  })()}
                  {localCard.planned && (
                    // #2549: a planned child's date is stored but inactive; say why it is not in Due soon.
                    <p id={duePlannedHelpId} data-testid="due-planned-help" className="mt-1 text-xs text-fg-tertiary">
                      <strong className="font-semibold text-fg-secondary">Inactive while planned.</strong>{" "}
                      <span className="max-sm:hidden">
                        {localCard.needed_at_column_name
                          ? `Counts once the work is pulled or the parent reaches ${localCard.needed_at_column_name}.`
                          : "Counts once the work is pulled or needed."}
                      </span>
                      <span className="sm:hidden">Counts once needed.</span>
                    </p>
                  )}
                </div>
                )}
                <CardNeededField
                  card={localCard}
                  boardId={board.id}
                  firstColumnId={firstColumnId(board.columns)}
                  canEdit={canEdit}
                  onChanged={(fields) => {
                    setLocalCard((c) => ({ ...c, ...fields }));
                    // The write returns three fields; the helper's column name and the needed-now flags come from
                    // the card read, so merge only those planned fields from a fresh read (a failed read keeps the three).
                    Promise.resolve()
                      .then(() => getCard(board.id, localCard.id))
                      .then((fresh) => setLocalCard((c) => ({
                        ...c,
                        needed_at_column: fresh.needed_at_column,
                        needed_at_column_name: fresh.needed_at_column_name,
                        needed_now: fresh.needed_now,
                        needed_now_reason: fresh.needed_now_reason,
                        planned: fresh.planned,
                        planned_released_at: fresh.planned_released_at,
                      })))
                      .catch(() => {});
                  }}
                />
              </div>

              </div>

              {/* Section chips (#2905): sticky under the tabs, one per section below; ← → move between them.
                  Only when the content is taller than the body (#3175): a short card needs no navigation. */}
              {showSectionChips && <CardSectionChips chips={sectionChips} active={activeSection} onJump={jumpToSection} onFocusLeave={() => setTimeout(updateBodyShadows, 0)} />}

              <section
                ref={(el) => { sectionRefs.current.about = el; }}
                data-card-section="about"
                aria-labelledby={`card-section-about-${card.id}`}
                className="flex flex-col gap-6 pt-3"
              >
                <CardSectionHeading sectionKey="about" id={`card-section-about-${card.id}`} bodyId={`card-section-about-body-${card.id}`} label="About" open={isSectionOpen("about")} held={forcedOpenSection("about")} onToggle={() => toggleSection("about")} screenReaderOnly={aboutHeadingHidden} onUse={() => setAboutHeadingUsed(true)} />
              {/* #3175: the body stays mounted while collapsed (`hidden`), so its fetches, counts and drafts keep running.
                  The `hidden` class goes with the attribute: a `flex` class would otherwise override it and show the body. */}
              <div id={`card-section-about-body-${card.id}`} data-card-section-body="about" hidden={!isSectionOpen("about")} className={`${isSectionOpen("about") ? "flex" : "hidden"} flex-col gap-6`}>
              {/* Description */}
              <div data-paste-target="description">
                <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Description</p>
                <RichTextEditor
                  value={localCard.description ?? ""}
                  attachments={attachments}
                  onUploadImage={inlineUploadsOn && canEditContent ? uploadInline("description") : undefined}
                  onUploadFiles={inlineUploadsOn && canEditContent ? uploadListed : undefined}
                  removedIds={removedInlineIds}
                  hiddenKeys={linkRemoval.hidden}
                  onRemoveFiles={canEditContent && !demoMode ? removeInlineFiles : undefined}
                  onSave={(md) => {
                    // Not shown as saved before it is (#3662): the editor keeps the text until this settles.
                    // void: runSave awaits the passed promise in its own
                    // try/catch and drives descStatus/AutosaveIndicator to
                    // "error" on failure — it never rejects itself.
                    const saved = save({ description: md });
                    void descRunSave(saved);
                    saved.catch((err: unknown) => setDescFailure(descriptionFailure(err)));
                    // The editor removes "Remove file" images only once this resolves (#3309).
                    return saved;
                  }}
                  describeSaveError={descriptionFailure}
                  onDraftDropped={clearDescFailure}
                  readOnly={!canEditContent}
                  showActions={canEditContent}
                  // Scoped by user (#3128): a draft kept in this tab is never restored to another account.
                  draftKey={`user-${currentUser?.id ?? "none"}:card-${card.id}`}
                  placeholder="Add a description…"
                  minHeight="min-h-32"
                  members={board.members}
                />
                {/* The editor says why a save failed, beside the text it kept (#3662). */}
                <AutosaveIndicator status={descStatus === "error" ? "idle" : descStatus} fadingOut={descFadingOut} />
              </div>

              {/* Priority and Labels side by side in landscape (#3561). */}
              <div className="contents phone-land:grid phone-land:grid-cols-2 phone-land:gap-x-6 phone-land:items-start phone-land:[&>*:only-child]:col-span-2">
              {/* Priority */}
              {/* #2891: hidden while the board's switch is off; the value stays saved. */}
              {cardSections.priority && (
              <div data-fact-section="priority" tabIndex={-1} className="focus:outline-none">
                <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Priority</p>
                <div className="flex gap-1.5">
                  {PRIORITY_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      disabled={!canEditContent}
                      aria-pressed={localCard.priority === opt.value}
                      aria-describedby={readOnlyDescribedBy}
                      onClick={() => { setLocalCard((c) => ({ ...c, priority: opt.value })); void saveField({ priority: opt.value }, "priority"); }}
                      className={`max-sm:min-h-11 text-xs px-3 py-1 rounded-full border font-medium transition disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                        localCard.priority === opt.value
                          ? "border-transparent shadow-sm"
                          : "text-fg-tertiary border-line-strong enabled:hover:border-line-emphasis bg-transparent disabled:opacity-40"
                      }`}
                      style={localCard.priority === opt.value ? { backgroundColor: opt.color, borderColor: opt.color, color: readableTextOn(opt.color) } : {}}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              )}

              {/* Labels */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Labels</p>
                <div className="flex flex-wrap gap-1.5">
                  {allLabels.map((label) => {
                    const active = localCard.labels.some((l) => l.id === label.id);
                    return (
                      <button
                        key={label.id}
                        onClick={() => toggleLabel(label)}
                        disabled={!canEditContent}
                        aria-pressed={active}
                        aria-describedby={readOnlyDescribedBy}
                        // Active is a check mark plus a heavier weight and inset ring, not
                        // a color change alone (#2094): the tint is the same either way.
                        // The check's room (w-3 + gap-1 = 1rem) is padding when idle, split
                        // evenly so the name is centered (#2618): px-[1.125rem] is px-2.5 plus
                        // half of it. Change the three together or toggling resizes the chip.
                        className={`max-sm:min-h-11 max-w-full cf-choice-badge inline-flex items-center gap-1 text-xs py-1 rounded-full border font-medium transition disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                          active ? "px-2.5 font-semibold shadow-[inset_0_0_0_1px_currentColor]" : "px-[1.125rem] disabled:opacity-40"
                        }`}
                        style={colorChipStyle(label.color)}
                      >
                        {/* Fixed width, not the glyph's own, so the idle padding can match it in any font. */}
                        {active && <span aria-hidden="true" className="w-3 shrink-0 text-center"><CheckIcon size={12} /></span>}
                        <span className="min-w-0 break-words">{label.name}</span>
                      </button>
                    );
                  })}

                  {addingLabel ? (
                    <div className="flex flex-col gap-1 mt-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <input
                          autoFocus
                          value={newLabelName}
                          onChange={(e) => { setNewLabelName(e.target.value); setLabelError(null); }}
                          // void: handleCreateLabel already catches its own rejection and surfaces it via labelError.
                          onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) void handleCreateLabel(); }}
                          aria-label="New label name"
                          placeholder="Label name"
                          className="max-sm:min-h-11 text-xs bg-sunken border border-info rounded-full px-2.5 py-1 outline-none w-28 text-fg placeholder-fg-muted"
                        />
                        <ColorSwatchPicker
                          colors={PALETTE_COLORS}
                          value={newLabelColor}
                          size="sm"
                          className="flex gap-2"
                          groupLabel="Label color"
                          allowCustom
                          applyLabel={newLabelName.trim() ? "Create label" : undefined}
                          // void: handleCreateLabel already catches its own rejection and surfaces it via labelError.
                          onChange={(c) => { setNewLabelColor(c); if (newLabelName.trim()) void handleCreateLabel(c); }}
                          getAriaLabel={(_c, name) => newLabelName.trim() ? `Create "${newLabelName.trim()}" with color ${name}` : `Select color ${name}`}
                        />
                        {!newLabelName.trim() && (
                          <span className="text-xs text-fg-muted">type a name first</span>
                        )}
                        <button
                          type="button"
                          aria-label="Cancel new label"
                          onClick={() => { focusNewLabelTriggerRef.current = true; setAddingLabel(false); setLabelError(null); }}
                          className="max-sm:min-h-11 max-sm:min-w-11 text-xs text-fg-muted hover:text-fg-secondary hover:bg-surface-hover px-1 transition rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                        >✕</button>
                      </div>
                      <p role="status" aria-live="polite" aria-atomic="true" className="text-xs min-h-4 mt-0.5">
                        {labelError && <span className="text-danger">{labelError}</span>}
                      </p>
                    </div>
                  ) : canManageLabels ? (
                    <button
                      ref={newLabelTriggerRef}
                      onClick={() => setAddingLabel(true)}
                      className="max-sm:min-h-11 text-xs text-fg-muted hover:text-fg-secondary border border-dashed border-line-strong hover:border-line-emphasis rounded-full px-2.5 py-1 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                    >
                      + New label
                    </button>
                  ) : null}
                </div>
              </div>

              </div>

              {/* Custom fields (#371) — the whole section, dividers included, is
                  omitted when the board has none defined. This is a context-gate,
                  not a permission-gate (frontend/CLAUDE.md's Conditional
                  admin-only elements rule covers both the same way): the feature
                  is valid for this user, just meaningless on a board with no
                  fields, so there's nothing to render rather than an empty
                  placeholder section. No `is_required` indicator anywhere here —
                  the flag is deprecated and never enforced in 1.x (#1433), so a
                  required-field asterisk would promise validation that doesn't
                  exist; column entry requirements (#1923) are the real rule. */}
              {/* Field sets (#2570): a board with at least one set renders its
                  fields as blocks in this same slot; a board with none keeps
                  the flat section below exactly as before. */}
              {board.custom_field_definitions.length > 0 && hadFieldSets && (
                <>
                  <div className="border-t border-line" />
                  <FieldSetBlocks
                    boardId={board.id}
                    cardId={localCard.id}
                    cardTitle={localCard.title}
                    swimlaneId={localCard.swimlane ?? null}
                    swimlaneName={board.swimlanes.find((sw) => sw.id === localCard.swimlane)?.name}
                    definitions={board.custom_field_definitions}
                    sets={board.custom_field_sets ?? []}
                    values={localCard.custom_field_values}
                    canEdit={canEditContent}
                    isAdmin={viewerIsAdmin}
                    onOpenBoardSettings={onOpenBoardSettings}
                    reveal={revealFieldId}
                    onRevealed={() => setRevealFieldId(null)}
                    requiredFor={entryRequiredFor}
                    userId={currentUser?.id}
                    userDateFormat={userDateFormat}
                    userTimezone={userTimezone}
                    onSave={saveCustomField}
                    onLateFailure={reportLateCustomField}
                  />
                </>
              )}
              {board.custom_field_definitions.length > 0 && !hadFieldSets && (
                <>
                  <div className="border-t border-line" />
                  <div>
                    <button
                      className="max-sm:min-h-11 flex items-center justify-between w-full mb-2 group/cf focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
                      onClick={() => setCustomFieldsOpen((o) => !o)}
                      aria-expanded={customFieldsOpen}
                    >
                      <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                        Custom fields
                        <span className="ml-1.5 normal-case font-normal text-fg-muted">({board.custom_field_definitions.length})</span>
                      </p>
                      <svg className={`w-3.5 h-3.5 text-fg-faint group-hover/cf:text-fg-tertiary transition-transform ${customFieldsOpen ? "" : "-rotate-90"}`} viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
                      </svg>
                    </button>
                    {customFieldsOpen && (
                      <div className="flex flex-col gap-4">
                        {cardHasTracks && (
                          // #2542: static line, no control; tracks are set here and shown as chips on the card.
                          <p data-testid="card-track-hint" className="-mb-2 text-xs text-fg-muted">The "To finish" items for {column?.name} also show as chips on the card. <HelpLink topic="tracks.where" variant="text" /></p>
                        )}
                        {[...board.custom_field_definitions]
                          .sort((a, b) => a.position - b.position)
                          .map((definition) => {
                            const existing = localCard.custom_field_values.find((v) => v.field_definition === definition.id);
                            return (
                              <div key={definition.id} data-fact-section={`field:${definition.id}`} tabIndex={-1} className="focus:outline-none">
                                <CustomFieldEditRow
                                  definition={definition}
                                  value={existing?.value}
                                  disabled={!canEditContent}
                                  userDateFormat={userDateFormat}
                                  userTimezone={userTimezone}
                                  isAdmin={viewerIsAdmin}
                                  onSave={(v) => saveCustomField(definition.id, v)}
                                  onLateFailure={(err) => reportLateCustomField(definition.id, err)}
                                />
                                {entryRequiredFor?.fieldIds.has(definition.id) && <RequiredToEnter label={entryRequiredFor.label} />}
                              </div>
                            );
                          })}
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Dimensions (#2617): after Custom fields; omitted when the board has no dimension fields. */}
              {/* #2891: the board's Dimensions switch hides the section; values stay saved. */}
              {/* #3286: no empty state either: a board with no dimension field shows no Dimensions block, heading included (an admin sets one up in Board settings > Card fields). */}
              {cardSections.dimensions && board.custom_field_definitions.some((d) => d.is_dimension === true) && (
                <>
                  <div className="border-t border-line" />
                  <CardDimensionsSection
                    board={board}
                    card={localCard}
                    canEdit={canEditContent}
                    userDateFormat={userDateFormat}
                    userTimezone={userTimezone}
                    refreshSignal={refreshSignal}
                    onSaveValue={saveCustomField}
                    // Value changes and plan edits are field changes: the jump must not land on a History that hides them.
                    onOpenHistory={() => { if (selectTab("comments")) showHistoryType("fields"); }}
                    onCardUpdated={(updated) => { adoptSaved(updated); onUpdated(updated); }}
                    // Plans only: a re-read must not replace a title or description being typed.
                    onPlansRead={(read) => setLocalCard((c) => ({ ...c, dimension_plans: read.dimension_plans, dimension_states: read.dimension_states }))}
                  />
                </>
              )}

              {/* Weight */}
              {/* #2891: hidden while the board's switch is off; the value stays saved. */}
              {cardSections.weight && (
              <div data-fact-section="weight" tabIndex={-1} className="focus:outline-none">
                <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Weight</p>
                <div className="flex items-center gap-2">
                  <button type="button"
                    onClick={() => {
                      // Nothing below 1 to step to: Math.max(1, …) would raise a stored 0 or negative (#3673).
                      if (localCard.weight <= 1) return;
                      const w = localCard.weight - 1;
                      setLocalCard((c) => ({ ...c, weight: w }));
                      clearWeightRefusal();
                      if (weightSaveTimer.current) clearTimeout(weightSaveTimer.current);
                      weightSaveTimer.current = setTimeout(() => { weightSaveTimer.current = null; void weightRunSave(saveWeight(w)); }, 600);
                    }}
                    aria-label="Decrease weight"
                    disabled={!canEditContent}
                    aria-disabled={(canEditContent && localCard.weight <= 1) || undefined}
                    className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-tertiary disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-fg-tertiary max-sm:min-h-11 max-sm:min-w-11 w-7 h-7 rounded-full border border-line-strong text-fg-tertiary hover:bg-surface-hover hover:text-fg-secondary transition text-sm font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                  >−</button>
                  <span className="text-sm font-semibold text-fg w-6 text-center">{localCard.weight}</span>
                  <button type="button"
                    ref={increaseWeightRef}
                    onClick={() => {
                      const w = countedWeight(localCard.weight) + 1;
                      setLocalCard((c) => ({ ...c, weight: w }));
                      clearWeightRefusal();
                      if (weightSaveTimer.current) clearTimeout(weightSaveTimer.current);
                      weightSaveTimer.current = setTimeout(() => { weightSaveTimer.current = null; void weightRunSave(saveWeight(w)); }, 600);
                    }}
                    aria-label="Increase weight"
                    disabled={!canEditContent}
                    className="disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-fg-tertiary max-sm:min-h-11 max-sm:min-w-11 w-7 h-7 rounded-full border border-line-strong text-fg-tertiary hover:bg-surface-hover hover:text-fg-secondary transition text-sm font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                  >+</button>
                </div>
                <AutosaveIndicator
                  status={weightLimitRefused ? "idle" : weightStatus}
                  fadingOut={weightFadingOut}
                />
                <p id={`card-weight-refusal-${card.id}`} className="text-xs min-h-4" role="status" aria-live="polite" aria-atomic="true">
                  <span className="text-danger">{weightLimitReason}</span>
                  {weightLimitReason && weightOverrideHint && <span className="text-fg-tertiary"> {weightOverrideHint}</span>}
                </p>
                {/* The Set weight hint shows the same refusal with its own override. */}
                {!(weightPromptOpen && weightPromptError !== null) && weightOverride(`card-weight-refusal-${card.id}`, 30.6)}
              </div>
              )}

              {/* Extension sections (#2212, experimental): after Weight, last in About. Each section
                  renders its own trailing divider; with none registered nothing renders at all. */}
              <CardExtensionSectionList sections={extensionSections} group="about" userDateFormat={userDateFormat} {...extensionEdit} />
              {/* Retry unmounts itself, so focus moves to the About heading first rather than being dropped. */}
              {extensionsFailed && <CardExtensionFailure onRetry={() => {
                document.getElementById(`card-section-about-${card.id}`)?.closest<HTMLElement>("button")?.focus({ preventScroll: true });
                retryExtensions();
              }} />}

              </div>
              </section>

              <section
                ref={(el) => { sectionRefs.current.progress = el; }}
                data-card-section="progress"
                aria-labelledby={`card-section-progress-${card.id}`}
                className="flex flex-col gap-6 border-t border-line pt-6"
              >
                <CardSectionHeading sectionKey="progress" id={`card-section-progress-${card.id}`} bodyId={`card-section-progress-body-${card.id}`} label="Progress" count={sectionChips.find((x) => x.key === "progress")?.count} summary={progressSummary(card, board.columns, Date.now())} open={isSectionOpen("progress")} held={forcedOpenSection("progress")} onToggle={() => toggleSection("progress")} />
              <div id={`card-section-progress-body-${card.id}`} data-card-section-body="progress" hidden={!isSectionOpen("progress")} className={`${isSectionOpen("progress") ? "flex" : "hidden"} flex-col gap-6`}>
              {/* Definition of done (#1101): the current column's policy, shown
                  for reference to every reader. Display-only — it never blocks
                  moving the card out — so bullets, not boxes that read as
                  checkboxes. Omitted when the column has no done criteria
                  (board-config-gated). An h3, unlike the sibling <p> labels,
                  so the section is named for screen readers. */}
              {column?.policy && column.policy.done.length > 0 && (
                <section aria-labelledby="card-dod-heading">
                  <h3 id="card-dod-heading" className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">
                    Definition of done · <span className="normal-case tracking-normal">{column.name}</span>
                  </h3>
                  <ul className="flex flex-col gap-1.5">
                    {column.policy.done.map((text, i) => (
                      <li key={i} className="flex items-start gap-2 text-sm text-fg-secondary">
                        <span aria-hidden="true" className="mt-2 w-1 h-1 rounded-full bg-fg-tertiary shrink-0" />
                        <span className="min-w-0 break-words">{text}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-fg-tertiary mt-1.5">For reference. It never blocks moving the card on.</p>
                </section>
              )}

              {/* Checklist */}
              {/* #2891: hidden while the board's switch is off; the value stays saved. */}
              {/* #3305: an empty checklist has no block of its own; it is the Add row's Checklist button. */}
              {cardSections.checklist && !checklistCollapsed && (
              <div data-testid="card-checklist-block">
                {/* #2592: the help link is a sibling of the toggle, never inside it (no nested interactive). */}
                <div className="flex items-center gap-1.5 mb-2">
                <button
                  ref={checklistToggleRef}
                  data-card-checklist-toggle
                  type="button"
                  className="max-sm:min-h-11 flex items-center gap-1.5 min-w-0 group/cl rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                  aria-expanded={checklistOpen}
                  onClick={() => setChecklistOpen((o) => !o)}
                >
                  <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                    Checklist
                    {checklist.length > 0 && (
                      <span className="ml-1.5 normal-case font-normal text-fg-muted">{checklistDoneCount}/{checklist.length}</span>
                    )}
                  </p>
                  <svg aria-hidden="true" className={`w-3.5 h-3.5 text-fg-faint group-hover/cl:text-fg-tertiary transition-transform ${checklistOpen ? "" : "-rotate-90"}`} viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
                  </svg>
                </button>
                <HelpLink topic="checklist" />
                </div>
                {pendingSections.checklist && <SectionSkeleton rows={2} testId="checklist-skeleton" />}
                {checklistLoadFailed && (
                  <div className="mb-2">
                    <SectionLoadFailure what="the checklist" attempt={readFailures.checklist} onRetry={() => { checklistToggleRef.current?.focus({ preventScroll: true }); retryRead("checklist"); }} />
                  </div>
                )}
                {checklistOpen && checklist.length > 0 && ( // items and progress only when expanded
                  <>
                    <div className="flex items-center gap-3 mb-3">
                      <div
                        role="progressbar"
                        aria-label="Checklist progress"
                        aria-valuemin={0}
                        aria-valuemax={checklist.length}
                        aria-valuenow={checklistDoneCount}
                        aria-valuetext={`${checklistDoneCount} of ${checklist.length} done`}
                        className="flex-1 h-1 bg-surface-hover rounded-full overflow-hidden"
                      >
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ backgroundColor: chartTint(1), width: `${Math.round((checklistDoneCount / checklist.length) * 100)}%` }}
                        />
                      </div>
                      <button
                        type="button"
                        aria-pressed={hideCompleted}
                        onClick={() => setHideCompleted((h) => !h)}
                        className={`max-sm:min-h-11 inline-flex items-center gap-1 text-xs text-fg-tertiary hover:text-fg whitespace-nowrap rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                          hideCompleted ? "px-1" : "px-3"
                        }`}
                      >
                        {/* #2673: idle holds the check's room as symmetric padding so the label reads centered */}
                        {hideCompleted && <ActiveMark active />}
                        Hide completed
                      </button>
                    </div>
                    <div className="flex flex-col gap-1 mb-3">
                      {hideCompleted && checklistDoneCount > 0 && (
                        <p className="text-xs text-fg-tertiary px-1 py-0.5">{checklistDoneCount} completed hidden</p>
                      )}
                      {checklist.filter((item) => !(hideCompleted && item.is_checked)).map((item) => (
                        <div key={item.id} className="flex items-center gap-2 has-[[data-date-notice]]:flex-wrap group px-1 py-0.5 rounded hover:bg-surface-hover transition-colors motion-reduce:transition-none">
                          {/* The <label> is the 44px touch target for the 14px checkbox at max-sm (#2377); it shrink-wraps the box on desktop. */}
                          <label className="inline-flex items-center justify-center max-sm:min-h-11 max-sm:min-w-11 shrink-0">
                          <input
                            type="checkbox"
                            checked={item.is_checked}
                            onChange={canComment && canModifyChecklistItem(item) ? () => handleToggleChecklistItem(item) : undefined}
                            disabled={!canComment || !canModifyChecklistItem(item)}
                            title={
                              !canComment
                                ? "Viewers cannot modify checklist items"
                                : !canModifyChecklistItem(item)
                                  ? "Only the creator or a moderator can modify this item"
                                  : undefined
                            }
                            // A disabled input is not focusable, so the title never
                            // reaches keyboard or screen-reader users; fold the
                            // reason into the accessible name (sub-pattern B).
                            aria-label={
                              canComment && !canModifyChecklistItem(item)
                                ? `${item.text}. Only the creator or a moderator can modify this item`
                                : undefined
                            }
                            className={`w-3.5 h-3.5 rounded accent-primary shrink-0 ${canComment && canModifyChecklistItem(item) ? "cursor-pointer" : "cursor-default"}`}
                          />
                          </label>
                          <span className={`text-sm flex-1 min-w-0 break-words ${item.is_checked ? "line-through text-fg-muted group-hover:text-fg-secondary" : "text-fg-secondary"}`}>
                            {item.text}
                          </span>
                          <ChecklistItemControls
                            item={item}
                            members={assignableChecklistMembers}
                            canEdit={canComment && canModifyChecklistItem(item)}
                            today={checklistToday(userTimezone)}
                            onSave={(patch) => handleChecklistItemFields(item, patch)}
                          />
                          {canComment && canModifyChecklistItem(item) && (
                            <button type="button"
                              onClick={() => handleDeleteChecklistItem(item.id)}
                              className="max-sm:min-h-11 max-sm:min-w-11 opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 text-fg-muted hover:text-danger transition text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-danger-emphasis rounded"
                              title="Remove item"
                              aria-label="Remove item"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {/* Not after a failed read: adding to an unknown list would show one item as the whole of it (#2905). */}
                {canComment && !checklistLoadFailed && (
                  <div className="flex gap-2">
                    <input
                      ref={checklistInputRef}
                      aria-label="Add checklist item"
                      aria-describedby={checklistHintId}
                      value={newItemText}
                      onChange={(e) => setNewItemText(e.target.value)}
                      // void: handleAddChecklistItem now catches its own rejection and surfaces it via checklistError.
                      onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) void handleAddChecklistItem(); }}
                      placeholder="Add item (Enter)…"
                      className="max-sm:min-h-11 flex-1 text-sm bg-surface border border-line rounded px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent text-fg-secondary placeholder-fg-muted"
                    />
                    <button
                      onClick={() => { setBulkText(""); setChecklistError(null); setShowBulkAdd(true); }}
                      className="max-sm:min-h-11 max-sm:min-w-11 text-sm text-info underline underline-offset-2 hover:text-info-on-tint font-medium px-2 whitespace-nowrap transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
                    >
                      Bulk
                    </button>
                  </div>
                )}
                {canComment && !checklistLoadFailed && (
                  // #2542: static hint at the point of choice; it names the Children tab only where this card can have children.
                  <p className="mt-1 text-xs text-fg-muted">
                    <span id={checklistHintId} data-testid="checklist-hint">
                    {canHaveChildren
                      ? "Steps for this card only. For work with its own workflow on another board, use the Children tab."
                      : "Steps for this card only."}
                    </span>
                    {/* #3305: was in the removed empty line; the choice is made here, at the add box. */}
                    {" "}<HelpLink topic="work-breakdown" variant="text" />
                  </p>
                )}
                {/* #3492: only where work is being broken down and the card could have children once switched on. */}
                {childCardsPointer && !canHaveChildren && !localCard.parent && !localCard.archived_at
                  && checklistOpen && checklist.length > 0 && !checklistLoadFailed && !pendingSections.checklist && (
                  <ChildCardsPointer {...childCardsPointer} returnFocusRef={checklistToggleRef} />
                )}
                {canComment && !showBulkAdd && (
                  <p role="status" aria-live="polite" aria-atomic="true" className="text-xs h-4 mt-1">
                    {checklistError && <span className="text-danger">{checklistError}</span>}
                  </p>
                )}

                {showBulkAdd && (
                  <div className="fixed inset-0 z-[60] flex items-center justify-center">
                    <div className="absolute inset-0 bg-backdrop/40" aria-hidden="true" onClick={() => { setShowBulkAdd(false); setChecklistError(null); }} />
                    <div
                      ref={bulkAddRef}
                      role="dialog"
                      aria-modal="true"
                      aria-labelledby="bulk-add-title"
                      tabIndex={-1}
                      className="relative bg-surface border border-line rounded-lg shadow-xl w-80 p-5 flex flex-col gap-4 outline-none"
                    >
                      <h3 id="bulk-add-title" className="text-sm font-semibold text-fg">Add checklist items</h3>
                      <p className="text-xs text-fg-muted -mt-2">One item per line</p>
                      <textarea
                        autoFocus
                        value={bulkText}
                        onChange={(e) => setBulkText(e.target.value)}
                        // void: handleBulkAdd now catches its own rejection and surfaces it via checklistError.
                        // Escape is handled by the useEscapeStack registration (priority 37), not here (#1891).
                        onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e) && (e.metaKey || e.ctrlKey)) void handleBulkAdd(); }}
                        placeholder={"Buy milk\nCall client\nReview PR"}
                        rows={6}
                        className="max-sm:min-h-11 w-full text-sm bg-surface border border-line rounded px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent resize-none text-fg-secondary placeholder-fg-muted"
                      />
                      <p role="alert" className={checklistError ? "text-xs text-danger -mt-2" : "sr-only"}>{checklistError}</p>
                      <div className="flex justify-end gap-3">
                        <button onClick={() => { setShowBulkAdd(false); setChecklistError(null); }} className="max-sm:min-h-11 text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">Cancel</button>
                        <button onClick={() => void handleBulkAdd()} className="max-sm:min-h-11 text-sm bg-button-primary text-on-primary px-4 py-1.5 rounded hover:bg-button-primary-hover transition font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Add items</button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
              )}

              {/* Time per stage (#2905): took over from the removed peek sheet's per-column time (#2892). */}
              <CardStaleStatus key={card.id} card={card} column={board.columns.find((c) => c.id === card.column)} boardStalenessDays={board.staleness_threshold_days ?? 14} userDateFormat={userDateFormat} canConfigureColumns={board.current_user_role === "admin" || board.current_user_role === "site_admin"} />
              <CardTimePerStage boardId={board.id} card={card} columns={board.columns} userPrefs={currentUser} onErrorChange={setTimePerStageFailed} />
              {/* Extension sections with group "progress" (#2905): last in Progress. */}
              <CardExtensionSectionList sections={extensionSections} group="progress" userDateFormat={userDateFormat} {...extensionEdit} />
              </div>
              </section>

              {/* Links and files is a region of its own (LinksAndFiles), so this wrapper is a plain div.
                  Its heading here is the disclosure (#3175); the region keeps its name from a hidden label. */}
              <div
                ref={(el) => { sectionRefs.current.links = el; }}
                data-card-section="links"
                hidden={linksCollapsed}
                className={linksCollapsed ? "hidden" : "flex flex-col gap-6 border-t border-line pt-6"}
              >
                {/* #3305: collapsed into the Add row while empty; the panel stays mounted (hidden) for its count and uploads. */}
                {!linksCollapsed && <CardSectionHeading sectionKey="links" id={`card-section-links-${card.id}`} bodyId={`card-section-links-body-${card.id}`} label="Links and files" count={sectionChips.find((c) => c.key === "links")?.count} summary={linksSummary} open={isSectionOpen("links")} held={forcedOpenSection("links")} onToggle={() => toggleSection("links")} />}
              <div id={`card-section-links-body-${card.id}`} data-card-section-body="links" hidden={!isSectionOpen("links")} className={`${isSectionOpen("links") ? "flex" : "hidden"} flex-col gap-6`}>
              {/* MR/PR link (#352) — first in Links and files, above the list that
                  repeats its reference. Renders its own trailing divider, and
                  nothing at all for a read-only reader when no link is set.
                  `save` rolls back and rethrows, so the section can show the
                  server's validation error inline. */}
              {cardSections.pull_requests && <CardExternalRefSection
                externalRef={localCard.external_ref}
                canEdit={canEditContent}
                demoReason={demoMode ? DEMO_EXTERNAL_REF_REASON : undefined}
                onSave={(next) => saveWithOwnError("external_ref", { external_ref: next })}
                onLateFailure={(err) => reportLateFailure("external_ref", "the pull request link", err)}
              />}

              {/* Links and files (#2890): links, files and the PR/MR reference in one list. */}
              <LinksAndFiles
                onLateFailure={reportActionFailure}
                boardId={board.id}
                cardId={localCard.id}
                externalRef={localCard.external_ref ?? null}
                attachments={attachments}
                attachmentsLoading={pendingSections.attachments}
                attachmentsFailures={readFailures.attachments}
                onRetryLoad={() => {
                  retriedRead.current = true;
                  panelRef.current?.querySelector<HTMLElement>('[data-testid="card-section-toggle-links"]')?.focus({ preventScroll: true });
                  if (readFailures.attachments > 0) retryRead("attachments");
                }}
                onAttachmentsChange={setAttachments}
                removal={linkRemoval}
                onReplaceFile={handleReplaceAttachment}
                onUploadClick={() => fileInputRef.current?.click()}
                uploading={uploading}
                uploadBlockedReason={uploadsBlockedReason || null}
                canWrite={canComment && !demoMode}
                canModifyOthers={canModifyOthers}
                currentUserId={currentUser?.id ?? null}
                demoReason={demoMode ? DEMO_LINK_REASON : undefined}
                refreshSignal={refreshSignal}
                onCountChange={setLinksCount}
                onSummaryChange={setLinksSummary}
                onPinnedChange={setPinnedItems}
                onErrorChange={setLinksPanelError}
                formatDate={(iso) => formatDateStr(iso.slice(0, 10), userDateFormat)}
                headingHidden
                uploads={cardUploads}
                command={linksCommand}
                onCommandHandled={() => setLinksCommand(null)}
              />
              <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFileUpload} data-testid="card-file-input" />
              </div>
              </div>

              {cardSections.relations && (
              <section
                ref={(el) => { sectionRefs.current.connected = el; }}
                data-card-section="connected"
                aria-labelledby={showConnectedHeading ? `card-section-connected-${card.id}` : undefined}
                hidden={connectedCollapsed}
                className={connectedCollapsed ? "hidden" : "flex flex-col gap-6 border-t border-line pt-6"}
              >
                {showConnectedHeading && <CardSectionHeading sectionKey="connected" id={`card-section-connected-${card.id}`} bodyId={`card-section-connected-body-${card.id}`} label="Connected" count={connectedCount === null ? undefined : String(connectedCount)} summary={connectedSummary} open={isSectionOpen("connected")} held={forcedOpenSection("connected")} onToggle={() => toggleSection("connected")} />}
              {/* A collapsed (empty) section is hidden whole above; the body stays mounted so the count can arrive. */}
              <div id={`card-section-connected-body-${card.id}`} data-card-section-body="connected" hidden={showConnectedHeading && !isSectionOpen("connected")} className={`${showConnectedHeading && !isSectionOpen("connected") ? "hidden" : "flex"} flex-col gap-6`}>
              {/* Relations (#449) — the whole of the Connected section, last on the
                  Card tab (#2905). The panel renders its own trailing divider,
                  and renders nothing at all for a reader with no relations to
                  read. */}
              {cardSections.relations && <CardRelationsSection
                onLateFailure={reportActionFailure}
                board={board}
                card={localCard}
                canEdit={canEdit}
                demoMode={demoMode}
                // Panel-local only — deliberately does NOT push up to
                // `onUpdated`. The board store is updated by the authoritative
                // `card.updated` frame the server broadcasts for both ends of
                // the relation. Pushing `localCard` instead would write a stale
                // card: only its version and location are re-synced after
                // mount (#1773), so any other field changed by someone else
                // while the panel was open (a retitle, say) would be silently
                // reverted by adding a relation. The count is taken from the updater's argument
                // rather than the render closure so two rapid clicks cannot
                // both read the same pre-click value.
                onBlockerCountChange={(delta) =>
                  setLocalCard((c) => ({
                    ...c,
                    blocker_count: Math.max(0, c.blocker_count + delta),
                  }))
                }
                refreshSignal={refreshSignal}
                onCountChange={setConnectedCount}
                onSummaryChange={setConnectedSummary}
                onErrorChange={setConnectedPanelError}
                onRetryLoad={() => { retriedRead.current = true; }}
                addRequest={relationAddRequest}
                onShowRelations={onShowRelations}
              />}

              {/* Add child (#2208) — on a parent-tier board only; renders its own trailing divider. */}
              {/* Add child moved to the Children tab (#2209). */}

              {/* Extension sections with group "connected" (#2905): last in Connected. */}
              {!connectedCollapsed && <CardExtensionSectionList sections={extensionSections} group="connected" userDateFormat={userDateFormat} {...extensionEdit} />}
              </div>
              </section>
              )}
              {/* With Relations off there is no Connected section, and an empty one is hidden whole (#3305), so its extension sections stand alone here. */}
              {(!cardSections.relations || connectedCollapsed) && <CardExtensionSectionList sections={extensionSections} group="connected" userDateFormat={userDateFormat} {...extensionEdit} />}

              {/* "Hidden on this board" (#2905): values kept in switched-off sections; Turn back on for board admins. */}
              <CardHiddenValuesRow card={localCard} sections={cardSections} dimensionIds={dimensionIds} userDateFormat={userDateFormat} onTurnBackOn={onOpenCardSections} />

              {/* #3305 (#2893): the empty sections, as one row of add buttons, last after the hidden-values
                  line. Someone who cannot add anywhere here (a viewer, the demo's link and relation
                  fences) sees no row. The phone bar's Add list offers the same set, from `addActions`. */}
              {(addChecklistOn || addLinkOn || addFileOn || addRelationOn) && (
                <div
                  role="group"
                  aria-labelledby={`card-add-row-${card.id}`}
                  data-testid="card-add-row"
                  className="flex flex-col gap-2 border-t border-line pt-6"
                >
                  <p id={`card-add-row-${card.id}`} className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Add to this card</p>
                  <div className="flex flex-wrap gap-2">
                    {addChecklistOn && <button type="button" className={ADD_ROW_BUTTON} onClick={addChecklistFromRow}><span aria-hidden="true">+</span>Checklist</button>}
                    {addLinkOn && <button type="button" className={ADD_ROW_BUTTON} onClick={addLinkFromRow}><span aria-hidden="true">+</span>Link</button>}
                    {addFileOn && <button type="button" className={ADD_ROW_BUTTON} onClick={addFileFromRow}><span aria-hidden="true">+</span>File or image</button>}
                    {addRelationOn && <button type="button" className={ADD_ROW_BUTTON} onClick={addRelationFromRow}><span aria-hidden="true">+</span>Related card</button>}
                  </div>
                </div>
              )}


              {/* Last activity (#967): one line, newest entry of any type. */}
              {lastHistoryEntry && (
                <button
                  type="button"
                  onClick={goToLatestHistory}
                  data-testid="card-last-activity"
                  className="max-sm:min-h-11 self-start max-w-full py-1 text-left text-xs text-fg-tertiary hover:text-fg underline decoration-dotted underline-offset-2 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                >
                  Last activity: {lastActivitySummary(lastHistoryEntry, userDateFormat, people)} ·{" "}
                  <time dateTime={lastHistoryEntry.ts} title={formatDateTimeUser(lastHistoryEntry.ts, currentUser)}>
                    {formatRelativeTime(lastHistoryEntry.ts)}
                  </time>
                  <span className="sr-only">. Go to Comments and history</span>
                </button>
              )}

            </div>
          ) : tab === "children" ? (
            <CardChildrenTab
              onLateFailure={reportActionFailure}
              board={board}
              currentUserId={currentUser?.id}
              cardId={card.id}
              cardTitle={card.title}
              cardColumnName={board.columns.find((c) => c.id === card.column)?.name}
              laterColumns={laterParentColumns(board.columns, card.column)}
              cardArchived={!!card.archived_at}
              canHaveChildren={canHaveChildren}
              lane={(() => { const l = board.swimlanes?.find((x) => x.id === card.swimlane); return l ? { id: l.id, name: l.name } : null; })()}
              state={childrenState}
              remoteSignal={childrenRefreshSignal}
              lastMovedAt={card.children_rollup && "last_moved_at" in card.children_rollup ? card.children_rollup.last_moved_at : null}
              rollup={card.children_rollup ?? null}
              focusChildId={focusChildId}
              userTimezone={userTimezone}
              userDateFormat={userDateFormat}
              onExitToTabs={() => tabRefs.current.children?.focus()}
            />
          ) : tab === "comments" ? (
            <div>
                {/* Outside the thread, so the Comments toggle never hides a failure. */}
                {commentsLoadFailed && <div className="mb-3">{commentsFailure}</div>}
                {/* The Comments toggle in History (#2905) hides the thread without unmounting it, so an edit in progress survives. */}
                <div hidden={!threadShown} data-testid="comment-thread">
                {pendingSections.comments && <SectionSkeleton rows={2} testId="comments-skeleton" />}
                {!pendingSections.comments && !commentsLoadFailed && comments.length === 0 && (
                  <p className="text-xs text-fg-muted italic mb-3">No comments yet.</p>
                )}
                <div className="flex flex-col gap-3 mb-3">
                  {comments.map((c) => {
                    const authorName = c.author ? userDisplayName(c.author) : "Unknown";
                    // An imported comment (#1702) is the importer's; the source's
                    // author name is metadata text, never a user (frontend/CLAUDE.md).
                    const imported = importedNote(c.imported_from_username);
                    // #3700: an edit of theirs left unsaved (the card closed, the session ended, the role dropped).
                    const draftKey = canEditComment(c) ? editDraftKey(currentUser?.id, card.id, c.id) : undefined;
                    const kept = readEditDraft(draftKey);
                    const unsaved = kept && kept.draft.trim() !== (c.body_format === "plain" ? plainToMarkdown(c.body) : c.body).trim() ? kept : null;
                    return (
                      <div key={c.id} data-comment-id={c.id} tabIndex={-1} className="flex gap-2.5 group rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-emphasis">
                        <Avatar user={c.author} size="sm" className="mt-0.5" />
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-1">
                            <span className="text-xs font-semibold text-fg-secondary min-w-0 break-words" title={authorName}>{authorName}</span>
                            <span className="text-xs text-fg-muted shrink-0 whitespace-nowrap" title={formatDateTimeUser(c.created_at, currentUser)}>{formatCommentTime(c.created_at, currentUser)}</span>
                            {imported && (
                              <span className="text-xs text-fg-muted min-w-0 break-words" title={imported}>{imported}</span>
                            )}
                            {c.edited_at && (
                              <span className="text-xs text-fg-muted shrink-0" title={`Edited ${formatDateTimeUser(c.edited_at, currentUser)}`}>edited</span>
                            )}
                            {canDeleteComment(c) && (
                              // #1193: comment DELETE is not on DEMO_ALLOWED_WRITES.
                              // Refuse up front with the fixed lead, never open the
                              // Confirm/Cancel prompt for a delete that cannot succeed —
                              // sub-pattern (B), same as the attachment delete above.
                              demoMode ? (
                                <button
                                  type="button"
                                  aria-disabled="true"
                                  onClick={(e) => e.preventDefault()}
                                  title={`Delete comment. ${DEMO_DELETE_COMMENT_REASON}`}
                                  aria-label={`Delete comment. ${DEMO_DELETE_COMMENT_REASON}`}
                                  className="max-sm:min-h-11 max-sm:min-w-11 ml-auto opacity-40 cursor-not-allowed p-0.5 rounded text-fg-muted focus:outline-none focus:ring-2 focus:ring-danger-emphasis"
                                >
                                  <svg xmlns="http://www.w3.org/2000/svg" className="w-3.5 h-3.5" viewBox="0 0 20 20" fill="currentColor">
                                    <path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" />
                                  </svg>
                                </button>
                              ) : confirmDeleteCommentId === c.id ? (
                                <div className="ml-auto flex flex-col items-end text-xs">
                                  <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
                                  <span className="text-fg-tertiary">Delete this comment?</span>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteComment(c.id)}
                                    disabled={deletingCommentId !== null}
                                    className="max-sm:min-h-11 text-danger hover:text-danger font-medium transition disabled:opacity-40 rounded focus:outline-none focus:ring-2 focus:ring-danger-emphasis"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={cancelCommentDelete}
                                    disabled={deletingCommentId !== null}
                                    className="max-sm:min-h-11 text-fg-secondary hover:text-fg hover:bg-surface-hover px-1 transition disabled:opacity-40 rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                                  >
                                    Cancel
                                  </button>
                                  </div>
                                  {/* Failure slot only (#2232): the question is announced by useConfirmAnnouncement. */}
                                  <p role="status" aria-live="polite" aria-atomic="true" className={commentDeleteError ? "text-xs text-danger mt-1" : "sr-only"}>{commentDeleteError}</p>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  ref={deleteCommentTriggerRef(c.id)}
                                  title="Delete comment"
                                  onClick={() => { setCommentDeleteError(null); setConfirmDeleteCommentId(c.id); }}
                                  className="max-sm:min-h-11 max-sm:min-w-11 ml-auto opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity duration-150 p-0.5 rounded text-fg-muted hover:text-danger hover:bg-surface-active focus:outline-none focus:ring-2 focus:ring-danger-emphasis"
                                  aria-label="Delete comment"
                                >
                                  <svg xmlns="http://www.w3.org/2000/svg" className="w-3.5 h-3.5" viewBox="0 0 20 20" fill="currentColor">
                                    <path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" />
                                  </svg>
                                </button>
                              )
                            )}
                            {/* After Delete, whose ml-auto pushes both to the right (#3136). */}
                            {canComment && canEditComment(c) && editingCommentId !== c.id && confirmDeleteCommentId !== c.id && (
                              <button
                                type="button"
                                onClick={() => setEditingCommentId(c.id)}
                                aria-label="Edit comment"
                                className="max-sm:min-h-11 max-sm:min-w-11 opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity duration-150 px-1 rounded text-xs text-fg-muted hover:text-fg hover:bg-surface-active focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                              >
                                Edit
                              </button>
                            )}
                          </div>
                          {canComment && editingCommentId === c.id ? (
                            <CommentEditForm
                              draftKey={draftKey}
                              comment={c}
                              initialBody={c.body}
                              initialFormat={c.body_format}
                              members={board.members}
                              attachments={attachments}
                              onUploadImage={inlineUploadsOn ? uploadInline("comment") : undefined}
                              onUploadFiles={inlineUploadsOn ? uploadListed : undefined}
                              onDiscardImages={discardInline}
                              removedImageIds={removedInlineIds}
                              onSave={(body) => handleEditComment(c.id, body)}
                              onLateFailure={reportActionFailure}
                              onCancel={() => setEditingCommentId(null)}
                            />
                          ) : (
                          // Plain bodies render exactly as before; markdown ones resolve inline
                          // images against this card's attachments only (#2896).
                          <CommentBody comment={c} attachments={attachments} hidden={linkRemoval.hidden} />
                          )}
                          {unsaved && !canComment && unsaved.draft.trim() !== "" && (
                            <div className="mt-2">
                              <KeptCommentText text={unsaved.draft} kind="edit" onDiscard={() => { panelRef.current?.querySelector<HTMLElement>(`[data-comment-id="${c.id}"]`)?.focus(); writeEditDraft(draftKey, null); setEditingCommentId(null); setKeptDiscards((n) => n + 1); }} />
                            </div>
                          )}
                          {unsaved && canComment && editingCommentId !== c.id && (
                            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-warning-on-tint" data-testid="comment-unsaved-edit">
                              <span>Unsaved edit</span>
                              <button type="button" onClick={() => setEditingCommentId(c.id)} className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 rounded underline text-info focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
                                Resume editing
                              </button>
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                </div>
                {/* #3700: the unsent comment ends the thread, outside it so the Comments toggle never hides it. */}
                {keptComposer && <div className="mb-3">{keptComposer}</div>}
                {/* History under the thread (#2905): one tab for "what was said and what changed". The
                    timeline leaves comments out, since the thread above already lists them. */}
                <h3 className="mt-5 mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">History</h3>
                <ActivityTabPanel
                  boardId={board.id}
                  cardId={card.id}
                  userDateFormat={userDateFormat}
                  user={currentUser}
                  initialPage={historyPage}
                  refreshSignal={refreshSignal + extensionRefreshSignal}
                  onFirstPage={(page) => { if (page.counts) setHistoryCounts(page.counts); }}
                  focusFirstEntry={focusFirstHistoryEntry}
                  onFirstEntryFocused={clearHistoryFocusRequest}
                  excludeGroups={COMMENT_GROUP}
                  shownTypes={historyShownTypes}
                  onShownTypesChange={setHistoryShownTypes}
                  commentCount={commentCount}
                  onOpenBoardHistory={onOpenBoardHistory}
                />
                {canComment && (
                  // Pinned to the bottom of the Comments and history tab (#967 design § 1.4),
                  // so a note can be written without scrolling the thread. The onboarding tour spotlights it (#3183).
                  // The Card tab pins the same draft too (#3198): one state, two boxes.
                  <CardCommentComposer
                    idSuffix="thread"
                    tourStep="comment-composer"
                    className={`sticky -bottom-4 -mb-4 pb-4 ${footerPinned ? "" : "max-sm:pb-[calc(1rem+env(safe-area-inset-bottom))]"} phone-land:static phone-land:mb-0 phone-land:pb-2 pt-2 bg-surface border-t border-line`}
                    value={commentBody}
                    onChange={changeComposer}
                    onSubmit={handleComment}
                    members={board.members}
                    attachments={attachments}
                    onUploadImage={inlineUploadsOn ? uploadComposerImage : undefined}
                    {...composerDiscardProps}
                    onUploadFiles={inlineUploadsOn ? uploadListed : undefined}
                    removedImageIds={removedInlineIds}
                    error={commentError}
                    demoMode={demoMode}
                    demoReason={DEMO_COMMENT_REASON}
                  />
                )}
              </div>
          ) : null}
          {footerInBody && sheetFooter}
          </div>
          {/* Scroll shadows (frame 5): the header stays put while
              the body scrolls (and the footer too, except on the phone sheet's Card and Children tabs, where it ends the body); each fade shows only while there is more
              content on its side. */}
          {bodyShadows.above && (
            <div className="absolute top-0 left-0 right-0 h-6 bg-gradient-to-b from-surface to-transparent pointer-events-none" aria-hidden="true" data-testid="card-body-shadow-top" />
          )}
          {/* Not on Comments: the pinned composer sits at the bottom edge and the fade would cover it. In landscape it is not pinned (#3561). */}
          {bodyShadows.below && !(tab === "comments" && canComment && !phoneLandscape) && (
            <div className="absolute bottom-0 left-0 right-0 h-10 bg-gradient-to-t from-surface to-transparent pointer-events-none" aria-hidden="true" data-testid="card-body-shadow-bottom" />
          )}
        </div>

        {/* On the phone sheet the CardPhoneBar below this box owns the home-indicator inset (it renders whenever this
            composer does: canComment gives it Comment), so the box pads a 4px floor only; padding both doubled the inset (#3530).
            The comment composer pinned at the foot of the Card tab at every size (#3198), over the same
            draft as Comments and history. R focuses it. While the on-screen keyboard is up the chip row and
            the echo line hide; the phone bar stays under it and the key facts stay in the scrolling body. */}
        {tab === "details" && !phoneSheet && !phoneLandscape && keptComposer && (
          <div className="shrink-0 border-t border-line bg-surface px-5 py-2">{keptComposer}</div>
        )}
        {tab === "details" && canComment && (
          <div
            ref={tabComposerRef}
            onFocus={phoneLandscape ? () => setComposerOpen(true) : undefined}
            // iOS sends a blur with no relatedTarget when Post or Attach is tapped: only a move to another element closes it.
            onBlur={phoneLandscape ? (e) => { if (!pressOutsideComposer.current && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) setComposerOpen(false); } : undefined}
            className={!composerShown ? "sr-only" : `shrink-0 border-t border-line bg-surface px-5 ${phoneLandscape ? "pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))]" : `pt-2 pb-2 ${phoneSheet ? "max-sm:pt-0.5 max-sm:pb-1" : "max-sm:pb-[calc(0.5rem+env(safe-area-inset-bottom))]"}`}`}
            data-testid="card-tab-composer"
          >
            <p key={justPosted?.id ?? "none"} role="status" aria-live="polite" aria-atomic="true" className="sr-only">{justPosted ? "Comment posted" : ""}</p>
            {!keyboardUp && !phoneLandscape && (justPosted || latestComment) && (
              <p className="mb-1.5 max-sm:mb-0.5 flex min-w-0 items-baseline gap-1 text-xs text-fg-tertiary" data-testid="card-tab-composer-echo">
                {justPosted ? (
                  <>
                    <span className="shrink-0">Posted · You, just now:</span>
                    <span className="min-w-0 truncate">{justPosted.body}</span>
                    <span className="shrink-0" aria-hidden="true">·</span>
                    <button type="button" onClick={() => { if (selectTab("comments")) showHistoryType("comment"); }} className={`shrink-0 underline text-info rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${phoneSheet ? "max-sm:relative max-sm:z-10 max-sm:h-11 max-sm:-my-3.5 max-sm:inline-flex max-sm:items-center" : "max-sm:min-h-11"} [@media(pointer:coarse)]:min-h-11`}>
                      {commentCount === undefined ? "All comments" : `All ${commentCount} ${commentCount === 1 ? "comment" : "comments"}`}
                    </button>
                  </>
                ) : latestComment ? (
                  <>
                    <span className="max-w-[40%] shrink-0 truncate">{latestComment.author ? userDisplayName(latestComment.author) : "Unknown"}:</span>
                    <span className="min-w-0 truncate">{latestComment.body}</span>
                  </>
                ) : null}
              </p>
            )}
            <CardCommentComposer
              idSuffix="pinned"
              onBusyChange={setComposerUploading}
              compact
              phoneSheet={phoneSheet || phoneLandscape}
              value={commentBody}
              onChange={changeComposer}
              onSubmit={handleComment}
              members={board.members}
              attachments={attachments}
              onUploadImage={inlineUploadsOn ? uploadComposerImage : undefined}
              {...composerDiscardProps}
              onUploadFiles={inlineUploadsOn ? uploadListed : undefined}
              removedImageIds={removedInlineIds}
              error={commentError}
              demoMode={demoMode}
              demoReason={DEMO_COMMENT_REASON}
              buttonLabel="Post"
            />
          </div>
        )}

        {/* Not on Comments and history: its composer is right there, and the bar's height would squeeze a 320 px sheet's scroll area (card-rich-comments 320 px e2e). */}
        {phoneSheet && tab !== "comments" && (
          <CardPhoneBar
            onMove={moveAccess.kind === "can" && !movesPaused ? () => jumpTo("move") : undefined}
            addActions={tab === "details" ? addActions : []}
            onAdd={runAddAction}
            onComment={canComment ? focusComposer : undefined}
          />
        )}

        {/* Footer: pinned, except on the phone sheet's Card and Children tabs, where it ends the scrolling body (#3530). */}
        {!footerInBody && sheetFooter}

        {/* Move popover — position:fixed so the body's overflow-hidden scroll region doesn't clip it; inside panelRef so the focus trap includes it (#1732) */}
        {showMovePopover && !movesPaused && movePopoverAnchor && (
          <div
            ref={movePopoverRef}
            // Marks the open Move popover for Escape and shortcut scoping. Its own move's refusal is reported by its
            // inline role="alert" and mirrored silently by the toast (`sendFromMoveForm`, #3701).
            data-move-popover=""
            data-focus-group={`card-detail-move-${card.id}`}
            className="fixed w-64 overflow-y-auto bg-surface border border-line rounded-lg shadow-xl p-4 z-[60] flex flex-col gap-3 max-sm:[&_button]:min-h-11"
            style={{ top: movePopoverAnchor.top, left: movePopoverAnchor.left, maxHeight: visibleMaxHeight(movePopoverAnchor.top + POPOVER_VIEWPORT_MARGIN) }}
          >
            <p className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary">Move to</p>
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-medium text-fg-secondary">Swimlane</label>
              <SelectDropdown
                options={board.swimlanes.map((s) => ({ value: String(s.id), label: s.name }))}
                value={moveTargetSwimlane !== null ? String(moveTargetSwimlane) : ""}
                onChange={(v) => { setMoveTargetSwimlane(Number(v)); clearMoveFailure(); }}
                disabled={moveForcing}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-medium text-fg-secondary">Column</label>
              <SelectDropdown
                buttonRef={moveColumnRef}
                // MoveStops: a plain column once, a split stage once per sub-column (#1102).
                options={moveChoices(board.columns).map((c) => {
                  // A refused target stays selectable; its reason is the option's description (#2956).
                  const colId = parseMoveChoice(c.value)?.columnId ?? -1;
                  const refused = moveRefusals?.get(colId);
                  // #3198: each column's rules in one short line, even where a column's rules are otherwise hidden: this is the moment of choosing.
                  const rules = moveRules.get(colId);
                  const description = [refused ? forecastFullLabel(refused, canOverride(eligibility)) : "", rules ?? ""].filter(Boolean).join(". ");
                  return { value: String(c.value), label: c.label, ...(description ? { description } : {}) };
                })}
                ariaDescribedBy={`${moveErrorId}-forecast`}
                value={moveTargetColumn === null ? "" : moveTargetGates !== undefined ? `stop:${moveTargetColumn}:${moveTargetGates}` : String(moveTargetColumn)}
                onChange={(v) => {
                  const t = parseMoveChoice(v);
                  if (!t) return;
                  setMoveTargetKey(moveStopKey(board.columns, t));
                  clearMoveFailure();
                }}
                disabled={moveForcing}
              />
            </div>
            {movesBack && <GateReasonField value={gateReason} onChange={setGateReason} disabled={moveForcing || moveSubmitting} />}
            <MoveRefusalNote id={`${moveErrorId}-forecast`} canOverride={canOverride(eligibility)} refusal={moveTargetColumn !== null && !movePopoverError ? moveRefusals?.get(moveTargetColumn) : undefined} emptyOffset="empty:-mb-3" />
            <PlannedMoveWarning text={plannedMoveWarningText(localCard, board.columns.find((c) => c.id === moveTargetColumn && c.id !== localCard.column), firstColumnId(board.columns), todayInTimezone(userTimezone))} />
            <div className="flex flex-col items-start gap-1">
              <p id={moveErrorId} role="alert" className="max-w-full text-xs min-h-4 self-stretch">
                {movePopoverError && <span className="text-danger">{movePopoverError}</span>}
                {movePopoverError && moveRefusal && (
                  <span className="block mt-0.5 text-fg-tertiary">{limitCounts(moveRefusal)}</span>
                )}
                {/* #2571: what the target column still needs, then any WIP "Also:" line. */}
                {movePopoverError && moveEntryRefusal && (
                  <span className="block mt-0.5 text-fg-tertiary" data-testid="move-entry-needs">
                    {entryNeedsLine(moveEntryRefusal.unmet, board.custom_field_definitions)}
                    {(moveEntryRefusal.also?.length ?? 0) > 0 && <span className="block">Also: {moveEntryRefusal.also?.join(" ")}</span>}
                  </span>
                )}
              </p>
              {/* Outside the live region: the link is an action, not part of the announcement (#1772). */}
              {forceHint && <p id={`${moveErrorId}-hint`} className="text-xs text-fg-tertiary">{forceHint}</p>}
              {moveEntryRefusal && canEditContent && (onEntryFillIn || firstUnmetFieldId !== null) && !overrideReasonOpen && (
                <button
                  type="button"
                  onClick={() => {
                    if (onEntryFillIn && moveTargetColumn !== null && moveTargetSwimlane !== null) {
                      // The dialog lists what the refused TARGET column needs and takes focus itself.
                      closeMovePopover(false);
                      onEntryFillIn({
                        cardId: localCard.id, columnId: moveTargetColumn, swimlaneId: moveTargetSwimlane, position: 9999, gatesPassed: moveTargetGates,
                        columnName: moveEntryRefusal.column_name, unmet: moveEntryRefusal.unmet,
                      });
                      return;
                    }
                    if (firstUnmetFieldId === null) return;
                    // Close first: the field's focus must not be taken back by the popover's restore.
                    closeMovePopover();
                    jumpTo(`field:${firstUnmetFieldId}`);
                  }}
                  disabled={moveForcing}
                  className="max-sm:min-h-11 text-xs font-medium text-info underline transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded disabled:opacity-40"
                >Fill in</button>
              )}
              {canForceMove && !overrideReasonOpen && (
                <button
                  ref={overrideLinkRef}
                  type="button"
                  // The assignee basis needs a reason first (#1923).
                  onClick={() => (overrideNeedsReason ? setOverrideReasonOpen(true) : void handleForceMove())}
                  aria-disabled={moveForcing}
                  aria-describedby={moveErrorId}
                  className="max-sm:min-h-11 text-xs text-warning hover:text-warning underline transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
                >{moveForcing ? "Moving anyway…" : overrideLabel(eligibility)}</button>
              )}
              {overrideReasonOpen && overrideNeedsReason && (
                <OverrideReasonForm
                  busy={moveForcing}
                  escapePriority={36.5}
                  onSubmit={(reason) => void handleForceMove(reason)}
                  onCancel={() => {
                    refocusOverride.current = true;
                    setOverrideReasonOpen(false);
                  }}
                />
              )}
            </div>
            {/* One Cancel and one submit at a time: the reason box has its own (#1923). */}
            {!overrideReasonOpen && <div className="sticky -bottom-4 -mb-4 pb-4 pt-1 bg-surface flex gap-3 justify-end">
              <button
                onClick={() => closeMovePopover()}
                disabled={moveForcing}
                className="max-sm:min-h-11 text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded disabled:opacity-40"
              >Cancel</button>
              <button
                ref={moveSubmitRef}
                aria-describedby={forceHint ? `${moveErrorId}-hint` : undefined}
                onClick={handleMoveSubmit}
                disabled={moveForcing || moveSubmitting || moveTargetColumn === null || moveTargetSwimlane === null || moveIsNoop}
                className="max-sm:min-h-11 text-sm font-medium bg-button-primary hover:bg-button-primary-hover text-on-primary px-3 py-1.5 rounded transition disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >{moveSubmitting ? "Moving…" : "Move"}</button>
            </div>}
          </div>
        )}
        </div>
      </div>

      {/* Delete / Archive confirmation overlay */}
      <ModalWrapper
        open={confirmAction !== null}
        onClose={closeCardAction}
        title={confirmAction === "delete" ? "Delete this card?" : "Archive this card?"}
        maxWidth="max-w-sm"
      >
        {confirmAction === "delete" ? (
          <>
            <p className="text-fg-tertiary text-sm mb-5">This cannot be undone.</p>
            <div role="status" aria-live="polite" aria-atomic="true">
              {cardActionError && <p className="text-xs text-danger mb-3">{cardActionError}</p>}
            </div>
            <div className="flex gap-3 justify-end">
              <button onClick={closeCardAction} disabled={cardActionBusy} className="text-fg-secondary text-sm hover:text-fg hover:bg-surface-hover px-3 py-1.5 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded disabled:opacity-40">Cancel</button>
              <button onClick={executeDelete} aria-disabled={cardActionBusy} className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed bg-danger-bg hover:bg-danger-bg-hover text-on-danger text-sm px-4 py-1.5 rounded font-medium transition focus:outline-none focus:ring-2 focus:ring-danger-emphasis">{cardActionBusy ? "Deleting…" : "Delete"}</button>
            </div>
          </>
        ) : confirmAction === "archive" ? (
          <>
            <p className="text-fg-tertiary text-sm mb-5">It will be hidden from the board but can be unarchived from the Archived tab of the Activity drawer.</p>
            <div role="status" aria-live="polite" aria-atomic="true">
              {cardActionError && <p className="text-xs text-danger mb-3">{cardActionError}</p>}
            </div>
            <div className="flex gap-3 justify-end">
              <button onClick={closeCardAction} disabled={cardActionBusy} className="text-fg-secondary text-sm hover:text-fg hover:bg-surface-hover px-3 py-1.5 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded disabled:opacity-40">Cancel</button>
              <button onClick={executeArchive} aria-disabled={cardActionBusy} className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed bg-warning-bg hover:bg-warning-bg-hover text-on-warning text-sm px-4 py-1.5 rounded font-medium transition focus:outline-none focus:ring-2 focus:ring-warning">{cardActionBusy ? "Archiving…" : "Archive"}</button>
            </div>
          </>
        ) : null}
      </ModalWrapper>
    </div>
    </InlineRenameContext.Provider>
  );
}

/** Router navigation inside a router; a bare render with no router (a unit test) keeps an anchor. */
function BackLink({ inRouter, to, children, ...rest }: { inRouter: boolean; to: string; children: React.ReactNode; className: string; "aria-label": string; "data-testid": string; onClick?: React.MouseEventHandler<HTMLAnchorElement> }) {
  return inRouter ? <Link to={to} {...rest}>{children}</Link> : <a href={to} {...rest}>{children}</a>;
}
