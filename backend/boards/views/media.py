"""ServeMediaView — authenticated media serving with board-membership checks."""

from urllib.parse import quote

from django.conf import settings as django_settings
from django.http import HttpResponse
from django.utils.http import content_disposition_header
from rest_framework.permissions import IsAuthenticated
from rest_framework.views import APIView

from accounts.permissions import TokenHasScope
from visiban.permissions import (
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
)
from ..models import CardAttachment
from ..permissions import get_board_role
from .cards import _sanitize_attachment_filename

# The only files shown inline, by the stored name's extension. Spelled out
# rather than read from ``mimetypes``: the official image has no
# /etc/mime.types, so Python 3.12 does not know ``.webp`` there (#3594).
_INLINE_TYPES_BY_EXTENSION = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".jfif": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
}


class ServeMediaView(APIView):
    """Serve uploaded attachment files with authentication and board-membership checks.

    Django authenticates the request and confirms board membership, then either
    delegates the actual file transfer to Nginx via X-Accel-Redirect (zero Python
    I/O overhead — used when ``USE_X_ACCEL_REDIRECT`` is true) or streams the
    bytes directly via FileResponse (used in development and on the Helm chart,
    where the Nginx pod does not mount the media PVC). With ``MEDIA_STORAGE=s3``
    Django reads the file from the bucket and sends it itself.

    This replaces the unauthenticated /media/ Nginx proxy — see nginx/app.conf.template.
    Any request that reaches this view but cannot be matched to a known attachment
    (deleted, never existed, or path tampered) receives 404, not 403, to avoid
    leaking whether a path is a valid attachment.
    """

    permission_classes = [
        IsAuthenticated,
        MustNotHavePendingPasswordChange,
        MustNotHavePendingUsernameChange,
        TokenHasScope,
    ]

    def finalize_response(self, request, response, *args, **kwargs):
        # Attachments are per-user content behind a static-looking URL, so no
        # cache (shared or browser) may keep any answer from this view. nginx
        # passes Cache-Control through an X-Accel-Redirect; it drops Vary.
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "private, no-store"
        return response

    def get(self, request, path):
        # FileField has no uniqueness guarantee, so duplicate stored paths can
        # exist (e.g. via Django admin); .get() would raise
        # MultipleObjectsReturned (HTTP 500, #1945). Walk the matching rows in
        # pk order and serve the first one the requester holds a role on: every
        # row names this same file, so a member of any owning board may read it,
        # and the role check always runs against the row actually served.
        # Non-members of every matching board get the same 404 as a missing
        # path (not 403) so a valid attachment path is never confirmed.
        from django.http import Http404

        attachment = None
        for candidate in (
            CardAttachment.objects
            .select_related("card__board")
            .filter(file=path)
            .order_by("pk")
        ):
            if get_board_role(request.user, candidate.card.board):
                attachment = candidate
                break
        if attachment is None:
            raise Http404

        # The type comes from the stored filename, not the URL path. Only the
        # image types below are shown inline; every other file is sent as an
        # opaque download whatever its name says (#372, #3594). This also
        # covers files stored before uploads checked the extension, and does
        # not depend on a CSP header, which the X-Accel path does not keep.
        dot = attachment.filename.rfind(".")
        extension = attachment.filename[dot:].lower() if dot != -1 else ""
        content_type = _INLINE_TYPES_BY_EXTENSION.get(extension)
        inline = content_type is not None
        if not inline:
            content_type = "application/octet-stream"
        # content_disposition_header encodes a non-ASCII name inside the
        # filename parameter, so the disposition itself stays readable.
        # Re-sanitized on serve for rows written before upload sanitization.
        disposition = content_disposition_header(
            not inline, _sanitize_attachment_filename(attachment.filename),
        )

        if django_settings.MEDIA_STORAGE == "s3":
            # Before the X-Accel check: Nginx has no file to send (#1466). Read
            # whole, never streamed or redirected, so access is checked on every
            # download, no bucket URL reaches the client, and an outage is a
            # clean 503 (``api_exception_handler``) instead of a cut-off 200.
            # The prefix is the one the bucket permissions are limited to.
            if not path.startswith("attachments/") or ".." in path.split("/"):
                raise Http404
            try:
                with attachment.file.storage.open(path, "rb") as fh:
                    data = fh.read()
            except FileNotFoundError:
                raise Http404
            resp = HttpResponse(data, content_type=content_type)
            resp["Content-Disposition"] = disposition
            return resp

        if not getattr(django_settings, "USE_X_ACCEL_REDIRECT", not django_settings.DEBUG):
            # Stream the file body through Django when X-Accel-Redirect is
            # disabled — used in development and on Helm deployments where the
            # frontend Nginx pod does not mount the media PVC.
            from django.http import FileResponse, Http404
            import os
            # Defense-in-depth: the CardAttachment lookup above already binds
            # `path` to a DB row so an attacker cannot request arbitrary files,
            # but resolve and verify the path is contained within MEDIA_ROOT
            # before opening so a future regression in upload sanitization
            # cannot escalate into a read primitive.
            media_root = os.path.realpath(django_settings.MEDIA_ROOT)
            resolved = os.path.realpath(os.path.join(media_root, path))
            if os.path.commonpath([media_root, resolved]) != media_root:
                raise Http404
            try:
                fh = open(resolved, "rb")
            except FileNotFoundError:
                # The row exists but its file does not: e.g. the public demo's
                # seed runs in its own pod, so a seeded attachment has no file on
                # the serving pod (#1180), or a media volume was lost. A missing
                # file is a 404, not an unhandled 500.
                raise Http404
            resp = FileResponse(fh, content_type=content_type)
            resp["Content-Disposition"] = disposition
            return resp

        # Defense-in-depth: mirror the FileResponse branch's containment check so
        # the path handed to Nginx via X-Accel-Redirect cannot escape MEDIA_ROOT
        # (e.g. via a `..` segment) if upload-time sanitization ever regresses.
        # `path` is bound to a CardAttachment row above, so this is belt-and-braces.
        import os
        from django.http import Http404
        media_root = os.path.realpath(django_settings.MEDIA_ROOT)
        resolved = os.path.realpath(os.path.join(media_root, path))
        if os.path.commonpath([media_root, resolved]) != media_root:
            raise Http404

        response = HttpResponse()
        # Percent-encoded: a header value outside latin-1 would be MIME-encoded
        # by Django. Nginx decodes the URI before it opens the file.
        response["X-Accel-Redirect"] = f"/protected-media/{quote(path)}"
        response["Content-Type"] = content_type
        response["Content-Disposition"] = disposition
        return response
