"""Confirm one account's email address without a confirmation link (#3647).

For an install that requires confirmation and cannot deliver mail, or a person
whose link never arrives. It vouches for the address on the operator's word, so
each use is written to the admin action log.
"""

from django.core.management.base import BaseCommand, CommandError

from accounts.models import AdminActionLog, User, record_account_email_confirmed
from accounts.sign_in_confirmation import account_email_is_confirmed, confirm_account_email
from boards.notifications_email import drain_email_on_exit


class Command(BaseCommand):
    help = "Confirm an account's email address without a confirmation link"

    def add_arguments(self, parser):
        parser.add_argument("username", help="Username of the account")

    def handle(self, *args, **options):
        username = options["username"]
        try:
            user = User.objects.get(username__iexact=username)
        except User.DoesNotExist:
            raise CommandError(f'User "{username}" does not exist') from None

        if not (user.email or "").strip():
            raise CommandError(f'User "{username}" has no email address to confirm')
        if account_email_is_confirmed(user):
            self.stdout.write(f'The email address of "{username}" is already confirmed')
            return

        # A granted invite can notify people, and that mail leaves on a thread.
        with drain_email_on_exit(self.stderr):
            confirmed = confirm_account_email(
                user,
                on_confirmed=lambda: record_account_email_confirmed(
                    user, source=AdminActionLog.Source.CLI
                ),
            )
        if not confirmed:
            raise CommandError(
                f'The email address of "{username}" was not confirmed: another account has '
                "confirmed it, or the account changed in the meantime"
            )
        self.stdout.write(self.style.SUCCESS(f'Confirmed the email address of "{username}"'))
