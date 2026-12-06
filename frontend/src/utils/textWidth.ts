/**
 * Width of a line of card-face text in CSS px, measured on a shared canvas (#2910). Returns 0 where
 * canvas text measurement is unavailable (jsdom), which `chipValueFits` reads as "unknown, fits".
 *
 * The font is the document's own family at `text-xs` (12 px). The default weight is 600, the
 * widest a chip value renders, so the estimate errs toward dropping a chip, never toward clipping; the link
 * host and multi-select checks pass 400, the weight those render at.
 */
let ctx: CanvasRenderingContext2D | null | undefined;
let family = "";
const cache = new Map<string, number>();

/**
 * Forget every measurement (ux-review on #2910): a width taken before the web font loaded is the
 * fallback font's, narrower or wider, so `useContentWidth` calls this once fonts are ready and
 * re-renders the card.
 */
export function resetTextWidthCache(): void {
  cache.clear();
  ctx = undefined;
}

export function measureTextPx(text: string, weight: 400 | 600 = 600, sizePx = 12): number {
  const key = `${weight}|${sizePx}|${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  if (ctx === undefined) {
    try {
      ctx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
      family = typeof document === "undefined" ? "" : getComputedStyle(document.body).fontFamily;
    } catch {
      ctx = null;
    }
  }
  if (!ctx) return 0;
  ctx.font = `${weight} ${sizePx}px ${family || "sans-serif"}`;
  const w = ctx.measureText(text).width;
  if (cache.size > 2000) cache.clear();
  cache.set(key, w);
  return w;
}
