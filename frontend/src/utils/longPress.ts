/**
 * How far a touch long-press may drift and still count as a press that did not move (#2920): a little above
 * TOUCH_ACTIVATION's 5 px tolerance (hooks/useDragSensors), so a hold that was still enough to start dnd-kit's touch
 * drag still counts. Shared by the two places that must agree on it: CardItem opens the read-only summary on such a
 * release, and BoardView's drop handler treats any card drop within it as no move, whatever cell the drop resolved to
 * (the held drag a long-press starts ends right where it began, and closestCenter can still pick a neighbor cell). Kept out of useDragSensors so importing it does not pull in dnd-kit.
 */
export const LONG_PRESS_SLOP_PX = 8;
