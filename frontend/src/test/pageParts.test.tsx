/**
 * #2475: the shared layouts and parts (components/Page). Wave-2 page redesigns build on these,
 * so the contract each exports is pinned here: variant classes, the absent/disabled states,
 * the Settings layout's `?tab=` deep link, and that no part hard-codes a color.
 */
import { describe, it, expect, vi } from "vitest";
import { createRef } from "react";
import { render, screen, fireEvent, within, cleanup, act } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigationType } from "react-router-dom";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  BUTTON_VARIANT_CLASSES, buttonClasses, Button, PageHeading, CardHeading, SectionLabel,
  StatusPill, StatusControl, FilterPill, ListWell, ListRow, SettingsCard, Switch, SettingSwitchRow,
  SettingTwoSwitchHeader, SettingTwoSwitchRow, SaveBar, InlineConfirm, EmptyState, Field, OrDivider,
  WorkspaceLayout, OverviewLayout, PageFrame, SettingsLayout, filterSettingsSections, CenteredLayout,
  CenteredHeader, StatusCard, BrandTile, RedirectCountdown,
} from "../components/Page";

function HistoryLen() {
  // REPLACE navigations keep one entry per visit; PUSH would show "PUSH".
  return <span data-testid="hist">{useNavigationType() === "REPLACE" ? "1" : "2"}</span>
}

describe("buttonClasses", () => {
  it("gives every variant 36px (44px on phones), rounded and a focus ring", () => {
    for (const v of ["primary", "secondary", "quiet", "danger", "danger-outline", "warning", "icon"] as const) {
      const c = buttonClasses(v);
      expect(c).toContain("h-9");
      expect(c).toContain("max-sm:h-11");
      expect(c).toMatch(/\brounded\b/);
      expect(c).toMatch(/focus:ring-((primary|danger)-emphasis|warning)/);
      expect(c).toContain("disabled:opacity-40");
    }
  });

  it("Quiet is the bare-text variant every Cancel uses; Secondary is bordered on the panel color", () => {
    expect(BUTTON_VARIANT_CLASSES.quiet).toBe("px-3 text-fg-secondary hover:text-fg hover:bg-surface-hover focus:ring-primary-emphasis");
    expect(BUTTON_VARIANT_CLASSES.secondary).toContain("border border-line-strong");
    expect(BUTTON_VARIANT_CLASSES.secondary).toContain("bg-surface");
    expect(BUTTON_VARIANT_CLASSES.primary).toContain("text-on-primary");
    expect(BUTTON_VARIANT_CLASSES.danger).toContain("focus:ring-danger-emphasis");
    expect(BUTTON_VARIANT_CLASSES.warning).toContain("text-on-warning");
  });

  it("sizes the icon variant square and supports lg, full width and extra classes", () => {
    expect(buttonClasses("icon")).toContain("w-9 max-sm:w-11");
    expect(buttonClasses("icon", { size: "lg" })).toContain("max-sm:w-12");
    const c = buttonClasses("primary", { size: "lg", fullWidth: true, className: "mt-2" });
    expect(c).toContain("max-sm:h-12");
    expect(c).toContain("w-full");
    expect(c).toContain("mt-2");
  });

  it("Button defaults to type=button and the secondary variant", () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Go</Button>);
    const b = screen.getByRole("button", { name: "Go" });
    expect(b).toHaveAttribute("type", "button");
    expect(b.className).toContain("border-line-strong");
    fireEvent.click(b);
    expect(onClick).toHaveBeenCalled();
  });
});

