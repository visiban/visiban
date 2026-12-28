import HelpLink from "../Common/HelpLink";
import { useEffect, useId, useRef, useState } from "react";
import type { SampleBoardInclude, SampleBoardSummary } from "../../types";
import { focusSurvivor } from "../../utils/focusSurvivor";
import { samplePairInfo } from "../../utils/groupBundleCopy";
import { ChevronDownIcon } from "../Layout/shellIcons";

export type SampleListState = "loading" | "ready" | "unavailable";

export interface SampleFocusRequest {
  id: string;
  /** Bumped per request so asking for the same card twice still fires. */
  n: number;
}

interface Props {
  samples: SampleBoardSummary[];
  listState: SampleListState;
  /** The sample being fetched, or the one whose fetch failed. */
  pending: { id: string; status: "loading" | "error" } | null;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onSelect: (sample: SampleBoardSummary) => void;
  onRetryList: () => void;
  /** Move focus to a card (after Change, a canceled load, or a failed load). */
  focusRequest: SampleFocusRequest | null;
  /** Holds every card still (a group import is running); the cards stay focusable. */
  disabled?: boolean;
  /** "Have a file? Go to upload" (#2978): the setups push the dropzone below the fold. */
  onGoToUpload: () => void;
}

/** A recipe's parts are phrases that hold commas themselves, so each ends as a sentence. */
const asSentences = (parts: string[]) => parts.map((p) => `${p}.`).join(" ");

const INCLUDE_LABELS: Record<SampleBoardInclude, string> = {
  labels: "Labels",
  checklists: "Checklists",
  comments: "Comments",
  history: "History",
};

// Tailwind's `min-[560px]` below: under it the grid is one column and the
// collapsed view shows 3 samples instead of 4 (#1452).
const NARROW_QUERY = "(max-width: 559px)";

