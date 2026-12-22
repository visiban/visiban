import type { FieldDefinitionShape } from "../../types";
import { thresholdLevel, thresholdPhrase } from "../../utils/customFieldValue";
import ThresholdMark from "./ThresholdMark";

interface Props {
  definition: FieldDefinitionShape;
  value: string | undefined;
  /** The viewer's timezone, for "today" in date thresholds; blank = UTC. */
  userTimezone?: string;
}

/**
 * A crossed threshold in words, under a field's input or read-only value: the
 * card detail (#1122) and Edit swimlane (#2217). Neutral text, no hue; nothing
 * when no threshold is reached.
 */
export default function ThresholdNote({ definition, value, userTimezone = "" }: Props) {
  const level = value ? thresholdLevel(definition, value, new Date(), userTimezone) : "none";
  const phrase = thresholdPhrase(definition, level);
  if (!phrase) return null;
  return (
    <p className="text-xs text-fg-secondary font-medium mt-1 inline-flex items-center gap-1" data-testid="custom-field-threshold">
      <ThresholdMark level={level} direction={definition.threshold_direction ?? ""} />
      {phrase}
    </p>
  );
}
