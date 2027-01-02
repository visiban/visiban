import { memo, useId } from "react";
import type { RelationLink, RelationNode } from "../../utils/relationGraph";
import { BlockedFilledIcon, LoopIcon } from "../Common/StatusIcons";
import { NO_MATCH, relationCardStatus, type RelationsBodyProps } from "./relationsText";

const FOCUS = "focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis";
/** Outlined as on the map, so the words do not read on from the column's name. */
const NO_MATCH_PILL = "rounded-full border border-line-boundary px-1.5 leading-4";

/**
 * Relations view as a list (#1387): the only form on a phone, and List on wider screens. One block per card, in map
 * order, so each relation appears under both of its cards, as it does in the card panel.
 */
export default function RelationsList({ layout, ...rest }: RelationsBodyProps) {
  return (
    <div data-testid="relations-list" className="relative flex-1 min-h-0 overflow-y-auto bg-canvas">
      <ul className="px-3 max-[599px]:px-4 py-3 space-y-2 max-w-3xl">
        {layout.nodes.map((node) => <RelationsListItem key={node.id} node={node} {...rest} />)}
      </ul>
    </div>
  );
}

const RelationsListItem = memo(function RelationsListItem({ node, cardsById, columnName, onOpenCard, matchIds }: Omit<RelationsBodyProps, "layout"> & { node: RelationNode }) {
  const labelId = useId();
  const card = cardsById.get(node.id);
  if (!card) return null;
  const status = relationCardStatus(card);
  const noMatch = (id: number) => matchIds !== null && !matchIds.has(id);
  const groups: [string, RelationLink[]][] = [["Blocked by", node.blockedBy], ["Blocks", node.blocks], ["Relates to", node.relatesTo]];
  return (
    <li className={`rounded border border-line pb-1 ${noMatch(node.id) ? "bg-sunken" : "bg-surface"}`}>
      <h3>
        <button type="button" data-relation-card={node.id} onClick={() => onOpenCard(node.id)} className={`group w-full min-h-11 px-3 py-2 text-left rounded ${FOCUS}`}>
          <span className="block break-words text-sm font-semibold text-fg group-hover:underline">{card.title}</span>{" "}
          <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary">
            <span className="min-w-0 break-words">{columnName(card.column)}</span>{" "}
            {status && (
              <span className={`inline-flex items-center gap-1 font-semibold ${status === "Blocked" ? "text-danger" : ""}`}>
                {status === "Blocked" && <BlockedFilledIcon size={12} />}{status}
              </span>
            )}{" "}
            {node.loop && <span className="inline-flex items-center gap-1"><LoopIcon size={12} />Loop</span>}{" "}
            {noMatch(node.id) && <span className={NO_MATCH_PILL}>{NO_MATCH}</span>}
          </span>
        </button>
      </h3>
      {groups.map(([label, links], i) => links.length > 0 && (
        <div key={label} className="border-t border-line-subtle pt-2">
          <p id={`${labelId}-${i}`} className="px-3 text-xs font-medium text-fg-secondary">{label}</p>
          <ul aria-labelledby={`${labelId}-${i}`}>
            {links.map(({ edgeId, cardId }) => {
              const other = cardsById.get(cardId);
              return other && (
                <li key={`${node.id}:${edgeId}`}>
                  <button
                    type="button"
                    data-relation-row={`${node.id}:${edgeId}`}
                    onClick={() => onOpenCard(cardId)}
                    className={`w-full min-h-11 flex flex-wrap items-center gap-x-2 px-3 py-2 text-left rounded hover:bg-surface-hover ${FOCUS}`}
                  >
                    <span className="min-w-0 break-words text-sm text-fg">{other.title}</span>{" "}
                    <span className="min-w-0 break-words text-xs text-fg-secondary">{columnName(other.column)}</span>{" "}
                    {noMatch(cardId) && <span className={`text-xs text-fg-secondary ${NO_MATCH_PILL}`}>{NO_MATCH}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </li>
  );
});
