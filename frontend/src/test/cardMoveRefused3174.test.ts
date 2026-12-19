import { describe, expect, it } from "vitest";
import { moveRefusedCardIds, withMoveRefusalSentence } from "../utils/cardMoveAccess";
import { MOVE_ASSIGNED_REASON, cardActionEntries, type CardActionContext } from "../utils/cardActions";

const ctx = (over: Partial<CardActionContext> = {}): CardActionContext => ({ role: "member", currentUserId: 1, isModerator: false, demoMode: false, maintenanceBlocked: false, ...over });
const user = (id: number, name: string) => ({ id, username: name, email: "", first_name: name, last_name: "" });
const card = (over: Record<string, unknown> = {}) => ({ id: 9, title: "T", column: 1, created_by: user(2, "Pat"), assignee: user(3, "Jordan"), labels: [], blocked_at: null, ...over }) as never;
const board = (ids: number[]) => ({ members: ids.map((id) => ({ user: user(id, "x"), role: "member" })) }) as never;
const moveEntry = (entries: ReturnType<typeof cardActionEntries>) => entries.find((e) => e.id === "move")!;

describe("can't-move on the board (#3174)", () => {
  it("lists only cards assigned to someone else that the member did not create", () => {
    const cards = [card(), card({ id: 10, assignee: null }), card({ id: 11, created_by: user(1, "Me") }), card({ id: 12, assignee: user(1, "Me") })];
    expect([...moveRefusedCardIds(cards, ctx())]).toEqual([9]);
  });
  it("refuses nothing for an admin, a moderator, or a role with no drag at all", () => {
    expect(moveRefusedCardIds([card()], ctx({ role: "admin" })).size).toBe(0);
    expect(moveRefusedCardIds([card()], ctx({ isModerator: true })).size).toBe(0);
    expect(moveRefusedCardIds([card()], ctx({ role: "viewer" })).size).toBe(0);
    expect(moveRefusedCardIds([card()], ctx({ role: "collaborator" })).size).toBe(0);
  });
  it("Move to… names the assignee to ask instead of the generic reason", () => {
    const c = card();
    const before = cardActionEntries([c], ctx());
    expect(moveEntry(before).reason).toBe(MOVE_ASSIGNED_REASON);
    const after = withMoveRefusalSentence(before, [c], board([3]), ctx());
    expect(moveEntry(after)).toMatchObject({ enabled: false, askInstead: true, reason: expect.stringMatching(/^Assigned to .*Jordan.*\. Ask .*Jordan.* or a board admin to move it\.$/) });
    // Every other entry is untouched.
    expect(after.filter((e) => e.id !== "move")).toEqual(before.filter((e) => e.id !== "move"));
  });
  it("asks a board admin when the assignee can no longer be assigned", () => {
    const c = card();
    expect(moveEntry(withMoveRefusalSentence(cardActionEntries([c], ctx()), [c], board([5]), ctx())).reason).toBe("Ask a board admin to move it.");
  });
  it("leaves a movable card, a multi-card set and another disabled reason alone", () => {
    const own = card({ assignee: null });
    const e1 = cardActionEntries([own], ctx());
    expect(withMoveRefusalSentence(e1, [own], board([3]), ctx())).toBe(e1);
    const two = [card(), card({ id: 10 })];
    const e2 = cardActionEntries(two, ctx());
    expect(withMoveRefusalSentence(e2, two, board([3]), ctx())).toBe(e2);
    const paused = cardActionEntries([card()], ctx({ movesPaused: true }));
    expect(moveEntry(withMoveRefusalSentence(paused, [card()], board([3]), ctx())).reason).toBe(moveEntry(paused).reason);
  });
});
