# Visiban personas

The single source of truth for the persona panels run by `/voc`, `/voc-audit`,
`/sunset-check` and `/dotplanning`. Root `CLAUDE.md` and the skills point here and carry no
persona copies of their own.

## What these personas are, and are not

- **Modeled composites, not research.** Nobody was interviewed. A model reasons from these
  descriptions. They are a pre-launch proxy and never a substitute for a real report.
- **Real signal always supersedes modeled signal.** If a real user report covers the
  question, it decides.
- **Agreement between two modeled panels is not corroboration.** Only a real user report
  corroborates a modeled finding.
- **`voc-audit`-labeled issues were generated from personas and are circular.** Never count
  them as user evidence, and never use them in calibration.

## Grounding tiers and evidence grades

| Tier | Meaning |
|---|---|
| T0 | Modeled. Reasoned from the product and domain knowledge; no real report. |
| T1 | A report from a user in the persona's own role, cited here. |
| T2 | A named real user, or measured behavior, confirms the persona's top-3 criteria. Cited. |

A tier is raised only by citing the evidence here, in this file. Evidence grades: **A**
primary, dated, several independent voices; **B** a single primary source or review-site
summaries; **C** vendor or listicle marketing; **inferred** from the product's own design
(circular: flag it, and do not treat it as evidence about users).

Evidence from a competitor's users grades a criterion (see the evidence grades) but does not raise the tier; that is why the IT / Security Admin stays T0 despite grade-A evidence.

Current state: every persona is T0 except the Overlay Specialist (T1).

## Product framing and scope ruling

Visiban is a **workflow-management system whose Kanban view represents known gates**:
entities (deals, onboardings, orders, requests, cases) move through stages with entry
requirements, and the audit trail records what happened and why. "Gate" is shorthand for an entry requirement or gated stage and is never used in UI copy (`frontend/ui-conventions/board-grid.md` records that 'Gate' is internal).

**Standing scope ruling:** no Gantt, no sprints, no resource capacity planning, no
exec/portfolio dashboards. Open-core test: "can a small team work together without it?" If
no, it belongs in OSS; so does anything easy to duplicate (likely) or that nobody would pay for instead of building
(see [open-core boundary](../docs/architecture/open-core-boundary.md)).

## Core personas

Handles (the `Handle:` field on each persona) are role names. They/them throughout.

### 1. Operations / Pipeline Manager
- **Handle:** `ops-manager`
Owns a queue of entities moving through known gates. The lead core persona.
- **Top criteria:** see where each entity is stuck and why; change gate rules safely; report health without assembling it by hand.
- **Hard NOs:** forced sprint, capacity or Gantt concepts; a rule change that silently breaks in-flight entities; re-keying data from another system.
- **Filter:** "Where is each entity stuck, and who owns the next move?"
- **Surfaces:** [entry requirements](../docs/features/entry-requirements.md), [column policies](../docs/features/column-policies.md), [health status](../docs/features/health-status.md), [blocked cards](../docs/features/blocked-cards.md), [analytics](../docs/features/analytics.md), [board](../docs/features/board.md).
- **Known gaps:** #2980 (requirement override report).
- **Grounding:** T0. Inferred from the product's design.

### 2. Process and Compliance Owner
- **Handle:** `compliance-owner`
Defines the gates and the evidence they produce.
- **Top criteria:** configure gates and overrides without code; preview what a rule change does to in-flight work; an exportable trail with the reason for every override.
- **Hard NOs:** silent breakage of in-flight work; an override with no recorded reason; history that omits changes.
- **Filter:** "If I change this rule, what happens to work already in flight, and can I prove who cleared what?"
- **Surfaces:** [entry requirements](../docs/features/entry-requirements.md), [field enforcement](../docs/architecture/field-enforcement.md), [card history](../docs/features/card-history.md), [swimlane fields](../docs/features/swimlane-fields.md), [dimension fields](../docs/features/dimension-fields.md), [sub-columns](../docs/features/sub-columns.md).
- **Known gaps:** #2980 (no override report or export). Custom-field and attachment changes now write history (#1921, #2890); #1909 stays open only for any field kinds still unaudited.
- **Grounding:** T0. Inferred; compliance-guidance themes are B/C at most.

