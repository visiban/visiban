"""``extract_mentions`` across plain and Markdown bodies (#2896).

Mentions come only from the ``@username`` syntax and match the username
charset (``[\\w.+-]``, starting and ending on a word character).
"""

from unittest.mock import patch

from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, Column, Notification, Swimlane

from boards.utils import extract_mentions


class ExtractMentionsTests(SimpleTestCase):
    def test_plain_word_mentions_unchanged(self):
        self.assertEqual(extract_mentions("hi @alice and @bob_2"), {"alice", "bob_2"})

    def test_email_is_not_a_mention(self):
        self.assertEqual(extract_mentions("mail user@example.com"), set())

    def test_username_charset(self):
        self.assertEqual(extract_mentions("@ana.lee @a-b @c+d"), {"ana.lee", "a-b", "c+d"})

    def test_sentence_punctuation_is_not_part_of_the_name(self):
        self.assertEqual(extract_mentions("thanks @ana. and @bob-"), {"ana", "bob"})

    def test_markdown_escapes_are_undone(self):
        self.assertEqual(extract_mentions("ping @ana\\_lee", "markdown"), {"ana_lee"})
        # Plain bodies are taken as written.
        self.assertEqual(extract_mentions("ping @ana\\_lee"), {"ana"})

    def test_markdown_mention_inside_formatting(self):
        self.assertEqual(extract_mentions("**@alice** and *@bob*", "markdown"), {"alice", "bob"})


class MarkdownMentionNotifiesTests(TestCase):
    """A rich comment notifies on the Markdown the editor emits (#3268).

    The editor escapes ``_`` in a username (``@john\\_doe``, as
    ``plainToMarkdown`` writes it), so the server must undo the escape before
    it looks the name up, or an underscore name is never notified.
    """

    def setUp(self):
        self.owner = User.objects.create_user(username="m3268_owner", password="pass")
        self.john = User.objects.create_user(username="john_doe", password="pass")
        self.board = Board.objects.create(name="Mention 3268", owner=self.owner)
        BoardMembership.objects.create(board=self.board, user=self.owner, role=BoardMembership.Role.ADMIN)
        BoardMembership.objects.create(board=self.board, user=self.john, role=BoardMembership.Role.MEMBER)
        col = Column.objects.create(board=self.board, name="Backlog", position=0, allow_card_creation=True)
        swim = Swimlane.objects.create(board=self.board, name="General", position=0)
        self.card = Card.objects.create(board=self.board, column=col, swimlane=swim, title="C", created_by=self.owner, position=0)
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    @patch("boards.broadcast.broadcast_board_event")
    def test_escaped_underscore_mention_notifies(self, _):
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post(
                f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/comments/",
                {"body": "**Heads up** @john\\_doe please check", "body_format": "markdown"}, format="json",
            )
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertTrue(Notification.objects.filter(
            recipient=self.john, action_type=Notification.ActionType.MENTIONED, card=self.card,
        ).exists())
