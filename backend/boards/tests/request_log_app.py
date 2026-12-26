"""A stand-in ASGI app for test_request_log.py, served by a real Daphne process.

Importing ``visiban.asgi`` loads Django exactly as every launch command does. The
answers are canned so that the process needs no database.
"""
import asyncio

import visiban.asgi  # noqa: F401


async def application(scope, receive, send):
    if scope["type"] == "websocket":
        await receive()
        if scope["path"].startswith("/ws/groups/"):
            await send({"type": "websocket.close"})
            return
        await send({"type": "websocket.accept"})
        while (await receive())["type"] != "websocket.disconnect":
            pass
        return
    if b"hold=1" in scope["query_string"]:
        # Outlive the client, past --application-close-timeout.
        await asyncio.sleep(30)
    await send({"type": "http.response.start", "status": 418, "headers": []})
    await send({"type": "http.response.body", "body": b"short and stout"})
