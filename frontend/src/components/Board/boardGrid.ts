import { useLayoutEffect, useState } from "react";
import { BAND_DEFAULT_COUNT, BAND_MAX_COUNT } from "../../utils/laneBand";

/**
 * The board's one column grid (#2300, spec: docs/development/board-redesign.md
 * § Page structure). The sticky header row, every lane's cells, every collapsed
 * strip and the row separators all render with the template built here, so a
 * column track is the same width in every row by construction rather than by
 * keeping per-row pixel widths in step.
 *
 * The template interleaves separator tracks with column tracks:
 *   16px | col | 8px | col | 8px | ... | col | 16px
 * The 8px inner separator tracks are the spec's 8px gap. They are real tracks
 * (not `column-gap`) because the separator under them is interactive: hover
 * highlights the line through every row and a click inserts a column there.
 * The 16px outer tracks are the board's gutters; the swimlane band's `mx-4`
 * spans exactly from the first to the last column because of them.
 */

export const BOARD_GRID_GUTTER = 16;
export const BOARD_GRID_GAP = 8;
/** Below this board width the grid scrolls sideways inside its own box. */
export const BOARD_GRID_MIN_WIDTH = 1240;
/**
 * Narrowest a normal column may get before the grid scrolls instead. The spec's
 * 1240px threshold is sized for the 7-column reference board; without a per-track
 * floor a 15-column board would squeeze every column to ~70px at 1240px. 160px is
 * the per-column resize clamp's minimum (`COLUMN_WIDTH_MIN`). It holds for every
 * column, resized or not: `boardGridMinWidth` sizes the grid so the column with the
 * least width per fr still gets its floor, so widening one column can move the
 * scroll threshold.
 */
export const BOARD_TRACK_FLOOR = 160;
/** Hidden and collapsed columns keep their 40px stub. */
export const BOARD_NARROW_TRACK = 40;

/** The default column width in px. A saved width is a track weight relative to it. */
export const DEFAULT_COLUMN_WIDTH = 220;
/** Clamp for a saved column width, the same bounds `setColumnWidth` (useViewPrefs) applies. */
export const COLUMN_WIDTH_MIN = 160;
export const COLUMN_WIDTH_MAX = 600;

/**
 * - `column`: a normal stage, `minmax(0, 1fr)`.
 * - `split`: a stage split into two sub-columns, `minmax(0, 2fr)` (#2278). A split stage
 *   takes one column's width per sub-column (#2531): `N fr` for N sub-columns, so a
 *   three- or four-way stage carries `subs` on the object form.
 * - `narrow`: a hidden or collapsed column stub, fixed 40px.
 * - `{ kind, width }`: a column (or split stage) the user resized. The saved px
 *   width becomes the track's weight, `width / 220` fr, so a column dragged to
 *   440 is twice as wide as a default one at any board width. A width of 220
 *   renders exactly like the plain `column` / `split` track.
 */
export type BoardTrack = "column" | "split" | "narrow" | { kind: "column" | "split"; width: number; subs?: number };

/** Clamp a saved column width (or the default when unset) to the resize bounds. */
export function clampColumnWidth(width: number | undefined | null): number {
  const w = typeof width === "number" && Number.isFinite(width) ? width : DEFAULT_COLUMN_WIDTH;
  return Math.max(COLUMN_WIDTH_MIN, Math.min(COLUMN_WIDTH_MAX, w));
}

/** A column's track: plain `column` at the default width, a weighted one otherwise. */
export function columnTrack(width: number | undefined | null, split: boolean | number = false): BoardTrack {
  const w = clampColumnWidth(width);
  const subs = typeof split === "number" ? split : split ? 2 : 0;
  const kind = subs >= 2 ? "split" : "column";
  // Two sub-columns keep the plain "split" track (2fr); wider stages carry their count.
  if (kind === "split" && subs > 2) return { kind, width: w, subs };
  return w === DEFAULT_COLUMN_WIDTH ? kind : { kind, width: w };
}