### 3. IT / Security Admin (buyer and operator)
- **Handle:** `it-admin`
Evaluates, installs, upgrades and offboards. Often one human doing both jobs.
- **Top criteria:** free generic OIDC (OSS today); roughly 30-minute install; safe upgrades and rollback; visible backup status; sizing guidance; nothing phones home; bulk membership and offboarding.
- **Boundary note:** SAML and SCIM are Enterprise by design. A panel records them as a known tension, not a hard-NO violation. The [open-core boundary](../docs/architecture/open-core-boundary.md) governs; this file does not decide it.
- **Hard NOs:** generic OIDC moved behind a paywall; license rug-pulls; irreversible migrations; per-user manual work at scale.
- **Filter:** "When this breaks at 2am, can I recover it from the docs, and will it pass security review?"
- **Surfaces:** [authentication](../docs/administration/authentication.md), [admin panel](../docs/administration/admin-panel.md), [backup and restore](../docs/administration/backup-and-restore.md), [upgrade](../docs/administration/upgrade.md), [sizing](../docs/administration/sizing.md).
- **Known gaps:** #3243 (backup status visibility). There are no usage or adoption analytics beyond the sign-in counts and Inactive filter in the [admin panel](../docs/administration/admin-panel.md).
- **Grounding:** T0 persona, but **grade A evidence on the SSO concern**: Planka announced a move of OIDC/SSO to its paid tier (2026-08-07), with a large reaction ([plankanban/planka#1754](https://github.com/plankanban/planka/issues/1754)). Grade A for that thread only. One open request to move OIDC back to Plane's OSS edition corroborates it ([makeplane/plane#8047](https://github.com/makeplane/plane/issues/8047)); grade B. The other criteria are inferred.

### 4. Overlay Specialist
- **Handle:** `overlay`
One specialist serving many accounts, working beside a locked-down CRM system of record and a separate forecasting/commit tool, neither of which they can reach by API.
- **Top criteria:** a cross-board "my work across accounts" view; the real evolution of an engagement, not only when the system of record records a change; no double entry.
- **Hard NOs:** re-keying data a CRM already holds; anything requiring API access or an admin install; hiding the lag between what happened and what was recorded.
- **Filter:** "Does this show what really happened, without me typing it twice?"
- **Card model:** the card is the overlay's **engagement** on an opportunity, not the opportunity. The CRM stays the system of record.
- **Surfaces:** [card history](../docs/features/card-history.md), [blocked cards](../docs/features/blocked-cards.md), [filtering](../docs/features/filtering.md), [saved filters](../docs/features/saved-filters.md), [export and import](../docs/features/export-import.md).
- **Known gaps:** #191 (cross-board search).
- **Grounding:** **T1.** A first-hand report from a practitioner in this role (2026-12-20), held by the maintainers; not yet corroborated by a second user. A single first-hand report carries the bias of any single source. T2 needs a second overlay user and confirmed top-3 criteria.

### 5. Practitioner
- **Handle:** `practitioner`
Works items through gates and sometimes overrides them. Lives in the board.
- **Top criteria:** speed and keyboard flow; complete history; no interruptions.
- **Hard NOs:** a gate that blocks with no reason shown or no override path; history that hides changes.
- **Filter:** "Does this interrupt my flow or hide something?"
- **Surfaces:** [keyboard shortcuts](../docs/features/keyboard-shortcuts.md), [card history](../docs/features/card-history.md), [cards](../docs/features/cards.md), [board](../docs/features/board.md), [filtering](../docs/features/filtering.md).
- **Known gaps:** no undo (#681), no cross-board card search (#191, #224). Custom-field and attachment history is written since #1921 and #2890.
- **Grounding:** T0. Keyboard and history needs have no external evidence.

### 6. Occasional Participant
- **Handle:** `participant`
Touches an item at one gate a few times a week. Often on a phone.
- **Top criteria:** no training; read track, dimension and gate chips unassisted; mobile use; see what changed since the last visit.
- **Hard NOs:** vocabulary to learn first; a feature that assumes daily familiarity.
- **Filter:** "Can I do my one thing without help?"
- **Surfaces:** [onboarding tour](../docs/getting-started/onboarding-tour.md), track chips ([sub-columns](../docs/features/sub-columns.md)), dimension chips ([dimension fields](../docs/features/dimension-fields.md)), [board](../docs/features/board.md), [cards](../docs/features/cards.md), [notifications](../docs/features/notifications.md).
- **Known gaps:** #2976 (gate chips unassisted), #3272 (what changed since last visit).
- **Grounding:** T0. Ease-of-use praise in review summaries is B at best.

### 7. Approver
- **Handle:** `approver`
Clears a gate with a recorded reason. Many people, each occasional.
- **Top criteria:** a queue of what waits on me; a one-click decision with a reason; notifications that do not spam.
- **Hard NOs:** an invisible bottleneck; a full seat cost just to approve; a decision that is not recorded.
- **Filter:** "Can I clear this fast and leave a record?"
- **Surfaces:** [entry requirements](../docs/features/entry-requirements.md), [blocked cards](../docs/features/blocked-cards.md), [notifications](../docs/features/notifications.md).
- **Known gaps:** #2981 (a per-viewer "Waiting on you" line on the card). No approval queue exists today.
- **Grounding:** T0. Inferred; auditor guidance only (B/C).

### 8. Requester
- **Handle:** `requester`
Submits work by form or email without an account, and wants to see status. Includes clients and employees.
- **Top criteria:** submit without learning the tool; see status.
- **Hard NOs:** account friction; no status visibility.
- **Filter:** "Did my request land, and where is it?"
- **Surfaces:** [cards](../docs/features/cards.md), [card links](../docs/features/card-links.md), [personal access tokens](../docs/features/personal-access-tokens.md) and the [MCP server](../docs/features/mcp-server.md) (for tools that file on a requester's behalf through the REST API; webhooks are outbound only).
- **Known gaps:** #3295 (intake forms), #3294 (email-to-card). Intake is not shipped; the [open-core boundary](../docs/architecture/open-core-boundary.md) still lists the form engine as Enterprise-borderline (line 80); the reclassification is tracked in #3263 and !2529.
- **Grounding:** T0. B-grade review themes on portal models.

## Context-specific personas

Panel these only when a feature touches them.

### Client Services / Agency Lead
- **Handle:** `agency-lead`
Runs many client accounts with repeatable onboarding and retainers.
- **Criteria:** strict per-client separation; reusable onboarding templates (#3240, #2978); recurring cards for retainers (#3291); client-facing status without a seat.
- **Hard NOs:** one client able to see another's data; a per-seat cost for clients.
- **Filter:** "Could a client ever see another client's work?"
- **Surfaces:** [groups](../docs/features/groups.md), [preview as a member](../docs/features/preview-as-a-member.md), [breaking work down](../docs/features/breaking-work-down.md).
- **Grounding:** T0, inferred.

### Internal Service-Queue Lead (IT, procurement, facilities)
- **Handle:** `service-queue-lead`
Runs approval-gated queues with limited slots.
- **Criteria:** intake from employees; approvals; slot limits per lane (per-swimlane WIP); a per-viewer "waiting on you" line on the card (#2981).
- **Hard NOs:** SLA clocks or a CMDB demanded as table stakes (that is full ITSM, an anti-persona); no way to see a queue's limit.
- **Filter:** "Can I see which queue is full and who is holding it?"
- **Surfaces:** [column policies](../docs/features/column-policies.md), [swimlanes](../docs/features/swimlanes.md), [needs reassignment](../docs/features/needs-reassignment.md).
- **Grounding:** T0, inferred.

## Conditional panelists

- **Integrator / agent operator** (`Handle: integrator`): uses [MCP](../docs/features/mcp-server.md), [personal access tokens](../docs/features/personal-access-tokens.md) and [webhooks](../docs/features/webhooks.md). Cares about API contract stability and token scopes.
- **Group / team lead** (`Handle: group-lead`): a non-site-admin who manages inherited [group](../docs/features/groups.md) settings.
- **Anonymous share-link viewer** (`Handle: share-viewer`): read-only public surface (see [board settings](../docs/features/board-settings.md#enabling-a-share-link)); cares that nothing beyond the shared item leaks.

## Cross-cutting attribute: "sits beside a locked-down system of record"

An attribute any persona may carry, not a persona. Operations managers beside a CRM or ERP,
procurement beside an ERP and facilities beside a ticketing system plausibly share it
(inferred). Its hard NOs: no API access or admin install required; no re-keying; works from
report exports, emailed reports or pasted rows; shows the lag between what happened and what
the system of record shows. The Overlay Specialist is the one grounded instance.

## Cross-persona tensions

| Tension | Side A | Side B |
|---|---|---|
| Strictness | Process and Compliance Owner: hard gates, no override | Operations Manager and Practitioner: urgent work needs an override |
| Isolation vs. cross-board | Agency Lead: strict per-client separation | Overlay Specialist: one view across accounts |
| Slot limits vs. flow | Service-Queue Lead: queue limits that hold | Practitioner: "Move anyway" and no interruptions |
| Open intake | Requester: no account | IT / Security Admin: spam and access control |
| Simplicity | Occasional Participant: one concept | Process Owner: tracks, dimensions, rules |
| Bottleneck visibility | Approver and Operations Manager: show who is holding work | Practitioner: no blame, no surveillance |

## Scope guards

- The standing ruling: **no Gantt, sprints, resource capacity planning, or exec/portfolio dashboards.**
- "Capacity" means **queue slot limits**, not resource planning.
- "Pipeline" means **entities through gates**, not a CRM: no quotas, contact management or revenue forecasting.
- An approval queue is **not ITSM**: no SLA clocks, no CMDB, no multi-tier support.

## Anti-personas

Do not soften a recommendation to please these.
- PMO or exec who needs Gantt, capacity or portfolio dashboards.
- BPMN or code-orchestration buyer.
- Full ITSM buyer (SLA clocks, CMDB, multi-tier support).
- CRM buyer (quotas, forecasting, contact management).
- Solo user who needs a list, not gates.
- Anyone needing domain-specific features such as resume parsing (recruiting was evaluated and ruled out for that reason).
- Fortune-50 buyer (enterprise tier, white-glove onboarding).

## Panel practice

- Run only the personas a feature touches, typically 4 to 6, and say which and why.
- Always include the Overlay Specialist for cross-account, capture-from-another-system and "what really happened" features.
- Every 🔴 carries a falsification line: what observation would show the concern wrong.
- The score is a modeled estimate; it never authorizes a decision.

## Retired names

Retired aliases: Maya, Jordan, Sam, Alex. Existing references resolve through this table.

| Old name | Now | Why it changed |
|---|---|---|
| Maya | Operations / Pipeline Manager | The old "plans sprints" description contradicted the product: no sprint concept exists. |
| Jordan | Practitioner | Same role, now framed around gates and overrides. |
| Sam | Occasional Participant | Same role, now framed around gate chips and mobile. |
| Alex | IT / Security Admin | The old "monitors usage" claimed analytics that do not exist. |

## Calibration

- Label real issue reports with the reporter's role so they can be scored against a persona.
- Record the results of the planned five-user tests (#1590, #3004) here, and raise tiers only by citation.
- A persona with no hits across three calibration cycles is demoted or retired.
- `/voc-audit --calibrate` writes predictions-versus-outcomes to `.claude/persona-calibration.md`.
