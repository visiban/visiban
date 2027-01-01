import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { SwimlaneCustomFieldDefinition } from "../../types";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";
import CheckboxDropdown from "../Common/CheckboxDropdown";
import AdminOnlyFieldGlyph from "../Common/AdminOnlyFieldGlyph";
import GroupedNumberInput from "../Common/GroupedNumberInput";
import { isFormattedNumberField } from "../../utils/customFieldValue";
import ActiveMark from "../Common/ActiveMark";
import { segmentPadding } from "../Common/segmentPadding";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { refocusOpener } from "../../utils/refocusOpener";
import { useAnchoredPlacementFit, POPOVER_VIEWPORT_MARGIN, visibleMaxHeight, clampLeftToVisible } from "../../hooks/useAnchoredPlacement";
import { useOverflowFade } from "../../hooks/useOverflowFade";
import {
  isRuleComplete,
  isPresenceOp,
  isTextRuleType,
  opsForFieldType,
  ruleValues,
  withRuleValues,
  type FieldRuleJoin,
  type FieldRuleOp,
  type RuleFieldType,
} from "../../utils/fieldRules";
import {
  LANE_FILTER_MAX_ITEMS,
  LANE_FILTER_MAX_RULES,
  LANE_FILTER_MAX_STRING,
  LANE_FILTER_MAX_VALUES,
  laneRuleCount,
  isLaneBuiltinField,
  nextLaneItemId,
  ignoredRulesText,
  summarizeLaneFilter,
  withHideUnmatched,
  withLaneItems,
  type LaneBuiltinFieldDef,
  laneRuleText,
  laneValueLabel,
  type LaneFieldKey,
  type LaneFilter,
  type LaneFilterItem,
  type LaneRule,
  type LaneValueFormatter,
} from "../../utils/laneFilter";
import { usePeople } from "../../contexts/PeopleContext";
import { PERSON_ME, personFilterOptions } from "../../utils/people";

const PANEL_WIDTH = 560;
/** Above the popover's own 25 so Escape in an open inner menu closes only that menu. */
const INNER_ESCAPE_PRIORITY = 26;

const SECONDARY_BTN =
  "text-fg-secondary hover:text-fg hover:bg-surface-hover px-2 py-1 rounded text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed";
const OP_LABELS: Record<FieldRuleOp, string> = { is: "is", is_not: "is not", contains: "contains", not_contains: "does not contain", wildcard: "matches wildcard", between: "between", is_set: "is set", is_empty: "is empty" };
/** No text choices for a field: no lane carries a value for it yet. */
const NO_CHOICES: string[] = [];
/** Operators that take a typed operand instead of a choice from the lanes' values. */
const TYPED_OPS: readonly FieldRuleOp[] = ["contains", "not_contains", "wildcard"];
const isTypedOp = (op: FieldRuleOp) => TYPED_OPS.includes(op);
/** Typed-text placeholder; Contact email's never implies an anchored match (#2336). */
const TEXT_PLACEHOLDER = "Text to match";
const EMAIL_PLACEHOLDER = "e.g. @acme.com";
const WILDCARD_HINT = "Use * for any text and ? for one character. It matches any part of the value.";

const INPUT_CLS =
  "bg-surface border border-line rounded px-2 py-1 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent";

interface Props {
  filter: LaneFilter | undefined;
  /** Already limited to what this viewer may rule on (laneFilterFields). */
  fields: (SwimlaneCustomFieldDefinition | LaneBuiltinFieldDef)[];
  onChange: (next: LaneFilter | undefined) => void;
  anchorRect: DOMRect;
  triggerRef: RefObject<HTMLButtonElement | null>;
  /** refocus = true returns focus to the trigger (Escape, Done). */
  onClose: (refocus: boolean) => void;
  fmt: LaneValueFormatter;
  id: string;
  /** Text/url field id to the lanes' distinct values (laneTextValueChoices). */
  textChoices?: Map<LaneFieldKey, string[]>;
  /** #2214 — a card filter or Show chip is active, so hideUnmatched has an effect. */
  cardFilterActive?: boolean;
  /** #2337 — rules dropped because this viewer cannot use their field (countUnusableLaneRules). */
  ignoredCount?: number;
  /** #2660 — focus this field's rule on open, adding one when the filter has none for it. */
  preselectField?: LaneFieldKey | null;
  /**
   * Where the popover is portaled (default <body>). The Filter panel passes an empty host inside itself (#2748), so
   * the popover is part of the panel's modal dialog: the panel's trap, `aria-modal` and outside-click test hold, and
   * the popover traps Tab in itself on top of the panel's trap.
   */
  container?: HTMLElement;
}

type FocusTarget = { kind: "row"; id: number } | { kind: "add" };

/**
 * Clears a rule's open-menu keys when the rule row unmounts. A select inside
 * the row that unmounts alone (field change swaps the value select) is covered
 * by the dropdown closing itself; this covers whole-row removal (#2231).
 */
/** #1392 — choosing a person field starts at "is Me", which is "My accounts". */
function defaultOperand(t: RuleFieldType | undefined): { value?: string } {
  return t === "person" ? { value: PERSON_ME } : {};
}

