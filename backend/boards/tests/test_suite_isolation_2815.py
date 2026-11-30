"""Process-global state does not leak from one test into the next (#2815).

Two leaks combined to fail ``groups/tests/test_group_consumer_access_recheck.py``
in full runs only: ``seed_demo_data`` reseeds the global ``random`` module, so
Channels' ``InMemoryChannelLayer.new_channel`` (``random.choice``) handed later
tests channel names earlier tests had already used; and a socket a test leaves
open after a server-side close stays joined to its ``board_<id>`` group in the
process-wide layer, with its frames still queued. A fresh ``GroupConsumer``
given such a name received a queued ``board_event`` and died with
``ValueError: No handler for message type board_event``.

Each test is self-contained: CI's pytest-split shards assign tests one by one,
so a proof spread over two tests could run them in different processes.
"""
import random

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.test import SimpleTestCase

from boards.tests.suite_isolation import reset_process_global_state

GROUP = "board_2815"


class ResetProcessGlobalStateTests(SimpleTestCase):
    def test_reset_reseeds_a_seeded_global_stream(self):
        random.seed(42)  # what seed_demo_data does
        seeded = random.getstate()
        reset_process_global_state()
        self.assertNotEqual(random.getstate(), seeded)

    def test_reset_empties_a_layer_left_with_a_joined_channel_and_a_queued_frame(self):
        layer = get_channel_layer()
        name = async_to_sync(layer.new_channel)()
        async_to_sync(layer.group_add)(GROUP, name)
        async_to_sync(layer.group_send)(GROUP, {"type": "board_event", "payload": {}})
        self.assertIn(name, layer.groups[GROUP])  # precondition: the leak exists
        self.assertIn(name, layer.channels)

        reset_process_global_state()

        self.assertIs(get_channel_layer(), layer)  # same cached layer, emptied
        self.assertEqual(layer.groups, {})
        self.assertEqual(layer.channels, {})


def test_the_reset_runs_after_every_test(request):
    """The autouse wiring in backend/conftest.py, which calls the reset above."""
    assert "_isolate_process_global_state" in request.fixturenames
