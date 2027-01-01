import { NEEDS_REASSIGNMENT_ASSIGNEE, NEEDS_REASSIGNMENT_LABEL, useNeedsReassignment } from "./needsReassignment";
import { Fragment, useMemo, useState } from "react";
import type { BoardFull, BoardUser } from "../../types";
import { userDisplayName } from "../../types";
import { isCardBlocked } from "../../utils/blockedState";
import { parentFilterOptions, parentLaneFilterOptions, type ParentFilter } from "../../utils/parentFilter";
import type { PlannedFilter } from "../../utils/plannedFilter";
import type { EntryFilter } from "../../utils/entryFilter";
import { cardEntryUnmetCount } from "../../utils/entryRequirements";
import { choiceColor, explicitChoiceColor } from "../../utils/customFieldValue";
import { choiceColorBase } from "../../constants/choiceColors";
import { stageSubColumns, isDimensionField } from "../../utils/stages";
import { TRACK_STATE_OPTIONS, PRIORITY_OPTIONS, emptyCustomFieldFilterValue } from "./filterOptions";
import DimensionFilterEditor from "./DimensionFilterEditor";
import NumberFilterEditor from "./NumberFilterEditor";
import { DateFilterEditor, ListFilterEditor, TextFilterEditor } from "./CustomFieldOperatorEditor";
import { listFilterChoices, personFilterValue, switchChoiceFilterOp, switchMultiFilterOp, withListFilterChoices, type ChoiceFilterOp, type MultiFilterOp } from "../../utils/customFieldFilter";
import { DueDateEditor } from "./DueDateEditor";
import { JoinToggle } from "./LaneFilterPopover";
import { usePeople } from "../../contexts/PeopleContext";
import { matchesPersonToken, personFilterOptions } from "../../utils/people";
import type { CustomFieldDefinition } from "../../types";
import type { CustomFieldFilterValue, FilterState } from "./FilterBar";

/** #2694 — a checklist with more options than this gets an inner search. */
const OPTION_SEARCH_AT = 8;
export const EDITOR_FOCUSABLE = "input:not([disabled]),select:not([disabled]),button:not([disabled])";

interface ChecklistOption { key: string; label: string; checked: boolean; onToggle: () => void; dot?: string; count?: number }

/**
 * #2694 — a checklist editor: options with card counts and, over 8 options, an inner search that narrows them.
 * Its query lives here, so closing the row resets it; every toggle applies at once through `onToggle`.
 */
function ChecklistOptions({ label, options, renderOption }: { label: string; options: ChecklistOption[]; renderOption: (o: ChecklistOption) => React.ReactNode }) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  return (
    <div role="group" aria-label={label}>
      {options.length > OPTION_SEARCH_AT && (
        <input
          type="text"
          aria-label={`Search ${label} options`}
          placeholder="Search options"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="w-full mb-1 bg-surface border border-line-strong rounded px-2 py-1 text-sm text-fg-secondary placeholder-fg-muted max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        />
      )}
      {shown.map((o) => renderOption(o))}
      {needle && shown.length === 0 && <p className="px-2 py-1 text-sm text-fg-secondary">No matching options.</p>}
    </div>
  );
}


/** The option lists and card counts the row editors and the panel's value search both read. */
// eslint-disable-next-line react-refresh/only-export-components -- hook co-located with the editors that read it
export function useFilterOptions(board: BoardFull) {
  // Assignee choices: board members plus any assignee on a card who is not in
  // the member list (same rule as FilterBar, #1714).
  const assigneeUsers = useMemo(() => {
    const m = new Map<number, BoardUser>(board.members.map((mem) => [mem.user.id, mem.user]));
    for (const c of board.cards) if (c.assignee && !m.has(c.assignee.id)) m.set(c.assignee.id, c.assignee);
    return [...m.values()];
  }, [board.members, board.cards]);
  const subColumnOptions = useMemo(
    () => board.columns.flatMap((c) => stageSubColumns(c).map((s) => ({ id: s.id, label: `${c.name}: ${s.name}` }))),
    [board.columns],
  );
  /** #2694 — how many cards each checklist option matches; an option no card has reads 0. */
  const counts = useMemo(() => {
    const bump = (m: Map<string, number>, k: string | number) => m.set(String(k), (m.get(String(k)) ?? 0) + 1);
    const assignee = new Map<string, number>(), label = new Map<string, number>(), priority = new Map<string, number>(), custom = new Map<string, number>();
    for (const c of board.cards) {
      bump(assignee, c.assignee ? c.assignee.id : -1);
      for (const l of c.labels ?? []) bump(label, l.id);
      bump(priority, c.priority);
      for (const v of c.custom_field_values ?? []) bump(custom, `${v.field_definition}:${v.value}`);
    }
    return { assignee, label, priority, custom };
  }, [board.cards]);
  const parentOptions = useMemo(() => parentFilterOptions(board.cards), [board.cards]);
  const parentLaneOptions = useMemo(() => parentLaneFilterOptions(board.cards), [board.cards]);
  const customDefs = useMemo(
    () => [...board.custom_field_definitions].sort((a, b) => a.position - b.position),
    [board.custom_field_definitions],
  );

  return { assigneeUsers, subColumnOptions, counts, parentOptions, parentLaneOptions, customDefs };
}