function useIsNarrow(): boolean {
  const read = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(NARROW_QUERY).matches;
  const [narrow, setNarrow] = useState(read);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

function IncludesBadges({ includes }: { includes: SampleBoardInclude[] }) {
  return (
    <div role="group" aria-label="Includes" className="flex flex-wrap gap-1 mt-1.5 first:mt-0">
      {includes.map((inc) => (
        <span key={inc} className="text-xs text-fg-tertiary border border-line rounded px-1.5 py-0.5">
          {INCLUDE_LABELS[inc]}
        </span>
      ))}
    </div>
  );
}

/**
 * The "Start from a sample" section of the Import Board modal (#1452).
 *
 * When the list has recipes (#2978) they come first, as "Set up for a job", and every other sample waits behind
 * "Show N other samples". Without any, the list is one collapsible grid.
 *
 * Self-contained on purpose — it takes `onSelect` and owns no import logic — so
 * user-defined templates (#442) can add an entry point beside it. It is named
 * "sample", not "template", because `BoardTemplate` is a different concept.
 *
 * The cards form one roving Tab stop (arrow keys move, Enter/Space select).
 * Each card's only focusable element is its button; clicking anywhere else on
 * the card is a pointer shortcut for that button.
 */
export default function SampleGallery({
  samples,
  listState,
  pending,
  expanded,
  onExpandedChange,
  onSelect,
  onRetryList,
  focusRequest,
  disabled = false,
  onGoToUpload,
}: Props) {
  const narrow = useIsNarrow();
  const cols = narrow ? 1 : 2;
  const collapsedCount = narrow ? 3 : 4;
  const recipes = samples.filter((s) => s.recipe);
  const hasRecipes = recipes.length > 0;
  // Everything outside "Set up for a job": the whole list when there are no recipes.
  const others = hasRecipes ? samples.filter((s) => !s.recipe) : samples;
  const alwaysShown = hasRecipes ? 0 : collapsedCount;
  const canCollapse = others.length > alwaysShown;
  const visibleOthers = expanded || !canCollapse ? others : others.slice(0, alwaysShown);
  // One roving Tab stop crosses both sections, in this order.
  const visible = [...recipes, ...visibleOthers];

  const [activeId, setActiveId] = useState<string | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const toggleRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  // A card to focus once it is rendered (it may first need the list expanded).
  const wantFocus = useRef<string | null>(null);
  const cardId = useId();
  const othersHeadingId = useId();
  const collapsing = useRef(false);

  // The remembered card falls back to the last visible one when collapsing
  // hides it; before any focus the first card is the tab stop.
  const firstId = visible[0]?.id ?? null;
  const rovingId = !activeId
    ? firstId
    : visible.some((s) => s.id === activeId)
      ? activeId
      : (visible[visible.length - 1]?.id ?? null);

  useEffect(() => {
    if (focusRequest) wantFocus.current = focusRequest.id;
    const id = wantFocus.current;
    if (!id) return;
    const btn = buttons.current.get(id);
    if (btn) {
      wantFocus.current = null;
      btn.focus();
    } else if (!expanded && samples.some((s) => s.id === id)) {
      onExpandedChange(true); // the card is behind the toggle
    }
  }, [focusRequest, expanded, samples, onExpandedChange]);

  // Collapsing removes the rows above the focused toggle, which can leave it
  // above the visible part of the dialog on a phone (#3507).
  useEffect(() => {
    if (expanded || !collapsing.current) return;
    collapsing.current = false;
    toggleRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);

  // The modal opens with focus on the first card (or on Retry when the list is
  // unavailable) — but only when focus is still on the dialog or has been lost,
  // never over a control the user already reached.
  useEffect(() => {
    const active = document.activeElement;
    const lost = !active || active === document.body || active.getAttribute("role") === "dialog";
    if (!lost) return;
    if (listState === "ready" && firstId) buttons.current.get(firstId)?.focus();
    else if (listState === "unavailable") retryRef.current?.focus();
  }, [listState, firstId]);

  // Up and Down stay in the column when they cross between the two grids, whose rows do not line up by index.
  const moveDown = (from: number): number => {
    const last = visible.length - 1;
    const start = from < recipes.length ? 0 : recipes.length;
    const end = start === 0 && hasRecipes ? recipes.length - 1 : last;
    if (from + cols <= end) return from + cols;
    const col = (from - start) % cols;
    const inLastRow = from - col + cols > end;
    return inLastRow && end < last ? Math.min(end + 1 + col, last) : from;
  };
  const moveUp = (from: number): number => {
    const start = from < recipes.length ? 0 : recipes.length;
    if (from - cols >= start) return from - cols;
    if (start === 0) return from;
    const lastRowStart = Math.floor((start - 1) / cols) * cols;
    return Math.min(lastRowStart + (from - start), start - 1);
  };
  const move = (from: number, key: string): number => {
    const last = visible.length - 1;
    switch (key) {
      case "ArrowRight": return Math.min(from + 1, last);
      case "ArrowLeft": return Math.max(from - 1, 0);
      case "ArrowDown": return moveDown(from);
      case "ArrowUp": return moveUp(from);
      case "Home": return 0;
      case "End": return last;
      default: return from;
    }
  };

  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next = move(index, e.key);
    buttons.current.get(visible[next].id)?.focus();
  };

  const toggle = () => {
    if (expanded) {
      collapsing.current = true;
      onExpandedChange(false);
    } else {
      onExpandedChange(true);
      wantFocus.current = others[alwaysShown]?.id ?? null; // the first one revealed
    }
  };

  const loadingAny = pending?.status === "loading";
  // Repeating one chip row on every card is noise, and at ~28px per card it pushes
  // the dropzone below the fold. So the set that more than half the samples share is
  // shown once above the grid, and only the cards that differ show their own.
  // Recipe cards show no badges, so they do not count.
  // With no such majority, every card shows its own.
  const includesKeys = others.map((x) => x.includes.join());
  const commonIndex = includesKeys.findIndex(
    (key) => includesKeys.filter((k) => k === key).length * 2 > others.length,
  );
  const common = commonIndex === -1 ? null : others[commonIndex].includes;
  const commonKey = common?.join();
  const allShareIt = includesKeys.every((key) => key === commonKey);

  const renderCard = (s: SampleBoardSummary, index: number) => {
    const isLoading = pending?.id === s.id && pending.status === "loading";
    const isError = pending?.id === s.id && pending.status === "error";
    const blocked = disabled || (loadingAny && !isLoading);
    const pair = samplePairInfo(s, samples);
    const recipe = s.recipe;
    const id = (part: string) => `${cardId}-${s.id}-${part}`;
    const linked = pair && (
      <span id={id("pair")}>
        {pair.boardNames.length} linked boards<span className="sr-only">: {pair.groupName}</span>
      </span>
    );
    const describedBy = [recipe && id("job"), recipe && id("uses"), recipe?.leaves_out.length && id("leaves"), pair && id("pair")]
      .filter(Boolean).join(" ");
    const useLabel = recipe ? "Use this setup" : "Use this sample";
    const tone = isError
      ? "border-danger"
      : isLoading
        ? "border-primary-emphasis bg-primary/15"
        : "border-line hover:border-line-strong hover:shadow focus-within:border-primary-emphasis";
    return (
      <li key={s.id} className="flex">
        {/* The button is the one control; its ::after stretches over the card so a click
            anywhere on it selects (the stretched-button pattern, no div handler). */}
        <div
          className={`group relative flex flex-col w-full rounded-lg border bg-surface p-3 transition focus-within:ring-2 focus-within:ring-primary-emphasis ${tone} ${blocked ? "opacity-60" : "cursor-pointer"}`}
        >
          <div className="flex items-baseline justify-between gap-2">
            <h4 title={s.title} className="text-sm font-medium text-fg truncate">{s.title}</h4>
            <span className="shrink-0 text-xs text-fg-tertiary">~{s.card_count} cards</span>
          </div>
          {recipe ? (
            <>
              <p id={id("job")} className="text-xs text-fg-secondary mt-0.5">{recipe.job}</p>
              <p id={id("uses")} className="text-xs text-fg-tertiary mt-0.5">Uses: {asSentences(recipe.uses)}</p>
              {recipe.leaves_out.length > 0 && (
                <p id={id("leaves")} className="text-xs text-fg-tertiary mt-0.5">Leaves out: {asSentences(recipe.leaves_out)}</p>
              )}
              {linked && <p className="text-xs text-fg-tertiary mt-0.5">{linked}</p>}
            </>
          ) : (
            <>
              <p className="text-xs text-fg-secondary mt-0.5">{s.description}</p>
              {/* On the swimlane line, never a line of its own: the fold has about 10px to spare (#3507). */}
              <p className="text-xs text-fg-tertiary mt-0.5">
                Swimlanes by {s.swimlane_theme}
                {linked && <>{" "}&middot; {linked}</>}
              </p>
              {s.includes.join() !== commonKey && <IncludesBadges includes={s.includes} />}
            </>
          )}
          <div className="mt-auto pt-2">
            <p role="alert" className={isError ? "text-xs text-danger mb-2" : "sr-only"}>
              {isError ? (
                <>
                  Couldn&rsquo;t load this sample.
                  <span className="sr-only">
                    {" "}The {s.title} sample didn&rsquo;t load. Try again, pick another sample, or upload your own file.
                  </span>
                </>
              ) : null}
            </p>
            <button
              ref={(el) => {
                if (el) buttons.current.set(s.id, el);
                else buttons.current.delete(s.id);
              }}
              type="button"
              tabIndex={s.id === rovingId ? 0 : -1}
              aria-disabled={blocked || isLoading ? true : undefined}
              aria-describedby={describedBy || undefined}
              aria-label={isError ? `Try again, ${s.title} sample` : `${useLabel}: ${s.title}`}
              onClick={() => {
                if (!loadingAny && !disabled) onSelect(s);
              }}
              onFocus={() => setActiveId(s.id)}
              onKeyDown={(e) => onKeyDown(e, index)}
              className="border border-line-strong text-fg-secondary text-xs font-medium px-3 py-1 rounded transition outline-none after:absolute after:inset-0 after:content-[''] group-hover:bg-button-primary group-hover:text-on-primary group-hover:border-transparent aria-disabled:group-hover:bg-transparent aria-disabled:group-hover:text-fg-secondary aria-disabled:group-hover:border-line-strong"
            >
              {isError ? "Try again" : useLabel}
            </button>
            {/* Visual only: the modal's persistent live region announces the load once. */}
            {isLoading && <p aria-hidden="true" className="text-xs text-fg-secondary mt-2 mb-1">Loading sample&hellip;</p>}
            {isLoading && (
              <div className="h-1.5 rounded-full bg-sunken overflow-hidden" aria-hidden="true">
                {/* Indeterminate; at reduced motion a static partial bar, not a "done" one. */}
                <div className="h-full w-full bg-button-primary animate-pulse motion-reduce:animate-none motion-reduce:w-1/3" />
              </div>
            )}
          </div>
        </div>
      </li>
    );
  };
  const grid = (list: SampleBoardSummary[], labelledBy: string, offset: number) => (
    <ul aria-labelledby={labelledBy} className="grid grid-cols-1 min-[560px]:grid-cols-2 gap-2">
      {list.map((s, i) => renderCard(s, offset + i))}
    </ul>
  );
  const includesLine = common && (
    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-fg-tertiary">
      <span>{allShareIt ? "Every sample includes" : "Most samples include"}</span>
      <IncludesBadges includes={common} />
    </div>
  );
  const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const countText = hasRecipes ? plural(recipes.length, "setup") : plural(samples.length, "sample");
  const toggleText = hasRecipes
    ? (expanded ? "Hide other samples" : `Show ${plural(others.length, "other sample")}`)
    : (expanded ? "Show fewer samples" : `Show all ${samples.length} samples`);

  return (
    <section aria-labelledby="import-samples-heading" className="space-y-2">
      <div>
        <div className="flex items-baseline justify-between gap-3 mb-1">
          <div className="flex items-center gap-2 min-w-0">
            <h3 id="import-samples-heading" className="text-xs font-medium text-fg-tertiary uppercase tracking-wide">
              {hasRecipes ? "Set up for a job" : "Start from a sample"}
            </h3>
            <HelpLink topic="import.samples" />
          </div>
          {listState === "ready" && <span className="text-xs text-fg-tertiary">{countText}</span>}
        </div>
        {listState !== "unavailable" && (
          <p className="text-xs text-fg-tertiary">
            {hasRecipes
              ? "Each setup is a ready-made board with sample cards. You’ll choose what to include next."
              : "No file? Pick a sample to get a ready-made board with realistic cards. You’ll choose what to include next."}
          </p>
        )}
        {listState === "ready" && hasRecipes && (
          <button
            type="button"
            onClick={onGoToUpload}
            disabled={disabled}
            className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-xs text-info underline hover:text-info-on-tint rounded transition disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Have a file? Go to upload
          </button>
        )}
        {listState === "ready" && !hasRecipes && includesLine}
      </div>

      {listState === "loading" && <p className="text-xs text-fg-tertiary">Loading samples&hellip;</p>}

      {listState === "unavailable" && (
        <div className="flex items-start justify-between gap-3 bg-surface-hover/50 border border-line-strong rounded-lg px-3 py-2.5 text-xs text-fg-secondary">
          <div>
            <p className="font-medium text-fg">Samples aren&rsquo;t available right now.</p>
            <p className="mt-0.5">You can still upload your own file below.</p>
          </div>
          <button
            ref={retryRef}
            type="button"
            onClick={(e) => {
              // The banner goes while the list reloads. On the dialog, the effect above still counts focus as
              // lost and moves it to the first card (or back to Retry) when the list answers (#2575).
              focusSurvivor(e.currentTarget.closest<HTMLElement>('[role="dialog"]'));
              onRetryList();
            }}
            className="shrink-0 border border-line-strong text-fg-secondary hover:text-fg hover:bg-surface-hover text-xs font-medium px-2.5 py-1 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Retry
          </button>
        </div>
      )}

      {listState === "ready" && (
        <>
          {hasRecipes && grid(recipes, "import-samples-heading", 0)}
          {!hasRecipes && grid(visibleOthers, "import-samples-heading", 0)}
          {hasRecipes && visibleOthers.length > 0 && (
            <div className="pt-2 space-y-2">
              <div>
                <h3 id={othersHeadingId} className="text-xs font-medium text-fg-tertiary uppercase tracking-wide">Other samples</h3>
                {includesLine}
              </div>
              {grid(visibleOthers, othersHeadingId, recipes.length)}
            </div>
          )}
          {canCollapse && (
            <button
              ref={toggleRef}
              type="button"
              aria-expanded={expanded}
              onClick={toggle}
              className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover px-2 py-1 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              {toggleText}{" "}
              <ChevronDownIcon className={`w-3 h-3 inline ${expanded ? "rotate-180" : ""}`} />
            </button>
          )}
        </>
      )}

      <div className="flex items-center gap-3 text-xs text-fg-tertiary pt-1">
        <span className="h-px flex-1 bg-line" aria-hidden="true" />
        {listState === "unavailable" ? "Upload your own file" : "or upload your own file"}
        <span className="h-px flex-1 bg-line" aria-hidden="true" />
      </div>
    </section>
  );
}
