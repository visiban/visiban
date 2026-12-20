"""Description writes follow the rich Markdown rules on every install (#3268).

Before #3268 the card serializer checked a description's links and images only
under ``DEMO_MODE``. Now that the description editor inserts links and inline
images, every description write is held to the comment rules for those: link
schemes ``http``/``https``/``mailto``, image sources ``attachment:<id>`` or
``attachment:missing``, and an id must name a file of the same card. Raw HTML
stays allowed (text colors are stored as ``<span style>``), and an unchanged
description is never re-checked, so a description stored earlier still saves.
"""

from unittest.mock import patch

from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from boards.models import Card, CardAttachment
from boards.rich_text import description_body_errors
from boards.serializers import CardSerializer
from boards.tests.conftest import (
    _make_board, _make_card, _make_column, _make_swimlane, _make_user,
)
from boards.tests.test_comment_body_format import BYPASS_BODIES

# Plain text 1.2 stored through the API and MCP, with no description rules:
# bracket text, a ``[Note]:`` line that reads as a reference definition, and a
# disclosure block. The web editor escapes brackets, so only integrations write
# these, and they must still save (1.0 REST contract).
PLAIN_BRACKET_BODIES = (
    "Tags: [draft] [urgent]",
    "Array a[i][j] is ok",
    "[Note]: call Bob first",
    "<details><summary>More</summary>body</details>",
    "[x][y] with no definition",
    "[x][r]\n\n[r]: https://example.com",
    "[docs]\n\n[docs]: <mailto:a@b.c>",
)
# A definition is read instead of refused in a description, so its target is
# what the rules check: at any nesting depth, on the next line, in angle
# brackets or behind an entity. A reference-style image beside any definition
# is refused: an image may only show an attachment, and no definition may
# name one.
UNSAFE_REFERENCE_BODIES = (
    "[x]: javascript:alert(1)\n\n[x]",
    "![a][b]\n\n[b]: data:image/png;base64,AAAA",
    "[b]: https://e.example/a.png\n\n![b]",
    "![a][b]\n\n[b]: https://e.example/a.png",
    "[r]: attachment:5\n\n[x][r]",
    "[r]:\n> javascript:x\n\n[r]",
    "[r]: <javascript:x>\n\n[r]",
    "[r]: <java\tscript:x>\n\n[r]",
    "[r]: &#106;avascript:x\n\n[r]",
    "[r]: java&#115;cript:x\n\n[r]",
    ">" * 14 + "[r]: JavaScript:x\n\n[r]",
    "- - - - - - - - [r]: data:text/html,x\n\n[r]",
)


def _attach(card, source="description"):
    # An inline-image upload by default: only those resolve inline (#3268).
    return CardAttachment.objects.create(card=card, file="attachments/x3268.png", filename="x.png", size=1, source=source)


class DescriptionRulesApiTests(TestCase):
    def setUp(self):
        self.owner = _make_user("d3268_owner")
        self.board = _make_board(self.owner)
        self.col = _make_column(self.board)
        self.col.allow_card_creation = True
        self.col.save(update_fields=["allow_card_creation"])
        self.lane = _make_swimlane(self.board)
        self.card = _make_card(self.col, self.lane, title="Card A")
        self.other = _make_card(self.col, self.lane, title="Card B")
        self.mine = _attach(self.card)
        self.foreign = _attach(self.other)
        self.client = APIClient()
        self.client.force_authenticate(self.owner)
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)

    def _patch(self, description, card=None):
        card = card or self.card
        return self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{card.id}/", {"description": description}, format="json",
        )

    def test_plain_text_still_saves(self):
        for body in ("Just words", "Use List<String> here", "- [ ] task\n- [x] done", "**bold** and https://x.example",
                     '<span style="color: rgb(96, 165, 250);">blue</span>', ""):
            with self.subTest(body=body):
                self.assertEqual(self._patch(body).status_code, 200)

    def test_safe_links_and_same_card_images_save(self):
        resp = self._patch(f"[a](https://x.example) [m](mailto:a@b.c) ![s](attachment:{self.mine.id}) ![g](attachment:missing)")
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_unsafe_links_remote_images_and_bypasses_refused(self):
        for body in ("[x](javascript:alert(1))", "![s](https://e.example/a.png)", "<javascript:alert(1)>",
                     *UNSAFE_REFERENCE_BODIES, *BYPASS_BODIES):
            with self.subTest(body=body[:40]):
                resp = self._patch(body)
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertIn("description", resp.data)

    def test_plain_bracket_text_saves_on_patch_and_create(self):
        for i, body in enumerate(PLAIN_BRACKET_BODIES):
            with self.subTest(body=body):
                self.assertEqual(self._patch(body).status_code, 200)
                self.card.refresh_from_db()
                self.assertEqual(self.card.description, body)
                resp = self.client.post(
                    f"/api/v1/boards/{self.board.id}/cards/",
                    {"title": f"t{i}", "column": self.col.id, "swimlane": self.lane.id, "description": body},
                    format="json",
                )
                self.assertEqual(resp.status_code, 201, resp.content)

    def test_form_controls_and_parser_mode_tags_refused(self):
        for tag in ("input", "button", "textarea", "select", "dialog", "template", "xmp", "math", "noscript"):
            with self.subTest(tag=tag):
                resp = self._patch(f"x <{tag}>y</{tag}>")
                self.assertEqual(resp.status_code, 400, resp.content)

    def test_fenced_and_inline_tag_samples_save(self):
        for body in ('```\n<a href="x">y</a>\n```', "Use `<button>` here"):
            with self.subTest(body=body):
                self.assertEqual(self._patch(body).status_code, 200)
        self.assertEqual(self._patch('<a href="x">y</a>').status_code, 400)

    def test_other_cards_attachment_refused(self):
        resp = self._patch(f"![s](attachment:{self.foreign.id})")
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertEqual(resp.data["description"], ["Images can only show a file attached to this card."])

    def test_links_and_files_upload_on_this_card_refused_inline(self):
        # A file added under Links and files keeps its metadata and has no pixel cap,
        # so it is never shown inline, even on its own card (#3268).
        for source in ("upload", "paste"):
            with self.subTest(source=source):
                listed = _attach(self.card, source=source)
                resp = self._patch(f"![s](attachment:{listed.id})")
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertEqual(resp.data["description"], ["Images can only show a file attached to this card."])

    def test_create_refuses_any_attachment_id(self):
        resp = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/",
            {"title": "t", "column": self.col.id, "swimlane": self.lane.id,
             "description": f"![s](attachment:{self.mine.id})"},
            format="json",
        )
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_unchanged_legacy_description_still_saves_with_other_edits(self):
        # A description stored before the rules (here: a remote image) is not
        # re-checked when the request resends it unchanged.
        Card.objects.filter(pk=self.card.pk).update(description="![s](https://e.example/a.png)")
        resp = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"description": "![s](https://e.example/a.png)", "title": "Renamed"}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(self._patch("![s](https://e.example/b.png)").status_code, 400)

    def test_serializer_without_instance_refuses_any_id(self):
        # Absent-input guard (#1075): with no card to match against, no id resolves.
        serializer = CardSerializer(context={})
        from rest_framework import serializers as drf

        with self.assertRaises(drf.ValidationError):
            serializer.validate_description(f"![s](attachment:{self.mine.id})")
        self.assertEqual(serializer.validate_description("words"), "words")


