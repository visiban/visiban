import { describe, it, expect } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import CommentBody from "../components/Card/CommentBody";
import { richUrlTransform, REMOVED_IMAGE_COPY, NOT_INCLUDED_COPY } from "../utils/richComment";
import type { CardAttachment } from "../types";

// #2896: plain comments render exactly as before; markdown comments render links and inline
// images, and only this card's attachments resolve.
const SHOT: CardAttachment = {
  id: 42, filename: "shot.png", size: 10, url: "/media/attachments/shot.png",
  uploaded_by: null, uploaded_at: "2026-12-01T00:00:00Z", source: "comment",
};

describe("CommentBody plain", () => {
  it("keeps markdown characters, line breaks and mentions exactly as typed", () => {
    const body = "*not italic* # not heading\n1. not a list\n@ana.lee thanks";
    const { container } = render(<CommentBody comment={{ body, body_format: "plain" }} attachments={[]} />);
    expect(container).toMatchSnapshot();
    expect(container.textContent).toBe(body);
    expect(container.querySelector("em, h1, ol, a")).toBeNull();
    expect(screen.getByText("@ana.lee").className).toContain("text-info");
  });

  it("treats a missing format as plain", () => {
    const { container } = render(
      <CommentBody comment={{ body: "**x**", body_format: undefined as unknown as "plain" }} attachments={[]} />,
    );
    expect(container.textContent).toBe("**x**");
  });
});

describe("CommentBody markdown", () => {
  const md = (body: string, attachments: CardAttachment[] = [SHOT]) =>
    render(<CommentBody comment={{ body, body_format: "markdown" }} attachments={attachments} />);

  it("renders links with link text and mentions", () => {
    md("See [the spec](https://example.com/spec) @maya");
    const link = screen.getByRole("link", { name: "the spec (opens in new tab)" });
    expect(link.getAttribute("href")).toBe("https://example.com/spec");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText("@maya").className).toContain("text-info");
  });

  it("strips unsafe link schemes and attachment links", () => {
    md("[a](javascript:alert(1)) [b](data:text/html,x) [c](attachment:42)");
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.getByText("a")).toBeTruthy();
  });

  it("resolves an inline image on the same card", () => {
    md("![screenshot](attachment:42)");
    const img = screen.getByRole("img", { name: "screenshot" });
    expect(img.getAttribute("src")).toBe(SHOT.url);
    expect(screen.getByText("shot.png · also in Links and files")).toBeTruthy();
  });

  it("never resolves another card's attachment id", () => {
    md("![x](attachment:999)");
    expect(screen.getByText(REMOVED_IMAGE_COPY)).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows File not included for attachment:missing", () => {
    md("![x](attachment:missing)");
    expect(screen.getByText(NOT_INCLUDED_COPY)).toBeTruthy();
  });

  it("drops remote images and raw HTML", () => {
    md('![x](https://evil.example/p.png) <img src="https://evil.example/q.png">');
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText(REMOVED_IMAGE_COPY)).toBeTruthy();
  });
});

describe("richUrlTransform", () => {
  it("allows only attachment sources and http/https/mailto links", () => {
    expect(richUrlTransform("attachment:5", "src")).toBe("attachment:5");
    expect(richUrlTransform("attachment:missing", "src")).toBe("attachment:missing");
    expect(richUrlTransform("https://x/y.png", "src")).toBe("");
    expect(richUrlTransform("mailto:a@b.c", "href")).toBe("mailto:a@b.c");
    expect(richUrlTransform("attachment:5", "href")).toBe("");
    expect(richUrlTransform("JaVaScRiPt:alert(1)", "href")).toBe("");
    expect(richUrlTransform("x", "cite")).toBe("");
  });
});

