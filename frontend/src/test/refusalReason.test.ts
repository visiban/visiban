import { describe, expect, it } from "vitest";
import { refusalReason } from "../utils/refusalReason";

const failure = (status: number, data?: unknown) => ({ response: { status, data } });

describe("refusalReason", () => {
  it("returns the detail of a 400 or a 403", () => {
    expect(refusalReason(failure(400, { detail: "No." }))).toBe("No.");
    expect(refusalReason(failure(403, { detail: "Not you." }))).toBe("Not you.");
  });

  it("returns null for any other failure or without a text detail", () => {
    for (const err of [
      null, undefined, new Error("network"), failure(500, { detail: "x" }), failure(404, { detail: "x" }),
      failure(400), failure(400, {}), failure(400, { detail: "" }), failure(400, { detail: ["x"] }),
    ]) {
      expect(refusalReason(err)).toBeNull();
    }
  });
});
