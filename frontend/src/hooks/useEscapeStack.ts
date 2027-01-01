import { useEffect, useRef } from "react";
import { isImeComposing } from "../utils/imeComposition";

type EscapeHandler = () => boolean | void;

interface Entry {
  fn: () => boolean | void;
  priority: number;
}

// Module-level registry — shared across all component instances.
// Handlers are stored as stable wrappers around refs so that re-renders
// do not cause churn in the registry.
const registry: Entry[] = [];
let listenerActive = false;

function dispatch(e: KeyboardEvent): void {
  if (e.key !== "Escape") return;
  // Escape cancels an IME composition; it must not also close the modal (#2167).
  if (isImeComposing(e)) return;
  // Fire handlers in descending priority order. The first handler that does
  // NOT return false consumes the event and stops the chain.
  const sorted = [...registry].sort((a, b) => b.priority - a.priority);
  for (const entry of sorted) {
    if (entry.fn() !== false) return;
  }
}

/**
 * Register an escape key handler in the global priority stack.
 *
 * Handlers fire in descending priority order when Escape is pressed.
 * Return `false` to signal "not handled" and allow the next lower-priority
 * handler to run. Any other return value (including void) consumes the event.
 *
 * Priority conventions. This is the authoritative registry (#2710): add a new tier here, and
 * if users can tell the difference, to § Escape order in docs/features/keyboard-shortcuts.md.
 * Do not handle Escape in an element-level onKeyDown (#2826): register here, and when the surface
 * should only act while it holds focus, return `false` unless document.activeElement is inside it.
 *   62 — a visible shared Tooltip (TOOLTIP_ESCAPE_PRIORITY, #3119): dismisses the tooltip only; false while none shows
 *   61.5 — hover or focus content: a card's summary or aging tooltip, column, lane and band-field tooltips, role info, Move card (HoverEscape, #3155): dismisses it only
 *   61 — focused toast in the shared toast region (ToastProvider, #2060); false unless focus is inside it
 *   60 — command palette
 *   59.5 — custom color popover (ColorSwatchPicker, #2095); between the card context menu's 59 and the palette's 60
 *   59 — card context menu, menu and submenu in one entry (CardContextMenu, #2059)
 *   58 — Board Settings member search (BoardSettingsModal, #2036)
 *   57 — inline confirm removing an all-content member's board role (BoardSettingsModal, #1301)
 *   52-56 — Board Settings webhook confirms and one-time-secret guard (WEBHOOK_ESCAPE)
 *   51 — the invite form's board picker (EmailInviteForm)
 *   50 — default for SelectDropdown
 *   50 — also the Links and files image viewer, a modal over the card sheet (IMAGE_VIEWER_ESCAPE_PRIORITY, #2890)
 *   49 — dropdowns in the Board Settings invite panel (BoardSettingsModal)
 *   48 — canceling an in-flight load inside a modal (Import Board sample load)
 *   47 — choice color picker inside Board Settings (ChoiceColorPicker)
 *   45 / 46 — swimlane field and default-team dropdowns (SwimlaneFieldEditRow, SwimlaneDefaultTeamSection)
 *   44 — also a card's unsaved Next action (CardDimensionsSection, #2826): keeps the draft and the sheet;
 *        false unless the field has focus with an unsaved change
 *   44 — also a card's dimension target date (CardDimensionsSection, #3466): reverts to the saved date;
 *        false unless the input has focus
 *   44 — default for text/URL/date custom-field inputs (CustomFieldValueInput, #2036), and the card's due-date
 *        input (CardDetail, #3363): revert to the saved value; false unless the input has focus
 *   43 — card title input (CardDetail) and @-mention popup (MentionTextarea), #2036, and the block-category menus (CardBlockSection, #3020; above the 42 form; register only while open, so they never contend with the title input or the mention popup)
 *   42 — card-detail block, change-date (#1842) and unblock form (CardBlockSection, #1149)
 *   41.6 — the reason box of "Raise to n anyway" in the Set weight hint (CardWeightPrompt, #3663), above the hint's own 41
 *   41.5 — Board Settings "Off track at N flagged cards" input (HealthOffTrackInput, #2826): reverts; false unless focused and edited
 *   41 — above a host at 40: the card-detail custom-field value dropdown (CustomFieldEditRow, #1478), the
 *        Board Settings Find search (BoardSettingsModal; false when the query is empty), the Child cards
 *        turn-off confirm (ChildCardsSettings, #2446; false unless open) and the Admin user actions sheet
 *        (UserActionsSheet)
 *   41 — also the field-set editor's Add field menu and Swimlanes dropdown (FIELD_SET_MENU_ESCAPE_PRIORITY, #2570)
 *   40.9 — Board Settings "Let a card's assignee move it anyway" turn-on confirm (#1923): cancels it, else false
 *   40.8 — field-set editor delete / discard confirms and the nested "Copy a field set" modal (BoardSettingsFieldSetsSection, #2570)
 *   40.75 — Board Settings Card fields "Stop using as a check" confirm (DimensionSettings, #2730): cancels it, else false
 *   40.7 — a choice-row keyboard drag in a Board Settings field editor (SortableChoiceList and, via useSortableFieldDrag, the card-field and swimlane-field lists, #2190): consumed only mid-drag, else false; both share the level because only one drag is active at a time
 *   40.67 — Board Settings "Reset to the board order?" confirm (SwimlaneFieldOrderTarget, #1456): cancels it; consumes Escape while saving
 *   40.66 — Board Settings entry-requirements "Save and block entry?" confirm (SAVE_CONFIRM_ESCAPE_PRIORITY, #2649): cancels it, else false
 *   40.65 — Board Settings entry-requirements discard prompt (BoardSettingsEntryRequirementsSection, #1923): cancels the prompt, else false
 *   40.64 — Board Settings Card fields "Save field" confirm for entry requirements (FIELD_SAVE_CONFIRM_ESCAPE_PRIORITY, #3675): cancels it, else false; consumes Escape while saving
 *   40.63 — Board Settings stale-threshold close prompt (BoardSettingsModal, #3056): cancels the prompt, else false; below the entry-requirements prompt (40.65), which can be open with it
 *   40.6 — Board Settings column-policy discard prompt (BoardSettingsPoliciesSection, #2156): cancels the prompt, else false
 *   40.5 — Board Settings Danger Zone delete confirmation (BoardSettingsModal, #2034): swallowed while the request runs, clears a typed name, else false
 *   40 — modals and overlays
 *   37.5 — parent and child card pickers (PARENT_PICKER_ESCAPE_PRIORITY)
 *   36.5 — the assignee override's reason box in the Move popover and peek sheet (OverrideReasonForm, #1923)
 *   36 — also a child card's Move popover (CHILD_MOVE_ESCAPE_PRIORITY)
 *   35-39 — card-detail overlays: 35 archive/delete and comment-delete confirms, 36 move popover,
 *           37 relation picker (and bulk-add overlay), 38 MR/PR link editor, 39 multi-select value menu
 *   38.5 — Links and files add-link and edit forms, and a row's ⋯ menu (LINKS_FORM_ESCAPE_PRIORITY, #2890); the menu returns false unless open
 *   34.5 / 34.6 — checklist item controls (ChecklistItemControls)
 *   34.3 — the phone card sheet's Add list (CardPhoneBar, #2905): closes it, focus back on Add; false unless open
 *   34 — card-detail inline new-label input (CardDetail, #1972)
 *   33 — RichTextEditor color picker; also the inline editors of the summary's field editor popover (CustomFieldValueInput's
 *        escapePriority there, #2921): the first Escape closes an open menu, or in a text field moves focus to the enclosing
 *        dialog (with debounceMs={0} every keystroke is already the draft, so its "revert" changes nothing); the second
 *        Escape closes the popover (32), dropping the draft
 *   32 — card-face custom-field quick-edit popover (CustomFieldQuickEditPopover, #1856)
 *   31 — RichTextEditor edit-mode cancel
 *   30.7 — the Children tab's child board preview well (ChildBoardPreview, #2826): false unless focus is inside it
 *   30.6 — the reason box of "Raise to n anyway" under the Weight field (InlineOverride, #3663): mounted only while open
 *   30.5 — field set Maximize layer (FieldSetBlocks, #2570)
 *   30.4 — the Children tab's scoped board (CardChildrenTab, #2209, #2370)
 *   30.2 — a card row expanded in place in the Analytics column drawer (FlowDrillDrawer, #2765): collapses it, focus back on its row
 *   30 — side panels (card detail)
 *   28 — the number filter's operator menu (NumberFilterEditor)
 *   27 — saved-filter name input (FilterPanel, SavedFiltersDropdown)
 *   26 — Filter panel open editor; menus nested in a board popover (Lane filters, Lane order)
 *   25 — dropdowns (SelectDropdown, FilterBar, BulkActionToolbar) — via useDropdownEscape
 *   25 — also the "Lanes are sorted" prompt on a lane's reorder handle (LANE_SORTED_PROMPT_ESCAPE_PRIORITY, #2701); false unless open
 *   24.5 — the Filter bar's chip editor popover (FilterChipEditor, #2741): under a dropdown inside it (25)
 *   24 — the Lane order phone sheet (LaneOrderControl)
 *   23 — the Groups page's inline add-subgroup row (INLINE_ADD_ESCAPE_PRIORITY, #3030): finishes it; false unless the row's input has focus
 *   22 — the Groups page search box (GROUPS_SEARCH_ESCAPE_PRIORITY, #3029): clears the query; false unless the box has focus and text
 *   23 — a card, column or lane drag in progress (BOARD_DRAG_ESCAPE_PRIORITY, BoardView): consumed so the page-level 0 does not navigate back while dnd-kit cancels the drag; false unless dragging
 *   22 — a lane picked up with Space on its reorder handle (LANE_PICKUP_ESCAPE_PRIORITY, useLaneReorder, #2701): puts it back; false unless a lane is picked up
 *   21 — inline board text fields (add-card, column/swimlane/board rename, search) — via useInlineEditEscape (#1860)
 *   20.5 — the Matrix cell panel (DimensionMatrixPeek, #2826): false unless focus is inside it
 *   20 — inline confirmation dialogs (bulk delete confirm), the navigation drawer (NavDrawer)
 *        and the connection status popover
 *   19.5 — Activity drawer filter popover (BoardActivityDrawer, #2316): returns false unless open
 *   19.4 — the reason box of "Unarchive anyway" in the drawer's Archived tab (InlineOverride, #3663): mounted only while open
 *   19 — Activity drawer, Recent and Archived tabs (BoardActivityDrawer, #2274): non-modal from lg up, so below dropdowns, the View menu, inline fields and the bulk-delete confirm
 *   18 — movement-history slide-in (above the view-toggle's 15, below menus and dropdowns at 25)
 *   16 — a one-time "Moved here" note (MovedHereNote, #3127): dismisses it; below every open menu, drawer and dialog, above the view toggle
 *   15 — view-toggle navigation (analytics → summary → board)
 *   14 — Children mode grid on the board (ChildrenModeView, #2370): leaves the grid, below the View menu's 25
 *   13 — a column header's quick filter (ColumnFilterChip, #3174, #3652): clears it; false while focus is in a menu, dialog or field
 *   12 — focus mode (single-swimlane focus — above selection-clear, below view-toggle)
 *   10 — selection state (multi-card selection)
 *    0 — page-level navigation (board → referrer, group → referrer)
 *
 * The handler is registered on mount and removed on unmount, so the active
 * set of handlers naturally reflects what is currently rendered.
 */
export function useEscapeStack(fn: EscapeHandler, priority: number): void {
  const fnRef = useRef<EscapeHandler>(fn);
  // Keep the ref current without re-running the effect on every render.
  fnRef.current = fn;

  useEffect(() => {
    const entry: Entry = { fn: () => fnRef.current(), priority };
    registry.push(entry);
    if (!listenerActive) {
      document.addEventListener("keydown", dispatch);
      listenerActive = true;
    }
    return () => {
      const idx = registry.indexOf(entry);
      if (idx !== -1) registry.splice(idx, 1);
      if (registry.length === 0) {
        document.removeEventListener("keydown", dispatch);
        listenerActive = false;
      }
    };
  // priority is the only dep — fn stays current via fnRef.
  }, [priority]);
}
