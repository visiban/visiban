"""Attachments in an S3-compatible bucket (#1466, ADR 0035).

Used only when ``MEDIA_STORAGE=s3``. Three rules shape this module:

- **Clients only ever receive ``/media/`` URLs.** :meth:`S3MediaStorage.url`
  returns Visiban's own route and nothing here presigns, so ``ServeMediaView``
  checks board membership on every download and no bucket, endpoint or key
  reaches a client (security invariant Rule 34).
- **No bucket error leaves this module as it is.** botocore puts the endpoint,
  the bucket and sometimes the key name in its messages. A missing object becomes
  ``FileNotFoundError``; everything else becomes :class:`MediaStorageUnavailable`
  with a fixed message, and only the error class and the S3 code are logged.
  The client libraries' own loggers are silenced in ``settings.LOGGING``.
- **boto3 is imported only when a client is built**, so an install on local
  disk never pays for it (about 75 MB of memory per process).
"""

from __future__ import annotations

import logging
import posixpath
import re
import secrets
import threading
import time
from urllib.parse import urljoin

from django.conf import settings
from django.core.exceptions import SuspiciousFileOperation
from django.core.files.base import ContentFile
from django.core.files.storage import Storage
from django.utils.encoding import filepath_to_uri

from visiban import tls_trust

logger = logging.getLogger("visiban.media_storage")

UNAVAILABLE_MESSAGE = "File storage is not available right now. Try again in a moment."

# After a connection failure, refuse at once for this long. Deleting a board
# with 1,000 files during an outage would otherwise wait for a timeout per file.
FAIL_FAST_SECONDS = 10

_CONNECT_TIMEOUT_SECONDS = 3
_READ_TIMEOUT_SECONDS = 20
_TOTAL_ATTEMPTS = 2  # the first try plus one retry
# Under ASGI every request has its own thread, so size the pool for a burst.
_MAX_POOL_CONNECTIONS = 50

_MISSING_CODES = {"404", "NoSuchKey", "NotFound"}
_SAFE_CODE = re.compile(r"[A-Za-z0-9._-]{1,64}")


class MediaStorageUnavailable(OSError):
    """The bucket could not be used; ``api_exception_handler`` answers 503.

    An ``OSError`` so callers that already tolerate a failing disk keep working.
    The message is fixed. ``reason`` is the error class and the S3 code, safe to
    log or to print to an operator.
    """

    def __init__(self, reason: str = "unavailable"):
        super().__init__(UNAVAILABLE_MESSAGE)
        self.reason = reason


def build_client():
    """A boto3 S3 client from the ``MEDIA_S3_*`` settings. Makes no request."""
    import boto3
    from botocore.config import Config

    return boto3.session.Session().client(
        "s3",
        region_name=settings.MEDIA_S3_REGION,
        endpoint_url=settings.MEDIA_S3_ENDPOINT_URL or None,
        # Neither key set: botocore's default chain (IRSA, Pod Identity, instance role).
        aws_access_key_id=settings.MEDIA_S3_ACCESS_KEY_ID or None,
        aws_secret_access_key=settings.MEDIA_S3_SECRET_ACCESS_KEY or None,
        # Explicit, so a stray AWS_CA_BUNDLE cannot replace the public roots (Rule 22).
        verify=tls_trust.combined_bundle_path() or True,
        config=Config(
            connect_timeout=_CONNECT_TIMEOUT_SECONDS,
            read_timeout=_READ_TIMEOUT_SECONDS,
            retries={"total_max_attempts": _TOTAL_ATTEMPTS, "mode": "standard"},
            max_pool_connections=_MAX_POOL_CONNECTIONS,
            # The newer "when_supported" default sends checksum headers that
            # some S3-compatible stores refuse.
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
            # Only MEDIA_S3_ENDPOINT_URL decides where files go.
            ignore_configured_endpoint_urls=True,
        ),
    )


