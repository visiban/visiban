import { createContext } from "react";

/**
 * The clock every card face reads (#3371). Overdue, due soon, the idle day count and the aging tint
 * come from the time as well as the card, and a memoized face does not render again just because time
 * passed. The board provides one coarse value; when it changes, every face re-reads the clock.
 * Without a provider (share page, isolated renders) it never changes.
 *
 * 15 minutes: every time zone's midnight falls on a quarter hour, so a due date turns overdue on time.
 */
export const CARD_FACE_CLOCK_MS = 15 * 60_000;

export const CardFaceClockContext = createContext(0);
