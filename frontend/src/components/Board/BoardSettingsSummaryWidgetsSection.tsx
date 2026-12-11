import type { BoardFull } from "../../types";
import type { ComputedValueDefinitionsState } from "../../hooks/useComputedValueDefinitions";
import ComputedValueListSection, { type ComputedValueListCopy } from "./ComputedValueListSection";

const COPY: ComputedValueListCopy = {
  title: "Summary widgets",
  intro: "Tables of totals, averages and counts of a number field on the Summary tab, grouped by column, swimlane or a dropdown field. Every board member sees them, viewers included. Public share links do not show them.",
  memberNote: "Only board admins can change Summary widgets. You can see what each one counts.",
  loadFailed: "Couldn't load Summary widgets.",
  loading: "Loading Summary widgets…",
  listHeading: "Widgets, in Summary order",
  empty: "No Summary widgets yet.",
  removed: (label) => `Removed ${label} from Summary.`,
  saveFailed: "Couldn't save this widget.",
  reorderFailed: "Couldn't reorder the widgets.",
  helper: "Reorder with the arrow buttons or drag a row. Summary shows widgets in this order.",
  addButton: "Add widget",
  atLimit: (cap) => `This board has ${cap} of ${cap} Summary widgets, the most allowed. Remove one to add another.`,
  fallbackName: "this widget",
};

interface Props {
  board: BoardFull;
  isAdmin: boolean;
  values: ComputedValueDefinitionsState;
  /** Open the Add form on mount (Summary's "Add a widget"). */
  openAdd?: boolean;
  /** Open this widget's Edit form on mount (Summary's "Edit {label}"). */
  openEditId?: number;
  onSelfRemove?: (id: number) => (() => void) | void;
}

/** Board settings → Summary widgets (#2664): the Summary tab's tables, an ordered list with its own cap. */
export default function BoardSettingsSummaryWidgetsSection(props: Props) {
  return <ComputedValueListSection {...props} placement="summary" copy={COPY} />;
}
