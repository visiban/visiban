import Avatar from "../../Common/Avatar";
import type { NormalizedIssue } from "../../../types";
import { isSafeHttpUrl } from "../../../utils/safeUrl";
import { colorChipStyle } from "../../../utils/colorContrast";

interface Props {
  issue: NormalizedIssue;
  /**
   * How many lanes this card is rendered in. When > 1 a small "🔗 ×N"
   * indicator is shown so the reader knows the same issue appears elsewhere
   * (an issue with multiple matching swimlane values renders in each lane).
   */
  laneCount?: number;
  /**
   * Compact strips the card to #number + state pill + single-line title (drops
   * labels, milestone, branch/MR evidence, and avatars) for an at-a-glance scan —
   * needed because compact lays cards out multiple-per-row (narrower cards).
   * Defaults to false so a caller that forgets it degrades gracefully.
   */
  compact?: boolean;
}

const MAX_AVATARS = 3;

/**
 * A text/tooltip carrier lifted above the stretched open button. The click is a mouse-only
 * convenience (click the title to open); the keyboard path is the stretched <button>, so there is
 * deliberately no key handler here (adding one would put a second tab stop on plain text).
 */
function Lifted({
  as: Tag = "span",
  onActivate,
  className = "",
  ...rest
}: {
  as?: "span" | "p" | "div";
  onActivate: (event: React.MouseEvent) => void;
} & Omit<React.HTMLAttributes<HTMLElement>, "onClick">) {
  return (
    <Tag
      onClick={onActivate}
      className={`relative z-[1] ${className}`}
      {...rest}
    />
  );
}

/**
 * Read-only issue card for the lens grid. A forked, non-draggable sibling of
 * CardItem — it is a card with a stretched <button> (cursor-pointer + hover wash, never cursor-grab /
 * translate-y) and opens the upstream issue in a new tab on click. See the
 * "Read-only external cells/headers" rule in frontend/CLAUDE.md.
 */
