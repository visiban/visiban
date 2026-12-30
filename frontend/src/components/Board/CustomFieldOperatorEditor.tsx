// #1847 — the Filter panel's operator editors for date, text/URL, dropdown and
// multi-select custom fields, on the #2357 NumberFilterEditor pattern: an
// operator dropdown above the inputs that operator needs. The stored shapes and
// the operator-switch carry-over rules live in utils/customFieldFilter.ts;
// these components only render. A checkbox and a dimension field get no
// operator menu (see the architecture note in utils/customFieldFilter.ts).
import type { ReactNode } from "react";
import type { CustomFieldDefinition } from "../../types";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";
import {
  CHOICE_FILTER_OP_OPTIONS,
  DATE_FILTER_OP_OPTIONS,
  DATE_RELATIVE_OPTIONS,
  MULTI_FILTER_OP_OPTIONS,
  TEXT_FILTER_OP_OPTIONS,
  switchDateFilterOp,
  switchTextFilterOp,
  type DateFilterOp,
  type DateFilterValue,
  type DateRelativePreset,
  type TextFilterOp,
  type TextFilterValue,
} from "../../utils/customFieldFilter";

// Above the Filter panel's own Escape (25) and its save-name input (27), so
// the first Escape closes this menu and a second one closes the panel (#2357).
export const OPERATOR_ESCAPE_PRIORITY = 28;

const EMPTY_HELP = "Matches cards where this field is empty.";
const NOT_EMPTY_HELP = "Matches cards where this field has any value.";

interface MenuProps<T extends string> {
  name: string;
  options: { value: T; label: string }[];
  selected: T;
  onChange: (op: T) => void;
  portalMenu?: boolean;
}

/** The operator dropdown every custom-field editor shares ("Weight operator"). */
export function OperatorMenu<T extends string>({ name, options, selected, onChange, portalMenu = false }: MenuProps<T>) {
  return (
    <SingleSelectDropdown<T>
      label="Operator"
      ariaLabel={`${name} operator`}
      className="w-full justify-between max-sm:min-h-11"
      escapePriority={OPERATOR_ESCAPE_PRIORITY}
      portalMenu={portalMenu}
      options={options}
      selected={selected}
      onChange={(op) => {
        if (op && op !== selected) onChange(op);
      }}
    />
  );
}

function EmptyHelp({ op }: { op: string }) {
  if (op === "empty") return <p className="text-xs text-fg-muted">{EMPTY_HELP}</p>;
  if (op === "not_empty") return <p className="text-xs text-fg-muted">{NOT_EMPTY_HELP}</p>;
  return null;
}

interface EditorProps<V> {
  definition: Pick<CustomFieldDefinition, "id" | "name">;
  value: V;
  onChange: (value: V) => void;
  /** The panel's shared input styling. */
  inputClass: string;
  portalMenu?: boolean;
}

export function DateFilterEditor({ definition: def, value, onChange, inputClass, portalMenu }: EditorProps<DateFilterValue>) {
  const op = value.op ?? "eq";
  const min = value.min ?? "";
  const max = value.max ?? "";
  const inverted = op === "between" && min !== "" && max !== "" && min > max;
  const errorId = `${def.id}-date-range-error`;
  const input = (label: string, v: string, set: (next: string) => void) => (
    <input type="date" aria-label={label} value={v} onChange={(e) => set(e.target.value)} className={`${inputClass} flex-1 min-w-0 max-sm:min-h-11`} {...(inverted ? { "aria-invalid": true as const, "aria-describedby": errorId } : {})} />
  );
  return (
    <div className="space-y-2">
      <OperatorMenu<DateFilterOp> name={def.name} options={DATE_FILTER_OP_OPTIONS} selected={op} portalMenu={portalMenu} onChange={(next) => onChange(switchDateFilterOp(value, next))} />
      {op === "eq" && <div className="flex">{input(def.name, value.equals, (equals) => onChange({ kind: "date", equals }))}</div>}
      {op === "before" && <div className="flex">{input(`${def.name} before`, max, (v) => onChange({ kind: "date", equals: "", op, max: v }))}</div>}
      {op === "after" && <div className="flex">{input(`${def.name} after`, min, (v) => onChange({ kind: "date", equals: "", op, min: v }))}</div>}
      {op === "between" && (
        <div className="flex gap-2">
          {input(`${def.name} from`, min, (v) => onChange({ kind: "date", equals: "", op, min: v, max }))}
          <span className="text-xs text-fg-muted self-center">and</span>
          {input(`${def.name} to`, max, (v) => onChange({ kind: "date", equals: "", op, min, max: v }))}
        </div>
      )}
      {op === "relative" && (
        <SingleSelectDropdown<DateRelativePreset>
          label="in"
          ariaLabel={`${def.name} period`}
          className="w-full justify-between max-sm:min-h-11"
          escapePriority={OPERATOR_ESCAPE_PRIORITY}
          portalMenu={portalMenu}
          options={DATE_RELATIVE_OPTIONS}
          selected={value.preset ?? "overdue"}
          onChange={(preset) => preset && onChange({ kind: "date", equals: "", op, preset })}
        />
      )}
      <EmptyHelp op={op} />
      <p id={errorId} role="alert" className={inverted ? "text-xs text-danger" : "sr-only"}>
        {inverted ? (
          <>
            The first date is after the second, so no cards will match.
          </>
        ) : null}
      </p>
    </div>
  );
}

export function TextFilterEditor({ definition: def, value, onChange, inputClass, portalMenu }: EditorProps<TextFilterValue>) {
  const op = value.op ?? "contains";
  const typed = op === "contains" ? value.query : value.operand ?? "";
  const label = TEXT_FILTER_OP_OPTIONS.find((o) => o.value === op)?.label ?? op;
  return (
    <div className="space-y-2">
      <OperatorMenu<TextFilterOp> name={def.name} options={TEXT_FILTER_OP_OPTIONS} selected={op} portalMenu={portalMenu} onChange={(next) => onChange(switchTextFilterOp(value, next))} />
      {(op === "contains" || op === "exact" || op === "starts") && (
        <input
          type="text"
          aria-label={def.name}
          value={typed}
          placeholder={`${def.name} ${label}…`}
          onChange={(e) => onChange(op === "contains" ? { kind: "text", query: e.target.value } : { kind: "text", query: "", op, operand: e.target.value })}
          className={`${inputClass} max-sm:min-h-11 placeholder-fg-muted`}
        />
      )}
      <EmptyHelp op={op} />
    </div>
  );
}

interface ListProps<T extends string> {
  name: string;
  multi: boolean;
  op: T;
  onOpChange: (op: T) => void;
  portalMenu?: boolean;
  /** The checklist, shown for every operator that names choices. */
  checklist: ReactNode;
}

/** The operator menu above a dropdown or multi-select checklist. */
export function ListFilterEditor<T extends string>({ name, multi, op, onOpChange, portalMenu, checklist }: ListProps<T>) {
  const options = (multi ? MULTI_FILTER_OP_OPTIONS : CHOICE_FILTER_OP_OPTIONS) as { value: T; label: string }[];
  return (
    <div className="space-y-2">
      <OperatorMenu<T> name={name} options={options} selected={op} portalMenu={portalMenu} onChange={onOpChange} />
      {op !== "empty" && op !== "not_empty" && checklist}
      <EmptyHelp op={op} />
    </div>
  );
}
