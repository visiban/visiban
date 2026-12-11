// Read-only column settings for members (#2913 AC-14): the column menu offers
// "Column details" where an admin gets the edit items.
import ModalWrapper from "../shared/ModalWrapper";
import type { Column } from "../../types";
import { staleTag } from "../../utils/stalenessSettings";
import { boardStaleDays, effectiveStaleDays } from "../../utils/staleness";

interface Props {
  column: Column;
  boardDays: number | undefined;
  onClose: () => void;
}

export default function ColumnDetailsModal({ column, boardDays, onClose }: Props) {
  const never = column.never_stale ?? false;
  // With neither the server's answer nor the board value there is no number to show.
  const days = column.effective_staleness_threshold_days === undefined && boardDays === undefined
    ? null
    : effectiveStaleDays(column, boardStaleDays(boardDays ?? 1));
  const stale = column.is_done
    ? "Not flagged stale (done column)"
    : never
      ? "Never"
      : `${days === null ? "Board default" : `${days} ${days === 1 ? "day" : "days"}`}${days === null ? "" : ` · ${staleTag(column.staleness_threshold_days, never)}`}`;
  const rows: [string, string][] = [
    ["Name", column.name],
    ["WIP limit", column.wip_limit?.toString() ?? "None"],
    ["Weight limit", column.weight_limit?.toString() ?? "None"],
    ["Stale after", stale],
  ];
  return (
    <ModalWrapper open onClose={onClose} title="Column details" maxWidth="max-w-sm" labelId="column-details-title">
      <p className="text-xs text-fg-muted mb-3">View only. Only board admins can change this.</p>
      <dl className="flex flex-col gap-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-xs text-fg-tertiary">{label}</dt>
            <dd className="text-sm text-fg-secondary text-right break-words min-w-0">{value}</dd>
          </div>
        ))}
      </dl>
      {!column.is_done && <p className="text-xs text-fg-muted mt-3">The clock restarts when a card enters the column.</p>}
    </ModalWrapper>
  );
}
