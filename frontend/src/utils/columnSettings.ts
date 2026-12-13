import type { EntryEnforcement } from "../types";
import { ENTRY_MODE_LABEL } from "./entryRequirementsEditor";

/**
 * Column settings' read-only Requirements summary (#3115), from the header's entry line: the enforcement mode and
 * where it applies, as the header's sr-only sentence says it. Requirements are edited in Board settings › Rules.
 */
export function entryRequirementsSummary(line: { mode: EntryEnforcement; laneNames: string[] }): string {
  return `${ENTRY_MODE_LABEL[line.mode]}${line.laneNames.length > 0 ? `, in ${line.laneNames.join(", ")}` : ", every swimlane"}`;
}
