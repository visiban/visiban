# ADR 0012: CI pipeline design

| | |
|---|---|
| **Status** | Accepted |
| **Date** | 2026-04-11 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

The CI pipeline is a gate, not a suggestion: every failing job blocks the merge, with no override path. Key decisions:

**90% backend coverage floor.** The pipeline fails below 90%. The number is high enough to catch regressions without requiring coverage of trivially untestable code (migrations, admin registrations), and the coverage job enforces it, not convention.

**Ruff and ESLint.** Style and correctness are enforced before review, so reviewers spend time on logic, not whitespace or import order. Both tools run on every commit without adding meaningful pipeline time.

**License check.** The project is Apache 2.0, so GPL, AGPL, SSPL and BUSL dependencies are blocked (LGPL and MPL are allowed): such a dependency creates a compatibility problem only removal resolves. An empty or unknown license is blocked too. The check is a blocklist, not an allowlist: another license string it does not recognize, such as `Commercial`, passes. The job catches it when introduced, not at legal review.

**SAST (Semgrep, Bandit, SonarQube).** Static analysis runs on every MR. Bandit covers Python-specific security patterns (hardcoded secrets, `shell=True`, unsafe deserialization). Semgrep adds cross-language rules, including custom rules for Visiban-specific patterns. SonarQube keeps the persistent quality history.

**Migration safety job.** The job catches the three most common sources of production migration incidents before they ship: missing migrations (a model change with no migration file), destructive column operations (DROP COLUMN in a migration), and NOT NULL columns added without a default (which blocks zero-downtime deploys).

**Claude Code reviewer stage.** A dedicated CI stage runs the Claude Code reviewer on every MR. It catches patterns static analysis misses: incorrect permission checks, missing `transaction.on_commit()` wrappers on broadcast calls, serializer fields that expose more than the endpoint should.

## Dated notes

> **Note (2026-12-22, #3405):** parts of the record above don't describe the pipeline. Some jobs set `allow_failure` and warn instead of blocking; [Which security jobs block a merge](../development/ci-pipeline.md#which-security-jobs-block-a-merge) lists the security ones. SonarCloud runs on a nightly schedule only and never blocks, not on every MR. There is no Claude Code reviewer stage in `.gitlab-ci.yml`.
