import type { ComponentProps } from "react";
import { useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";

/** The `<kbd>` for a single-key shortcut (`F`, `/`). Draws nothing while the person has those keys turned off (#3615). */
export default function SingleKeyHint(props: ComponentProps<"kbd">) {
  return useSingleKeyShortcuts() ? <kbd {...props} /> : null;
}