// #3279: a comment image opens the shared lightbox instead of a new tab.
describe("CommentBody image viewer", () => {
  const OTHER: CardAttachment = { ...SHOT, id: 43, filename: "other.png", url: "/media/attachments/other.png" };
  const open = () => {
    render(<CommentBody comment={{ body: "![shot](attachment:42)", body_format: "markdown" }} attachments={[SHOT, OTHER]} />);
    return screen.getByRole("link", { name: "shot" });
  };

  it("plain click opens the viewer, Escape closes it and focus returns to the image link", () => {
    const link = open(); // not focused first: Safari and Firefox on macOS do not focus a clicked link
    expect(fireEvent.click(link)).toBe(false);
    const viewer = screen.getByTestId("image-viewer");
    expect(viewer).toHaveTextContent("1 of 2");
    expect(within(viewer).getByRole("link", { name: "Download" })).toBeInTheDocument();
    expect(within(viewer).getByRole("link", { name: /Open in new tab: shot\.png/ })).toHaveAttribute("target", "_blank");
    const dl = within(viewer).getByRole("link", { name: "Download" });
    expect(dl.getAttribute("href")).toContain("/media/attachments/shot.png");
    expect(dl).toHaveAttribute("download", "shot.png");
    const nt = within(viewer).getByRole("link", { name: /Open in new tab/ });
    expect(nt.getAttribute("aria-label")).toContain(nt.textContent);
    fireEvent.keyDown(viewer, { key: "ArrowRight" });
    expect(viewer).toHaveTextContent("2 of 2");
    fireEvent.keyDown(viewer, { key: "ArrowLeft" });
    expect(viewer).toHaveTextContent("1 of 2");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("image-viewer")).toBeNull();
    expect(link).toHaveFocus();
  });

  it("modifier and middle clicks keep the new-tab link", () => {
    const link = open();
    expect(link).toHaveAttribute("href", "/media/attachments/shot.png");
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true);
    expect(fireEvent.click(link, { metaKey: true })).toBe(true);
    expect(fireEvent.click(link, { shiftKey: true })).toBe(true);
    expect(fireEvent.click(link, { button: 1 })).toBe(true);
    expect(screen.queryByTestId("image-viewer")).toBeNull();
  });

  it("a non-image attachment never gets a viewer link: it shows the placeholder", () => {
    const svg: CardAttachment = { ...SHOT, id: 9, filename: "scan.svg", url: "/media/attachments/scan.svg" };
    render(<CommentBody comment={{ body: "![x](attachment:9)", body_format: "markdown" }} attachments={[svg]} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(REMOVED_IMAGE_COPY)).toBeInTheDocument();
    expect(screen.queryByTestId("image-viewer")).toBeNull();
  });

  // A resize, a refreshSignal refetch or a new comment re-renders the comment; the open viewer and
  // the link focus returns to must survive it (a new `components` object per render remounted both).
  it.each([
    ["identical props", (atts: CardAttachment[]) => atts],
    ["a refetched (equal, new) attachments array", (atts: CardAttachment[]) => atts.map((a) => ({ ...a }))],
  ])("the viewer stays open and focus returns to the same link across a re-render with %s", (_label, next) => {
    const atts = [SHOT, OTHER];
    const comment = { body: "![shot](attachment:42)", body_format: "markdown" as const };
    const { rerender } = render(<CommentBody comment={comment} attachments={atts} />);
    const link = screen.getByRole("link", { name: "shot" });
    fireEvent.click(link); // not focused first
    expect(screen.getByTestId("image-viewer")).toHaveTextContent("1 of 2");
    rerender(<CommentBody comment={{ ...comment }} attachments={next(atts)} />);
    expect(screen.getByTestId("image-viewer")).toHaveTextContent("1 of 2");
    expect(link.isConnected).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("image-viewer")).toBeNull();
    expect(link).toHaveFocus();
  });

  it("steps through images in Links and files order: a pinned image later in the list comes first", () => {
    const pinned: CardAttachment = { ...OTHER, pinned_at: "2026-12-02T00:00:00Z" };
    render(<CommentBody comment={{ body: "![shot](attachment:42)", body_format: "markdown" }} attachments={[SHOT, pinned]} />);
    fireEvent.click(screen.getByRole("link", { name: "shot" }));
    const viewer = screen.getByTestId("image-viewer");
    expect(viewer).toHaveTextContent("shot.png 2 of 2");
    fireEvent.keyDown(viewer, { key: "ArrowLeft" });
    expect(viewer).toHaveTextContent("other.png 1 of 2");
  });

  it("the inline image link shows a zoom-in cursor (#3280)", () => {
    expect(open()).toHaveClass("cursor-zoom-in");
  });

  it("steps the same sequence as Links and files: rows pending removal are skipped (#3280)", () => {
    render(<CommentBody comment={{ body: "![shot](attachment:42)", body_format: "markdown" }} attachments={[SHOT, OTHER]} hidden={new Set(["a43"])} />);
    fireEvent.click(screen.getByRole("link", { name: "shot" }));
    expect(screen.getByTestId("image-viewer")).toHaveTextContent("1 of 1");
  });

  it("an image pending removal has no zoom cursor and its click falls through to the link (#3280)", () => {
    render(<CommentBody comment={{ body: "![shot](attachment:42)", body_format: "markdown" }} attachments={[SHOT]} hidden={new Set(["a42"])} />);
    const link = screen.getByRole("link", { name: "shot" });
    expect(link).not.toHaveClass("cursor-zoom-in");
    expect(fireEvent.click(link)).toBe(true); // not default-prevented: opens in a new tab
    expect(screen.queryByTestId("image-viewer")).toBeNull();
  });

  it("an image whose url is not http(s) renders without a link and clicking it opens nothing", () => {
    const bad: CardAttachment = { ...SHOT, url: "javascript:alert(1)" };
    render(<CommentBody comment={{ body: "![shot](attachment:42)", body_format: "markdown" }} attachments={[bad]} />);
    expect(screen.queryByRole("link")).toBeNull();
    const img = screen.getByRole("img", { name: "shot" });
    expect(img.closest("a")).toBeNull();
    expect(fireEvent.click(img)).toBe(true);
    expect(screen.queryByTestId("image-viewer")).toBeNull();
  });
});
