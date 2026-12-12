import type { BoardFull } from "../../types";
import type { ComputedValueDefinitionsState } from "../../hooks/useComputedValueDefinitions";
import { laneRollup, resolveRollupField } from "../../utils/laneRollup";
import ComputedValueListSection, { type ComputedValueListCopy } from "./ComputedValueListSection";

const COPY: ComputedValueListCopy = {
  title: "Swimlane values",
  intro: "Totals, averages and counts of a number field, shown on every swimlane band. Everyone who can see the board sees them. Bands show the first two; the rest sit behind +N.",
  memberNote: "Only board admins can change swimlane values. You can see what each one counts.",
  loadFailed: "Couldn't load swimlane values.",
  loading: "Loading swimlane values…",
  listHeading: "Values, in band order",
  empty: "No swimlane values yet.",
  removed: (label) => `Removed ${label} from every band.`,
  saveFailed: "Couldn't save this value.",
  reorderFailed: "Couldn't reorder the values.",
  helper: "Reorder with the arrow buttons or drag a row. The first two show on every band.",
  addButton: "Add value",
  atLimit: (cap) => `This board has ${cap} of ${cap} swimlane values, the most allowed. Remove one to add another.`,
  fallbackName: "this value",
};

interface Props {
  board: BoardFull;
  isAdmin: boolean;
  values: ComputedValueDefinitionsState;
  /** Opens Rules & limits at the Swimlane rollup setting. */
  onOpenRollupSetting: () => void;
}

/** Board settings → Swimlane values (#1851): an ordered definition list with a limit, plus the pinned Open total row. */
export default function BoardSettingsSwimlaneValuesSection({ board, isAdmin, values, onOpenRollupSetting }: Props) {
  const rollupField = resolveRollupField(board.swimlane_rollup_field, board.custom_field_definitions ?? []);
  const lane = board.swimlanes[0];
  const rollup = lane ? laneRollup(lane.id, rollupField, board.columns, board.cards) : null;
  return (
    <ComputedValueListSection
      board={board}
      isAdmin={isAdmin}
      values={values}
      placement="swimlane"
      copy={COPY}
      before={
        <div data-testid="open-total-row" className="bg-sunken border border-line rounded-lg px-3 py-2">
          <p className="text-sm text-fg">Open total, existing setting</p>
          <p className="text-xs text-fg-muted mt-0.5">
            {rollupField
              ? `Sum of ${rollupField.name} over cards not in a done column.${rollup ? ` Shown on bands as \u201c${rollup.text} open\u201d, before the values below.` : ""} Unchanged for current boards.`
              : "Not set, so bands show no open total."}
          </p>
          {isAdmin && (
            <button type="button" onClick={onOpenRollupSetting} className="min-h-9 text-xs text-info underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
              Change in Rules &amp; limits
            </button>
          )}
        </div>
      }
    />
  );
}
