# Audit snapshots

Dated records of what a `/pre-release` or `/kaizen` run found, and what was decided about it. The run itself lives in a chat transcript that is gone once the session ends; the snapshot is what survives, so audits can be compared release over release (#1355).

This directory holds snapshots only. The two skills that produce them are `.claude/skills/pre-release/SKILL.md` and `.claude/skills/kaizen/SKILL.md`; the gate yield they read is the `## Gates` section of each merged MR.

## File names

```
YYYY-MM-DD-<kind>-<scope>.md
```

- `YYYY-MM-DD` is the day the audit ran, not the day the file merged.
- `<kind>` is `prerelease` or `kaizen`.
- `<scope>` is what was audited, in lowercase words joined by hyphens: the release (`1-3-0`), the lens of a targeted pre-release run (`security`), or the window a kaizen run read (`mrs-2026-11`).

Examples: `2026-12-20-prerelease-1-3-0.md`, `2026-12-20-prerelease-security.md`, `2026-12-27-kaizen-mrs-2026-12.md`. Two audits of the same kind and scope on one day get `-2` on the second. A snapshot is never renamed or rewritten afterward; a later correction is a dated note at the bottom.

## What a snapshot contains

1. **Header.** Kind, scope, run date, the commit or release tag audited, and the skill and model that ran it.
2. **Findings.** One row per finding: the area, severity (blocking, important, minor), a one-line description, and the file or gate it concerns. Reference code by path and symbol, not by pasting it.
3. **Triage.** For each finding, the decision made: **fix now**, **milestone issue** (with the issue number), or **accepted** (with the reason). An accepted finding names who accepted it.
4. **Issues filed.** A list of the issues and MRs the audit produced, so the snapshot links to the work instead of repeating it.
5. **Not checked.** What the audit did not look at, so a missing finding is not read as a clean bill.

A kaizen snapshot replaces the findings table with the per-gate yield (runs, findings, adoption) and names each narrowing or removal candidate with its evidence.

## What never goes in a snapshot

Confidential findings. A snapshot is a public file in a public repository. A vulnerability, a leaked secret, or anything from a confidential issue belongs in a confidential issue only. A snapshot may say how many confidential issues were filed, as a count: no issue numbers, and nothing about their content. Check the issue's `confidential` flag through the API, not its body, before you copy a finding in.

Also leave out: persona-panel scores, and simulated feedback presented as customer feedback; credentials and tokens; and findings the audit could not reproduce, unless marked as unverified.

## How a snapshot is committed

The audit's last step writes the file on a branch (`docs/audit-<kind>-<scope>`), never on `main`, and opens an MR like any other change. The MR needs no changelog fragment: this directory is docs only. The directory is unpublished (it stays on GitLab and out of the docs site), but the docs-site test requires redirects for every unpublished page: a snapshot needs the file, three redirect rules in `docs-site/public/_redirects` (`/next/audits/<name>/`, `/audits/<name>/` and `/v1.2/audits/<name>/`, each to the file on GitLab, copying the existing `audits` rules; `docs-site/scripts/test-version-slugs.mjs` fails without them), and, if wanted, a row in the table below.

## Snapshots

| Date | Kind | Scope |
|---|---|---|
| 2026-10-29 | prerelease | [1.2.0, reconstructed from issue history](2026-10-29-prerelease-1-2-0.md) |
| 2026-12-28 | prerelease | [1.3.0](2026-12-28-prerelease-1-3-0.md) |
