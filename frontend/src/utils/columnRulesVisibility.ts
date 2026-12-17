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
