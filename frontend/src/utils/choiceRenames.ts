/** One renamed choice of a saved field: the name cards hold now, and the one it is changing to. */
export interface ChoiceRename {
  from: string;
  to: string;
}

/**
 * The renames in a field editor draft (#3489).
 *
 * `origins` is parallel to `choices` and holds each row's saved name (`null` for a row added in this
 * session). A rename is read from the row, never guessed from position or similar text, because a
 * remove plus an add looks the same in the final list.
 *
 * A pair the server would refuse goes to `blocked`: its new name is used twice, or is a saved choice
 * that is not itself being renamed, so cards already holding that name would merge with it. Blocking
 * one pair can take away the rename another pair relied on, so the check repeats until it settles.
 */
export function choiceRenames(
  saved: string[], choices: string[], origins: (string | null)[],
): { renames: ChoiceRename[]; blocked: ChoiceRename[] } {
  let renames: ChoiceRename[] = [];
  choices.forEach((raw, i) => {
    const from = origins[i];
    const to = raw.trim();
    if (from != null && to !== "" && to !== from) renames.push({ from, to });
  });
  const blocked: ChoiceRename[] = [];
  const savedNames = new Set(saved);
  for (;;) {
    const moving = new Set(renames.map((r) => r.from));
    const refused = renames.filter((r) =>
      (savedNames.has(r.to) && !moving.has(r.to)) || renames.some((other) => other !== r && other.to === r.to));
    if (refused.length === 0) return { renames, blocked };
    blocked.push(...refused);
    renames = renames.filter((r) => !refused.includes(r));
  }
}
