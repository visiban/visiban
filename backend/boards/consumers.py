import asyncio
import json
import logging
import secrets
import time
from channels.generic.websocket import AsyncWebsocketConsumer
from channels.db import database_sync_to_async
from accounts.ws_auth import WS_CREDENTIAL_SCOPE_KEY, load_live_ws_user, refuse_handshake
from visiban.authorization import authorize_account

from .broadcast import EVT_MEMBER_REMOVED, EVT_PING
from .models import Board
from .permissions import (
    ADMIN_ONLY_EVENTS,
    GROUP_ANCESTOR_SELECT_RELATED,
    MODERATOR_BEARING_EVENTS,
    PER_USER_EVENTS,
    admin_only_event_visible,
    audience_gate,
    get_board_role,
    invite_field_visible,
    moderator_field_visible,
    per_user_event_visible,
    role_audience_visible,
    site_admin_field_visible,
    without_actor_scoped_fields,
    without_admin_only_lane_threshold_config,
)

# How often (in seconds) the server sends a keepalive ping to each client.
# NATs and reverse proxies commonly drop idle WebSocket connections after
# 60–120 s of silence; 30 s keeps connections alive through most of them.
PING_INTERVAL = 30

# Base length, in seconds, of the window in which a socket can keep receiving
# board frames after its user loses access to the board, when the member.removed
# frame that would normally evict it at once is lost (#1477). Each socket adds
# its own jitter (ACCESS_RECHECK_JITTER_SECONDS below), so the bound is about 7 s.
#
# Why a re-check at all: eviction used to rest on one fire-and-forget frame.
# The publish is best-effort since #1462 (a channel-layer error is logged and
# swallowed), so a dropped member.removed left the socket open, streaming card
# titles and descriptions to a user who no longer has access. Access is now
# re-verified from the database before a frame is forwarded, which makes the
# member.removed frame a fast path rather than the only path.
#
# Why cached rather than per frame: a busy board fans every write out to every
# subscriber, so one access query per forwarded frame would multiply DB load by
# the subscriber count. With the cache each socket pays at most one re-check
# per window. Frames trigger it, and so does each keepalive ping (#1483), so
# an idle socket costs at most one re-check per PING_INTERVAL. 5 s (plus up to
# 2 s of jitter, below) is
# short next to the time it takes a human to act on a removal and well under
# PING_INTERVAL, while still collapsing a burst of frames (a bulk move, an
# import) into one query.
ACCESS_RECHECK_SECONDS = 5

# Random extra seconds, uniform in [0, ACCESS_RECHECK_JITTER_SECONDS], added to
# each socket's window and redrawn on every successful check. Why: every socket
# on a board connects at about the same time (a page load, a reconnect after a
# deploy) and is then re-checked on the same fan-out frames, so with one fixed
# window they would all expire together and send a herd of N access queries
# at once, queued on channels' single thread-sensitive DB executor. Spreading
# the expiries keeps that load flat. The cost is a longer worst case: a socket
# can forward frames for at most ACCESS_RECHECK_SECONDS +
# ACCESS_RECHECK_JITTER_SECONDS (about 7 s) after its last successful check.
ACCESS_RECHECK_JITTER_SECONDS = 2

# Close codes for a frame-path access re-check (docs/api/websocket-connecting.md). 4003
# means the check completed and found no access: the client treats it as final.
# 4503 means the check itself raised, a database outage for example: the
# client reconnects (the web app after its fixed 3 s reconnect delay;
# exponential backoff is tracked in #606).
# Why two codes (#2003): a single 4003 for both told a user who still has
# access that they had lost it, and kept their tab offline until a reload.
# Why 4503 and not the standard 1011 (#2142): Daphne passes a server close
# through autobahn, which accepts only 1000 and 3000-4999 there, so
# close(code=1011) raised inside the consumer; Daphne's crash handler then
# sent 1011 itself and logged an ERROR traceback, and disconnect() never ran
# (the channel-layer group kept the dead channel and the ping task was never
# canceled). 4503 follows the 4000 + HTTP status pattern of 4001 and 4003:
# 503, retry later, the status REST answers a backend outage with (#2143).
# Clients must keep treating 1011 as retryable too: Daphne still sends it
# when a consumer raises after accept, and a proxy may send it. Shared with
# GroupConsumer.
CLOSE_ACCESS_DENIED = 4003
CLOSE_ACCESS_CHECK_FAILED = 4503
# Close code for a handshake with no valid credential: the client treats it as
# "signed out" (the web app signs the user out, #2037). Shared with
# GroupConsumer; sent through refuse_handshake so it reaches the client (#2145).
CLOSE_NO_CREDENTIAL = 4001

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

