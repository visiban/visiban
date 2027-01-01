/**
 * Sent when a card is moved from outside an open Move form or popover (the command palette, the card menu).
 * The surface closes it (#3664): the card is moving from under it. MoveBlockedToast reports that move's refusal
 * whatever is open, since only a Move form's own move is marked as reported inline (`utils/refusalOrigin`, #3701).
 */
export const OUTSIDE_MOVE_EVENT = "visiban:outside-move";
