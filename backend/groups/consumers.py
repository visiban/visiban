import asyncio
import json
import logging
import secrets
import time

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncWebsocketConsumer

from accounts.ws_auth import WS_CREDENTIAL_SCOPE_KEY, load_live_ws_user, refuse_handshake
from visiban.authorization import authorize_account

from django.db.models import Case, IntegerField, Q, Value, When

from boards.broadcast import EVT_BOARD_CREATED, EVT_BOARD_UPDATED
from boards.consumers import CLOSE_ACCESS_CHECK_FAILED, CLOSE_ACCESS_DENIED, CLOSE_NO_CREDENTIAL
from boards.models import Board
from boards.permissions import (
    GROUP_ANCESTOR_SELECT_RELATED,
    PER_USER_EVENTS,
    get_board_roles,
    per_user_event_visible,
    without_actor_scoped_fields,
)

from .broadcast import EVT_GROUP_STAR_CHANGED, EVT_MEMBER_REMOVED, EVT_PING
from .models import _GROUP_TRAVERSAL_MAX_DEPTH, Group, user_has_group_access

# Group-channel events whose payload is one user's private state, keyed by
# ``data["user_id"]`` (#1677): forwarded only to that user's own sockets.
# Derived from the board channel's set so a new per-user board event is covered
# here too, plus the group's own star event.
GROUP_PER_USER_EVENTS = PER_USER_EVENTS | {EVT_GROUP_STAR_CHANGED}

# Group-channel events whose payload is one board's full serialized state
# (#1829). Forwarded only to a subscriber who has a role on that board, judged
# by ``get_board_role`` as on the board channel, so a group member whose own
# board membership resolves to no access (a stored role outside the enum) does
# not receive that board's data here either. ``board.deleted`` carries only
# the board's identifiers, and access can no longer be resolved for a deleted
# board, so it is not gated: it lets a client drop a row it already lists.
BOARD_STATE_EVENTS = frozenset({EVT_BOARD_CREATED, EVT_BOARD_UPDATED})

# Most boards one board-frame verdict pass resolves (#1929). On a cache miss the
# socket resolves the frame's board together with up to this many other boards
# of its group, so a burst of board metadata edits across a group costs one
# fixed pass per socket per access window instead of ~3 queries per board. The
# cap keeps that pass a bounded read on a group holding thousands of boards; a
# board beyond it is resolved by a later pass when its own frame arrives.
BOARD_VERDICT_BATCH = 200

# Mirror BoardConsumer.PING_INTERVAL; NATs and reverse proxies commonly drop idle
# WebSocket connections after 60–120s of silence, so 30s keeps them warm.
PING_INTERVAL = 30

# Base length, in seconds, of the window in which a socket can keep receiving
# group frames after its user loses access to the group, when the member.removed
# frame that would normally evict it at once is lost (#1477). Each socket adds
# its own jitter (ACCESS_RECHECK_JITTER_SECONDS below), so the bound is about
# 7 s. Same values and the same reasoning as boards.consumers.ACCESS_RECHECK_SECONDS: the publish is
# best-effort since #1462, so eviction cannot rest on that one frame, and a
# per-frame access query would multiply DB load by the subscriber count.
# The access predicate walks the group tree (a few queries), which makes
# caching it matter more here, not less.
ACCESS_RECHECK_SECONDS = 5

# Random extra seconds, uniform in [0, ACCESS_RECHECK_JITTER_SECONDS], added to
# each socket's window and redrawn on every successful check. Why: every socket
# on a group page connects at about the same time (a page load, a reconnect after a
# deploy) and is then re-checked on the same fan-out frames, so with one fixed
# window they would all expire together and send a herd of N access queries
# at once, queued on channels' single thread-sensitive DB executor. Spreading
# the expiries keeps that load flat. The cost is a longer worst case: a socket
# can forward frames for at most ACCESS_RECHECK_SECONDS +
# ACCESS_RECHECK_JITTER_SECONDS (about 7 s) after its last successful check.
ACCESS_RECHECK_JITTER_SECONDS = 2

# SystemRandom (from secrets), not the random module, so bandit has nothing to
# flag. This is load spreading, not a security value.
_rng = secrets.SystemRandom()


def _jitter():
    """Extra seconds for one socket's re-check window. A hook tests can pin."""
    return _rng.uniform(0, ACCESS_RECHECK_JITTER_SECONDS)

# Indirection so tests can drive the re-check clock without patching
# time.monotonic globally (the asyncio event loop reads it too).
_now = time.monotonic

logger = logging.getLogger(__name__)


