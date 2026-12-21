import { describe, it, expect, vi } from "vitest";
import { cardDraftBlocks, registerComposerDraftGuard, registerDescriptionDraftGuard, descriptionDraftBlocks } from "../components/Card/descriptionDraftGuard";

describe("cardDraftBlocks (#3297)", () => {
  it("asks the composer on a card swap, after the description, and only while registered", () => {
    const proceed = vi.fn();
    expect(cardDraftBlocks(proceed)).toBe(false);
    const ask = vi.fn().mockReturnValue(true);
    const off = registerComposerDraftGuard(ask);
    expect(cardDraftBlocks(proceed)).toBe(true);
    expect(ask).toHaveBeenCalledWith(proceed);
    // A tab switch asks the description alone: both tabs carry the composer.
    expect(descriptionDraftBlocks(proceed)).toBe(false);
    const describeAsk = vi.fn().mockReturnValue(true);
    const offDescription = registerDescriptionDraftGuard(describeAsk, () => true);
    ask.mockClear();
    expect(cardDraftBlocks(proceed)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    offDescription();
    off();
    expect(cardDraftBlocks(proceed)).toBe(false);
  });

  it("a stale unregister leaves a newer composer guard in place", () => {
    const first = registerComposerDraftGuard(() => true);
    const second = registerComposerDraftGuard(() => true);
    first();
    expect(cardDraftBlocks(() => {})).toBe(true);
    second();
  });
});