# `is_moderator` visibility on member.* broadcast payloads is decided per
# subscriber by moderator_field_visible() (boards.permissions): admin/site_admin
# subscribers see it on every row; everyone else sees it only on the row that
# is their OWN membership, and it is stripped on every other row (#920/#1173/
# #1191). Broadcasts are fan-out without per-subscriber filtering, so this
# consumer applies the gate itself rather than relying on the REST-response
# stripping in BoardMembershipSerializer.to_representation, which cannot know
# the recipient's role at send time.
#
# The subscriber's role (`self._role`) is resolved at connect() and refreshed
# from the DB on any member.added/member.updated frame whose subject is the
# subscriber (#1332), so a demotion or promotion applies from that frame on.
# Role changes that emit no board-channel member.* frame (group-membership role
# changes, can_access_all_content toggles) apply at the next
# access re-check — on the first frame after the socket's re-check window
# (ACCESS_RECHECK_SECONDS plus jitter, at most about 7 s) has lapsed (#1477) —
# rather than only on reconnect.
# A board move to another group, a group move and a group delete re-check at
# once instead, through access_recheck below (#3062).
#
# moderator_field_visible() is defined in boards.permissions since #1114 so
# this consumer, the change-feed reader (BoardEventSerializer), and the two
# REST serializers (BoardFullSerializer.get_members, BoardMembershipSerializer)
# all call the same function rather than each restating the rule.