# The whole capped ancestor chain, joined up front: ``user_has_group_access``
# walks it in Python, so loading only ``parent`` cost one lazy query per level
# above it on every handshake and access re-check, up to four extra at the
# depth cap (#1929).
_GROUP_PARENT_CHAIN = "__".join(["parent"] * _GROUP_TRAVERSAL_MAX_DEPTH)


def _user_can_access_group_id(user, group_id):
    """Resolve ``group_id`` and apply the shared REST membership predicate."""
    group = Group.objects.select_related(_GROUP_PARENT_CHAIN).filter(pk=group_id).first()
    if group is None:
        return False
    return user_has_group_access(user, group)


class GroupConsumer(AsyncWebsocketConsumer):
    """Per-group WebSocket channel used by the boards-list view on GroupDetail.

    Auth uses ``user_has_group_access`` (membership in the group or an ancestor,
    downward inheritance only), the same predicate REST ``_require_group_member``
    calls, so the WS visibility rule stays in lock-step with the REST group
    endpoints — tightening that rule later automatically tightens this
    consumer too. The mid-connection re-check (#1477)
    uses the same predicate, so the handshake and the re-check cannot disagree.
    """

    # Monotonic time of the last successful access check. None means "never
    # verified" and forces a re-check on the next frame: fail closed rather
    # than trust a consumer that somehow skipped connect()'s check.
    _access_verified_at = None
    # This socket's current window: ACCESS_RECHECK_SECONDS plus its own jitter,
    # redrawn on each successful check.
    _access_window = ACCESS_RECHECK_SECONDS
    # Per-board verdicts for BOARD_STATE_EVENTS ({board_id: has_role}), cached
    # for the same window as the group access check and cleared whenever that
    # check is re-evaluated, so a board role change reaches this socket within
    # the same bound as a group membership change (#1829).
    _board_verdicts = None
    # The User row the last access re-check loaded (fresh flags), used for the
    # board verdicts; None until the first re-check, when the handshake user
    # (loaded at connect) is used.
    _live_user = None
    # True once connect() has added this socket to the group's channel-layer
    # group; only then does disconnect() discard it (#2145).
    _joined = False

    async def connect(self):
        self.group_id = int(self.scope["url_route"]["kwargs"]["group_id"])
        self.room = f"group_{self.group_id}"
        self._ping_task = None
        user = self.scope["user"]

        # Refusals accept, then close at once, so the 4001/4003 reaches the
        # client instead of Daphne's HTTP 403 (#2145); each returns before
        # the group_add, the ping task and any frame. Same as BoardConsumer.
        if not user.is_authenticated or not self.scope.get(WS_CREDENTIAL_SCOPE_KEY):
            # No recorded credential (#1483): never admit a socket the
            # re-check could not later find revoked. Same rule as BoardConsumer.
            await refuse_handshake(self, CLOSE_NO_CREDENTIAL)
            return

        if not authorize_account(user):
            # Shared account-state gates (visiban.authorization, #1517): the
            # same rule REST and MCP apply. Re-checked on every periodic
            # access check via load_live_ws_user. Must stay before any
            # database lookup; accounts/tests/test_auth_entry_points.py
            # checks every routed consumer for this call.
            await refuse_handshake(self, CLOSE_ACCESS_DENIED)
            return

        if not await self._has_access(user, self.group_id):
            await refuse_handshake(self, CLOSE_ACCESS_DENIED)
            return
        self._access_verified_at = _now()
        self._access_window = ACCESS_RECHECK_SECONDS + _jitter()

        await self.channel_layer.group_add(self.room, self.channel_name)
        self._joined = True
        await self.accept()
        self._ping_task = asyncio.ensure_future(self._ping_loop())

    async def disconnect(self, close_code):
        if self._ping_task is not None:
            self._ping_task.cancel()
            self._ping_task = None
        # A refused handshake never joined the room (#2145); see
        # BoardConsumer.disconnect.
        if self._joined:
            self._joined = False
            await self.channel_layer.group_discard(self.room, self.channel_name)

    async def _ping_loop(self):
        """Keepalive ping; each one first runs the throttled access check.

        Same as BoardConsumer._ping_loop (#1477, #1483): a socket on a quiet
        group is closed with 4003 within PING_INTERVAL of losing access or of
        its credential being revoked, at most one check per ping. Only a
        definitive denial closes it; a check that raises is logged, skipped
        and retried at the next ping, with the ping still sent — same
        reasoning as the board consumer.
        """
        try:
            while True:
                await asyncio.sleep(PING_INTERVAL)
                try:
                    allowed = await self._check_access()
                except Exception as exc:  # noqa: BLE001 — retried at the next ping, see docstring
                    # Class name only: the message can carry DB connection details.
                    logger.warning(
                        "group access re-check failed during keepalive: group_id=%s error=%s",
                        self.group_id,
                        type(exc).__name__,
                    )
                    allowed = True
                if not allowed:
                    await self.close(code=CLOSE_ACCESS_DENIED)
                    return
                await self.send(text_data=json.dumps({"event": EVT_PING, "data": {}}))
        except asyncio.CancelledError:
            raise

    async def receive(self, text_data):
        pass  # server-push only

    async def group_event(self, event):
        payload = event["payload"]
        # If this user was just removed from the group, close their WebSocket
        # connection immediately so they stop receiving group events (#1329).
        # Mirrors BoardConsumer.board_event()'s self-eviction check — without
        # it, a removed member keeps a live socket to group_{id} and goes on
        # receiving group.updated, board.*, group.label.*, and member.* events
        # for a group they no longer belong to. The membership deletion has
        # already committed by the time this handler runs (broadcast_group_event
        # is always called via transaction.on_commit).
        #
        # This is the fast path only: that frame is published best-effort and
        # can be lost (#1462), so every frame is also gated on an access
        # re-check below (#1477).
        if (
            payload.get("event") == EVT_MEMBER_REMOVED
            and payload.get("data", {}).get("user_id") == self.scope["user"].id
        ):
            await self.close()
            return
        # A star belongs to one user (#1677): it is published on the group
        # channel so that user's other tabs sync, and every other subscriber
        # drops it here. Before the access re-check: nothing is forwarded.
        if payload.get("event") in GROUP_PER_USER_EVENTS and not per_user_event_visible(
            self.scope["user"].id, payload.get("data")
        ):
            return
        close_code = await self._access_close_code()
        if close_code is not None:
            # Lost access with no member.removed frame to say so (4003, the
            # code connect() uses for the same condition, so the client stops
            # rather than reconnecting into a 4003 anyway), or the check
            # itself failed (4503, see _access_close_code). Either way this
            # frame is not forwarded.
            await self.close(code=close_code)
            return
        # The acting user's own per-user fields (``is_starred`` on board.* and
        # group.created / group.updated) go to the actor's sockets only (#1705).
        scoped = without_actor_scoped_fields(
            payload.get("event"), payload.get("data"), self.scope["user"].id, event.get("actor_id"),
        )
        if payload.get("event") in BOARD_STATE_EVENTS and not await self._board_visible(
            payload.get("data")
        ):
            # Not a loss of group access: the socket stays open, and only this
            # board's frame is withheld (#1829).
            return
        if scoped is not payload.get("data"):
            payload = {**payload, "data": scoped}
        await self.send(text_data=json.dumps(payload))

    async def access_recheck(self, event):
        """Re-check access now, past the cache (#3062).

        Same as ``BoardConsumer.access_recheck``: sent when a group move
        commits, ahead of the move's ``group.updated`` frames on this channel,
        so a subscriber whose access came only through the group's old parent
        chain is closed (4003) before that frame arrives. Nothing is
        forwarded. A kept grant draws a new window and drops the cached board
        verdicts, as any re-check does. It waits a random 0 to
        ACCESS_RECHECK_JITTER_SECONDS first, as ``BoardConsumer.access_recheck``
        does and for the same reason; the move's frames wait behind it.
        """
        self._access_verified_at = None
        await asyncio.sleep(_jitter())
        # Forced, as in BoardConsumer.access_recheck: a keepalive check whose
        # read ran before the write committed may have cached a verdict meanwhile.
        close_code = await self._access_close_code(force=True)
        if close_code is not None:
            await self.close(code=close_code)

    async def _board_visible(self, data):
        """True if the subscriber has a role on the board a board.* frame describes (#1829).

        The same predicate as ``BoardConsumer`` and REST board detail: the
        ``get_board_role`` ladder, applied in bulk by ``get_board_roles``
        (#1929), so a group member blocked from one board by their own board
        membership does not receive that board's state on the group channel.
        Fails closed: a frame with no usable board id, a board that no longer
        exists, or a check that raises is withheld. Verdicts are cached per
        board until the group access check is next re-evaluated.
        """
        board_id = data.get("id") if isinstance(data, dict) else None
        if not isinstance(board_id, int) or isinstance(board_id, bool):
            return False
        # Bound to a local before the await: if an access re-check replaces
        # the cache meanwhile, these verdicts land in the discarded dict, not
        # in the fresh one. (Channels also runs one handler per socket at a time.)
        verdicts = self._board_verdicts
        if verdicts is None:
            verdicts = self._board_verdicts = {}
        if board_id in verdicts:
            return verdicts[board_id]
        try:
            resolved = await self._board_verdicts_for(board_id)
        except Exception as exc:  # noqa: BLE001 — fail closed on any check failure, see docstring
            # Class name only: the message can carry DB connection details.
            logger.warning(
                "group board-frame check failed: group_id=%s error=%s",
                self.group_id,
                type(exc).__name__,
            )
            return False
        verdicts.update(resolved)
        # A board the pass did not return (deleted, or an id no board has)
        # resolves to no role, and is cached as such like any other verdict.
        visible = resolved.get(board_id, False)
        verdicts[board_id] = visible
        return visible

    @database_sync_to_async
    def _board_verdicts_for(self, board_id):
        """``{board_id: has_role}`` for ``board_id`` and a batch of this group's boards (#1929).

        One pass, a fixed three queries (one for a ``can_access_all_content``
        user) whatever the batch size: the boards with their group ancestor
        chain, then ``get_board_roles``' two membership reads. The frame's own
        board is always in the batch (ordered first), even when it is not, or
        no longer, in this group; the rest are this group's boards, up to
        ``BOARD_VERDICT_BATCH``, so the frames that follow in a burst are
        answered from the cache. Every verdict comes from the same ladder as
        ``get_board_role``; only how the inputs are loaded differs.
        """
        user = self._live_user or self.scope["user"]
        boards = list(
            Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED)
            .filter(Q(pk=board_id) | Q(group_id=self.group_id))
            .order_by(
                Case(When(pk=board_id, then=Value(0)), default=Value(1), output_field=IntegerField()),
                "pk",
            )[:BOARD_VERDICT_BATCH]
        )
        return {bid: role is not None for bid, role in get_board_roles(user, boards).items()}

    async def _access_close_code(self, *, force=False):
        """None if the subscriber may still receive this group's frames (#1477),
        otherwise the code to close the socket with.

        Answered from the cache while the last successful check is younger
        than this socket's window (ACCESS_RECHECK_SECONDS plus jitter);
        otherwise, or when *force*, re-evaluated with the predicate connect()
        used. A failed check is never cached: the caller closes the socket.

        A definitive denial returns CLOSE_ACCESS_DENIED (4003); a check that
        raises (a DB outage, say) returns CLOSE_ACCESS_CHECK_FAILED (4503),
        which the client reconnects on (#2003) — same reasoning as
        ``BoardConsumer._access_close_code``.
        """
        try:
            allowed = await self._check_access(force=force)
        except Exception as exc:  # noqa: BLE001 — fail closed on any check failure, see docstring
            # Class name only: the message can carry DB connection details.
            logger.warning(
                "group access re-check failed: group_id=%s error=%s",
                self.group_id,
                type(exc).__name__,
            )
            return CLOSE_ACCESS_CHECK_FAILED
        return None if allowed else CLOSE_ACCESS_DENIED

    async def _check_access(self, *, force=False):
        """The throttled check behind _access_close_code, with errors left raised.

        True: access confirmed (cached, or re-evaluated with a new window
        drawn; *force* skips the cache). False: a definitive denial. Raises
        if the check itself fails, so the keepalive path can tell a denial
        from an error (#1483).
        """
        verified_at = self._access_verified_at
        if not force and verified_at is not None and _now() - verified_at < self._access_window:
            return True
        if not await self._refresh_access():
            return False
        self._access_verified_at = _now()
        self._access_window = ACCESS_RECHECK_SECONDS + _jitter()
        # Board verdicts expire with the access check they were cached under.
        self._board_verdicts = {}
        return True

    @database_sync_to_async
    def _has_access(self, user, group_id):
        return _user_can_access_group_id(user, group_id)

    @database_sync_to_async
    def _refresh_access(self):
        """Re-evaluate access mid-connection against a fresh User row (#1477).

        ``scope["user"]`` is the instance loaded at handshake time, so its
        ``can_access_all_content`` (which grants every group) would be as stale
        as the access decision this method exists to replace. A deactivated
        account has no access, matching the auth middleware, which refuses an
        inactive user at the handshake. So does a revoked handshake credential
        (logout, password change, deleted session or PAT — #1483); see
        accounts.ws_auth.load_live_ws_user, shared with BoardConsumer.
        """
        user = load_live_ws_user(self.scope)
        if user is None:
            return False
        self._live_user = user
        return _user_can_access_group_id(user, self.group_id)
