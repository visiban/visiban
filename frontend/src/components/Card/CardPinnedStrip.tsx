import type { LinkItem } from "./linksAndFilesItems";
import { fileHref, itemTitle, metaSource } from "./linksAndFilesItems";
import { isSafeHttpUrl } from "../../utils/safeUrl";

/** The strip shows at most this many items; the rest are counted in "+N more". */
const PINNED_STRIP_MAX = 2;

function hrefOf(item: LinkItem): string {
  if (item.type === "reference") return item.ref.url;
  if (item.type === "attachment") return fileHref(item.att);
  return item.ext.url;
}

interface Props {
  /** The pinned items in list order, from `LinksAndFiles` (`onPinnedChange`); never fetched here. */
  pinned: LinkItem[] | null;
  /** Scrolls to the Links and files section. */
  onMore: () => void;
}

/**
 * The first screen's Pinned strip (#2905): up to two pinned items from Links and files as compact chips (title,
 * source), then "+N more in Links and files". It renders only when something is pinned, so a card with nothing
 * pinned (or a list that has not loaded) spends no first-screen space on it. Display only: pinning happens in the list.
 */
export default function CardPinnedStrip({ pinned, onMore }: Props) {
  if (!pinned || pinned.length === 0) return null;
  const shown = pinned.slice(0, PINNED_STRIP_MAX);
  const more = pinned.length - shown.length;
  const base = "inline-flex items-center gap-1.5 max-w-full min-h-6 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 border border-line rounded px-2 py-0.5 text-xs";
  const interactive = "hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
  const chip = `${base} text-fg-secondary ${interactive}`;
  const moreChip = `${base} text-fg-tertiary hover:text-fg ${interactive}`;
  return (
    <div data-testid="card-pinned-strip" role="group" aria-labelledby="card-pinned-label" className="flex flex-wrap items-center gap-1.5">
      <span id="card-pinned-label" className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Pinned</span>
      {shown.map((item) => {
        const href = hrefOf(item);
        const body = (
          <>
            <span className="min-w-0 max-w-[12rem] break-words text-fg">{itemTitle(item)}</span>
            <span className="min-w-0 break-words text-fg-tertiary">{metaSource(item)}</span>
          </>
        );
        // Fails closed on a non-http(s) URL (#1087): the text stays, the link does not.
        return isSafeHttpUrl(href) ? (
          <a key={item.key} href={href} target="_blank" rel="noopener noreferrer" className={chip}>
            {body}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        ) : (
          <span key={item.key} className={`${base} text-fg-secondary`}>{body}</span>
        );
      })}
      {more > 0 && (
        <button type="button" onClick={onMore} className={moreChip}>
          +{more} more in Links and files
        </button>
      )}
    </div>
  );
}
