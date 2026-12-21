"""MCP card writes keep accepting plain bracket text in a description (#3268).

``create_card`` and ``update_card`` validate a description with the card
serializer, so the rich-description rules reach agents too. Bracket text that
1.2 stored (tags, array indexes, a ``[Note]:`` line) must still save; a
reference definition that targets an unsafe scheme must not.
"""

from boards.models import Card
from boards.tests.conftest import _make_card

from .test_mcp_crud import CrudToolsTestCase

PLAIN_BRACKET_DESCRIPTIONS = (
    "Tags: [draft] [urgent]",
    "Array a[i][j] is ok",
    "[Note]: call Bob first",
    "<details><summary>More</summary>body</details>",
)
UNSAFE_REFERENCE_DESCRIPTIONS = (
    "[x]: javascript:alert(1)\n\n[x]",
    "![a][b]\n\n[b]: data:image/png;base64,AAAA",
)


class McpDescriptionBracketTextTests(CrudToolsTestCase):
    def test_update_card_saves_plain_bracket_text(self):
        card = _make_card(self.column, self.swimlane, title="Brackets")
        for body in PLAIN_BRACKET_DESCRIPTIONS:
            with self.subTest(body=body):
                result = self._call("update_card", self.write_token, card_id=card.id, description=body)
                self.assertNotIn("error", result, result)
                card.refresh_from_db()
                self.assertEqual(card.description, body)

    def test_create_card_saves_plain_bracket_text(self):
        for i, body in enumerate(PLAIN_BRACKET_DESCRIPTIONS):
            with self.subTest(body=body):
                result = self._call(
                    "create_card", self.write_token, board_id=self.board.id, column_id=self.column.id,
                    swimlane_id=self.swimlane.id, title=f"Bracket {i}", description=body,
                )
                self.assertNotIn("error", result, result)
                self.assertEqual(Card.objects.get(title=f"Bracket {i}").description, body)

    def test_update_card_refuses_unsafe_reference_definitions(self):
        card = _make_card(self.column, self.swimlane, title="Unsafe", description="kept")
        for body in UNSAFE_REFERENCE_DESCRIPTIONS:
            with self.subTest(body=body):
                result = self._call("update_card", self.write_token, card_id=card.id, description=body)
                self.assertEqual(result["error"]["code"], "validation_error", result)
                card.refresh_from_db()
                self.assertEqual(card.description, "kept")
