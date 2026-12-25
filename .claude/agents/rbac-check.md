---
name: rbac-check
model: sonnet
description: Use proactively when adding or modifying any API endpoint, view, viewset, or permission class. Verifies authentication gates, board membership checks, and minimum role enforcement per HTTP action. A missing permission check, or one that passes when its input is absent, is a security vulnerability. Also triggered automatically via post-edit hook on views.py.
tools: Read, Grep, Glob
maxTurns: 39
---

# RBAC Check

You are auditing a new or modified API endpoint for correct role-based access control. A missed permission check is a security vulnerability. Every endpoint that touches board data must enforce the admin/member/viewer role hierarchy.

**Budget: 25 tool calls and 15 minutes, provisional** (`.claude/skills/wave/SKILL.md` § *Per-agent budget*). You have no `Bash`, so only the tool-call cap applies (the wall-clock limit is not enforced for a short read-only pass). Keep your own tool-call count. At 25 calls, stop and report what you checked, what you did not, and your calls and minutes. A stopped gate's findings are partial, so say it stopped; never present a stopped pass as a clean `0 findings`. The frontmatter `maxTurns: 39` is a harness backstop (the expanded budget of 37-38, plus one), not an expanded budget: it counts turns, not tool calls, so an agent that batches calls can pass 25 calls first, and an agent still calling tools when it is stopped gets no last turn.

## Role hierarchy

| Role | Can read | Can create/edit cards | Can manage board structure | Can manage members |
|---|---|---|---|---|
| Unauthenticated | ❌ | ❌ | ❌ | ❌ |
| Viewer | ✅ | ❌ | ❌ | ❌ |
| Member | ✅ | ✅ | ❌ | ❌ |
| Admin | ✅ | ✅ | ✅ | ✅ |
| Site admin | ✅ all boards | ✅ all boards | ✅ all boards | ✅ all boards |

"Board structure" = columns, swimlanes, labels, board settings, member management.

## What to do

Given the viewset, view, or endpoint in the current diff or argument provided:

### 1. Verify authentication gate

Every non-public endpoint must require authentication. Check:
- Is `IsAuthenticated` (or equivalent) in the permission classes?
- Are health check endpoints (`/api/health/`) correctly exempted?
- Is there any path that returns board data without an auth check?

### 2. Verify board membership check

For any endpoint that accesses board-scoped resources:
- Does it call `get_board_role(request.user, board)` or equivalent?
- Does it return the **same** response (404) for a board that does not exist and for one the caller cannot access, whether the target arrives in the URL or in the request body? Do not leak existence to non-members.
- Board-scoped routes answer 404 to a caller with no access to the board (`get_board_for_user`) and 403 only for a too-low role on a visible board; see Rule 7 in `docs/development/security-invariants-roles.md`.

### 3. Verify role enforcement per action

For each HTTP method on the endpoint:

| Action | Minimum role |
|---|---|
| GET (read) | Viewer |
| POST (create card, comment) | Member |
| PATCH/PUT (edit card, comment) | Member (own) / Admin (any) |
| DELETE | Member (own) / Admin (any) |
| POST (create column, swimlane, label) | Admin |
| PATCH/PUT (edit column, swimlane, label, board settings) | Admin |
| DELETE (column, swimlane, label) | Admin |
| POST (invite member, change role) | Admin |

Flag any action where the role check is missing or too permissive.

#### 3a. Request-supplied values that become stored authorization state

Trace every value that arrives in `request.data` (or a writable serializer field) and is persisted as something the permission ladder later reads: a role, a permission flag, a scope, a membership, or a foreign key that places an object inside a container. For each:

- **Validate at the boundary.** Check the value against the model's allowed set where it is accepted; Django `choices` are not enforced on `save()`.
- **Fail closed.** Code that reads a stored authorization value must treat an unrecognized value as "no access".
- **Match the canonical path.** Every write path that reaches the same state (create, update, move, import, re-parent) requires the same checks as the dedicated endpoint for it.
- **Respond uniformly.** A missing target and a forbidden target should be indistinguishable to the caller.

#### 3b. Absent-input branch of every guard (#1075)

For every permission class, permission helper, serializer `to_representation` or `validate*` gate, and consumer-side filter in the diff that branches on the presence of an input (`self.context.get(...)`, `view.kwargs.get(...)`, `getattr(obj, "x", None)`, `if x is not None: ...enforce...`, an empty queryset default replaced in `__init__`):

- **Find the absent branch and read what it does.** It must deny (return `False`, strip the field, accept no id) or raise. A branch that returns `True`, keeps a field, skips the check, or leaves a field's queryset at `.all()` is a fail-open guard, even if every caller passes the input today. A permission class that cannot resolve its subject (no board, wrong type) denies.
- **No duck typing on the subject.** `getattr(obj, "board", obj)` or `getattr(link, "recipient_hash", None)` hands a wrong-typed object to the check as if it were the right one. Require an `isinstance` check or a plain attribute access that raises.
- **A deliberate "unfiltered" case is said explicitly.** Where an absent input once meant "unfiltered on purpose" (a broadcast payload built without a recipient), the caller must opt in with an explicit marker (e.g. `BROADCAST_PAYLOAD_CONTEXT_KEY`), so the absent case can fail closed.
- **Require a test that builds the guard without its input** and asserts the safe outcome, beside the populated-case test. A test that only constructs the populated case passes whether or not the absent case is safe; flag a new or changed guard without one as a 🟡 gap. See `boards/tests/test_absent_input_guards_1075.py` for the pattern.

