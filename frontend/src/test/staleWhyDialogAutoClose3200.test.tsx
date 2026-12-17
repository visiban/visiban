import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import StaleWhyDialog from "../components/Card/StaleWhyDialog";
import type { Card, Column } from "../types";

const ago = (d: number) => new Date(Date.now() - d * 86400000).toISOString();
const card = { id: 1, column: 10, is_stale: true, column_entered_at: ago(15), last_moved_at: ago(1), created_at: ago(99), blocked_at: null } as Card;
const column = (over: Partial<Column> = {}) =>
  ({ id: 10, name: "Review", is_done: false, effective_staleness_threshold_days: 14, staleness_source: "column", ...over }) as Column;

describe("StaleWhyDialog (#3200)", () => {
  it("asks its owner to drop the card id when there is nothing to explain, so it cannot reopen", () => {
    const onClose = vi.fn();
    const { container, rerender } = render(<StaleWhyDialog card={card} column={column()} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" canConfigureColumns={false} onClose={onClose} />);
    expect(onClose).not.toHaveBeenCalled();
    // A live update moves the card to a done column while the dialog is open.
    rerender(<StaleWhyDialog card={card} column={column({ is_done: true })} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" canConfigureColumns={false} onClose={onClose} />);
    expect(onClose).toHaveBeenCalled();
    expect(container.querySelector('[data-testid="stale-why-dialog"]')).toBeNull();
  });
});
