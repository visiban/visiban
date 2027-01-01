"""Board invites (#1444, #439): emailed invites, shareable links, and the join flow.

Admin endpoints are mixed into ``BoardViewSet``:

- ``GET    /boards/<id>/invite-links/``            — list (board admin)
- ``POST   /boards/<id>/invite-links/``            — create a shareable link (board admin, #439)
- ``POST   /boards/<id>/invite-links/send/``       — email one invite (board admin)
- ``DELETE /boards/<id>/invite-links/<link_id>/``  — revoke (board admin)

``JoinBoardView`` serves ``/boards/join/<token>/``: a public preview (GET) and
the authenticated redemption (POST). Redemption rules live in
``boards/invites.py``.
"""

import datetime
import logging

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from drf_spectacular.utils import extend_schema, inline_serializer
from rest_framework import serializers as drf_serializers, status
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.generics import get_object_or_404
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import INVITE_CREATE_SCOPES, TokenHasScope
from groups.views import JoinGroupRateThrottle
from visiban.authorization import invite_creator_is_valid
from visiban.invite_email import InviteEmailBadRequestSerializer, InviteEmailErrorSerializer
from visiban.invite_recipient import (
    MISMATCH_CODE as RECIPIENT_MISMATCH_CODE,
    MISMATCH_DETAIL as RECIPIENT_MISMATCH_DETAIL,
    recipient_admits,
)
from visiban.permissions import MustNotHavePendingPasswordChange, MustNotHavePendingUsernameChange
from visiban.pagination import capped_history, count_header_parameters, set_count_headers
from visiban.utils import get_client_ip

from .. import broadcast as _broadcast
from .. import invites as _invites
from ..models import Board, BoardInviteLink, BoardInviteRedemption, BoardMembership
from ..permissions import SITE_ADMIN, get_board_role
from ..serializers import (
    BoardInviteLinkCreateBadRequestSerializer,
    BoardInviteLinkCreateResponseSerializer,
    BoardInviteLinkCreateSerializer,
    BoardInviteLinkEmailSerializer,
    BoardInviteLinkSerializer,
)
from ._helpers import get_board_for_user, lock_board_row_or_404, require_board_admin_reread

logger = logging.getLogger(__name__)

# Pending emailed invites per board — the same ceiling as a group's (#731).
BOARD_MAX_PENDING_EMAILED_INVITES = 50

# Active shareable links per board (#439) — the same ceiling as a group's.
# Emailed invites have their own cap above and never count against this one.
BOARD_MAX_ACTIVE_SHAREABLE_LINKS = 5

# Used/expired/revoked invites returned by the list, most recent first.
BOARD_INVITE_LIST_MAX_PAST = 50

_GONE_DETAILS = {
    "revoked": "This invite is no longer valid.",
    "used": "This invite has already been used.",
    "expired": "This invite has expired.",
}

_GoneSerializer = inline_serializer(
    name="BoardInviteGone",
    fields={"code": drf_serializers.CharField(), "detail": drf_serializers.CharField()},
)


_INVITES_NEED_ADMIN = "You must be a board admin to manage invites."


def _require_board_admin(pk, user):
    board, role = get_board_for_user(pk, user, slim=True)
    if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
        raise PermissionDenied(_INVITES_NEED_ADMIN)
    return board