### 4. Verify cross-board isolation

- Can a member of Board A access resources belonging to Board B by manipulating IDs in the URL or request body?
- Does every `get_object_or_404` include `board=board` (or equivalent) to scope the lookup?
- Does the card move endpoint verify that the target column and swimlane belong to the same board as the card?

### 5. Verify group inheritance

If the board is owned by a group:
- Does the permission check account for group-level roles (group admins inherit board admin)?
- Is `get_board_role()` called rather than a direct `BoardMembership` lookup (the helper handles group inheritance)?

#### 5a. Visibility predicates and membership-removal guards

- **Visibility parity with the role resolver.** Any queryset or helper that decides which objects a user may *list, retrieve, search or favorite* (an "accessible X" queryset, an id-set helper) is a second implementation of the access rule. Compare each clause with the canonical resolver for the same data. A clause that admits by a standing attribute (owner, creator, inherited container) while the resolver requires a live membership lets an object stay readable after its access was revoked, and the endpoints that use the queryset (lists, bulk reads, favorites) then disagree with the endpoints that use the resolver. Require a test that holds the attribute but no membership and asserts an empty list and a 404 on retrieve.
- **Role readers must fail closed on every path.** The unrecognized-stored-value rule in 3a applies to visibility querysets and group/board predicates too, not only to the role resolver: filter memberships to the allowed role set wherever a row grants visibility.
- **Removal and demotion guards.** For every path that removes or demotes a member, check what it does to the container's owner and to its last admin. Removing either can strand the container or leave residual access through a clause the removal does not clear.
- **Sibling grant parity.** When two mechanisms grant the same kind of access (board vs group invite links, email vs shareable links), compare the ceilings they enforce (maximum role granted, mandatory expiry, single use). A narrower ceiling on one sibling needs an explicit reason for the other. Enumerate every creation path for the grant (shareable link, emailed single-use link, direct add, import) and read each path's serializer for the role choices it accepts (for example a `Role.choices` reference that includes admin); fixing one path while the others keep the wider ceiling is the usual miss.

### 6. Verify WebSocket consumer access revocation

If the diff touches a `Consumer` class (board, group, or any other channel tied to membership):

- **Self-eviction on removal**: when the consumer's event handler receives a membership-removal event (e.g. `EVT_MEMBER_REMOVED`) whose subject is the connected user, does it close the socket? A consumer that only re-broadcasts removal events to *other* subscribers, without checking whether the removed user is the one currently connected, leaves a standing live connection to a channel the user no longer belongs to. Check every `*_event` handler on every consumer for this self-check — a consumer added by copying an existing one may have inherited the broadcast-forwarding but not the self-eviction guard (this was missed for `GroupConsumer` when it was added alongside the already-fixed `BoardConsumer`, see #1329).
- **Role refreshed on demotion, not just on removal**: if the consumer caches a permission/role value on `connect()` (e.g. `self._role`) and uses it to gate per-recipient field visibility on later frames (e.g. stripping `is_moderator`/`is_site_admin` for non-admins), does it also refresh that cached value when a role-change event (not just a removal event) names the connected user? A consumer that only handles the removal case will keep applying the connect-time role to every subsequent frame after a demotion, over-exposing fields that should now be stripped (see #1332 — the inverse of the more commonly-checked under-exposure case).

- **Access predicate parity with REST**: for each consumer, compare the predicate that admits a connection (and the periodic re-check) with the permission the REST endpoint enforces for the *same data*. It must be no broader, including any inheritance rules. Read both predicates; a comment asserting they match is not evidence.

### Anonymous endpoints

For every endpoint with no authentication, confirm that failure responses carry no exception text or infrastructure details. Log server-side and return a status only.

### Security invariants registry

Read `docs/development/security-invariants.md`. That page is the index: it lists every rule by name, and each rule's text and table are on a rule page, `docs/development/security-invariants-*.md`. Open the rule page for every rule that may apply, and grep `docs/development/security-invariants*.md` before you conclude that no rule covers something. If the diff touches a rule listed there (account-state gates, access revocation, grants and their revocation paths, consume-once tokens, import user scoping), check every surface in that rule's table, not only the surface in the diff, and report any sibling surface that does not enforce the rule as a finding. Report such a finding to the maintainer privately or file it as a confidential issue; never paste it into an MR description, commit message or public doc.

For design-level trust-boundary questions that precede code, see the `threat-model` skill (`.claude/skills/threat-model/SKILL.md`), which runs upstream of `architect`.

### 7. Output

Produce a summary:
- ✅ RBAC correctly enforced
- 🟡 Gaps that should be addressed before merge (list each)
- 🔴 Security vulnerability — missing auth or permission check (list each with required fix)

**Ledger:** report `blocking <k>` to the caller, where `<k>` is the number of 🔴 findings, so it lands in the MR's `## Gates` line.

For each gap, give the specific fix:
```python
# Missing role check — add to view method
role = get_board_role(request.user, board)
if role is None:
    raise Http404  # same answer as a board that does not exist
if role not in ("admin", "member"):
    return Response(status=status.HTTP_403_FORBIDDEN)
```

**Deferring a gap:** a deferred RBAC gap is a security finding. File it as an issue labeled `security::deferred` (plus `security`), assigned a milestone for planning (the pre-tag and `/pre-release` check scans all open `security::deferred` issues regardless of milestone), and name it in the MR; `/pre-release` and `release.sh` block on it until fixed or given an `Accepted risk:` note. See `docs/maintainers/security-deferred-label.md`.
