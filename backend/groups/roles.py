"""The one rule for the role a group chain gives a person.

A person can hold a membership on a group and on any of its ancestors. The role
in effect is the **highest** of them: a membership on a subgroup adds to what
the parents give and never takes from it. There is no deny on a subgroup.

Nothing is stored. Every reader works the role out from the membership rows as
they are, so lowering or removing one row takes effect at once and the next
highest row decides.

Pure functions over ids and role strings, so the callers keep their own way of
loading rows (one board, many boards, a predicted chain) and share only the
rule. ``groups.counts`` states the same rule in SQL.
"""

#: Group roles, higher grants more. The group half of ``boards.invites.ROLE_RANK``.
#: A stored role that is not a key here is outside the enum and grants nothing.
GROUP_ROLE_RANK = {
    "viewer": 1,
    "collaborator": 2,
    "member": 3,
    "admin": 4,
}


def highest_group_role(chain_ids, roles_by_group):
    """Return ``(role, group_id)`` of the membership in effect, or ``(None, None)``.

    *chain_ids* is ordered nearest first: a group, then its ancestors.
    *roles_by_group* maps group id to one person's stored role there. Equal
    roles resolve to the nearest group, which is the one reported as the
    source. A role outside the enum is skipped, so a malformed row neither
    grants access nor hides a valid row elsewhere in the chain.
    """
    best_role, best_group, best_rank = None, None, 0
    for group_id in chain_ids:
        role = roles_by_group.get(group_id)
        if role in GROUP_ROLE_RANK and GROUP_ROLE_RANK[role] > best_rank:
            best_role, best_group, best_rank = role, group_id, GROUP_ROLE_RANK[role]
    return best_role, best_group
