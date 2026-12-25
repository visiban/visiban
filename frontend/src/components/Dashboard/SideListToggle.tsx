import { Button } from "../Page";
import { SIDE_LIST_CAP, sideListToggleLabel } from "./homeModel";

/**
 * "Show all N" / "Show fewer" under a capped Home list (#2487; shared with My cards, #3138, and My checks, #3497).
 * Rendered only when the list is longer than the cap. The toggle stays mounted in both states,
 * so focus never drops.
 */
export default function SideListToggle({ total, expanded, onToggle, controls, headingId, cap = SIDE_LIST_CAP, className = "mt-2 w-full" }: { total: number; expanded: boolean; onToggle: () => void; controls: string; headingId: string; cap?: number; className?: string }) {
  if (total <= cap) return null;
  // The section heading is the description, so the toggles are told apart ("Show all 7", Groups).
  return (
    <Button variant="quiet" className={className} aria-expanded={expanded} aria-controls={controls} aria-describedby={headingId} onClick={onToggle}>
      {sideListToggleLabel(total, expanded)}
    </Button>
  );
}
