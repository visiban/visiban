# Add someone once, get access everywhere below

<a id="group-inheritance"></a>

A user with a role in a parent group automatically has that same role on all sub-groups and boards within it.

**Why it matters:** Add someone to a parent group once, and they get the right access everywhere below it, with no per-board setup.

**The big picture:** group roles are inherited through the group ancestry chain.

All four non-admin roles — `admin`, `member`, `collaborator`, and `viewer` — are valid at both the group and board level. An explicit `BoardMembership` record can override the inherited role for a specific board (see [Overrides](#overrides)).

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

An explicit `BoardMembership` takes precedence over inherited group membership. It can raise a user's role on a specific board or narrow it — for example, a group `member` set as a `viewer` on one sensitive board.

*(1.3+)* The exception is a user who is an `admin` through the group (or a parent group): their direct role on the group's boards can't be set below `admin`. Remove their direct membership to return them to the group role, or change their group role.

## Direct and inherited group roles

*(1.3+)* A person can hold a role on a group in two ways:

- **Inherited**: they have a membership on a parent group, and it flows down to every subgroup.
- **Direct**: they have a membership on this group itself. Direct roles flow down to its subgroups as inherited roles too.

The nearest membership wins on boards, so a direct role decides what a person sees on the group's boards, whether it's higher or lower than what they inherit:

- **Raised here**: a direct role above the inherited one, for example a `viewer` of Acme Corp who is a direct `member` of Engineering.
- **Lowered here**: a direct role below an inherited `member`, `collaborator` or `viewer` role, for example a `member` of Acme Corp who is a direct `viewer` of Engineering.

**Watch out:** a direct role can't be set below an inherited `admin` role. If Alice is an admin of Acme Corp, Visiban refuses to make her a direct `member` or `viewer` of Engineering, on a role change and on an invite link alike.

To narrow her access, change her role on Acme Corp, or move Engineering out from under Acme Corp. A move can leave an older direct role below a newly inherited admin; Visiban leaves that row as it is.

There's no deny: a role on a parent group can't be blocked on one subgroup. To keep a subgroup away from a parent group's members, move it to a separate top-level group (see [Visibility of descendant groups](#visibility-of-descendant-groups)).

### The Access tab

Group admins see an **Access** tab on the group page (`?tab=access`). It lists everyone with access to the group:

- **Role**: the role in effect, with a "raised here" or "lowered here" note on a direct role that differs from the inherited one.
- **Source**: a solid **Direct** badge, or a dashed **Inherited from** badge naming the granting group.
- **Action**: **Change role** on direct rows. An inherited row is changed on the group that grants it: it links there ("Change on Acme Corp"), or says "Ask an admin of Acme Corp" when you're not an admin of that group.

Filter the list to **Direct** or **Inherited** people, or search it by name.

The list loads 50 people at a time. Search and the filters cover only the people already loaded; while more remain, an empty result says "No match among the N loaded. Load more to search the rest."

If the first page can't be read, the tab says "Couldn't load people." with a **Retry** button.

People who aren't group admins see no Access tab. On the Groups page, the group's side panel tells them where their access comes from ("Access comes from Engineering") or that they're a direct member.

The **Subgroups** list on the tab marks each subgroup **Custom (+N direct)** or **Inherits**. A subgroup is custom only when it has direct roles that **raise** someone above what they inherit. A direct role that repeats an inherited one, such as the admin role a subgroup's creator gets, doesn't make it custom.

## Collaborator and viewer

`collaborator` and `viewer` are valid at both the group and board level. As a group membership role, they're inherited by all boards within the group exactly like `admin` and `member`. An explicit `BoardMembership` overrides the inherited value for that specific board, except that it can't be set below `admin` for someone who is an admin through the group (see [Overrides](#overrides)).

## Visibility of descendant groups

Parent-group membership implies visibility into all descendant sub-groups and their boards. A user added to a parent group can:

- See descendant sub-groups listed under the parent (in the navigation drawer's group tree and the Group detail page)
- See and navigate to boards inside those sub-groups
- Have their effective role on those boards resolved by the inheritance rules above

**Watch out:** there's no way to grant membership on a parent group while hiding a specific sub-group from that member. If a sub-group holds content that shouldn't be visible to parent-group members, move it to a separate top-level group instead. This visibility model applies consistently across the navigation drawer, the Group detail page, and the `/api/v1/groups/{id}/subgroups/`, `/api/v1/groups/{id}/descendant-boards/` and `/api/v1/groups/{id}/descendant-boards/paged/` endpoints.
