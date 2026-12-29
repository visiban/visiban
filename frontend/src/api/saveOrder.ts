import type { AxiosRequestConfig } from "axios";
import client from "./client";
import type { Card } from "../types";
import { onPageHide } from "../utils/date";
import { ChangedElsewhereError } from "../utils/fieldSaveFailure";

/** A save sent, or waiting to be, and not settled yet. */
interface PendingSave {
  parts: readonly string[];
  /** The reply it got. None until it lands, or when it failed. */
  left?: unknown;
  over: boolean;
  /** It is over, any repeat of it included. */
  settled: Promise<void>;
  /** It is over, landed behind one that hangs, or went out `MAX_WAIT_MS` ago: nothing waits for it any longer. */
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

/** A `Run` that PATCHes `data` to `url`. */
export const patchInOrder = <T>(url: string, data: object): Run<T> => (outlive) => (outlive
  ? sendOutliving(data, (config) => (config ? client.patch<T>(url, data, config) : client.patch<T>(url, data)))
  : client.patch<T>(url, data)).then((r) => r.data);

/** Sends the save. `outlive`: as a request that has to survive its page. */
type Run<T> = (outlive: boolean) => Promise<T>;

/**
 * Checks the order once a save that had earlier ones ahead has landed, and returns what is now stored: `saved`, or the
 * reply to `again`. `ahead`: the earlier saves of the same parts. `overtaken`: those not over when this one went out.
 * `superseded`: whether a later save of all the same parts is still pending.
 */
type Check<T> = (
  saved: T, ahead: PendingSave[], overtaken: PendingSave[], again: () => Promise<T>, superseded: () => boolean,
) => Promise<T>;

/** Waits for `saves` to be over and returns the replies of those that landed. */
export async function landed<T>(saves: PendingSave[]): Promise<T[]> {
  await Promise.all(saves.map((save) => save.settled));
  return saves.flatMap((save) => (save.left === undefined ? [] : [save.left as T]));
}

/**
 * Sends a save after the earlier ones of the same `parts` have settled (#3509). Sent together, two quick
 * saves of one field can reach the server in either order, and the older value can win.
 *
 * When the page is hidden or unloaded a save cannot wait, nor can it wait for ever on one that hangs: it goes out
 * and the order is checked afterwards by `check`. For a card (`cardOrder`) every reply carries the card version its save left, so an earlier save with
 * the higher version landed last and put its older value back. This one is then sent again, unless someone has
 * changed the same parts since (`held` reads them from a card): it fails instead. Changes to the rest of the card do
 * not count, since a card saves all its open fields as the page hides. A page that is really gone cannot check.
 * It is reported saved only then: behind one that hangs, the older value can still land until that one is over.
 *
 * With nothing to wait for, `run` is called right away and its promise returned as it is. A save that waited, or
 * follows a failed one, always has to outlive the page: on a navigation Safari fails the requests on their way before
 * `pagehide`, while nothing says yet that the page is going.
 */
export function saveInOrder<T>(parts: readonly string[], run: Run<T>, check: Check<T>): Promise<T> {
  const ahead = [...pending].filter((save) => save.parts.some((part) => parts.includes(part)));
  let release = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save: PendingSave = {
    parts, over: false, settled: Promise.resolve(), released: new Promise((resolve) => { release = resolve; }),
  };
  let overtaken: PendingSave[] | undefined;
  const send: Run<T> = (outlive) => {
    overtaken ??= ahead.filter((earlier) => !earlier.over);
    timer ??= setTimeout(release, MAX_WAIT_MS);
    return run(outlive);
  };
  const superseded = () => {
    const all = [...pending];
    return all.slice(all.indexOf(save) + 1).some((later) => parts.every((part) => later.parts.includes(part)));
  };
  const sent = ahead.length === 0 ? send(pageLeaving() || parts.some((part) => failed.has(part))) : sendAfter(ahead, send);
  const result = ahead.length === 0 ? sent : sent.then((saved) => {
    // Landed, with only the check of a hanging one left: the next save need not wait for that.
    if (!ahead.every((earlier) => earlier.over)) release();
    return check(saved, ahead, overtaken!, () => send(true), superseded);
  });
  save.settled = result
    .then((reply) => { for (const part of parts) failed.delete(part); save.left = reply; }, () => { for (const part of parts) failed.add(part); })
    .catch(() => {})
    .finally(() => { pending.delete(save); save.over = true; clearTimeout(timer); release(); });
  pending.add(save);
  return result;
}

/** Sends once nothing waits for the saves `ahead` any longer, or the page is on its way out. */
const sendAfter = <T>(ahead: PendingSave[], send: Run<T>): Promise<T> => (pageLeaving() ? send(true) : new Promise((resolve, reject) => {
  const start = () => { if (waiting.delete(start)) send(true).then(resolve, reject); };
  waiting.add(start);
  void Promise.all(ahead.map((save) => save.released)).then(start);
}));

/**
 * The order check of a card save: puts `saved` back when one of the saves `ahead` landed after it. `held` reads the
 * parts the save changed from a card.
 */
export const cardOrder = (reread: () => Promise<Card>, held: (card: Card) => unknown): Check<Card> => async (saved, ahead, _, again) => {
  const lefts = await landed<Card>(ahead);
  const last = lefts.reduce((newest, left) => (left.version > newest.version ? left : newest), saved);
  if (last === saved) return saved;
  if (JSON.stringify(held(await reread())) !== JSON.stringify(held(last))) throw new ChangedElsewhereError();
  return again();
};

/**
 * The order check for something with no version (#3523): a save that could not wait reads it again, and is sent again
 * only when an earlier save of ours is what is stored. `held` reads the parts the save changed from a reply. Nothing
 * from `reread` means that it is gone.
 */
export const storedOrder = <T>(reread: () => Promise<T | null | undefined>, held: (left: T) => unknown): Check<T> => async (saved, _, overtaken, again, superseded) => {
  const same = (a: T, b: T) => JSON.stringify(held(a)) === JSON.stringify(held(b));
  const theirs = await landed<T>(overtaken);
  if (theirs.length === 0) return saved;
  const now = await reread();
  if (now == null || same(now, saved)) return saved;
  if (theirs.some((left) => same(left, now))) return again();
  // A later save of ours may be what is stored: it has its own check.
  if (superseded()) return saved;
  throw new ChangedElsewhereError();
};

/** `value` as an object whose keys are saved one by one (`card_sections`), or null. */
const partial = (value: unknown) => (value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);

/**
 * PATCHes settings whose reply is the whole resource (a board, a group, the user): two saves of the same field go out
 * in turn, so the last one wins (#3524). `scope` names the resource. A field sent as an object is one part, compared
 * by the keys that were sent, because the server merges it.
 */
export const patchSettings = <T extends object>(scope: string, url: string, data: object, reread: () => Promise<T>) => saveInOrder<T>(
  Object.keys(data).map((field) => `${scope}:${field}`),
  patchInOrder<T>(url, data),
  storedOrder(reread, (left) => Object.entries(data).map(([field, sent]) => {
    const value = (left as Record<string, unknown>)[field];
    const keys = partial(sent);
    return keys ? Object.keys(keys).map((key) => partial(value)?.[key]) : value;
  })),
);
