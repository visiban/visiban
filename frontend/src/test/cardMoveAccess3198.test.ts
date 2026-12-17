import { describe, expect, it } from "vitest";
import { cardMoveAccess } from "../utils/cardMoveAccess";
import type { CardActionContext } from "../utils/cardActions";

const ctx = (over: Partial<CardActionContext> = {}): CardActionContext => ({ role: "member", currentUserId: 1, isModerator: false, demoMode: false, maintenanceBlocked: false, ...over });
const user = (id: number, name: string) => ({ id, username: name, email: "", first_name: name, last_name: "" });
const card = (over: Record<string, unknown> = {}) => ({ id: 9, created_by: user(2, "Pat"), assignee: user(3, "Jordan"), ...over }) as never;
const board = (ids: number[]) => ({ members: ids.map((id) => ({ user: user(id, "x"), role: "member" })) }) as never;

describe("cardMoveAccess (#3198)", () => {
  it("a Member who may move gets the button", () => {
    expect(cardMoveAccess(card({ assignee: null }), board([3]), ctx(), true)).toEqual({ kind: "can" });
    expect(cardMoveAccess(card({ assignee: user(1, "Me") }), board([1]), ctx(), true)).toEqual({ kind: "can" });
    expect(cardMoveAccess(card(), board([3]), ctx({ isModerator: true }), true)).toEqual({ kind: "can" });
    expect(cardMoveAccess(card({ created_by: user(1, "Me") }), board([3]), ctx(), true)).toEqual({ kind: "can" });
  });
  it("Collaborators and Viewers get plain text and no sentence", () => {
    expect(cardMoveAccess(card(), board([3]), ctx({ role: "viewer" }), false)).toEqual({ kind: "readonly" });
  });
  it("names the assignee when a member cannot move another's card", () => {
    const a = cardMoveAccess(card(), board([3]), ctx(), true);
    expect(a).toEqual({ kind: "refused", sentence: expect.stringMatching(/^Assigned to .*Jordan.*\. Ask .*Jordan.* or a board admin to move it\.$/) });
  });
  it("says a board admin when the assignee can no longer be assigned", () => {
    expect(cardMoveAccess(card(), board([5]), ctx(), true)).toEqual({ kind: "refused", sentence: "Ask a board admin to move it." });
  });
  it("an absent viewer id is left to the server (lenient, as the menu)", () => {
    expect(cardMoveAccess(card(), board([3]), ctx({ currentUserId: null }), true)).toEqual({ kind: "can" });
  });
});