function frTrack(fr: number): string {
  // Rounded so a weight like 230/220 does not print 16 digits into the template.
  return `minmax(0, ${Number(fr.toFixed(4))}fr)`;
}

function trackSize(track: BoardTrack): string {
  if (track === "narrow") return `${BOARD_NARROW_TRACK}px`;
  return frTrack(trackFr(track));
}

/** A track's fr weight in the template; 0 for a fixed-px stub. */
function trackFr(track: BoardTrack): number {
  if (track === "narrow") return 0;
  if (track === "split") return 2;
  if (track === "column") return 1;
  return (track.kind === "split" ? (track.subs ?? 2) : 1) * (track.width / DEFAULT_COLUMN_WIDTH);
}

/**
 * Narrowest px width a track may render at: 160 for a column, N 160px
 * sub-columns plus their 8px gaps for a split stage, 40 for a stub. BoardView
 * publishes these on the grid as `data-track-floors` for `measureTrackLeftOf`.
 */
export function trackFloor(track: BoardTrack): number {
  if (track === "narrow") return BOARD_NARROW_TRACK;
  const kind = typeof track === "string" ? track : track.kind;
  if (kind === "split") {
    const subs = typeof track === "string" ? 2 : (track.subs ?? 2);
    return BOARD_TRACK_FLOOR * subs + BOARD_GRID_GAP * (subs - 1);
  }
  return BOARD_TRACK_FLOOR;
}

/** `grid-template-columns` for the header row, lane rows and row separators. */
export function boardGridTemplate(tracks: readonly BoardTrack[]): string {
  if (tracks.length === 0) return `${BOARD_GRID_GUTTER}px`;
  const parts: string[] = [`${BOARD_GRID_GUTTER}px`];
  tracks.forEach((t, i) => {
    parts.push(trackSize(t));
    parts.push(`${i === tracks.length - 1 ? BOARD_GRID_GUTTER : BOARD_GRID_GAP}px`);
  });
  return parts.join(" ");
}

/**
 * Minimum width of the grid's content box. Below it the board scrolls sideways
 * inside `[data-board-scroll]`; the page never does.
 *
 * The fr tracks share the fr space in proportion to their weights, so summing
 * their floors is not enough once columns are resized: with one column at 600
 * and six at 220, the six would render at 133px. The fr space is instead sized
 * so the track with the most floor per fr gets its floor:
 * `frSpace = sum(fr) * max(floor / fr)`. Every other track then renders above
 * its floor. For an unresized board of plain columns this is `160 * n`, as before.
 */
export function boardGridMinWidth(tracks: readonly BoardTrack[]): number {
  if (tracks.length === 0) return BOARD_GRID_MIN_WIDTH;
  let fixed = BOARD_GRID_GUTTER * 2 + BOARD_GRID_GAP * (tracks.length - 1);
  let frSum = 0;
  let floorPerFr = 0;
  for (const t of tracks) {
    const fr = trackFr(t);
    if (fr === 0) {
      fixed += trackFloor(t);
    } else {
      frSum += fr;
      floorPerFr = Math.max(floorPerFr, trackFloor(t) / fr);
    }
  }
  // Rounded up so float weights (230 / 220) never leave a column a hair under its floor.
  return Math.max(BOARD_GRID_MIN_WIDTH, Math.ceil(fixed + frSum * floorPerFr - 1e-6));
}

/** 1-based grid line of the column track at `index` (separators sit between). */
export function columnTrackLine(index: number): number {
  return index * 2 + 2;
}

/** 1-based grid line of the separator track at `sepIndex` (0 = far left). */
export function separatorTrackLine(sepIndex: number): number {
  return sepIndex * 2 + 1;
}

/**
 * Coalesces a stream of values (mousemove) to at most one `fn` call per
 * animation frame, with the newest value (#3378). `flush` applies a pending
 * value at once (mouseup, so the drag's final position is never lost);
 * `cancel` drops it.
 */
