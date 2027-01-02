# Group Inheritance

Group roles are inherited through the group ancestry chain. A user with a role in a parent group automatically has that same role on all sub-groups and boards within it. **Why it matters:** add someone to a parent group once, and they get the right access everywhere below it — no per-board setup.

All four non-admin roles — `admin`, `member`, `collaborator`, and `viewer` — are valid at both the group and board level. An explicit `BoardMembership` record can override the inherited role for a specific board.

## How it works

When resolving a user's effective role on a board, Visiban checks in this order:

1. Is the user a `site_admin`? → role is `site_admin`
2. Is the user the board owner? → role is `admin`
3. Does an explicit `BoardMembership` record exist? → use that role
4. Walk up the group ancestor chain (up to 6 levels):
   - Does the user have a `GroupMembership` at this level? → use that role
5. No match found → access denied

## Example

```
Acme Corp  (Alice = admin)
└── Engineering  (no explicit membership)
    └── Backend Team  (no explicit membership)
        └── Board: "Sprint 12"
```

Alice is an `admin` on "Sprint 12" because she is an admin of "Acme Corp" and no more specific membership overrides it.

## Overrides

An explicit `BoardMembership` always takes precedence over inherited group membership. This lets you grant a user a narrower role on a specific board — for example, a group `member` explicitly set as a `viewer` on one sensitive board.

*(1.2.2+)* An admin role is the exception, so that an admin of a group keeps what they administer:

- **On a board:** someone who is an admin of the board through its group cannot be given a direct role below `admin` on it. To narrow what they see, change their role in the group.
- **In a subgroup:** someone who is an admin of a group above it cannot be given a direct role below `admin` in the subgroup, by a role change or by joining with an invite link.

A lower role stored before 1.2.2 stays as it is and still applies. The same goes for one that a later change leaves below the admin role, for example when a member with a lower role on a board is made an admin of its group, or when a board or a group is moved under the group. To clear it, raise it to `admin` or remove that direct membership.

## Collaborator and viewer

`collaborator` and `viewer` are valid at both the group and board level. As a group membership role, they're inherited by all boards within the group exactly like `admin` and `member`. An explicit `BoardMembership` overrides the inherited value for that specific board, except that it cannot be set below an inherited `admin` (see [Overrides](#overrides)).

## Visibility of descendant groups

Parent-group membership implies visibility into all descendant sub-groups and their boards. A user added to a parent group can:

- See descendant sub-groups listed under the parent (in the sidebar tree and the Group detail page)
- See and navigate to boards inside those sub-groups
- Have their effective role on those boards resolved by the inheritance rules above

**Watch out:** there's no way to grant membership on a parent group while hiding a specific sub-group from that member. If a sub-group holds content that shouldn't be visible to parent-group members, move it to a separate top-level group instead. This visibility model applies consistently across the sidebar, the Group detail page, and the `/api/v1/groups/{id}/subgroups/`, `/api/v1/groups/{id}/descendant-boards/` and `/api/v1/groups/{id}/descendant-boards/paged/` endpoints.
