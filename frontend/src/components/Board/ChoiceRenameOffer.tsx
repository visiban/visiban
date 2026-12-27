import { useEffect, useId, useRef, useState } from "react";
import { getChoiceUsage } from "../../api/boards";
import type { ChoiceUsage } from "../../types";
import type { ChoiceRename } from "../../utils/choiceRenames";

interface Props {
  boardId: number;
  fieldId: number;
  /** What the choices are: a check's settings (#3489), or the board's classes of service and their limits (#1103). */
  kind?: "check" | "class";
  renames: ChoiceRename[];
  blocked: ChoiceRename[];
  /** Whether Save updates the cards that hold an old name. */
  checked: boolean;
  onChange: (next: boolean) => void;
}

const COPY = {
  check: {
    kept: "A renamed choice keeps its setting. ",
    stale: "Cards that hold the old name read as open unless you update them. ",
    removed: "Removing a choice drops its setting.",
    unchecked: "Cards that hold the old name will read as open until their value is updated.",
  },
  class: {
    kept: "A renamed class keeps its column limits. ",
    stale: "",
    removed: "Removing a class removes its limits.",
    unchecked: "Cards that hold the old name will be in no class, and the class's column limits will be removed.",
  },
};

function countText({ cards, archived_cards }: Pick<ChoiceUsage, "cards" | "archived_cards">): string {
  const live = `${cards} ${cards === 1 ? "card" : "cards"}`;
  return archived_cards > 0 ? `${live} and ${archived_cards} archived ${archived_cards === 1 ? "card" : "cards"}` : live;
}

/**
 * Under the choices of a dimension or of the board's class of service field: what a rename does to a choice's setting, how many cards hold each name being changed, and whether Save updates
 * them (#3489). The counts come from the server because archived cards are not on the board, and are
 * read once, when the first rename appears. Keep it mounted while the editor is open: it renders
 * nothing until then, and its status line is announced only if the region was already there.
 */
export default function ChoiceRenameOffer({ boardId, fieldId, kind = "check", renames, blocked, checked, onChange }: Props) {
  const id = useId();
  const copy = COPY[kind];
  const [usage, setUsage] = useState<ChoiceUsage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const needed = renames.length + blocked.length > 0;

  useEffect(() => {
    if (!needed || usage || failed) return;
    let live = true;
    void (async () => {
      try {
        const next = (await getChoiceUsage(boardId, fieldId)).choices;
        if (live) setUsage(next);
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => { live = false; };
  }, [needed, usage, failed, boardId, fieldId]);

  const usageOf = (name: string) => usage?.find((u) => u.choice === name) ?? { cards: 0, archived_cards: 0 };
  const held = (name: string) => usageOf(name).cards + usageOf(name).archived_cards;
  const total = renames.reduce((sum, r) => sum + held(r.from), 0);
  // Without a count the choice still matters, so the offer stays.
  const offered = renames.length > 0 && (failed || total > 0);
  const blockedInUse = blocked.filter((r) => failed || held(r.from) > 0);

  // A class keeps its limits only when its cards move to the new name with it (#1103).
  const kept = kind === "class" && offered && !checked ? "" : copy.kept;

  let status = "";
  if (needed && failed) status = "Couldn't count the affected cards.";
  else if (needed && !usage) status = "Counting cards…";
  else if (total > 0) status = `${total} ${total === 1 ? "card holds" : "cards hold"} a name you changed.`;
  // The per-name warnings below are not in a live region, so the status line says it too.
  if (blockedInUse.length > 0 && (usage || failed)) status = [status, "Some cards won't be updated."].filter(Boolean).join(" ");

  return (
    <div className="text-xs text-fg-secondary">
      {/* The offer says what happens to the old name's cards, so the helper does not say it twice. */}
      <p className="text-fg-muted mb-1.5">
        {kept}{offered ? "" : copy.stale}{copy.removed}
      </p>
      <div className="flex flex-wrap items-center gap-2 mb-1.5 empty:mb-0">
        <p ref={statusRef} tabIndex={-1} id={`${id}-status`} role="status" aria-live="polite" aria-atomic="true" className="rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">{status}</p>
        {needed && failed && (
          <button type="button" onClick={() => {
            // Retry removes itself, so focus moves to the line that reports the new count first.
            statusRef.current?.focus();
            setFailed(false);
          }} className="text-info underline hover:no-underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">Retry</button>
        )}
      </div>
      {offered && (
        <div className="mb-1.5">
          <ul className="mb-1 space-y-0.5">
            {renames.map((r) => (
              <li key={r.from} className="break-words">
                {r.from} → {r.to}{usage ? `: ${countText(usageOf(r.from))}` : ""}
              </li>
            ))}
          </ul>
          <label className="flex items-center gap-2 py-1 max-sm:min-h-11 text-fg cursor-pointer">
            <input
              type="checkbox"
              checked={checked}
              aria-describedby={`${id}-status${checked ? "" : ` ${id}-warning`}`}
              onChange={(e) => onChange(e.target.checked)}
              className="w-4 h-4 shrink-0 rounded accent-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            />
            Update these cards to the new name
          </label>
          {!checked && (
            <p id={`${id}-warning`} className="text-warning">{copy.unchecked}</p>
          )}
        </div>
      )}
      {usage || failed ? blockedInUse.map((r) => (
        <p key={r.from} className="mb-1.5 text-warning break-words">
          Cards holding “{r.from}” won't be updated: “{r.to}” is already in use on this field.
        </p>
      )) : null}
    </div>
  );
}
