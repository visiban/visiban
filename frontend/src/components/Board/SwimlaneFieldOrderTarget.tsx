import { useId, useRef, useState } from "react";
import type { SwimlaneFieldOrder } from "../../hooks/useSwimlaneFieldOrder";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import SelectDropdown from "../Common/SelectDropdown";
import { Toggle } from "../Common/Toggle";
import ModalWrapper from "../shared/ModalWrapper";

const ALL = "all";
const NAMES_SHOWN = 5;
const EDITING_REASON = "Save or cancel the field you're editing first.";
/** Above ModalWrapper's 40: this dialog sits over Board settings, which registers first at 40 and would close in its place. */
const RESET_ESCAPE_PRIORITY = 40.67;
const LABEL = "Same for all swimlanes";

/** What a reset dialog is about. Held from the click: a refused reset must not lose its lane names while the board reloads. */
type ResetTarget = { kind: "all"; names: string[] } | { kind: "lane"; id: number; name: string };

/**
 * Which swimlane the Swimlane fields list orders (#1456): the "Same for all swimlanes" toggle, the
 * "Field order for" picker, the picked lane's note, and the two reset confirmations. State and
 * writes are in `useSwimlaneFieldOrder`. The caller renders it only when the board has fields.
 */
export default function SwimlaneFieldOrderTarget({ order, editing }: {
  order: SwimlaneFieldOrder;
  /** A field editor is open: changing the list under it would drop what it holds. */
  editing: boolean;
}) {
  const id = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLButtonElement>(null);
  const [reset, setReset] = useState<ResetTarget | null>(null);
  const [resetFailed, setResetFailed] = useState(false);
  if (!order.canSet) return null;

  const { enabled, lane, lanes, ownLanes, saving } = order;
  const ownIds = new Set(ownLanes.map((l) => l.id));
  // Only turning lane orders on needs two lanes. A board that drops to one keeps its order and can still turn them off.
  const tooFewLanes = !enabled && lanes.length < 2;
  const help = tooFewLanes
    ? "Available when this board has 2 or more swimlanes."
    : editing
      ? EDITING_REASON
      : "Turn off to set a different field order for individual swimlanes. The band always uses the board order.";

  const openReset = (target: ResetTarget) => {
    order.setStatus("");
    setResetFailed(false);
    setReset(target);
  };
  const onToggle = (same: boolean) => {
    if (order.isSaving()) return;
    if (same && ownLanes.length > 0) openReset({ kind: "all", names: ownLanes.map((l) => l.name) });
    else void order.setPerLane(!same);
  };
  const confirmReset = async () => {
    if (!reset || order.isSaving()) return;
    setResetFailed(false);
    const ok = reset.kind === "all" ? await order.setPerLane(false, false) : await order.resetLane(reset.id);
    if (!ok) { setResetFailed(true); return; }
    setReset(null);
    order.setStatus(
      reset.kind === "lane"
        ? `${reset.name} reset to the board order.`
        : `${reset.names.length} ${reset.names.length === 1 ? "swimlane" : "swimlanes"} reset to the board order.`,
    );
  };

  return (
    <>
      <div className="flex items-center justify-between py-2 mb-3 border-b border-line/60" aria-busy={saving || undefined}>
        <label htmlFor={`${id}-same`} className={`min-w-0 flex-1 pr-4 ${tooFewLanes || editing ? "cursor-not-allowed" : "cursor-pointer"}`}>
          <span className="text-sm text-fg">{LABEL}</span>
          <span id={`${id}-same-help`} className="block text-xs text-fg-muted mt-0.5">{help}</span>
        </label>
        <Toggle
          id={`${id}-same`}
          buttonRef={toggleRef}
          checked={!enabled}
          onChange={onToggle}
          ariaDisabled={tooFewLanes || editing}
          aria-label={LABEL}
          aria-describedby={`${id}-same-help`}
        />
      </div>
      <p role="alert" className={order.flagError ? "text-xs text-danger-on-tint mb-2" : "sr-only"}>{order.flagError ? "Couldn’t change this setting. Try again." : null}</p>

      {enabled && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label htmlFor={`${id}-lane`} className="text-sm text-fg">Field order for</label>
          <SelectDropdown
            id={`${id}-lane`}
            buttonRef={pickerRef}
            ariaLabel="Field order for"
            sheetLabel="Field order for"
            ariaDescribedBy={`${id}-lane-hint`}
            size="sm"
            phoneSheet
            // Above ModalWrapper's 40, so Escape closes the menu and not Board settings.
            escapePriority={49}
            className="w-full sm:w-72 [&>button]:w-full"
            disabled={editing}
            disabledReason={EDITING_REASON}
            value={lane ? String(lane.id) : ALL}
            onChange={(v) => order.setTarget(v === ALL ? null : Number(v))}
            options={[
              { value: ALL, label: "All swimlanes (board order)" },
              ...lanes.map((l) => ({ value: String(l.id), label: l.name, description: ownIds.has(l.id) ? "Own field order" : undefined })),
            ]}
          />
          <p id={`${id}-lane-hint`} className="basis-full text-xs text-fg-muted">
            {ownLanes.length === 0
              ? "No swimlane has its own order yet. Pick one to change its order."
              : ownLanes.length === 1 ? "1 swimlane has its own order." : `${ownLanes.length} swimlanes have their own order.`}
          </p>
        </div>
      )}
      {/* Always mounted, or a screen reader misses the first message. */}
      <p role="status" className="my-1 min-h-4 text-xs text-fg-secondary break-words" data-testid="swimlane-order-status">{order.status}</p>

      {lane && (
        <div className="bg-sunken border border-line rounded-lg p-3 mb-3 text-xs text-fg-secondary" data-testid="swimlane-order-lane-note">
          <p className="break-words">
            {order.laneIsOwn
              ? `${lane.name} has its own field order. Changes here apply only to this swimlane.`
              : `${lane.name} uses the board order. Move a field to give this swimlane its own order.`}
          </p>
          <p className="mt-1">This order applies to lane details and Edit swimlane. Band, Details and Hidden apply to all swimlanes. Switch to All swimlanes to change them.</p>
          {order.laneIsOwn && (
            <button
              type="button"
              aria-disabled={saving || undefined}
              onClick={() => { if (!order.isSaving()) openReset({ kind: "lane", id: lane.id, name: lane.name }); }}
              className="mt-2 w-full sm:w-auto text-xs px-3 py-1.5 rounded border border-line-strong bg-surface text-fg-secondary hover:bg-surface-hover aria-disabled:opacity-40 aria-disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              Reset to board order
            </button>
          )}
        </div>
      )}
      <p role="alert" className={order.orderError ? "text-xs text-danger-on-tint mb-2" : "sr-only"}>{order.orderError ? "Couldn’t save this swimlane’s field order. Try again." : null}</p>

      {reset && (
        <ResetOrderDialog
          target={reset}
          saving={saving}
          failed={resetFailed}
          onCancel={() => { if (!order.isSaving()) setReset(null); }}
          onConfirm={() => void confirmReset()}
          // The lane's Reset button leaves with the lane's own order, so focus goes to the picker.
          restoreFocusTo={() => (reset.kind === "all" ? toggleRef.current : pickerRef.current)}
        />
      )}
    </>
  );
}

