# Check the application limits and the scale Visiban has been tested at

Visiban has limits set in code that no environment variable changes, and a short list of scales it has been measured at.

**Why it matters:** An evaluator or operator can see what a user can hit and what has been tested, without reading the code or several admin pages.

This page covers [hard limits](#hard-limits-fixed-in-code), [configurable limits](#configurable-limits), [what has been tested](#what-has-been-tested). For pod and database capacity, see [Sizing](sizing.md).

## Hard limits fixed in code

No setting changes these. Each value was read from the code on `main` when this page was written; the **Source** column names the file.

| Limit | Value | What happens at the limit | Source |
|---|---|---|---|
| Children per parent card | 100 | Linking or adding a child returns a `children_limit` error. See [Child cards](../features/child-cards.md). | `backend/boards/services/card_links.py` (`CHILDREN_PER_PARENT_LIMIT`) |
| Card title | 500 characters | The API rejects a longer title. | `backend/boards/models.py` (`Card.title`) |
| Card description | 50,000 characters | The API rejects a longer description. | `backend/boards/serializers.py` (`CardSerializer.description`) |
| Comment body | 10,000 characters | The API rejects a longer comment. | `backend/boards/serializers.py` (`CardCommentSerializer.body`) |
| Checklist item text | 500 characters | The API rejects longer text. | `backend/boards/models.py` (`CardChecklist.text`) |
| Board, column and swimlane name | 255 characters each | The API rejects a longer name. | `backend/boards/models.py` (`Board.name`, `Column.name`, `Swimlane.name`) |
| Personal access tokens per user | 10 (expired tokens count until revoked) | Creating an eleventh is refused until one is revoked. See [Personal access tokens](../features/personal-access-tokens.md). | `backend/accounts/models.py` (`PAT_MAX_PER_USER`), checked in `backend/accounts/views.py` |
| Personal access token lifetime | An expiry date at most 365 days out | A later date is refused | `backend/accounts/models.py` (`PAT_HARD_MAX_LIFETIME_DAYS`) |
| Group nesting depth | 6 levels | Creating or moving a group so the tree would be deeper than 6 levels is refused | `backend/groups/models.py` (`_GROUP_TRAVERSAL_MAX_DEPTH`), checked on create (`_check_create_depth`, `backend/groups/serializers.py:1167-1174`) and on move (:676-685) |
| Pending emailed group invites | 50 per group | Sending another returns `invite_email_cap_reached` until some are revoked or expire. See [Group invites](../features/group-invites.md). | `backend/groups/views.py` (`GROUP_MAX_PENDING_EMAILED_INVITES`) |
| Group invite link expiry | 30 days at most | A longer expiry is refused. | `backend/groups/serializers.py` (`GROUP_INVITE_LINK_MAX_EXPIRY_DAYS`) |
| Cards unassigned in one move | 500 | Confirming a group move with "Unassign these cards now" is refused (`unassign_over_cap`) when more than 500 cards would be unassigned | `backend/groups/access_diff.py` (`UNASSIGN_MAX_CARDS`), raised in `backend/groups/moves.py:466-477` |
| Custom fields per board | 30, of which at most 2 generic pins plus up to 3 checks (dimension fields) pinned to the card face | Creating another is refused. See [Custom fields](../features/custom-fields.md). | `backend/boards/models.py:2940-2946` (`MAX_PER_BOARD`, `MAX_PINNED_PER_BOARD`, `MAX_PINNED_DIMENSIONS_PER_BOARD`) |
| Field sets per board | 10 | Creating another is refused. See [Custom fields](../features/custom-fields.md). | `backend/boards/models.py:2840` (`CustomFieldSet.SET_CAP`) |
| Label name | 50 characters | The API rejects a longer name. | `backend/boards/models.py:1119` |
| Computed values per board | 8 | Creating another is refused. See [Computed values](../features/computed-values.md). | `backend/boards/models.py:4292` (`ComputedValueDefinition.MAX_PER_BOARD`) |
| Shareable invite links per group | 5 active | Creating another returns an error until one is revoked or expires. See [Group invites](../features/group-invites.md). | `backend/groups/views.py:2488` |
| Active site invite links per instance | 50 | Creating another is refused until one is revoked or expires. See [Admin panel](admin-panel.md). | `backend/accounts/models.py:62`, enforced at `backend/accounts/admin_views.py:1869` |
| Swimlane custom fields per board | 30 | Saving more is refused. See [Swimlane fields](../features/swimlane-fields.md). | `backend/boards/models.py:3250`, checked at `backend/boards/serializers.py:848` |
| Computed-value Summary widgets per board | 8 | Creating another is refused. See [Computed values](../features/computed-values.md). | `backend/boards/models.py:4295` (`MAX_SUMMARY_PER_BOARD`) |
| Sub-columns per column | 4 | Saving a column with more is refused. See [Sub-columns](../features/sub-columns.md). | `backend/boards/models.py:3892`, checked at `backend/boards/services/stages.py:64` |
| Entry requirements per column | 10 | Saving more is refused. See [Entry requirements](../features/entry-requirements.md). | `backend/boards/models.py:4189`, checked at `backend/boards/services/entry_requirements.py:335` |
| Column policy criteria | 8 | A policy with more is refused. See [Column policies](../features/column-policies.md). | `backend/boards/column_policy.py:28` (`POLICY_MAX_CRITERIA`) |
| Cards in one bulk reassignment | 100 | A larger request is refused. See [Needs reassignment](../features/needs-reassignment.md). | `backend/boards/views/reassignment.py:59` (`MAX_BULK_CARDS`) |
| Pending emailed invites per board | 50 | Sending another returns `invite_email_cap_reached`. | `backend/boards/views/invites.py:59`, checked at :251 |
| Active shareable links per board | 5 | Creating another is refused until one is revoked or expires. | `backend/boards/views/invites.py:63`, checked at :158 |
| Pending emailed site invites per instance | 200 | Sending another is refused until some are revoked or expire. See [Admin panel](admin-panel.md). | `backend/accounts/models.py:61`, checked at `backend/accounts/admin_views.py:1954` |
| Native and Trello board import | Caps on cards, columns, swimlanes and rows written; Trello has its own | The import is refused with an error that names the cap | `backend/boards/views/import_export.py` |

**Yes, but:**

- **Personal access token lifetime:** a token may have no expiry unless the site policy requires one. That policy can only shorten the 365 days.
- **Group nesting depth:** see [Groups](../features/groups.md).
- **Cards unassigned in one move:** the move preview reads at most 501 ids to show this.

Limits and exceptions:

- **Native and Trello board import:** the file size cap is configurable; see [Limits](limits-import.md#import-limits). Details: [Export and import](../features/export-import.md#import), [Trello import](../features/trello-import.md#limits).

Limits and exceptions:

- **Scope:** the table covers caps a user or operator can hit. It is not every internal bound in the code.
- **Imports:** import caps are listed in [Export and import](../features/export-import.md#import), the [import API reference](../api/board-import.md#post-apiv1boardsimport) and [Trello import](../features/trello-import.md#limits). The file size cap is under [Limits](limits-import.md#import-limits). Numbers are not repeated here, so they cannot drift.
- **Rate limits** are per client and fixed by default; see [Rate limiting](../architecture/deployment.md#rate-limiting).
- **Board size has no hard cap.** Nothing in the code stops a board at some card count; what happens as it grows is under [What has been tested](#what-has-been-tested).

## Configurable limits

Upload and attachment sizes, per-card quotas, analytics bounds, comment and checklist counts, card links and webhooks have environment variables and defaults. They are all linked from [Limits](limits.md). The issue board lens also has its own page cap, `GIT_LENS_MAX_PAGES` (see [Configuration](configuration-features.md#lens-page-cap)).

## What has been tested

Each row links to the page that holds the measurement and says how it was taken. A figure is stated here only if that page records it.

| Scale | What was measured | Where | Status |
|---|---|---|---|
| About 2,400 cards, 200 swimlanes on one board | Read-path latency for each gated endpoint, on every scheduled pipeline | [Nightly load test: the fixture](../development/nightly-load-test.md#the-fixture) | Measured nightly on a CI runner |
| 200 accessible boards for one user, 20 members on a board | Card search across many boards and the board list | [Nightly load test: the fixture](../development/nightly-load-test.md#the-fixture) | Measured nightly |
| A board with archived history (about a year in the CI job) | Flow and analytics reads | [Nightly load test: the fixture](../development/nightly-load-test.md#the-fixture) | Measured nightly; deeper aged boards are a manual run |
| 500 parents with 100 children each (the per-parent cap), 50,000 links | Children view first-page read (`children_view` scenario) | [Nightly load test: the fixture](../development/nightly-load-test.md#the-fixture) | Measured nightly; the page says whether to make the recompute per-lane or cached is an open decision |
| About 12,000 active and 144,000 archived cards (3 years) | Process memory for a cumulative-flow drill-down and concurrent Analytics opens | [Sizing: Measured on a 3-year board](sizing.md#measured-on-a-3-year-board) | Drill-down measured on three runs and concurrent opens on one, on the NUC runner, before 1.3 reduced drill-down memory; whole-board analytics requests are refused at the default `ANALYTICS_MAX_MOVEMENTS` |
| Backend memory tiers | Suggested pod memory per board size | [Sizing: Suggested memory tiers](sizing.md#suggested-memory-tiers) | Interpolated from earlier peaks, not measured per tier |
| About 2,400 to 24,000 cards, up to 2,000 swimlanes | Board fetch (`board_full`) latency as the board grows; no errors at any size | [Version benchmarks: Finding the ceiling](../development/load-test-version-benchmarks.md#finding-the-ceiling-max-cards-and-swimlanes) | Measured once on a shared development machine |
| 10 concurrent users | Board fetch and card search latency against one `daphne` process | [Version benchmarks: larger fixtures and concurrency](../development/load-test-version-benchmarks.md#main-only-larger-fixtures-and-concurrency) | Measured once on a 592-card board and a single dev-mode process; it says little about a scaled deployment |
| 1.0, 1.1 and 1.2-dev | Read-path latency across versions on one fixture | [Version benchmarks](../development/load-test-version-benchmarks.md#methodology-and-caveats) | Measured once; read the caveats before quoting |
| 500,000 total cards, 1,000 boards, 500 daily users on 4 vCPU / 8 GB | The "comfortable" single-server ceiling | [Scaling: The single-server baseline](../architecture/scaling.md#the-single-server-baseline) | Guidance. That page records no measurement behind it |

**Yes, but:**

- **Backend memory tiers:** process memory for 12,000 cards with a year of history was never measured.
- **About 2,400 to 24,000 cards:** the crossing point is a range of about 8,500 to 14,500 cards, not a single number. Cards and swimlanes were not varied independently.

**Not tested:**

- Frontend render and scroll time on large boards. The benchmark page lists it under open follow-ups.
- Simultaneous WebSocket connections at the counts in the scaling guide.
- Any size at or above the "approaching limit" column of the scaling guide.

**Import timing:** see [Import limits](limits-import.md#import-limits) and #3164 for any figure recorded there. This page makes no import-time claim.

The laptop and shared-machine figures are for comparing versions, not for capacity planning. For planning, use the [Sizing](sizing.md) tiers and measure your own instance.
