import { useId } from "react";
import ActiveMark from "../Common/ActiveMark";
import { segmentPadding } from "../Common/segmentPadding";
import type { NumberStyle } from "../../types";
import { applyNumberStyle, formatNumberValue, parseDecimalsInput, type NumberFormatDraft } from "../../utils/customFieldValue";

/** Value used for the live preview line (Number and Currency). */
const PREVIEW_SAMPLE = "1234.5";
/** Percent previews a typed percent, so the line teaches "type 25, not 0.25". */
const PERCENT_PREVIEW_SAMPLE = "12.5";

const PRESETS: { value: NumberStyle; label: string }[] = [
  { value: "plain", label: "Number" },
  { value: "percent", label: "Percent" },
  { value: "currency", label: "Currency (USD)" },
];

const AMOUNTS: { decimals: "0" | "2"; label: string }[] = [
  { decimals: "0", label: "Whole dollars" },
  { decimals: "2", label: "Dollars and cents" },
];

interface Props {
  draft: NumberFormatDraft;
  onChange: (next: NumberFormatDraft) => void;
}

const CHIP =
  "inline-flex items-center justify-center gap-1 rounded border text-sm min-h-11 sm:[@media(pointer:fine)]:min-h-8 cursor-pointer transition-colors duration-150 focus-within:ring-2 focus-within:ring-primary-emphasis";
const CHIP_ACTIVE = "border-primary-emphasis bg-primary-emphasis/10 text-fg font-medium";
const CHIP_IDLE = "border-line-strong text-fg-secondary hover:bg-surface-hover/40";

/**
 * The "Format" block of the Board Settings card-field and swimlane-field
 * editors (#1391). Rendered by both tabs only while the selected type is
 * `number`. Display-only options: the stored value stays the plain number.
 *
 * #3017: a Preset chip group (Number / Percent / Currency) fills the options.
 * Switching preset rewrites the draft options only (`applyNumberStyle`), never
 * a stored value. Number shows the free Prefix / Suffix / Decimals inputs;
 * Percent shows only Decimals; Currency shows an Amounts choice (0 or 2
 * places). The initial preset comes from `number_style`, so a legacy
 * `%`-suffix field (plain) opens as Number.
 */
export default function NumberFormatFields({ draft, onChange }: Props) {
  const id = useId();
  const style = draft.number_style;
  const decimals = parseDecimalsInput(draft.number_decimals);
  const invalid = decimals === undefined;
  const sample = style === "percent" ? PERCENT_PREVIEW_SAMPLE : PREVIEW_SAMPLE;
  const formatted = formatNumberValue(sample, {
    prefix: draft.number_prefix,
    suffix: draft.number_suffix,
    decimals: invalid ? null : decimals,
  });
  const preview = style === "percent" ? `${sample} shows as ${formatted}` : formatted;
  const inputClasses =
    "bg-surface border rounded px-3 py-1.5 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 w-full";
  const okInput = "border-line focus:ring-primary-emphasis focus:border-transparent";

  const decimalsInput = (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-fg-secondary">Decimals</span>
      <input
        type="number"
        min={0}
        max={10}
        step={1}
        inputMode="numeric"
        value={draft.number_decimals}
        onChange={(e) => onChange({ ...draft, number_decimals: e.target.value })}
        placeholder="As typed"
        aria-invalid={invalid ? true : undefined}
        aria-describedby={`${id}-decimals`}
        className={`${inputClasses} ${invalid ? "border-danger focus:ring-danger-emphasis" : okInput}`}
      />
    </label>
  );

  return (
    <div className="mb-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Format</p>
      <fieldset className="mb-3 min-w-0">
        <legend className="text-xs text-fg-secondary mb-1">Preset</legend>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => {
            const active = style === p.value;
            return (
              <label
                key={p.value}
                className={`${CHIP} ${segmentPadding(active, "px-3")} ${active ? CHIP_ACTIVE : CHIP_IDLE}`}
              >
                <input
                  type="radio"
                  name={`${id}-preset`}
                  className="sr-only"
                  checked={active}
                  onChange={() => onChange(applyNumberStyle(draft, p.value))}
                />
                {active && <ActiveMark active />}
                {p.label}
              </label>
            );
          })}
        </div>
      </fieldset>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {style === "plain" && (
          <>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-fg-secondary">Prefix</span>
              <input
                type="text"
                maxLength={10}
                value={draft.number_prefix}
                onChange={(e) => onChange({ ...draft, number_prefix: e.target.value })}
                placeholder="e.g. $"
                className={`${inputClasses} ${okInput}`}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-fg-secondary">Suffix</span>
              <input
                type="text"
                maxLength={10}
                value={draft.number_suffix}
                onChange={(e) => onChange({ ...draft, number_suffix: e.target.value })}
                placeholder="e.g. h"
                className={`${inputClasses} ${okInput}`}
              />
            </label>
          </>
        )}
        {style !== "currency" && decimalsInput}
        {style === "currency" && (
          <fieldset className="col-span-2 sm:col-span-3 min-w-0">
            <legend className="text-xs text-fg-secondary mb-1">Amounts</legend>
            <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
              {AMOUNTS.map((a) => {
                const active = draft.number_decimals === a.decimals;
                return (
                  <label
                    key={a.decimals}
                    className={`${CHIP} ${segmentPadding(active, "px-3")} ${active ? CHIP_ACTIVE : CHIP_IDLE}`}
                  >
                    <input
                      type="radio"
                      name={`${id}-amounts`}
                      className="sr-only"
                      checked={active}
                      onChange={() => onChange({ ...draft, number_decimals: a.decimals })}
                    />
                    {active && <ActiveMark active />}
                    {a.label}
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}
      </div>
      {/* Reserved slot (§ Inline status messages): helper by default, the error when invalid. */}
      <p id={`${id}-decimals`} className="text-xs min-h-4 mt-1">
        <span role="alert" className={invalid ? "text-danger" : "sr-only"}>{invalid ? "Enter 0 to 10." : null}</span>
        {!invalid && <span className="text-fg-tertiary">Preview: {preview}</span>}
      </p>
    </div>
  );
}
