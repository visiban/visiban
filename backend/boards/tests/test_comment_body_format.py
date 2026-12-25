"""Rich comments and inline images by attachment id (#2896).

* ``BodyFormatApiTests`` — ``body_format`` optional on create (default plain),
  kept on an edit that omits it, validated on both; Markdown image and link
  rules; MCP output carries it.
* ``SignalContextTests`` — ``comment_body_format`` in the
  ``post_notification_created`` context (pinned key, open-core-boundary.md).
* ``DemoDescriptionTests`` — under ``DEMO_MODE`` a description write with a
  link, autolink or image is refused; a normal install accepts all of them.
* ``ImportTests`` — ``body_format`` validated on import, absent is plain, and
  attachment ids from the file are unmapped.
* ``RichTextUnitTests`` — the helpers in ``boards/rich_text.py``.
"""

import io
import json
from unittest.mock import patch

from django.core.cache import cache
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from boards.models import Board, CardAttachment, CardComment, Notification
from boards import rich_text
from boards.rich_text import foreign_attachment_ids, has_link_or_image, imported_comment, markdown_body_errors
from boards.signals import post_notification_created
from boards.tests.conftest import (
    _make_board, _make_card, _make_column, _make_membership, _make_swimlane, _make_user,
)


def _attach(card, source="comment"):
    # An inline-image upload by default: only those resolve inline (#3268).
    return CardAttachment.objects.create(card=card, file="attachments/x.png", filename="x.png", size=1, source=source)


class _Base(TestCase):
    def setUp(self):
        self.owner = _make_user("c2896_owner")
        self.board = _make_board(self.owner)
        self.col = _make_column(self.board)
        self.lane = _make_swimlane(self.board)
        self.card = _make_card(self.col, self.lane, title="Card A")
        self.author = _make_user("c2896_author")
        _make_membership(self.board, self.author, "member")
        self.mentioned = _make_user("ana.lee_2896")
        _make_membership(self.board, self.mentioned, "member")
        self.client = APIClient()
        self.client.force_authenticate(self.author)
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)

    @property
    def list_url(self):
        return f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/comments/"

    def _detail_url(self, comment):
        return f"{self.list_url}{comment.id}/"


# A reference definition under more container markers than the first rule
# read (it stopped at 12 characters of them). The web client's parser reads
# each as a definition plus a link or image reference to that target.
REFERENCE_BODIES = (
    ">" * 13 + "[r]: javascript:alert(1)\n\n[r]",
    "- - - - - - - [r]: javascript:x\n\n[r]",
    "\n".join("  " * depth + "- a" for depth in range(7)) + "\n\n" + " " * 14 + "[r]: javascript:x\n\n[r]",
    ">\t" * 7 + "[r]: javascript:x\n\n[r]",
    ">" * 13 + "[r]: attachment:999\n\n![r]",
    "1. 2. 3. 4. 5. 6. [r]: javascript:x\n\n[r]",
)
# A bare carriage return ends a line for the renderer: a definition after one,
# and HTML after a fence that one closes.
CARRIAGE_RETURN_BODIES = (
    "x\r\r[r]: javascript:x\r\r[r]",
    "```\ncode\r```\r<script>alert(1)</script>",
    "~~~\nx\r~~~\r\r<img src=x onerror=alert(1)>",
)

# Each passed both checks before its #2896 fix round.
BYPASS_BODIES = (
    "[click\nme](javascript:alert(1))",
    "![a\nb](attachment:999)",
    "> [r]: javascript:x\n\n[r]",
    "- [r]: javascript:x\n\n[r]",
    "[" + "a" * 600 + "](javascript:alert(1))",
    "[a\\]b](javascript:alert(1))",
    *REFERENCE_BODIES,
    *CARRIAGE_RETURN_BODIES,
)


