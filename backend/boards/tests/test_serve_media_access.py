"""Tests for ServeMediaView non-member access and path traversal (#411).

ServeMediaView must:
1. Reject non-members with 404 (not 403, to avoid leaking file existence).
2. Reject path traversal attempts.
3. Allow board members to access their board's attachments.
4. Honor USE_X_ACCEL_REDIRECT — when false, stream the body via FileResponse;
   when true, emit X-Accel-Redirect for Nginx.
"""
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, CardAttachment, Column, Swimlane


def _make_board(owner, name="Board"):
    board = Board.objects.create(name=name, owner=owner)
    BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
    col = Column.objects.create(board=board, name="Backlog", position=0, allow_card_creation=True)
    swim = Swimlane.objects.create(board=board, name="General", position=0)
    return board, col, swim


class ServeMediaNonMemberTests(TestCase):
    """Covers #411: non-member cannot access board attachments."""

    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.non_member = User.objects.create_user(username="outsider", password="pass")
        self.board, self.col, self.swim = _make_board(self.owner)
        self.card = Card.objects.create(
            board=self.board, column=self.col, swimlane=self.swim,
            title="Card", priority="medium", position=0, created_by=self.owner,
        )
        f = SimpleUploadedFile("secret.pdf", b"%PDF-1.4 secret data", content_type="application/pdf")
        self.attachment = CardAttachment.objects.create(
            card=self.card, file=f, filename="secret.pdf", size=20, uploaded_by=self.owner,
        )
        self.client = APIClient()

    def test_non_member_gets_404(self):
        """A non-member must receive 404, not 403, to avoid confirming
        that the file path is a valid attachment (IDOR prevention)."""
        self.client.force_authenticate(self.non_member)
        r = self.client.get(f"/media/{self.attachment.file.name}")
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)

    def test_unauthenticated_gets_401(self):
        """Unauthenticated requests must be rejected."""
        anon = APIClient()
        r = anon.get(f"/media/{self.attachment.file.name}")
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_board_member_can_access(self):
        """A board member should be able to access the attachment."""
        self.client.force_authenticate(self.owner)
        r = self.client.get(f"/media/{self.attachment.file.name}")
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_member_of_different_board_gets_404(self):
        """A member of a different board cannot access this board's attachments."""
        other_owner = User.objects.create_user(username="other_owner", password="pass")
        other_board, _, _ = _make_board(other_owner, "Other Board")
        # other_owner is a member of other_board but not self.board
        self.client.force_authenticate(other_owner)
        r = self.client.get(f"/media/{self.attachment.file.name}")
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)


class ServeMediaPathTraversalTests(TestCase):
    """Covers #411: path traversal attempts must be rejected."""

    def setUp(self):
        self.owner = User.objects.create_user(username="owner_pt", password="pass")
        self.board, self.col, self.swim = _make_board(self.owner)
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    def test_dot_dot_slash_returns_404(self):
        """Path traversal with ../ must not serve files outside the media root."""
        r = self.client.get("/media/../etc/passwd")
        self.assertIn(r.status_code, [status.HTTP_400_BAD_REQUEST, status.HTTP_404_NOT_FOUND])

    def test_encoded_dot_dot_returns_404(self):
        """URL-encoded path traversal (..%2F) must also be rejected."""
        r = self.client.get("/media/..%2F..%2Fetc%2Fpasswd")
        self.assertIn(r.status_code, [status.HTTP_400_BAD_REQUEST, status.HTTP_404_NOT_FOUND])

    def test_nonexistent_file_returns_404(self):
        """A file path that does not match any attachment returns 404."""
        r = self.client.get("/media/attachments/nonexistent-file.pdf")
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)

    def test_absolute_path_returns_404(self):
        """An absolute path in the URL must not bypass the media root."""
        r = self.client.get("/media//etc/passwd")
        self.assertIn(r.status_code, [status.HTTP_400_BAD_REQUEST, status.HTTP_404_NOT_FOUND])


