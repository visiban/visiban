"""List active accounts that share one email address.

Sign-in by email needs an address that names exactly one active account
(``accounts.backends.resolve_login_user``); people on a shared address sign in
with their username. Sign-up, address changes and reactivation keep addresses
apart, but accounts stored earlier, or created by an operator command, can
still share one. Letter case is ignored, as at sign-in, and accounts with no
address or that are inactive are left out.

Read-only: it issues SELECTs only and writes nothing. It prints ids and
usernames, not the accounts' email field.
"""

import json

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand
from django.db.models import Count
from django.db.models.functions import Upper


def find_shared():
    """One list of ``{"user_id", "username"}`` per shared address, in id order."""
    active = (
        get_user_model()
        .objects.filter(is_active=True)
        .exclude(email="")
        # Upper, like the ``iexact`` lookups of the sign-in on PostgreSQL.
        .annotate(address=Upper("email"))
    )
    shared = (
        active.values("address").annotate(accounts=Count("pk")).filter(accounts__gt=1).order_by()
    )
    groups = {}
    rows = active.filter(address__in=shared.values("address")).order_by("pk")
    for pk, username, address in rows.values_list("pk", "username", "address"):
        groups.setdefault(address, []).append({"user_id": pk, "username": username})
    return list(groups.values())


class Command(BaseCommand):
    help = "Read-only. List active accounts that share one email address, by id and username."

    def add_arguments(self, parser):
        parser.add_argument(
            "--format", choices=["text", "json"], default="text", help="Output format (default: text)."
        )

    def handle(self, *args, **options):
        groups = find_shared()
        if options["format"] == "json":
            self.stdout.write(json.dumps([{"users": users} for users in groups], indent=2))
            return
        if not groups:
            self.stdout.write("No active accounts share an email address.")
            return
        for number, users in enumerate(groups, start=1):
            self.stdout.write(f"shared address {number}")
            for user in users:
                self.stdout.write(f"  user {user['user_id']} {user['username']}")
        self.stdout.write(f"{len(groups)} shared address(es).")
