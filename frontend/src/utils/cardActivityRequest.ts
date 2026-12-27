/**
 * Shift+A over an open card summary asks the board for that card's recent activity (#761).
 * A window event, so the request does not thread through every row and cell between them.
 */
export const CARD_ACTIVITY_EVENT = "visiban:card-activity";

export interface CardActivityRequest {
  uid: string;
  title: string;
}