export default function LensIssueCard({
  issue,
  laneCount = 1,
  compact = false,
}: Props) {
  const closed = issue.state === "closed";
  const extraAssignees = issue.assignees.length - MAX_AVATARS;
  const ev = issue.pipeline_evidence;

  // Provider-supplied URL: fail closed on anything but http(s) (#1087).
  const openIssue = () => {
    if (isSafeHttpUrl(issue.url))
      window.open(issue.url, "_blank", "noopener,noreferrer");
  };

  // #2844: the stretched button paints over everything non-positioned, which killed hover tooltips
  // (`title`) and text selection on the card face. Text and tooltip carriers are lifted above it
  // (`relative z-[1]`, same layer as the MR chip) so they receive hover and drag-select; a click on
  // them still opens the issue, unless the user just selected text, so selecting never navigates.
  const openUnlessSelecting = (event: React.MouseEvent) => {
    // detail > 1 is the 2nd/3rd click of a double/triple-click word-select; the first click of
    // that sequence has already opened (no selection exists yet), a known limit.
    if (event.detail > 1 || window.getSelection()?.toString()) return;
    openIssue();
  };

  return (
    // Not role="button" (#2839): the MR chip is a real <a>, and a role="button" container may not
    // hold a focusable control (axe `nested-interactive`, WCAG 4.1.2; the board card's fix is
    // #2560). The "open issue" control is a real <button> stretched over the card (below), and the
    // chip sits above it (`relative z-[1]`), so a click on the card face or Enter/Space on the
    // focused button opens the issue while the chip opens its own URL.
    <div
      // #2238: a closed issue recedes onto bg-sunken with a bordered "Closed" pill and a
      // fg-secondary title, never whole-card opacity (the old 70% dim dropped the pill to 1.72:1
      // and #number to 2.13 dark). Hover is a border step, not a fill: on bg-surface-hover
      // even fg-tertiary is 4.04:1 dark. Every text tone here holds AA on surface and sunken
      // (onTintTokens.test.ts); see frontend/CLAUDE.md § Card aging ramp.
      className={`group relative block w-full text-left rounded border border-line transition-colors cursor-pointer hover:border-line-emphasis has-[button:focus]:ring-2 has-[button:focus]:ring-primary-emphasis ${
        compact ? "p-1.5" : "p-2.5"
      } ${closed ? "bg-sunken" : "bg-surface"}`}
    >
      <button
        type="button"
        onClick={openIssue}
        aria-label={`Open issue #${issue.number}: ${issue.title} (opens in new tab)`}
        className="absolute inset-0 w-full h-full rounded cursor-pointer focus:outline-none"
      />
      <div className={`flex items-center gap-2 ${compact ? "mb-0.5" : "mb-1"}`}>
        <Lifted
          onActivate={openUnlessSelecting}
          className="font-mono text-xs text-fg-tertiary shrink-0"
        >
          #{issue.number}
        </Lifted>
        <span
          className={`text-xs font-medium px-1.5 py-0.5 rounded-full border shrink-0 ${
            closed
              ? "border-line text-fg-tertiary"
              : "border-transparent bg-success/15 text-success-on-tint"
          }`}
        >
          {closed ? "Closed" : "Open"}
        </span>
        {laneCount > 1 && (
          <Lifted
            onActivate={openUnlessSelecting}
            className={`text-xs text-fg-tertiary shrink-0 ml-auto`}
            title={`This issue appears in ${laneCount} swimlanes`}
            aria-label={`Appears in ${laneCount} lanes`}
          >
            <span aria-hidden="true">🔗</span> ×{laneCount}
          </Lifted>
        )}
      </div>

      <Lifted
        as="p"
        onActivate={openUnlessSelecting}
        className={`text-sm ${closed ? "text-fg-secondary" : "text-fg"} ${compact ? "line-clamp-1" : "line-clamp-2"}`}
      >
        {issue.title}
      </Lifted>

      {!compact && issue.labels.length > 0 && (
        <div className="flex items-center gap-1 flex-wrap mt-1.5">
          {issue.labels.map((label) => (
            <Lifted
              key={label.name}
              onActivate={openUnlessSelecting}
              className="cf-choice-badge max-w-full border text-xs font-semibold px-1 py-0.5 rounded leading-none"
              style={colorChipStyle(`#${label.color}`)}
              title={label.name}
            >
              {label.name}
            </Lifted>
          ))}
        </div>
      )}

      {!compact && (issue.milestone || issue.assignees.length > 0 || ev) && (
        <div className="flex items-center gap-2 mt-1.5 text-xs text-fg-tertiary">
          {/* Left cluster: milestone + pipeline evidence. May flex-wrap — the one
              permitted exception to single-row metadata, so the branch/MR that
              explains a Doing/Review placement is never truncated away. */}
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            {issue.milestone && (
              <Lifted
                onActivate={openUnlessSelecting}
                className={`flex items-center gap-1 min-w-0`}
                title={`Milestone: ${issue.milestone}`}
              >
                <span aria-hidden="true">🚩</span>
                <span className="min-w-0 break-words">{issue.milestone}</span>
              </Lifted>
            )}
            {ev?.branch && (
              <Lifted
                onActivate={openUnlessSelecting}
                className={`flex items-center gap-1 min-w-0 max-w-[10rem] text-fg-tertiary`}
                title={`Linked branch: ${ev.branch}`}
              >
                <span aria-hidden="true">⎇</span>
                <span className="min-w-0 break-all font-mono">{ev.branch}</span>
              </Lifted>
            )}
            {ev?.mr_number != null &&
              ev.mr_url &&
              !isSafeHttpUrl(ev.mr_url) && (
                <Lifted
                  onActivate={openUnlessSelecting}
                  className="flex items-center gap-0.5 shrink-0 text-fg-tertiary"
                >
                  <span aria-hidden="true">{ev.mr_closes ? "⮰" : "↗"}</span>
                  <span className="font-mono">!{ev.mr_number}</span>
                </Lifted>
              )}
            {ev?.mr_number != null && isSafeHttpUrl(ev.mr_url) && (
              <a
                href={ev.mr_url}
                target="_blank"
                rel="noopener noreferrer"
                className="relative z-[1] flex items-center gap-0.5 shrink-0 text-info hover:underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                title={
                  ev.mr_closes
                    ? `Closing merge request !${ev.mr_number} (opens in new tab)`
                    : `Referenced in merge request !${ev.mr_number} (opens in new tab)`
                }
                aria-label={
                  ev.mr_closes
                    ? `Open closing merge request !${ev.mr_number} in new tab`
                    : `Open referencing merge request !${ev.mr_number} in new tab`
                }
              >
                <span aria-hidden="true">{ev.mr_closes ? "⮰" : "↗"}</span>
                <span className="font-mono">!{ev.mr_number}</span>
              </a>
            )}
          </div>
          {issue.assignees.length > 0 && (
            <Lifted
              as="div"
              onActivate={openUnlessSelecting}
              className="flex items-center gap-0.5 ml-auto shrink-0"
            >
              {issue.assignees.slice(0, MAX_AVATARS).map((a) => (
                <Avatar
                  key={a.username}
                  user={{
                    username: a.username,
                    display_name: a.username,
                    avatar_url: a.avatar_url,
                  }}
                  size="xs"
                />
              ))}
              {extraAssignees > 0 && (
                <span className="text-xs text-fg-tertiary ml-0.5">
                  +{extraAssignees}
                </span>
              )}
            </Lifted>
          )}
        </div>
      )}
    </div>
  );
}
