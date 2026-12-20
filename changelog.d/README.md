# Changelog Fragments

Each MR that requires a changelog entry drops a small file here instead of
editing `CHANGELOG.md` directly. This eliminates merge conflicts between
concurrent branches.

## File naming

```
<issue-or-slug>.<type>.md
```

- **issue-or-slug** — GitLab issue number (e.g. `434`) or a short kebab-case
  slug when there is no issue (e.g. `fix-csv-header`)
- **type** — one of: `added`, `changed`, `fixed`, `security`

Examples:

```
434.fixed.md
337.added.md
fix-csv-header.fixed.md
```

## Contributor-tooling entries

An entry that is only about contributor tooling (`/wave`, `/batch`, `/fix-mr`,
`/mr`, kaizen, the cost ledger, Sonar, CI gate and guard scripts, harness hooks,
agent and skill files, pre-push guards) is noise for someone reading the release
notes to upgrade. Start its slug with `tooling-`:

```
tooling-3273.changed.md
```

The assembler renders every `tooling-` fragment under **### For contributors**,
after all the user-facing sections (Added, Changed, Fixed, Security), whatever its
type; the type still has to be one of the four. An unmarked fragment renders under
its type heading as before, and the section is absent when no fragment is marked.

Why a slug prefix: it needs no new type or filename suffix, so the CI
`changelog-check` pattern, `check-changelog-markup.sh` and `release.sh` (which
reads the assembled `CHANGELOG.md`) work unchanged, and a dotted suffix cannot
trip the dotted-slug parsing (`1.1.fixed.md`). When in doubt (a docs page users
read, Helm, Docker image, upgrade, API), keep the entry user-facing.

## File contents

One bullet point per file. Lead with user-visible impact, not implementation
detail. No blank lines, no heading — just the entry text:

```
JSON board export now includes movement history and activity log entries —
previously export → import round-trips silently dropped all timeline data (#434)
```

Multiple bullets in one file are fine when they belong to the same logical
change. Use one file per issue/topic, not one file per bullet.

Put placeholders and anything else in angle brackets in backticks:
`` "Card summary: `<title>`" ``, not `"Card summary: <title>"`. The text ships
verbatim as the GitLab Release body, and GitLab reads a bare `<title>` as an
HTML tag that hides the rest of the page. `changelog-check` refuses it
(`scripts/check-changelog-markup.sh`, #2991).

## What happens at release time

`scripts/assemble-changelog.sh` collects all fragments, groups them by type,
appends them to `CHANGELOG.md` under `[Unreleased]`, and deletes the fragment
files. The release script calls this automatically.

## When to skip

The CI `changelog-check` job auto-skips for branches that only touch CI config,
docs, tests, or tooling. You can also add the `~no-changelog` label to skip
manually.