function ResetOrderDialog({ target, saving, failed, onCancel, onConfirm, restoreFocusTo }: {
  target: ResetTarget; saving: boolean; failed: boolean; onCancel: () => void; onConfirm: () => void; restoreFocusTo: () => HTMLElement | null;
}) {
  useEscapeStack(onCancel, RESET_ESCAPE_PRIORITY);
  const names = target.kind === "all" ? target.names : [];
  const one = target.kind === "lane" || names.length === 1;
  const subject = target.kind === "lane" ? target.name : `${names.length} ${one ? "swimlane" : "swimlanes"}`;
  const more = names.length - NAMES_SHOWN;
  return (
    <ModalWrapper
      open
      onClose={onCancel}
      title={<span className="[overflow-wrap:anywhere]">Reset {subject} to the board order?</span>}
      maxWidth="max-w-sm"
      dismissable={!saving}
      restoreFocusTo={restoreFocusTo}
    >
      <p className="text-fg-tertiary text-sm mb-2">
        {one ? "This swimlane will lose its own field order and use the board order again" : "These swimlanes will lose their own field order and use the board order again"}
        {names.length > 0 ? ":" : "."}
      </p>
      {names.length > 0 && (
        <ul className="list-disc pl-5 mb-2 text-sm text-fg">
          {names.slice(0, NAMES_SHOWN).map((name, i) => <li key={i} className="break-words">{name}</li>)}
          {more > 0 && <li className="text-fg-tertiary">and {more} more</li>}
        </ul>
      )}
      <p className="text-fg-muted text-sm mb-5">Field values and where fields show don’t change. This can’t be undone.</p>
      <p role="alert" className={failed ? "text-sm text-danger mb-3" : "sr-only"}>{failed ? "Couldn’t reset. Try again." : null}</p>
      <div className="flex flex-wrap items-center justify-end gap-3">
        <button
          type="button"
          autoFocus
          aria-disabled={saving || undefined}
          onClick={onCancel}
          className="text-fg-secondary hover:text-fg hover:bg-surface-hover aria-disabled:opacity-40 aria-disabled:cursor-not-allowed px-3 py-1.5 rounded text-sm focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Cancel
        </button>
        <button
          type="button"
          aria-busy={saving || undefined}
          onClick={onConfirm}
          className="bg-danger-bg hover:bg-danger-bg-hover text-on-danger font-medium px-3 py-1.5 rounded text-sm focus:outline-none focus:ring-2 focus:ring-danger-emphasis"
        >
          {one ? "Reset swimlane" : `Reset ${names.length} swimlanes`}
        </button>
      </div>
    </ModalWrapper>
  );
}