interface Props {
  board: BoardFull;
  /** The panel row to edit: "assignee", "priority", "cf:3" and so on. "lanes" has its own popover. */
  rowId: string;
  filters: FilterState;
  onChange: (next: FilterState) => void;
  /** Keeps radio group names and count descriptions unique per host. */
  idPrefix: string;
  /** For a host that clips: dropdown menus inside the editor render at <body>. */
  portalMenus?: boolean;
}

/**
 * #2694, #2741 — one field's editor, the same in the Filter panel's row and in the popover anchored to a
 * bar chip. Every change applies at once through `onChange`.
 */
export default function FilterRowEditor({ board, rowId, filters, onChange, idPrefix: id, portalMenus = false }: Props) {
  const { assigneeUsers, subColumnOptions, counts, parentOptions, parentLaneOptions, customDefs } = useFilterOptions(board);
  // #3203 — board admins only: the count is the server's, the same predicate as the site page.
  const needsReassignment = useNeedsReassignment();
  const people = usePeople();

  const toggleIn = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  // The count is described, not part of the name, so "Jane" stays the option's name and a screen reader adds "3 cards".
  const checkbox = (key: string, label: string, checked: boolean, onToggle: () => void, dot?: string, count?: number) => (
    <Fragment key={key}>
    <label className={`flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis`}>
      <input type="checkbox" checked={checked} onChange={onToggle} className="accent-primary" aria-describedby={count === undefined ? undefined : `${id}-n-${key}`} />
      {dot && <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: dot }} />}
      <span className="min-w-0 flex-1 break-words">{label}</span>
      {count !== undefined && <span aria-hidden="true" className="shrink-0 text-xs tabular-nums text-fg-secondary">{count}</span>}
    </label>
    {count !== undefined && <span id={`${id}-n-${key}`} className="sr-only">{count === 1 ? "1 card" : `${count} cards`}</span>}
    </Fragment>
  );
  /** A checklist editor over these options (counts, and an inner search past 8 of them). */
  const checklist = (label: string, options: ChecklistOption[]) => (
    <ChecklistOptions label={label} options={options} renderOption={(o) => checkbox(o.key, o.label, o.checked, o.onToggle, o.dot, o.count)} />
  );

  const setCustom = (defId: number, v: CustomFieldFilterValue) =>
    onChange({ ...filters, customFields: { ...filters.customFields, [defId]: v } });

  const customEditor = (def: CustomFieldDefinition) => {
    const v = filters.customFields[def.id] ?? emptyCustomFieldFilterValue(def);
    const inputClass = "w-full bg-surface border border-line-strong rounded px-2 py-1 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
    if (v.kind === "text") {
      return <TextFilterEditor definition={def} value={v} onChange={(next) => setCustom(def.id, next)} inputClass={inputClass} portalMenu={portalMenus} />;
    }
    if (v.kind === "number") {
      return <NumberFilterEditor definition={def} value={v} onChange={(next) => setCustom(def.id, next)} inputClass={inputClass} portalMenu={portalMenus} />;
    }
    if (v.kind === "date") {
      return <DateFilterEditor definition={def} value={v} onChange={(next) => setCustom(def.id, next)} inputClass={inputClass} portalMenu={portalMenus} />;
    }
    if (v.kind !== "choice" && v.kind !== "multi_choice") return null;
    if (def.field_type === "person" && v.kind === "choice") {
      // #1392 — tokens live in `operands`; a collapsed inactive entry has none.
      const op = v.op ?? "in";
      const picked = v.operands ?? [];
      const stored = board.cards.flatMap((c) => c.custom_field_values.filter((x) => x.field_definition === def.id).map((x) => x.value));
      // Counted once per distinct value, not once per option per card.
      const tally = new Map<string, number>();
      for (const x of stored) tally.set(x, (tally.get(x) ?? 0) + 1);
      const list = checklist(def.name, personFilterOptions(people, [...tally.keys()], picked).map((o) => ({
        key: o.value, label: o.label, checked: picked.includes(o.value),
        onToggle: () => setCustom(def.id, personFilterValue(op, toggleIn(picked, o.value))),
        count: [...tally].reduce((n, [x, times]) => (matchesPersonToken(people, o.value, x) ? n + times : n), 0),
      })));
      return <ListFilterEditor<ChoiceFilterOp> name={def.name} multi={false} op={op} onOpChange={(next) => setCustom(def.id, personFilterValue(next, picked))} portalMenu={portalMenus} checklist={list} />;
    }
    // #1847 — the checklist edits whichever key the operator reads (values, or operands for none-of / all-of).
    const values = listFilterChoices(v);
    const choices = def.field_type === "checkbox" ? [{ value: "true", label: "Yes", color: undefined as string | undefined }, { value: "false", label: "No", color: undefined as string | undefined }] : def.choices.map((c) => {
      // Same dot as the filter bar's dropdown filter; multi-select entries carry none there.
      if (def.field_type === "multi_select") return { value: c, label: c, color: undefined };
      const key = explicitChoiceColor(def, c);
      return { value: c, label: c, color: key ? choiceColorBase(key) : choiceColor(c) };
    });
    // #2653 — a dimension field: Resolution, Unassigned, Stale, exact states collapsed.
    if (v.kind === "choice" && isDimensionField(def)) {
      return <DimensionFilterEditor definition={def} value={v} onChange={(next) => setCustom(def.id, next)} choices={choices} stalenessDays={board.staleness_threshold_days ?? 14} />;
    }
    // Counts for the exact-value types; a multi-select stores its values in one string, so it shows none.
    const counted = def.field_type !== "multi_select";
    const list = checklist(def.name, choices.map((c) => ({
      key: c.value, label: c.label, checked: values.includes(c.value), dot: c.color,
      onToggle: () => setCustom(def.id, withListFilterChoices(v, toggleIn(values, c.value))),
      count: counted ? counts.custom.get(`${def.id}:${c.value}`) ?? 0 : undefined,
    })));
    // A checkbox has no operator menu: a missing row is "No" (#1848), so "is empty" means nothing.
    if (def.field_type === "checkbox") return list;
    if (v.kind === "multi_choice") {
      return <ListFilterEditor<MultiFilterOp> name={def.name} multi op={v.op ?? "any"} onOpChange={(op) => setCustom(def.id, switchMultiFilterOp(v, op))} portalMenu={portalMenus} checklist={list} />;
    }
    return <ListFilterEditor<ChoiceFilterOp> name={def.name} multi={false} op={v.op ?? "in"} onOpChange={(op) => setCustom(def.id, switchChoiceFilterOp(v, op))} portalMenu={portalMenus} checklist={list} />;
  };

  const editor = () => {
    switch (rowId) {
      case "search":
        // Same binding as the filter bar's search box: filters.search, which FilterBar/URL sync already persist.
        return (
          <input
            type="text"
            aria-label="Search cards"
            value={filters.search}
            placeholder="Search cards"
            onChange={(e) => onChange({ ...filters, search: e.target.value })}
            className="w-full bg-surface border border-line-strong rounded px-2 py-1 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          />
        );
      case "assignee":
        return checklist("Assignee", [
          { key: "-1", label: "Unassigned", checked: filters.assigneeIds.includes(-1), onToggle: () => onChange({ ...filters, assigneeIds: toggleIn(filters.assigneeIds, -1) }), count: counts.assignee.get("-1") ?? 0 },
          ...(needsReassignment ? [{ key: String(NEEDS_REASSIGNMENT_ASSIGNEE), label: NEEDS_REASSIGNMENT_LABEL, checked: filters.assigneeIds.includes(NEEDS_REASSIGNMENT_ASSIGNEE), onToggle: () => onChange({ ...filters, assigneeIds: toggleIn(filters.assigneeIds, NEEDS_REASSIGNMENT_ASSIGNEE) }), count: needsReassignment.size }] : []),
          ...assigneeUsers.map((u) => ({ key: String(u.id), label: userDisplayName(u), checked: filters.assigneeIds.includes(u.id), onToggle: () => onChange({ ...filters, assigneeIds: toggleIn(filters.assigneeIds, u.id) }), count: counts.assignee.get(String(u.id)) ?? 0 })),
        ]);
      case "label":
        if (board.labels.length === 0) return <div role="group" aria-label="Label"><p className="px-2 py-1 text-sm text-fg-secondary">No labels on this board.</p></div>;
        return (
          <>
            {/* #3048 — the #1309 join control, within one dimension. It shows whenever the board has 2+ labels, so
                checking the second label never pushes the list down under the pointer; it applies with 2+ picked. */}
            {board.labels.length >= 2 && (
              <div data-fp-label-join="" className="flex flex-wrap items-center gap-2 px-2 py-1">
                <span aria-hidden="true" className="text-xs text-fg-secondary">Match labels</span>
                <JoinToggle label="Match labels" texts={{ and: "All", or: "Any" }} join={filters.labelJoin ?? "and"} onChange={(j) => { const { labelJoin: _drop, ...rest } = filters; onChange(j === "or" ? { ...rest, labelJoin: "or" } : rest); }} />
                {filters.labelIds.length < 2 && <span className="text-xs text-fg-secondary">applies with 2+ labels</span>}
              </div>
            )}
            {checklist("Label", board.labels.map((l) => ({ key: String(l.id), label: l.name, checked: filters.labelIds.includes(l.id), onToggle: () => onChange({ ...filters, labelIds: toggleIn(filters.labelIds, l.id) }), dot: l.color, count: counts.label.get(String(l.id)) ?? 0 })))}
          </>
        );
      case "priority":
        return checklist("Priority", PRIORITY_OPTIONS.map((o) => ({ key: o.value, label: o.label, checked: filters.priorities.includes(o.value), onToggle: () => onChange({ ...filters, priorities: toggleIn(filters.priorities, o.value) }), dot: o.color, count: counts.priority.get(o.value) ?? 0 })));
      case "blocked":
        return (
          <div role="group" aria-label="Blocked">
            {checkbox("blocked-only", "Blocked only", !!filters.blockedOnly, () => onChange({ ...filters, blockedOnly: !filters.blockedOnly }), undefined, board.cards.filter(isCardBlocked).length)}
          </div>
        );
      case "dueDate":
        return <DueDateEditor filters={filters} onChange={onChange} name={`${id}-due`} />;
      case "entry": {
        // Counts follow the blockedCount pattern: live cards on the whole board.
        const ctx = { customFieldDefinitions: board.custom_field_definitions, customFieldSets: board.custom_field_sets };
        let unmetCount = 0;
        let overriddenCount = 0;
        for (const c of board.cards) {
          if (c.archived_at || cardEntryUnmetCount(c, board.columns, board.swimlanes, ctx) === 0) continue;
          unmetCount += 1;
          if (c.entry_override_at) overriddenCount += 1;
        }
        const setEntry = (v: EntryFilter | undefined) => {
          const { entryFilter: _dropped, ...rest } = filters;
          onChange(v === undefined ? rest : { ...rest, entryFilter: v });
        };
        return (
          <div role="radiogroup" aria-label="Entry requirements">
            {([[undefined, "Any"], ["unmet", `Unmet entry requirements (${unmetCount})`], ["overridden", `Overridden (${overriddenCount})`]] as const).map(([v, label]) => (
              <label key={v ?? "any"} className="flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis">
                <input type="radio" name={`${id}-entry`} checked={filters.entryFilter === v} onChange={() => setEntry(v)} className="accent-primary" />
                {label}
              </label>
            ))}
          </div>
        );
      }
      case "planned": {
        const setPlanned = (v: PlannedFilter | undefined) => {
          const { plannedFilter: _dropped, ...rest } = filters;
          onChange(v === undefined ? rest : { ...rest, plannedFilter: v });
        };
        return (
          <div role="radiogroup" aria-label="Planned">
            {([[undefined, "Any"], ["hide", "Hide planned"], ["only", "Only planned"]] as const).map(([v, label]) => (
              <label key={v ?? "any"} className="flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis">
                <input type="radio" name={`${id}-planned`} checked={filters.plannedFilter === v} onChange={() => setPlanned(v)} className="accent-primary" />
                {label}
              </label>
            ))}
          </div>
        );
      }
      case "subColumn":
        return (
          <div role="group" aria-label="Sub-column">
            {subColumnOptions.map((o) => checkbox(`sub-${o.id}`, o.label, (filters.subColumnIds ?? []).includes(o.id), () => {
              const next = toggleIn(filters.subColumnIds ?? [], o.id);
              onChange({ ...filters, subColumnIds: next.length > 0 ? next : undefined });
            }))}
          </div>
        );
      case "trackState":
        return (
          <div role="group" aria-label="Column checks" aria-describedby={`${id}-track-hint`}>
            <p id={`${id}-track-hint`} className="px-2 py-1 text-xs text-fg-tertiary">Cards where at least one check shown in their column is in a chosen state. Not set counts as open.</p>
            {TRACK_STATE_OPTIONS.map((o) => checkbox(`track-${o.value}`, o.label, (filters.trackStates ?? []).includes(o.value), () => {
              const next = toggleIn(filters.trackStates ?? [], o.value);
              onChange({ ...filters, trackStates: next.length > 0 ? next : undefined });
            }))}
          </div>
        );
      case "parent": {
        // The standard single-select (as Due date): Any, Any parent, No parent, then each parent the viewer
        // can open, read from the cards' own `parent`; a parent on a board they cannot open is never offered.
        const setParent = (v: ParentFilter | undefined) => {
          const { parentFilter: _dropped, ...rest } = filters;
          onChange(v === undefined ? rest : { ...rest, parentFilter: v });
        };
        const options: { key: string; value: ParentFilter | undefined; label: string }[] = [
          { key: "any-value", value: undefined, label: "Any" },
          { key: "any", value: "any", label: "Any parent" },
          { key: "none", value: "none", label: "No parent" },
          ...parentOptions.map((o) => ({ key: `p-${o.id}`, value: o.id as ParentFilter, label: o.label })),
        ];
        return (
          <div role="radiogroup" aria-label="Parent" className="max-h-64 relative overflow-y-auto">
            {options.map((o) => (
              <label key={o.key} className="flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis">
                <input type="radio" name={`${id}-parent`} checked={filters.parentFilter === o.value} onChange={() => setParent(o.value)} className="accent-primary" />
                <span className="min-w-0 break-words">{o.label}</span>
              </label>
            ))}
          </div>
        );
      }
      case "parentLane": {
        // Any, then each lane of a parent the viewer can open: never a lane on a board they cannot open.
        const setLane = (v: number | undefined) => {
          const { parentLaneFilter: _dropped, ...rest } = filters;
          onChange(v === undefined ? rest : { ...rest, parentLaneFilter: v });
        };
        const options: { key: string; value: number | undefined; label: string }[] = [
          { key: "any-value", value: undefined, label: "Any" },
          ...parentLaneOptions.map((o) => ({ key: `l-${o.id}`, value: o.id, label: o.label })),
        ];
        return (
          <div role="radiogroup" aria-label="Parent lane" className="max-h-64 relative overflow-y-auto">
            {options.map((o) => (
              <label key={o.key} className="flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis">
                <input type="radio" name={`${id}-parent-lane`} checked={filters.parentLaneFilter === o.value} onChange={() => setLane(o.value)} className="accent-primary" />
                <span className="min-w-0 break-words">{o.label}</span>
              </label>
            ))}
          </div>
        );
      }
      default: {
        const def = customDefs.find((d) => `cf:${d.id}` === rowId);
        return def ? customEditor(def) : null;
      }
    }
  };

  return editor();
}
