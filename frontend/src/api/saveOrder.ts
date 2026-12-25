import type { AxiosRequestConfig } from "axios";
import type { Card } from "../types";
import { onPageHide } from "../utils/date";

/** A save sent, or waiting to be, and not settled yet. */
interface PendingSave {
  parts: readonly string[];
  /** The card version it left. 0 until it lands, and when it failed. */
  version: number;
  settled: Promise<void>;
}

/** A save stuck on a dead connection holds up the next one no longer than this. */
const MAX_WAIT_MS = 10_000;

const pending = new Set<PendingSave>();
/** Starts each save that is waiting its turn. */
const waiting = new Set<() => void>();
/** Parts whose last save failed. */
const failed = new Set<string>();

// A hidden page may never come back, so nothing waits on one. On an unload `pagehide` comes first, while the page
// still reads as visible, and fields save their drafts from the same event: `leaving` covers those until it is over.
let leaving = false;
onPageHide(() => {
  leaving = true;
  setTimeout(() => { leaving = false; }, 0);
  for (const start of [...waiting]) start();
});
const pageLeaving = () => leaving || document.visibilityState === "hidden";

/**
 * Request options for a save of `data` that has to outlive its page. Safari drops an ordinary request started as the
 * page unloads; `keepalive` is the one it finishes. Browsers refuse a keepalive body over 64 KiB, so a larger one
 * (at up to 3 bytes a character) goes out the ordinary way.
 */
export const outliveConfig = (data: object): AxiosRequestConfig | undefined =>
  JSON.stringify(data).length * 3 < 65_536 ? { adapter: "fetch", fetchOptions: { keepalive: true } } : undefined;

/** Sends the save. `outlive`: as a request that has to survive its page. */
type Run = (outlive: boolean) => Promise<Card>;

/**
 * Sends a card save after the earlier ones of the same `parts` have settled (#3509). Sent together, two quick
 * saves of one field can reach the server in either order, and the older value can win.
 *
 * When the page is hidden or unloaded a save cannot wait, nor can it wait for ever on one that hangs: it goes out
 * and the order is checked afterwards. Every reply carries the card version its save left, so an earlier save with
 * the higher version landed last and put its older value back. This one is then sent again, unless the card has
 * changed since; it fails instead, and the field's own Retry takes over. A page that is really gone cannot check.
 *
 * With nothing to wait for, `run` is called right away and its promise returned as it is. A save that waited, or
 * follows a failed one, always has to outlive the page: on a navigation Safari fails the requests on their way before
 * `pagehide`, while nothing says yet that the page is going.
 */
export function saveInOrder(parts: readonly string[], run: Run, reread: () => Promise<Card>): Promise<Card> {
  const ahead = [...pending].filter((save) => save.parts.some((part) => parts.includes(part)));
  const save: PendingSave = { parts, version: 0, settled: Promise.resolve() };
  const result = ahead.length === 0 ? run(pageLeaving() || parts.some((part) => failed.has(part))) : sendAfter(ahead, run, reread);
  save.settled = result
    .then((card) => { for (const part of parts) failed.delete(part); save.version = card.version; }, () => { for (const part of parts) failed.add(part); })
    .catch(() => {})
    .finally(() => { pending.delete(save); });
  pending.add(save);
  return result;
}

async function sendAfter(ahead: PendingSave[], run: Run, reread: () => Promise<Card>): Promise<Card> {
  const settled = Promise.all(ahead.map((save) => save.settled));
  const saved = await (pageLeaving() ? run(true) : new Promise<Card>((resolve, reject) => {
    const start = () => { if (waiting.delete(start)) run(true).then(resolve, reject); };
    waiting.add(start);
    void settled.then(start);
    setTimeout(start, MAX_WAIT_MS);
  }));
  await settled;
  const last = Math.max(...ahead.map((save) => save.version));
  if (!(last > saved.version)) return saved;
  if ((await reread()).version > last) throw new Error("The card changed after an earlier save overtook this one");
  return run(true);
}