function MenuUnmountGuard({ ruleId, onGone }: { ruleId: number; onGone: (key: string, open: boolean) => void }) {
  useEffect(
    () => () => { for (const k of ["field", "op", "value"]) onGone(`${ruleId}:${k}`, false); },
    [ruleId, onGone],
  );
  return null;
}

/**
 * Lane filter rule builder (#2205). Non-modal, untrapped `role="dialog"`
 * following ColumnPolicyPopover: placement from useAnchoredPlacementFit (`keepSide`, #3005), Escape
 * at the dropdown tier (25, inner menus 26), outside click closes without
 * refocus, and focus leaving the panel closes it.
 *
 * Complete rules apply live (filters are reversible view state); Done only
 * closes. Inner menus are deliberately not portaled: a portaled menu would sit
 * outside the panel and the focusin-outside close would fire on it.
 *
 * The popover itself is portaled out of its trigger's DOM (#2697/#2748): the filter bar
 * is a single scrolling line on phones, so the bar's copy goes to <body>. The Filter
 * panel opens it from its Lanes row's Edit rules control (#2748) and portals it into an
 * empty host inside the panel (`container`), so it is part of the panel's modal dialog;
 * `position: fixed` is not clipped there (the panel has no transform), and z-[60] puts
 * it above the panel's other content. Outside the bar, it lifts its own controls to
 * 44px on phones (`max-sm:` rules on its root).
 */
