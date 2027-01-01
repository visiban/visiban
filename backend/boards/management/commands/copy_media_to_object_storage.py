"""Copy attachment files from the local media directory to the bucket (#1466).

Run it before the switch to ``MEDIA_STORAGE=s3`` (set the ``MEDIA_S3_*`` values
first), and once more after it for files uploaded in between. See ADR 0035.

- **It checks the bucket first**, in a dry run too: it writes, reads and deletes
  one small object and asks for one that does not exist. That makes it the setup
  check for the bucket, the keys and the permissions.
- **Dry run by default.** Without ``--yes`` it copies no attachment.
- **Only files a card attachment names**, under the same key, so no database row
  changes. A file already in the bucket with the same contents is skipped, so an
  interrupted copy can be run again. Same size is not enough: a local name can be
  reused after a delete, by a file on another board. Where a store's ETag is not
  the MD5 of the bytes, the file is copied again.
- **Local files are never deleted.**
- **No paths by default.** File names can carry a user's original upload name,
  so they are printed only at ``--verbosity 2``.

Usage::

    python manage.py copy_media_to_object_storage
    python manage.py copy_media_to_object_storage --yes
"""

import hashlib
import secrets

from django.conf import settings
from django.core.files.base import ContentFile
from django.core.files.storage import FileSystemStorage
from django.core.management.base import BaseCommand, CommandError

from boards.models import CardAttachment
from visiban.media_storage import MediaStorageUnavailable, S3MediaStorage

_PROBE_BYTES = b"visiban storage check"


def _is_attachment_name(name):
    """The same test ``remove_file_of_deleted_attachment`` and ``ServeMediaView`` use."""
    return name.startswith("attachments/") and ".." not in name.split("/")


class Command(BaseCommand):
    help = "Copy attachment files from the local media directory to the S3 bucket (dry run unless --yes)."

    def add_arguments(self, parser):
        parser.add_argument("--yes", action="store_true", help="Copy the files instead of only reporting them.")

    def handle(self, *args, **options):
        if not settings.MEDIA_S3_BUCKET:
            raise CommandError("Set MEDIA_S3_BUCKET (and the other MEDIA_S3_* values) first.")
        # Always these two, whatever MEDIA_STORAGE says: the command runs on both
        # sides of the switch.
        source, target = FileSystemStorage(), S3MediaStorage()
        self._probe(target)
        self.stdout.write("Bucket check passed: write, read, missing file and delete.")

        copied = present = missing = failed = ignored = 0
        names = CardAttachment.objects.exclude(file="").order_by("file").values_list("file", flat=True).distinct()
        for name in names.iterator():
            if not _is_attachment_name(name):
                ignored += 1
                continue
            try:
                stored_size = self._size(target, name)
                local_size = self._size(source, name)
                if stored_size is not None and (
                    local_size is None or (local_size == stored_size and self._same(source, target, name))
                ):
                    present += 1
                    continue
                if local_size is None:
                    missing += 1
                    self._detail(options, "missing", name)
                    continue
                if options["yes"]:
                    with source.open(name, "rb") as fh:
                        target.write_exact(name, fh)
            except MediaStorageUnavailable as exc:
                raise CommandError(
                    f"The bucket refused a request or did not answer ({exc.reason}), after {copied} files. "
                    "Nothing local was changed; run the command again."
                ) from None
            except OSError as exc:
                failed += 1
                self.stderr.write(f"failed to read a local file: {type(exc).__name__}")
                self._detail(options, "failed", name)
                continue
            copied += 1
            self._detail(options, "copied" if options["yes"] else "would copy", name)

        verb = f"{copied} copied" if options["yes"] else f"{copied} would be copied (rerun with --yes)"
        self.stdout.write(
            f"Attachment files: {verb}; {present} already in the bucket; "
            f"{missing} missing from both places."
        )
        if ignored:
            self.stdout.write(f"{ignored} names are outside attachments/ and were left alone.")
        if failed:
            raise CommandError(f"{failed} local files could not be read.")

    def _detail(self, options, verb, name):
        if options["verbosity"] >= 2:
            self.stdout.write(f"{verb} {name}")

    @staticmethod
    def _same(source, target, name):
        digest = hashlib.md5(usedforsecurity=False)
        with source.open(name, "rb") as fh:
            for chunk in fh.chunks():
                digest.update(chunk)
        return target.etag(name) == digest.hexdigest()

    @staticmethod
    def _size(storage, name):
        try:
            return storage.size(name)
        except FileNotFoundError:
            return None

    @staticmethod
    def _probe(target):
        """Write, read, miss and delete one object, naming the step that failed."""
        # Directly under attachments/: inside the documented permissions, and
        # outside the <year>/<month>/ tree that purge_orphaned_attachments walks.
        name = f"attachments/visiban-check-{secrets.token_hex(16)}"
        step = "writing a file"
        try:
            target.write_exact(name, ContentFile(_PROBE_BYTES))
            step = "reading a file"
            with target.open(name, "rb") as fh:
                if fh.read() != _PROBE_BYTES:
                    raise CommandError("Bucket check failed while reading a file: the contents differ.")
            step = "asking for a missing file (this needs permission to list the bucket)"
            if target.exists(f"{name}-missing"):
                raise CommandError("Bucket check failed: a file that was never written is reported as present.")
            step = "deleting a file"
            target.delete(name)
            if target.exists(name):
                raise CommandError("Bucket check failed: a deleted file is still there.")
        except MediaStorageUnavailable as exc:
            raise CommandError(f"Bucket check failed while {step}: {exc.reason}.") from None
        except FileNotFoundError:
            raise CommandError(f"Bucket check failed while {step}: the bucket or the file was not found.") from None
