/**
 * Sent when a card is moved from outside an open Move form or popover (the command palette, the card menu).
 * The surface closes it (#3664): an open one tells MoveBlockedToast (`data-move-popover`) that a refusal was
 * already reported inline, and it does not report this one.
 */
export const OUTSIDE_MOVE_EVENT = "visiban:outside-move";