class DescriptionRulesUnitTests(SimpleTestCase):
    def test_raw_html_allowed_but_links_checked(self):
        self.assertEqual(description_body_errors('<span style="color: red">x</span> [a](https://x.example)', None), [])
        self.assertTrue(description_body_errors("[a](javascript:x)", None))
        self.assertTrue(description_body_errors("![a](attachment:5)", None))
        self.assertEqual(description_body_errors("![a](attachment:missing)", None), [])

    def test_raw_link_and_image_tags_refused(self):
        for body in ('<a href="javascript:x">x</a>', "<img src=x onerror=alert(1)>", "<IMG\tsrc=x>", "<script>x</script>"):
            with self.subTest(body=body):
                self.assertTrue(description_body_errors(body, None))
        self.assertEqual(description_body_errors("a <b and List<String> and <span>x</span>", None), [])


    def test_definitions_read_not_refused_but_targets_checked(self):
        for body in PLAIN_BRACKET_BODIES:
            with self.subTest(body=body):
                self.assertEqual(description_body_errors(body, None), [])
        for body in UNSAFE_REFERENCE_BODIES:
            with self.subTest(body=body):
                self.assertTrue(description_body_errors(body, None))

    def test_comment_rules_unchanged_for_bracket_text(self):
        # Comments keep refusing every reference form: they have the plain format.
        from boards.rich_text import markdown_body_errors

        for body in PLAIN_BRACKET_BODIES[:3]:
            with self.subTest(body=body):
                self.assertTrue(markdown_body_errors(body))


class DescriptionCodeSamplesTests(SimpleTestCase):
    """An HTML sample in code is code, not a tag (#3268 completeness audit)."""

    def test_tag_samples_in_code_save(self):
        for body in ('```html\n<a href="x">link</a>\n<img src=x>\n```', "Press `<button>` to send",
                     '~~~\n<form action="/x"><input></form>\n~~~\nafter', "``<a href=`x`>``"):
            with self.subTest(body=body):
                self.assertEqual(description_body_errors(body, None), [])

    def test_raw_tags_outside_code_still_refused(self):
        for body in (
            '<a href="x">y</a>',
            '```\ncode\n```\n<a href="x">y</a>',          # after a closed fence
            '`code` <button>x</button>',
            '> ```\n<a href="x">y</a>',                    # a fence in a quote opens nothing here
            '- item\n  ```\n<a href="x">y</a>',            # nor an indented one
            '<div>\n```\n<a href="x">y</a>\n```\n</div>',  # an HTML block: the fence is HTML
            '<pre>\n\n```\n<a href="x">y</a>\n```\n</pre>',
            '<span title="`">`<a href="x">y</a>`',         # a backtick in an attribute opens no span
            '<span style="color: red">c</span>\n```\n<a href="x">\n```',
        ):
            with self.subTest(body=body):
                self.assertTrue(description_body_errors(body, None))

