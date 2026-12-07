import { useEffect, useState } from "react";

// A coarse primary pointer (touch). Structure that must differ on touch (#2843) follows this hook;
// pure sizing uses the `[@media(pointer:coarse)]:` Tailwind variant like the rest of the board.
const COARSE_POINTER_QUERY = "(pointer: coarse)";

function readInitial(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(COARSE_POINTER_QUERY).matches;
}

/** True while the primary pointer is coarse (touch). False where matchMedia is absent (jsdom). */
export function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState<boolean>(readInitial);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(COARSE_POINTER_QUERY);
    const update = () => setCoarse(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  return coarse;
}
