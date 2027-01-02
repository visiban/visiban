import type { FieldDefinitionShape } from "../../types";
import { thresholdCrossing, thresholdPhrase } from "../../utils/customFieldValue";
import ThresholdMark from "./ThresholdMark";

interface Props {
  definition: FieldDefinitionShape;
  value: string | undefined;
  /** The viewer's timezone, for "today" in date thresholds; blank = UTC. */
  userTimezone?: string;
  /** The viewer's date format, for the words of a fixed-date threshold (#2219). Required, so a caller cannot forget it. */
  userDateFormat: string | undefined;
}

/**
 * A crossed threshold in words, under a field's input or read-only value: the
 * card detail (#1122) and Edit swimlane (#2217). Neutral text, no hue; nothing
 * when no threshold is reached.
 */
export default function ThresholdNote({ definition, value, userTimezone = "", userDateFormat = "MM/DD/YYYY" }: Props) {
  if (!value) return null;
  const crossing = thresholdCrossing(definition, value, new Date(), userTimezone);
  const phrase = thresholdPhrase(definition, crossing, userDateFormat);
  if (!phrase) return null;
  return (
    <p className="text-xs text-fg-secondary font-medium mt-1 inline-flex items-center gap-1" data-testid="custom-field-threshold">
      <ThresholdMark level={crossing.level} side={crossing.side} />
      {phrase}
    </p>
  );
}
