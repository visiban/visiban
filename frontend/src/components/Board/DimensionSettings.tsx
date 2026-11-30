import { useEffect, useId, useState } from "react";
import { ToggleField } from "../Common/Toggle";
import { InlineConfirm } from "../Page/parts";
import { useConfirmAnnouncement } from "../../hooks/useConfirmAnnouncement";
import { useEscapeStack } from "../../hooks/useEscapeStack";

/** Above the Board Settings modal (40) and its prompts; see the registry in useEscapeStack. */
const DIMENSION_OFF_CONFIRM_ESCAPE_PRIORITY = 40.75;

interface Props {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** The saved field is already a dimension, so turning it off deletes plans and needs a confirmation. */
  saved: boolean;
  /** Why the saved dimension cannot be turned off, or null. */
  lockReason: string | null;
  /** Stages with an entry requirement that this dimension be done; turning it off leaves them unmeetable. */
  requirementStages: string[];
  fieldName: string;
}

/** The Dimension switch in the card-field editor (#2730), shown for dropdown fields only. */
export default function DimensionSettings({ checked, onChange, saved, lockReason, requirementStages, fieldName }: Props) {
  const id = useId();
  const helpId = `${id}-help`;
  const reasonId = `${id}-reason`;
  const [confirming, setConfirming] = useState(false);
  // Only a saved dimension that is still on can be locked: an unsaved "on" must stay reversible.
  const locked = lockReason !== null && saved && checked;
  const showConfirm = confirming && checked && !locked;

  const message = [
    `Turn off dimension? Saving will delete every card's dimension plan (owner, next action, target date) for ${fieldName}, with no history entry. Card values are kept.`,
    requirementStages.length > 0
      ? `Entry requirements on ${requirementStages.join(", ")} need this dimension to be done; no card will meet them until you change them in Rules & limits.`
      : "",
  ].filter(Boolean).join(" ");
  useConfirmAnnouncement(showConfirm ? message : null);

  // The prompt takes focus on Cancel; closing it hands focus back to the switch (#1367).
  const close = () => {
    setConfirming(false);
    document.getElementById(`${id}-switch`)?.querySelector<HTMLElement>("[role='switch']")?.focus();
  };
  // A track bound while the prompt is open (another admin) withdraws it for good.
  useEffect(() => {
    if (confirming && locked) close();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- close only reads the stable id and setter
  }, [confirming, locked]);
  useEscapeStack(() => {
    if (!showConfirm) return false;
    close();
  }, DIMENSION_OFF_CONFIRM_ESCAPE_PRIORITY);

  return (
    <div className="mb-3">
      <div id={`${id}-switch`}>
        <ToggleField
          label="Dimension"
          labelSize="xs"
          checked={checked}
          ariaDisabled={locked}
          descriptionId={helpId}
          description="Tracks where each card stands: every choice counts as open, done or not applicable."
          aria-describedby={locked ? `${helpId} ${reasonId}` : helpId}
          onChange={(next) => {
            if (!next && saved) setConfirming(true);
            else onChange(next);
          }}
        />
      </div>
      {/* The deletion happens on Save, so it stays said until then (#2730). */}
      <p role="status" className="text-xs text-warning mt-1 empty:mt-0">
        {saved && !checked ? "Saving deletes every card's dimension plan for this field." : ""}
      </p>
      {locked && <p id={reasonId} className="text-xs text-fg-secondary mt-1">{lockReason}</p>}
      {showConfirm && (
        <div className="mt-2">
          <InlineConfirm
            message={message}
            actionLabel="Turn off dimension"
            onCancel={close}
            onConfirm={() => { onChange(false); close(); }}
          />
        </div>
      )}
    </div>
  );
}
