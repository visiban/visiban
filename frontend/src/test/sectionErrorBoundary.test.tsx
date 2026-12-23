import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SectionErrorBoundary from "../components/SectionErrorBoundary";

function BrokenComponent(): React.JSX.Element {
  throw new Error("test crash");
}

function WorkingComponent() {
  return <div>works fine</div>;
}

describe("SectionErrorBoundary", () => {
  beforeEach(() => {
    // Suppress React's console.error for expected boundary catches.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("renders children when there is no error", () => {
    render(
      <SectionErrorBoundary section="Test">
        <WorkingComponent />
      </SectionErrorBoundary>
    );
    expect(screen.getByText("works fine")).toBeInTheDocument();
  });

  it("renders inline fallback when a child throws", () => {
    render(
      <SectionErrorBoundary section="Analytics">
        <BrokenComponent />
      </SectionErrorBoundary>
    );
    expect(screen.getByText("Analytics failed to load")).toBeInTheDocument();
    expect(screen.getByText("test crash")).toBeInTheDocument();
  });

  it("shows a retry button that clears the error", async () => {
    // First render with a broken child, then after retry render a working one.
    let shouldThrow = true;

    function MaybeBroken() {
      if (shouldThrow) throw new Error("intermittent");
      return <div>recovered</div>;
    }

    const { rerender } = render(
      <SectionErrorBoundary section="Board Grid">
        <MaybeBroken />
      </SectionErrorBoundary>,
      { container: document.body.appendChild(document.createElement("main")) },
    );
    expect(screen.getByText("Board Grid failed to load")).toBeInTheDocument();

    // Fix the child and click retry.
    shouldThrow = false;
    await userEvent.click(screen.getByText("Retry"));

    // After retry, the boundary re-renders children.
    // We need to trigger a rerender after state clears.
    rerender(
      <SectionErrorBoundary section="Board Grid">
        <MaybeBroken />
      </SectionErrorBoundary>
    );
    expect(screen.getByText("recovered")).toBeInTheDocument();
    // Retry unmounted with the fallback; the landmark holds focus (#2575).
    expect(screen.getByRole("main")).toHaveFocus();
  });

  it("clears a shown fallback when resetKey changes, and not before (#3370)", () => {
    let crash = true;
    function Sometimes() {
      if (crash) throw new Error("boom");
      return <div>recovered</div>;
    }
    const { rerender } = render(<SectionErrorBoundary section="Test" resetKey="/a"><Sometimes /></SectionErrorBoundary>);
    expect(screen.getByText("Test failed to load")).toBeInTheDocument();
    crash = false;
    rerender(<SectionErrorBoundary section="Test" resetKey="/a"><Sometimes /></SectionErrorBoundary>);
    expect(screen.getByText("Test failed to load")).toBeInTheDocument();
    rerender(<SectionErrorBoundary section="Test" resetKey="/b"><Sometimes /></SectionErrorBoundary>);
    expect(screen.getByText("recovered")).toBeInTheDocument();
  });

  it("logs the error with the section name", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <SectionErrorBoundary section="Card Detail">
        <BrokenComponent />
      </SectionErrorBoundary>
    );
    expect(spy).toHaveBeenCalledWith(
      "[Card Detail] Uncaught error:",
      expect.any(Error),
      expect.any(String)
    );
  });

  it("renders a Close button only when onDismiss is given (#3370)", () => {
    const onDismiss = vi.fn();
    const { unmount } = render(<SectionErrorBoundary section="Test"><BrokenComponent /></SectionErrorBoundary>);
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    unmount();
    render(<SectionErrorBoundary section="Test" onDismiss={onDismiss}><BrokenComponent /></SectionErrorBoundary>);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
