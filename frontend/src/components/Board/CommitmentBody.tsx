import { Button } from "../Page";
import HelpLink from "../Common/HelpLink";
import { IN_PROGRESS_POSITIONAL_NOTE, inProgressSentence } from "../../utils/commitment";

interface Props {
  columnName: string;
  /** Cards in progress at or past the commitment column, counted once by BoardView (`inProgressCount`). */
  inProgress: number;
  /** Admin only: omit for everyone else, so the button is not drawn at all. */
  onChangeSetting?: () => void;
}

/**
 * What the commitment point is, shared by the grid's anchored popover (#2931) and the phone's
 * bottom sheet (#2952) so the two surfaces cannot drift: the three sentences, the admin
 * "Change in board settings" button and the help link. Each surface supplies its own title row.
 */
export default function CommitmentBody({ columnName, inProgress, onChangeSetting }: Props) {
  return (
    <>
      <div className="flex flex-col gap-1 text-sm text-fg-secondary">
        <p className="break-words">Cycle time and age start when a card reaches <span className="font-medium text-fg">{columnName}</span> or a later column.</p>
        <p data-testid="commitment-in-progress">{inProgressSentence(inProgress)}</p>
        <p data-testid="commitment-in-progress-note">{IN_PROGRESS_POSITIONAL_NOTE}</p>
        <p>Changing it re-measures past cards.</p>
      </div>
      {onChangeSetting && (
        <Button variant="secondary" className="self-start" onClick={onChangeSetting}>
          Change in board settings
        </Button>
      )}
      <p className="text-sm">
        <HelpLink topic="analytics.commitment-point" variant="text" />
      </p>
    </>
  );
}
