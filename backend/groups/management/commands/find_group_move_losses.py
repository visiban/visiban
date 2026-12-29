"""List the people who lose the right to move a group under the 1.3 rule (#3180).

Before 1.3, an admin or the owner of a subgroup could change its ``parent``.
Since #3036 and #3605 a move is decided by the admins above every group that
loses the subgroup: admin on a group that stays above it, or on its top-level
group when none does (or ``can_access_all_content``); a top-level group is
still moved by its own admins. This command reads the groups and prints, for
each subgroup, the people who can still administer it but would get ``403`` on
moving it out of its whole tree: its owner, its direct admins, and the admins
of the groups between it and the top-level group, when they hold no admin role
on the top-level group and no all-content access.

Some of them keep a part of the right: an admin of a group in between may
still move the subgroup to another place inside that group. ``moves_within``
names the highest such group, and is null for a person who may not move the
subgroup at all.

The same people get ``403`` when they take a board out of the subgroup and its
whole tree, or delete the subgroup while it holds boards.

The verdict is not re-implemented here. Each person is judged by
``groups.serializers.check_parent_change``, the single source of the move
rules that the API and ``groups.moves.reparent_group`` use, so this list
cannot drift from what the API answers. The value passed is ``None`` (make it
top level), the change that leaves the whole tree.

An active owner is always listed when the rule denies them, even if their
admin membership row is gone: that errs toward over-reporting, never
under-reporting. An inactive owner is skipped.

Read-only: it issues SELECTs only and writes nothing. It prints ids and
usernames, never email addresses.
"""

import json

from django.core.management.base import BaseCommand
from rest_framework.exceptions import PermissionDenied

from groups.models import Group, GroupMembership
from groups.serializers import _PARENT_CHAIN_RELATED, _ancestor_chain, check_parent_change


def find_losses():
    """Return one dict per subgroup that has at least one person who lost the move right."""
    groups = (
        Group.objects.filter(parent__isnull=False)
        .select_related("owner", *_PARENT_CHAIN_RELATED)
        .order_by("id")
    )
    # Direct admins of every subgroup in one query, grouped in memory. Those of
    # a top-level group are not read: they keep the right for its whole tree.
    admins_by_group = {}
    admin_rows = (
        GroupMembership.objects.filter(
            group__parent__isnull=False, role=GroupMembership.Role.ADMIN, user__is_active=True
        )
        .select_related("user")
        .order_by("user_id")
    )
    for row in admin_rows:
        admins_by_group.setdefault(row.group_id, {})[row.user_id] = row.user

    results = []
    for group in groups:
        # Subgroups above this one, nearest first: their admins administer it too.
        between = [g for g in _ancestor_chain(group.parent)[0] if g.parent_id is not None]
        people = {}
        moves_within = {}
        for ancestor in between:
            for user_id, user in admins_by_group.get(ancestor.id, {}).items():
                people[user_id] = user
                moves_within[user_id] = ancestor
        # The owner can administer the group (and so reach the move check)
        # through their admin membership; an owner who is inactive is skipped.
        people.update(admins_by_group.get(group.id, {}))
        if group.owner.is_active:
            people.setdefault(group.owner_id, group.owner)
        affected = []
        for user_id in sorted(people):
            user = people[user_id]
            try:
                check_parent_change(None, group, user)
            except PermissionDenied:
                within = moves_within.get(user_id)
                affected.append(
                    {
                        "user_id": user.id,
                        "username": user.username,
                        "is_owner": user.id == group.owner_id,
                        "moves_within": {"id": within.id, "name": within.name} if within else None,
                    }
                )
        if affected:
            results.append(
                {
                    "group_id": group.id,
                    "group_name": group.name,
                    "parent_id": group.parent_id,
                    "parent_name": group.parent.name,
                    "users": affected,
                }
            )
    return results


class Command(BaseCommand):
    help = (
        "Read-only. List the people who administer a subgroup but can no longer move it out "
        "of its tree because they are not admin on its top-level group (1.3 rule)."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--format", choices=["text", "json"], default="text", help="Output format (default: text)."
        )

    def handle(self, *args, **options):
        results = find_losses()
        if options["format"] == "json":
            self.stdout.write(json.dumps(results, indent=2))
            return
        if not results:
            self.stdout.write("No group has a person who loses the move right.")
            return
        for entry in results:
            self.stdout.write(
                f"group {entry['group_id']} {entry['group_name']!r} "
                f"(parent {entry['parent_id']} {entry['parent_name']!r})"
            )
            for person in entry["users"]:
                role = "owner" if person["is_owner"] else "admin"
                within = person["moves_within"]
                keeps = f", may still move it within group {within['id']} {within['name']!r}" if within else ""
                self.stdout.write(f"  user {person['user_id']} {person['username']} ({role}{keeps})")
        self.stdout.write(f"{len(results)} group(s) affected.")
