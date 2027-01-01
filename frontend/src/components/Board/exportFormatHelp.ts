/**
 * Help line under each export format, shared by the board export modal and the
 * Settings Export tab so the two surfaces cannot drift (#2414). The pair reads
 * as a contrast: JSON says what it includes, CSV what it leaves out. Checked
 * against the export code: JSON carries movements, the activity log, assignees
 * and the retained history of deleted cards; CSV has a per-card Movement History
 * column and no deleted-card rows (docs/adr/0017-csv-deleted-card-history.md#csv-deleted-card-history).
 * The CSV importer rebuilds a board from card rows only, so what a re-import
 * loses is named here (#3670).
 */
export const EXPORT_FORMAT_HELP: Record<"json" | "csv", string> = {
  json: "Full history: movements, activity log, assignees, and deleted-card history",
  csv: "Card data and movement history, but no history for deleted cards. Importing a CSV does not restore movement history, the done column, limits, sub-columns, blocked status or column order. Use JSON for a full copy.",
};
