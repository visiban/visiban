import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import HealthOffTrackInput from "../components/Common/HealthOffTrackInput";
import ModalWrapper from "../components/shared/ModalWrapper";

describe("HealthOffTrackInput Escape (#2826)", () => {
  it("reverts the focused input and keeps the modal open; a second Escape elsewhere closes it", () => {
    const onClose = vi.fn();
    render(
      <ModalWrapper open onClose={onClose} title="Settings">
        <HealthOffTrackInput value={5} onSave={vi.fn()} />
        <button type="button">Other</button>
      </ModalWrapper>,
    );
    const input = screen.getByRole("spinbutton") as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: "9" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("5");
    expect(onClose).not.toHaveBeenCalled();
    screen.getByRole("button", { name: "Other" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("lets Escape close the modal when the focused input has nothing to revert", () => {
    const onClose = vi.fn();
    render(
      <ModalWrapper open onClose={onClose} title="Settings">
        <HealthOffTrackInput value={5} onSave={vi.fn()} />
      </ModalWrapper>,
    );
    const input = screen.getByRole("spinbutton");
    input.focus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
