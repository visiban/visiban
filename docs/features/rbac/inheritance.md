# Add someone once, get access everywhere below

<a id="group-inheritance"></a>

A user with a role in a parent group automatically has that same role on all sub-groups and boards within it.

**The big picture:** group roles are inherited through the group ancestry chain.

All four non-admin roles — `admin`, `member`, `collaborator`, and `viewer` — are valid at both the group and board level. An explicit `BoardMembership` record can override the inherited role for a specific board, except for group admins (see [Overrides](#overrides)).

## How it works

When resolving a user's effective role on a board, Visiban checks in this order:

1. Is the user a `site_admin`? → role is `site_admin`
2. Is the user the board owner? → role is `admin`
3. Is the user an `admin` of the board's group or of a group above it? → role is `admin`
4. Does an explicit `BoardMembership` record exist? → use that role
5. Look at the board's group and the groups above it (up to 6 levels) → use the highest `GroupMembership` role the user has there
6. No match found → access denied

The role is worked out from the memberships each time. Changing or removing a role on a parent group takes effect below it at once.

## Example

```
Acme Corp  (Alice = admin)
└── Engineering  (no explicit membership)
    └── Backend Team  (no explicit membership)
        └── Board: "Sprint 12"
```

Alice is an `admin` on "Sprint 12" because she is an admin of "Acme Corp", and an admin role reaches everything below it.

## Overrides

An explicit `BoardMembership` takes precedence over inherited group membership. It can raise a user's role on a specific board or narrow it — for example, a group `member` set as a `viewer` on one sensitive board.

*(1.3+)* The exception is a user who is an `admin` through the group (or a parent group). They are an admin of every board in it:

- Their direct role on the group's boards can't be set below `admin`.
- A lower direct role from before they became a group admin stays stored but has no effect. The board's member list shows them as an admin.
- If they stop being a group admin, that direct role applies again. Remove it to return them to the group role.

## Direct and inherited group roles

*(1.3+)* A person can hold a role on a group in two ways:

- **Inherited**: they have a membership on a parent group, and it flows down to every subgroup.
- **Direct**: they have a membership on this group itself. Direct roles flow down to its subgroups as inherited roles too.

The highest of these roles is the one in effect, on the group and on its boards. A direct role can raise what a person inherits and never lowers it:

- **Above the inherited role**: a `viewer` of Acme Corp who is a direct `member` of Engineering is a member there.
- **Below the inherited role**: a `member` of Acme Corp who is a direct `viewer` of Engineering is a member there too. The direct role stays stored and applies again if their role on Acme Corp is lowered or removed.

To narrow someone's access, change their role on the parent group, or move the subgroup out from under it. To narrow one board only, [set a direct role on that board](#overrides).

**Watch out:** a direct role can't be set below an inherited `admin` role. If Alice is an admin of Acme Corp, Visiban refuses to make her a direct `member` or `viewer` of Engineering, on a role change and on an invite link alike. An older direct role, or one a group move leaves below a newly inherited admin, stays stored with no effect.

There's no deny: a role on a parent group can't be blocked on one subgroup. To keep a subgroup away from a parent group's members, move it to a separate top-level group (see [Visibility of descendant groups](#visibility-of-descendant-groups)).

### The Access tab

Group admins see an **Access** tab on the group page (`?tab=access`). It lists everyone with access to the group:

- **Effective role**: the role in effect, with a note on a direct role that differs from the inherited one: "Raised here from Viewer" when it's higher, "Direct role here: Viewer" when it's lower and so not in effect.
- **Source**: a solid **Direct** badge, or a dashed **Inherited from** badge naming the granting group.
- **Action**: **Change role** on direct rows. An inherited row is changed on the group that grants it: it links there ("Change on Acme Corp"), or says "Ask an admin of Acme Corp" when you're not an admin of that group.

Filter the list to **Direct** or **Inherited** people, or search it by name.

The list loads 50 people at a time. Search and the filters cover only the people already loaded; while more remain, an empty result says "No match among the N loaded. Load more to search the rest."

If the first page can't be read, the tab says "Couldn't load people." with a **Retry** button.

People who aren't group admins see no Access tab. On the Groups page, the group's side panel tells them where their access comes from ("Access comes from Engineering") or that they're a direct member.

The **Subgroups** list on the tab marks each subgroup **Custom (+N direct)** or **Inherits**. A subgroup is custom only when it has direct roles that **raise** someone above what they inherit. A direct role that repeats an inherited one, such as the admin role a subgroup's creator gets, doesn't make it custom.

## Collaborator and viewer

`collaborator` and `viewer` are valid at both the group and board level. As a group membership role, they're inherited by all boards within the group exactly like `admin` and `member`. An explicit `BoardMembership` overrides the inherited value for that specific board, except for someone who is an admin through the group (see [Overrides](#overrides)).

## Visibility of descendant groups

Parent-group membership implies visibility into all descendant sub-groups and their boards. A user added to a parent group can:

- See descendant sub-groups listed under the parent (in the navigation drawer's group tree and the Group detail page)
- See and navigate to boards inside those sub-groups
- Have their effective role on those boards resolved by the inheritance rules above

**Watch out:** there's no way to grant membership on a parent group while hiding a specific sub-group from that member. If a sub-group holds content that shouldn't be visible to parent-group members, move it to a separate top-level group instead. This visibility model applies consistently across the navigation drawer, the Group detail page, and the `/api/v1/groups/{id}/subgroups/`, `/api/v1/groups/{id}/descendant-boards/` and `/api/v1/groups/{id}/descendant-boards/paged/` endpoints.
