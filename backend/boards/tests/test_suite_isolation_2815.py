"""Process-global state does not leak from one test into the next (#2815).

Two leaks combined to fail ``groups/tests/test_group_consumer_access_recheck.py``
in full runs only: ``seed_demo_data`` reseeds the global ``random`` module, so
Channels' ``InMemoryChannelLayer.new_channel`` (``random.choice``) handed later
tests channel names earlier tests had already used; and a socket a test leaves
open after a server-side close stays joined to its ``board_<id>`` group in the
process-wide layer, with its frames still queued. A fresh ``GroupConsumer``
given such a name received a queued ``board_event`` and died with
``ValueError: No handler for message type board_event``.

``backend/conftest.py`` reseeds ``random`` and empties the in-memory layer
after every test. Each pair below leaves the state behind in its first test
and checks the second one starts clean; unittest runs a class's tests in name
order, so ``test_1_*`` always runs first.
"""
import random

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.test import SimpleTestCase

GROUP = "board_2815"


class GlobalRandomIsReseededBetweenTests(SimpleTestCase):
    after_seed = None

    def test_1_seed_the_global_stream(self):
        random.seed(42)  # what seed_demo_data does
        type(self).after_seed = random.getstate()

    def test_2_next_test_does_not_inherit_the_seeded_stream(self):
        self.assertIsNotNone(self.after_seed, "test_1 must run first")
        self.assertNotEqual(random.getstate(), self.after_seed)


class InMemoryChannelLayerIsEmptiedBetweenTests(SimpleTestCase):
    def test_1_leave_a_joined_channel_with_a_queued_frame(self):
        layer = get_channel_layer()
        name = async_to_sync(layer.new_channel)()
        async_to_sync(layer.group_add)(GROUP, name)
        async_to_sync(layer.group_send)(GROUP, {"type": "board_event", "payload": {}})
        # Never discarded and never received: a socket left open after its close.
        self.assertIn(name, layer.groups[GROUP])
        self.assertIn(name, layer.channels)

    def test_2_next_test_starts_with_an_empty_layer(self):
        layer = get_channel_layer()
        self.assertEqual(layer.groups, {})
        self.assertEqual(layer.channels, {})