class S3MediaStorage(Storage):
    """Django storage over one bucket.

    ``default_storage`` is one instance per process, so the client, which is
    thread-safe but slow to build, is built once on first use and shared.
    """

    def __init__(self):
        self._client = None
        self._client_lock = threading.Lock()
        self._refuse_until = 0.0

    # -- calls and errors ---------------------------------------------------

    def _get_client(self):
        with self._client_lock:
            if self._client is None:
                self._client = build_client()
            return self._client

    def _call(self, operation, run, *, fail_fast=True):
        """``run(client, bucket)``, with every failure translated.

        ``except Exception`` on purpose: whatever botocore or urllib3 raises may
        carry the endpoint or the key, so none of it may pass. The new exception
        is raised outside the ``except`` block so it has no ``__context__`` for
        an error reporter to walk back to the original.
        """
        if fail_fast and time.monotonic() < self._refuse_until:
            raise MediaStorageUnavailable("fail_fast")
        try:
            return run(self._get_client(), settings.MEDIA_S3_BUCKET)
        except Exception as exc:
            failure = self._translate(operation, exc)
        raise failure

    def _translate(self, operation, exc):
        from botocore import exceptions as boto_errors

        reason = type(exc).__name__
        if isinstance(exc, boto_errors.ClientError):
            code = str(exc.response.get("Error", {}).get("Code", ""))
            if code in _MISSING_CODES:
                return FileNotFoundError("The stored file does not exist.")
            # Not the class name: botocore makes a subclass for some codes.
            reason = f"ClientError/{code if _SAFE_CODE.fullmatch(code) else 'unknown'}"
        elif isinstance(exc, (boto_errors.ConnectionError, boto_errors.HTTPClientError)):
            self._refuse_until = time.monotonic() + FAIL_FAST_SECONDS
        elif isinstance(exc, boto_errors.NoCredentialsError):
            # The chain is read once, when the client is built. Rebuild, so a
            # metadata service that was briefly away does not need a restart.
            with self._client_lock:
                self._client = None
            self._refuse_until = time.monotonic() + FAIL_FAST_SECONDS
        logger.warning("Media storage %s failed: %s", operation, reason)
        return MediaStorageUnavailable(reason)

    @staticmethod
    def _key(name):
        """``name`` as an object key. Names come from database rows, never a request."""
        key = str(name).replace("\\", "/")
        if not key or key.startswith("/") or ".." in key.split("/"):
            raise SuspiciousFileOperation("Invalid stored file name.")
        return key

    def _head(self, name):
        key = self._key(name)
        return self._call("head", lambda client, bucket: client.head_object(Bucket=bucket, Key=key))

    # -- the Storage API ----------------------------------------------------

    def get_available_name(self, name, max_length=None):
        """A random key in ``name``'s directory, whatever ``name`` is.

        S3 has no exclusive create. Checking for a free name and then writing it
        would let two uploads of ``report.pdf`` on different boards take the same
        key, and the members of one board would read the other's file. It also
        keeps user file names out of bucket logs.
        """
        directory = posixpath.dirname(str(name).replace("\\", "/"))
        key = posixpath.join(directory, secrets.token_hex(16))
        if max_length is not None and len(key) > max_length:
            raise SuspiciousFileOperation("The storage path is too long for the field.")
        return key

    def _save(self, name, content):
        return self.write_exact(name, content)

    def write_exact(self, name, content):
        """Write ``content`` at exactly ``name``, replacing any object there.

        ``save()`` always picks a random key; the copy command needs the key the
        database already names.
        """
        key = self._key(name)
        data = b"".join(c.encode() if isinstance(c, str) else c for c in content.chunks())
        # The type and disposition are what a browser would get if the bucket were
        # ever made public by mistake: a download, never a page (Rule 31).
        self._call("put", lambda client, bucket: client.put_object(
            Bucket=bucket, Key=key, Body=data,
            ContentType="application/octet-stream", ContentDisposition="attachment",
        ))
        return key

    def _open(self, name, mode="rb"):
        """The whole object, read before returning.

        A failure half way through is then an error the caller sees, not a
        truncated file under a 200.
        """
        if mode != "rb":
            raise ValueError("Files in object storage can only be opened for reading ('rb').")
        key = self._key(name)

        def read(client, bucket):
            body = client.get_object(Bucket=bucket, Key=key)["Body"]
            try:
                return body.read()
            finally:
                body.close()

        return ContentFile(self._call("get", read), name=key)

    def delete(self, name, *, fail_fast=True):
        """``fail_fast=False`` tries the store even just after a connection failure.

        For cleaning up after that very failure; the caller stops at the first
        error, so an outage costs one call and not one per file.
        """
        key = self._key(name)
        self._call(
            "delete", lambda client, bucket: client.delete_object(Bucket=bucket, Key=key), fail_fast=fail_fast,
        )

    def exists(self, name):
        try:
            self._head(name)
        except FileNotFoundError:
            return False
        return True

    def size(self, name):
        return self._head(name)["ContentLength"]

    def etag(self, name):
        """The object's ETag without quotes: the MD5 of its bytes for a plain put on most stores."""
        return str(self._head(name).get("ETag", "")).strip('"')

    def get_modified_time(self, name):
        return self._head(name)["LastModified"]

    def listdir(self, path):
        """``(directories, files)`` directly under ``path``, over every result page."""
        prefix = f"{self._key(path).rstrip('/')}/"

        def read(client, bucket):
            directories, files = [], []
            pages = client.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=prefix, Delimiter="/")
            for page in pages:
                directories += [p["Prefix"][len(prefix):].rstrip("/") for p in page.get("CommonPrefixes", [])]
                # A zero-byte "folder" object some consoles create is the prefix itself.
                files += [o["Key"][len(prefix):] for o in page.get("Contents", []) if o["Key"] != prefix]
            return directories, files

        return self._call("list", read)

    def url(self, name):
        """Visiban's own ``/media/`` route, the same as local storage gives. Never the bucket."""
        return urljoin(settings.MEDIA_URL, filepath_to_uri(self._key(name)))
