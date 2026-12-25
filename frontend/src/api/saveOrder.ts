import type { AxiosRequestConfig } from "axios";
import type { Card } from "../types";
import { onPageHide } from "../utils/date";
import { ChangedElsewhereError } from "../utils/fieldSaveFailure";

/** A save sent, or waiting to be, and not settled yet. */
interface PendingSave {
  parts: readonly string[];
  /** The card it left. None until it lands, or when it failed. */
  left?: Card;
  over: boolean;
  /** It is over, any repeat of it included. */
  settled: Promise<void>;
  /** It is over, was reported saved, or went out `MAX_WAIT_MS` ago: nothing waits for it any longer. */
  released: Promise<void>;
}

/** A save stuck on a dead connection holds up the next one no longer than this. */
const MAX_WAIT_MS = 10_000;
/** What browsers accept in keepalive requests on their way at once: 64 KiB of bodies, and 256 requests in Chromium. */
const MAX_OUTLIVING = { bytes: 65_536, requests: 200 };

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

let outliving = { bytes: 0, requests: 0 };
/**
 * Sends a save of `data` with options that let it outlive its page. Safari drops an ordinary request started as the
 * page unloads; `keepalive` is the one it finishes. Browsers refuse one past `MAX_OUTLIVING`, so what does not fit
 * (at up to 3 bytes a character) goes out the ordinary way.
 */
export function sendOutliving<T>(data: object, send: (config?: AxiosRequestConfig) => Promise<T>): Promise<T> {
  const bytes = JSON.stringify(data).length * 3;
  if (outliving.bytes + bytes >= MAX_OUTLIVING.bytes || outliving.requests >= MAX_OUTLIVING.requests) return send();
  const count = (by: 1 | -1) => { outliving = { bytes: outliving.bytes + by * bytes, requests: outliving.requests + by }; };
  count(1);
  return send({ adapter: "fetch", fetchOptions: { keepalive: true } }).finally(() => { count(-1); });
}

/** Sends the save. `outlive`: as a request that has to survive its page. */
type Run = (outlive: boolean) => Promise<Card>;

/**
 * Sends a card save after the earlier ones of the same `parts` have settled (#3509). Sent together, two quick
 * saves of one field can reach the server in either order, and the older value can win.
 *
 * When the page is hidden or unloaded a save cannot wait, nor can it wait for ever on one that hangs: it goes out
 * and the order is checked afterwards. Every reply carries the card version its save left, so an earlier save with
 * the higher version landed last and put its older value back. This one is then sent again, unless someone has
 * changed the same parts since (`held` reads them from a card): it fails instead. Changes to the rest of the card do
 * not count, since a card saves all its open fields as the page hides. A page that is really gone cannot check.
 * Behind one that still hangs, a save is reported saved on its own reply and that check follows when the other ends.
 *
 * With nothing to wait for, `run` is called right away and its promise returned as it is. A save that waited, or
 * follows a failed one, always has to outlive the page: on a navigation Safari fails the requests on their way before
 * `pagehide`, while nothing says yet that the page is going.
 */
export function saveInOrder(parts: readonly string[], run: Run, reread: () => Promise<Card>, held: (card: Card) => unknown): Promise<Card> {
  const ahead = [...pending].filter((save) => save.parts.some((part) => parts.includes(part)));
  let release = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save: PendingSave = {
    parts, over: false, settled: Promise.resolve(), released: new Promise((resolve) => { release = resolve; }),
  };
  const send: Run = (outlive) => { timer ??= setTimeout(release, MAX_WAIT_MS); return run(outlive); };
  const sent = ahead.length === 0 ? send(pageLeaving() || parts.some((part) => failed.has(part))) : sendAfter(ahead, send);
  const checked = ahead.length === 0 ? sent : sent.then((saved) => checkOrder(ahead, saved, () => send(true), reread, held));
  save.settled = checked
    .then((card) => { for (const part of parts) failed.delete(part); save.left = card; }, () => { for (const part of parts) failed.add(part); })
    .catch(() => {})
    .finally(() => { pending.delete(save); save.over = true; clearTimeout(timer); release(); });
  pending.add(save);
  return ahead.length === 0 ? sent : sent.then(async (saved) => {
    await Promise.all(ahead.map((earlier) => earlier.released));
    if (ahead.every((earlier) => earlier.over)) return checked;
    release();
    return saved;
  });
}

/** Sends once nothing waits for the saves `ahead` any longer, or the page is on its way out. */
const sendAfter = (ahead: PendingSave[], send: Run): Promise<Card> => (pageLeaving() ? send(true) : new Promise((resolve, reject) => {
  const start = () => { if (waiting.delete(start)) send(true).then(resolve, reject); };
  waiting.add(start);
  void Promise.all(ahead.map((save) => save.released)).then(start);
}));

/** Puts `saved` back when one of the saves `ahead` landed after it. */
async function checkOrder(
  ahead: PendingSave[], saved: Card, again: () => Promise<Card>, reread: () => Promise<Card>, held: (card: Card) => unknown,
): Promise<Card> {
  await Promise.all(ahead.map((save) => save.settled));
  const last = ahead.reduce((newest, { left }) => (left && left.version > newest.version ? left : newest), saved);
  if (last === saved) return saved;
  if (JSON.stringify(held(await reread())) !== JSON.stringify(held(last))) throw new ChangedElsewhereError();
  return again();
}
