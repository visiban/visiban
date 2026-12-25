import { useEffect, useId, useState } from "react";
import HelpLink from "../Common/HelpLink";
import { ToggleField } from "../Common/Toggle";
import { InlineConfirm } from "../Page/parts";
import { useConfirmAnnouncement } from "../../hooks/useConfirmAnnouncement";
import { useEscapeStack } from "../../hooks/useEscapeStack";

/** Above the Board Settings modal (40) and its prompts; see the registry in useEscapeStack. */
const DIMENSION_OFF_CONFIRM_ESCAPE_PRIORITY = 40.75;

interface Props {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** The saved field is already a dimension, so turning it off hides its card plans and needs a confirmation. */
  saved: boolean;
  /** Why the saved dimension cannot be turned off, or null. */
  lockReason: string | null;
  fieldName: string;
}

/** The Dimension switch in the card-field editor (#2730), shown for dropdown fields only. */
export default function DimensionSettings({ checked, onChange, saved, lockReason, fieldName }: Props) {
  const id = useId();
  const helpId = `${id}-help`;
  const reasonId = `${id}-reason`;
  const [confirming, setConfirming] = useState(false);
  // Only a saved dimension that is still on can be locked: an unsaved "on" must stay reversible.
  // A stage track, or an entry requirement that this dimension be done (#2831), is what locks it.
  const locked = lockReason !== null && saved && checked;
  const showConfirm = confirming && checked && !locked;

  const message = `Stop using this as a check? Every card's plan (owner, next action, target date) for ${fieldName} is hidden, not deleted, and comes back if you use it as a check again. Card values are kept. Each choice's open, done or not applicable setting is cleared.`;
  useConfirmAnnouncement(showConfirm ? message : null);

  // The prompt takes focus on Cancel; closing it hands focus back to the switch (#1367).
  const close = () => {
    setConfirming(false);
    document.getElementById(`${id}-switch`)?.querySelector<HTMLElement>("[role='switch']")?.focus();
  };
  // A lock that arrives while the prompt is open (another admin binds a track or requires it done) withdraws it for good.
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
          label="Use as a check"
          labelSize="xs"
          checked={checked}
          ariaDisabled={locked}
          descriptionId={helpId}
          description='Shows where each card stands: every choice counts as open, done or not applicable. The first check also adds the Matrix layout and a "To finish" section on cards.'
          aria-describedby={locked ? `${helpId} ${reasonId}` : helpId}
          onChange={(next) => {
            if (!next && saved) setConfirming(true);
            else onChange(next);
          }}
        />
      </div>
      {/* The change happens on Save, so it stays said until then (#2730). */}
      <p role="status" className="text-xs text-warning mt-1 empty:mt-0">
        {saved && !checked ? "Saving hides every card's plan for this field. They come back if you use it as a check again." : ""}
      </p>
      {locked && <p id={reasonId} className="text-xs text-fg-secondary mt-1">{lockReason}</p>}
      <p className="text-xs mt-1"><HelpLink topic="checks" variant="text" /></p>
      {showConfirm && (
        <div className="mt-2">
          <InlineConfirm
            message={message}
            actionLabel="Stop using as a check"
            onCancel={close}
            onConfirm={() => { onChange(false); close(); }}
          />
        </div>
      )}
    </div>
  );
}