export default function LaneFilterPopover({ filter, fields, onChange, anchorRect, triggerRef, onClose, fmt, id, textChoices, cardFilterActive = false, ignoredCount = 0, preselectField = null, container }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  // Inside the Filter panel (#2748) the popover is a nested dialog of a modal one: Tab cycles inside it, and the
  // trap stack lets only this innermost trap act. In the filter bar it stays untrapped (focus leaving closes it).
  useFocusTrap(panelRef, container !== undefined);
  const listRef = useRef<HTMLDivElement>(null);
  // #2231 — the inner menus are in-flow (not portaled, see frontend/CLAUDE.md
  // #2205), so an `absolute` menu opened from a short rule list is clipped by
  // the list's overflow-y-auto. Track which menus are open, by key, and reserve
  // room for one while any is. A Set (not a counter) so a menu whose select
  // unmounts while open (row removed, field changed) cannot leave it stuck.
  const [openMenus, setOpenMenus] = useState<ReadonlySet<string>>(() => new Set());
  const trackMenu = useCallback((key: string, open: boolean) => {
    setOpenMenus((prev) => {
      if (prev.has(key) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(key); else next.delete(key);
      return next;
    });
  }, []);
  // Room the open menu needs below the list's top edge, measured from the menu
  // itself: the menu has no max-height in flow, so any fixed reserve fails once
  // the menu's row sits low in a long list. Capped by the list's max-height in
  // CSS; the scroll effect below then brings the menu into view.
  const [menuReserve, setMenuReserve] = useState<number | null>(null);
  const people = usePeople();
  /** #1392 — `textChoices` also carries the values lanes hold in each person field. */
  const personOptions = (r: LaneRule) =>
    personFilterOptions(people, (r.field !== null && textChoices?.get(r.field)) || [], ruleValues(r));
  const readsAsId = `${id}-reads-as`;
  const headingId = `${id}-heading`;
  const items = filter?.items ?? [];
  const ruleCount = laneRuleCount(filter);
  const fieldsById = new Map<LaneFieldKey, SwimlaneCustomFieldDefinition | LaneBuiltinFieldDef>(fields.map((f) => [f.id, f]));
  const typeOf = (r: LaneRule): RuleFieldType | null =>
    r.field === null ? null : ((fieldsById.get(r.field)?.field_type as RuleFieldType | undefined) ?? null);

  const summary = summarizeLaneFilter(filter, fields, fmt, ignoredCount);

  const lastWidthRef = useRef(typeof window === "undefined" ? 0 : window.innerWidth);
  // #3005 — a rule builder grows as rules are added. `keepSide` keeps it on the side it
  // opened on (its anchored edge never moves) and returns the room there as
  // `panelMaxHeight`; the panel is capped with it and the rule list scrolls inside,
  // instead of the panel jumping above the trigger and then pinning to the bottom.
  // Reads-as is in the deps because its text wraps as rule values change.
  const { top, maxHeight: panelMaxHeight } = useAnchoredPlacementFit(panelRef, {
    anchor: { top: anchorRect.top, bottom: anchorRect.bottom },
    keepSide: true,
    deps: [ruleCount, items.length, menuReserve, summary.readsAs],
    // A soft keyboard resizes the viewport (height only) when a value input takes focus; closing on that would shut
    // the popover as the user starts typing. Ignore a height-only resize while focus is inside it, like the Filter
    // panel does (#2697).
    onResize: () => {
      const widthChanged = window.innerWidth !== lastWidthRef.current;
      lastWidthRef.current = window.innerWidth;
      if (!widthChanged && panelRef.current?.contains(document.activeElement)) return;
      refocusOpener(panelRef.current, triggerRef.current);
      onClose(false);
    },
    // Not the hook's `opener`: the resize above can keep the popover open.
    onOutsideScroll: () => { refocusOpener(panelRef.current, triggerRef.current); onClose(false); },
  });
  useLayoutEffect(() => {
    const list = listRef.current;
    const panel = panelRef.current;
    const menu = openMenus.size > 0 ? list?.querySelector<HTMLElement>('[role="menu"]') : null;
    if (!list || !panel || !menu) { setMenuReserve(null); return; }
    const top = menu.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    const reserve = Math.ceil(top + menu.offsetHeight) + 8;
    // #3005 — the reserve stays inside the panel's cap: a list min-height past the
    // room left by the chrome would push the footer out of the panel. The menu then
    // scrolls into view inside the list (below), as it does in a long list.
    const listRoom = panelMaxHeight === undefined ? reserve : panelMaxHeight - (panel.offsetHeight - list.offsetHeight);
    setMenuReserve(Math.max(0, Math.min(reserve, listRoom)));
  }, [openMenus, panelMaxHeight]);
  useLayoutEffect(() => {
    const list = listRef.current;
    const menu = menuReserve !== null ? list?.querySelector<HTMLElement>('[role="menu"]') : null;
    if (!list || !menu) return;
    const menuTop = menu.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    const menuBottom = menuTop + menu.offsetHeight;
    // Show the whole menu when it fits; when it is taller than the list, start
    // at its first option (keeping the trigger row in view) so all are reachable.
    if (menuBottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = Math.max(list.scrollTop, Math.min(menuBottom + 8 - list.clientHeight, menuTop - 40));
    }
  }, [menuReserve]);

  useDropdownEscape(true, () => onClose(true), triggerRef);

  useEffect(() => {
    const outside = (target: Node) => !panelRef.current?.contains(target) && !triggerRef.current?.contains(target);
    const onDown = (e: MouseEvent) => { if (outside(e.target as Node)) onClose(false); };
    const onFocusIn = (e: FocusEvent) => { if (outside(e.target as Node)) onClose(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [onClose, triggerRef]);

  const { moreBelow, onScroll } = useOverflowFade(listRef, [ruleCount, items.length, panelMaxHeight]);

  // Focus moves are requested by an action and applied after the commit that
  // renders the target, so a newly added row's trigger exists when focused.
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const placed = top !== null;
  const openedRef = useRef(false);
  // Captured at mount: the control clears the prop once the popover is open (#2660).
  const preselectRef = useRef(preselectField);
  useEffect(() => {
    if (!placed || openedRef.current) return;
    openedRef.current = true;
    const want = preselectRef.current;
    if (want !== null && fieldsById.has(want)) {
      const existing = items.flatMap((it) => (it.kind === "rule" ? [it] : it.rules)).find((r) => r.field === want);
      if (existing) { setFocusTarget({ kind: "row", id: existing.id }); return; }
      if (canAdd) {
        // The first operator of the field's own type: "is" is never valid on a number or date (isRuleComplete).
        const wantType = fieldsById.get(want)?.field_type as RuleFieldType | undefined;
        const r: LaneRule = { ...newRule("and"), field: want, op: wantType ? opsForFieldType(wantType)[0] : "is", ...defaultOperand(wantType) };
        commit([...items, r]);
        setFocusTarget({ kind: "row", id: r.id });
        return;
      }
    }
    const first = items[0];
    setFocusTarget(first ? { kind: "row", id: first.kind === "rule" ? first.id : first.rules[0].id } : { kind: "add" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot on first placement
  }, [placed]);
  useLayoutEffect(() => {
    if (!focusTarget || !placed) return;
    const panel = panelRef.current;
    const el =
      focusTarget.kind === "add"
        ? panel?.querySelector<HTMLElement>("[data-lane-add]")
        : panel?.querySelector<HTMLElement>(`[data-lane-row="${focusTarget.id}"] button`);
    el?.focus();
    setFocusTarget(null);
  }, [focusTarget, placed]);

  // withLaneItems keeps hideUnmatched (#2214) when the rules change or are all removed.
  const commit = (next: LaneFilterItem[]) => onChange(withLaneItems(filter, next));

  const newRule = (join: FieldRuleJoin, idOffset = 0): LaneRule => ({
    kind: "rule", id: nextLaneItemId(filter) + idOffset, join, field: null, op: "is",
  });

  const canAdd = ruleCount < LANE_FILTER_MAX_RULES && items.length < LANE_FILTER_MAX_ITEMS;

  const addRule = () => {
    const r = newRule("and");
    commit([...items, r]);
    setFocusTarget({ kind: "row", id: r.id });
  };
  const addGroup = () => {
    const gid = nextLaneItemId(filter);
    const r = newRule("and", 1);
    commit([...items, { kind: "group", id: gid, join: "and", rules: [r] }]);
    setFocusTarget({ kind: "row", id: r.id });
  };
  const addToGroup = (gid: number) => {
    const r = newRule("and");
    commit(items.map((it) => (it.kind === "group" && it.id === gid ? { ...it, rules: [...it.rules, r] } : it)));
    setFocusTarget({ kind: "row", id: r.id });
  };

  // Flattened leaf order drives "Filter {n}" numbering and remove-focus.
  const leaves: LaneRule[] = items.flatMap((it) => (it.kind === "rule" ? [it] : it.rules));
  const leafNumber = new Map(leaves.map((r, i) => [r.id, i + 1]));
  const groupNumber = new Map(items.filter((it) => it.kind === "group").map((g, i) => [g.id, i + 1]));

  const focusAfterRemoving = (removedIds: number[]) => {
    const idx = leaves.findIndex((r) => r.id === removedIds[0]);
    const remaining = leaves.filter((r) => !removedIds.includes(r.id));
    const next = remaining[idx] ?? remaining[idx - 1];
    setFocusTarget(next ? { kind: "row", id: next.id } : { kind: "add" });
  };

  const removeRule = (rid: number) => {
    const next: LaneFilterItem[] = [];
    for (const it of items) {
      if (it.kind === "rule") {
        if (it.id !== rid) next.push(it);
      } else {
        const rules = it.rules.filter((r) => r.id !== rid);
        // Removing a group's last row removes the group.
        if (rules.length > 0) next.push(rules.length === it.rules.length ? it : { ...it, rules });
      }
    }
    commit(next);
    focusAfterRemoving([rid]);
  };
  const removeGroup = (gid: number) => {
    const g = items.find((it) => it.id === gid && it.kind === "group");
    commit(items.filter((it) => it !== g));
    focusAfterRemoving(g && g.kind === "group" ? g.rules.map((r) => r.id) : []);
  };
  const updateRule = (rid: number, patch: Partial<LaneRule>) => {
    const apply = (r: LaneRule) => (r.id === rid ? { ...r, ...patch } : r);
    commit(items.map((it) => (it.kind === "rule" ? apply(it) : { ...it, rules: it.rules.map((element) => apply(element)) })));
  };
  const setItemJoin = (iid: number, join: FieldRuleJoin) =>
    commit(items.map((it) => (it.id === iid ? { ...it, join } : it)));

  const hideUnmatched = filter?.hideUnmatched === true;
  const hideHelpId = `${id}-hide-unmatched-help`;

  const itemName = (it: LaneFilterItem) =>
    it.kind === "rule" ? `filter ${leafNumber.get(it.id)}` : `group ${groupNumber.get(it.id)}`;

  // Text `is` / `is not` choices: the lanes' values, plus a stored value no
  // lane carries any more (from a saved filter or link), so it stays visible
  // and removable instead of reading as "Choose a value".
  const choicesFor = (r: LaneRule): string[] => {
    const base = (r.field !== null && textChoices?.get(r.field)) || NO_CHOICES;
    const v = r.value?.trim();
    if (!v || base.some((c) => c.toLowerCase() === v.toLowerCase())) return base;
    return [...base, v].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  };

  const changeOp = (r: LaneRule, op: FieldRuleOp) => {
    if (op === r.op) return;
    if (isPresenceOp(op)) {
      // #2247 — a presence operator has no operand; the server rejects a stray value.
      updateRule(r.id, { op, value: undefined });
      return;
    }
    if (isTypedOp(op)) {
      updateRule(r.id, { op, value: r.value ?? "" });
      return;
    }
    if (isTypedOp(r.op)) {
      // Typed text carries over only when it names a lane value, in that
      // value's own spelling; otherwise the rule waits for a choice.
      const v = r.value?.trim().toLowerCase();
      const hit = v ? choicesFor({ ...r, value: undefined }).find((c) => c.toLowerCase() === v) : undefined;
      updateRule(r.id, { op, value: hit });
      return;
    }
    updateRule(r.id, { op });
  };

  // Reserve for the header, Reads-as, the hide-unmatched row (#2214) and the footer,
  // plus the ignored-rules line (#2337) while it shows.
  const listMaxHeight = visibleMaxHeight(2 * POPOVER_VIEWPORT_MARGIN, ignoredCount > 0 ? "15rem" : "12.5rem");

  const renderRule = (r: LaneRule) => {
    const n = leafNumber.get(r.id) as number;
    const t = typeOf(r);
    const def = r.field === null ? undefined : fieldsById.get(r.field);
    const complete = isRuleComplete(r, t);
    const ops = t ? opsForFieldType(t) : [];
    const textType = t !== null && isTextRuleType(t);
    const valueChoices = textType && !isTypedOp(r.op) ? choicesFor(r) : NO_CHOICES;
    const laneValues = new Set(((r.field !== null && textChoices?.get(r.field)) || NO_CHOICES).map((c) => c.toLowerCase()));
    const removeName = `Remove filter ${n}: ${complete && t && def ? laneRuleText(r, def, fmt) : "incomplete"}`;
    return (
      <div key={r.id} data-lane-row={r.id} className="flex flex-wrap items-center gap-2">
        <MenuUnmountGuard ruleId={r.id} onGone={trackMenu} />
        <SingleSelectDropdown<LaneFieldKey>
          label="Choose a field"
          onOpenChange={(o) => trackMenu(`${r.id}:field`, o)}
          ariaLabel={`Filter ${n} field`}
          className="w-40 justify-between"
          labelClassName="truncate"
          triggerTitle={def?.name}
          escapePriority={INNER_ESCAPE_PRIORITY}
          options={fields.map((d) => ({
            value: d.id,
            label: d.name,
            icon: d.is_admin_only ? <AdminOnlyFieldGlyph className="w-3 h-3 text-fg-tertiary shrink-0" /> : undefined,
            // #2336 — headings show only when both groups are present.
            group: isLaneBuiltinField(d.id) ? "Built-in" : "Custom fields",
          }))}
          selected={r.field}
          onChange={(fid) => {
            if (fid === null || fid === r.field) return;
            const nt = fieldsById.get(fid)?.field_type as RuleFieldType;
            // A new field resets the operator and operands: they are typed.
            updateRule(r.id, { field: fid, op: opsForFieldType(nt)[0], value: undefined, values: undefined, min: undefined, max: undefined, ...defaultOperand(nt) });
          }}
        />
        {ops.length > 1 ? (
          <SingleSelectDropdown<FieldRuleOp>
            label="is"
            onOpenChange={(o) => trackMenu(`${r.id}:op`, o)}
            ariaLabel={`Filter ${n} operator`}
            className="w-40 justify-between"
            escapePriority={INNER_ESCAPE_PRIORITY}
            options={ops.map((op) => ({ value: op, label: OP_LABELS[op] }))}
            selected={ops.includes(r.op) ? r.op : ops[0]}
            onChange={(op) => { if (op) changeOp(r, op); }}
          />
        ) : (
          <span className="text-sm text-fg-tertiary w-40">{t ? OP_LABELS[ops[0]] : ""}</span>
        )}
        {t === "checkbox" && def && (
          <div className="flex-1 min-w-[10rem]">
            <SingleSelectDropdown<string>
              label="Choose Yes or No"
              onOpenChange={(o) => trackMenu(`${r.id}:value`, o)}
              ariaLabel={`Filter ${n} value`}
              className="w-full justify-between"
              escapePriority={INNER_ESCAPE_PRIORITY}
              options={[{ value: "true", label: "Yes" }, { value: "false", label: "No" }]}
              selected={r.value === "true" || r.value === "false" ? r.value : null}
              onChange={(v) => updateRule(r.id, { value: v ?? "" })}
            />
          </div>
        )}
        {t === "multi_select" && def && (
          <div className="flex-1 min-w-[10rem]">
            {/* #2659 — several values, picked with the card multi-select filter's
                checklist. The menu stays inline: a portaled one sits outside
                the panel, and focus moving into it would close the popover. */}
            <CheckboxDropdown<string>
              label={`Filter ${n} values`}
              placeholder="Choose values"
              ariaLabel={`Filter ${n} value`}
              menuMode="inline"
              triggerClassName="w-full justify-between max-sm:min-h-11"
              escapePriority={INNER_ESCAPE_PRIORITY}
              // A stored value that is no longer a choice stays listed, and says so, so it can be removed.
              options={[...def.choices, ...ruleValues(r).filter((v) => !def.choices.includes(v))].map((c) => ({ value: c, label: def.choices.includes(c) ? c : `${c} (not a choice)` }))}
              // Kept in the field's choice order, so the chip reads the same however they were picked.
              selected={ruleValues(r)}
              onChange={(picked) => {
                // A soft cap refuses the extra tick rather than letting the server reject the save.
                if (picked.length > LANE_FILTER_MAX_VALUES && picked.length > ruleValues(r).length) return;
                const order = [...def.choices, ...picked.filter((v) => !def.choices.includes(v))];
                updateRule(r.id, withRuleValues(order.filter((v) => picked.includes(v))));
              }}
            />
          </div>
        )}
        {t === "person" && def && (
          <div className="flex-1 min-w-[10rem]">
            <CheckboxDropdown<string>
              label={`Filter ${n} values`}
              placeholder="Choose people"
              ariaLabel={`Filter ${n} value`}
              menuMode="inline"
              triggerClassName="w-full justify-between max-sm:min-h-11"
              escapePriority={INNER_ESCAPE_PRIORITY}
              options={personOptions(r)}
              selected={ruleValues(r)}
              onChange={(picked) => {
                if (picked.length > LANE_FILTER_MAX_VALUES && picked.length > ruleValues(r).length) return;
                // Kept in the list's order, so the chip reads the same however they were picked.
                updateRule(r.id, withRuleValues(personOptions(r).map((o) => o.value).filter((v) => picked.includes(v))));
              }}
            />
          </div>
        )}
        {(t === "dropdown" || t === "enum") && def && !isPresenceOp(r.op) && (
          <div className="flex-1 min-w-[10rem]">
            <SingleSelectDropdown<string>
              label="Choose a value"
              onOpenChange={(o) => trackMenu(`${r.id}:value`, o)}
              ariaLabel={`Filter ${n} value`}
              className="w-full justify-between"
              labelClassName="truncate"
              escapePriority={INNER_ESCAPE_PRIORITY}
              options={def.choices.map((c) => ({ value: c, label: laneValueLabel(def, c, fmt) }))}
              selected={r.value ? r.value : null}
              onChange={(v) => updateRule(r.id, { value: v ?? "" })}
              // #3133: Lane lists every swimlane on the board, which can be many: let the reader search it.
              searchLabel={r.field === "lane" ? "Search swimlanes" : undefined}
            />
          </div>
        )}
        {textType && def && isTypedOp(r.op) && (
          <div className="flex-1 min-w-[10rem]">
            <input
              type="text"
              value={r.value ?? ""}
              placeholder={r.field === "contact_email" ? EMAIL_PLACEHOLDER : TEXT_PLACEHOLDER}
              maxLength={LANE_FILTER_MAX_STRING}
              aria-label={`Filter ${n} ${def.name} ${OP_LABELS[r.op]}`}
              aria-describedby={r.op === "wildcard" ? `lane-rule-${r.id}-hint` : undefined}
              onChange={(e) => updateRule(r.id, { value: e.target.value })}
              className={`${INPUT_CLS} w-full`}
            />
            {r.op === "wildcard" && (
              <p id={`lane-rule-${r.id}-hint`} className="text-xs text-fg-tertiary mt-1">{WILDCARD_HINT}</p>
            )}
          </div>
        )}
        {textType && def && !isTypedOp(r.op) && (
          <div className="flex-1 min-w-[10rem]">
            {valueChoices.length > 0 ? (
              <SingleSelectDropdown<string>
                label="Choose a value"
                onOpenChange={(o) => trackMenu(`${r.id}:value`, o)}
                ariaLabel={`Filter ${n} value`}
                className="w-full justify-between"
                labelClassName="truncate"
                escapePriority={INNER_ESCAPE_PRIORITY}
                // A kept stored value says why it matches nothing (#2226 ux-review).
                options={valueChoices.map((c) => ({ value: c, label: laneValues.has(c.toLowerCase()) ? c : `${c} (no lane has this)` }))}
                selected={valueChoices.find((c) => c.toLowerCase() === r.value?.trim().toLowerCase()) ?? null}
                onChange={(v) => updateRule(r.id, { value: v ?? "" })}
              />
            ) : (
              <span className="text-xs text-fg-tertiary">No lane has a value yet. Use contains or matches wildcard to match text.</span>
            )}
          </div>
        )}
        {t === "number" && def && (
          <div className="flex items-center gap-2 flex-1 min-w-[12rem]">
            <GroupedNumberInput
              grouped={"number_style" in def && isFormattedNumberField(def)}
              value={r.min ?? ""}
              placeholder="Any"
              aria-label={`Filter ${n} ${def.name} from`}
              onValueChange={(min) => updateRule(r.id, { min })}
              className={`${INPUT_CLS} w-24`}
            />
            <span className="text-xs text-fg-tertiary">to</span>
            <GroupedNumberInput
              grouped={"number_style" in def && isFormattedNumberField(def)}
              value={r.max ?? ""}
              placeholder="Any"
              aria-label={`Filter ${n} ${def.name} to`}
              onValueChange={(max) => updateRule(r.id, { max })}
              className={`${INPUT_CLS} w-24`}
            />
          </div>
        )}
        {t === "date" && def && (
          <div className="flex items-center gap-2 flex-1 min-w-[12rem]">
            <input
              type="date"
              value={r.min ?? ""}
              placeholder="Any"
              aria-label={`Filter ${n} ${def.name} from`}
              onChange={(e) => updateRule(r.id, { min: e.target.value })}
              className={`${INPUT_CLS} w-36`}
            />
            <span className="text-xs text-fg-tertiary">to</span>
            <input
              type="date"
              value={r.max ?? ""}
              placeholder="Any"
              aria-label={`Filter ${n} ${def.name} to`}
              onChange={(e) => updateRule(r.id, { max: e.target.value })}
              className={`${INPUT_CLS} w-36`}
            />
          </div>
        )}
        {!t && <span className="flex-1" />}
        <button
          type="button"
          aria-label={removeName}
          title="Remove filter"
          onClick={() => removeRule(r.id)}
          className="w-6 h-6 rounded hover:bg-surface-hover text-fg-tertiary hover:text-fg flex items-center justify-center shrink-0 ml-auto focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
    );
  };

  return createPortal(
    <div
      ref={panelRef}
      id={id}
      role="dialog"
      tabIndex={-1}
      data-lane-filter-popover
      aria-labelledby={headingId}
      aria-describedby={readsAsId}
      // flex-col + maxHeight (#3005): only the rule list (min-h-0) shrinks when the panel is capped.
      className="fixed z-[60] flex flex-col bg-surface border border-line-strong rounded-lg shadow-xl focus:outline-none max-sm:[&_button]:min-h-11 max-sm:[&_input:not([type=checkbox]):not([type=radio])]:min-h-11"
      // Single-key board shortcuts (`f`, `e`, …) listen on the document and only
      // skip text fields, so a printable key on a button in here would reach
      // them. Escape and modified keys still propagate (the Escape stack).
      onKeyDown={(e) => {
        if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
      }}
      style={{
        top: top ?? 0,
        left: clampLeftToVisible(anchorRect.left, PANEL_WIDTH),
        width: `min(${PANEL_WIDTH}px, calc(100vw - ${2 * POPOVER_VIEWPORT_MARGIN}px))`,
        maxHeight: panelMaxHeight,
        visibility: top === null ? "hidden" : undefined,
      }}
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-line">
        <h2 id={headingId} className="text-sm font-medium text-fg">Lane filters</h2>
        {items.length > 0 && (
          <button
            type="button"
            className={`${SECONDARY_BTN} ml-auto`}
            onClick={() => { commit([]); setFocusTarget({ kind: "add" }); }}
          >
            Clear lane filters
          </button>
        )}
      </div>
      <div className="relative flex flex-col min-h-0">
        <div
          ref={listRef}
          onScroll={onScroll}
          className="min-h-0 relative overflow-y-auto px-3 py-2 flex flex-col gap-1.5 scroll-pb-10"
          // Viewport minus margins and the header, Reads-as and footer chrome
          // chrome.
          style={{
            maxHeight: listMaxHeight,
            // While a menu is open, keep the list tall enough to show it (#2231).
            minHeight: menuReserve !== null ? `min(${menuReserve}px, ${listMaxHeight})` : undefined,
          }}
        >
          {items.length === 0 && <p className="text-xs text-fg-muted italic">No lane filters yet.</p>}
          {items.map((it, i) => (
            <div key={it.id} className="flex flex-col gap-1.5">
              {i > 0 && (
                <JoinToggle
                  label={`Join ${itemName(items[i - 1])} and ${itemName(it)}`}
                  join={it.join}
                  onChange={(j) => setItemJoin(it.id, j)}
                />
              )}
              {it.kind === "rule" ? (
                renderRule(it)
              ) : (
                <div className="border border-line-strong rounded p-2 flex flex-col gap-1.5" data-lane-group={it.id}>
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary">Group {groupNumber.get(it.id)}</span>
                    <button
                      type="button"
                      disabled={!canAdd}
                      className="ml-auto text-xs text-fg-secondary hover:text-fg underline-offset-2 hover:underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40"
                      onClick={() => addToGroup(it.id)}
                    >
                      + Add filter to group
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove group ${groupNumber.get(it.id)}`}
                      className="text-xs text-fg-secondary hover:text-fg underline-offset-2 hover:underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                      onClick={() => removeGroup(it.id)}
                    >
                      Remove group
                    </button>
                  </div>
                  {it.rules.map((r, j) => (
                    <div key={r.id} className="flex flex-col gap-1.5">
                      {j > 0 && (
                        <JoinToggle
                          label={`Join filter ${leafNumber.get(it.rules[j - 1].id)} and filter ${leafNumber.get(r.id)}`}
                          join={r.join}
                          onChange={(jn) => updateRule(r.id, { join: jn })}
                        />
                      )}
                      {renderRule(r)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
        {moreBelow && (
          <div aria-hidden="true" className="absolute bottom-0 left-0 right-0 h-8 bg-gradient-to-t from-surface to-transparent pointer-events-none" />
        )}
      </div>
      {/* #2337 — a standing fact about the viewer's role, so static and not dismissible;
          the Reads-as status below carries the same text for screen readers. */}
      {ignoredCount > 0 && (
        <p className="flex items-center gap-2 px-3 py-2 border-t border-line bg-warning/10 text-xs text-warning-on-tint" data-testid="lane-filter-ignored">
          <svg aria-hidden="true" className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="8" cy="8" r="6.5" />
            <line x1="8" y1="7" x2="8" y2="11.5" />
            <circle cx="8" cy="4.75" r="0.5" fill="currentColor" />
          </svg>
          <span aria-hidden="true">{ignoredRulesText(ignoredCount)}</span>
        </p>
      )}
      <p id={readsAsId} role="status" aria-live="polite" aria-atomic="true" className="px-3 py-2 border-t border-line text-xs text-fg-tertiary min-h-4">
        {summary.readsAs}
      </p>
      {/* #2214 — a setting on the lane filter, not a rule. Stays visible and keeps its
          value while no card filter is active; the helper line says why it is off. */}
      <div className="px-3 py-2 border-t border-line">
        <label className={`flex items-center gap-2 max-sm:min-h-11 select-none ${cardFilterActive ? "cursor-pointer" : "cursor-not-allowed"}`}>
          <input
            type="checkbox"
            checked={hideUnmatched}
            disabled={!cardFilterActive}
            aria-describedby={hideHelpId}
            onChange={(e) => onChange(withHideUnmatched(filter, e.target.checked))}
            className="w-4 h-4 rounded accent-primary shrink-0 disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            data-testid="lane-filter-hide-unmatched"
          />
          <span className="text-xs text-fg-secondary">Hide lanes with no matching cards</span>
        </label>
        <p id={hideHelpId} className="mt-0.5 pl-6 text-xs text-fg-tertiary">While a card filter or Show chip is active.</p>
      </div>
      <div className="flex items-center gap-3 px-3 py-2 border-t border-line">
        <button type="button" data-lane-add className={SECONDARY_BTN} disabled={!canAdd} onClick={addRule}>
          + Add filter
        </button>
        <button type="button" className={SECONDARY_BTN} disabled={!canAdd} onClick={addGroup}>
          + Add group
        </button>
        <button
          type="button"
          onClick={() => onClose(true)}
          className="ml-auto bg-button-primary hover:bg-button-primary-hover text-on-primary px-3 py-1 rounded text-sm focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-surface"
        >
          Done
        </button>
      </div>
    </div>,
    container ?? document.body,
  );
}

/**
 * Segmented And/Or connector (#2205). Two real buttons with `aria-pressed`;
 * the pressed one carries the ActiveMark check (#2185) and is bold as well as
 * tinted, so the state is never conveyed by color alone.
 */
/** #3048 — `texts` relabels the two segments (the Label filter reads "All" / "Any"); the values stay "and" / "or". */
export function JoinToggle({ label, join, onChange, texts = { and: "And", or: "Or" } }: { label: string; join: FieldRuleJoin; onChange: (j: FieldRuleJoin) => void; texts?: { and: string; or: string } }) {
  const btn = (j: FieldRuleJoin, text: string, extra = "") => (
    <button
      type="button"
      aria-pressed={join === j}
      onClick={() => onChange(j)}
      className={`inline-flex items-center justify-center gap-1 min-h-6 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 ${segmentPadding(join === j, "px-2")} text-xs transition focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis ${extra} ${
        join === j ? "bg-primary-emphasis/20 text-info-on-tint font-semibold" : "text-fg-tertiary font-normal hover:text-fg-secondary hover:bg-surface-hover"
      }`}
    >
      {join === j && <ActiveMark active />}
      {text}
    </button>
  );
  return (
    <div role="group" aria-label={label} className="inline-flex self-start rounded overflow-hidden border border-line-strong">
      {btn("and", texts.and, "border-r border-line-strong")}
      {btn("or", texts.or)}
    </div>
  );
}

interface ControlProps {
  filter: LaneFilter | undefined;
  fields: (SwimlaneCustomFieldDefinition | LaneBuiltinFieldDef)[];
  onChange: (next: LaneFilter | undefined) => void;
  fmt: LaneValueFormatter;
  /** Complete leaf rules, for the badge. */
  activeRuleCount: number;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  /** Text/url field id to the lanes' distinct values, for text `is` rules. */
  textChoices?: Map<LaneFieldKey, string[]>;
  /** #2214 — passed to the popover's "Hide lanes with no matching cards". */
  cardFilterActive?: boolean;
  /** #2337 — rules ignored because the viewer cannot use their field. */
  ignoredCount?: number;
  preselectField?: LaneFieldKey | null;
  /** Called once the popover has opened, so a later plain click does not preselect again. */
  onPreselectConsumed?: () => void;
}

/** The "Lane filters" trigger in the filter strip plus its popover (renamed from "Lanes" by #2698). */
export function LaneFilterControl({ filter, fields, onChange, fmt, activeRuleCount, triggerRef: externalRef, textChoices, cardFilterActive, ignoredCount, preselectField, onPreselectConsumed }: ControlProps) {
  const ownRef = useRef<HTMLButtonElement>(null);
  const triggerRef = externalRef ?? ownRef;
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const id = useId();
  const popoverId = `lane-filter-${id.replace(/:/g, "")}`;
  const open = anchor !== null;
  useEffect(() => {
    // The request is a one-shot: clear it so a later plain click on Lane filters does not preselect again.
    if (open && preselectField != null) onPreselectConsumed?.();
  }, [open, preselectField, onPreselectConsumed]);
  const hasRules = (filter?.items.length ?? 0) > 0;
  const onClose = useRef((refocus: boolean) => {
    setAnchor(null);
    if (refocus) triggerRef.current?.focus();
  }).current;
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-lane-filter-trigger
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={activeRuleCount > 0 ? `Lane filters, ${activeRuleCount} active` : undefined}
        onClick={() => {
          if (open) setAnchor(null);
          else if (triggerRef.current) setAnchor(triggerRef.current.getBoundingClientRect());
        }}
        className={`bg-surface border rounded px-2 py-1 text-sm focus:outline-none flex items-center gap-1.5 transition shrink-0 focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-sunken ${
          hasRules && activeRuleCount > 0 ? "border-primary-soft text-info" : "border-line-strong text-fg-secondary hover:border-line-emphasis"
        }`}
      >
        Lane filters
        {activeRuleCount > 0 && " "}
        {activeRuleCount > 0 && (
          <span aria-hidden="true" className="bg-primary-emphasis/30 text-info-on-tint text-xs rounded-full px-1.5 tabular-nums">{activeRuleCount}</span>
        )}
        <svg aria-hidden="true" className="w-3 h-3" viewBox="0 0 20 20" fill="currentColor">
          <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.06l3.71-3.83a.75.75 0 111.08 1.04l-4.25 4.39a.75.75 0 01-1.08 0L5.21 8.27a.75.75 0 01.02-1.06z" clipRule="evenodd" />
        </svg>
      </button>
      {anchor && (
        <LaneFilterPopover
          id={popoverId}
          filter={filter}
          fields={fields}
          onChange={onChange}
          anchorRect={anchor}
          triggerRef={triggerRef}
          onClose={onClose}
          fmt={fmt}
          textChoices={textChoices}
          cardFilterActive={cardFilterActive}
          ignoredCount={ignoredCount}
          preselectField={preselectField}
        />
      )}
    </>
  );
}
