import HelpLink from "../Common/HelpLink";
import { Fragment, useEffect, useRef } from "react";
import { useOverflowFade } from "../../hooks/useOverflowFade";
import ModalWrapper from "../shared/ModalWrapper";
import { giveWayOrderNote } from "../../hooks/useToolbarGiveWay";
import { formatShortcut, isMacPlatform } from "../../utils/platform";
import { useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";

interface Props {
  onClose: () => void;
  onRestartTour?: () => void;
  /** Whether the Issue Board Lens view is available on this board — controls
   * whether the `L` row is shown in Board view. Defaults to false so other
   * call sites (outside a board with a lens connection) are unaffected. */
  showLens?: boolean;
  /** Whether the help opened on a board (#2473). Off a board the board
   * sections are replaced by a box saying they appear on a board. The shell
   * opens this overlay off a board; BoardView opens it on one. */
  onBoard?: boolean;
  /** The viewer may open board settings (board admin): lists ⌘, (#3100). Absent means no, so the row is hidden. */
  canOpenSettings?: boolean;
  /** The viewer meets the board's export threshold: lists ⌘⇧E. Absent means no, so the row is hidden. */
  canExport?: boolean;
  /** The board offers more than one View › Show as mode, on a desktop: lists M (#3125). Absent means no, so the row is hidden. */
  canSwitchShowAs?: boolean;
  /** The board's cards can have children (#3288): lists the Card Children tab and Children mode sections. Absent means no. */
  hasChildrenMode?: boolean;
  /** The board offers the Matrix layout (#3288; the same signal as BoardView's `matrixAvailable`): lists the Matrix section. Absent means no. */
  hasMatrix?: boolean;
  /** The board offers Relations view (#1387): lists its section. Absent means no. */
  hasRelations?: boolean;
}

interface ShortcutRow {
  key: string;
  /** A sequential chord (press, release, press — e.g. `G` then `U`), as
   * opposed to a simultaneous combo like ⌘K. Renders as separate <kbd>
   * chips joined by "then" so it can't be mistaken for one; omit for a
   * single key or simultaneous modifier chord, which render as before. */
  sequence?: string[];
  description: string;
  /** The key is a character with Shift (Shift+A), so the "Single-key shortcuts" setting covers it (#3615). */
  shifted?: boolean;
}

/** A row the "Single-key shortcuts" setting turns off: one plain character, or a sequence of them. */
const isSingleKeyRow = ({ key, sequence, shifted }: ShortcutRow) => !!sequence || !!shifted || /^[A-Z/.?[]$/.test(key);

interface ShortcutSection {
  heading: string;
  rows: ShortcutRow[];
  /** A qualifier that applies to the whole section, shown under its table. */
  note?: string;
  /** The same, while single-key shortcuts are off: a note that names a letter key would advertise it (#3615). */
  noteWithoutSingleKeys?: string | null;
  /** Listed only where the board offers this mode or tab (#3288). */
  requires?: "children" | "matrix" | "relations";
}

// The global keys (#2473): bound by the shell on every signed-in page, so they
// lead the help wherever it opens.
const globalShortcutSection = (): ShortcutSection => ({
  heading: "Everywhere",
  rows: [
    { key: formatShortcut({ mod: true, key: "K" }), description: "Search boards and groups" },
    { key: "[", description: "Open or close the navigation drawer" },
    { key: "G U", sequence: ["G", "U"], description: "Open the account menu" },
    { key: "?", description: "Show this help" },
    { key: "Esc", description: "Close the topmost menu, panel or dialog; go back when nothing is open" },
  ],
});

// Grouped by surface (#2710), so a key that means different things in two places
// is read next to the place it applies to. Imperative-tone descriptions start with
// a verb so each row reads as a command. docs/features/keyboard-shortcuts.md carries
// the same groups; change both together.
function buildSections({ showLens, canOpenSettings, canExport, canSwitchShowAs, hasChildrenMode, hasMatrix, hasRelations }: { showLens: boolean; canOpenSettings: boolean; canExport: boolean; canSwitchShowAs: boolean; hasChildrenMode: boolean; hasMatrix: boolean; hasRelations: boolean }): ShortcutSection[] {
  const shiftEnter = formatShortcut({ shift: true, key: "Enter" });
  const modEnter = formatShortcut({ mod: true, key: "Enter" });
  const otherViews = [...(hasChildrenMode ? ["Children view"] : []), ...(hasMatrix ? ["Matrix view"] : []), ...(hasRelations ? ["Relations view"] : [])];
  const sections: ShortcutSection[] = [
    {
      heading: "Board views",
      rows: [
        { key: "B", description: "Switch to Board view" },
        { key: "S", description: "Switch to Summary view" },
        { key: "H", description: "Open full history" },
        { key: "A", description: "Switch to Analytics view" },
        ...(showLens ? [{ key: "L", description: "Switch to Lens view" }] : []),
        // M does nothing on a board that offers only Cards (#3285), so the row is hidden then.
        ...(canSwitchShowAs && (hasChildrenMode || hasMatrix || hasRelations) ? [{ key: "M", description: `Switch Show as (${["Cards", ...(hasChildrenMode ? ["Children"] : []), ...(hasMatrix ? ["Matrix"] : []), ...(hasRelations ? ["Relations"] : [])].join(", ")})` }] : []),
      ],
    },
    {
      heading: "Board",
      rows: [
        { key: "/", description: "Focus the search box" },
        { key: "F", description: "Toggle the filter bar" },
        { key: "E", description: "Collapse or expand everything" },
        { key: "C", description: "Collapse or expand the hovered swimlane" },
        { key: "J", description: "Go to the next lane" },
        { key: "K", description: "Go to the previous lane" },
        { key: "Y", description: "Toggle the Archived tab of the Activity drawer" },
        { key: ".", description: "Open the Board actions menu (Rename board, Board settings, Export board, Full history, Keyboard shortcuts, as your role allows)" },
        ...(canOpenSettings ? [{ key: formatShortcut({ mod: true, key: "," }), description: "Open board settings" }] : []),
        { key: formatShortcut({ mod: true, shift: true, key: "L" }), description: "Switch card layout (compact / expanded)" },
        { key: formatShortcut({ mod: true, key: "\\" }), description: "Toggle the activity drawer" },
        ...(canExport ? [{ key: formatShortcut({ mod: true, shift: true, key: "E" }), description: "Export the board" }] : []),
        { key: "Space + drag", description: "Pan the board" },
      ],
      // #3179: one source with the hook that takes the steps.
      note: giveWayOrderNote(),
    },
    {
      heading: "Cards",
      rows: [
        // #3139: on a focused card on the board (not on phones, in Children mode or the Matrix).
        { key: "↑ / ↓", description: "Go to the card above or below, continuing into the next lane" },
        { key: "← / →", description: "Go to the card beside it in the previous or next column" },
        { key: "Home / End", description: "Go to the first or last card in its column and lane" },
        { key: "Enter / Space", description: "Open the focused card's detail panel" },
        { key: formatShortcut({ shift: true, key: "A" }), shifted: true, description: "Show the card's recent activity, while its summary is open on hover" },
        { key: `Shift+click / ${shiftEnter}`, description: "Open the focused or clicked card's editable summary" },
        { key: `Menu / ${formatShortcut({ shift: true, key: "F10" })}`, description: "Open the focused card's action menu" },
        { key: "V", description: "Open the focused card's Move to… menu" },
        { key: "R", description: "In an open card, put the cursor in the comment box" },
        { key: "V", description: "In an open card, open the Move list from the column button" },
        { key: "Esc", description: "In an open card, cancel the open edit or prompt, then close the card" },
        { key: modEnter, description: "In the override reason box, submit the reason" },
        { key: modEnter, description: "In the bulk-add checklist box, add the items" },
      ],
      note: `Arrows, Home, End and V act on a focused card on the board, not on phones${otherViews.length > 1 ? `, in ${otherViews.slice(0, -1).join(", ")} or ${otherViews[otherViews.length - 1]}` : otherViews.length === 1 ? ` or in ${otherViews[0]}` : ""}. While a card has focus, the arrows go from card to card instead of scrolling the board. A screen reader in browse mode keeps these keys; switch to focus mode.`,
      noteWithoutSingleKeys: `Arrows, Home and End act on a focused card on the board, not on phones${otherViews.length > 1 ? `, in ${otherViews.slice(0, -1).join(", ")} or ${otherViews[otherViews.length - 1]}` : otherViews.length === 1 ? ` or in ${otherViews[0]}` : ""}. While a card has focus, the arrows go from card to card instead of scrolling the board. A screen reader in browse mode keeps these keys; switch to focus mode.`,
    },
    {
      heading: "Filters",
      rows: [
        { key: "↑ / ↓", description: "In the Filter panel, move between rows" },
        { key: "Enter / →", description: "Open the focused field's editor" },
        { key: "←", description: "Close the editor and return to its row" },
        { key: "Enter", description: "In the panel's search box, add the first match and keep the panel open" },
        { key: shiftEnter, description: "In the panel's search box, add the first match and close the panel" },
        { key: "F", description: "On a panel row or switch, toggle the filter bar" },
        { key: "Esc", description: "Close the editor, then clear the search, then close the panel" },
        { key: "Delete / Backspace", description: "On an Active row in the panel, remove that filter" },
        { key: "Tab", description: "Move between filter-bar chips; Delete or Backspace removes one" },
      ],
    },
    {
      heading: "Lane order and board switcher",
      rows: [
        { key: "↑ / ↓", description: "Move through the fields or boards listed" },
        { key: "Enter", description: "Choose the highlighted field or board" },
        { key: "Esc", description: "Close and return to the button that opened it" },
      ],
    },
    {
      // #2701 — on a lane's reorder handle (board admins).
      heading: "Reorder lanes (on a lane's handle)",
      rows: [
        { key: `${formatShortcut({ alt: true, key: "↑" })} / ${formatShortcut({ alt: true, key: "↓" })}`, description: "Move lane up or down" },
        { key: `${formatShortcut({ alt: true, shift: true, key: "↑" })} / ${formatShortcut({ alt: true, shift: true, key: "↓" })}`, description: "Move lane to top or bottom" },
        { key: "Space", description: "Pick up, then ↑ / ↓ to move and Space to drop" },
        { key: "Esc", description: "Cancel a pick-up and put the lane back" },
        { key: "↑ / ↓", description: "Go to the next lane's handle" },
        { key: "P", description: "Pin or unpin lane (only while a sort is on)" },
      ],
    },
    {
      // #2905: keys inside an open card; none fire while a text field has focus.
      heading: "Card sheet",
      rows: [
        { key: formatShortcut({ alt: true, key: "↑" }), description: "Open the previous card" },
        { key: formatShortcut({ alt: true, key: "↓" }), description: "Open the next card" },
        // #2895: Links and files.
        { key: formatShortcut({ alt: true, key: "L" }), description: "Add a link" },
        { key: formatShortcut({ alt: true, key: "U" }), description: "Upload a file" },
        { key: formatShortcut({ alt: true, key: "P" }), description: "On a focused link or file, pin or unpin it" },
        { key: "F2", description: "On a focused link or file, rename it" },
        { key: "← →", description: "On the section chips, move between sections" },
      ],
    },
    {
      heading: "Card Children tab",
      requires: "children",
      rows: [
        { key: "↑ ↓ ← →", description: "Move between child cards" },
        { key: "Home / End", description: "First or last card in the column" },
        { key: "Enter", description: "On a child card, open its board preview in place" },
        { key: "E", description: "Expand or collapse all previews" },
        { key: "O", description: "Inside a preview, open that board" },
        { key: "Esc", description: "Close the preview and return to the row that opened it" },
      ],
    },
    {
      heading: "Children view",
      requires: "children",
      rows: [
        { key: "↑ ↓ ← →", description: "Move between parents and children" },
        { key: "Home / End", description: "First or last cell in the row; add Ctrl for the whole grid" },
        { key: shiftEnter, description: "On a parent row, open the parent card" },
        { key: "Esc", description: "Leave the grid" },
      ],
      note: "E, C, F, /, J and K do nothing in Children view.",
      noteWithoutSingleKeys: null,
    },
    {
      heading: "Matrix view",
      requires: "matrix",
      rows: [
        { key: "↑ ↓ ← →", description: "Move between cells" },
        { key: "Home / End", description: `First or last cell in the row; add ${isMacPlatform() ? "⌘ or Ctrl" : "Ctrl"} for the whole grid` },
        { key: "Page Up / Page Down", description: "Move ten rows" },
        { key: "Enter / Space", description: "Open the cell's detail" },
      ],
    },
    {
      heading: "Relations view",
      requires: "relations",
      rows: [
        { key: "↑ ↓ ← →", description: "Move between cards on the map" },
        { key: "Home / End", description: "First or last card on the map" },
        { key: "Enter / Space", description: "Open the focused card" },
      ],
      note: "E, C, F, /, J and K do nothing in Relations view.",
      noteWithoutSingleKeys: null,
    },
    {
      heading: "History view",
      rows: [
        { key: "↑ / ↓", description: "Move between history rows" },
        { key: "Enter", description: "Open the focused row's detail" },
      ],
    },
    {
      heading: "Command palette",
      rows: [
        { key: "→ / ←", description: "Show a card result's actions / go back" },
        { key: modEnter, description: "Open a board result in a new tab" },
      ],
    },
    {
      // #3029: the Groups page (/groups).
      heading: "Groups page",
      rows: [
        { key: "/", description: "Search groups" },
        { key: "↑ ↓", description: "Move between groups" },
        { key: "→ ←", description: "Expand or collapse a group, or go to its first subgroup or its parent" },
        { key: "Home / End", description: "First or last group" },
        { key: "Enter", description: "Open the selected group" },
        { key: "S", description: "Star or unstar the selected group" },
        { key: "N", description: "Add a subgroup under the selected group, in a row of the tree (group admins)" },
        { key: "M", description: "Move the selected group to another parent (group admins)" },
        { key: formatShortcut({ mod: true, key: "Z" }), description: "Undo a group move, while its toast is showing" },
        { key: "Esc", description: "In the search box, clear the search; in the add row, finish" },
      ],
    },
  ];
  // #3288: Children, Matrix and Relations sections appear only where the board offers that mode or tab.
  return sections.filter((sec) => sec.requires === undefined || { children: hasChildrenMode, matrix: hasMatrix, relations: hasRelations }[sec.requires]);
}

const headingId = (heading: string) => `shortcuts-${heading.toLowerCase().replace(/ /g, "-")}`;

export default function KeyboardShortcutsOverlay({ onClose, onRestartTour, showLens = false, onBoard = true, canOpenSettings = false, canExport = false, canSwitchShowAs = false, hasChildrenMode = false, hasMatrix = false, hasRelations = false }: Props) {
  const singleKeys = useSingleKeyShortcuts();
  const allSections = [globalShortcutSection(), ...(onBoard ? buildSections({ showLens, canOpenSettings, canExport, canSwitchShowAs, hasChildrenMode, hasMatrix, hasRelations }) : [])];
  const sections = singleKeys ? allSections : allSections
    .map((sec) => ({ ...sec, rows: sec.rows.filter((row) => !isSingleKeyRow(row)), note: sec.noteWithoutSingleKeys === undefined ? sec.note : sec.noteWithoutSingleKeys }))
    .filter((sec) => sec.rows.length > 0);
  const listRef = useRef<HTMLDivElement>(null);
  const { moreBelow, onScroll } = useOverflowFade(listRef, [onBoard, showLens]);
  // An overflowing list takes focus so arrows and Page Down scroll it (#1455). This effect
  // runs after ModalWrapper's (a child's), which focused the panel.
  useEffect(() => {
    const el = listRef.current;
    if (el && el.scrollHeight > el.clientHeight) el.focus();
  }, []);
  return (
    <ModalWrapper open={true} onClose={onClose} title="Keyboard shortcuts" maxWidth="max-w-md" noPadding panelClassName="max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] min-h-0">
      {/* Only the list scrolls, so the title and Close stay on screen. */}
      <div
        ref={listRef}
        onScroll={onScroll}
        tabIndex={0}
        role="region"
        aria-label="Shortcut list"
        className="min-h-0 flex-1 relative overflow-y-auto scroll-pb-8 px-6 pb-6 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
      >
      <div className="flex flex-col gap-4">
        {sections.map(({ heading, rows, note }) => (
          <section key={heading}>
            <h3 id={headingId(heading)} className="text-xs font-medium text-fg-tertiary uppercase tracking-wide mb-1.5">
              {heading}
            </h3>
            <table className="w-full text-sm" aria-labelledby={headingId(heading)}>
              <tbody className="divide-y divide-line">
                {rows.map(({ key, sequence, description }) => (
                  <tr key={`${heading}-${description}`}>
                    <th scope="row" className={`py-2 pr-4 text-left font-normal ${sequence ? "w-28" : "w-24"}`}>
                      {sequence ? (
                        <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5">
                          {sequence.map((k, i) => (
                            <Fragment key={`${k}-${i}`}>
                              {i > 0 && <span className="text-fg-tertiary text-xs">then</span>}
                              <kbd className="inline-block bg-surface-hover text-fg text-xs font-mono px-1.5 py-0.5 rounded border border-line-strong">
                                {k}
                              </kbd>
                            </Fragment>
                          ))}
                        </span>
                      ) : (
                        <kbd className="inline-block bg-surface-hover text-fg text-xs font-mono px-1.5 py-0.5 rounded border border-line-strong">
                          {key}
                        </kbd>
                      )}
                    </th>
                    <td className="py-2 text-fg-secondary">{description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {note && <p className="pt-1.5 text-xs text-fg-tertiary">{note}</p>}
          </section>
        ))}
        <p className="text-xs text-fg-tertiary" data-testid="single-key-setting-hint">
          {singleKeys
            ? "To turn off shortcuts that use a single key, such as F or /, open Settings and choose Behavior."
            : "Single-key shortcuts are off, so they aren't listed. To turn them on, open Settings and choose Behavior."}
        </p>
        <p className="text-xs">
          <HelpLink topic="shortcuts" variant="text" />
        </p>
        {!onBoard && (
          <div className="rounded-md border border-line bg-sunken px-3 py-2.5 text-sm text-fg-secondary">
            <p className="font-medium text-fg">Board shortcuts.</p>
            <p>Filtering, moving cards and switching views have their own keys. Open a board to see them here.</p>
          </div>
        )}
      </div>
      {onRestartTour && (
        <>
          <div className="my-3">
            <div className="h-px bg-sunken" />
            <div className="h-px bg-surface-active/50" />
          </div>
          <button
            onClick={onRestartTour}
            className="flex items-center gap-2 text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover w-full px-2 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M13.5 8A5.5 5.5 0 1 1 8 2.5" strokeLinecap="round"/>
              <polyline points="8,1 8,4 11,4" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            Restart tour
          </button>
        </>
      )}
        {moreBelow && (
          <div aria-hidden="true" className="sticky -bottom-6 -mt-8 h-8 bg-gradient-to-t from-surface to-transparent pointer-events-none" />
        )}
      </div>
    </ModalWrapper>
  );
}
