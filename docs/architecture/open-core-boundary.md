<a id="open-core-boundary"></a>

# What is OSS and what is Enterprise

The OSS vs enterprise classification for every feature area where the boundary has been formally decided. This is the canonical reference — when a feature appears here, the ruling supersedes any informal discussion in issue comments.

**Guiding principle:** four questions, in order.

1. **"Can a small team work together effectively without this?"** If no → OSS core.
2. **"Would a small team see this as a missing basic?"** If yes → OSS core, even though the team could get by without it.
3. **"Is it easy to duplicate?"** If yes → likely OSS core.
4. **"Would people pay for it rather than build and maintain it themselves?"** If no → OSS core.

Enterprise is what is left: features that people will not build and maintain themselves but will want to pay for, typically something an organization needs to control, prove or rely on across many teams. A convenience is never enterprise just because it is a convenience. See [Build, maintain and pay](#build-maintain-and-pay).

**Why it matters:** this page records each feature's classification and its rulings. Check the [Classification table](#classification-table) before building or documenting anything that might be Enterprise.

**Go deeper:** [Detailed rulings](#detailed-rulings) for split features, [OSS extension points](#oss-extension-points-implementation-status) for what Enterprise plugs into.

---

## Classification table

| Feature | Classification | Rationale summary | Issue |
|---|---|---|---|
| Username/password login | OSS | Authentication prerequisite | — |
| Google OAuth | OSS | Existing stack | — |
| GitHub OAuth | OSS | Existing stack | — |
| GitLab OAuth | OSS | Existing stack | — |
| OIDC authentication (generic) | OSS | Extension of existing OAuth stack; no new dependency | #349 |
| SSO / SAML | Enterprise | See OIDC vs SAML ruling below | — |
| Card-level activity (CardMovement) | OSS | Core collaborative feature — teams need their own card history | — |
| Automatic health status (lanes, board roll-up) | OSS | Owner ruling: drives adoption; group roll-up (#2049) not covered | #2245 |
| Board / group health status history | OSS | Per-entity history shown in-product to members; same class as card movement history | #2242 |
| AdminActionLog (instance admin control-plane actions) | OSS | Fixed, narrow record of a closed set of admin toggles | #1126 |
| BoardExportLog (board export history) | OSS | Fixed, narrow record of successful board exports and, since 1.3, interrupted CSV downloads | #842 |
| BoardPreviewLog (Preview as… history, 1.3+) | OSS | Fixed, narrow record of which board admin previewed the board as which member, and when | #3202 |
| Issue Board Lens (read-only GitHub/GitLab issue board) | OSS | A small team's own visibility into the external GitHub/GitLab work it tracks outside Visiban | #1062 |
| MCP server (AI agent tool/resource access) | OSS | Core team-automation surface for a small team's own AI agents | #511 |
| System-wide compliance audit log | Enterprise | Compliance tooling; card-level history in OSS is sufficient for small teams | #350→enterprise |
| Hard WIP enforcement | OSS | Core Kanban mechanism; soft-only enforcement does not work | #344 |
| Outgoing webhooks (per-board, signed, best-effort) | OSS (implemented in 1.3; off by default behind `WEBHOOKS_ENABLED`) | Minimum integration surface for a team tool | #863 |
| Webhook operations layer (guaranteed delivery, delivery log + replay, account-wide subscriptions, delivery audit) | Enterprise | Reliability and support tooling for hosted and large operators; basic webhooks work without it | enterprise #44 |
| Saved filters per user per board | OSS | Basic productivity feature for boards with many swimlanes | #343 |
| Movement history search + filter view | OSS | Teams need to query their own audit trail | #342 |
| Basic movement history export (CSV) | OSS (flat export from the History view not built yet) | Easy to duplicate. See [Build, maintain and pay](#build-maintain-and-pay) | #342 note |
| Scheduled, branded client delivery reports (CSV/PDF) | Enterprise | Ongoing client reporting that organizations pay for | #342 note |
| Per-swimlane analytics (basic) | OSS | Teams managing work per client/swimlane need row-level visibility | #341 |
| Analytics: heatmap, stalled cards, per-swimlane velocity, heatmap CSV export | OSS | Shipped. Seeing where work piles up passes the small-team test. See [Analytics (split)](#analytics-split) | #1750, #341 |
| Flow charts (cycle time, throughput and weekly run chart, cumulative flow diagram, WIP age, CFD bottleneck highlight) | OSS | Same reasoning; ruled 2026-11-02. Shipped in 1.3 (#448). See [Analytics (split)](#analytics-split) | #1750, #448 |
| Throughput forecasting, one board or one card | OSS (not built yet) | Same reasoning as the flow charts; ruled 2026-11-21. See [Analytics (split)](#analytics-split) | #1100 |
| Cross-period comparison, scheduled analytics reports, `ANALYTICS_EXTENSIONS` panels | Enterprise | Reporting and extension layer beyond what a team needs to see its own flow | #1750 |
| Forecasting across a set of boards | Enterprise | Subject is a group, workspace or board set, not a card or a board | #1100 |
| Single-swimlane focus mode | OSS | Core navigation for boards with many swimlanes | #340 |
| Read-only board share / guest link (basic) | OSS | Sharing status with external stakeholders is a basic collaboration need | #348 |
| Branded client portal / custom-domain share | Enterprise | White-label extension of base share link | #348 note |
| User offboarding flow (deactivate + transfer) | OSS | Basic team membership management | #347 |
| Invite link controls (expiry, single-use, revoke) | OSS | Basic security hygiene for any team onboarding members | #346 |
| External ref field on Card (PR/issue link) | OSS | Basic workflow data field; Phase 1 of GitHub/GitLab integration | #352 Phase 1 |
| Auto PR-to-card link from commits/PRs | OSS (not built yet) | Rescoped as a per-board *inbound* webhook from the git provider | #857 |
| URL filter state persistence (bookmarkable views) | OSS | Basic navigation feature for all users | #353 OSS portion |
| Filtered share link for external clients | Enterprise | Combines base share token with filter state; guest-link layer | #353 enterprise portion |
| Dark/light mode theme toggle | OSS | Basic accessibility; per-user preference | #355 |
| Org-enforced theme policy (white-label) | Enterprise | Org-level branding control | — |
| Transactional email notifications (SMTP) | OSS | Core async-team collaboration; teams with absent members need email delivery | #356 |
| External channel delivery (Slack, Teams) | OSS (not built yet) | A small team expects its board to reach its chat tool | enterprise #34, #770 |
| Inbound card creation via email | OSS (not built yet) | Everyday convenience. Reversed from Enterprise on 2026-12-20. See [Everyday conveniences](#everyday-conveniences-oss) | enterprise #1, #773 |
| PATs (user-tied, full-access) | OSS | Machine credentials for CI/CD | — |
| Restricting a user-tied PAT to selected boards | OSS (not built yet) | Least privilege for a credential handed to CI or an agent | #1575 |
| Service account tokens (not tied to a user) and org-level token policy | Enterprise | Strict security policy orgs; small teams work around it with PATs | enterprise #17, enterprise #73 |
| SAML 2.0 / ADFS | Enterprise | Separate library; enterprise identity buyers | enterprise #4 |
| SCIM directory sync | Enterprise | Tedious to build and keep working across identity providers; invite links cover OSS onboarding | #714 |
| OIDC just-in-time provisioning and claim mapping | OSS (configuration not built yet) | A login-time feature that is easy to duplicate. See [Build, maintain and pay](#build-maintain-and-pay) | #781 |
| Automation rules at site, group and board level, with durable runs (if/then triggers) | OSS (not built yet) | A small team sees rules it can rely on as a missing basic | #3263, #463 |
| Automation operations layer (cross-board actions, required or forbidden rules and approvals, directory-driven automation, long-term execution audit export, analytics across boards) | Enterprise | Control and proof across many teams | #3263, enterprise #69 |
| IP allowlisting | OSS (not built yet beyond `/admin/`) | A reverse proxy already does it. Reversed from Enterprise on 2026-12-21 | enterprise #7 |
| Custom RBAC roles | Enterprise | Granular permissions beyond admin/member/viewer | enterprise #6 |
| Per-swimlane SLA time limits and breach indicators | OSS (not built yet) | Easy to duplicate, and some teams need it to succeed | #461, enterprise #10 |
| SLA compliance reporting across many boards or teams | Enterprise | Ongoing reporting that organizations pay for | enterprise #10 |
| Recurring cards | OSS (not built yet) | Everyday convenience. Reversed from Enterprise on 2026-12-20. See [Everyday conveniences](#everyday-conveniences-oss) | enterprise #11 |
| Scheduled report emails | Enterprise | Automated digest delivery. Includes scheduled analytics reports (see [Analytics (split)](#analytics-split)) | enterprise #13 |
| Computed values and Summary widgets for one board (aggregates of a number field per swimlane, column or dropdown choice; #1851, #2664) | OSS | One team's totals over its own board; no cross-board rollup | #2664 |
| Custom dashboards (multi-board widgets) | Enterprise | Advanced cross-board visibility | enterprise #14 |
| Slack/Teams notifications | OSS (not built yet) | Same ruling as external channel delivery. Reversed from Enterprise on 2026-12-20. See [Everyday conveniences](#everyday-conveniences-oss) | enterprise #16, #770 |
| Board template visual editor | Enterprise | Installed-package registration (see `TEMPLATE_PROVIDERS`, #1115) is sufficient for OSS; the API only lists templates | enterprise #3 |
| Automatic archive or delete of old cards | OSS (not built yet) | Easy to duplicate. Reversed from Enterprise on 2026-12-21 | #222, enterprise #19 |
| Legal holds and proof of deletion | Enterprise | Compliance guarantees an organization will pay for rather than maintain | enterprise #19 |
| Multi-tenancy / organization management | Enterprise | Multiple groups under one billing entity | enterprise #21 |
| Usage quotas and plan limits | Enterprise | SaaS tier management | enterprise #22 |
| Logo, name and color branding | OSS (not built yet) | Easy to duplicate in a fork. Reversed from Enterprise on 2026-12-21 | enterprise #23 |
| Managed custom-domain portals | Enterprise | Hosting and certificates someone has to keep running | enterprise #23 |
| Guided multi-source migration wizard (visual import-from-external-tools UI) | Enterprise | Migration tooling for onboarding at scale | enterprise #24 |
| Form engine for card intake | OSS (not built yet) | Everyday convenience. Reversed from Enterprise on 2026-12-20. See [Everyday conveniences](#everyday-conveniences-oss) | enterprise #32 |
| Google Calendar integration | OSS (not built yet) | Everyday convenience. Reversed from Enterprise on 2026-12-20. See [Everyday conveniences](#everyday-conveniences-oss) | enterprise #2 |

**Yes, but:**

- **AdminActionLog:** the closed set of admin toggles is maintenance mode, registration mode, uploads and email config. It has no configurable retention or SIEM export. See [Audit log (split)](#audit-log-split).
- **BoardExportLog:** it records actor, role, format and row count, with no configurable retention or SIEM export. See [Audit log (split)](#audit-log-split).
- **BoardPreviewLog:** entries are deduplicated per 15 minutes. A default 90-day prune job applies, with no configurable retention, export or SIEM feed. See [Audit log (split)](#audit-log-split).
- **Issue Board Lens:** it is `GIT_LENS_ENABLED`-gated and read-only, with no write-back to the provider. See [Issue Board Lens](#issue-board-lens-oss) below.
- **MCP server:** the tools, resources, and Bearer-token auth let those agents read and act on boards. See [MCP server](#mcp-server-oss-vs-mcp-enterprise-upgrade-enterprise) below.
- **Outgoing webhooks:** delivered from the change feed with no task queue. Reversed from Enterprise on 2026-04-15.
- **Cross-period comparison, scheduled reports and extension panels:** see [Analytics (split)](#analytics-split).
- **Forecasting across a set of boards:** ruled 2026-11-21. See [Analytics (split)](#analytics-split).
- **Auto PR-to-card link:** superseded Phase 2 of the GitHub/GitLab integration once outgoing webhooks stopped being Enterprise. The auto-transition-on-merge slice still needs an enterprise-check before build.
- **External channel delivery:** reversed from Enterprise on 2026-12-20. See [Everyday conveniences](#everyday-conveniences-oss).
- **Automation rules:** reversed from Enterprise on 2026-12-20. See [Automation rules (split)](#automation-rules-split).
- **Automation operations layer:** OSS automation works without it. See [Automation rules (split)](#automation-rules-split).
- **Per-swimlane SLA:** reversed from Enterprise on 2026-12-21.
- **Guided multi-source migration wizard:** the import endpoints and formats themselves (Trello, JSON, CSV) are OSS. See [Board import (OSS) vs migration wizard (Enterprise)](#board-import-oss-vs-migration-wizard-enterprise).

---

## Detailed rulings

### Build, maintain and pay

**Decision (2026-12-21).** Enterprise is for features that people will not build and maintain themselves but will want to pay for. If a team needs a feature to be successful, it is OSS. If a feature is easy to duplicate, it is likely OSS.

**Why:** charging for something a team can copy, or already gets from its reverse proxy, adds friction and sells little.

| Area | OSS | Enterprise |
|---|---|---|
| Identity | OIDC just-in-time provisioning and claim mapping (#781) | SCIM directory sync |
| SLA | Per-swimlane time limits and breach indicators (#461) | Compliance reporting across many boards or teams |
| Network access | IP allowlisting | — |
| Retention | Automatic archive or delete | Legal holds and proof of deletion |
| Branding | Logo, name and color | Managed custom-domain portals |
| Movement export | Basic CSV | Scheduled, branded client reports |

**Yes, but:** this ruling schedules nothing.

- It re-rules only the rows above, plus their sections on this page. Other Enterprise rows have not been checked against questions 3 and 4, so run `enterprise-check` before building one.
- Org-enforced theme policy and the branded client portal are unchanged.
- SLA breach notifications and single-swimlane compliance reports (#461, enterprise #10) are not ruled yet.

---

### Everyday conveniences (OSS)

**Decision (2026-12-20).** Recurring cards, Slack and Teams messages, Google Calendar sync, creating cards by email, and intake forms are OSS. So are automation rules at every level, which have [their own ruling](#automation-rules-split). All were listed as Enterprise before.

**Why:** a small team can work without each of them, so the first question alone let them through as Enterprise. But a small team sees them as missing basics, and charging for them would be a hassle rather than a fair trade. Being a third-party integration is not by itself a reason for a feature to be Enterprise.

**Yes, but:** none of these is built, and this ruling schedules nothing. It says which edition each one belongs to when it is built. Each still goes through the normal design and security review.

**What stays Enterprise** is the layer an organization needs across many teams, such as the [webhook operations layer](#outgoing-webhooks-oss-vs-webhook-operations-enterprise), service account tokens and compliance tooling.

**Issue:** recorded with #3263. The original requests are still filed in the enterprise repo (enterprise #1, #2, #11, #16, #32, #34).

---

### Automation rules (split)

**Decision (#3263, 2026-12-20).** When automation is built, it is OSS at every level: site, group and board, including people and access rules. Durable runs are part of the OSS engine, because rules that can silently fail are not something a team can rely on.

**What is Enterprise** is the layer around it:

- Cross-board actions: something on one board changes a card on another
- Required or forbidden rules, and approval for new rules
- Directory-driven automation (SCIM or identity-provider group sync as a trigger)
- Long-term, exportable execution audit and SIEM export
- Automation analytics across boards

**What "durable" covers:** changes inside Visiban's own database. Messages to outside services are OSS with retries, so one can arrive twice. Guaranteed external delivery with replay stays Enterprise, as in the [webhook ruling](#outgoing-webhooks-oss-vs-webhook-operations-enterprise), which does not change.

**Where entry requirements end and automation begins:** [entry requirements](../features/entry-requirements.md) only allow, warn about or refuse the move in progress. A configured rule that changes a card, or a person's access, without someone requesting that change is automation. So auto-assign, auto-fill and "move on when satisfied" do not belong in entry requirements, and notifications and outgoing webhooks are not automation, because they change neither.

**Not decided here:** the exact triggers, conditions, actions and limits, which level ships in which release, and how durable runs are implemented. Run `enterprise-check` again before building, because a rule format and API shipped in OSS become a public contract.

**Issue:** #3263. The OSS engine in #463; the Enterprise layer in enterprise #69.

---

### OIDC authentication (OSS) vs SAML / SCIM (Enterprise)

**Decided — #714.** Generic OIDC via `allauth.socialaccount.providers.openid_connect` is OSS. It extends the Google/GitHub/GitLab OAuth stack already in the codebase, and `django-allauth` is already a dependency, so no new package is needed. Confirmed as the right boundary before 1.0: removing it post-1.0 would be a breaking API change.

SAML and ADFS need a separate library (e.g. `python3-saml` or `djangosaml2`) and serve organizations with centralized IdP-managed identity. SCIM 2.0 directory sync is the other enterprise identity differentiator: it automates account lifecycle at scale, which invite-link onboarding covers for small teams in OSS. Creating an account on first OIDC sign-in, subject to the registration mode, is already OSS, and configurable provisioning and claim mapping (#781) is OSS too ([Build, maintain and pay](#build-maintain-and-pay)).

| Method | Classification | Status | Library |
|---|---|---|---|
| Google OAuth | OSS | Shipped | `allauth` (already present) |
| GitHub OAuth | OSS | Shipped | `allauth` (already present) |
| GitLab OAuth | OSS | Shipped | `allauth` (already present) |
| Generic OIDC | OSS | Shipped | `allauth` (already present) |
| SAML 2.0 / ADFS | Enterprise | Planned | separate library required |
| SCIM directory sync | Enterprise | Planned | separate library required |
| OIDC just-in-time provisioning and claim mapping | OSS | Planned (#781) | `allauth` (already present) |

> **OIDC note.** The configuration plumbing (env vars, provider registration, settings guard) is implemented and unit-tested. CI validates the end-to-end login flow against Keycloak.
>
> Other providers (Okta, Authentik, Dex) have not been tested end-to-end; report findings on [issue #349](https://gitlab.com/visiban/visiban/-/issues/349). The boundary ruling is final; see [Authentication docs](../administration/authentication.md) for details.

**Issues:** #349 (OIDC implementation), #714 (boundary decision), enterprise #4 (SAML), enterprise — (SCIM)

---

### Audit log (split)

The audit log is split across OSS and enterprise by scope:

**OSS — card-level activity**

`CardMovement` and `CardActivity` record what happened to individual cards. Teams rely on this daily, and it stays in OSS.

**OSS — feature-scoped security logs**

Two further OSS tables each record a *fixed, enumerable* set of privileged actions. Each is narrow to one feature, not a general-purpose audit product:

- **`AdminActionLog`** records instance-wide admin control-plane actions:
    - Maintenance mode enabled or disabled, and the maintenance notice changed.
    - Registration mode changed, uploads enabled or disabled, and email settings changes.
    - Password events: set or disabled for another account in the Django admin, and passwords set by the `ensure_site_admin`, `changepassword` and `provision_fuzz_token` management commands (source `cli`).
    - Access: it is read-only via `GET /api/v1/admin/action-log/`, restricted to site admins (`_ADMIN_PERMISSIONS`), with no write or delete endpoint.
    - There is deliberately no retention pruner (the table grows by a handful of rows a month), and no configurable retention, arbitrary per-object diffing, or SIEM export. See the "Scope — deliberately narrow" section of the model docstring (`backend/accounts/models.py`).
    - *(1.3+)* It also records grants and revokes of site admin and all-content access (#1830).
    - *(1.3+)* It also records a maintenance window being scheduled, changed or canceled (#1128): the same maintenance toggle, set ahead of time.
    - *(1.3+)* It also records changes to the docs address for the in-app help links (#2604).
    - *(1.3+)* It also records account deactivation and reactivation, and the creation and revocation of site invite links (#1129). Board and group invite links are board and group lifecycle, not instance control plane, and are not recorded.
    - *(1.3+)* It also records a site admin revoking another user's legacy (pre-1.2, unscoped) personal access token from the Legacy tokens tab (#3045, part of the #1571 sunset). The row names the token by id and display prefix and its owner by id and username, never the token value or hash. A user revoking their own token is not recorded.
- **`BoardExportLog`** records successful board exports for a single board: actor, role held at export time, export format, row count, and timestamp.
    - Since 1.3 it also records a CSV download that is interrupted partway, with the board's card count as the row count.
    - It is read-only via `GET /api/v1/boards/{id}/export-history/`, restricted to board admins (and site admins).
    - `AdminActionLog` reuses this table's shape, lifted to instance scope (see its docstring).

Both answer "who did this privileged thing, and when?" for a bounded action, not as a general compliance audit trail. Neither takes configuration, diffs arbitrary objects, or exports anywhere, which keeps them in OSS rather than the enterprise product below.

**Enterprise — system-wide compliance audit log**

A compliance audit log records board lifecycle events (created, deleted, archived), membership changes, and admin actions **beyond the closed set `AdminActionLog` already covers in OSS**, configurable per the operator's compliance policy rather than a fixed enum. It may export to a SIEM and enforce configurable retention. It serves security and compliance buyers, not small teams.

> **Reconciling with `AdminActionLog` / `BoardExportLog` (#1248).** "Admin actions" in the paragraph above describes the enterprise product's *configurable, system-wide* scope. It is not a rule that any record of an admin action belongs in enterprise.
>
> The two OSS tables are deliberately narrow (a closed set of control-plane toggles, and board exports) with no retention configuration and no SIEM export. That narrowness keeps them in OSS. If either ever grows configurable retention, arbitrary diffing, or SIEM export, revisit this ruling; until then they are the OSS side of the split, not candidates for it.
>
> *(1.3+)* The closed set is pinned by `backend/accounts/tests/test_admin_action_log_enum_pinned_2009.py`: adding a value to `AdminActionLog.Action` fails that test until the addition has had an `enterprise-check` and is added to the pinned set.

**OSS extension points required** (before the enterprise audit log can be built; none of the signals or the setting below exist in `boards/signals.py` or settings yet):

```python
# boards/signals.py — PLANNED, not yet implemented. OSS is to fire these; enterprise subscribes
post_board_created    # sender=Board, kwargs: board, actor
post_board_deleted    # sender=Board, kwargs: board_id, name, actor
post_member_added     # sender=BoardMembership, kwargs: board, user, role, actor
post_member_removed   # sender=BoardMembership, kwargs: board, user, actor
```

A `VISIBAN_AUDIT_BACKEND` setting (defaulting to `NullAuditBackend`) is planned and not yet implemented; it must be defined in OSS settings so enterprise can register its audit recorder without modifying OSS files.

**Issue:** OSS extension points tracked in #350 (transferred to enterprise repo; OSS signal and `VISIBAN_AUDIT_BACKEND` work tracked in #367, milestone 1.7).

---

### WIP enforcement (OSS)

WIP limits (`wip_limit` on Column) and the enforcement mode, soft (advisory toast) vs hard (blocked move), are OSS. A small team cannot manage capacity with soft-only enforcement.

The board setting `enforce_wip_hard` (boolean, default `false`) toggles the mode. No enterprise extension point is needed.

**Issue:** #344. Note: enterprise repo issue #9 was closed as a duplicate; work belongs here.

---

### Automatic health status (OSS)

Calculating a board's and its lanes' health status from their open cards (overdue, stale, blocked; nightly job and **Recompute now**) is OSS by the product owner's ruling on #2245: it ships in the open-source core to drive adoption, and a small team needs it to keep a status from drifting. The ruling covers lanes and the board roll-up only. A group or dashboard roll-up (#2049) is **not** covered by it and gets its own classification.

**Issue:** #2245

---

### Health status history (OSS)

Per-entity health status history is OSS: who set or confirmed a board's or group's status, when, from what, with an optional note (the last 20 shown in the product).

- **Why:** it is the same class as card movement history, scoped to one entity and visible to that entity's members, and a team cannot judge whether a status is current without it.
- **Enterprise:** a site-wide audit log of every change across the instance stays enterprise (see the audit log ruling above).
- **Not in OSS:** history is never imported or exported, and no retention setting exists (rows are deleted with their board or group).

**Issue:** #2242

---

<a id="movement-history-view-oss-vs-export-enterprise"></a>

### Movement history: view (OSS) vs export (split)

The board-level movement history view, filterable by swimlane, column, date range, and assignee, is OSS: without it, teams cannot query their own audit trail.

A basic CSV export of movement history is OSS. The board CSV export already carries each live card's movements in its `Movement History` column; a flat CSV from the History view is not built yet.

Scheduled, branded delivery reports (CSV/PDF, formatted for client or QBR presentation) are enterprise. The OSS view exposes the `MOVEMENT_EXPORT_BACKENDS` hook list (`boards/hooks.py`) so enterprise can attach export formatters without modifying OSS view code.

**Issue:** #342

---

### Analytics (split)

**Decision (#1750, 2026-11-02).** All four flow charts are OSS, along with the CFD bottleneck highlight:

- Cycle time
- Throughput (including the weekly run chart)
- The cumulative flow diagram (CFD)
- WIP age

The analytics OSS already ships stays OSS: the dwell-time heatmap with outlier and bottleneck coloring, Current and In period modes, stalled-card detection, the per-swimlane velocity column, the 7, 30 and 90-day windows, and the admin heatmap CSV export.

Basic per-swimlane analytics are OSS too: cards in flight, average cycle time, and cards moved to Done in the last 30 days.

*Note (2026-11-14, #2261):* the Analytics tab now offers 30, 90, 180 and 365-day windows; the 7-day window is gone from the UI, though the API still accepts `days=7`. This is not an OSS/enterprise boundary change.

Enterprise keeps three things: cross-period comparison, scheduled analytics reports, and panels registered through `ANALYTICS_EXTENSIONS`.

- A trend drawn inside the selected period is not cross-period comparison and is OSS: the throughput run chart, and the per-swimlane rolling median.
- Comparing the selected period with an earlier one is Enterprise.
- *Note (2026-11-21):* forecasts whose subject is a set of boards are also Enterprise; see the forecasting ruling below.

**Why.** Seeing where work piles up passes the small-team test, and OSS already ships bottleneck detection. The earlier split would have left most of #448 disputed: "velocity trends over time" covers the throughput run chart, and enterprise #12 also claims cycle time, lead time and throughput.

**Supersedes.** This replaces the 2026-10-20 note on #1750, which ruled the CFD, velocity trends, cross-period comparison, scheduled reports and `ANALYTICS_EXTENSIONS` panels Enterprise. It also replaces the earlier table rows "Advanced analytics (velocity trends, CFD, exports)" (#341 note) and "Advanced analytics (cycle time dists, CFD)" (enterprise #12), and the earlier wording of this section, which placed velocity trends, bottleneck detection, historical period comparisons and exportable reports in Enterprise.

**Cost accepted.** Under the project's backward compatibility rules, a shipped OSS feature cannot practically move back to Enterprise. Enterprise #12 is the open tracking issue for rescoping the enterprise side to the three items above; a note was posted there on 2026-11-02.

**Forecasting: OSS for one board or one card (decided 2026-11-21, #1100).** Monte Carlo throughput forecasting is OSS because it is core Kanban flow work that sits beside the OSS charts, on the same flow service.

**OSS covers** a subject of one board or one card: "when will these N cards be done?" and "how many by date X?".

- That includes a connected-board parent card, forecast from its descendant cards on other boards. A parent card is one piece of work, so its multi-board forecast is not a group forecast.
- Only boards the caller can view are sampled. Children the caller cannot see are excluded, and the exclusion is reported, never silently dropped.
- A read-only MCP forecast tool is OSS.
- So is a "portfolio board" forecasting its own backlog, because that is still one board.

**Enterprise covers** forecasts whose *subject is a set of boards*: pooled-throughput group or subgroup forecasts, portfolio or workspace "when is everything done" rollups, cross-team aggregates, and capacity or scenario modeling.

**The test:** does the request name a group, workspace or board set rather than a card or a board? If so, it is Enterprise.

**Forecasting extension point.** The OSS forecast is to be built as a pure service function (sample series, target, window, seed) with no board coupling, and its signature is to be a stable public contract. It is not built yet.

- Enterprise registers its group endpoints through the existing `enterprise.urls` hook (`visiban/urls.py`) and calls that function with its own pooled sample.
- `ANALYTICS_EXTENSIONS` alone is not enough, because it renders inside one board's Summary tab.
- If Enterprise later needs to override sampling, add one hook list in `boards/hooks.py` with an OSS call site.
- Percentile output (p50, p85, p95), seed determinism and reuse of the existing analytics windows are part of the OSS contract, so that Enterprise results stay comparable with OSS ones.

**Supersedes.** #865 calls "predictive lead time" part of the deeper slicing that "is enterprise territory"; this ruling replaces that for single-board and card-scoped forecasting. That line predates the analytics split, and the issue's notes hold no separate ruling.

Per-assignee throughput and SLA tracking are unaffected. *Note (2026-12-21):* SLA tracking has since been split; see [Build, maintain and pay](#build-maintain-and-pay). The [flow metric definitions](../adr/0014-flow-metric-definitions.md) apply wherever the flow charts and forecasts ship.

**MCP flow-metrics tools: OSS (decided 2026-11-05, #1151).** The read-only `board_flow_metrics` and `aging_cards` MCP tools are OSS. They are thin readers over the OSS flow service and answer the same "where does work pile up?" question the OSS charts do, so a small team's own agents need them.

- *Superseded:* this replaces an earlier "not decided here" note in this section and the planned-enterprise "analytics tools" entry in the MCP section below.
- The ruling covers only these two read-only tools; forecasting and any other analytics surface are not widened by it.
- *Note (2026-11-21):* a read-only forecast MCP tool is OSS under the forecasting ruling above.
- *Note (2026-11-30):* a third read-only tool, `needs_attention`, ships in the OSS core. It returns the same payload as the OSS REST `metrics/attention` endpoint.

The OSS analytics summary exposes an `ANALYTICS_EXTENSIONS` registration point (`boards/hooks.py`) so enterprise can add panels without modifying OSS view files. The summary returns the panels in `extension_panels`, and the Summary tab renders `stats`, `table` and `series` panels below the swimlane table (see the [payload contract](../api/board-analytics.md#extension-panel-payload)).

**Authorization is OSS's job, not each panel's.** A panel declares the lowest board role that may see it with a `min_role` attribute on the callable. The summary drops every panel above the caller's role before calling any panel, so a panel that forgets a role check cannot leak to viewers.

**Behavior change for extension authors in 1.2:** a panel with no `min_role`, or an invalid one, is admin-only (fail closed). Enterprise panels registered before 1.2 must set `min_role` to stay visible to non-admin members. See [panel visibility by role](../api/board-analytics.md#panel-visibility-by-role) and [Security Invariants](../development/security-invariants.md) Rule 12.

**Issue:** #1750 (ruling), #341 (basic analytics), #448 (flow charts), #1100 (forecasting), #1151 (MCP tools). Enterprise side: enterprise #12.

---

### Board import (OSS) vs migration wizard (Enterprise)

**Decision (#1982, 2026-10-31).** Board import and export are OSS, per the guiding principle: a team must be able to bring its own data in and take it out.

- **OSS** owns the import endpoints and formats (Trello, JSON and CSV), their envelopes, and the single-source importer UIs, including the Trello import wizard.
- **Enterprise** is only the cross-source guided/bulk migration flow (enterprise #24).

This clarifies and supersedes the earlier row, "External tool import wizard = Enterprise", which read as if OSS import were out of bounds; the shipped OSS importers stay OSS.

**Import and the custom-field signals.** A bulk import writes rows with `bulk_create`, so it does not send `custom_field_value_changed` or `swimlane_custom_field_value_changed`, nor any other signal for rows written that way. An import is not a user edit.

- `Board` rows are created individually, so their `post_save` receivers do fire.
- Memberships are bulk-created too (both the Trello importer's matched members and the JSON import's `import_members`), so no `post_save` fires for them. An extension that needs them hooks the import, not the signal.
- An Enterprise audit trail built on those signals therefore will not see imported values.
- What an import does run is the value-policy hooks (`CUSTOM_FIELD_VALIDATORS` and `SWIMLANE_CUSTOM_FIELD_VALIDATORS`), so an extension's validation cannot be bypassed by importing. Those two lists are looked up by name string, so their names are pinned by `boards/tests/test_extensibility.py`.

**Issue:** #1982 (import ruling), #1897 (signal behavior). Enterprise migration flow in enterprise #24.

---

### Outgoing webhooks (OSS) vs webhook operations (Enterprise)

> **Status.** Implemented in 1.3 (#863): the `webhooks` app, `manage.py dispatch_webhooks`, and the board settings **Webhooks** tab. See [Features — Webhooks](../features/webhooks.md) and [API — Webhooks](../api/webhooks.md).

Basic outgoing webhooks are OSS: per-board subscriptions, HMAC-signed, delivered in order from the [board change feed](../api/events.md) by a scheduled command, with best-effort retry. This reverses the original Enterprise ruling: on 2026-04-15 enterprise #39 was closed in favor of an OSS implementation (#740, consolidated into #863 on 2026-09-14). Webhooks are the minimum integration surface a team tool is evaluated on, and self-hosted alternatives commonly ship them free.

The operations layer is Enterprise: guaranteed delivery on a durable queue, a delivery log with replay, account-wide subscriptions, and a delivery audit trail. They make webhooks supportable at hosted or large-operator scale. A small team works without them, and consumers needing exact delivery can poll the change feed directly.

**OSS extension points:**

- **The change feed** (#1114, shipped in 1.2) is the delivery source. It is durable, ordered, and replayable by cursor, and it covers every board event type. The Enterprise dispatcher reads it exactly as the OSS one does.
- **`BOARD_EVENT_HOOKS`** (`boards/hooks.py`) is a list-append hook called with `(board_id, event_type, event_id)` once per persisted feed row, on commit, from `persist_board_event()`, so it covers `record_board_event()` and every direct writer, bulk import included.
    - It is a nudge only ("check the feed now"): it carries no payload, and a missed call self-heals from the cursor.
    - It runs synchronously on the committing thread (no blocking I/O), gives no cross-row ordering guarantee, and a handler that raises is logged and swallowed.
    - A handler that reads events must go through `boards.services.feed.feed_queryset` and `serialize_feed_rows` with an explicit role and reader, never `BoardEvent.data` directly.
    - A handler that keeps a cursor must also bound every read that moves it by `boards.services.feed.feed_horizon`, or it can step past a lower id that commits late.
    - One exemption: `board.deleted` draws its id without the writer lock, so the horizon does not cover it, and a cursor can step past it when another event on that board (a `member.removed`, for example) commits first. No OSS reader sees it (the REST feed answers `404` after the delete; webhooks are deleted with the board and never receive it), but a handler that needs every `board.deleted` cannot rely on its cursor for it.
    - OSS registers nothing on it; the OSS dispatcher polls.

The earlier design, `post_card_created/moved/closed/updated` signals plus a `VISIBAN_WEBHOOK_BACKEND` setting, is **superseded and will not be built**. The change feed covers far more than four card events. For in-process card lifecycle reactions (such as automation), use `CARD_MUTATION_HOOKS`.

**Issue:** OSS webhooks in #863. Enterprise operations layer in enterprise #44. Slack/Teams channel apps are separate and also OSS — see [Transactional email notifications and channel integrations](#transactional-email-notifications-and-channel-integrations-oss).

---

### PATs (OSS) vs service account tokens (Enterprise)

OSS Personal Access Tokens are user-tied and limited to 10 per user. Since 1.2 they also carry [scopes](../features/personal-access-tokens.md#scopes) (`read`, `write`, `admin`, `mcp:read`, `mcp:write`), so a token can have less authority than its owner. That suffices for small teams doing CI/CD automation and for giving an AI agent least-privilege access.

Scoped tokens moved into OSS with #1110 and are no longer an enterprise differentiator. The MCP server is OSS and agent credentials are issued against OSS PATs, so least privilege for a credential a user is *told* to hand to an agent is necessary, not premium. Withholding it would have shipped an OSS feature that can only be used unsafely.

Enterprise service account tokens differ on the axis that actually separates them: they are **not tied to a real user account**. They survive offboarding, do not inherit a person's board memberships, and suit strict security environments that prohibit personal credentials in automation. Restricting a token to a set of boards is not the dividing line: user-tied PATs get a per-board allow-list in OSS (proposed in #1575), while enterprise adds tokens that belong to no person and organization-wide token policy (enterprise #73).

**Boundary documentation:** see [Personal Access Tokens](../features/personal-access-tokens.md) for OSS PAT scope. The service-account distinction must be documented in the enterprise repo before enterprise #17 is implemented.

---

<a id="transactional-email-notifications-oss-vs-channel-integrations-enterprise"></a>

### Transactional email notifications and channel integrations (OSS)

SMTP delivery of in-app notification events (card assigned, @mention, due date, card moved) is OSS: teams with members who aren't watching the board all day need email. Slack/Teams channel delivery is OSS too, and not built yet: it was Enterprise until 2026-12-20 (see [Everyday conveniences](#everyday-conveniences-oss)).

**OSS extension point:** `post_notification_created` (`boards/signals.py`), shipped in 1.2 lets any installed package, enterprise included, subscribe additional delivery backends without modifying OSS files. Every OSS notification creation path routes through `boards.services.notifications.create_notifications`, which makes the seam complete: three of the six creation sites use `bulk_create`, which sends no `post_save`, so a per-model signal would have silently skipped them. A test in `boards/tests/test_extensibility.py` fails if a new creation site bypasses the funnel.

**Issue:** OSS transactional email tracked in #356. Channel delivery in #770; the original request is enterprise #34.

---

### Data retention (split)

Manual card archiving is OSS. Automatically archiving or deleting cards older than an admin-configured threshold is OSS too, and not built yet: it was Enterprise until 2026-12-21. Legal holds and proof of deletion are enterprise compliance tooling.

**Issue:** enterprise #19.

---

### Issue Board Lens (OSS)

The [Issue Board Lens](../features/issue-board-lens.md) (a read-only kanban view of a public GitHub or GitLab repository's issues, pivoted onto columns and swimlanes) is OSS. Per the guiding principle, a small team needs visibility into the external work (issues, PRs) it tracks outside Visiban: a core day-to-day concern, not an advanced add-on. It is flag-gated (`GIT_LENS_ENABLED`, off by default) and strictly read-only, with no sync, no webhooks, and no write-back to the provider, which keeps it a bounded visibility feature rather than an integration platform.

**Issue:** #1062 (tracking issue — "Classified OSS (enterprise-check)"; base lens shipped via MR !842 and follow-ups).

---

### MCP server (OSS) vs MCP enterprise upgrade (Enterprise)

The [MCP server](../features/mcp-server.md) — exposing boards, columns, swimlanes, cards, and the movement audit trail to an MCP-compatible AI agent over Bearer-token auth — is OSS. Letting a team's own agents and automations read and act on its boards, scoped by the same PATs the team already issues for CI/CD, is as core a day-to-day workflow concern as the human UI; withholding it would mean shipping an OSS feature (scoped PATs, #1110) that can only be used safely with a client enterprise alone provides.

The feature doc's ["Upgrade path to enterprise"](../features/mcp-server.md#upgrade-path-to-enterprise) section names the planned enterprise differentiators:

- OAuth 2.1 (so a client no longer needs a long-lived Bearer token managed by hand)
- Prompt templates
- RBAC-scoped tool visibility (hiding tools a caller's role could never use, rather than returning `permission_denied` when they're called)

*Superseded 2026-11-05: "analytics tools" was listed here as an Enterprise differentiator; the read-only flow-metrics tools `board_flow_metrics` and `aging_cards` ship in OSS (see the flow-metrics ruling in the analytics section above).*

**None of the remaining items is implemented yet:** it is a planned boundary, not a shipped one. Revisit this ruling's enterprise half once any part of it lands.

**Issue:** #511 (MCP server OSS scaffold). The planned enterprise upgrade path has no enterprise issue recorded yet.

---

## OSS extension points — implementation status

| Extension point | Required by | Status |
|---|---|---|
| Analytics admission (`boards.services.analytics_admission.analytics_slot`) and the default movement budget on `flow_metrics.load_*` | Any enterprise analytics computed from `flow_metrics.load_*` (cross-period comparison, scheduled reports, set-of-boards forecasting) | ✅ Implemented in 1.3, **stable** |
| Card-detail extension sections (`boards.hooks.CARD_DETAIL_EXTENSIONS`) | Typed records an extension attaches to a card (an opportunity, a contract, an initiative's budget) | ✅ Implemented in 1.3, **experimental** |
| Parent-item naming (`Board.parent_name_singular`, `Board.parent_name_plural`) | What a parent-tier board calls its cards | ✅ Implemented in 1.3, **stable** |
| Enterprise URL extension point (`enterprise.urls.enterprise_urlpatterns`) | All enterprise URL registrations | ✅ Implemented in `visiban/urls.py` |
| Enterprise settings include (`enterprise.settings.*`) | All enterprise settings overrides | ✅ Implemented in `visiban/settings.py` |
| `extension_urlpatterns` module attribute (`visiban/urls.py`) | Pending-action gate: tells an extension's own routes from OSS routes (`visiban.middleware.oss_gated_view_names`, `accounts.E007`) | ✅ Implemented, **stable (1.0+ compatibility rules)** |
| `PENDING_ACTION_EXTRA_GATED_PREFIXES` setting (`visiban/settings.py`) | Extension packages that mount their own session-based HTML pages (for example `/sso/`) | ✅ Implemented, **stable** |
| `PENDING_ACTION_EXTRA_EXEMPT_VIEWS` setting (`visiban/settings.py`) | Extension views a user with a pending forced change must still reach (for example an SSO callback) | ✅ Implemented, **stable** |
| `TicketAuthMiddleware` (`accounts/ws_auth.py`) | WebSocket routing, including `enterprise.routing.enterprise_websocket_urlpatterns` | ✅ Implemented, **stable** |
| `accounts.E001`–`E009` and `accounts.W001`–`W004` system checks (`accounts/checks.py`) | Startup guard rails for the extension surface above | ✅ Implemented, **stable IDs** |
| Enterprise WebSocket routing extension point (`enterprise.routing.enterprise_websocket_urlpatterns`) | All enterprise WebSocket URL registrations | ✅ Implemented in `visiban/asgi.py` |
| `post_board_created/deleted/member_added/removed` signals | Enterprise audit log (enterprise #28) | Not yet implemented — tracked in #367 |
| Forecast service function (pure; sample series, target, window, seed; stable signature) | Enterprise group and workspace forecasts, which call it with their own pooled sample (#1100) | Not yet implemented — tracked in #1100 |
| `VISIBAN_AUDIT_BACKEND` setting | Enterprise audit log | Not yet implemented — tracked in #367 |
| `post_card_created/moved/closed/updated` signals (superseded) | — | Superseded, will not be built: card lifecycle is covered by `CARD_MUTATION_HOOKS` (below) and every board event by the change feed (#1114) |
| `VISIBAN_WEBHOOK_BACKEND` setting (superseded) | — | Superseded, will not be built: webhooks are OSS (#863); the Enterprise operations layer (enterprise #44) consumes the change feed and `BOARD_EVENT_HOOKS` |
| `CARD_MUTATION_HOOKS` list (`boards/hooks.py`) | Automation rules (#463, enterprise #69) and any in-process reaction to card create/update/move/delete/archive/restore | ✅ Implemented — `boards/hooks.py`, fired on commit from `boards/services/cards.py` (handler exceptions are logged and swallowed; handlers cannot veto or roll back the write); pinned by `boards/tests/test_card_mutation_hooks.py` |
| Board change feed (`GET /api/v1/boards/{id}/events/`) | OSS webhooks (#863), Enterprise webhook operations (enterprise #44), any out-of-process consumer | ✅ Implemented — #1114, contract in [`docs/api/events.md`](../api/events.md) |
| `BOARD_EVENT_HOOKS` list (`boards/hooks.py`) | Enterprise webhook operations (enterprise #44) — wake signal for a queue-backed dispatcher | ✅ Implemented, **stable for 1.x, append-only** |
| `boards.services.feed.feed_queryset` / `serialize_feed_rows` | Any reader of the change feed outside the REST view: the OSS webhook dispatcher, the Enterprise webhook operations layer | ✅ Implemented |
| `webhooks.E001`–`E002` system checks (`webhooks/checks.py`) | Startup guard rails for outbound webhooks | ✅ Implemented, **stable IDs** |
| `VISIBAN_AUTOMATION_BACKEND` setting (superseded) | — | Superseded, will not be built: automation uses `CARD_MUTATION_HOOKS` and the change feed (#3263) |
| `MOVEMENT_EXPORT_BACKENDS` list (`boards/hooks.py`) | Enterprise delivery report export | ✅ Implemented in `boards/hooks.py` |
| `ANALYTICS_EXTENSIONS` list (`boards/hooks.py`) | Enterprise analytics panels | ✅ Implemented in `boards/hooks.py` |
| `TEMPLATE_PROVIDERS` list (`boards/hooks.py`) | External board-template registration by installed packages (#1115; tracked further in #504) | ✅ Implemented — `boards/hooks.py` + `boards/template_sync.py`, synced via `post_migrate` in `BoardsConfig.ready()` |
| `CUSTOM_FIELD_VALIDATORS` list (`boards/hooks.py`) | Enterprise per-type custom field validators, **card** values (#371) | ✅ Implemented — `boards/hooks.py`, applied at the serializer boundary |
| `SWIMLANE_CUSTOM_FIELD_VALIDATORS` list (`boards/hooks.py`) | Enterprise per-type custom field validators, **swimlane row** values | ✅ Implemented in `boards/hooks.py`, applied at the serializer boundary |
| `custom_field_value_changed` signal (`boards/signals.py`) | Enterprise custom field change audit trail, **card** values | ✅ Implemented in `boards/signals.py` |
| `swimlane_custom_field_value_changed` signal (`boards/signals.py`) | Enterprise custom field change audit trail, **swimlane row** values | ✅ Implemented in `boards/signals.py` |
| `post_notification_created` signal (`boards/signals.py`) | Enterprise channel delivery (enterprise #34) | ✅ Implemented in `boards/signals.py` |
| `GROUP_MOVE_GUARDS` list (`groups/hooks.py`) | Enterprise directory sync (SCIM): refuse moving a directory-managed group | ✅ Implemented in 1.3, **stable (1.0+ rules)** |
| `GROUP_MANAGED_BY_PROVIDERS` list (`groups/hooks.py`) | Enterprise directory sync: the read-only `managed_by` label on a group | ✅ Implemented in 1.3, **stable (1.0+ rules)** |
| `group_moved` signal (`groups/signals.py`) | Enterprise directory sync and audit | ✅ Implemented in 1.3, **stable (1.0+ rules)** |
| `group_member_role_changed` signal (`groups/signals.py`) | Enterprise directory sync | ✅ Implemented in 1.3, **stable (1.0+ rules)** |
| `BaseSnapshotStorage` / `SNAPSHOT_STORAGE_BACKEND` | Enterprise S3 snapshots (enterprise #37) | Not yet implemented |
| `post_reminder_due` signal | Enterprise reminder delivery (enterprise #35) | Not yet implemented |

**Yes, but:**

- **Analytics admission:**
    - Call `with analytics_slot(user, board_id=..., endpoint=..., wait=False):` after authorizing the board and validating parameters.
    - Every `flow_metrics.load_*` call now counts its movement rows (`row_counter().count_rows(n, held=...)`): on the slot's ticket inside a slot, and outside one on a fresh counter for each read. A load makes several reads, so a call with no slot can hold about twice `settings.ANALYTICS_MAX_MOVEMENTS`.
    - Held rows count against that setting; streamed rows count against a fixed multiple of it.
    - Over budget, a load raises `AnalyticsTooLarge`. It renders as `422` `analytics_too_large` through DRF; `body()` is the MCP error shape.
    - Each counter also carries a deadline of `settings.ANALYTICS_MAX_SECONDS`. Inside a slot it is counted from admission and also bounds every query (on PostgreSQL through `statement_timeout`). Outside one, each read's fresh counter gets its own.
    - Any read that runs past the deadline raises `AnalyticsTimedOut` (renders as `503` `analytics_timeout`, no `Retry-After`), a scheduled report included.
    - Enterprise callers must expect both errors, and should take a slot so their reads share one ticket and count against `ANALYTICS_MAX_CONCURRENT` (`AnalyticsBusy`, `503`).
    - Inside a slot, a REST request whose client disconnects ends with `AnalyticsAbandoned`: let it propagate, as nobody receives the answer.
    - Pinned by `boards/tests/test_analytics_admission_2428.py` (`AbsentTicketTests`, and the `422` rendering in `AnalyticsGateViewTests`) and `boards/tests/test_analytics_request_bound.py` (the deadline, outside a slot too).
    - These codes and settings follow the 1.0+ compatibility rules.
- **Card-detail extension sections:**
    - Read-only. The shape may change until the first real extension ships, then it is stable.
    - Object protocol: `id`, `min_role` (fail closed to admin), optional `group`, and `section(card, user, role) -> dict | None`.
    - `group` is `about`, `progress` or `connected` (default `about`): the Card-tab section the record renders in. Any other value drops the section uncalled.
    - Sections are filtered by role before the call (Security Invariants Rule 12), validated against a closed field set (text, number, date, choice), isolated per extension, and served only by `GET /boards/{b}/cards/{c}/extensions/`.
    - The `group` set and its default are pinned by `boards/tests/test_card_extension_group_2905.py` (`SectionGroupPinnedTests`, which also checks the browser parser's copy).
    - The slot is OSS; the domain records and their models are not. See [Card-detail extensions](../development/card-detail-extensions.md).
- **Parent-item naming:** plain terminology, no schema. Empty means "Parent" / "Parents". Not on the public share or MCP.
- **Enterprise URL extension point:** skipped only when the `enterprise` package or `enterprise.urls` is absent. Any other import failure inside the enterprise code is re-raised at startup (see below).
- **Enterprise settings include:**
    - Skipped only when the `enterprise` package or `enterprise.settings` is absent; any other import failure is re-raised at startup (see below).
    - Constraint: the include must not replace `ACCOUNT_PASSWORD_RESET_TOKEN_GENERATOR` with anything that is not `accounts.tokens.VisibanPasswordResetTokenGenerator` or a subclass of it (subclasses are accepted).
    - System check `accounts.E001` (Error) stops startup otherwise; `SILENCED_SYSTEM_CHECKS = ["accounts.E001"]` is the explicit opt-out.
- **`extension_urlpatterns` module attribute:**
    - It is a list holding the *same pattern objects* that are appended to `urlpatterns` from `enterprise.urls.enterprise_urlpatterns`; the gate matches them by object identity.
    - An extension must keep its routes in `enterprise_urlpatterns` and must not re-wrap, copy, or rebuild them (for example a new `path()`/`re_path()` around the same view) after that list is handed to OSS, or its routes are silently treated as OSS routes.
    - Pinned by `accounts/tests/test_forced_change_session_exemptions.py`. Identity rule: [Authorization entry points](../development/authorization-entry-points.md) and the [security invariants registry](../development/security-invariants.md).
- **`PENDING_ACTION_EXTRA_GATED_PREFIXES` setting:**
    - Tuple of path prefixes, each with a leading and trailing slash, that `PendingAccountActionMiddleware` gates like `/accounts/` and `/admin/`. Default `()`.
    - Validated by `accounts.E004`. See [Authorization entry points](../development/authorization-entry-points.md).
- **`PENDING_ACTION_EXTRA_EXEMPT_VIEWS` setting:**
    - Tuple of exact resolved view names; each must meet the admission rule in [Authorization entry points](../development/authorization-entry-points.md). Default `()`.
    - Validated by `accounts.E006`; a name that resolves to an OSS-gated view is rejected by `accounts.E007` and ignored at runtime.
- **`TicketAuthMiddleware`:**
    - Authenticates a WebSocket upgrade from a `?ticket=` parameter.
    - Must be nested *inside* `AuthMiddlewareStack` (`AuthMiddlewareStack(TicketAuthMiddleware(URLRouter(...)))`); see its docstring for why, and [WebSockets](../api/websockets.md) for the handshake.
- **`accounts` system checks:** IDs are never reused or renumbered, so `SILENCED_SYSTEM_CHECKS` entries keep working. The IDs are:
    - `E001`: reset-token generator lost the address binding.
    - `E002`: allauth by-code password reset enabled.
    - `W001`: session engine cannot support WebSocket credential revocation.
    - `E003`: `FRONTEND_URL` under a gated path.
    - `E004`: malformed `PENDING_ACTION_EXTRA_GATED_PREFIXES` entry.
    - `E005`: pending-action middleware missing from `MIDDLEWARE` or placed before `AuthenticationMiddleware`.
    - `E006`: malformed `PENDING_ACTION_EXTRA_EXEMPT_VIEWS` entry.
    - `E007`: exempt view that is OSS-gated.
    - `E008`: `changepassword` command no longer provided by `operator_commands`.
    - `E009`: the same for `createsuperuser` ([security invariants](../development/security-invariants.md) Rule 3).
    - `W002`: wildcard `ALLOWED_HOSTS` with no public origin listed in `CORS_ALLOWED_ORIGINS` / `CSRF_TRUSTED_ORIGINS` and no exact public host in `ALLOWED_HOSTS`.
    - `W003`: a certificate in the extra CA file has expired or isn't a CA certificate.
    - `W004`: allauth login by code enabled (unsupported).
- **Enterprise WebSocket routing extension point:**
    - Mirrors the HTTP URL extension point above. Skipped when the `enterprise` package or `enterprise.routing` is absent; any other import failure is re-raised at startup (see below).
    - Consumers registered here must refuse a handshake with `accounts.ws_auth.refuse_handshake(consumer, code)` (accept, then close at once with a 4000-4999 code), as the OSS consumers do: a close before accept reaches the client as HTTP 403 under Daphne, so its code is lost.
    - **Stable:** `refuse_handshake`'s signature and behavior are part of this extension point. See [Authorization entry points](../development/authorization-entry-points.md).
- **`BOARD_EVENT_HOOKS` list:**
    - Signature `(board_id: int, event_type: str, event_id: int) -> None`.
    - Fired once per persisted change-feed row from `boards.broadcast.persist_board_event` via `transaction.on_commit(..., robust=True)`, never on rollback.
    - Handler exceptions are logged (name, ids, exception class) and swallowed. It is synchronous, so no blocking I/O, and gives no ordering guarantee across rows.
    - Readers use `boards.services.feed.feed_queryset` / `serialize_feed_rows`, never raw `BoardEvent.data`.
    - OSS registers nothing. Pinned by `boards/tests/test_board_event_hooks.py`.
- **`feed_queryset` / `serialize_feed_rows`:** the change feed's two redaction layers (row exclusions, then per-reader field stripping) as one call each, shared with `GET /boards/{id}/events/`. Pass the reader's role and id; an external receiver reads as `role="viewer", reader_id=None`.
- **`webhooks` system checks:** `E001` is `WEBHOOKS_ENABLED` with `DEMO_MODE`; `E002` is an unusable `WEBHOOK_ALLOWED_PRIVATE_TARGETS` entry (a `/0`, a public range, or a never-admitted address).
- **`MOVEMENT_EXPORT_BACKENDS` list:**
    - Called from `GET /boards/{id}/movements/?export=<format>`: first registered backend only, after the export throttle and `export_min_role` gate, audited in `BoardExportLog`.
    - Every row carries `imported_from_username`: `NULL` = recorded on this board; a string (`""` if the source named nobody) = imported, `moved_by` is the importer, show it as "imported, originally \<name\>".
    - By default the queryset holds movements of live cards only (`card` is never `None`).
    - Since 1.3 a backend that sets `accepts_deleted_cards = True` on the callable also receives the retained history of hard-deleted cards, with `card=None` and the identity in `card_uid` / `card_title`; a backend without the attribute is unaffected.
- **`ANALYTICS_EXTENSIONS` list:**
    - Consumed by `boards/views/analytics.py` into the summary's `extension_panels`, rendered by the Summary tab (`SummaryView` / `ExtensionPanels`). Payload contract (additive-only): [`docs/api/board-analytics.md`](../api/board-analytics.md#extension-panel-payload).
    - Each callable declares `min_role` (`viewer` / `collaborator` / `member` / `admin` / `site_admin`). OSS filters on the caller's board role through `boards.permissions.analytics_extensions_for_role` before calling any panel.
    - An unset or invalid `min_role` means `admin` (fail closed, changed in 1.2).
    - The callable signature `(board, request) -> dict` is unchanged.
- **`SWIMLANE_CUSTOM_FIELD_VALIDATORS` list:** a separate list from the card one, not a widening of it: a validator registered against the card signature may read card-only attributes, so feeding it a swimlane definition could raise. A validator that is generic across both levels registers in both lists.
- **`custom_field_value_changed` signal:** sent from `boards/services/custom_fields.py`, once per changed value. Since 1.3 a dimension choice rename that updates its cards also sends it, once per card, archived cards included, all in one transaction. Not sent by bulk import; see [Board import](#board-import-oss-vs-migration-wizard-enterprise).
- **`swimlane_custom_field_value_changed` signal:**
    - Sent from `boards/services/custom_fields.py`. Not sent by bulk import; see [Board import](#board-import-oss-vs-migration-wizard-enterprise).
    - Separate from the card signal for the same reason as the validator list above: reusing it would mean sending `card=None` to receivers that guarantee a card.
- **`post_notification_created` signal:**
    - Sent from `boards/services/notifications.py`.
    - **Opposite dispatch convention to the two custom-field signals above:** sent *after* the enclosing transaction commits (via `transaction.on_commit`) and with `send_robust`, so a receiver that raises is logged and dropped and cannot roll back the notification it is reporting or fail the request.
    - When no transaction is open (both notification management commands, and the description-mention path), `on_commit` runs the callback immediately and synchronously, so a receiver doing network I/O owns its own timeout.
    - Kwargs: `notification`, `recipient`, `actor`, `context` (a per-`action_type` dict carrying detail that is not reachable from the row, such as the comment body or the from/to column names).
    - *Since 1.3* every context that carries `comment_body` also carries `comment_body_format` (`"plain"` or `"markdown"`). A `"markdown"` body may hold `![alt](attachment:<id>)` image references, which are card attachment ids and never file URLs. Pinned by `boards/tests/test_comment_body_format.py` (`SignalContextTests`).
- **`GROUP_MOVE_GUARDS` list:**
    - Signature `(group, new_parent, actor) -> None | str`.
    - Called by `groups.moves.reparent_group`, the only writer of `Group.parent` (pinned by `groups/tests/test_group_parent_writer_scan_3036.py`), after the moved group and the destination's ancestor chain are locked and the move rules are re-checked, before the write; on every real move, a move to top level (`new_parent=None`) included.
    - `group` is the locked, reloaded row (`group.parent` is the current parent); `actor` is a `User` or `groups.moves.SYSTEM`, never `None`.
    - **Fail closed:** only `None` allows. A non-empty string of at most 200 characters refuses with that reason (REST: `403 {"detail": <reason>, "code": "group_move_refused"}`, shown to the actor as plain text, so it must not name anything the actor cannot see).
    - Any other value or any exception refuses with a fixed generic reason, and an exception is logged with the guard's qualified name, the group id and the exception class only.
    - Guards must not write (the parent is written by primary key, so mutating the arguments saves nothing) and must not do network IO: the chain rows stay locked while they run.
    - Pinned by `groups/tests/test_group_move_guards_3036.py`.
- **`GROUP_MANAGED_BY_PROVIDERS` list:**
    - Signature `(group_ids: Sequence[int]) -> Mapping[int, str]`; OSS stores nothing (no column).
    - A group list calls each provider once with every visible group's id, a single group with one id; navigation-only groups are never passed and render `null`.
    - The first provider with a label wins. A label is stripped and must be a non-empty string of at most 64 characters, else it is dropped and logged.
    - A provider that raises is logged and skipped, so the field is `null`: it is display-only, and enforcement belongs in `GROUP_MOVE_GUARDS`.
    - With no provider registered: no call, no query, always `null`.
    - Pinned by `groups/tests/test_group_managed_by_3036.py`.
- **`group_moved` signal:**
    - Kwargs may be added, never removed or renamed.
    - Sent by `groups.moves.reparent_group` after commit (`transaction.on_commit(..., robust=True)` then `send_robust`); a rollback, a refused move or an unchanged parent sends nothing.
    - Kwargs (plain values): `group_id`, `old_parent_id`, `new_parent_id` (`None` = top level), `actor_id` (`None` for a system move), `source` (`"api"` a person, through REST or the Django admin; `"system"`; `"extension"`), `history_entry_id` (the move's group History row) and `undo_of_entry_id` (the History row an undo reversed; `None` otherwise).
    - An undo is its own move and sends its own `group_moved`.
    - A failing receiver is logged (receiver name, group id, exception class; no payload) and dropped.
    - Receivers re-read state, defer their own IO (they run on the request thread), ignore their own `source` and must not log personal data.
    - Pinned by `groups/tests/test_group_signals_3036.py`.
- **`group_member_role_changed` signal:**
    - Same dispatch convention as `group_moved`.
    - Sent by `groups.services.set_member_role`, the only writer of an existing membership's role (pinned by the writer scan above), when the role actually changes: today `PATCH /groups/{id}/members/{user_id}/` and an ownership transfer that promotes the new owner (Django admin transfer only; the REST transfer requires an existing admin).
    - **Not sent** when a member is added or removed (invite redemption, join, add, remove).
    - Kwargs: `group_id`, `user_id`, `old_role`, `new_role`, `actor_id`, `source`, `history_entry_id` (the change's group History row).

### A broken enterprise install fails startup (#1753)

The three import sites above (`visiban/settings.py`, `visiban/urls.py`, `visiban/asgi.py`) catch only `ModuleNotFoundError`, and only when `visiban.enterprise_imports.enterprise_module_missing` says the missing module is the `enterprise` package itself or the module that site imports (`enterprise.settings`, `enterprise.urls`, `enterprise.routing`). An OSS-only install starts as before.

*Changed in 1.3:* the process now stops at startup with the error, rather than starting without its settings or routes, when an enterprise package:

- is missing its own dependency,
- imports a missing `enterprise.*` submodule of its own, or
- raises `ImportError: cannot import name ...`.

### Overriding `REST_FRAMEWORK` from the enterprise settings include

`visiban/settings.py` ends with `from enterprise.settings import *`, so assigning a new `REST_FRAMEWORK` dict **replaces** the OSS one rather than merging into it. An enterprise override must start from a copy of the OSS dict (or update individual keys in place) and keep every key OSS relies on, including those added in 1.2:

- `DEFAULT_FILTER_BACKENDS` must keep `visiban.filters.CodedDjangoFilterBackend` (#1832). It answers a malformed query parameter with `{detail, code: "invalid_query_param"}`. Falling back to the stock `DjangoFilterBackend` changes that 400 body, which is part of the API contract.
- `DEFAULT_THROTTLE_RATES` must keep every scope OSS defines (`user_search`, `card_query`, `board_import`, `invite_email_*`, `password_change`, and the rest). A view that names a scope missing from this dict fails with `ImproperlyConfigured` on its first throttled request. Add enterprise scopes by updating the dict, not by replacing it.
- `DEFAULT_THROTTLE_CLASSES` must stay in place. Dropping it removes the global anon/user limits from every view that does not name its own throttle classes (scoped throttles are attached per view).
- `NUM_PROXIES` keys every per-IP throttle and `visiban.utils.get_client_ip`. Dropping it falls back to DRF's default (`None`): DRF then keys throttles on the whole client-controlled `X-Forwarded-For` string, so a client can pick a fresh bucket per request and bypass per-IP throttles, and `get_client_ip` falls back to `REMOTE_ADDR`, so every client shares the proxy's address for the admin allowlist, allauth rate limits and the MCP pre-auth throttle.
- `DEFAULT_AUTHENTICATION_CLASSES` must keep `accounts.authentication.PATAuthentication` first, because it makes DRF answer authentication failures with 401 instead of 403.
    - `DEFAULT_PERMISSION_CLASSES` must keep `rest_framework.permissions.IsAuthenticated`, `MustNotHavePendingPasswordChange`, `MustNotHavePendingUsernameChange` and `accounts.permissions.TokenHasScope`.
    - `IsAuthenticated` matters most: both forced-change gates return `True` for anonymous requests, so it is the only thing blocking anonymous access on views that use the default permissions (for example `PendingEmailView`, `ConnectedAccountsView` and `ConnectedAccountDetailView`).
    - Dropping any of them silently removes the forced-change gate or personal access token scopes ([Security Invariants](../development/security-invariants.md)).
    - An extension authenticator that returns `(user, None)` is no longer treated as a session: setting a first password, changing the email address or username, and disconnecting a sign-in provider answer `403` for it, and so does minting a WebSocket ticket.
    - An extension authenticator must not subclass `SessionAuthentication` unless it really authenticates from the cookie session.
- `DEFAULT_PARSER_CLASSES` must keep `visiban.parsers.StrictJSONParser` (a lone UTF-16 surrogate in a JSON body is a `400`, not a PostgreSQL encoding `500`), `visiban.parsers.LimitedFormParser` and `visiban.parsers.LimitedMultiPartParser`, in that order.
    - The two form parsers answer a form body over Django's upload limits with the documented JSON `400`: `DATA_UPLOAD_MAX_NUMBER_FILES` and `DATA_UPLOAD_MAX_NUMBER_FIELDS` for a multipart or urlencoded body, and `DATA_UPLOAD_MAX_MEMORY_SIZE` for a multipart body only (the same limits hit outside a parser are covered by `EXCEPTION_HANDLER`, below).
    - Dropping the key falls back to DRF's stock parsers, which let Django answer those bodies with an undocumented HTML `400`, and lets a lone UTF-16 surrogate in a JSON body reach PostgreSQL as an unhandled `500`.
    - The same holds for an enterprise view or `@action` that pins `parser_classes`: it must use the `visiban.parsers` classes, not DRF's `JSONParser`, `FormParser` or `MultiPartParser`.
- `DEFAULT_PAGINATION_CLASS` (`visiban.pagination.OffsetCountPagination`; the default page size of 50 is hardcoded there, `PAGE_SIZE` is not read), `DEFAULT_VERSIONING_CLASS`, `DEFAULT_VERSION`, `ALLOWED_VERSIONS` and `DEFAULT_SCHEMA_CLASS` are part of the public API contract.

- `MIDDLEWARE` must keep `visiban.middleware.RequestCharsetMiddleware`, after `CorsMiddleware` and before anything reads `request.GET` or `request.POST`.
    - It answers a request whose `Content-Type` declares a denied charset (`utf-7`, `unicode-escape`, `raw-unicode-escape`, `punycode`, `idna`, `undefined`, or a non-text codec such as `hex`) with a JSON `400`; every other charset passes.
    - Dropping it (an enterprise settings include can replace `MIDDLEWARE` wholesale) lets `charset=utf-7` turn plain ASCII in a multipart field or file name (and, under WSGI, the query string) into a lone UTF-16 surrogate, which PostgreSQL rejects as an unhandled `500`.
    - There is no system check for it (unlike `accounts.E005`), so this bullet is the only guard.

- `MIDDLEWARE` must keep `visiban.middleware.SessionOutageMiddleware` immediately after `django.contrib.sessions.middleware.SessionMiddleware`, which keeps its own dotted path.
    - With `SESSION_ENGINE` set to `django.contrib.sessions.backends.cache` (or a subclass), it makes a cache outage answer the documented `503` with `code: "session_unavailable"` on requests that authenticate with or read the session, and keep the session cookie; for every other engine it does nothing.
    - Dropping it brings back the pre-1.3 behavior: a cache outage reads as no session, REST answers `401`, the web app signs the user out and the session cookie is deleted.
    - There is no system check for it, so this bullet is the only guard.

- `EXCEPTION_HANDLER` must stay `visiban.exceptions.api_exception_handler` (#2073), or an override must chain to it. It answers the upload-limit errors Django raises outside a parser (a query string over `DATA_UPLOAD_MAX_NUMBER_FIELDS`, a `request.body` read over `DATA_UPLOAD_MAX_MEMORY_SIZE`) with the documented JSON `400`; dropping it returns those to an HTML `400` on every view, enterprise ones included.

```python
# enterprise/settings/...
from visiban.settings import REST_FRAMEWORK  # noqa: F401

REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]["my_enterprise_scope"] = "60/min"
```

!!! note "Verification scope (#1876)"
    The check that no enterprise `ANALYTICS_EXTENSIONS` panel lacks `min_role` covered only the `main` branch of `visiban/visiban-enterprise`, which held no panel registrations at the time. It says nothing about private forks or out-of-tree add-ons.
