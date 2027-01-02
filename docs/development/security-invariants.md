# Check every surface before you call a security fix done
<a id="security-invariants-registry"></a>

Some security rules apply on more than one transport. This registry lists each rule and every surface that must enforce it. This page lists [all the rules](#all-rules) by name. Each rule's text is on a rule page.

**Why it matters:** A fix on one transport (for example REST) is incomplete until every other surface that must enforce the same rule has been checked. A reviewer of a change that touches a rule can walk the whole row instead of only the surface in the diff.

The `security-review`, `rbac-check`, `completeness-check` and `architect` agents
read this page and its rule pages. For any diff that touches a listed rule, they verify every
surface in that rule's table and report a surface that doesn't enforce the rule
as a finding.

The `threat-model` skill (`.claude/skills/threat-model/SKILL.md`) is the
architecture-stage counterpart: it runs before `architect` on a feature that adds
an auth path, an authorization boundary change, external data ingress, an
OSS-to-enterprise extension point or an anonymous read surface, and walks this
registry's rows as part of its method. It reasons about design; the agents above
audit code.

## How to read a rule

Each rule has a statement, the reason it exists, and a table:

| Column | Meaning |
|---|---|
| Surface | The transport or flow through which the rule can be reached |
| Entry point | The file and function (or class) where a request on that surface starts |
| Enforced via | The code that applies the rule on that surface today |

Entry points use file and function names, not line numbers, so the table survives edits. Paths are relative to `backend/`.

Where a rule has a shared implementation, it lives in `visiban/authorization.py` and the "Enforced via" column names it. The exceptions are listed under "What it doesn't enumerate" below.

**What the tests enumerate.** `accounts/tests/test_auth_entry_points.py` enforces Rules 1 and 2. It discovers every routed REST and non-DRF view, every routed WebSocket consumer, the MCP transport, every invite-link model, and every function that looks an invite up by its token, and fails when one skips the shared function.

- It checks that each top-level path segment with a route is either gated by `PendingAccountActionMiddleware` or recorded as serving no session HTML.
- It checks that every route under the gated prefixes, Django admin views included, has a recorded forced-change decision (`gated` or `exempt: <reason>`) that the middleware keeps for each pending flag.
- It enumerates Rule 6 too, through `GroupPlacementEntryPointTests`: every function that writes `Board.group` must call the shared group-admin check or be allowlisted.
- It pins the registration and OAuth adapter call sites to the shared functions and to `registration_token_kind` (Rule 4 dispatch).

**What it doesn't enumerate.**

- Rule 3: the revocation table is a review checklist.
- Rule 5, Rule 9, Rule 10, Rule 13, Rule 14, Rule 15, Rule 16, Rule 17, Rule 18, Rule 25, Rule 26, Rule 27, Rule 31 and Rule 34: review checklists, pinned by the tests named under each.
- Locking: the concurrent tests for each consume-once path cover it.
- Rules 11 and 12 are enumerated by their own tests instead: `groups/tests/test_group_member_guards.py` `GroupMembershipEntryPointTests` (Rule 11) and `boards/tests/test_analytics_panel_min_role_1826.py` `AnalyticsExtensionsEntryPointTests` (Rule 12). Both rules also keep their shared function outside `visiban/authorization.py` (`groups/services.py` `lock_membership_for_removal_or_demotion` and `boards/permissions.py` `analytics_extensions_for_role`), an accepted deviation from step 5 of [How to add a rule](#how-to-add-a-rule).
- Rule 16 also keeps its shared function outside `visiban/authorization.py` (`accounts/models.py` `record_access_flag_changes`, beside the log model it writes), a deviation from the same step.
- Rule 18 also keeps its shared function outside `visiban/authorization.py` (`groups/views.py` `_is_owner_with_admin_membership`, beside the two group actions that call it), a deviation from the same step.
- Rule 22 is enumerated by its own test instead: `boards/tests/test_outbound_tls_coverage_3001.py` `OutboundTlsCoverageTests`. Its shared module is `visiban/tls_trust.py`, outside `visiban/authorization.py`, since it decides whom the server trusts rather than who may act, a deviation from the same step.
- Rule 29 is enumerated by its own test instead: `boards/tests/test_head_requests.py`. Its shared code is a middleware (`visiban/middleware.py` `HeadAsGetMiddleware`), since it applies before any view runs, a deviation from the same step.
- Rule 30 is enumerated by its own test instead: `accounts/tests/test_session_origin_3603.py`. It keeps its shared function outside `visiban/authorization.py` (`accounts/session_origin.py`), since it judges where a request was sent from rather than who may act, a deviation from the same step.
- Rule 32 is enumerated by its own tests instead: `boards/tests/test_request_log.py` walks every route with a parameter, and `boards/tests/test_request_log_nginx.py` checks the four nginx configs. Which loggers and configs belong in its table is a review checklist. Its shared function is in `visiban/request_log.py`, outside `visiban/authorization.py`, since it decides what is written rather than who may act, a deviation from the same step.
- Rule 33: `accounts/tests/test_auth_entry_points.py` pins its two call sites, and `accounts/tests/test_sign_in_confirmed_account_email_3649.py` signs in on every route. It keeps its shared function outside `visiban/authorization.py` (`accounts/sign_in_confirmation.py`), since it also sends the confirmation link, a deviation from the same step.
- Rule 35: a review checklist for new surfaces. `accounts/tests/test_auth_entry_points.py` `CALLER_REREAD_PINS` pins the surfaces it lists. Its helpers sit beside the locks they follow, outside `visiban/authorization.py`, a deviation from the same step.
- Rule 21: a review checklist, pinned by the tests named under it. It keeps its shared function outside `visiban/authorization.py` (`boards/services/storage_budget.py` `storage_budget_refusal`), since it bounds storage rather than deciding who may act, a deviation from the same step.

**Go deeper:** [Authorization Entry Points](authorization-entry-points.md) says what each entry point calls and how that test finds them.

## All rules

The rules sit on five pages. Find a rule here by number or name, then read its whole section.

- [Sign-in, invite and token rules](security-invariants-accounts.md): account-state gates, consume-once tokens, invite limits, account-change records, legacy tokens, where a session may be started from and which address a sign-in needs confirmed (Rules 1, 4, 13, 23, 24, 30, 33).
- [Access revocation rules](security-invariants-revocation.md): what a deactivated, removed or demoted principal loses, and what revokes each grant (Rules 2, 3).
- [Role and membership rules](security-invariants-roles.md): group placement and ownership, board access answers, role values, planned child release and when the caller of an access write is judged (Rules 6, 7, 9, 11, 16, 18, 19, 25, 35).
- [Read and transport rules](security-invariants-reads.md): per-recipient fields, second transports, extension panels, analytics admission, preview, admin-only thresholds, request methods and request logs (Rules 8, 10, 12, 20, 26, 28, 29, 32).
- [Write, limit and outbound rules](security-invariants-writes.md): imports, card limits, storage budget, rich text, attachment downloads and file storage, outbound requests, TLS trust and mail settings (Rules 5, 14, 15, 17, 21, 22, 27, 31, 34).

<a id="rule-1-account-state-gates-apply-to-every-transport"></a>
[Rule 1: Account-state gates apply to every transport](security-invariants-accounts.md#rule-1-account-state-gates-apply-to-every-transport)

<a id="rule-2-a-deactivated-removed-or-demoted-principal-loses-access"></a>
[Rule 2: A deactivated, removed or demoted principal loses access](security-invariants-revocation.md#rule-2-a-deactivated-removed-or-demoted-principal-loses-access)

<a id="rule-3-anything-that-grants-access-declares-what-revokes-it"></a>
[Rule 3: Anything that grants access declares what revokes it](security-invariants-revocation.md#rule-3-anything-that-grants-access-declares-what-revokes-it)

<a id="rule-4-consume-once-tokens-are-consumed-at-the-gate-under-a-lock"></a>
[Rule 4: Consume-once tokens are consumed at the gate, under a lock](security-invariants-accounts.md#rule-4-consume-once-tokens-are-consumed-at-the-gate-under-a-lock)

<a id="rule-5-user-references-resolve-against-active-users-and-imports-within-the-callers-scope"></a>
[Rule 5: User references resolve against active users, and imports within the caller's scope](security-invariants-writes.md#rule-5-user-references-resolve-against-active-users-and-imports-within-the-callers-scope)

<a id="rule-6-placing-a-board-in-a-group-needs-group-admin"></a>
[Rule 6: Placing a board in a group needs group admin](security-invariants-roles.md#rule-6-placing-a-board-in-a-group-needs-group-admin)

<a id="rule-7-board-scoped-routes-answer-404-to-callers-with-no-access"></a>
[Rule 7: Board-scoped routes answer 404 to callers with no access](security-invariants-roles.md#rule-7-board-scoped-routes-answer-404-to-callers-with-no-access)

<a id="rule-8-per-recipient-event-fields-are-gated-on-every-broadcast-and-replay-surface"></a>
[Rule 8: Per-recipient event fields are gated on every broadcast and replay surface](security-invariants-reads.md#rule-8-per-recipient-event-fields-are-gated-on-every-broadcast-and-replay-surface)

<a id="rule-9-role-writers-validate-against-the-model-enum-and-role-readers-fail-closed"></a>
[Rule 9: Role writers validate against the model enum, and role readers fail closed](security-invariants-roles.md#rule-9-role-writers-validate-against-the-model-enum-and-role-readers-fail-closed)

<a id="rule-10-a-second-transport-is-no-broader-than-rest-for-the-same-role"></a>
[Rule 10: A second transport is no broader than REST for the same role](security-invariants-reads.md#rule-10-a-second-transport-is-no-broader-than-rest-for-the-same-role)

<a id="rule-11-a-group-keeps-its-owner-as-an-admin-member-and-at-least-one-active-admin"></a>
[Rule 11: A group keeps its owner as an admin member and at least one active admin](security-invariants-roles.md#rule-11-a-group-keeps-its-owner-as-an-admin-member-and-at-least-one-active-admin)

<a id="rule-12-extension-panels-and-card-sections-are-filtered-on-the-callers-role-before-they-run"></a>
[Rule 12: Extension panels and card sections are filtered on the caller's role before they run](security-invariants-reads.md#rule-12-extension-panels-and-card-sections-are-filtered-on-the-callers-role-before-they-run)

<a id="rule-13-an-invite-never-grants-admin-and-a-shared-link-always-expires"></a>
[Rule 13: An invite never grants admin, and a shared link always expires](security-invariants-accounts.md#rule-13-an-invite-never-grants-admin-and-a-shared-link-always-expires)

<a id="rule-14-a-card-placement-respects-its-columns-and-its-swimlanes-limits"></a>
[Rule 14: A card placement respects its column's and its swimlane's limits](security-invariants-writes.md#rule-14-a-card-placement-respects-its-columns-and-its-swimlanes-limits)

<a id="rule-15-outbound-requests-to-user-supplied-destinations-go-through-visibanegresspy"></a>
[Rule 15: Outbound requests to user-supplied destinations go through `visiban/egress.py`](security-invariants-writes.md#rule-15-outbound-requests-to-user-supplied-destinations-go-through-visibanegresspy)

<a id="rule-16-only-a-superuser-grants-all-content-access-and-access-flag-changes-are-recorded"></a>
[Rule 16: Only a superuser grants all-content access, and access-flag changes are recorded](security-invariants-roles.md#rule-16-only-a-superuser-grants-all-content-access-and-access-flag-changes-are-recorded)

<a id="rule-17-changing-the-outbound-mail-configuration-is-superuser-only"></a>
[Rule 17: Changing the outbound-mail configuration is superuser-only](security-invariants-writes.md#rule-17-changing-the-outbound-mail-configuration-is-superuser-only)

<a id="rule-18-deleting-a-group-and-transferring-its-ownership-need-an-admin-membership-on-that-group"></a>
[Rule 18: Deleting a group and transferring its ownership need an admin membership on that group](security-invariants-roles.md#rule-18-deleting-a-group-and-transferring-its-ownership-need-an-admin-membership-on-that-group)

<a id="rule-19-a-planned-child-is-released-by-a-system-write-not-by-a-role-on-the-child-board"></a>
[Rule 19: A planned child is released by a system write, not by a role on the child board](security-invariants-roles.md#rule-19-a-planned-child-is-released-by-a-system-write-not-by-a-role-on-the-child-board)

<a id="rule-20-analytics-replays-are-admitted-through-one-gate-on-every-transport"></a>
[Rule 20: Analytics replays are admitted through one gate on every transport](security-invariants-reads.md#rule-20-analytics-replays-are-admitted-through-one-gate-on-every-transport)

<a id="rule-21-stored-file-bytes-are-admitted-through-the-storage-budget-on-every-writer"></a>
[Rule 21: Stored file bytes are admitted through the storage budget on every writer](security-invariants-writes.md#rule-21-stored-file-bytes-are-admitted-through-the-storage-budget-on-every-writer)

<a id="rule-22-outbound-tls-trust-anchors-are-operator-only"></a>
[Rule 22: Outbound TLS trust anchors are operator-only](security-invariants-writes.md#rule-22-outbound-tls-trust-anchors-are-operator-only)

<a id="rule-23-account-state-changes-and-site-invite-links-are-recorded-on-every-admin-route"></a>
[Rule 23: Account-state changes and site invite links are recorded on every admin route](security-invariants-accounts.md#rule-23-account-state-changes-and-site-invite-links-are-recorded-on-every-admin-route)

<a id="rule-24-a-legacy-personal-access-token-is-refused-on-every-transport-once-the-cutoff-is-on"></a>
[Rule 24: A legacy personal access token is refused on every transport once the cutoff is on](security-invariants-accounts.md#rule-24-a-legacy-personal-access-token-is-refused-on-every-transport-once-the-cutoff-is-on)

<a id="rule-25-a-direct-group-role-is-never-written-below-an-inherited-admin-role"></a>
[Rule 25: A direct group role is never written below an inherited admin role](security-invariants-roles.md#rule-25-a-direct-group-role-is-never-written-below-an-inherited-admin-role)

<a id="rule-26-preview-as-never-resolves-the-subjects-identity-for-content-reads"></a>
[Rule 26: Preview as… never resolves the subject's identity for content reads](security-invariants-reads.md#rule-26-preview-as-never-resolves-the-subjects-identity-for-content-reads)

<a id="rule-27-rich-text-link-and-image-rules-hold-on-every-writer"></a>
[Rule 27: Rich-text link and image rules hold on every writer](security-invariants-writes.md#rule-27-rich-text-link-and-image-rules-hold-on-every-writer)

<a id="rule-28-an-admin-only-swimlane-fields-thresholds-reach-board-admins-only"></a>
[Rule 28: An admin-only swimlane field's thresholds reach board admins only](security-invariants-reads.md#rule-28-an-admin-only-swimlane-fields-thresholds-reach-board-admins-only)

<a id="rule-29-a-head-request-is-the-get-of-the-same-url"></a>
[Rule 29: A HEAD request is the GET of the same URL](security-invariants-reads.md#rule-29-a-head-request-is-the-get-of-the-same-url)

<a id="rule-30-a-web-page-starts-a-session-only-from-a-trusted-origin"></a>
[Rule 30: A web page starts a session only from a trusted origin](security-invariants-accounts.md#rule-30-a-web-page-starts-a-session-only-from-a-trusted-origin)

<a id="rule-31-an-attachment-is-never-shown-as-anything-but-an-image"></a>
[Rule 31: An attachment is never shown as anything but an image](security-invariants-writes.md#rule-31-an-attachment-is-never-shown-as-anything-but-an-image)

<a id="rule-32-a-request-log-holds-a-route-shaped-path-never-the-url-as-sent"></a>
[Rule 32: A request log holds a route-shaped path, never the URL as sent](security-invariants-reads.md#rule-32-a-request-log-holds-a-route-shaped-path-never-the-url-as-sent)

<a id="rule-33-every-sign-in-route-asks-for-the-accounts-own-email-to-be-confirmed"></a>
[Rule 33: Every sign-in route asks for the account's own email to be confirmed](security-invariants-accounts.md#rule-33-every-sign-in-route-asks-for-the-accounts-own-email-to-be-confirmed)

<a id="rule-34-clients-only-ever-receive-media-urls-for-stored-files"></a>
[Rule 34: Clients only ever receive `/media/` URLs for stored files](security-invariants-writes.md#rule-34-clients-only-ever-receive-media-urls-for-stored-files)

<a id="rule-35-an-access-write-judges-the-caller-under-its-lock"></a>
[Rule 35: An access write judges the caller under its lock](security-invariants-roles.md#rule-35-an-access-write-judges-the-caller-under-its-lock)

## How to add a rule

1. Write the rule as a statement of behavior, not an implementation: what must
   be true, on which principals, and why it's a rule.
2. Enumerate every surface that can reach the protected behavior. Start from this
   list and add any new transport: REST, MCP, WebSocket, invite links, JSON and
   CSV import, Trello import, OAuth signup, admin actions, personal access
   tokens.
3. For each surface, read the code and record the entry point (file and function
   or class, no line numbers) and the code that enforces the rule today. Don't
   record a surface as enforcing the rule from memory; open the file.
4. Add the new rule as its own section on the rule page that fits, with a table in the same format, and add it to [All rules](#all-rules) on this page.
5. If the rule has a shared implementation, put it in
   `backend/visiban/authorization.py` and extend
   `backend/accounts/tests/test_auth_entry_points.py` so the test discovers
   every surface in the rule's table (see
   [Authorization Entry Points](authorization-entry-points.md)). A surface listed
   here and not checked by the test, or the reverse, is a defect in one of the
   two.

    - Exception: Rule 5 already resolves every import format's names through one shared function, `boards/services/trello_import.py` `visible_users` (JSON and CSV reach it through `_resolve_import_users`), and every format enters through the one import mixin. With no second transport for a copy to drift on, it's intentionally outside the enumeration; `boards/tests/test_import_user_scope.py` covers it.
    - Rule 6 isn't in that position: its API surfaces are several call sites of a shared check (`_require_group_admin`, directly or through `resolve_group_for_board_placement`), so the test finds every function that writes `Board.group` and requires it to call the check or be allowlisted. The Django admin form is a separate, staff-only exception.
6. Keep gap tracking out of these pages. A surface that needs work is an issue,
   not a row annotation.

When a change adds a new transport or entry point, add it to the table of every
rule that applies to it in the same change.