class BoardInviteLinksMixin:
    """Invite endpoints for ``BoardViewSet`` (#1444)."""

    # Lets an action below ask a scoped token for more (``TokenHasScope``).
    required_scopes = ()

    @extend_schema(
        summary="List a board's invites",
        description=(
            "Every pending invite plus the most recent "
            f"{BOARD_INVITE_LIST_MAX_PAST} used, expired or revoked ones, newest first. "
            "Since 1.3, `X-Total-Count` and `X-Truncated` say whether older past invites were left out."
        ),
        methods=["GET"],
        responses=BoardInviteLinkSerializer(many=True),
        parameters=count_header_parameters(
            "Since 1.3. Number of invites on the board: every pending one plus every past one.",
            f"Since 1.3. `true` when more than {BOARD_INVITE_LIST_MAX_PAST} past invites exist "
            "and the oldest were left out, otherwise `false`.",
        ),
    )
    @extend_schema(
        summary="Create a shareable invite link for a board",
        methods=["POST"],
        request=BoardInviteLinkCreateSerializer,
        responses={
            201: BoardInviteLinkCreateResponseSerializer,
            # Cap-reached {detail} or DRF field errors {field: [...]}.
            400: BoardInviteLinkCreateBadRequestSerializer,
        },
    )
    # pagination_class=None: a bare array, like the group invite list (#1359).
    @action(
        detail=True, methods=["get", "post"], url_path="invite-links", pagination_class=None,
        required_scopes=INVITE_CREATE_SCOPES,
    )
    def invite_links(self, request, pk=None):
        board = _require_board_admin(pk, request.user)
        if request.method == "POST":
            return self._create_shareable_invite_link(request, board)
        now = timezone.now()
        base = BoardInviteLink.objects.filter(board=board).select_related("created_by")
        pending_q = Q(revoked_at__isnull=True, used_at__isnull=True) & (
            Q(expires_at__isnull=True) | Q(expires_at__gt=now)
        )
        # Every pending invite (bounded by the send cap) plus only the most
        # recent past ones: the history otherwise grows without bound.
        pending = list(base.filter(pending_q).order_by("-created_at", "-pk"))
        # The cap used to be silent (#1885): the headers now say how many
        # invites the board has and whether older past ones were left out.
        past, past_total = capped_history(
            base.exclude(pending_q).order_by("-created_at", "-pk"), BOARD_INVITE_LIST_MAX_PAST,
        )
        links = sorted(pending + past, key=lambda link: (link.created_at, link.pk), reverse=True)
        context = {"board": board, "sender_admits_memo": {}, "sender_admin_memo": {}}
        return set_count_headers(
            Response(BoardInviteLinkSerializer(links, many=True, context=context).data),
            total=len(pending) + past_total, returned=len(links),
        )

    def _create_shareable_invite_link(self, request, board):
        """Mint a shareable ``delivery=link`` invite (#439).

        Order: permission (the caller already passed ``_require_board_admin``),
        validation, then the cap under a board row lock so two concurrent
        creates cannot both read 4. Throttled by the viewset's default user
        rate, like the group link create; the cap bounds what a burst can mint.
        The raw token is returned once, in this response, and never again.
        """
        serializer = BoardInviteLinkCreateSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        validated = serializer.validated_data

        with transaction.atomic():
            lock_board_row_or_404(board)
            require_board_admin_reread(request.user, board, message=_INVITES_NEED_ADMIN)
            active = _invites.live_invite_count(board, delivery=BoardInviteLink.Delivery.LINK)
            if active >= BOARD_MAX_ACTIVE_SHAREABLE_LINKS:
                return Response(
                    {
                        "detail": (
                            f"Maximum of {BOARD_MAX_ACTIVE_SHAREABLE_LINKS} active invite links "
                            "reached. Revoke a link to create a new one."
                        ),
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            link, raw_token = BoardInviteLink.generate(
                board=board,
                created_by=request.user,
                name=validated["name"].strip(),
                role=validated["role"],
                expires_at=timezone.now() + datetime.timedelta(days=int(validated["expiry_days"])),
                single_use=validated["single_use"],
                delivery=BoardInviteLink.Delivery.LINK,
            )
            # Minimal {id}: non-admin subscribers receive it too, so
            # clients refetch the admin-only list.
            _broadcast.record_board_event(
                board.pk, _broadcast.EVT_INVITE_LINK_CREATED, {"id": link.pk}, actor_id=request.user.pk,
            )

        logger.info(
            "Board invite link created. token=%s board_id=%s user_id=%s single_use=%s",
            link.prefix, board.pk, request.user.pk, link.single_use,
        )
        # Never persisted: the row stores only the hash.
        link.token = raw_token
        context = {"board": board, "sender_admits_memo": {}, "sender_admin_memo": {}}
        return Response(
            BoardInviteLinkCreateResponseSerializer(link, context=context).data,
            status=status.HTTP_201_CREATED,
        )

    @extend_schema(
        summary="Email a single-use board invite to one address",
        request=BoardInviteLinkEmailSerializer,
        responses={
            202: inline_serializer(
                name="BoardInviteEmailSent",
                fields={
                    "detail": drf_serializers.CharField(),
                    "sent_to": drf_serializers.CharField(),
                    "delivery": drf_serializers.CharField(required=False),
                },
            ),
            400: InviteEmailBadRequestSerializer,
            403: InviteEmailErrorSerializer,
            502: InviteEmailErrorSerializer,
        },
    )
    @action(
        detail=True, methods=["post"], url_path="invite-links/send",
        required_scopes=INVITE_CREATE_SCOPES,
    )
    def invite_link_send(self, request, pk=None):
        """Mint a single-use invite and email it to one address.

        Same order as the group send (#731): feature gate, permission,
        validation, cap under a board row lock, throttles last (so a refused
        request spends no budget), mint, send after commit, and on a failed
        send revoke the invite and refund the throttles. The response is
        identical whatever the address — member, existing user, or nobody — so
        the endpoint cannot be used to probe which addresses have accounts.
        The raw token travels only in the email.
        """
        from visiban import invite_email

        if not invite_email.invite_email_enabled():
            return Response(
                {
                    "code": invite_email.CODE_INVITE_EMAIL_DISABLED,
                    "detail": "Sending invites by email is disabled on this instance.",
                },
                status=status.HTTP_403_FORBIDDEN,
            )

        board = _require_board_admin(pk, request.user)

        serializer = BoardInviteLinkEmailSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        validated = serializer.validated_data

        with transaction.atomic():
            # Lock the board row so two concurrent sends cannot both read 49.
            lock_board_row_or_404(board)
            require_board_admin_reread(request.user, board, message=_INVITES_NEED_ADMIN)
            # Invites whose sender was deleted or is no longer a board admin
            # are dead (they list as revoked) and must not hold cap slots.
            pending = _invites.live_invite_count(board, delivery=BoardInviteLink.Delivery.EMAIL)
            if pending >= BOARD_MAX_PENDING_EMAILED_INVITES:
                return Response(
                    {
                        "code": "invite_email_cap_reached",
                        "detail": (
                            f"Maximum of {BOARD_MAX_PENDING_EMAILED_INVITES} pending emailed "
                            "invites per board. Revoke some or wait for them to expire."
                        ),
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            recorded_throttles = invite_email.check_send_throttles(request, self, board_id=board.pk)
            link, raw_token = BoardInviteLink.generate(
                board=board,
                created_by=request.user,
                role=validated["role"],
                expires_at=timezone.now() + datetime.timedelta(days=int(validated["expiry_days"])),
                single_use=True,
                delivery=BoardInviteLink.Delivery.EMAIL,
                # Bind the invite to this address (#1678); only a keyed hash is stored.
                recipient_email=validated["email"],
            )
            # Minimal {id}: non-admin subscribers receive it too, so
            # clients refetch the admin-only list.
            _broadcast.record_board_event(
                board.pk, _broadcast.EVT_INVITE_LINK_CREATED, {"id": link.pk}, actor_id=request.user.pk,
            )

        # After the commit: an SMTP session must never run under the row lock.
        message = invite_email.build_board_invite_message(
            board_name=board.name,
            inviter_name=request.user.username,
            raw_token=raw_token,
            expires_at=link.expires_at,
            to=validated["email"],
        )
        error_code = invite_email.send_invite_message(
            message, link_pk=link.pk, prefix=link.prefix, actor_id=request.user.pk, kind="board",
        )
        if error_code is not None:
            invite_email.refund_send_throttles(recorded_throttles)
            # An invite whose email never left would sit in the list as a live
            # credential nobody holds — revoke it so the admin can retry.
            with transaction.atomic():
                BoardInviteLink.objects.filter(pk=link.pk).update(
                    revoked_at=timezone.now(), revoked_by=request.user,
                )
                # Minimal {id}: non-admin subscribers receive it too, so
                # clients refetch the admin-only list.
                _broadcast.record_board_event(
                    board.pk, _broadcast.EVT_INVITE_LINK_REVOKED, {"id": link.pk}, actor_id=request.user.pk,
                )
            return Response(
                {
                    "code": error_code,
                    "detail": "The invite email could not be sent. The invite was revoked.",
                },
                status=status.HTTP_502_BAD_GATEWAY,
            )

        body = {"detail": "Invite sent", "sent_to": validated["email"]}
        if invite_email.delivers_to_console():
            body["delivery"] = "console"
        return Response(body, status=status.HTTP_202_ACCEPTED)

    @extend_schema(
        summary="Revoke a board invite",
        responses={204: None, 400: inline_serializer(
            name="BoardInviteRevokeRefused", fields={"detail": drf_serializers.CharField()},
        )},
    )
    # Digits-only link_id, so this pattern can never match invite-links/send/.
    @action(detail=True, methods=["delete"], url_path=r"invite-links/(?P<link_id>[0-9]+)")
    def revoke_invite_link(self, request, pk=None, link_id=None):
        """Revoke a pending invite. Any board admin may revoke any admin's invite."""
        board = _require_board_admin(pk, request.user)
        with transaction.atomic():
            link = get_object_or_404(
                BoardInviteLink.objects.select_for_update(),
                pk=link_id, board=board, revoked_at__isnull=True,
            )
            require_board_admin_reread(request.user, board, message=_INVITES_NEED_ADMIN)
            # Revoking a consumed invite would flip its status from "used" to
            # "revoked" and lose the record that it was redeemed.
            if link.used_at is not None:
                return Response(
                    {"detail": "This invite has already been used and cannot be revoked."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            link.revoked_at = timezone.now()
            link.revoked_by = request.user
            link.save(update_fields=["revoked_at", "revoked_by"])
            # Minimal {id}: non-admin subscribers receive it too, so
            # clients refetch the admin-only list.
            _broadcast.record_board_event(
                board.pk, _broadcast.EVT_INVITE_LINK_REVOKED, {"id": link.pk}, actor_id=request.user.pk,
            )
        return Response(status=status.HTTP_204_NO_CONTENT)


def _gone(code):
    return Response({"code": code, "detail": _GONE_DETAILS[code]}, status=status.HTTP_410_GONE)


def _not_found():
    return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)


class JoinBoardView(APIView):
    """Board invite join flow (#1444).

    GET  /boards/join/<token>/ — public; what the invite grants.
    POST /boards/join/<token>/ — authenticated; redeem it.

    Shares the ``join_group`` per-IP throttle bucket with the group join view:
    board and group join attempts from one address draw from one budget, so an
    attacker cannot double their token-scanning rate by alternating kinds.
    """

    throttle_classes = [JoinGroupRateThrottle]

    def get_permissions(self):
        if self.request.method == "GET":
            return [AllowAny()]
        return [
            IsAuthenticated(),
            MustNotHavePendingPasswordChange(),
            MustNotHavePendingUsernameChange(),
            TokenHasScope(),
        ]

    @extend_schema(
        summary="Preview a board invite",
        responses={
            200: inline_serializer(
                name="BoardJoinPreview",
                fields={
                    "board_id": drf_serializers.IntegerField(),
                    "board_name": drf_serializers.CharField(),
                    "role": drf_serializers.CharField(),
                    "can_register": drf_serializers.BooleanField(),
                },
            ),
            404: inline_serializer(name="BoardJoinNotFound", fields={"detail": drf_serializers.CharField()}),
            410: _GoneSerializer,
        },
    )
    def get(self, request, token):
        # Intentionally public: the token is a capability (160 bits from
        # secrets.token_hex(20), rate-limited per IP, invalidated by revocation,
        # use or expiry). Disclosing the board name and role to its holder is
        # by design so an invitee can see what they are joining before signing
        # in — the same #801 capability model as the group join preview.
        link = BoardInviteLink.lookup_by_token(str(token))
        if link is None:
            return _not_found()
        board = _invites.load_board(link.board_id)
        has_access = request.user.is_authenticated and get_board_role(request.user, board) is not None
        code = _invites.unusable_code(link, caller_has_access=has_access)
        if code is None and not invite_creator_is_valid(link, board=board):
            # The sender can no longer add people (deactivated, or no longer an
            # admin of this board): to the holder the invite is simply dead.
            code = "revoked"
        if code is not None:
            logger.info(
                "Board invite preview refused. token=%s code=%s ip=%s",
                link.prefix, code, get_client_ip(request),
            )
            return _gone(code)
        # can_register: advisory bit only, never the reason — see
        # groups.views.JoinGroupView.get for the disclosure reasoning (#1481).
        return Response({
            "board_id": board.pk,
            "board_name": board.name,
            "role": link.role,
            "can_register": _invites.board_link_can_register(link),
        })

    @extend_schema(
        summary="Join a board with an invite",
        request=None,
        responses={
            200: inline_serializer(
                name="BoardJoinResult",
                fields={
                    "board_id": drf_serializers.IntegerField(),
                    "board_name": drf_serializers.CharField(),
                    "role": drf_serializers.CharField(),
                    "created": drf_serializers.BooleanField(),
                },
            ),
            201: inline_serializer(
                name="BoardJoinCreated",
                fields={
                    "board_id": drf_serializers.IntegerField(),
                    "board_name": drf_serializers.CharField(),
                    "role": drf_serializers.CharField(),
                    "created": drf_serializers.BooleanField(),
                },
            ),
            403: inline_serializer(
                name="BoardJoinRecipientMismatch",
                fields={"code": drf_serializers.CharField(), "detail": drf_serializers.CharField()},
            ),
            404: inline_serializer(name="BoardJoinPostNotFound", fields={"detail": drf_serializers.CharField()}),
            410: _GoneSerializer,
        },
    )
    def post(self, request, token):
        user = request.user
        ip = get_client_ip(request)
        token_hash = BoardInviteLink._hash_token(str(token))
        with transaction.atomic():
            # Board row first, then the invite row (#1631). A board delete
            # holds the board row from the start of its cascade and reaches
            # this invite only at its collector DELETE, so a join that locked
            # the invite first and inserted the membership and redemption
            # rows under it made the delete fail its deferred foreign keys at
            # COMMIT (a 500); locking the board after the invite would
            # deadlock against that delete instead. The board id is read
            # unlocked (an invite never changes board) and re-checked by the
            # invite lock below. A join that queued behind a board delete
            # finds the board gone and answers 404 with nothing written.
            board_id = (
                BoardInviteLink.objects.filter(token_hash=token_hash)
                .values_list("board_id", flat=True).first()
            )
            if board_id is None:
                return _not_found()
            # FOR NO KEY UPDATE: the container delete's board-lock mode (and
            # the member writers'), so the two queue whole, and unlike FOR
            # UPDATE it does not block a card insert's FOR KEY SHARE on the
            # board. Invite revokes hold only the invite row and take no board
            # lock (BoardEvent.board_id is a plain integer, not a foreign
            # key), so nothing holds an invite row while waiting on the board
            # and this board -> invite order cannot deadlock.
            lock_board_row_or_404(Board(pk=board_id), no_key=True)
            link = BoardInviteLink.objects.select_for_update().filter(
                token_hash=token_hash, board_id=board_id,
            ).first()
            if link is None:
                return _not_found()
            # The lock is taken on the bare row (select_for_update cannot lock
            # the nullable side of an outer join); relations load afterwards.
            board = _invites.load_board(link.board_id)
            has_access = get_board_role(user, board) is not None
            code = _invites.unusable_code(link, caller_has_access=has_access)
            if code is None and not invite_creator_is_valid(link, board=board):
                code = "revoked"
            if code is not None:
                logger.info(
                    "Board invite redemption refused. token=%s code=%s user_id=%s ip=%s",
                    link.prefix, code, user.pk, ip,
                )
                return _gone(code)

            if link.single_use and link.used_at is not None:
                # Already consumed, and the caller already has access (else
                # unusable_code would have refused): typically the account
                # whose registration redeemed it, following up from the SPA.
                # Grant nothing; report whether this invite created their
                # membership so the SPA shows "joined" rather than "already
                # had access" after sign-up.
                prior = BoardInviteRedemption.objects.filter(invite=link, user=user).first()
                created = bool(prior and prior.membership_created)
                http_status = status.HTTP_200_OK
            else:
                # An emailed invite is bound to the address it was sent to
                # (#1678). Checked here, on the locked row and before anything
                # is written, so a refusal leaves the invite unconsumed for
                # the person it was sent to. Unbound invites (shareable
                # links, emailed invites from before #1678) pass.
                if not recipient_admits(link, user):
                    logger.info(
                        "Board invite redemption refused. token=%s code=%s user_id=%s ip=%s",
                        link.prefix, RECIPIENT_MISMATCH_CODE, user.pk, ip,
                    )
                    return Response(
                        {"code": RECIPIENT_MISMATCH_CODE, "detail": RECIPIENT_MISMATCH_DETAIL},
                        status=status.HTTP_403_FORBIDDEN,
                    )
                created = _invites.redeem(link, user, board, via=BoardInviteRedemption.Via.JOIN)
                http_status = status.HTTP_201_CREATED if created else status.HTTP_200_OK

        logger.info(
            "Board invite redeemed. token=%s board_id=%s user_id=%s created=%s ip=%s",
            link.prefix, board.pk, user.pk, created, ip,
        )
        return Response(
            {"board_id": board.pk, "board_name": board.name, "role": link.role, "created": created},
            status=http_status,
        )