export function frameCoalesced<T>(fn: (v: T) => void): { push: (v: T) => void; flush: () => void; cancel: () => void } {
  let pending: { v: T } | null = null;
  let raf = 0;
  const run = () => {
    raf = 0;
    if (!pending) return;
    const { v } = pending;
    pending = null;
    fn(v);
  };
  return {
    push: (v) => {
      pending = { v };
      if (!raf) raf = requestAnimationFrame(run);
    },
    flush: () => {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      run();
    },
    cancel: () => {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      pending = null;
    },
  };
}

const INSERT_DRAG_THRESHOLD = 4; // px: movement beyond this is a drag, not a click

/** A separator drag's two halves (#3378): `preview` paints the drag live, `commit` saves it. */
export interface InsertGestureDrag {
  /** Per animation frame during the drag, with the pointer's x offset. Touches the DOM only, never React state. */
  preview: (deltaPx: number) => void;
  /** Once, on release after a drag, with the final x offset. The one place the view prefs state is written. */
  commit: (deltaPx: number) => void;
}

/**
 * The column separators' gesture, shared by the header's ColumnSeparator and the
 * lane cells' separators so both behave alike. A release without more than 4px of
 * movement is a click: it inserts a column. Past 4px it is a drag: `drag.preview`
 * (when given) runs at most once per animation frame with the pointer's x offset
 * from the press, `drag.commit` runs once on release, and nothing is inserted.
 * The board therefore re-renders once per drag, not once per frame (#3378).
 */
