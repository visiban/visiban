import type { StalenessSource } from "../types";

/**
 * Column rules visibility (#3174, #3202): one rule with two implementations.
 *
 * The board's "Always show column rules" lock wins; otherwise the person's own
 * "Show column rules" switch decides; otherwise the site default applies, which
 * is "hidden" until a site-wide default exists (#3197). The Python twin is
 * `boards.services.board_preview.resolve_column_rules` (it reports
 * `deciding_layer` in the Preview as… descriptor); both are pinned by
 * `columnRulesCases.json`, so a change to one fails the other's tests.
 */
export type ColumnRulesLayer = "board_lock" | "own_switch" | "site_default";

export interface ColumnRulesDecision {
  show: boolean;
  decidingLayer: ColumnRulesLayer;
}

export function resolveColumnRules(input: {
  boardLock: boolean | undefined;
  ownSwitch: boolean | null | undefined;
}): ColumnRulesDecision {
  if (input.boardLock === true) return { show: true, decidingLayer: "board_lock" };
  if (input.ownSwitch === true || input.ownSwitch === false) {
    return { show: input.ownSwitch, decidingLayer: "own_switch" };
  }
  return { show: false, decidingLayer: "site_default" };
}

/**
 * Whether any column carries a rule the Show column rules switch would reveal (#3289): its own stale threshold or
 * "never stale" (`staleness_source`, the field the header pills read: ColumnHeader, PhoneBoard), or entry
 * requirements that are on. Without one the switch has nothing to show, so a member's View menu leaves it out; their
 * stored choice is kept and applies the moment a rule exists. The first-meet upgrade note shares this one answer.
 */
export function boardHasColumnRules(columns: ReadonlyArray<{
  staleness_source?: StalenessSource;
  entry_requirements?: ReadonlyArray<unknown>;
  entry_enforcement?: string | null;
}>): boolean {
  return columns.some((c) =>
    c.staleness_source === "column"
    || c.staleness_source === "never"
    || ((c.entry_requirements?.length ?? 0) > 0 && c.entry_enforcement != null));
}
