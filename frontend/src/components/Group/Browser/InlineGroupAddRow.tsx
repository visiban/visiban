import { useEffect, useRef, useState, type ReactNode } from "react";
import { useEscapeStack } from "../../../hooks/useEscapeStack";
import { isImeComposing } from "../../../utils/imeComposition";
import { MAX_GROUP_LEVEL, levelLabel } from "../../../utils/groupParents";

/** Escape in the inline add row ends it (registry in hooks/useEscapeStack.ts); above the search box's 22. */
const INLINE_ADD_ESCAPE_PRIORITY = 23;

const Kbd = ({ children }: { children: ReactNode }) => (
  <kbd className="text-xs px-1.5 py-0.5 bg-sunken border border-line rounded text-fg-secondary">{children}</kbd>
);

/**
 * The inline "add subgroup" row (#3030), rendered after a tree row. Enter
 * creates and stays for a sibling, Tab indents under the group just created,
 * Esc finishes. Creates run one after another so Tab always has the new
 * group's id; a refused create keeps the text and shows the server's message.
 * `level` is the level the next group lands at.
 */
export default function InlineGroupAddRow({ depth, level, parentName, onCreate, onIndent, onDone }: {
  /** Tree depth of the new row (its parent's depth + 1), for indentation. */
  depth: number;
  level: number;
  parentName: string;
  /** Resolves with null on success, or the message to show. */
  onCreate: (name: string) => Promise<string | null>;
  /** Called after the pending creates settle; false when nothing was created to indent under. */
  onIndent: () => boolean;
  onDone: () => void;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(0);
  const created = useRef(0);
  const atLimit = level >= MAX_GROUP_LEVEL;

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEscapeStack(() => {
    if (document.activeElement !== inputRef.current) return false;
    onDone();
    return true;
  }, INLINE_ADD_ESCAPE_PRIORITY);

  const submit = () => {
    const name = value.trim();
    if (!name) return;
    setValue("");
    setError(null);
    pending.current += 1;
    chain.current = chain.current.then(async () => {
      const message = await onCreate(name);
      pending.current -= 1;
      if (message) {
        // Keep what was typed (unless the user already started a new name) and say why.
        setValue((cur) => cur || name);
        setError(message);
      } else {
        created.current += 1;
      }
    });
  };

  const hintId = "inline-group-add-hint";
  return (
    <div
      role="group"
      aria-label={`New subgroup of ${parentName}`}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 min-h-[34px] [@media(pointer:coarse)]:min-h-11 py-1 pr-3 bg-primary-emphasis/10 text-sm"
      style={{ paddingLeft: `${12 + 24 * depth + 24}px` }}
    >
      <input
        ref={inputRef}
        value={value}
        aria-label={`New subgroup name, under ${parentName}`}
        aria-describedby={hintId}
        placeholder="Subgroup name"
        onChange={(e) => { setValue(e.target.value); setError(null); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !isImeComposing(e)) {
            e.preventDefault();
            submit();
          } else if (e.key === "Tab" && !e.shiftKey) {
            if (atLimit) {
              e.preventDefault();
            } else if (created.current > 0 || pending.current > 0) {
              e.preventDefault();
              void chain.current.then(() => { onIndent(); });
            }
          }
        }}
        className="w-[300px] max-w-full h-7 px-2 bg-surface border border-primary-emphasis ring-2 ring-primary-emphasis rounded text-sm text-fg placeholder:text-fg-muted focus:outline-none"
      />
      <span id={hintId} role="status" className="flex flex-wrap items-center gap-1.5 text-xs text-fg-secondary">
        {atLimit ? (
          <>
            <span className="text-warning-on-tint font-semibold">{levelLabel(level)}</span>
            <span>Tab can&rsquo;t indent further</span>
            <Kbd>Enter</Kbd> create <Kbd>Esc</Kbd> done
          </>
        ) : (
          <>
            <Kbd>Enter</Kbd> create <Kbd>Tab</Kbd> indent <Kbd>Esc</Kbd> done
          </>
        )}
      </span>
      {error && <span role="alert" className="basis-full text-xs text-danger">{error}</span>}
    </div>
  );
}
