import { describe, it, expect, beforeEach, vi } from "vitest";
import { clearCommentDrafts, clearPostedCommentDraft, commentDraftKey, readCommentDraft, writeCommentDraft } from "../components/Card/commentDraft";

describe("comment drafts (#3135)", () => {
  const key = commentDraftKey(1, 7);
  beforeEach(() => sessionStorage.clear());

  it("keeps a draft per account and card", () => {
    writeCommentDraft(key, "half a thought");
    expect(readCommentDraft(key)).toBe("half a thought");
    expect(readCommentDraft(commentDraftKey(2, 7))).toBe("");
    expect(readCommentDraft(commentDraftKey(1, 8))).toBe("");
    expect(readCommentDraft(commentDraftKey(undefined, 7))).toBe("");
  });

  it("drops an emptied draft", () => {
    writeCommentDraft(key, "x");
    writeCommentDraft(key, "");
    expect(sessionStorage.length).toBe(0);
  });

  it("clears after a post only while the stored text is the posted one", () => {
    writeCommentDraft(key, "newer text");
    clearPostedCommentDraft(key, "posted text");
    expect(readCommentDraft(key)).toBe("newer text");
    clearPostedCommentDraft(key, "newer text");
    expect(readCommentDraft(key)).toBe("");
  });

  it("logout drops every draft and nothing else", () => {
    writeCommentDraft(key, "a");
    writeCommentDraft(commentDraftKey(2, 9), "b");
    sessionStorage.setItem("other", "kept");
    clearCommentDrafts();
    expect(sessionStorage.length).toBe(1);
    expect(sessionStorage.getItem("other")).toBe("kept");
  });

  it("survives blocked storage", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(readCommentDraft(key)).toBe("");
    expect(() => writeCommentDraft(key, "x")).not.toThrow();
    get.mockRestore();
    set.mockRestore();
  });
});
