import { useId, useLayoutEffect, useRef, useState } from "react";
import { focusSurvivor } from "../../utils/focusSurvivor";

interface Props {
  /** The live connection is down: the button stays in place, disabled, and the line says why. */
  paused: boolean;
  /** Clears the cards. Rejects when the server refused, so the strip can say so. */
  onClear: () => Promise<void>;
}

/**
 * The line above a new board that still has example cards (#970): what the dashed cards are, and one button that
 * clears them. The board unmounts it once no example card is left, however they went (this button, the socket echo
 * of it, another admin), so handing focus on lives in the cleanup and not after the request.
 */
export default function ExampleCardsStrip({ paused, onClear }: Props) {
  const [state, setState] = useState<"idle" | "clearing" | "failed">("idle");
  const textId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    // Runs before React removes the button, so focus can still be seen on it and never drops to <body>.
    return () => {
      if (root?.contains(document.activeElement)) focusSurvivor(document.querySelector<HTMLElement>("[data-board-scroll]"));
    };
  }, []);

  const clearing = state === "clearing";
  const blocked = paused || clearing;
  const handleClear = async () => {
    if (blocked) return;
    setState("clearing");
    try {
      await onClear();
      setState("idle");
    } catch {
      setState("failed");
    }
  };

  return (
    <div ref={rootRef} data-testid="example-cards-strip" className="mx-4 mt-2 flex flex-wrap items-center gap-x-3 text-xs text-fg-secondary shrink-0">
      <span id={textId}>
        {paused ? "Dashed cards are examples. You can clear them when the board is live again." : "Dashed cards are examples."}
      </span>
      {/* aria-disabled, not disabled: a disabled button drops the focus the press just gave it. */}
      <button
        type="button"
        onClick={() => void handleClear()}
        aria-disabled={blocked ? true : undefined}
        aria-describedby={textId}
        className={`text-info underline hover:text-info-on-tint rounded max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${blocked ? "opacity-40 cursor-not-allowed" : ""}`}
      >
        {clearing ? "Clearing…" : "Clear examples"}
      </button>
      {/* Always mounted, so a failure is a text change a screen reader announces. */}
      <p role="alert" className="text-danger">{state === "failed" ? "Couldn’t clear the example cards. Try again." : null}</p>
    </div>
  );
}
