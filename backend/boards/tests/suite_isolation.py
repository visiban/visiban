"""Reset of process-global state between tests (#2815); see ``backend/conftest.py``.

A plain helper, not inlined in the autouse fixture, so that
``test_suite_isolation_2815.py`` can call it and prove the reset inside one
test (CI's pytest-split shards do not keep two tests of one class together).
"""
import random

from asgiref.sync import async_to_sync


def reset_process_global_state():
    """Reseed the global ``random`` from OS entropy and empty every built in-memory layer.

    Reseeded, not restored: restoring the state a test started with would hand
    the next test the very sequence that test drew. Only a layer already built
    is touched (``channel_layers.backends``), and only an ``InMemoryChannelLayer``.
    """
    random.seed()
    from channels.layers import InMemoryChannelLayer, channel_layers

    for layer in list(channel_layers.backends.values()):
        if isinstance(layer, InMemoryChannelLayer):
            async_to_sync(layer.flush)()