export function startInsertGesture(
  e: { clientX: number; preventDefault(): void },
  onInsert: () => void,
  drag?: InsertGestureDrag,
): void {
  e.preventDefault();
  const startX = e.clientX;
  let dragged = false;
  let last = 0;
  const frames = drag ? frameCoalesced(drag.preview) : null;
  const onMove = (ev: MouseEvent) => {
    const delta = ev.clientX - startX;
    if (!dragged && Math.abs(delta) > INSERT_DRAG_THRESHOLD) dragged = true;
    if (dragged) {
      last = delta;
      frames?.push(delta);
    }
  };
  const onUp = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    if (dragged && drag) {
      frames?.cancel();
      drag.preview(last); // the final position is painted even if its frame never ran
      drag.commit(last);
    } else {
      frames?.cancel();
    }
    if (!dragged) onInsert();
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

const TEMPLATE_TRACK = /minmax\(\s*0(?:px)?\s*,\s*([\d.]+)fr\s*\)|[\d.]+px/g;

/**
 * Live preview of a column resize without a React render (#3378). Captured at the
 * press, it returns a painter that rewrites the dragged track's fr weight in every
 * row template under the board grid (header, lanes, row separators) and the grid's
 * min width, the same strings `boardGridTemplate` / `boardGridMinWidth` produce for
 * the committed width, so the single commit on release changes nothing visible.
 * Returns null when it cannot be done (no board grid around `el`, as in jsdom).
 */
export function columnResizePreview(el: HTMLElement | null, sepIndex: number, startWidth: number): ((width: number) => void) | null {
  if (!el || sepIndex < 1) return null;
  const wrapper = el.closest<HTMLElement>("[data-track-floors]");
  if (!wrapper) return null;
  const t = columnTrackLine(sepIndex - 1) - 1;
  const base = clampColumnWidth(startWidth);
  const floors = (wrapper.dataset.trackFloors ?? "").split(/\s+/).filter(Boolean).map(Number);
  const rows: { node: HTMLElement; tokens: string[]; fr: number }[] = [];
  wrapper.querySelectorAll<HTMLElement>('[style*="grid-template-columns"]').forEach((node) => {
    const tokens = Array.from(node.style.gridTemplateColumns.matchAll(TEMPLATE_TRACK), (m) => m[0]);
    const fr = tokens[t] ? frWeight(tokens[t]) : null;
    if (fr !== null && tokens.length === floors.length * 2 + 1) rows.push({ node, tokens, fr });
  });
  if (rows.length === 0) return null;
  return (width) => {
    const ratio = clampColumnWidth(width) / base;
    let minWidth = 0;
    rows.forEach(({ node, tokens, fr }, i) => {
      const next = tokens.slice();
      next[t] = frTrack(fr * ratio);
      node.style.gridTemplateColumns = next.join(" ");
      if (i === 0) minWidth = previewMinWidth(next, floors);
    });
    wrapper.style.minWidth = `${minWidth}px`;
  };
}

/** A template token's fr weight, `null` for a px track. */
function frWeight(token: string): number | null {
  const m = /^minmax\(\s*0(?:px)?\s*,\s*([\d.]+)fr\s*\)$/.exec(token);
  return m ? Number(m[1]) : null;
}

/** `boardGridMinWidth` for a template's tokens and the per-column floors, without the track objects. */
function previewMinWidth(tokens: readonly string[], floors: readonly number[]): number {
  let fixed = 0;
  let frSum = 0;
  let floorPerFr = 0;
  tokens.forEach((tok, i) => {
    const fr = frWeight(tok);
    if (fr === null) {
      fixed += parseFloat(tok);
    } else {
      frSum += fr;
      floorPerFr = Math.max(floorPerFr, (floors[(i - 1) / 2] ?? 0) / fr);
    }
  });
  return Math.max(BOARD_GRID_MIN_WIDTH, Math.ceil(fixed + frSum * floorPerFr - 1e-6));
}

/** Paint a swimlane's drag height straight onto its grid row (#3378); the commit on release writes the same value. */
export function previewLaneHeight(row: HTMLElement | null, height: number): void {
  if (row) row.style.minHeight = `${Math.max(48, Math.min(800, height))}px`;
}

/** What a separator drag needs to know about the layout, measured once at the press. */
export interface TrackResizeMeasure {
  /** Rendered px width of the column being resized (r). */
  rendered: number;
  /** Its fr weight in the specified template. */
  fr: number;
  /** Sum of the other fr tracks' weights (S_o). */
  otherFr: number;
  /**
   * px per fr at which another fr track reaches its floor (k_o, the largest
   * floor / fr among them). When the grid is held open by `boardGridMinWidth`,
   * each fr renders at this many px. 0 when unknown.
   */
  otherFloorPerFr: number;
  /** px the fr tracks share when the grid is not held open by its min width (C). */
  fluidFrSpace: number;
}

const SPECIFIED_TRACK = /minmax\(\s*0(?:px)?\s*,\s*([\d.]+)fr\s*\)|([\d.]+)px/g;

/** The specified template's tracks, each its fr weight or `null` for a px track. */
function specifiedTracks(template: string): (number | null)[] {
  return Array.from(template.matchAll(SPECIFIED_TRACK), (m) => (m[1] !== undefined ? Number(m[1]) : null));
}

/**
 * Measures the column track to the left of separator `sepIndex` in the grid row
 * `el` sits in. The fr weights come from the row's specified `grid-template-columns`
 * (its inline style), the rendered px from the resolved one; px tracks (gutters,
 * separators, 40px stubs) are fixed and take no part. The board grid wrapper
 * (`[data-track-floors]`) supplies the track floors and, through its parent (the
 * scroll box), the width the grid would have without its min width.
 * Returns null when it cannot be measured (no layout, as in jsdom).
 */
export function measureTrackLeftOf(el: HTMLElement | null, sepIndex: number): TrackResizeMeasure | null {
  if (!el || sepIndex < 1) return null;
  let grid = el.parentElement;
  while (grid && getComputedStyle(grid).display !== "grid") grid = grid.parentElement;
  if (!grid) return null;
  const specified = specifiedTracks(grid.style.gridTemplateColumns);
  // Resolved value: one px size per track, e.g. "16px 204.5px 8px ...".
  const resolved = getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).map((v) => {
    const m = /^([\d.]+)px$/.exec(v);
    return m ? Number(m[1]) : NaN;
  });
  if (specified.length === 0 || specified.length !== resolved.length || resolved.some((element) => Number.isNaN(element))) return null;
  const t = columnTrackLine(sepIndex - 1) - 1;
  const fr = specified[t];
  if (!fr) return null;
  let frPx = 0;
  let fixedPx = 0;
  let otherFr = 0;
  specified.forEach((s, i) => {
    if (s === null) {
      fixedPx += resolved[i];
    } else {
      frPx += resolved[i];
      if (i !== t) otherFr += s;
    }
  });
  let fluidFrSpace = frPx;
  let otherFloorPerFr = 0;
  const wrapper = grid.closest<HTMLElement>("[data-track-floors]");
  if (wrapper) {
    const box = wrapper.parentElement;
    const wrapWidth = wrapper.getBoundingClientRect().width;
    if (box && wrapWidth > 0) {
      const cs = getComputedStyle(box);
      const view = box.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      // Anything between the wrapper's edge and this row's tracks (none today).
      const insets = Math.max(0, wrapWidth - (frPx + fixedPx));
      if (view > 0) fluidFrSpace = Math.max(view, BOARD_GRID_MIN_WIDTH) - insets - fixedPx;
    }
    (wrapper.dataset.trackFloors ?? "").split(/\s+/).filter(Boolean).forEach((floor, c) => {
      const i = columnTrackLine(c) - 1;
      const w = specified[i];
      if (i !== t && w) otherFloorPerFr = Math.max(otherFloorPerFr, Number(floor) / w);
    });
  }
  return { rendered: resolved[t], fr, otherFr, otherFloorPerFr, fluidFrSpace };
}

