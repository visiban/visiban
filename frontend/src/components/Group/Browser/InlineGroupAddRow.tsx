import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useEscapeStack } from "../../../hooks/useEscapeStack";
import { isImeComposing } from "../../../utils/imeComposition";
import { MAX_GROUP_LEVEL, levelLabel } from "../../../utils/groupParents";

/** Escape in the inline add row ends it (registry in hooks/useEscapeStack.ts); above the search box's 22. */
const INLINE_ADD_ESCAPE_PRIORITY = 23;

const Kbd = ({ children }: { children: ReactNode }) => (
  <kbd className="text-xs px-1.5 py-0.5 bg-sunken border border-line rounded text-fg-secondary">{children}</kbd>
);

const Dot = () => <span aria-hidden="true">·</span>;

/**
 * The inline "add subgroup" row (#3030), rendered after a tree row. Enter
 * creates and stays for a sibling, Tab indents under the group just created,
 * Esc finishes. Creates run one after another so Tab always has the new
 * group's id; a refused create keeps the text and shows the server's message.
 * `level` is the level the next group lands at.
 */
export default function InlineGroupAddRow({ depth, level, parentName, value, error, onChange, onSubmit, onTab, onDone }: {
  /** Tree depth of the new row (its parent's depth + 1), for indentation. */
  depth: number;
  level: number;
  parentName: string;
  /** Draft text and error live with the session (useInlineGroupAdd): the row remounts when a create moves it down the tree. */
  value: string;
  error: string | null;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** Tab pressed below the limit: true when it was taken (there is a group to indent under). */
  onTab: () => boolean;
  onDone: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const atLimit = level >= MAX_GROUP_LEVEL;

  // Layout effect: a create can move (remount) this row between two keystrokes, and focus
  // must be back before the next key event, with the caret after what was typed.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEscapeStack(() => {
    if (document.activeElement !== inputRef.current) return false;
    onDone();
    return true;
  }, INLINE_ADD_ESCAPE_PRIORITY);

  const hintId = "inline-group-add-hint";
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={false}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 min-h-[34px] [@media(pointer:coarse)]:min-h-11 py-1 pr-3 bg-primary-emphasis/10 text-sm"
      style={{ paddingLeft: `${12 + 24 * depth + 24}px` }}
    >
      <input
        ref={inputRef}
        value={value}
        aria-label={`New subgroup name, under ${parentName}`}
        aria-describedby={hintId}
        placeholder="Subgroup name"
        onChange={(e) => onChange(e.target.value)}
        // An empty row left behind by Tab or a click elsewhere ends the session, so none is orphaned.
        onBlur={() => { if (!value.trim()) onDone(); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !isImeComposing(e)) {
            e.preventDefault();
            onSubmit();
          } else if (e.key === "Tab" && !e.shiftKey && (atLimit || onTab())) {
            e.preventDefault();
          }
        }}
        className="w-[300px] max-w-full h-7 max-sm:h-11 [@media(pointer:coarse)]:h-11 px-2 bg-surface border border-primary-emphasis ring-2 ring-primary-emphasis rounded text-sm text-fg placeholder:text-fg-muted focus:outline-none"
      />
      <span id={hintId} className="flex flex-wrap items-center gap-1.5 text-xs text-fg-secondary">
        {atLimit ? (
          <>
            <span role="status" className="text-warning-on-tint font-semibold">{levelLabel(level)}</span>
            <span>Tab can&rsquo;t indent further</span>
            <Kbd>Enter</Kbd> create <Dot /> <Kbd>Esc</Kbd> done
          </>
        ) : (
          <>
            <Kbd>Enter</Kbd> create <Dot /> <Kbd>Tab</Kbd> indent <Dot /> <Kbd>Esc</Kbd> done
          </>
        )}
      </span>
      <span role="alert" className={error ? "basis-full text-xs text-danger" : "sr-only"}>{error}</span>
    </div>
  );
}