class ServeMediaContentDispositionTests(TestCase):
    """ServeMediaView must force-download non-image files to prevent stored XSS (#588).

    Only known-safe image types (JPEG, PNG, GIF, WebP) are served inline.
    All other types — including text/plain — must carry Content-Disposition: attachment
    so browsers download rather than render them.
    """

    def setUp(self):
        self.owner = User.objects.create_user(username="owner_cd", password="pass")
        self.board, self.col, self.swim = _make_board(self.owner)
        self.card = Card.objects.create(
            board=self.board, column=self.col, swimlane=self.swim,
            title="Card", priority="medium", position=0, created_by=self.owner,
        )
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    def _make_attachment(self, content: bytes, filename: str, content_type: str) -> "CardAttachment":
        from django.core.files.uploadedfile import SimpleUploadedFile
        f = SimpleUploadedFile(filename, content, content_type=content_type)
        return CardAttachment.objects.create(
            card=self.card, file=f, filename=filename, size=len(content),
            uploaded_by=self.owner,
        )

    def test_plain_text_served_as_attachment_not_inline(self):
        """text/plain files must be served with Content-Disposition: attachment."""
        att = self._make_attachment(b"hello world", "notes.txt", "text/plain")
        r = self.client.get(f"/media/{att.file.name}")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        disposition = r.get("Content-Disposition", "")
        self.assertIn("attachment", disposition,
            "text/plain must not be served inline — it could render HTML/script payloads in the browser")

    def test_pdf_served_as_attachment_not_inline(self):
        """PDF files must be served with Content-Disposition: attachment."""
        att = self._make_attachment(b"%PDF-1.4 data", "doc.pdf", "application/pdf")
        r = self.client.get(f"/media/{att.file.name}")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        disposition = r.get("Content-Disposition", "")
        self.assertIn("attachment", disposition)

    def test_jpeg_served_inline(self):
        """JPEG images may be served inline — they cannot execute scripts."""
        att = self._make_attachment(
            b"\xff\xd8\xff\xe0" + b"\x00" * 100, "photo.jpg", "image/jpeg"
        )
        r = self.client.get(f"/media/{att.file.name}")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        disposition = r.get("Content-Disposition", "inline")
        self.assertTrue(disposition.startswith("inline; "),
            "JPEG images should be served inline for a better UX")

    def test_filename_with_double_quote_does_not_500(self):
        """A filename containing a double-quote must not trigger BadHeaderError (#682).

        Before the fix, embedding a bare " in Content-Disposition caused Django to
        raise BadHeaderError and return HTTP 500 for every subsequent download of
        that attachment.  The view must sanitize the filename and return 200.
        """
        # Bypass the upload sanitization by writing the bad filename directly so
        # we verify the media-serve fallback independently of the creation path.
        att = self._make_attachment(b"data", 'evil"name.pdf', "application/pdf")
        att.filename = 'evil"name.pdf'
        att.save()
        r = self.client.get(f"/media/{att.file.name}")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        disposition = r.get("Content-Disposition", "")
        self.assertIn("attachment", disposition)
        self.assertNotIn('"evil"name', disposition,
            "Bare double-quote inside filename value must be escaped/replaced")


