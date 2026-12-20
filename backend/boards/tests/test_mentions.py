"""``extract_mentions`` across plain and Markdown bodies (#2896).

Mentions come only from the ``@username`` syntax and match the username
charset (``[\\w.+-]``, starting and ending on a word character).
"""

from django.test import SimpleTestCase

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
