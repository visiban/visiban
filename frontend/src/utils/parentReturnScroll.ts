/**
 * The parent board's scroll position, carried across Open board and back (#2740) the way the Children tab round trip
 * (#2209) carries `from_parent` and `focus_child`: as a URL param that the arriving board reads once and strips, so a
 * reload or a shared link never re-applies it. Out on `from_scroll`, back on `restore_scroll`.
 */
export interface ScrollPos { left: number; top: number }

export function encodeScrollParam(pos: ScrollPos): string {
  return `${Math.max(0, Math.round(pos.left))}x${Math.max(0, Math.round(pos.top))}`;
}

/** Defensive: anything but `<int>x<int>` is ignored, and a huge number is clamped by the browser's own scroll limits. */
export function parseScrollParam(raw: string | null): ScrollPos | null {
  const m = raw ? /^(\d{1,7})x(\d{1,7})$/.exec(raw) : null;
  return m ? { left: Number(m[1]), top: Number(m[2]) } : null;
}
