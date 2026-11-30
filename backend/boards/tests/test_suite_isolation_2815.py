"""Process-global state does not leak from one test into the next (#2815).

Two leaks combined to fail ``groups/tests/test_group_consumer_access_recheck.py``
in full runs only. ``seed_demo_data`` calls ``random.seed(42)`` on the global
``random`` module and always makes the same draws, so two in-process runs leave
the same state, and the sockets opened after each run are handed the same
channel names by Channels' ``InMemoryChannelLayer.new_channel``
(``random.choice``). ``test_ws_credential_revocation_e2e.py`` leaves its closed
sockets joined to their ``board_<id>`` groups in the process-wide layer; the
reset-database seed in ``SeedResetDatabaseTests`` restarts the id sequences and
broadcasts ``board_event`` to the reused board ids, queueing frames for those
dead channels; a recheck ``GroupConsumer`` handed one of their names received
the frame and died with ``ValueError: No handler for message type board_event``.
The four-node reproduction is in the ``backend/conftest.py`` fixture docstring.

Each test is self-contained: CI's pytest-split shards assign tests one by one,
so a proof spread over two tests could run them in different processes.
"""
import random
from unittest import mock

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
    """The autouse fixture in backend/conftest.py calls the reset, once, at teardown.

    Drives the fixture's own generator rather than checking its name: a
    fixture that stopped calling the reset would still be requested.
    ``getfixturedefs`` and ``FixtureDef.func`` are pytest internals; if they
    move, this test fails loudly rather than passing.
    """
    assert "_isolate_process_global_state" in request.fixturenames
    fixturedefs = request._fixturemanager.getfixturedefs("_isolate_process_global_state", request.node)
    fixture = fixturedefs[-1].func()  # the generator the autouse wiring runs

    with mock.patch("boards.tests.suite_isolation.reset_process_global_state") as reset:
        next(fixture)  # setup: the test body would run here
        reset.assert_not_called()
        try:
            next(fixture)  # teardown
        except StopIteration:
            pass
        else:
            raise AssertionError("the fixture yields more than once")
    reset.assert_called_once_with()
