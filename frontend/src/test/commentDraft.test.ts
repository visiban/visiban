import { describe, it, expect, beforeEach, vi } from "vitest";
import { clearCommentDrafts, beginCommentPost, commentDraftKey, finishCommentPost, onCommentPosted, readCommentDraft, writeCommentDraft } from "../components/Card/commentDraft";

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
    const heard = vi.fn();
    const off = onCommentPosted(heard);
    writeCommentDraft(key, "newer text");
    finishCommentPost(key, "posted text", true);
    expect(readCommentDraft(key)).toBe("newer text");
    finishCommentPost(key, "newer text", false);
    expect(readCommentDraft(key)).toBe("newer text");
    finishCommentPost(key, "newer text", true);
    expect(readCommentDraft(key)).toBe("");
    expect(heard).toHaveBeenCalledTimes(2);
    off();
    finishCommentPost(key, "x", true);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("refuses the same text while it is on its way", () => {
    expect(beginCommentPost(key, "a")).toBe(true);
    expect(beginCommentPost(key, "a")).toBe(false);
    finishCommentPost(key, "a", false);
    expect(beginCommentPost(key, "a")).toBe(true);
    finishCommentPost(key, "a", false);
  });

  it("keeps each send's guard when an earlier one settles", () => {
    expect(beginCommentPost(key, "A")).toBe(true);
    expect(beginCommentPost(key, "B")).toBe(true);
    finishCommentPost(key, "A", true);
    expect(beginCommentPost(key, "B")).toBe(false);
    finishCommentPost(key, "B", true);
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
