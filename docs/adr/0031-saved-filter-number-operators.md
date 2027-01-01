# ADR 0031: Saved-filter number operators require an empty legacy equals

<a id="saved-filter-number-operators-require-an-empty-legacy-equals"></a>

| | |
|---|---|
| **Status** | Accepted 2026-12-16 (owner sign-off, #3051); implemented as recommended (enforce the rule, option a) on 2026-12-12. The owner's ruling is recorded as a dated note under this record, never as a silent rewrite. |
| **Date** | 2026-12-16 |
| **Issues** | #3051 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**The question:** #1847 made the saved-filter API refuse a date, text or list entry whose new `op` comes with a non-empty legacy key (`equals`, `query`, `values`). The number operators of #2357 came first and only asked clients to write `equals: ""`. Can the API enforce that for number entries now, under the 1.x saved-filter contract?

**Facts checked:**

- **Before this change**, `POST /api/v1/boards/{id}/saved-filters/` accepted and stored `{kind: "number", op: "between", min: "1", max: "5", equals: "3"}`.
- **A release from before #2357 (1.2.x)** reads only `equals` and applies it as an exact match, so it would show that entry as "= 3", the wrong cards. This is the harm #1847 guards against for the other kinds.
- **#2357 shipped only in pre-release tags** `v1.3.0-alpha.1` and `v1.3.0-alpha.2`, not in a beta or GA. No 1.2.x client could have saved a number `op`. #1847's guard is in no tag yet.
- **Validation runs on write only.** The list endpoint returns stored rows as they are, so a row an alpha stored against the rule still lists. The Filter panel writes `equals: ""` for every operator but `eq` (`frontend/src/utils/numberFilter.ts`), so it never hits the new `400`.

**Decision:** enforce the rule. `_validate_number_operator` returns a `400` for a non-empty `equals` with `between`, `empty` or `not_empty`, like the other kinds. An explicit or absent `eq` keeps its `equals`.

**Why:** the number operators are new in 1.3 and have reached only alpha tags, so tightening them now breaks no 1.x GA client. A mismatched pair is provably wrong in an older release. Enforcing also gives every custom-field kind the same rule.

**Yes, but:** a script written against a 1.3 alpha that sends a filled `equals` with a number `op` now gets a `400` and must send `""`. No upgrade-guide row was added: the guide is for 1.2.x installs, which had no number operators. The changelog fragment `changelog.d/3051.changed.md` covers alpha testers. The rule is in [Saved Filters](../api/board-saved-filters.md#saved-filters).

**If the owner prefers option (b), documenting the gap as accepted:** revert the check in `_validate_number_operator` and its tests, and restore the "not checked this way" note in `docs/api/board-saved-filters.md`.

**2026-12-16:** owner accepted the recommended option (a, enforce the rule); #3051 closed.
