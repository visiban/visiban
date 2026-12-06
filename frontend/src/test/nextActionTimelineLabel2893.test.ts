import { describe, it, expect } from "vitest";
import { activityLabel } from "../utils/cardTimelineLabels";

const row = (from_value: string, to_value: string) => ({
  event_type: "next_action_change", from_value, to_value, item_text: null,
});

describe("activityLabel for next_action_change (#2893)", () => {
  it("shows both values, with (none) for an empty one", () => {
    expect(activityLabel("next_action_change", row("", "Call the vendor"))).toBe("Next action: (none) → Call the vendor");
    expect(activityLabel("next_action_change", row("Call the vendor", ""))).toBe("Next action: Call the vendor → (none)");
  });
});