class ServeMediaXAccelRedirectTests(TestCase):
    """USE_X_ACCEL_REDIRECT toggle (#1038): pick the right delivery path.

    The Helm chart sets USE_X_ACCEL_REDIRECT=false because the frontend Nginx
    pod does not mount the media PVC; in that mode Django must stream the file
    body via FileResponse. The docker-compose deployment leaves it true so
    Nginx serves the file via the X-Accel-Redirect handoff.
    """

    def setUp(self):
        self.owner = User.objects.create_user(username="owner_xa", password="pass")
        self.board, self.col, self.swim = _make_board(self.owner)
        self.card = Card.objects.create(
            board=self.board, column=self.col, swimlane=self.swim,
            title="Card", priority="medium", position=0, created_by=self.owner,
        )
        f = SimpleUploadedFile("a.png", b"\x89PNG\r\n\x1a\n", content_type="image/png")
        self.attachment = CardAttachment.objects.create(
            card=self.card, file=f, filename="a.png", size=8, uploaded_by=self.owner,
        )
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    @override_settings(DEBUG=False, USE_X_ACCEL_REDIRECT=True)
    def test_x_accel_redirect_emitted_when_flag_true(self):
        r = self.client.get(f"/media/{self.attachment.file.name}")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(
            r.get("X-Accel-Redirect"),
            f"/protected-media/{self.attachment.file.name}",
        )

    @override_settings(DEBUG=False, USE_X_ACCEL_REDIRECT=False)
    def test_file_body_streamed_when_flag_false(self):
        r = self.client.get(f"/media/{self.attachment.file.name}")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertNotIn("X-Accel-Redirect", r,
            "When USE_X_ACCEL_REDIRECT=false Django must stream the file body itself")
        # FileResponse streams the bytes — drain the response and verify content.
        body = b"".join(r.streaming_content) if r.streaming else r.content
        self.assertTrue(body.startswith(b"\x89PNG"))

    @override_settings(DEBUG=False, USE_X_ACCEL_REDIRECT=False)
    def test_missing_file_behind_a_row_is_404_not_500(self):
        """#1180: the Helm public demo seeds in its own pod, so a seeded
        attachment row can exist with no file on the serving pod. Opening it
        must answer 404, not raise FileNotFoundError as an unhandled 500."""
        self.attachment.file.storage.delete(self.attachment.file.name)
        r = self.client.get(f"/media/{self.attachment.file.name}")
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)

    @override_settings(DEBUG=False, USE_X_ACCEL_REDIRECT=True)
    def test_x_accel_refuses_path_escaping_media_root(self):
        """Defense-in-depth (#1050): if a stored attachment path ever escapes
        MEDIA_ROOT (e.g. a future upload-sanitization regression), the X-Accel
        branch must refuse it with 404 rather than hand Nginx a traversal path.

        Driven through APIRequestFactory so the malicious `path` reaches the view
        verbatim without the test client normalizing the `..` segments away.
        """
        from rest_framework.test import APIRequestFactory, force_authenticate
        from boards.views.media import ServeMediaView

        evil = "card_attachments/../../../../etc/passwd"
        # Point the existing (member-owned, access-granted) attachment row at the
        # escaping path so the membership check passes and we reach the guard.
        self.attachment.file.name = evil
        self.attachment.save(update_fields=["file"])

        request = APIRequestFactory().get(f"/media/{evil}")
        force_authenticate(request, user=self.owner)
        response = ServeMediaView.as_view()(request, path=evil)
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertNotIn("X-Accel-Redirect", response)


class ServeMediaDuplicatePathTests(TestCase):
    """#1945: duplicate stored file paths must not 500 the media lookup."""

    def setUp(self):
        self.owner = User.objects.create_user(username="dupowner", password="pass")
        self.outsider = User.objects.create_user(username="dupoutsider", password="pass")
        self.board, self.col, self.swim = _make_board(self.owner)
        self.card = Card.objects.create(
            board=self.board, column=self.col, swimlane=self.swim,
            title="Card", priority="medium", position=0, created_by=self.owner,
        )
        f = SimpleUploadedFile("dup.pdf", b"%PDF-1.4 data", content_type="application/pdf")
        self.first = CardAttachment.objects.create(
            card=self.card, file=f, filename="dup.pdf", size=13, uploaded_by=self.owner,
        )
        # Second row pointing at the same stored path.
        CardAttachment.objects.create(
            card=self.card, file=self.first.file.name, filename="dup.pdf",
            size=13, uploaded_by=self.owner,
        )
        self.client = APIClient()

    def test_member_gets_200_not_500(self):
        self.client.force_authenticate(self.owner)
        r = self.client.get(f"/media/{self.first.file.name}")
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_non_member_still_404(self):
        self.client.force_authenticate(self.outsider)
        r = self.client.get(f"/media/{self.first.file.name}")
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)


