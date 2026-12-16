"""List the people who lose the right to move a group under the 1.3 rule (#3180).

Before 1.3, an admin or the owner of a subgroup could change its ``parent``.
Since #3036 moving a group needs admin on its current parent chain (or
``can_access_all_content``); a top-level group is still moved by its own
admins. This command reads the groups and prints, for each subgroup, the
people who can still administer the group itself but would get ``403`` on a
move: its owner and its direct admins who hold no admin role on the parent
chain and no all-content access.

The verdict is not re-implemented here. Each person is judged by
``groups.serializers.check_parent_change``, the single source of the move
rules that the API and ``groups.moves.reparent_group`` use, so this list
cannot drift from what the API answers. The value passed is ``None`` (make it
top level): the authority check runs first for any change of parent.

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
from groups.serializers import _PARENT_CHAIN_RELATED, check_parent_change


def find_losses():
    """Return one dict per subgroup that has at least one person who lost the move right."""
    groups = (
        Group.objects.filter(parent__isnull=False)
        .select_related("owner", *_PARENT_CHAIN_RELATED)
        .order_by("id")
    )
    # Direct admins of every subgroup in one query, grouped in memory.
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
        # The owner can administer the group (and so reach the move check)
        # through their admin membership; an owner who is inactive is skipped.
        people = dict(admins_by_group.get(group.id, {}))
        if group.owner.is_active:
            people.setdefault(group.owner_id, group.owner)
        affected = []
        for user_id in sorted(people):
            user = people[user_id]
            try:
                check_parent_change(None, group, user)
            except PermissionDenied:
                affected.append(
                    {
                        "user_id": user.id,
                        "username": user.username,
                        "is_owner": user.id == group.owner_id,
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
        "Read-only. List the subgroup owners and admins who can no longer move their "
        "group because they are not admin on its parent chain (1.3 rule)."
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
                self.stdout.write(f"  user {person['user_id']} {person['username']} ({role})")
        self.stdout.write(f"{len(results)} group(s) affected.")