class BoardConsumer(AsyncWebsocketConsumer):
    # Monotonic time of the last successful access check. None means "never
    # verified" and forces a re-check on the next frame: fail closed rather
    # than trust a consumer that somehow skipped connect()'s check.
    _access_verified_at = None
    # This socket's current window: ACCESS_RECHECK_SECONDS plus its own jitter,
    # redrawn on each successful check.
    _access_window = ACCESS_RECHECK_SECONDS
    # True once connect() has added this socket to the board's channel-layer
    # group; only then does disconnect() discard it (#2145).
    _joined = False

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # Per-socket audience cache for gated frames (#2443, #2449):
        # {audience board id: (role or None, monotonic time resolved)}. Emptied
        # whenever the access re-check re-resolves, and an entry is served only
        # while younger than this socket's window, so it is never staler than
        # the access re-check itself. See _may_open_audience.
        self._audience_cache = {}
        # The live User row the last access check resolved (connect()'s
        # handshake user, then each _refresh_role), reused by the audience
        # lookup until the next re-resolve replaces it. None: load it fresh.
        self._live_user = None

    async def connect(self):
        self.board_id = self.scope["url_route"]["kwargs"]["board_id"]
        self.room = f"board_{self.board_id}"
        self._ping_task = None
        self._role = None
        user = self.scope["user"]

        # Every refusal below goes through refuse_handshake (accept, then
        # close at once) so the 4001/4003 reaches the client: a close before
        # accept is an HTTP 403 under Daphne (#2145). Each one returns before
        # the group_add, the ping task and any frame, so a refused socket
        # carries nothing but the accept and the close.
        if not user.is_authenticated or not self.scope.get(WS_CREDENTIAL_SCOPE_KEY):
            # No recorded credential (#1483) means nothing the re-check could
            # later find revoked, so the socket is never admitted. The auth
            # middleware records one on every authenticated handshake.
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

        role = await self._resolve_role(user, self.board_id)
        if role is None:
            await refuse_handshake(self, CLOSE_ACCESS_DENIED)
            return
        self._role = role
        self._live_user = user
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
        # A refused handshake never joined the room (#2145): skip the
        # channel-layer round trip, which could only fail (and log an ERROR
        # traceback) during a channel-layer outage.
        if self._joined:
            self._joined = False
            await self.channel_layer.group_discard(self.room, self.channel_name)

    async def _ping_loop(self):
        """Send a keepalive ping every PING_INTERVAL seconds.

        The message is a regular JSON text frame so the frontend can use it
        to reset its own inactivity timer without special protocol-level
        handling.  If the connection drops mid-send, the resulting exception
        is swallowed — disconnect() will clean up the task.

        Each ping first runs the same throttled access check as board_event
        (#1477, #1483), so a socket on a quiet board is still closed with 4003
        within PING_INTERVAL of losing access or of its credential being
        revoked, not only on its next board frame. PING_INTERVAL is longer
        than the re-check window, so this costs at most one check per ping.

        Only a definitive denial closes the socket here. A check that raises
        (a DB outage, say) is logged and skipped, the ping is still sent, and
        the next ping retries: nothing is forwarded on this path, so there is
        nothing to protect by closing, and even a reconnectable close would
        put every idle tab into a reconnect loop against the same outage.
        The frame path (board_event) still fails closed on an error, with
        CLOSE_ACCESS_CHECK_FAILED (#2003).
        """
        try:
            while True:
                await asyncio.sleep(PING_INTERVAL)
                try:
                    allowed = await self._check_access()
                except Exception as exc:  # noqa: BLE001 — retried at the next ping, see docstring
                    # Class name only: the message can carry DB connection details.
                    logger.warning(
                        "board access re-check failed during keepalive: board_id=%s error=%s",
                        self.board_id,
                        type(exc).__name__,
                    )
                    allowed = True
                if not allowed:
                    self._role = None
                    await self.close(code=CLOSE_ACCESS_DENIED)
                    return
                await self.send(text_data=json.dumps({"event": EVT_PING, "data": {}}))
        except asyncio.CancelledError:
            raise

    async def receive(self, text_data):
        pass  # server-push only

    async def board_event(self, event):
        payload = event["payload"]
        # If this user was just removed from the board, close their WebSocket
        # connection immediately so they stop receiving board events.  The
        # membership deletion has already committed by the time this handler
        # runs (broadcast_board_event is always called via transaction.on_commit).
        # This is the fast path only: if the frame is lost, the access re-check
        # below evicts the socket on a later frame instead (#1477).
        if (
            payload.get("event") == EVT_MEMBER_REMOVED
            and payload.get("data", {}).get("user_id") == self.scope["user"].id
        ):
            await self.close()
            return
        data = payload.get("data") or {}
        # Per-user events (stars, saved filters) are one user's own state: they
        # go out on the shared board channel so that user's other tabs sync,
        # and only that user's sockets forward them (#1677). Dropped before the
        # access re-check because nothing is forwarded on this path.
        if payload.get("event") in PER_USER_EVENTS and not per_user_event_visible(
            self.scope["user"].id, data
        ):
            return
        moderator_bearing = payload.get("event") in MODERATOR_BEARING_EVENTS
        subject_user_id = None
        if moderator_bearing:
            # `user` shape is whatever the writer stored — never assume a dict
            # (a malformed payload must fail closed, not raise).
            subject = data.get("user")
            subject_user_id = subject.get("id") if isinstance(subject, dict) else None
        # Re-verify access before forwarding anything (#1477). The
        # member.removed self-close above is only the fast path: that frame is
        # published best-effort and can be lost (#1462), and a socket must not
        # go on forwarding board data to a user who has lost access. The check
        # is served from a short cache (see ACCESS_RECHECK_SECONDS and
        # ACCESS_RECHECK_JITTER_SECONDS).
        #
        # A member.added/member.updated frame about THIS subscriber forces the
        # check past the cache: their own board role may just have changed
        # (#1332), and without a refresh a board admin demoted to viewer keeps
        # the admin-only `is_moderator` / `is_site_admin` columns (and a
        # promoted viewer stays under-exposed — the inverse of #1191). Forcing
        # it means this very frame is filtered by the new role.
        #
        # Why re-resolve from the DB rather than trust `data["role"]`: the
        # payload carries only the *explicit* membership role, while the
        # effective role also depends on ownership, group inheritance and
        # can_access_all_content (get_board_role's ladder). Trusting the
        # payload would e.g. demote a site_admin who also happens to hold a
        # viewer row. The lookup's query count is small but not fixed: it
        # depends on which rung of the ladder decides (all-content and
        # ownership need no membership query; a group-inherited role also reads
        # the user's group memberships), with the group-ancestor chain
        # pre-joined in _lookup_role so the count does not grow with nesting
        # depth.
        is_self_subject = subject_user_id is not None and subject_user_id == self.scope["user"].id
        close_code = await self._access_close_code(force=is_self_subject)
        if close_code is not None:
            # No effective access any more (4003: a removal whose
            # member.removed frame was lost, or one that committed after this
            # frame was queued — the code connect() uses for the same
            # condition, so the client stops rather than reconnecting into a
            # 4003 anyway), or the check itself failed (4503, see
            # _access_close_code). Either way this frame is not forwarded.
            self._role = None
            await self.close(code=close_code)
            return
        # Admin-only events (#1967: the share link's state) go to admin /
        # site_admin subscribers only. Judged after the access re-check so the
        # role is the re-resolved one: a demoted admin stops receiving them
        # within the same window as every other role-gated field.
        if payload.get("event") in ADMIN_ONLY_EVENTS and not admin_only_event_visible(self._role):
            return
        # A frame gated to a second board (#2443: the sibling frame, gated to
        # the PARENT's board) goes only to a subscriber who can also open that
        # board. Judged after the access re-check, from a per-socket cache that
        # is never staler than that re-check (#2449, see _may_open_audience);
        # an absent or malformed audience, or a failed check, drops it.
        gated, audience = audience_gate(payload.get("event"), data, event.get("audience_board_id"))
        if gated and (audience is None or not await self._may_open_audience(audience)):
            return
        # A frame gated by role on this board (#2452: card.extension_changed,
        # gated to the extension's min_role). Judged on the role the access
        # re-check above resolved, so a demotion applies within the same window
        # as every other role-gated frame. An absent or malformed audience
        # drops it.
        if not role_audience_visible(payload.get("event"), event.get("audience_min_role"), self._role):
            return
        # Strip `is_moderator` from member.added/member.updated payloads when
        # the subscriber is below admin role (#978).  REST responses already
        # strip the field via BoardMembershipSerializer.to_representation
        # (#920); the broadcast surface needs the same gate here because it
        # has no per-subscriber filter at the serializer layer.
        #
        # A non-admin subscriber still sees the flag on the row that is their
        # OWN membership (#1191, mirroring the /full/ self-row exception from
        # #1173) — everyone else's row stays stripped.
        if moderator_bearing:
            hidden = set()
            if "is_moderator" in data and not moderator_field_visible(
                self._role, self.scope["user"].id, subject_user_id
            ):
                hidden.add("is_moderator")
            # `is_site_admin` drives the admin member-controls lock (#1290);
            # only admin/site_admin subscribers get it, with no self-row case.
            if "is_site_admin" in data and not site_admin_field_visible(self._role):
                hidden.add("is_site_admin")
            # `invite` on a member.added from an invite redemption (#1677):
            # it drives the admin-only invite list, so admin/site_admin only.
            if "invite" in data and not invite_field_visible(self._role):
                hidden.add("invite")
            if hidden:
                payload = {**payload, "data": {k: v for k, v in data.items() if k not in hidden}}
        # The acting user's own per-user fields (``is_starred`` on board.created
        # / board.updated) go to the actor's sockets only (#1705). The actor id
        # rides beside the envelope on the channel-layer message; a frame
        # without one omits the fields for everyone.
        scoped = without_actor_scoped_fields(
            payload.get("event"), payload.get("data"), self.scope["user"].id, event.get("actor_id"),
        )
        if scoped is not payload.get("data"):
            payload = {**payload, "data": scoped}
        # The threshold config of an admin-only swimlane field (#2217) goes to
        # admin / site_admin subscribers only. Judged on the role re-resolved by
        # the access re-check above, and on the row's own flag: the frame is
        # live, so that flag is the current one.
        lane_fields = without_admin_only_lane_threshold_config(
            payload.get("event"), payload.get("data"), self._role,
        )
        if lane_fields is not payload.get("data"):
            payload = {**payload, "data": lane_fields}
        await self.send(text_data=json.dumps(payload))

    async def access_recheck(self, event):
        """Re-check access now, past the cache (#3062).

        Sent by ``boards.broadcast.request_access_recheck`` when a group move,
        a group delete or a board's move to another group commits: those
        writes can end inherited access for users with no ``member.removed``
        frame to name them. Nothing is forwarded. A socket that kept access
        stays open with its role refreshed; one that lost it closes with 4003,
        or 4503 if the check itself fails, the frame path's codes. The cached
        verdict is dropped first, so even a failed check leaves none for the
        next frame to reuse.

        The check waits a random 0 to ACCESS_RECHECK_JITTER_SECONDS first, for
        the reason that jitter exists: one write asks every socket on up to
        hundreds of channels at once, and without it they would all queue
        their access queries on the single DB executor together. The wait
        delays nothing else on this socket: a consumer handles one message at
        a time, so the write's frames that follow wait for the check.
        """
        self._access_verified_at = None
        await asyncio.sleep(_jitter())
        # Forced: during the wait the keepalive can finish a check whose read
        # ran before this write committed and cache a fresh verdict from it.
        close_code = await self._access_close_code(force=True)
        if close_code is not None:
            self._role = None
            await self.close(code=close_code)

    async def _access_close_code(self, *, force=False):
        """None if the subscriber may still receive this board's frames (#1477),
        otherwise the code to close the socket with.

        Answered from the cache while the last successful check is younger
        than this socket's window (ACCESS_RECHECK_SECONDS plus jitter);
        otherwise, or when *force*, re-resolved through _refresh_role, which
        runs the same get_board_role ladder that connect() used, so the
        handshake and the re-check cannot disagree about who has access. A
        successful check also refreshes ``self._role`` and draws a new
        window. A failed one is never cached: the caller closes the socket.

        A definitive denial returns CLOSE_ACCESS_DENIED (4003). A check that
        raises (a DB outage, say) returns CLOSE_ACCESS_CHECK_FAILED (4503).
        Why fail closed on an error at all: forwarding would send board data
        on an unverified grant. Why not 4003 (#2003): the client treats 4003
        as final, so a brief outage would tell users who still have access
        that they lost it and keep their tabs offline until a reload. With
        4503 the client reconnects (the web app after its fixed 3 s delay;
        backoff is #606); while the outage lasts the handshake fails too and
        the client keeps retrying, and once the DB is back the reconnect
        re-runs connect()'s full access check. Why not 1011: Daphne cannot
        send it in a server close (#2142, see CLOSE_ACCESS_CHECK_FAILED).
        Why not let the exception escape: Daphne would send 1011, but the
        log line would carry the exception message, which can include DB
        connection details, and disconnect() would never run.
        """
        try:
            allowed = await self._check_access(force=force)
        except Exception as exc:  # noqa: BLE001 — fail closed on any check failure, see docstring
            # Class name only: the message can carry DB connection details.
            logger.warning(
                "board access re-check failed: board_id=%s error=%s",
                self.board_id,
                type(exc).__name__,
            )
            return CLOSE_ACCESS_CHECK_FAILED
        return None if allowed else CLOSE_ACCESS_DENIED

    async def _check_access(self, *, force=False):
        """The throttled check behind _access_close_code, with errors left raised.

        True: access confirmed (from the cache, or re-resolved — which also
        refreshes ``self._role`` and draws a new window). False: a definitive
        denial. Raises if the check itself fails. Split out so the keepalive
        path can tell a denial from an error (#1483); _access_close_code maps
        the two to different close codes for the frame path (#2003).
        """
        verified_at = self._access_verified_at
        if not force and verified_at is not None and _now() - verified_at < self._access_window:
            return True
        # Re-resolving: forget every audience answer and the live user from the
        # previous window first (#2449), so a revoked (or newly granted) role on
        # an audience board is seen no later than this subscriber's own access.
        # Cleared before the await so a failed check leaves nothing to reuse.
        self._audience_cache.clear()
        self._live_user = None
        role = await self._refresh_role()
        if role is None:
            return False
        self._role = role
        self._access_verified_at = _now()
        self._access_window = ACCESS_RECHECK_SECONDS + _jitter()
        return True

    async def _may_open_audience(self, board_id):
        """True only if this socket's live user has a role on *board_id* (#2443).

        For a frame gated by :func:`boards.permissions.audience_gate`. Any
        failure of the check (a DB error, say) answers False: the frame is
        withheld, the socket stays open (the subscriber still has access to
        this board, which the re-check just confirmed).

        Why cached (#2449): a sibling frame fires on every link, unlink, move,
        archive, restore, delete, block or unblock of any child, and Channels
        runs every socket's DB work in a process on one shared thread, so a
        fresh lookup per socket per frame serializes 3-6 queries per subscriber
        across all sockets. The answer, allow or deny alike, is reused only
        while younger than this socket's access window, and the cache is
        emptied whenever _check_access re-resolves (including the forced
        self-subject refresh). So a lost or newly granted audience role is seen
        within the same bound as the subscriber's own access (about 7 s),
        never later. A failed check is never cached. The lookup reuses the
        user row the access check loaded in this window instead of reloading
        it; with none (a fresh socket state), it loads one.
        """
        cached = self._audience_cache.get(board_id)
        if cached is not None and _now() - cached[1] < self._access_window:
            return cached[0] is not None
        # Stamped before the read, and stored only if no access re-resolve
        # (the keepalive's, say) ran while it was in flight, so an entry is
        # never younger than the state it was read from.
        started, epoch = _now(), self._access_verified_at
        try:
            role = await self._audience_role(board_id, self._live_user)
        except Exception as exc:  # noqa: BLE001 — fail closed on any check failure
            logger.warning(
                "board audience check failed: board_id=%s error=%s", self.board_id, type(exc).__name__,
            )
            return False
        if self._access_verified_at == epoch:
            self._audience_cache[board_id] = (role, started)
        return role is not None

    @database_sync_to_async
    def _audience_role(self, board_id, user=None):
        return audience_role(self.scope, board_id, user=user)

    @database_sync_to_async
    def _resolve_role(self, user, board_id):
        return _lookup_role(user, board_id)

    @database_sync_to_async
    def _refresh_role(self):
        """Re-resolve the subscriber's effective role mid-connection (#1332, #1477).

        Re-reads the User row as well as the board: ``scope["user"]`` is the
        instance loaded at handshake time, so its ``can_access_all_content``
        (the top rung of get_board_role's ladder) would be just as stale as
        the cached role this method exists to replace. A deactivated account
        resolves to no access, matching the auth middleware, which refuses an
        inactive user at the handshake.

        So does a revoked handshake credential (#1483): after a logout, a
        password change, a deleted session or a deleted/expired PAT,
        load_live_ws_user returns None and the socket closes with 4003.
        """
        user = load_live_ws_user(self.scope)
        # Kept for the audience lookup in this window (#2449); None on a denial.
        self._live_user = user
        if user is None:
            return None
        return _lookup_role(user, self.board_id)


def audience_role(scope, board_id, user=None):
    """The socket's live user's effective role on *board_id*, or None (sync; ORM).

    Same ladder as the access re-check (``_refresh_role``). *user* is the live
    row that re-check loaded in the current window (#2449), so a revoked
    credential or a deactivated account is no role anywhere once that window
    ends; without one, the row is loaded here, through the same
    ``load_live_ws_user``.
    """
    if user is None:
        user = load_live_ws_user(scope)
    if user is None:
        return None
    return _lookup_role(user, board_id)


def _lookup_role(user, board_id):
    """Effective role of *user* on board *board_id*, or None (sync; ORM).

    The group-ancestor chain is joined up front because get_board_role walks
    it in Python: without the select_related, a role inherited from a nested
    group costs one lazy ``.parent`` fetch per level, and this now runs on
    every self-subject member frame, not only at connect() (#1332).
    """
    try:
        board = Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED).get(pk=board_id)
    except Board.DoesNotExist:
        return None
    return get_board_role(user, board)