describe("headings", () => {
  it("PageHeading is an h2 at 24/650 with its description, accessory and actions", () => {
    render(<PageHeading title="Home" description="One line." accessory={<span>star</span>} actions={<button>New</button>} />);
    const h = screen.getByRole("heading", { level: 2, name: "Home" });
    expect(h.className).toContain("text-2xl font-semibold");
    expect(screen.getByText("One line.")).toBeInTheDocument();
    expect(screen.getByText("star")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New" })).toBeInTheDocument();
  });

  it("PageHeading level prop renders an h3 for in-page sections and defaults to h2", () => {
    render(<><PageHeading title="Page" /><PageHeading level="h3" title="Section" /></>);
    expect(screen.getByRole("heading", { level: 2, name: "Page" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Section" })).toBeInTheDocument();
  });

  it("PageHeading without description or actions renders only the heading", () => {
    const { container } = render(<PageHeading title="Bare" />);
    expect(container.querySelectorAll("p")).toHaveLength(0);
  });

  it("CardHeading is 15/650 and SectionLabel is 13px uppercase tracked fg-tertiary", () => {
    render(<><CardHeading>Card</CardHeading><SectionLabel as="p">Section</SectionLabel></>);
    expect(screen.getByRole("heading", { level: 3, name: "Card" }).className).toContain("text-[15px]");
    const label = screen.getByText("Section");
    expect(label.tagName).toBe("P");
    expect(label.className).toContain("uppercase tracking-[0.06em] text-fg-tertiary");
  });
});

describe("status pills", () => {
  it("pairs tint, dot and word for each listing tone", () => {
    render(<>
      <StatusPill tone="on_track" /><StatusPill tone="at_risk" /><StatusPill tone="off_track" /><StatusPill tone="pending" label="Pending invite" />
    </>);
    expect(screen.getByText("On track").className).toContain("text-success-on-tint");
    expect(screen.getByText("At risk").className).toContain("text-warning-on-tint");
    expect(screen.getByText("Off track").className).toContain("text-danger-on-tint");
    const pending = screen.getByText("Pending invite");
    expect(pending.className).toContain("text-info-on-tint");
    expect(pending.className).toContain("h-6 px-2 rounded-full text-xs");
    expect(pending.querySelector("[aria-hidden='true']")).not.toBeNull();
  });

  it("the interactive control is a 30px button at 13px and can show the hollow No status", () => {
    const onClick = vi.fn();
    render(<StatusControl tone="none" onClick={onClick} aria-haspopup="dialog" aria-expanded={false} />);
    const b = screen.getByRole("button", { name: "No status" });
    expect(b.className).toContain("h-[30px]");
    expect(b.className).toContain("text-[13px]");
    expect(b.className).toContain("border-line-boundary");
    expect(b).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(b);
    expect(onClick).toHaveBeenCalled();
  });
});

describe("touch hit area (#3040)", () => {
  const coarse = (c: string) => `[@media(pointer:coarse)]:${c}`;
  it.each(["md", "lg"] as const)("%s buttons are at least 44px on a coarse pointer, without a fixed height", (size) => {
    const text = buttonClasses("primary", { size }).split(" ");
    expect(text).toContain(coarse("min-h-11"));
    expect(text).not.toContain(coarse("h-11"));
    expect(buttonClasses("icon", { size }).split(" ")).toEqual(expect.arrayContaining([coarse("min-h-11"), coarse("min-w-11")]));
  });

  it("keeps the 48px phone size of lg", () => {
    expect(buttonClasses("primary", { size: "lg" }).split(" ")).toContain("max-sm:h-12");
  });
});

describe("FilterPill", () => {
  it("marks the selected pill with tint, border, weight and aria-pressed, with a count in every pill", () => {
    const onClick = vi.fn();
    render(<><FilterPill label="All" count={4} selected onClick={onClick} /><FilterPill label="Mine" count={0} selected={false} onClick={onClick} /></>);
    const all = screen.getByRole("button", { name: "All 4" });
    expect(all).toHaveAttribute("aria-pressed", "true");
    expect(all.className).toContain("bg-primary/[0.22] border-info font-semibold");
    const mine = screen.getByRole("button", { name: "Mine 0" });
    expect(mine).toHaveAttribute("aria-pressed", "false");
    expect(mine.className).toContain("bg-surface border-line-strong font-medium");
    expect(mine.className).toContain("min-h-[34px]");
    expect(mine).toHaveClass("[@media(pointer:coarse)]:min-h-11", "[@media(pointer:coarse)]:min-w-11");
    fireEvent.click(mine);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("list well, settings card", () => {
  it("ListWell is the canvas well that scrolls wide content; rows are 8px and highlight on hover only when interactive (#2484)", () => {
    render(<ListWell as="ul" label="Boards"><ListRow as="li" interactive>Open</ListRow><ListRow as="li">Static</ListRow></ListWell>);
    const well = screen.getByRole("list", { name: "Boards" });
    expect(well.className).toContain("bg-canvas");
    expect(well.className).toContain("overflow-x-auto");
    const [open, stat] = screen.getAllByRole("listitem");
    expect(open.className).toContain("rounded-lg");
    expect(open.className).toContain("hover:bg-surface");
    expect(open).toHaveAttribute("data-interactive", "true");
    // A row that is not itself clickable must not look clickable.
    expect(stat.className).toContain("rounded-lg");
    expect(stat.className).not.toContain("hover:");
    expect(stat).not.toHaveAttribute("data-interactive");
  });

  it("SettingsCard is a labeled panel at 10px radius and 18px padding; untitled has no name", () => {
    const { rerender } = render(<SettingsCard title="Email" description="Outgoing mail.">body</SettingsCard>);
    const region = screen.getByRole("region", { name: "Email" });
    expect(region.className).toContain("rounded-[10px] p-[18px]");
    expect(screen.getByText("Outgoing mail.")).toBeInTheDocument();
    rerender(<SettingsCard>only body</SettingsCard>);
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.getByText("only body")).toBeInTheDocument();
  });
});

describe("switches", () => {
  it("Switch is 44×26 and reports the toggled value", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} aria-label="Dark" />);
    const s = screen.getByRole("switch", { name: "Dark" });
    expect(s).toHaveAttribute("aria-checked", "false");
    expect(s.className).toContain("h-[26px] w-11");
    fireEvent.click(s);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("Switch: ariaDisabled keeps it focusable and ignores activation (#3647)", async () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} ariaDisabled aria-label="Blocked" />);
    const sw = screen.getByRole("switch", { name: "Blocked" });
    expect(sw).toHaveAttribute("aria-disabled", "true");
    expect(sw).not.toBeDisabled();
    expect(sw).toHaveClass("opacity-40", "cursor-not-allowed");
    sw.focus();
    expect(sw).toHaveFocus();
    fireEvent.click(sw);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("SettingSwitchRow names the switch by its label and describes it", () => {
    const onChange = vi.fn();
    render(<SettingSwitchRow label="Allow sign-up" description="Anyone can create an account." checked onChange={onChange} />);
    const s = screen.getByRole("switch", { name: "Allow sign-up" });
    expect(s).toHaveAccessibleDescription("Anyone can create an account.");
    fireEvent.click(s);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("SettingSwitchRow without a description has no describedby", () => {
    render(<SettingSwitchRow label="Plain" checked={false} onChange={() => {}} disabled />);
    const s = screen.getByRole("switch", { name: "Plain" });
    expect(s).not.toHaveAttribute("aria-describedby");
    expect(s).toBeDisabled();
  });

  it("two-switch row: each switch named per channel; Email is off and disabled while in-app is off", () => {
    const onInApp = vi.fn();
    const onEmail = vi.fn();
    const { rerender } = render(<><SettingTwoSwitchHeader /><SettingTwoSwitchRow event="Card assigned" inApp={false} email onInAppChange={onInApp} onEmailChange={onEmail} /></>);
    expect(screen.getByText("In-app")).toBeInTheDocument();
    const email = screen.getByRole("switch", { name: "Card assigned, email" });
    expect(email).toBeDisabled();
    expect(email).toHaveAccessibleDescription("Turn on in-app to get email.");
    expect(email).toHaveAttribute("aria-checked", "false");
    fireEvent.click(screen.getByRole("switch", { name: "Card assigned, in-app" }));
    expect(onInApp).toHaveBeenCalledWith(true);
    rerender(<SettingTwoSwitchRow event="Card assigned" description="When someone assigns you." inApp email onInAppChange={onInApp} onEmailChange={onEmail} />);
    const enabled = screen.getByRole("switch", { name: "Card assigned, email" });
    expect(enabled).not.toBeDisabled();
    expect(enabled).toHaveAttribute("aria-checked", "true");
    fireEvent.click(enabled);
    expect(onEmail).toHaveBeenCalledWith(false);
  });
});

describe("SaveBar and InlineConfirm", () => {
  it("SaveBar shows only while dirty, with the status message, Discard (Quiet) and Save <thing>", () => {
    const onDiscard = vi.fn();
    const onSave = vi.fn();
    const { rerender } = render(<SaveBar thing="email" dirty={false} onDiscard={onDiscard} onSave={onSave} />);
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<SaveBar thing="email" dirty onDiscard={onDiscard} onSave={onSave} />);
    expect(screen.getByRole("status")).toHaveTextContent("You have unsaved email changes.");
    const discard = screen.getByRole("button", { name: "Discard" });
    expect(discard.className).toContain(BUTTON_VARIANT_CLASSES.quiet);
    fireEvent.click(discard);
    fireEvent.click(screen.getByRole("button", { name: "Save email" }));
    expect(onDiscard).toHaveBeenCalled();
    expect(onSave).toHaveBeenCalled();
    rerender(<SaveBar thing="email" dirty saving onDiscard={onDiscard} onSave={onSave} />);
    expect(screen.getByRole("button", { name: "Saving…" })).toHaveAttribute("aria-busy", "true");
  });

  it("SaveBar takes a custom button label and a ref to the Save button (#2476)", () => {
    const ref = createRef<HTMLButtonElement>();
    render(<SaveBar thing="email" saveLabel="Save email settings" dirty onDiscard={vi.fn()} onSave={vi.fn()} saveRef={ref} />);
    expect(screen.getByRole("status")).toHaveTextContent("You have unsaved email changes.");
    expect(screen.getByRole("button", { name: "Save email settings" })).toBe(ref.current);
  });

  it("FilterPill omits the count when the server cannot supply one; PageHeading can take focus (#2476)", () => {
    render(<FilterPill label="Used" selected={false} onClick={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Used" }).querySelectorAll("span")).toHaveLength(1);
    const ref = createRef<HTMLHeadingElement>();
    render(<PageHeading title="Board invites" headingRef={ref} />);
    expect(ref.current).toHaveAttribute("tabindex", "-1");
    expect(ref.current?.tagName).toBe("H2");
  });

  it("InlineConfirm is no live region: the question is announced by useConfirmAnnouncement only (#2232)", () => {
    render(<InlineConfirm message="Revoke this link?" actionLabel="Revoke link" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    const box = screen.getByRole("group", { name: "Revoke link" });
    expect(box.querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    expect(box.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    expect(box.hasAttribute("role") && box.getAttribute("role") !== "group").toBe(false);
  });

  it("InlineConfirm holds the sentence, Cancel (Quiet) and the Danger action", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<InlineConfirm message="Remove Sam from Design? Sam loses access to its boards." actionLabel="Remove Sam" onConfirm={onConfirm} onCancel={onCancel} />);
    const box = screen.getByRole("group", { name: "Remove Sam" });
    expect(box.className).toContain("bg-danger/10");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    expect(cancel.className).toContain(BUTTON_VARIANT_CLASSES.quiet);
    const action = screen.getByRole("button", { name: "Remove Sam" });
    expect(action.className).toContain(BUTTON_VARIANT_CLASSES.danger);
    fireEvent.click(cancel);
    fireEvent.click(action);
    expect(onCancel).toHaveBeenCalled();
    expect(onConfirm).toHaveBeenCalled();
  });
});

describe("EmptyState, Field, OrDivider", () => {
  it("EmptyState names what is missing and its one action", () => {
    render(<EmptyState title="No boards yet" description="Create one to start." action={<button>New board</button>} icon={<svg />} headingLevel="h3" testId="es" />);
    expect(screen.getByRole("heading", { level: 3, name: "No boards yet" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New board" })).toBeInTheDocument();
    expect(screen.getByTestId("es")).toBeInTheDocument();
  });

  it("EmptyState with only a title", () => {
    render(<EmptyState title="Nothing" />);
    expect(screen.getByRole("heading", { level: 2, name: "Nothing" })).toBeInTheDocument();
  });

  it("Field has a visible label, autocomplete, a hint and 48px on phones", () => {
    const onChange = vi.fn();
    render(<Field label="Email" type="email" autoComplete="email" hint="We never share it." labelAccessory={<a href="/x">Help</a>} value="" onChange={onChange} />);
    const input = screen.getByLabelText("Email");
    expect(input).toHaveAttribute("autocomplete", "email");
    expect(input).toHaveAccessibleDescription("We never share it.");
    expect(input.className).toContain("max-sm:h-12");
    fireEvent.change(input, { target: { value: "a@b.c" } });
    expect(onChange).toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Help" })).toBeInTheDocument();
  });

  it("Field without a hint has no description", () => {
    render(<Field label="Name" autoComplete="name" id="n" />);
    expect(screen.getByLabelText("Name")).not.toHaveAttribute("aria-describedby");
  });

  it("OrDivider is a labeled separator", () => {
    render(<OrDivider label="or continue with" />);
    expect(screen.getByRole("separator", { name: "or continue with" })).toBeInTheDocument();
  });
});

describe("layouts", () => {
  it("Workspace is full width on the page ground with an optional toolbar", () => {
    const { container } = render(<WorkspaceLayout toolbar={<nav aria-label="Tools" />}>grid</WorkspaceLayout>);
    const root = container.querySelector("[data-layout='workspace']")!;
    expect(root.className).toContain("w-full");
    expect(root.className).toContain("bg-page");
    expect(screen.getByRole("navigation", { name: "Tools" })).toBeInTheDocument();
  });

  it("Overview caps at 1200px and drops the side column below on small screens", () => {
    const { container, rerender } = render(<OverviewLayout heading={<PageHeading title="Home" />} aside={<p>side</p>}>main</OverviewLayout>);
    expect(container.querySelector(".max-w-\\[1200px\\]")).not.toBeNull();
    expect(container.querySelector(".lg\\:grid-cols-\\[minmax\\(0\\,1fr\\)_320px\\]")).not.toBeNull();
    expect(screen.getByRole("complementary")).toHaveTextContent("side");
    rerender(<OverviewLayout>only</OverviewLayout>);
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  const sections = [
    { id: "general", label: "General & email", keywords: ["SMTP"], render: () => <p>General body</p> },
    { id: "users", label: "Users", render: () => <p>Users body</p> },
  ];

  function Loc() {
    return <span data-testid="loc">{useLocation().search}</span>;
  }

  it("Settings keeps its 1240px box by default; bare draws only the nav and panel inside a 1200px PageFrame (#3229)", () => {
    const { container, rerender } = render(<MemoryRouter><SettingsLayout sections={sections} title={<p>Title</p>} /></MemoryRouter>);
    expect(container.querySelector('[data-layout="settings"] > div')).toHaveClass("max-w-[1240px]");
    rerender(<MemoryRouter><PageFrame heading={<p>Shared header</p>}><SettingsLayout bare sections={sections} title={<p>Title</p>} /></PageFrame></MemoryRouter>);
    expect(container.querySelector('[data-layout="frame"] > div')).toHaveClass("max-w-[1200px]", "px-4", "sm:px-6");
    const body = container.querySelector('[data-layout="settings"]')!;
    expect(body).toHaveClass("md:flex-row");
    expect(body.className).not.toMatch(/max-w-|bg-page/);
    expect(screen.queryByText("Title")).not.toBeInTheDocument();
    expect(screen.getByText("Shared header")).toBeInTheDocument();
    expect(screen.getByText("General body")).toBeInTheDocument();
  });

  it("Overview bare draws only its content and side column (#3229)", () => {
    const { container } = render(<PageFrame><OverviewLayout bare heading={<p>Ignored</p>} aside={<p>Side</p>}><p>Main</p></OverviewLayout></PageFrame>);
    const body = container.querySelector('[data-layout="overview"]')!;
    expect(body).toHaveClass("grid", "lg:grid-cols-[minmax(0,1fr)_320px]");
    expect(body.className).not.toMatch(/max-w-|bg-page/);
    expect(screen.queryByText("Ignored")).not.toBeInTheDocument();
    expect(screen.getByRole("complementary")).toHaveTextContent("Side");
  });

  it("Settings reads the active section from ?tab= so deep links keep working", () => {
    render(<MemoryRouter initialEntries={["/admin?tab=users"]}><SettingsLayout sections={sections} title={<PageHeading title="Site admin" />} /><Loc /></MemoryRouter>);
    expect(screen.getByText("Users body")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Users" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("button", { name: "General & email" }));
    expect(screen.getByText("General body")).toBeInTheDocument();
    expect(screen.getByTestId("loc")).toHaveTextContent("?tab=general");
  });

  it("Settings nav shows a group heading once per run of sections and each count (#2476)", () => {
    const grouped = [
      { id: "a", label: "General", group: "Instance", render: () => <p>A</p> },
      { id: "b", label: "Email", group: "Instance", render: () => <p>B</p> },
      { id: "c", label: "Users", group: "People", count: 12, render: () => <p>C</p> },
    ];
    render(<MemoryRouter initialEntries={["/x"]}><SettingsLayout sections={grouped} navLabel="Grouped" /></MemoryRouter>);
    const nav = screen.getByRole("navigation", { name: "Grouped" });
    expect(within(nav).getAllByText("Instance")).toHaveLength(1);
    expect(within(nav).getByText("People")).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: /^Users\s*12$/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("combobox", { name: "Section" }));
    // The list is named from 640px up too, as the native select was (#3456).
    expect(screen.getByRole("listbox", { name: "Section" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Users (12)" })).toBeInTheDocument();
  });

  it("Settings falls back to the first section for an unknown or absent tab", () => {
    render(<MemoryRouter initialEntries={["/admin?tab=nope"]}><SettingsLayout sections={sections} /></MemoryRouter>);
    expect(screen.getByText("General body")).toBeInTheDocument();
  });

  it("Find a setting narrows the nav by label and keyword; the phone dropdown switches sections", () => {
    render(<MemoryRouter initialEntries={["/admin"]}><SettingsLayout sections={sections} param="section" navLabel="Admin sections" /><Loc /></MemoryRouter>);
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    fireEvent.change(screen.getByLabelText("Find a setting"), { target: { value: "smtp" } });
    expect(nav).toHaveTextContent("General & email");
    expect(nav).not.toHaveTextContent("Users");
    fireEvent.change(screen.getByLabelText("Find a setting"), { target: { value: "zzz" } });
    expect(nav).toHaveTextContent("No settings match.");
    const picker = screen.getByRole("combobox", { name: "Section" });
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: /^Users/ }));
    expect(picker).toHaveTextContent("Users");
    expect(picker).toHaveFocus();
    expect(screen.getByText("Users body")).toBeInTheDocument();
    expect(screen.getByTestId("loc")).toHaveTextContent("?section=users");
  });

  it("the phone section dropdown shows counts, marks the current section and types to jump (#3456)", () => {
    const counted = [
      { id: "a", label: "Alpha", count: 0, render: () => <p>alpha body</p> },
      { id: "b", label: "Users", count: 8, render: () => <p>users body</p> },
    ];
    render(<MemoryRouter initialEntries={["/x"]}><SettingsLayout sections={counted} /></MemoryRouter>);
    const picker = screen.getByRole("combobox", { name: "Section" });
    expect(screen.getByText("Section", { selector: "label" })).toHaveAttribute("for", picker.id);
    expect(picker).toHaveTextContent("Alpha (0)");
    fireEvent.keyDown(picker, { key: "u" });
    fireEvent.keyDown(picker, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByText("alpha body")).toBeInTheDocument();
    fireEvent.keyDown(picker, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: "Alpha (0)" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(picker, { key: "ArrowDown" });
    fireEvent.keyDown(picker, { key: "Enter" });
    expect(screen.getByText("users body")).toBeInTheDocument();
    expect(picker).toHaveTextContent("Users (8)");
  });

  it("filterSettingsSections returns everything for a blank query", () => {
    expect(filterSettingsSections(sections, "  ")).toHaveLength(2);
    expect(filterSettingsSections(sections, "USE").map((s) => s.id)).toEqual(["users"]);
  });

  it("Centered is one 380px card on the page ground, with no card on phones", () => {
    const { container } = render(<CenteredLayout testId="c"><CenteredHeader title="Sign in to Visiban" subtitle="Hello" /></CenteredLayout>);
    const root = screen.getByTestId("c");
    expect(root.className).toContain("bg-page");
    expect(container.querySelector(".sm\\:max-w-\\[380px\\]")).not.toBeNull();
    // Card chrome only from the sm breakpoint up.
    const card = container.querySelector("main > div")!;
    expect(card.className.split(" ").every((c) => c.startsWith("sm:"))).toBe(true);
    expect(screen.getByRole("heading", { level: 1, name: "Sign in to Visiban" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Visiban" })).toBeInTheDocument();
  });

  it("StatusCard shows the outcome heading, sentence and actions per tone", () => {
    const { rerender } = render(<StatusCard title="Link expired" tone="danger" actions={<a href="/">Go to sign in</a>} testId="s">Ask for a new one.</StatusCard>);
    expect(screen.getByTestId("s")).toHaveAttribute("data-tone", "danger");
    expect(screen.getByRole("heading", { level: 1, name: "Link expired" })).not.toHaveAttribute("tabindex");
    rerender(<StatusCard title="Done" tone="success" />);
    expect(document.querySelector('[data-status-icon="check"]')).not.toBeNull();
    rerender(<StatusCard title="Info" />);
    expect(screen.getByText("i")).toBeInTheDocument();
  });

  it("BrandTile can be decorative", () => {
    const { container } = render(<BrandTile size="sm" decorative />);
    expect(container.querySelector("img")).toHaveAttribute("alt", "");
  });
});

const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black";
const PREFIX = "bg|text|border|ring|fill|stroke|shadow|from|via|to|outline|divide|decoration|accent|caret";
const HARD_CODED = new RegExp(
  `#[0-9a-fA-F]{3,8}\\b|\\b(rgba?|hsla?)\\(|\\b(${PREFIX})-(${PALETTE})\\b`,
);

describe("no hard-coded colors in the shared parts (#2475 AC4)", () => {
  it("uses tokens only", () => {
    const dir = resolve(__dirname, "../components/Page");
    const offenders: string[] = [];
    for (const f of readdirSync(dir)) {
      // Comments cite issue numbers (#2475), which look like hex; scan code only.
      const src = readFileSync(join(dir, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      if (HARD_CODED.test(src)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });
  it("two-switch row busy flags set aria-busy without disabling; Field takes inputRef and a danger hint; card heading level is selectable (#2477)", () => {
    const ref = { current: null as HTMLInputElement | null };
    render(
      <>
        <SettingTwoSwitchRow event="Mentioned" inApp email inAppBusy emailBusy={false} onInAppChange={vi.fn()} onEmailChange={vi.fn()} />
        <Field label="Email address" autoComplete="email" inputRef={ref} hint="Bad address" hintTone="danger" />
        <SettingsCard title="Card" headingAs="h4">x</SettingsCard>
      </>,
    );
    const inApp = screen.getByRole("switch", { name: "Mentioned, in-app" });
    expect(inApp).toHaveAttribute("aria-busy", "true");
    expect(inApp).not.toBeDisabled();
    expect(screen.getByRole("switch", { name: "Mentioned, email" })).not.toHaveAttribute("aria-busy");
    expect(ref.current).toBe(screen.getByLabelText("Email address"));
    expect(screen.getByText("Bad address")).toHaveClass("text-danger");
    expect(screen.getByRole("heading", { level: 4, name: "Card" })).toBeInTheDocument();
  });

  it("SettingsLayout shows defaultId when the URL names no section, and the URL wins when it does (#2477)", () => {
    const sections = [
      { id: "a", label: "Alpha", render: () => <p>alpha body</p> },
      { id: "b", label: "Beta", render: () => <p>beta body</p> },
    ]
    const { unmount } = render(<MemoryRouter initialEntries={["/x"]}><SettingsLayout sections={sections} defaultId="b" /></MemoryRouter>)
    expect(screen.getByText("beta body")).toBeInTheDocument()
    unmount()
    render(<MemoryRouter initialEntries={["/x?tab=a"]}><SettingsLayout sections={sections} defaultId="b" /></MemoryRouter>)
    expect(screen.getByText("alpha body")).toBeInTheDocument()
  })

  it("SettingsLayout replaces history by default, and `replace={false}` pushes (#2477)", () => {
    const sections = [
      { id: "a", label: "Alpha", render: () => <p>alpha body</p> },
      { id: "b", label: "Beta", render: () => <p>beta body</p> },
    ]
    render(<MemoryRouter initialEntries={["/x"]}><SettingsLayout sections={sections} /><HistoryLen /></MemoryRouter>)
    fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name: "Beta" }))
    expect(screen.getByText("beta body")).toBeInTheDocument()
    expect(screen.getByTestId("hist")).toHaveTextContent("1")
    cleanup()
    render(<MemoryRouter initialEntries={["/x"]}><SettingsLayout sections={sections} replace={false} /><HistoryLen /></MemoryRouter>)
    fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name: "Beta" }))
    expect(screen.getByTestId("hist")).toHaveTextContent("2")
  })

  it("SettingsLayout `onBeforeSelect` returning false vetoes the switch", () => {
    const sections = [
      { id: "a", label: "Alpha", render: () => <p>alpha body</p> },
      { id: "b", label: "Beta", render: () => <p>beta body</p> },
    ]
    render(<MemoryRouter initialEntries={["/x"]}><SettingsLayout sections={sections} onBeforeSelect={() => false} /></MemoryRouter>)
    fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name: "Beta" }))
    expect(screen.getByText("alpha body")).toBeInTheDocument()
    // The phone dropdown stays on the current section too (#3456).
    const picker = screen.getByRole("combobox", { name: "Section" })
    fireEvent.click(picker)
    fireEvent.click(screen.getByRole("option", { name: "Beta" }))
    expect(picker).toHaveTextContent("Alpha")
    expect(screen.getByText("alpha body")).toBeInTheDocument()
  })
});

describe("#2484 / #2504 shared-part hardening", () => {
  it("danger-outline is a bordered destructive trigger with the danger focus ring", () => {
    const c = buttonClasses("danger-outline");
    expect(c).toContain("border-danger/40");
    expect(c).toContain("text-danger");
    expect(c).toContain("bg-surface");
    expect(c).toContain("focus:ring-danger-emphasis");
    expect(c).not.toContain("bg-danger-bg");
    render(<Button variant="danger-outline">Delete group</Button>);
    expect(screen.getByRole("button", { name: "Delete group" }).className).toContain("border-danger/40");
  });

  it("the icon Button requires an aria-label at the type level", () => {
    // @ts-expect-error — an icon-only button without an accessible name must not compile (#2484).
    const bad = <Button variant="icon">×</Button>;
    expect(bad).toBeTruthy();
    render(<Button variant="icon" aria-label="Close">×</Button>);
    expect(screen.getByRole("button", { name: "Close" }).className).toContain("w-9");
  });

  it("Field error marks the input invalid and describes it with the message instead of the hint", () => {
    render(<Field label="Email" autoComplete="email" id="e" hint="We never share it." error="Enter a valid email address." aria-describedby="extra" />);
    const input = screen.getByLabelText("Email");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", "e-error extra");
    expect(input).toHaveAccessibleDescription(/Enter a valid email address\./);
    expect(input.className).toContain("border-danger");
    expect(screen.getByText("Enter a valid email address.")).toHaveClass("text-danger");
    expect(screen.queryByText("We never share it.")).not.toBeInTheDocument();
  });

  it("Field with an empty error is valid and keeps its hint", () => {
    render(<Field label="Email" autoComplete="email" id="e" hint="We never share it." error="" />);
    const input = screen.getByLabelText("Email");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).toHaveAttribute("aria-describedby", "e-hint");
    expect(input.className).toContain("border-line-strong");
  });

  it("EmptyState can be an h4 under a card's h3", () => {
    render(<EmptyState title="No invite links." headingLevel="h4" />);
    expect(screen.getByRole("heading", { level: 4, name: "No invite links." })).toBeInTheDocument();
  });

  it("InlineConfirm keeps its buttons focusable while busy: aria-disabled, and clicks do nothing", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<InlineConfirm message="Revoke?" actionLabel="Revoke link" busyLabel="Revoking…" busy onConfirm={onConfirm} onCancel={onCancel} />);
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const action = screen.getByRole("button", { name: "Revoking…" });
    for (const b of [cancel, action]) {
      expect(b).not.toBeDisabled();
      expect(b).toHaveAttribute("aria-disabled", "true");
    }
    expect(cancel).toHaveFocus();
    fireEvent.click(cancel);
    fireEvent.click(action);
    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  describe("RedirectCountdown", () => {
    it("announces once, counts down each second and calls onDone once at zero", () => {
      vi.useFakeTimers();
      try {
        const onDone = vi.fn();
        render(<RedirectCountdown seconds={3} destination="Home" onDone={onDone} />);
        expect(screen.getByText("Redirecting to Home in 3s\u2026")).toBeInTheDocument();
        expect(screen.getByRole("status")).toHaveTextContent("You will be taken to Home in 3 seconds.");
        act(() => { vi.advanceTimersByTime(1000); });
        expect(screen.getByText("Redirecting to Home in 2s\u2026")).toBeInTheDocument();
        // The live region is not rewritten every tick.
        expect(screen.getByRole("status")).toHaveTextContent("You will be taken to Home in 3 seconds.");
        act(() => { vi.advanceTimersByTime(2000); });
        expect(onDone).toHaveBeenCalledTimes(1);
        act(() => { vi.advanceTimersByTime(3000); });
        expect(onDone).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("pauses (never redirecting while paused), announces it, and resumes", () => {
      vi.useFakeTimers();
      try {
        const onDone = vi.fn();
        render(<RedirectCountdown seconds={2} onDone={onDone} />);
        expect(screen.getByText("Redirecting in 2s\u2026")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Pause redirect" }));
        expect(screen.getByText("Redirect paused.")).toBeInTheDocument();
        expect(screen.getByRole("status")).toHaveTextContent("Redirect paused. Use Resume redirect to continue.");
        act(() => { vi.advanceTimersByTime(10_000); });
        expect(onDone).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Resume redirect" }));
        expect(screen.getByRole("status")).toHaveTextContent("Redirect resumed: the next page in 2 seconds.");
        act(() => { vi.advanceTimersByTime(2000); });
        expect(onDone).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