class BodyFormatApiTests(_Base):
    def test_create_without_format_is_plain(self):
        resp = self.client.post(self.list_url, {"body": "**not bold** 1. x"}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.data["body_format"], "plain")
        self.assertEqual(CardComment.objects.get().body_format, "plain")

    def test_create_markdown(self):
        att = _attach(self.card)
        body = f"See [docs](https://example.com) ![shot](attachment:{att.id}) ![gone](attachment:missing)"
        resp = self.client.post(self.list_url, {"body": body, "body_format": "markdown"}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.data["body_format"], "markdown")
        self.assertEqual(resp.data["body"], body)

    def test_unknown_format_is_a_400(self):
        resp = self.client.post(self.list_url, {"body": "x", "body_format": "html"}, format="json")
        self.assertEqual(resp.status_code, 400)
        self.assertIn("body_format", resp.data)

    def test_markdown_refuses_remote_image_and_unsafe_links(self):
        for body in (
            "![x](https://evil.example/p.png)",
            "![x](attachment:abc)",
            "![x](attachment:0)",
            "[click](javascript:alert(1))",
            "[file](attachment:5)",
            "<javascript:alert(1)>",
            '<img src="x" onerror="alert(1)">',
            # security-review bypasses: reference forms, nested brackets,
            # entity/backslash destinations, other raw HTML.
            "![a][r]\n\n[r]: javascript:alert(1)",
            "[x][r]\n[r]: https://x.example",
            "[x]: data:text/html,1",
            "![a [b]](https://evil.example/x.png)",
            "[[x]](javascript:alert(1))",
            "[x](&#106;avascript:alert(1))",
            "[x](\\javascript:1)",
            "<svg onload=alert(1)>",
            "<script>x</script>",
            # completeness-check bypasses: link text across a newline, a
            # definition after a blockquote or list marker, link text past the
            # read bound, an escaped bracket, HTML hidden behind a backtick that
            # opens no code span, other HTML forms.
            *BYPASS_BODIES,
            "[" + "a" * 1200 + "](https://x.example)",
            "\\`<script>`",
            "`a\n<script>\n`",
            "| `a | <script> ` |",
            "<!-- x -->",
            "<img\nsrc=x onerror=alert(1)>",
            "x\u2028```\n<script>\n```",
        ):
            with self.subTest(body=body):
                resp = self.client.post(self.list_url, {"body": body, "body_format": "markdown"}, format="json")
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertIn("body", resp.data)
        self.assertFalse(CardComment.objects.exists())

    def test_markdown_accepts_autolinks_code_and_lone_angle_brackets(self):
        # Not HTML: an autolink (its scheme is checked like a link's), code,
        # and a ``<`` that starts no tag.
        for body in (
            "<https://example.com>",
            "<mailto:a@example.com>",
            "Use `List<String>` here",
            "```\n<div>x</div>\n```",
            "~~~js\n<b>x</b>\n~~~",
            "a <b",
            "x < y and y > z",
            "[`code`](https://x.example)",
        ):
            with self.subTest(body=body):
                resp = self.client.post(self.list_url, {"body": body, "body_format": "markdown"}, format="json")
                self.assertEqual(resp.status_code, 201, resp.content)

    def test_plain_comment_may_hold_the_same_text(self):
        # Plain bodies render as text, so nothing in them is refused.
        resp = self.client.post(self.list_url, {"body": "[click](javascript:alert(1))"}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)

    def test_edit_without_format_keeps_stored_format(self):
        comment = CardComment.objects.create(
            card=self.card, author=self.author, body="**a**", body_format="markdown",
        )
        resp = self.client.patch(self._detail_url(comment), {"body": "**b**"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        comment.refresh_from_db()
        self.assertEqual((comment.body, comment.body_format), ("**b**", "markdown"))

    def test_edit_can_change_format_only(self):
        comment = CardComment.objects.create(card=self.card, author=self.author, body="same")
        resp = self.client.patch(self._detail_url(comment), {"body": "same", "body_format": "markdown"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        comment.refresh_from_db()
        self.assertEqual(comment.body_format, "markdown")
        self.assertIsNotNone(comment.edited_at)

    def test_edit_validates_against_the_stored_markdown_format(self):
        comment = CardComment.objects.create(
            card=self.card, author=self.author, body="ok", body_format="markdown",
        )
        resp = self.client.patch(self._detail_url(comment), {"body": "![x](https://e.example/a.png)"}, format="json")
        self.assertEqual(resp.status_code, 400, resp.content)
        comment.refresh_from_db()
        self.assertEqual(comment.body, "ok")

    def _patch_while_another_edit_makes_it_markdown(self, comment, body):
        """PATCH ``body`` (no ``body_format``) while the comment turns markdown.

        The flip runs as the view takes the card lock: after the serializer
        validated the body against the plain format it read first, before the
        view re-reads the row. That is the author's own second edit winning
        the lock.
        """
        from boards.services import cards as card_services

        real_lock = card_services.lock_card_for_annotation_write

        def lock_then_flip(card_id):
            result = real_lock(card_id)
            CardComment.objects.filter(pk=comment.pk).update(body_format="markdown")
            return result

        with patch.object(card_services, "lock_card_for_annotation_write", side_effect=lock_then_flip) as lock:
            resp = self.client.patch(self._detail_url(comment), {"body": body}, format="json")
        lock.assert_called_once()
        return resp

    def test_edit_rechecks_the_body_when_the_format_became_markdown_under_the_lock(self):
        other_card = _make_card(self.col, self.lane, title="Card B")
        foreign = _attach(other_card)
        for body in (
            "![x](https://e.example/p.png)",
            "[click](javascript:alert(1))",
            ">" * 13 + "[r]: javascript:alert(1)\n\n[r]",
            f"![a](attachment:{foreign.id})",
        ):
            with self.subTest(body=body):
                comment = CardComment.objects.create(card=self.card, author=self.author, body="ok")
                resp = self._patch_while_another_edit_makes_it_markdown(comment, body)
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertIn("body", resp.data)
                comment.refresh_from_db()
                self.assertEqual(comment.body, "ok")
                self.assertIsNone(comment.edited_at)

    def test_edit_under_the_lock_still_stores_a_body_the_markdown_rules_accept(self):
        comment = CardComment.objects.create(card=self.card, author=self.author, body="ok")
        resp = self._patch_while_another_edit_makes_it_markdown(comment, "[docs](https://example.com)")
        self.assertEqual(resp.status_code, 200, resp.content)
        comment.refresh_from_db()
        self.assertEqual((comment.body, comment.body_format), ("[docs](https://example.com)", "markdown"))

    def test_non_author_cannot_change_format(self):
        comment = CardComment.objects.create(card=self.card, author=self.owner, body="mine")
        resp = self.client.patch(self._detail_url(comment), {"body": "mine", "body_format": "markdown"}, format="json")
        self.assertEqual(resp.status_code, 403)
        comment.refresh_from_db()
        self.assertEqual(comment.body_format, "plain")

    def test_viewer_cannot_post_markdown(self):
        viewer = _make_user("c2896_viewer")
        _make_membership(self.board, viewer, "viewer")
        self.client.force_authenticate(viewer)
        resp = self.client.post(self.list_url, {"body": "x", "body_format": "markdown"}, format="json")
        self.assertEqual(resp.status_code, 403)

    def test_edit_rejects_unknown_format(self):
        comment = CardComment.objects.create(card=self.card, author=self.author, body="x")
        resp = self.client.patch(self._detail_url(comment), {"body": "y", "body_format": "rtf"}, format="json")
        self.assertEqual(resp.status_code, 400)

    def test_markdown_mention_notifies(self):
        # An escaped underscore is how the Markdown serializer writes a typed name.
        resp = self.client.post(
            self.list_url, {"body": "Thanks @ana.lee\\_2896.", "body_format": "markdown"}, format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertTrue(Notification.objects.filter(recipient=self.mentioned).exists())

    def test_deleting_a_comment_keeps_the_attachment_it_shows(self):
        # The comment only references the file; the file belongs to the card.
        att = _attach(self.card)
        resp = self.client.post(
            self.list_url, {"body": f"![s](attachment:{att.id})", "body_format": "markdown"}, format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        comment = CardComment.objects.get(pk=resp.data["id"])
        self.assertIn(self.client.delete(self._detail_url(comment)).status_code, (200, 204))
        self.assertFalse(CardComment.objects.filter(pk=comment.pk).exists())
        self.assertTrue(CardAttachment.objects.filter(pk=att.pk).exists())

    def test_mcp_output_carries_format(self):
        from mcp_server.tools import _serialize_comment

        comment = CardComment.objects.create(card=self.card, author=self.author, body="x", body_format="markdown")
        self.assertEqual(_serialize_comment(comment)["body_format"], "markdown")


class AttachmentSameCardTests(_Base):
    """``attachment:<id>`` must name a file of the SAME card (threat model, #2887)."""

    def setUp(self):
        super().setUp()
        other_card = _make_card(self.col, self.lane, title="Card B")
        self.mine = _attach(self.card)
        self.foreign = _attach(other_card)

    def _post(self, body):
        return self.client.post(self.list_url, {"body": body, "body_format": "markdown"}, format="json")

    def test_same_card_and_missing_accepted(self):
        resp = self._post(f"![a](attachment:{self.mine.id}) ![b](attachment:missing)")
        self.assertEqual(resp.status_code, 201, resp.content)

    def test_other_cards_attachment_rejected_on_create(self):
        resp = self._post(f"![a](attachment:{self.mine.id}) ![b](attachment:{self.foreign.id})")
        self.assertEqual(resp.status_code, 400)
        self.assertIn("body", resp.data)
        self.assertEqual(CardComment.objects.count(), 0)

    def test_reference_style_image_cannot_name_another_cards_file(self):
        # ``foreign_attachment_ids`` reads inline images only, so a
        # reference-style image must never get that far: the definition is
        # refused by the form rules, at any nesting depth.
        for body in (
            f"[r]: attachment:{self.foreign.id}\n\n![r]",
            ">" * 13 + f"[r]: attachment:{self.foreign.id}\n\n![r]",
            "- - - - - - - " + f"[r]: attachment:{self.foreign.id}\n\n![r][]",
            f"x\r\r[r]: attachment:{self.foreign.id}\r\r![r]",
        ):
            with self.subTest(body=body):
                self.assertTrue(markdown_body_errors(body))
                self.assertTrue(rich_text.comment_body_errors(body, self.card))
                resp = self._post(body)
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertIn("body", resp.data)
        self.assertEqual(CardComment.objects.count(), 0)

    def test_bare_cr_inside_code_span_cannot_hide_a_foreign_id(self):
        # A bare CR in a code span must not make the raw-body reads
        # (foreign_attachment_ids, unmap_attachment_refs) disagree with the
        # normalized read of markdown_body_errors (#2896).
        body = f"![a `x\r](attachment:{self.foreign.id}) `"
        resp = self._post(body)
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertEqual(CardComment.objects.count(), 0)
        stored, fmt = imported_comment("![a `x\r](attachment:5) `", "markdown")
        self.assertTrue(fmt == "plain" or "attachment:missing" in stored, (stored, fmt))
        self.assertNotIn("attachment:5", stored if fmt == "markdown" else "")

    def test_nonexistent_id_rejected(self):
        self.assertEqual(self._post("![a](attachment:999999999)").status_code, 400)
        self.assertEqual(self._post("![a](attachment:9223372036854775808)").status_code, 400)

    def test_other_cards_attachment_rejected_on_patch(self):
        comment = CardComment.objects.create(
            card=self.card, author=self.author, body="ok", body_format="markdown",
        )
        resp = self.client.patch(
            self._detail_url(comment), {"body": f"![a](attachment:{self.foreign.id})"}, format="json",
        )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("body", resp.data)
        resp = self.client.patch(
            self._detail_url(comment), {"body": f"![a](attachment:{self.mine.id})"}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_one_query_for_many_ids(self):
        body = " ".join(f"![a](attachment:{self.mine.id + i})" for i in range(5))
        with self.assertNumQueries(1):
            foreign = foreign_attachment_ids(body, self.card)
        self.assertEqual(foreign, [self.mine.id + i for i in range(1, 5)])

    def test_links_and_files_upload_is_never_an_inline_image(self):
        # Only description and comment uploads had their metadata stripped and
        # their pixels capped, so only they resolve inline (#3268).
        for source in ("upload", "paste"):
            with self.subTest(source=source):
                listed = _attach(self.card, source=source)
                self.assertEqual(foreign_attachment_ids(f"![a](attachment:{listed.id})", self.card), [listed.id])
                resp = self._post(f"![a](attachment:{listed.id})")
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertIn("body", resp.data)
        described = _attach(self.card, source="description")
        self.assertEqual(foreign_attachment_ids(f"![a](attachment:{described.id})", self.card), [])

    def test_absent_card_makes_every_id_foreign(self):
        # #1075: no card to match against fails closed, inline source or not.
        body = f"![a](attachment:{self.mine.id}) ![b](attachment:missing)"
        self.assertEqual(foreign_attachment_ids(body, None), [self.mine.id])

    def test_serializer_without_card_refuses_any_id(self):
        from boards.serializers import CardCommentSerializer

        ser = CardCommentSerializer(data={"body": f"![a](attachment:{self.mine.id})", "body_format": "markdown"})
        self.assertFalse(ser.is_valid())
        ser = CardCommentSerializer(data={"body": "![a](attachment:missing)", "body_format": "markdown"})
        self.assertTrue(ser.is_valid())

    def test_viewer_still_forbidden(self):
        viewer = _make_user("c2896_viewer")
        _make_membership(self.board, viewer, "viewer")
        self.client.force_authenticate(viewer)
        self.assertEqual(self._post(f"![a](attachment:{self.foreign.id})").status_code, 403)

    def test_non_member_still_404(self):
        self.client.force_authenticate(_make_user("c2896_outsider"))
        self.assertIn(self._post(f"![a](attachment:{self.mine.id})").status_code, (403, 404))


class SignalContextTests(_Base):
    """``comment_body_format`` is a documented key of the extension signal.

    Pinned: docs/architecture/open-core-boundary-extension-points.md lists it for enterprise
    delivery backends, so removing or renaming it is a breaking change.
    """

    def _listen(self):
        received = []

        def _receiver(sender, notification, context, **kwargs):
            received.append((notification.action_type, context))

        post_notification_created.connect(_receiver, dispatch_uid="t2896", weak=False)
        self.addCleanup(post_notification_created.disconnect, dispatch_uid="t2896")
        return received

    def test_watcher_context_has_comment_body_format(self):
        # The card's creator (the owner) watches it, so a comment notifies them
        # COMMENT_ADDED once they opt in.
        self.owner.notif_comment_added = True
        self.owner.save(update_fields=["notif_comment_added"])
        received = self._listen()
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post(self.list_url, {"body": "**hi**", "body_format": "markdown"}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        contexts = [c for kind, c in received if kind == Notification.ActionType.COMMENT_ADDED]
        self.assertTrue(contexts)
        self.assertEqual(contexts[0]["comment_body_format"], "markdown")

    def test_edit_mention_context_has_comment_body_format(self):
        comment = CardComment.objects.create(card=self.card, author=self.author, body="hi", body_format="markdown")
        received = self._listen()
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.patch(self._detail_url(comment), {"body": "hi @ana.lee_2896"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        contexts = [c for kind, c in received if kind == Notification.ActionType.MENTIONED]
        self.assertTrue(contexts)
        self.assertEqual(contexts[0]["comment_body_format"], "markdown")
        self.assertEqual(contexts[0]["source"], "comment")

    def test_mention_context_has_comment_body_format(self):
        received = self._listen()
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post(
                self.list_url, {"body": "hi @ana.lee_2896", "body_format": "markdown"}, format="json",
            )
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertTrue(received)
        self.assertEqual(received[0][1]["comment_body_format"], "markdown")
        self.assertEqual(received[0][1]["source"], "comment")


class DemoDescriptionTests(_Base):
    BODIES = (
        "[text](https://example.com)",
        "<https://example.com>",
        "![shot](https://example.com/a.png)",
        "![shot](attachment:3)",
        '<a href="https://example.com">x</a>',
        "[x][r]\n\n[r]: https://example.com",
        "![a [b]](https://example.com/a.png)",
        *BYPASS_BODIES,
    )

    def _patch(self, description):
        self.client.force_authenticate(self.owner)
        return self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"description": description}, format="json",
        )

    @override_settings(DEMO_MODE=True)
    def test_demo_refuses_links_and_images(self):
        for body in self.BODIES:
            with self.subTest(body=body):
                resp = self._patch(body)
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertEqual(resp.data["code"], "demo_read_only")
                self.assertEqual(resp.data["detail"], "This is a shared demo — links and images can't be added here.")

    @override_settings(DEMO_MODE=True)
    def test_demo_refuses_links_and_images_on_create(self):
        self.client.force_authenticate(self.owner)
        self.col.allow_card_creation = True
        self.col.save(update_fields=["allow_card_creation"])
        for body in self.BODIES:
            with self.subTest(body=body):
                resp = self.client.post(
                    f"/api/v1/boards/{self.board.id}/cards/",
                    {"title": "t", "column": self.col.id, "swimlane": self.lane.id, "description": body},
                    format="json",
                )
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertEqual(resp.data["code"], "demo_read_only")
        resp = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/",
            {"title": "t", "column": self.col.id, "swimlane": self.lane.id, "description": "just words"},
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)

    @override_settings(DEMO_MODE=True)
    def test_demo_allows_plain_text(self):
        resp = self._patch("Just **words** and https://not-a-link-yet")
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_normal_install_accepts_safe_links_and_html(self):
        # Outside the demo a description takes safe links (#3268); the
        # unsafe forms in BODIES are refused for every install now, see
        # test_description_rich_rules_3268.py.
        for body in self.BODIES[:2]:
            with self.subTest(body=body):
                resp = self._patch(body)
                self.assertEqual(resp.status_code, 200, resp.content)


class ImportTests(_Base):
    def _import(self, comments):
        cache.clear()
        self.client.force_authenticate(self.owner)
        exported = json.loads(self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json").content)
        exported["cards"][0]["comments"] = comments
        cache.clear()
        upload = io.BytesIO(json.dumps(exported).encode())
        upload.name = "board.json"
        return self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")

    def test_export_includes_format_and_round_trips(self):
        CardComment.objects.create(card=self.card, author=self.author, body="**x**", body_format="markdown")
        cache.clear()
        self.client.force_authenticate(self.owner)
        exported = json.loads(self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json").content)
        self.assertEqual(exported["cards"][0]["comments"][0]["body_format"], "markdown")

    def test_absent_format_imports_as_plain(self):
        resp = self._import([{"author": "x", "body": "b"}])
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(CardComment.objects.get(card__board_id=resp.data["id"]).body_format, "plain")

    def test_unknown_format_is_a_400(self):
        resp = self._import([{"author": "x", "body": "b", "body_format": "html"}])
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertIn("body_format", resp.content.decode())

    def test_markdown_attachment_ids_are_unmapped(self):
        resp = self._import([{"author": "x", "body": "![s](attachment:4)", "body_format": "markdown"}])
        self.assertEqual(resp.status_code, 201, resp.content)
        comment = CardComment.objects.get(card__board=Board.objects.get(pk=resp.data["id"]))
        self.assertEqual((comment.body, comment.body_format), ("![s](attachment:missing)", "markdown"))

    def test_markdown_breaking_the_rules_imports_as_plain_text(self):
        resp = self._import([{"author": "x", "body": "![s](https://e.example/a.png)", "body_format": "markdown"}])
        self.assertEqual(resp.status_code, 201, resp.content)
        comment = CardComment.objects.get(card__board_id=resp.data["id"])
        self.assertEqual((comment.body, comment.body_format), ("![s](https://e.example/a.png)", "plain"))


class RichTextUnitTests(SimpleTestCase):
    def test_allowed_markdown(self):
        self.assertEqual(markdown_body_errors("[a](https://x.example) [m](mailto:a@b.c) [h](#top) ![i](attachment:9)"), [])

    def test_long_bracket_runs_stay_fast(self):
        import time

        start = time.monotonic()
        markdown_body_errors("[" * 50_000)
        has_link_or_image("[" * 50_000)
        self.assertLess(time.monotonic() - start, 1.0)

    def test_link_and_image_detection(self):
        self.assertFalse(has_link_or_image("plain https://x.example and - [ ] task"))
        self.assertTrue(has_link_or_image("[a](b)"))

    def test_long_adversarial_bodies_stay_fast(self):
        import time

        for body in ("![" * 300_000, "[" * 300_000, "> " * 300_000, "![" * 30_000, "[" * 60_000,
                     "\n[" * 30_000, "\\[" * 30_000, "`a" * 30_000, "<ab:" * 15_000):
            with self.subTest(body=body[:6]):
                start = time.monotonic()
                markdown_body_errors(body)
                has_link_or_image(body)
                imported_comment(body, "markdown")
                self.assertLess(time.monotonic() - start, 1.0)

    def test_reference_definition_rule_stays_fast_on_long_marker_runs(self):
        # The run of container markers before a definition has no length
        # bound. Measured on the pattern itself, since the public checks stop
        # reading a body at 60,000 characters.
        import time

        for body in (
            ">" * 300_000,
            "> " * 150_000,
            "- " * 150_000 + "[",
            "1. " * 100_000 + "[r]",
            "\n>" * 150_000,
            "\n[" * 150_000,
            ">\t" * 150_000 + "[r] :",
            (">" * 500 + "[" + "a" * 990 + "\n") * 200,
            (" " * 20 + "[" + "\\]" * 480 + "\n") * 300,
        ):
            with self.subTest(body=body[:6], length=len(body)):
                start = time.monotonic()
                self.assertIsNone(rich_text._AMBIGUOUS_RE.search(body))
                self.assertLess(time.monotonic() - start, 1.0)
        self.assertIsNotNone(rich_text._AMBIGUOUS_RE.search(">" * 300_000 + "[r]: x"))

    def test_reference_bodies_are_refused_and_import_as_plain(self):
        crlf = "x\r\n\r\n[r]: javascript:x\r\n\r\n[r]"
        for body in (*REFERENCE_BODIES, *CARRIAGE_RETURN_BODIES, crlf):
            with self.subTest(body=body[:40]):
                self.assertTrue(markdown_body_errors(body))
                self.assertTrue(has_link_or_image(body))
                self.assertEqual(imported_comment(body, "markdown")[1], "plain")

    def test_line_endings_alone_refuse_nothing(self):
        for body in ("one\r\ntwo\r\n\r\n- a\r\n- b", "one\rtwo", "```\r\nList<String>\r\n```\r\nafter"):
            with self.subTest(body=body):
                self.assertEqual(markdown_body_errors(body), [])
                self.assertFalse(has_link_or_image(body))

    def test_imported_comment_over_scan_limit_is_plain_and_fast(self):
        import time

        start = time.monotonic()
        result = imported_comment("![" * 300_000, "markdown")
        self.assertLess(time.monotonic() - start, 1.0)
        self.assertEqual(result, ("![" * 300_000, "plain"))

    def test_bypass_bodies_are_links_or_images(self):
        for body in BYPASS_BODIES:
            with self.subTest(body=body[:40]):
                self.assertTrue(has_link_or_image(body))
        for body in BYPASS_BODIES:
            if "attachment:" not in body:
                with self.subTest(body=body[:40]):
                    self.assertTrue(markdown_body_errors(body))

    def test_raw_html_outside_code_only(self):
        self.assertEqual(markdown_body_errors("`List<String>` and <https://x.example>"), [])
        self.assertTrue(markdown_body_errors("List<String> outside code"))
        self.assertTrue(markdown_body_errors("<javascript:alert(1)>"))

    def test_imported_comment_defaults(self):
        self.assertEqual(imported_comment("x", None), ("x", "plain"))
        self.assertEqual(imported_comment("x", "plain"), ("x", "plain"))