/**
 * The saved width a separator drag asks for, so the column's right edge stays
 * under the pointer. Columns are fr tracks, so the saved width is a weight and
 * raising it also raises the sum every track divides the fr space by. With the
 * target width `T = r + d` and the new weight `f`, the column renders at
 * `max(C * f / (S_o + f), k_o * f)`: the fluid share of the fr space, or, once the
 * grid is held open by `boardGridMinWidth`, `k_o` px per fr. Both grow with `f`, so
 * the weight that renders exactly `T` is the smaller of their inverses:
 *   `f = min(T * S_o / (C - T), T / k_o)`  (the first is unreachable when T >= C)
 * and the saved width scales with it, `w' = w * f / fr`, clamped to 160..600.
 * When the track was not measured (jsdom), the drag adds the delta to the saved
 * width as before the shared template.
 */
export function resizedColumnWidth(startWidth: number, m: TrackResizeMeasure | null, deltaPx: number): number {
  if (!m || m.rendered <= 0 || m.fr <= 0) return startWidth + deltaPx;
  // The only fr track fills the row whatever its weight; there is nothing to resize against.
  if (m.otherFr <= 0) return startWidth;
  const target = Math.max(1, m.rendered + deltaPx);
  const fluid = target < m.fluidFrSpace ? (target * m.otherFr) / (m.fluidFrSpace - target) : Infinity;
  const held = m.otherFloorPerFr > 0 ? target / m.otherFloorPerFr : Infinity;
  const fr = Math.min(fluid, held);
  if (!Number.isFinite(fr)) return COLUMN_WIDTH_MAX;
  return Math.round(clampColumnWidth((startWidth * fr) / m.fr));
}

/** CSS variable on the board scroll box: its visible (client) width in px. */
export const BOARD_VIEW_WIDTH_VAR = "--board-view-w";

/** View width at which a third Band field first fits, less one step (#2663). */
const BAND_SLOTS_BASE_WIDTH = 1320;
/** Extra view width each further Band field needs. */
const BAND_SLOT_STEP = 160;

/**
 * How many Band fields (#2663) fit on one band line at a board view `width` in px:
 * 2 up to 1479, then one more per 160px, 6 from 1960. An unknown width (0, absent)
 * is the default two. One answer per board, so every lane shows the same slots.
 */
