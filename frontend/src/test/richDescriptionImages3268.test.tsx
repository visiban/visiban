import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RichTextEditor from "../components/Card/RichTextEditor";
import CommentBody from "../components/Card/CommentBody";
import { DEFAULT_INSTANCE_FLAGS, InstanceFlagsContext } from "../contexts/InstanceFlagsContext";
import { NOT_INCLUDED_COPY, REMOVED_IMAGE_COPY } from "../utils/richComment";
import type { CardAttachment } from "../types";

// #3268: the description view resolves `attachment:<id>` against the card's own attachments, like
// a comment, and restricts every image source (raw `<img>` included) to `attachment:`.
const SHOT: CardAttachment = {
  id: 42, filename: "shot.png", size: 10, url: "/media/attachments/shot.png",
  uploaded_by: null, uploaded_at: "2026-12-01T00:00:00Z", source: "description",
};

function renderView(value: string, attachments?: CardAttachment[]) {
  return render(
    <InstanceFlagsContext.Provider value={{ ...DEFAULT_INSTANCE_FLAGS, demo_mode: false }}>
      <RichTextEditor value={value} onSave={vi.fn()} readOnly attachments={attachments} />
    </InstanceFlagsContext.Provider>,
  );
}

describe("description view, inline images", () => {
  it("shows the card's own image with its caption and opens the viewer", () => {
    renderView("Before ![screenshot](attachment:42) after", [SHOT]);
    const img = screen.getByRole("img", { name: "screenshot" });
    expect(img.getAttribute("src")).toBe("/media/attachments/shot.png");
    expect(screen.getByText("shot.png · also in Links and files")).toBeInTheDocument();
    // The image box has a fixed height, so the text does not move as it loads.
    expect(img.closest("[data-inline-image]")?.firstElementChild?.className).toContain("h-48");
    fireEvent.click(img.closest("a")!);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("shows placeholders for an unknown id, a missing file, and when no attachments are passed", () => {
    renderView("![a](attachment:7) ![b](attachment:missing)", [SHOT]);
    expect(screen.getByText(REMOVED_IMAGE_COPY)).toBeInTheDocument();
    expect(screen.getByText(NOT_INCLUDED_COPY)).toBeInTheDocument();
    renderView("![c](attachment:42)");
    expect(screen.getAllByText(REMOVED_IMAGE_COPY)).toHaveLength(2);
    expect(document.querySelector("img")).toBeNull();
  });

  // #3299: the acceptance cases. An imported description carries `attachment:missing`; an id is
  // looked up only among this card's own files, so another card's id shows nothing of that file.
  it("shows the not-included notice for a missing file, and never another card's image", () => {
    const { unmount } = renderView("![x](attachment:missing)", [SHOT]);
    expect(screen.getByText(NOT_INCLUDED_COPY)).toBeInTheDocument();
    unmount();
    // 43 belongs to some other card: it is not in this card's attachment list.
    renderView("![y](attachment:43) [z](attachment:42)", [SHOT]);
    expect(screen.getByText(REMOVED_IMAGE_COPY)).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
    // `attachment:` is an image source only, never a link.
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows the placeholder for a Links and files upload, even on the same card", () => {
    // Only description and comment uploads had their metadata removed (#3268).
    for (const source of ["upload", "paste", undefined] as const) {
      const { unmount } = renderView("![s](attachment:42)", [{ ...SHOT, source }]);
      expect(screen.getByText(REMOVED_IMAGE_COPY)).toBeInTheDocument();
      expect(document.querySelector("img")).toBeNull();
      unmount();
    }
  });

  it("never loads a remote or raw-HTML image and strips unsafe links", () => {
    renderView('![r](https://e.example/a.png) <img src="https://e.example/b.png"> [x](javascript:alert(1)) [ok](https://x.example)', [SHOT]);
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "ok (opens in new tab)" })).toHaveAttribute("target", "_blank");
  });

  it("keeps text colors", () => {
    renderView('<span style="color: rgb(96, 165, 250);">blue</span>');
    expect(screen.getByText("blue").tagName).toBe("SPAN");
  });
});

describe("comment mentions inside emphasis", () => {
  it("highlights a mention in bold, italic and list text", () => {
    render(<CommentBody comment={{ body: "**ping @ana.lee** _and @bo_\n\n- @cy", body_format: "markdown" }} attachments={[]} />);
    for (const name of ["@ana.lee", "@bo", "@cy"]) expect(screen.getByText(name).className).toContain("text-info");
  });
});

describe("description editor, images and links", () => {
  it("keeps an image and a link through an edit and save", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(
      <InstanceFlagsContext.Provider value={{ ...DEFAULT_INSTANCE_FLAGS, demo_mode: false }}>
        <RichTextEditor value="See ![shot](attachment:42) and [site](https://x.example)" onSave={onSave} showActions attachments={[SHOT]} />
      </InstanceFlagsContext.Provider>,
    );
    await user.click(screen.getByTitle("Edit description"));
    // The editor shows the card's file, not a placeholder.
    expect(screen.getByRole("img", { name: "Image: shot.png" }).querySelector("img")?.getAttribute("src")).toBe("/media/attachments/shot.png");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith("See ![shot](attachment:42) and [site](https://x.example)");
  });
});