class ServeMediaCrossBoardDuplicateTests(TestCase):
    """#1945: a path shared by rows on two boards is served to a member of either."""

    def setUp(self):
        self.owner_a = User.objects.create_user(username="xownera", password="pass")
        self.owner_b = User.objects.create_user(username="xownerb", password="pass")
        self.outsider = User.objects.create_user(username="xoutsider", password="pass")
        board_a, col_a, swim_a = _make_board(self.owner_a, "A")
        board_b, col_b, swim_b = _make_board(self.owner_b, "B")
        card_a = Card.objects.create(
            board=board_a, column=col_a, swimlane=swim_a,
            title="A", priority="medium", position=0, created_by=self.owner_a,
        )
        card_b = Card.objects.create(
            board=board_b, column=col_b, swimlane=swim_b,
            title="B", priority="medium", position=0, created_by=self.owner_b,
        )
        f = SimpleUploadedFile("shared.pdf", b"%PDF-1.4 data", content_type="application/pdf")
        first = CardAttachment.objects.create(
            card=card_a, file=f, filename="shared.pdf", size=13, uploaded_by=self.owner_a,
        )
        CardAttachment.objects.create(
            card=card_b, file=first.file.name, filename="shared.pdf",
            size=13, uploaded_by=self.owner_b,
        )
        self.path = first.file.name
        self.client = APIClient()

    def test_member_of_only_second_board_gets_200(self):
        self.client.force_authenticate(self.owner_b)
        r = self.client.get(f"/media/{self.path}")
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_member_of_first_board_gets_200(self):
        self.client.force_authenticate(self.owner_a)
        r = self.client.get(f"/media/{self.path}")
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_non_member_of_both_gets_404(self):
        self.client.force_authenticate(self.outsider)
        r = self.client.get(f"/media/{self.path}")
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)


class ServeMediaCacheHeaderTests(TestCase):
    """Every /media/ answer tells caches not to keep it, whichever way the file is delivered."""

    def setUp(self):
        self.owner = User.objects.create_user(username="owner_cc", password="pass")
        board, col, swim = _make_board(self.owner, "Cache headers")
        card = Card.objects.create(
            board=board, column=col, swimlane=swim,
            title="Card", priority="medium", position=0, created_by=self.owner,
        )
        self.attachment = CardAttachment.objects.create(
            card=card, file=SimpleUploadedFile("report.pdf", b"%PDF-1.4 x"),
            filename="report.pdf", size=10, uploaded_by=self.owner,
        )
        self.client = APIClient()

    def _assert_not_cacheable(self, response):
        self.assertEqual(response.headers.get("Cache-Control"), "private, no-store")

    def test_download_on_both_delivery_paths(self):
        self.client.force_authenticate(self.owner)
        for accel in (False, True):
            with self.subTest(accel=accel), override_settings(USE_X_ACCEL_REDIRECT=accel):
                r = self.client.get(f"/media/{self.attachment.file.name}")
                self.assertEqual(r.status_code, status.HTTP_200_OK)
                self._assert_not_cacheable(r)

    def test_refusals(self):
        anon = self.client.get(f"/media/{self.attachment.file.name}")
        self.assertEqual(anon.status_code, status.HTTP_401_UNAUTHORIZED)
        self._assert_not_cacheable(anon)
        self.client.force_authenticate(self.owner)
        missing = self.client.get("/media/attachments/none.pdf")
        self.assertEqual(missing.status_code, status.HTTP_404_NOT_FOUND)
        self._assert_not_cacheable(missing)