export function bandSlotsFor(width: number | undefined): number {
  if (!width || width <= 0) return BAND_DEFAULT_COUNT;
  const slots = BAND_DEFAULT_COUNT + Math.floor((width - BAND_SLOTS_BASE_WIDTH) / BAND_SLOT_STEP);
  return Math.min(BAND_MAX_COUNT, Math.max(BAND_DEFAULT_COUNT, slots));
}

/**
 * Publishes the scroll box's visible width as `--board-view-w` so a swimlane band
 * can cap itself to the visible part of a wider grid and stay pinned to the left
 * edge while the grid scrolls sideways (#2305). The width itself is a CSS variable
 * rather than React state, since it changes on every window resize; only the
 * returned band slot count (#2663, `bandSlotsFor`) is state, so the board
 * re-renders only when that count changes.
 */
export function useBoardViewWidthVar(el: HTMLElement | null): number {
  const [bandSlots, setBandSlots] = useState(BAND_DEFAULT_COUNT);
  useLayoutEffect(() => {
    if (!el) {
      // Children mode never mounts the scroll box (#2671), so there is no element to measure; the viewport is the
      // nearest width that is always there. Board settings reads this for "{K} fit on this screen".
      const fromViewport = () => setBandSlots(bandSlotsFor(window.innerWidth));
      fromViewport();
      window.addEventListener("resize", fromViewport);
      return () => window.removeEventListener("resize", fromViewport);
    }
    const publish = () => {
      el.style.setProperty(BOARD_VIEW_WIDTH_VAR, `${el.clientWidth}px`);
      setBandSlots(bandSlotsFor(el.clientWidth));
    };
    publish();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return bandSlots;
}

/** The tallest lane band's height, published on the scroller while any band shows swimlane values (#1851). */
export const BOARD_BAND_SCROLL_VAR = "--board-band-scroll-h";

/**
 * Publishes the tallest lane band's measured height as `--board-band-scroll-h` on the scroll box
 * while `active` (some band shows swimlane values, #1851), and removes it otherwise. A band with
 * values grows past `--board-band-h` when they wrap (60-108px), and the scroller's `scroll-pt` reads
 * this variable first, so a keyboard scroll (j/k, scrollIntoView) never stops a card under a
 * wrapped sticky band. Scroll padding is one value for the box, so it is the tallest band: under a
 * shorter band a card stops a little lower than it has to, never hidden. `layoutKey` changes when
 * the set of bands may have changed, so the observer re-collects them.
 */
export function useTallestBandVar(el: HTMLElement | null, active: boolean, layoutKey: unknown): void {
  useLayoutEffect(() => {
    if (!el) return;
    if (!active || typeof ResizeObserver === "undefined") {
      el.style.removeProperty(BOARD_BAND_SCROLL_VAR);
      return;
    }
    const bands = Array.from(el.querySelectorAll<HTMLElement>('[data-testid="swimlane-band"]'));
    const publish = () => {
      const tallest = Math.max(0, ...bands.map((band) => band.getBoundingClientRect().height));
      if (tallest > 0) el.style.setProperty(BOARD_BAND_SCROLL_VAR, `${Math.ceil(tallest)}px`);
      else el.style.removeProperty(BOARD_BAND_SCROLL_VAR);
    };
    publish();
    const ro = new ResizeObserver(publish);
    for (const band of bands) ro.observe(band);
    return () => {
      ro.disconnect();
      el.style.removeProperty(BOARD_BAND_SCROLL_VAR);
    };
  }, [el, active, layoutKey]);
}

/**
 * Max width of a swimlane band: the visible width less the two 16px gutters.
 * Falls back to 100% (no cap) before the variable is published.
 */
export const BAND_MAX_WIDTH = `calc(var(${BOARD_VIEW_WIDTH_VAR}, 100%) - ${BOARD_GRID_GUTTER * 2}px)`;
