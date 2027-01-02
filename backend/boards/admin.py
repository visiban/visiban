from types import SimpleNamespace

from django import forms
from django.contrib import admin, messages
from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q
from django.http import Http404, HttpResponseRedirect

from rest_framework.exceptions import NotFound

from groups.admin_health import HealthChangeInlineBase
from groups.broadcast import broadcast_group_event as _broadcast_group_event

from . import broadcast as _broadcast
from .models import (
    Board, BoardHealthChange, BoardMembership, Column, Swimlane, SwimlaneHealthChange, Label, Card, CardMovement,
    CardComment, CardActivity, CustomFieldDefinition, CardAttachment, CardBlock, CardChecklist, CardGateTransition, Notification,
)
from .serializers import (
    BROADCAST_PAYLOAD_CONTEXT_KEY, BoardMembershipSerializer, BoardSerializer, ColumnSerializer, LabelSerializer,
    SwimlaneSerializer,
)
from .permissions import SITE_ADMIN, group_derived_board_role
from .admin_mixins import ContainerChangedAdminMixin
from .services import setting_changes
from visiban.colors import ColorAdminFormMixin
from visiban.admin_actor import AtomicBulkDeleteMixin, require_current_admin_actor
from visiban.admin_row_version import RowVersionAdminMixin, RowVersionField, RowVersionFormMixin
from .services.cards import (
    counted_weight, enforce_column_limits, lock_board_for_card_write, lock_card_cell_entry,
    lock_card_for_write, lock_card_row, lock_cards_for_cascade, require_swimlane_exists,
)
from .services.card_links import (
    REASON_BOARD_DELETED,
    announce_cards_removal,
    announce_default_cleared,
    boards_losing_default,
    lock_card_and_link_peers,
)
from .services.share_links import record_share_link_updated, revoke_lapsed_share_links
from .services.swimlane_team import remove_from_board_teams
from .services.errors import (
    LinksChanged,
    LIMIT_ERRORS, CardNotFound, ClassWipHardBlocked, ClassWipLimitExceeded, EntryRequirementsUnmet, SwimlaneNotFound, SwimlaneWeightLimitExceeded,
    SwimlaneWipHardBlocked, SwimlaneWipLimitExceeded, WipHardBlocked, WipLimitExceeded,
)
from .views._helpers import (
    _refetched_card_data, blocked_peers_of, missing_limit_columns, publish_blocked_peers,
)
from .views.boards import (
    GROUP_ADMIN_FLOOR_MESSAGE, _broadcast_board_group_change, _schedule_board_access_recheck,
)


def _record_board_and_group_event(board_id, group_id, event_type, payload, *, actor_id):
    """Persist one board event and broadcast it to the board channel and,
    when the board belongs to a group, the group channel too — deferred
    until commit, same as record_board_event().

    Board is the only admin-registered model that needs this: BoardViewSet's
    perform_create/destroy (boards/views/boards.py) dual-broadcast
    board.created/deleted to both channels in one on_commit callback, because
    GroupDetail.tsx's dashboard/boards-list view listens for those events
    exclusively on the group socket, not the board socket. This is
    BoardAdmin's counterpart for a create and a delete. An admin *change* uses
    _record_board_update_event() instead, because it can move the board to
    another group (#1684). See BoardAdmin's docstring for why it doesn't just
    use _BoardEventAdminMixin.
    """
    event_id = _broadcast.persist_board_event(board_id, event_type, payload, actor_id=actor_id)

    def _send(bid=board_id, evt=event_type, pl=payload, gid=group_id, eid=event_id, aid=actor_id):
        _broadcast.broadcast_board_event(bid, evt, pl, event_id=eid, actor_id=aid)
        if gid is not None:
            _broadcast_group_event(gid, evt, pl, actor_id=aid)

    transaction.on_commit(_send)


def _record_board_update_event(board_id, old_group_id, new_group_id, payload, *, actor_id):
    """Persist and broadcast an admin change to a board, as
    BoardViewSet.perform_update does (#1684).

    The admin form edits ``group`` too, so a change can be a group move. The
    group-channel fan-out goes through the same helper as perform_update and
    move_group: ``board.deleted`` to the group the board left,
    ``board.created`` to the one it joined, ``board.updated`` when the group is
    unchanged. The board channel gets ``board.updated`` either way. One
    on_commit callback, so the frames go out together after the commit.
    """
    event_id = _broadcast.persist_board_event(
        board_id, _broadcast.EVT_BOARD_UPDATED, payload, actor_id=actor_id,
    )

    def _send(bid=board_id, pl=payload, og=old_group_id, ng=new_group_id, eid=event_id, aid=actor_id):
        _broadcast.broadcast_board_event(bid, _broadcast.EVT_BOARD_UPDATED, pl, event_id=eid, actor_id=aid)
        _broadcast_board_group_change(bid, pl, og, ng, actor_id=aid)

    transaction.on_commit(_send)


def _limit_error_message(exc):
    """A sentence for the admin form from a card-service limit error."""
    if isinstance(exc, EntryRequirementsUnmet):
        # #1923: the admin form has no override; it names what is missing.
        names = ", ".join(
            u["field_name"] or u["field_set_name"] or u["requirement_uid"] for u in exc.unmet
        )
        return (
            f'Column "{exc.column_name}" has entry requirements this card does not '
            f"meet: {names}. Fill them in on the card first, or move it through the board."
        )
    if isinstance(exc, SwimlaneWipHardBlocked):
        return (
            f'Swimlane "{exc.swimlane_name}" is at its WIP limit ({exc.current_count}/'
            f"{exc.wip_limit}) and enforces it as a hard limit, so no role can add a "
            "card to it. Move a card out or raise the limit first."
        )
    if isinstance(exc, SwimlaneWipLimitExceeded):
        return (
            f'Swimlane "{exc.swimlane_name}" is at its WIP limit ({exc.current_count}/'
            f"{exc.wip_limit}). Raise the limit, or override it as a board admin "
            "through the API with ?force=true."
        )
    if isinstance(exc, SwimlaneWeightLimitExceeded):
        return (
            f'Swimlane "{exc.swimlane_name}" would exceed its weight limit '
            f"({exc.current_weight} + {exc.card_weight} > {exc.weight_limit}). Raise the "
            "limit, or override it as a board admin through the API with ?force=true."
        )
    if isinstance(exc, ClassWipHardBlocked):
        return (
            f'Column "{exc.column_name}" is at its {exc.class_name} limit ({exc.current_count}/'
            f"{exc.wip_limit}) and the board enforces hard WIP limits, so no role "
            "can add a card of that class to it. Move one out or raise the limit first."
        )
    if isinstance(exc, ClassWipLimitExceeded):
        return (
            f'Column "{exc.column_name}" is at its {exc.class_name} limit ({exc.current_count}/'
            f"{exc.wip_limit}). Raise the limit, or override it as a board admin "
            "through the API with ?force=true."
        )
    if isinstance(exc, WipHardBlocked):
        return (
            f'Column "{exc.column_name}" is at its WIP limit ({exc.current_count}/'
            f"{exc.wip_limit}) and the board enforces hard WIP limits, so no role "
            "can add a card to it. Move a card out or raise the limit first."
        )
    if isinstance(exc, WipLimitExceeded):
        return (
            f'Column "{exc.column_name}" is at its WIP limit ({exc.current_count}/'
            f"{exc.wip_limit}). Raise the limit, or override it as a board admin "
            "through the API with ?force=true."
        )
    return (
        f'Column "{exc.column_name}" would exceed its weight limit '
        f"({exc.current_weight} + {exc.card_weight} > {exc.weight_limit}). Raise the "
        "limit, or override it as a board admin through the API with ?force=true."
    )


def _is_forward(source_column_id, target_column):
    """Whether moving from ``source_column_id`` into ``target_column`` is a
    forward entry (#1923): a different column further right."""
    if source_column_id is None or source_column_id == target_column.pk:
        return False
    source_position = (
        Column.objects.filter(pk=source_column_id).values_list("position", flat=True).first()
    )
    return source_position is not None and target_column.position > source_position


def _require_present_for_admin(*querysets):
    """``require_present_or_404`` for the admin: ``Http404`` instead of the
    DRF ``NotFound``, so an admin delete that queued behind another delete of
    the same object answers the admin's own 404 and records nothing (#1602).
    ``delete_view`` runs inside one transaction, so the deletion log entry
    Django wrote before ``delete_model`` rolls back with it."""
    for qs in querysets:
        if not qs.exists():
            raise Http404("This object was deleted.")


def _lock_board_for_admin_save(board_id, model=None, pk=None):
    """Lock a board row, then optionally one of its rows, before an admin
    save; raise ``Http404`` if either is gone (#1602).

    Every container delete holds the board row ``FOR NO KEY UPDATE`` from
    the start of its cascade. An admin save queued behind one would
    otherwise re-insert the deleted board, column or swimlane (``save()``
    falls back to an INSERT when its UPDATE matches no row) or insert a row
    whose deferred board foreign key fails at COMMIT (a 500). Board -> row
    is column reorder's order; both locks are ``FOR NO KEY UPDATE``, the
    mode the UPDATE takes anyway, so a card insert's ``FOR KEY SHARE`` is
    never blocked. ``changeform_view``'s transaction holds them until the
    save commits. ``Http404``, as the card-child admin hooks answer, because
    the admin cannot return a DRF 404.
    """
    if Board.objects.select_for_update(no_key=True).filter(pk=board_id).first() is None:
        raise Http404("This board was deleted.")
    if pk is not None and (
        model.objects.select_for_update(no_key=True).filter(pk=pk).first() is None
    ):
        raise Http404("This object was deleted.")


class CardAdminForm(forms.ModelForm):
    """Applies the card service's placement rules to Django admin saves (#1428).

    ``CardAdmin.save_model`` writes the row directly, so without this form a
    staff user could create a card in a column with ``allow_card_creation``
    off, or put a card into (or grow one inside) a column past its WIP or
    weight limit — including under hard WIP mode, which the API documents as
    "blocked for all roles". The rules are the service's own
    (:func:`boards.services.cards.enforce_column_limits`), evaluated in
    ``clean()`` so a refusal is an ordinary form error rather than a 500.

    There is no override here: the admin form has no ``force`` control, so a
    soft limit is refused too. A site admin who needs to exceed a soft limit
    uses the API's ``?force=true`` or raises the column's limit. This is
    stricter than the API for site admins on purpose — the admin is a repair
    tool, not the place to bypass board policy silently.

    ``changeform_view`` runs validation inside ``transaction.atomic()``, so the
    card and column row locks ``clean()`` takes are held until the save commits.

    Lock order (#1588): every lock this form takes follows ``move_card``'s
    card -> column order. For an existing card the card row is locked first
    and its column, swimlane, archive state and weight are re-read under that
    lock (``lock_card_row``), because ``self.instance`` was read unlocked by
    ``get_object`` and a move may have committed since. Then, if the cell
    changes (column or swimlane, archived cards included — they are still
    cell members) or a limit check runs, the fresh source column and the
    target column are locked in one pk-ordered statement, and
    ``enforce_column_limits`` counts under that lock (``lock=False``). A
    created card has no row yet, so only its target column is locked. The
    effect: an admin edit queues behind a concurrent ``move_card`` that holds
    either column instead of committing into its cell behind its membership
    re-check (#1567), and a restore or weight change cannot deadlock with a
    move of the same card by taking the column before the card.
    """

    class Meta:
        model = Card
        fields = "__all__"

    def clean_weight(self):
        # Only a changed value (#3673): a stored negative must not stop the
        # rest of the card being edited. ``self.initial`` is the stored value.
        weight = self.cleaned_data["weight"]
        if weight < 0 and weight != self.initial.get("weight"):
            raise ValidationError("Weight must be 0 or more.")
        return weight

    def clean(self):
        cleaned = super().clean()
        if self.errors:
            return cleaned
        self._require_live_labels(cleaned)
        column = cleaned.get("column")
        board = cleaned.get("board")
        if column is None or board is None:
            return cleaned
        # The helper counts cards with board=board, so a column from another
        # board would count zero and silently pass every limit. A card in a
        # column of a different board is never valid anyway.
        if column.board_id != board.pk:
            raise ValidationError({"column": "Column belongs to a different board."})
        original = self.instance
        creating = original.pk is None
        if creating and not column.allow_card_creation:
            raise ValidationError({"column": "Card creation is not allowed in this column."})

        if creating:
            current = None
            source_column_id = None
        else:
            # Card row first, then re-read under the lock: ``self.instance``
            # was loaded unlocked and may be stale, and the columns to lock
            # (and whether the card enters a cell at all) must be decided on
            # the state this transaction will actually overwrite (#1588).
            # Its parent/child link peers go first, in pk order with the card
            # (#2383): a move to another board unlinks them in save_model, and
            # a link write holds both cards in pk order.
            try:
                lock_card_and_link_peers(original.pk)
            except LinksChanged as exc:
                # Its links kept changing through every bounded retry (#2409):
                # a form error to resubmit, not a 500.
                raise ValidationError(exc.detail) from None
            current = lock_card_row(original.pk)
            if current is None:
                raise ValidationError("This card was deleted while you were editing it.")
            source_column_id = current.column_id

        swimlane = cleaned.get("swimlane")
        swimlane_id = swimlane.pk if swimlane is not None else getattr(current, "swimlane_id", None)
        # Evaluated before the archived early return: an archived card is
        # still a member of its cell, so moving one changes a cell's members
        # just like moving an active card does.
        cell_entry = (
            creating
            or current.column_id != column.pk
            or current.swimlane_id != swimlane_id
        )

        archived_at = cleaned.get("archived_at", getattr(current, "archived_at", None))
        weight = cleaned.get("weight", getattr(current, "weight", original.weight))
        restoring = not creating and current.archived_at is not None
        entering = (
            creating
            or restoring
            or current.column_id != column.pk  # move
        )
        # A swimlane change also places the card (#1150): the target row's
        # limits are checked even when the column stays the same. Whether
        # the move actually adds to the row's counted total is decided by
        # the helper from ``source`` below.
        entering_row = entering or current.swimlane_id != swimlane_id
        # Growth in place, per container: in the same column (column weight
        # limit) and in the same cell (row weight limit as well).
        weight_up = not entering and counted_weight(weight) > counted_weight(current.weight)
        enforce = archived_at is None and (entering_row or weight_up)

        if cell_entry or enforce:
            # Columns after the card row, source and target in one pk-ordered
            # statement — move_card's order. The card row is already held.
            locked_columns = lock_card_cell_entry(
                card_id=None, column_ids={source_column_id, column.pk} - {None},
            )
            # A column, swimlane or board delete holds these column rows
            # across its cascade (#1602). A form that waited on one finds its
            # target gone once the lock is granted: refuse it as a form error
            # rather than save into a deleted column or swimlane and fail the
            # card's deferred foreign-key check at COMMIT (a 500). A swimlane
            # or board delete holds every column of the board, so the swimlane
            # read here sees one that was deleted.
            if column.pk not in locked_columns:
                raise ValidationError({"column": "This column was deleted. Choose another."})
            if cell_entry and swimlane_id is not None:
                try:
                    require_swimlane_exists(swimlane_id)
                except SwimlaneNotFound:
                    raise ValidationError(
                        {"swimlane": "This swimlane was deleted. Choose another."}
                    ) from None
        if not enforce:
            # An archived card does not count toward a column's limits, and an
            # edit that neither enters a column nor grows a card is unchecked.
            return cleaned
        # The target row's limits (#1150), read fresh: the form's swimlane
        # choice was resolved before the locks. The helper locks the row
        # itself, after the columns locked above (card -> column -> swimlane).
        target_swimlane = (
            Swimlane.objects.filter(pk=swimlane_id, board_id=board.pk).first()
            if swimlane_id is not None else None
        )
        placed = SimpleNamespace(pk=original.pk, weight=weight)
        try:
            if weight_up and entering_row:
                # Grows inside its column while changing swimlane: the column
                # sees growth (weight only), the new row sees an entry. Two
                # checks, column first, so each gets the right rule.
                enforce_column_limits(
                    board=board, column=column, card=placed, role=SITE_ADMIN, force=False,
                    check_wip=False, lock=False,
                )
            enforce_column_limits(
                board=board, column=column, card=placed,
                role=SITE_ADMIN, force=False,
                # A weight change inside the same cell does not change its
                # card count, so it is checked against the weight limits only —
                # same rule as the PATCH path.
                check_wip=entering_row,
                # A swimlane-only move never trips a column limit, as in
                # move_card (a weight increase alongside it was checked above).
                check_column=entering or not entering_row,
                swimlane=target_swimlane,
                # Where the card counts now; a create or a restore counts
                # nowhere yet.
                source=None if (creating or restoring) else (current.column_id, current.swimlane_id),
                # Locked above, after the card row.
                lock=False,
                # Entry requirements (#1923): a create, a restore, or a
                # forward move into another column, as on the REST paths.
                check_entry=entering_row and (
                    creating or restoring or _is_forward(current.column_id, column)
                ),
            )
        except LIMIT_ERRORS as exc:
            raise ValidationError(_limit_error_message(exc)) from None
        return cleaned

    def _require_live_labels(self, cleaned):
        """Hold the board row(s) ``FOR SHARE`` and re-read the chosen labels (#1632).

        The ``labels`` field resolved its choices before any lock, and
        ``save_m2m`` inserts them at the end of ``changeform_view``'s
        transaction: a label deleted in between failed the M2M row's deferred
        foreign key at COMMIT (a 500). Same lock the card service takes
        (``lock_board_for_card_write``), and first, before the card and
        column rows ``clean()`` locks next, so the board -> card -> column
        order holds. Every label delete takes the board row ``FOR NO KEY
        UPDATE`` first, so a label read here stays until this save commits;
        one already gone is a form error, not a 500. Both the stored and the
        submitted board are held (a card can be moved between boards here),
        in pk order.
        """
        board = cleaned.get("board")
        board_ids = {self.instance.board_id, getattr(board, "pk", None)} - {None}
        for board_id in sorted(board_ids):
            if not lock_board_for_card_write(board_id):
                raise ValidationError("This board was deleted while you were editing the card.")
        labels = cleaned.get("labels")
        if not labels:
            return
        wanted = {label.pk for label in labels}
        live = set(Label.objects.filter(pk__in=wanted).values_list("pk", flat=True))
        if wanted - live:
            raise ValidationError({
                "labels": "A selected label was deleted. Choose the labels again.",
            })


#: Card fields a child shows of its parent (#1104): an admin edit of any of
#: them pings the child boards.
_PARENT_SHOWN_FIELDS = frozenset({"title", "column", "swimlane", "archived_at"})


@admin.register(Card)
class CardAdmin(ContainerChangedAdminMixin, admin.ModelAdmin):
    """Admin for Card that broadcasts mutations to connected WebSocket clients.

    Mutations made through the admin site bypass the REST viewset and its
    perform_create/perform_update/perform_destroy hooks. Without this override
    any client viewing the affected board would not see admin edits until a
    full reload. Broadcast is deferred via transaction.on_commit() so clients
    only see events after the DB write is durably committed.

    WIP, weight and ``allow_card_creation`` are enforced by ``CardAdminForm``
    (#1428); the ``CardMovement`` audit row and hooks are still skipped (see
    ``docs/development/service-layer.md``).

    ``version`` is read-only here. A change save sets it to the version read
    under the card lock plus one (#1969, #2040); an add keeps the model
    default. Clients order the copies of a card they receive by it and drop
    one whose version is lower than the copy they hold, so an admin save that
    wrote a typed-in or stale-loaded lower number would make every client drop
    this edit's ``card.updated`` frame until the version caught up, and one
    that left it unchanged could not be ordered against a concurrent API save
    of the same card.
    """

    form = CardAdminForm
    # blocked_at / blocked_reason (#1149) mirror the open CardBlock row and
    # change only through the block/unblock service, which writes that row
    # and the activity; an admin edit of the card fields alone would leave
    # the two disagreeing.
    # gates_passed (#1102) is the card's sub-column index in its stage and
    # changes only through the gate/move services, which write its history.
    # blocked_until (#1842) belongs to the block and is written with it.
    readonly_fields = ("version", "blocked_at", "blocked_reason", "blocked_until", "gates_passed", "assigned_by")

    def save_model(self, request, obj, form, change):
        peers = {}
        with transaction.atomic():
            stored = self._lock_cell_entry(obj, change)
            # #1923: ``assigned_by`` is read-only here and follows the
            # assignee: a changed (or new) assignee was assigned by this staff
            # user, a cleared one clears it, an unchanged one keeps the stored
            # provenance (``obj`` was loaded before the lock).
            if stored is None or stored.assignee_id != obj.assignee_id:
                obj.assigned_by_id = request.user.pk if obj.assignee_id else None
            else:
                obj.assigned_by_id = stored.assigned_by_id
            if stored is not None:
                # ``obj`` was loaded before the lock, and the save writes every
                # column, so the new version is computed from the locked row,
                # not from ``obj`` (#1969: a stale-loaded number would roll an
                # update or move that committed in between back). It is bumped
                # by one, as update_card and move_card bump it (#2040): an
                # admin edit changes the card's fields, so it needs a version
                # of its own for clients to order it against a concurrent save,
                # and a request carrying the pre-edit version gets a 409. The
                # row is held FOR UPDATE until changeform_view commits, the
                # same lock those services bump under, so this Python
                # increment cannot hand two different writes the same number.
                obj.version = stored.version + 1
                # Same reason for the block state (#1149): it is read-only
                # here, so ``obj`` carries the values from before the lock. A
                # block or unblock that committed in between would otherwise
                # be written back over, leaving an open CardBlock with
                # blocked_at NULL (or the reverse) and every later block a
                # constraint error.
                obj.blocked_at = stored.blocked_at
                obj.blocked_reason = stored.blocked_reason
                obj.blocked_until = stored.blocked_until
                # gates_passed is read-only here (same stale-``obj`` reason),
                # and a card that lands in another column or board starts at
                # its first sub-column, as move_card resets it (#1102).
                moved = (
                    stored.column_id != obj.column_id or stored.board_id != obj.board_id
                )
                obj.gates_passed = 0 if moved else stored.gates_passed
            # The form edits archived_at (fields="__all__"), so a save can
            # archive or restore the card. That moves the blocker_count of
            # every card it blocks, as archive_card / unarchive_card do, so
            # those cards need their own card.updated (#1634). Decided from
            # the row read under the lock; collected before the save, with
            # archived blockers included because this card's archived state
            # is exactly what changes.
            # A board change also updates peer counts (#2229).
            if stored is not None and (
                (stored.archived_at is None) != (obj.archived_at is None)
                or stored.board_id != obj.board_id
            ):
                peers = blocked_peers_of(
                    Card.objects.filter(pk=obj.pk), active_blockers_only=False,
                )
            super().save_model(request, obj, form, change)
            if change:
                # This form can move a card to another board (the API cannot).
                # A movement's ``board`` is what History reads and what a board
                # delete cascades through (#1469), so keep the card's history
                # attached to the board the card is on now. A queryset update,
                # so the append-only guard on CardMovement.save() is not hit;
                # it matches no row unless the board changed.
                moved_history = CardMovement.objects.filter(card=obj).exclude(
                    board_id=obj.board_id,
                ).update(board_id=obj.board_id)
                # Same for its activity rows, retained the same way (#1799).
                moved_history += CardActivity.objects.filter(card=obj).exclude(
                    board_id=obj.board_id,
                ).update(board_id=obj.board_id)
                # Its block and gate history moves too, further down (#1149,
                # #1102); count it now, before that update, so the warning
                # below covers every record that changes board.
                moved_history += CardBlock.objects.filter(card=obj).exclude(board_id=obj.board_id).count()
                moved_history += CardGateTransition.objects.filter(card=obj).exclude(
                    board_id=obj.board_id,
                ).count()
                # Decided in #1831 (2026-12-11): the history stays with the
                # card, so members of the destination board can now read the
                # source board's column names, movement notes and block and
                # gate reasons. Staff-only and rare, but say so on the spot
                # rather than silently.
                if moved_history:
                    messages.warning(
                        request,
                        f"The card's history ({moved_history} entries: movements, activity, "
                        f"blocks and gate transitions) moved with it to board \"{obj.board.name}\". "
                        "Members of that board can now see its earlier column names, movement "
                        "notes and block and gate reasons.",
                        # A save_model called without the messages
                        # middleware (a script, a test) still saves.
                        fail_silently=True,
                    )
                # A card moved to another board leaves its parent/child links
                # (#1104): a moved child would split its parent's one child
                # board, and a moved parent may land on a child tier. Both
                # cards record the unlink, and both boards get the ping.
                #
                # Lock order (#2383): the moved card and its link peers were
                # locked together in pk order before the card's own lock
                # (``lock_card_and_link_peers`` in CardAdminForm.clean and
                # _lock_cell_entry), the order the link writes take, so the
                # peer locks ``remove_link`` takes here are already held.
                if stored is not None and stored.board_id != obj.board_id:
                    from .services.card_links import unlink_all

                    unlink_all(obj, actor=request.user, old_board_id=stored.board_id)
                    # The card left one column count and joined another (#2849).
                    from .services.card_links import announce_child_boards_counts_changed

                    announce_child_boards_counts_changed(
                        [stored.board_id, obj.board_id], actor_id=request.user.pk,
                    )
                # A parent's title, cell and archived state show on each of its
                # children (#1104), as update_card / move / archive ping them.
                # A board change already pinged the children through unlink_all.
                elif form is not None and set(form.changed_data) & _PARENT_SHOWN_FIELDS:
                    from .services.card_links import announce_parent_changed

                    announce_parent_changed(obj.pk, obj.board, actor_id=request.user.pk)
                # A child's title and assignee show in its parent board's
                # Children mode (#2654), as update_card pings them; so do its
                # lane and position (#2850), as move_card pings them. From the
                # form, like the parent branch above: ``stored`` loads only the
                # placement fields, and reading a deferred one costs a query.
                if (
                    stored is not None and stored.board_id == obj.board_id
                    and form is not None and {"title", "assignee", "swimlane", "position"} & set(form.changed_data)
                ):
                    from .services.card_links import announce_child_shown_changed

                    announce_child_shown_changed([obj.pk], board=obj.board, actor_id=request.user.pk)
                # A child's column and archived state are what its parent's
                # rollup reads (#2210), so an admin edit of either pings the
                # parent's board as move_card / archive_card / unarchive_card
                # do (#2500). Decided from the row read under the lock, not
                # from ``form.changed_data``, so a programmatic save with no
                # form still pings. A board change already pinged the parent
                # through unlink_all above. The block fields are read-only
                # here; a blocker archived or restored here pings its blocked
                # peers' parents through publish_blocked_peers below.
                if stored is not None and stored.board_id == obj.board_id and (
                    stored.column_id != obj.column_id
                    or (stored.archived_at is None) != (obj.archived_at is None)
                ):
                    from .services.card_links import announce_children_changed

                    announce_children_changed([obj.pk], board=obj.board, actor_id=request.user.pk)
                    # Any card's column or archived change moves a column count
                    # Children mode shows (#2849), throttled.
                    from .services.card_links import announce_child_board_counts_changed

                    announce_child_board_counts_changed(obj.board, actor_id=request.user.pk)
                    # Planned children (#2371): a column change here releases
                    # what a move_card column change releases (the only
                    # column write that bypasses _move_card_attempt).
                    if stored.column_id != obj.column_id:
                        from .services.planned_children import release_on_move

                        release_on_move(obj, to_column=obj.column, actor=request.user)
                # Block history follows the card for the same reason (#1149):
                # CardBlock.board is what Analytics sums by and what a board
                # delete cascades through. Its column snapshot is left as it
                # was on purpose: it records where the card sat *when it was
                # blocked*, which a later board move does not change, and
                # column_name / column_uid keep that readable on the new
                # board (Analytics matches by name when the id is not one of
                # the board's columns).
                CardBlock.objects.filter(card=obj).exclude(board_id=obj.board_id).update(
                    board_id=obj.board_id,
                )
                # Gate history (#1102) is board-scoped the same way.
                CardGateTransition.objects.filter(card=obj).exclude(board_id=obj.board_id).update(
                    board_id=obj.board_id,
                )
                # A row an older release wrote mid-rollout has empty snapshots
                # and the repair paths only look at rows with no board, so fill
                # them here too or they stay empty once the card is deleted.
                CardMovement.objects.filter(card=obj, card_uid="").update(card_uid=obj.uid)
                CardMovement.objects.filter(card=obj, card_title="").update(card_title=obj.title)
                # Activity rows are retained the same way (#1799).
                CardActivity.objects.filter(card=obj, card_uid="").update(card_uid=obj.uid)
                CardActivity.objects.filter(card=obj, card_title="").update(card_title=obj.title)
        board = obj.board
        event = _broadcast.EVT_CARD_UPDATED if change else _broadcast.EVT_CARD_CREATED
        card_data = _refetched_card_data_or_none(obj, request, board)
        if card_data is None:
            # Deleted meanwhile: its delete already told the peers.
            return
        _broadcast.record_board_event(board.id, event, card_data, actor_id=request.user.pk)
        if not change:
            # A new card adds to a column count Children mode shows (#2849), throttled.
            from .services.card_links import announce_child_board_counts_changed

            announce_child_board_counts_changed(board, actor_id=request.user.pk)
        # After the card's own frame, rendered from the saved state so each
        # peer carries its new count. changeform_view's transaction is still
        # open here, so the feed rows commit with the save and the publish
        # waits for the commit, like the card's own frame above.
        publish_blocked_peers(peers, request)

    @staticmethod
    def _lock_cell_entry(obj, change):
        """Re-take the cell-entry locks in the transaction that saves the card.

        In the admin this is a no-op: ``CardAdminForm.clean`` runs inside the
        same ``changeform_view`` transaction and already holds the card row
        and the same columns, decided on the same locked state. It is defense
        in depth for a save driven some other way (e.g. a form validated in a
        different transaction): it guarantees only that, when the stored cell
        differs from ``obj``'s, the card row and then its source and target
        column rows are held from before the card UPDATE until this
        transaction commits — which is what ``move_card``'s membership
        re-check (#1567) relies on. It does not re-run the limit check.

        Returns the stored row read under the lock (``None`` on add, or when
        the card is gone), so ``save_model`` can tell whether the save
        archives or restores it (#1634) and bump its version (#2040).
        """
        if not change:
            lock_card_cell_entry(card_id=None, column_ids={obj.column_id})
            return None
        # Link peers with the card, in pk order (#2383); see CardAdminForm.clean.
        lock_card_and_link_peers(obj.pk)
        stored = lock_card_row(obj.pk)
        if stored is not None and (stored.column_id, stored.swimlane_id) != (
            obj.column_id, obj.swimlane_id,
        ):
            lock_card_cell_entry(card_id=None, column_ids={stored.column_id, obj.column_id})
        return stored

    def delete_model(self, request, obj):
        board_id = obj.board_id
        card_uid = obj.uid
        # Lock the card before the collector reads its child rows, in one
        # transaction held across the delete (#1603; see lock_cards_for_cascade).
        with transaction.atomic():
            # Link peers with the card, in pk order (#2383): announce_cards_removal
            # below takes a key-share lock on each peer. See delete_card.
            lock_card_and_link_peers(obj.pk)
            lock_cards_for_cascade(Card.objects.filter(pk=obj.pk))
            # The cards this one blocks lose a blocker (#1634), as on the
            # REST delete (#449). Read before the delete removes the relations.
            peers = blocked_peers_of(Card.objects.filter(pk=obj.pk))
            # Parent/child links CASCADE too (#1104): record the unlink on each
            # surviving peer and ping its board, while the link rows still exist.
            announce_cards_removal(Card.objects.filter(pk=obj.pk), actor=request.user)
            super().delete_model(request, obj)
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_CARD_DELETED, {"card_uid": card_uid}, actor_id=request.user.pk
            )
            # A column count Children mode shows dropped (#2849), throttled.
            from .services.card_links import announce_child_boards_counts_changed

            announce_child_boards_counts_changed([board_id], actor_id=request.user.pk)
            publish_blocked_peers(peers, request)

    def delete_queryset(self, request, queryset):
        # One outer atomic: a bulk action is not wrapped by Django, so a lock
        # taken per object would not be held across the delete (#1603).
        with transaction.atomic():
            lock_cards_for_cascade(Card.objects.filter(pk__in=queryset.values("pk")))
            # Capture board_id + uid before delete — post-delete the instances are gone.
            deleted = [(c.board_id, c.uid) for c in queryset]
            # Surviving cards the deleted ones blocked (#1634); a peer deleted
            # in the same bulk action gets its card.deleted, not a card.updated.
            peers = blocked_peers_of(Card.objects.filter(pk__in=queryset.values("pk")))
            # Parent/child links CASCADE too (#1104): record the unlink on each
            # surviving peer and ping its board, while the link rows still exist.
            announce_cards_removal(Card.objects.filter(pk__in=queryset.values("pk")), actor=request.user)
            super().delete_queryset(request, queryset)
            for board_id, card_uid in deleted:
                _broadcast.record_board_event(
                    board_id, _broadcast.EVT_CARD_DELETED, {"card_uid": card_uid}, actor_id=request.user.pk
                )
            # Column counts Children mode shows dropped (#2849), throttled, once per board.
            from .services.card_links import announce_child_boards_counts_changed

            announce_child_boards_counts_changed({b for b, _uid in deleted}, actor_id=request.user.pk)
            publish_blocked_peers(peers, request)


class ColumnAdminForm(ColorAdminFormMixin, forms.ModelForm):
    """Column form that applies the API's hex color rule (#2100) and its class
    limit rule (#1103)."""

    class Meta:
        model = Column
        fields = "__all__"

    def clean(self):
        cleaned = super().clean()
        value, board = cleaned.get("class_wip_limits"), cleaned.get("board")
        if value is not None:
            from .services.class_limits import ClassLimitsInvalid, clean_class_limits, current_class_field

            stored = (
                Column.objects.filter(pk=self.instance.pk).values_list("class_wip_limits", flat=True).first()
                if self.instance.pk else None
            )
            try:
                cleaned["class_wip_limits"] = clean_class_limits(
                    value, field=current_class_field(board.pk) if board is not None else None, stored=stored,
                )
            except ClassLimitsInvalid as exc:
                self.add_error("class_wip_limits", str(exc))
        return cleaned


class LabelAdminForm(ColorAdminFormMixin, forms.ModelForm):
    """Label form that applies the API's hex color rule (#2100)."""

    class Meta:
        model = Label
        fields = "__all__"


@admin.register(Column)
class ColumnAdmin(ContainerChangedAdminMixin, admin.ModelAdmin):
    """Admin for Column that broadcasts mutations (see CardAdmin for rationale)."""

    form = ColumnAdminForm

    def save_model(self, request, obj, form, change):
        # Lock the (target) board row first, as ColumnViewSet.perform_create
        # does (#1602): a swimlane or board delete holds it across its
        # cascade, so no column can appear in the board — added here, or
        # re-pointed at it by an edit of its ``board`` — after the delete has
        # snapshotted the columns a card could enter through.
        # changeform_view's transaction holds the lock until the save commits.
        # A move to another board also locks the board it leaves, which the
        # commitment-loss row below is written against (#2968); both in pk
        # order so two opposite moves cannot deadlock.
        prior_board_id = (
            Column.objects.filter(pk=obj.pk).values_list("board_id", flat=True).first()
            if change else None
        )
        for _bid in sorted({obj.board_id, prior_board_id} - {None}):
            _lock_board_for_admin_save(_bid)
        # Planned children (#2637): a ``position`` or ``board`` change is a
        # reorder of the target board, and the REST reorder's release
        # (release_on_reorder) is correct only because it holds every column
        # of the board ``FOR UPDATE``: a parent move holds its source and
        # target columns, so it either commits before the new order is
        # written (and the reorder's scan sees the parent's new column) or
        # waits for it (and release_on_move reads the new order, #2635).
        # Holding this one column would not order it against a move between
        # two other columns, and each side could miss the other's write. So
        # the same locks, in the same order: board row, then the columns in
        # pk order in one statement (this column too: on a re-point it is
        # not yet one of the board's). Decided from a read under the board
        # lock, which a second admin save or REST reorder of this board also
        # takes. Any other edit keeps the single-column lock.
        stored = (
            Column.objects.filter(pk=obj.pk).values_list("board_id", "position").first()
            if change else None
        )
        reorders = stored is not None and stored != (obj.board_id, obj.position)
        if reorders:
            locked = set(
                Column.objects.filter(Q(board_id=obj.board_id) | Q(pk=obj.pk))
                .order_by("pk").select_for_update().values_list("pk", flat=True)
            )
            if obj.pk not in locked:
                raise Http404("This object was deleted.")
        elif change and Column.objects.select_for_update(no_key=True).filter(pk=obj.pk).first() is None:
            raise Http404("This object was deleted.")
        # The name before this write, read under the column lock (as
        # ColumnViewSet.perform_update reads it), not from ``obj``.
        old_name, old_board_id = (
            Column.objects.filter(pk=obj.pk).values_list("name", "board_id").first()
            if change else None
        ) or (None, None)
        # The staleness setting before this write (#2913 AC-6), read under the
        # column lock like the name above; an add is audited against the
        # board default, as on the REST create.
        from .services.setting_changes import encode_column_staleness

        stored_staleness = (
            Column.objects.filter(pk=obj.pk).values_list("never_stale", "staleness_threshold_days").first()
            if change else None
        )
        old_staleness = (
            encode_column_staleness(never_stale=stored_staleness[0], days=stored_staleness[1])
            if stored_staleness else ""
        )
        # is_done and position bucket a child in its parent's rollup (#2500):
        # the board's column state before this write, under the board lock,
        # diffed after it as ColumnViewSet.perform_update and reorder do. On an
        # add too: unlike the REST create, which always appends, the admin
        # form can insert a column ahead of the current first one. A column
        # re-pointed at another board leaves its old board too, which may
        # change that board's first or done columns, so diff it as well.
        from .services.card_links import announce_column_rollup_changed, column_rollup_state

        was_done = bool(
            change and Column.objects.filter(pk=obj.pk, is_done=True).exists()
        )
        # The audited column-row values (#3117), from the stored row like
        # was_done: the form has already written the new values onto obj.
        from types import SimpleNamespace

        from .services.setting_changes import column_class_limits_value, column_policy_value

        # Entry requirement mode (``entry_enforcement``) is a form field here.
        old_requirements = setting_changes.column_requirements_value(obj) if change else None
        stored_policy, stored_last_is_work, stored_class_limits = (
            Column.objects.filter(pk=obj.pk)
            .values_list("policy", "last_sub_column_is_work", "class_wip_limits").first()
            if change else None
        ) or (None, False, None)
        settings_before = {
            "is_done": was_done, "policy": column_policy_value(SimpleNamespace(policy=stored_policy)),
            "last_sub_column_is_work": stored_last_is_work,
            "class_wip_limits": column_class_limits_value(SimpleNamespace(class_wip_limits=stored_class_limits)),
        }
        rollup_before = column_rollup_state(obj.board)
        old_board = (
            Board.objects.filter(pk=old_board_id).first()
            if old_board_id not in (None, obj.board_id) else None
        )
        old_board_before = column_rollup_state(old_board) if old_board is not None else None
        from .services import planned_children

        if old_board is not None:
            # Re-pointed at another board (#2637): its planned children's
            # parents are on the old board and can never reach it, since
            # release_on_move only reaches a Needed column on the parent's
            # board. Called off as a delete calls them off (released, so
            # the Stale clock restarts, with an actorless "Needed: Now"
            # row), under this column's lock and before the write, like the
            # REST delete. Routed through the helper rather than making
            # ``board`` read-only because the re-point is an existing admin
            # path (#2500 diffs both boards' rollups for it).
            planned_children.clear_for_deleted_column(obj, actor=request.user, detach=True)
        super().save_model(request, obj, form, change)
        # As ColumnViewSet.perform_update (#2913 AC-4 k, AC-6): one audit row
        # when the staleness setting changed, then recompute auto health.
        from .services.setting_changes import record_column_staleness_change

        if record_column_staleness_change(column=obj, actor=request.user, old_value=old_staleness) is not None:
            from .services.health_compute import recompute_after_column_staleness_change

            recompute_after_column_staleness_change(obj.board)
            if old_board is not None:
                # Re-pointed: the board it left no longer has these cards.
                recompute_after_column_staleness_change(old_board)
        # As ColumnViewSet.perform_update (#3117): is_done and policy rows. A
        # done column cannot be the commitment point, so marking that one done
        # is the recorded #2968 loss instead of an is_done row. Changes only:
        # an added column is not a setting change, as the REST create writes
        # no row either.
        if change:
            from .services.setting_changes import record_column_setting_changes

            record_column_setting_changes(column=obj, actor=request.user, before=settings_before)
            setting_changes.record_column_requirements_change(column=obj, actor=request.user, old_value=old_requirements)
        if old_board is not None and not was_done:
            # Moved off its board: that board's stored uid now names a column
            # it no longer has, which reads as unset like a delete (#2968).
            # Skipped when it was already done (it read as unset before).
            from .services.setting_changes import record_commitment_column_lost

            record_commitment_column_lost(board_id=old_board.pk, column=obj, actor=request.user)
        if reorders:
            # A child whose Needed column now sits at or before its parent's
            # is released, as by the REST reorder (#2637); after the write,
            # under the column locks taken above.
            planned_children.release_on_reorder(obj.board, actor=request.user)
        pinged = announce_column_rollup_changed(obj.board, rollup_before, actor_id=request.user.pk)
        if old_board is not None:
            old_pinged = announce_column_rollup_changed(old_board, old_board_before, actor_id=request.user.pk)
        # A child board's columns (name, color, WIP limit, order) show in each
        # parent board's Children mode (#2654), as the REST column writes ping.
        from .services.card_links import CHILD_COLUMN_SHOWN_FIELDS, announce_child_board_shown_changed

        shown_changed = form is None or bool(set(form.changed_data) & (CHILD_COLUMN_SHOWN_FIELDS | {"position"}))
        # Re-pointing a column to another board pings both boards' parents; a
        # parent board with children on both gets ONE frame, so each call
        # skips every parent board already pinged by the earlier ones.
        shown_pinged = set()
        if not change or old_board is not None or shown_changed:
            shown_pinged = announce_child_board_shown_changed(
                obj.board, actor_id=request.user.pk,
                already_pinged=pinged | (old_pinged if old_board is not None else set()),
            )
        if old_board is not None:
            announce_child_board_shown_changed(
                old_board, actor_id=request.user.pk, already_pinged=old_pinged | pinged | shown_pinged,
            )
        # A parent's column name shows on each child (#2416): the same one
        # coalesced, ids-only ping per child board as the REST rename (#2500),
        # only on a real name change, published on commit.
        if old_name is not None and obj.name != old_name:
            from .services.card_links import announce_parent_container_renamed

            announce_parent_container_renamed(
                obj.board, column_id=obj.pk, actor_id=request.user.pk,
            )
        event = _broadcast.EVT_COLUMN_UPDATED if change else _broadcast.EVT_COLUMN_CREATED
        column_data = ColumnSerializer(obj).data
        board_id = obj.board_id
        _broadcast.record_board_event(board_id, event, column_data, actor_id=request.user.pk)

    def delete_model(self, request, obj):
        board_id = obj.board_id
        column_uid = obj.uid
        # Cards first, then the column row (#1603, #1602; see
        # lock_cards_for_cascade): the column lock keeps a card created or
        # moved into it from committing mid-cascade.
        with transaction.atomic():
            lock_cards_for_cascade(
                Card.objects.filter(column_id=obj.pk),
                entry_columns=Column.objects.filter(pk=obj.pk),
                boards=Board.objects.filter(pk=obj.board_id),
            )
            _require_present_for_admin(
                Board.objects.filter(pk=obj.board_id), Column.objects.filter(pk=obj.pk)
            )
            # Surviving cards this column's cards blocked (#1634), as on the
            # REST delete; read before the delete removes the relations.
            peers = blocked_peers_of(Card.objects.filter(column_id=obj.pk))
            # Parent/child links CASCADE too (#1104): record the unlink on each
            # surviving peer and ping its board, while the link rows still exist.
            announce_cards_removal(Card.objects.filter(column_id=obj.pk), actor=request.user)
            # First-column delete re-buckets the next column's children (#2500).
            from .services.card_links import announce_column_rollup_changed, column_rollup_state

            rollup_before = column_rollup_state(obj.board)
            # Planned children needed at this column become "Needed: Now"
            # (#2637), as on the REST delete (#2371): released and recorded
            # before the FK's SET_NULL clears the field, which on its own
            # would restart nothing and write no history.
            from .services.planned_children import clear_for_deleted_column

            clear_for_deleted_column(obj, actor=request.user)
            # The CASCADE removes this stage's tracks; a field left with no
            # track loses its lane exceptions, as on the REST delete (#2832).
            # Track fields locked after the cascade locks (#2835).
            from .services.stages import (
                clear_orphan_lane_exceptions, lock_track_fields, record_lane_updates,
            )

            tracked = list(obj.stage_tracks.values_list("field_definition_id", flat=True))
            lock_track_fields([board_id], tracked)
            from .services.setting_changes import record_commitment_column_lost

            record_commitment_column_lost(
                board_id=board_id, column=obj, actor=request.user, skip_if_done=True,
            )
            super().delete_model(request, obj)
            record_lane_updates(board_id, clear_orphan_lane_exceptions(tracked), request.user.pk)
            pinged = announce_column_rollup_changed(obj.board, rollup_before, actor_id=request.user.pk)
            # The column leaves each parent board's Children mode (#2654).
            from .services.card_links import announce_child_board_shown_changed

            announce_child_board_shown_changed(obj.board, actor_id=request.user.pk, already_pinged=pinged)
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_COLUMN_DELETED, {"column_uid": column_uid}, actor_id=request.user.pk
            )
            publish_blocked_peers(peers, request)

    def delete_queryset(self, request, queryset):
        # One outer atomic across lock + delete (#1603).
        with transaction.atomic():
            lock_cards_for_cascade(
                Card.objects.filter(column__in=queryset.values("pk")),
                entry_columns=Column.objects.filter(pk__in=queryset.values("pk")),
                boards=Board.objects.filter(pk__in=queryset.values("board_id")),
            )
            deleted = [(c.board_id, c.uid) for c in queryset]
            # One read across every selected column, so a card blocked by a
            # card in another selected column is excluded too (#1634).
            peers = blocked_peers_of(Card.objects.filter(column__in=queryset.values("pk")))
            # Parent/child links CASCADE too (#1104): record the unlink on each
            # surviving peer and ping its board, while the link rows still exist.
            announce_cards_removal(Card.objects.filter(column__in=queryset.values("pk")), actor=request.user)
            # One snapshot per distinct board: deleting a board's first column
            # re-buckets the next column's children (#2500).
            from .services.card_links import announce_column_rollup_changed, column_rollup_state

            rollup_boards = list(Board.objects.filter(pk__in={b for b, _uid in deleted}).order_by("pk"))
            rollup_before = {b.pk: column_rollup_state(b) for b in rollup_boards}
            # Planned children needed at any selected column (#2637), as on
            # the single delete; one call, so the link rows lock in one
            # pk-ordered statement (see clear_for_deleted_columns).
            from .services.planned_children import clear_for_deleted_columns

            clear_for_deleted_columns(list(queryset.values_list("pk", flat=True)), actor=request.user)
            # As in delete_model (#2832). Read before the CASCADE.
            from .models import StageTrack
            from .services.stages import (
                clear_orphan_lane_exceptions, lock_track_fields, record_lane_updates,
            )

            tracked = list(
                StageTrack.objects.filter(column__in=queryset.values("pk"))
                .values_list("field_definition_id", flat=True)
            )
            # One pk-ordered statement across every board (#2835).
            lock_track_fields({b for b, _uid in deleted}, tracked)
            from .services.setting_changes import record_commitment_column_lost

            for _col in queryset:
                record_commitment_column_lost(
                    board_id=_col.board_id, column=_col, actor=request.user, skip_if_done=True,
                )
            super().delete_queryset(request, queryset)
            lane_ids = clear_orphan_lane_exceptions(tracked)
            for board_id in sorted({b for b, _uid in deleted}):
                # Filters the lanes by board, so each board gets only its own.
                record_lane_updates(board_id, lane_ids, request.user.pk)
            from .services.card_links import announce_child_board_shown_changed

            for b in rollup_boards:
                pinged = announce_column_rollup_changed(b, rollup_before[b.pk], actor_id=request.user.pk)
                # Each board's deleted columns leave Children mode (#2654).
                announce_child_board_shown_changed(b, actor_id=request.user.pk, already_pinged=pinged)
            for board_id, column_uid in deleted:
                _broadcast.record_board_event(
                    board_id, _broadcast.EVT_COLUMN_DELETED, {"column_uid": column_uid}, actor_id=request.user.pk
                )
            publish_blocked_peers(peers, request)


class _BoardEventAdminMixin:
    """Shared save/delete broadcast wiring for board-scoped admin models.

    Mutations made through the admin site bypass the REST viewset and its
    perform_create/perform_update/perform_destroy hooks (see CardAdmin above
    for the full rationale). CardAdmin and ColumnAdmin each hand-roll the same
    persist-then-broadcast shape; this mixin factors it out for the other
    board-scoped models the 1.2 pre-release broadcast-check audit flagged as
    silently bypassing it (#1241) — Swimlane, Label, BoardMembership. Each
    concrete admin class below only declares its event names and how to
    build a payload.

    Board is deliberately NOT one of these — its REST viewset dual-broadcasts
    to both the board channel and the board's group channel (a second
    audience the other three models don't have), so BoardAdmin implements its
    own save_model/delete_model/delete_queryset via
    _record_board_and_group_event() above instead of this single-channel
    mixin. Do not fold Board back into this mixin without also adding a
    group-channel branch generically — Swimlane/Label/BoardMembership's own
    REST viewsets never call broadcast_group_event, so a generic group
    broadcast here would be wrong for them.

    Subclasses set ``event_created``/``event_updated``/``event_deleted`` and
    implement ``_board_id``, ``_payload`` (used for both create and update),
    and ``_delete_payload``. ``_delete_payload`` is always called *before* the
    row is actually deleted — ``instance.delete()`` clears the instance's pk,
    the same reason CardAdmin/ColumnAdmin capture their uid up front rather
    than after ``super().delete_model()``.
    """

    event_created = None
    event_updated = None
    event_deleted = None

    def _board_id(self, obj):
        raise NotImplementedError

    def _payload(self, obj, request):
        raise NotImplementedError

    def _delete_payload(self, obj):
        raise NotImplementedError

    def _emit(self, board_id, event, payload, request):
        # `event` arrives as a plain parameter rather than a literal EVT_*
        # expression — the concrete constant lives on the subclass
        # (event_created/event_updated/event_deleted), and the
        # ws-event-reachability gate can only trace a registry constant
        # written directly in the calling function's own body, not through
        # an instance-attribute lookup. This one-line forwarder gets the same
        # pass-through treatment the gate already gives
        # _record_board_and_group_event() above; the events themselves are
        # independently declared/emitted/documented via each model's REST
        # viewset.
        _broadcast.record_board_event(board_id, event, payload, actor_id=request.user.pk)

    def save_model(self, request, obj, form, change):
        self._lock_for_save(obj, change)
        self._under_board_lock(obj)
        super().save_model(request, obj, form, change)
        self._after_save(obj, form, change)
        event = self.event_updated if change else self.event_created
        self._emit(self._board_id(obj), event, self._payload(obj, request), request)

    def _lock_for_save(self, obj, change):
        """Board row, then (on change) the row itself (#1602; see
        ``_lock_board_for_admin_save``). ``SwimlaneAdmin`` overrides it for a
        lane moved between boards, which needs both board rows."""
        _lock_board_for_admin_save(
            self._board_id(obj), type(obj), obj.pk if change else None,
        )

    def _under_board_lock(self, obj):
        """Hook run after the save's board lock, before the write; a no-op
        unless a model needs to re-read something the form validated
        unlocked (``SwimlaneAdmin``)."""

    def _after_save(self, obj, form, change):
        """Hook run after the write, still under the board lock and before
        the event; a no-op unless a model has derived state to update
        (``SwimlaneAdmin``: the auto health roll-up, #2245)."""

    def _after_delete(self, board_ids):
        """Hook run after a delete of rows of ``board_ids``, under their board
        locks; a no-op unless a model has derived state to update
        (``SwimlaneAdmin``)."""

    def _snapshot_cascade_audit(self, queryset):
        """Audit values of columns a delete of ``queryset`` changes by cascade,
        read under the delete's locks (#3117); only ``SwimlaneAdmin`` has any."""
        return []

    def _cards_cascaded_by(self, queryset):
        """Cards a delete of ``queryset`` cascades to, or ``None`` when the
        model has no card cascade (Label, BoardMembership). Swimlane overrides
        it so its delete takes the card-row lock first (#1603)."""
        return None

    def _entry_columns_for(self, queryset):
        """Column rows whose lock keeps a card from entering what ``queryset``
        cascades to (#1602); only meaningful with ``_cards_cascaded_by``."""
        return None

    def _boards_for(self, queryset):
        """Board rows a cascading delete of ``queryset`` locks first (#1602)."""
        return None

    def _lock_cascade(self, queryset):
        cards = self._cards_cascaded_by(queryset)
        if cards is not None:
            lock_cards_for_cascade(
                cards, entry_columns=self._entry_columns_for(queryset),
                boards=self._boards_for(queryset),
            )

    @staticmethod
    def _lock_boards_then_rows(queryset):
        """Bulk delete of rows with no card cascade (label, membership).

        Board rows, then the rows themselves, each in one pk-ordered
        ``FOR NO KEY UPDATE`` statement: the order and mode
        ``_lock_board_for_admin_save`` takes for one row. A bulk label delete
        took no lock before (#1632), so a card write that had re-checked its
        labels under the board row (``lock_board_for_card_write``) could
        still have one deleted under it and fail its deferred foreign key at
        COMMIT; holding the board row makes the two queue.
        """
        model = queryset.model
        pks = list(queryset.values_list("pk", flat=True))
        board_ids = model.objects.filter(pk__in=pks).values("board_id")
        list(
            Board.objects.select_for_update(no_key=True)
            .filter(pk__in=board_ids).order_by("pk").values_list("pk", flat=True)
        )
        list(
            model.objects.select_for_update(no_key=True)
            .filter(pk__in=pks).order_by("pk").values_list("pk", flat=True)
        )

    def delete_model(self, request, obj):
        board_id = self._board_id(obj)
        payload = self._delete_payload(obj)
        with transaction.atomic():
            qs = type(obj).objects.filter(pk=obj.pk)
            cards = self._cards_cascaded_by(qs)
            peers = {}
            if cards is None:
                # No card cascade (label, membership): take the board row and
                # the row itself, so a delete queued behind another delete of
                # it answers 404 rather than recording a second event.
                _lock_board_for_admin_save(board_id, type(obj), obj.pk)
            else:
                self._lock_cascade(qs)
                _require_present_for_admin(Board.objects.filter(pk=board_id), qs)
                # Surviving cards the cascaded cards blocked (#1634); read
                # before the delete removes the relations.
                peers = blocked_peers_of(cards)
                # Parent/child links CASCADE too (#1104): record the unlink on each
                # surviving peer and ping its board, while the link rows still exist.
                announce_cards_removal(cards, actor=request.user)
            column_audit = self._snapshot_cascade_audit(qs)
            super().delete_model(request, obj)
            setting_changes.record_column_cascade_changes(snapshot=column_audit, actor=request.user)
            self._after_delete({board_id})
            self._emit(board_id, self.event_deleted, payload, request)
            if cards is not None:
                # Cascaded cards left column counts Children mode shows (#2849), throttled.
                from .services.card_links import announce_child_boards_counts_changed

                announce_child_boards_counts_changed([board_id], actor_id=request.user.pk)
            publish_blocked_peers(peers, request)

    def delete_queryset(self, request, queryset):
        # One outer atomic across lock + delete: a bulk action is not wrapped
        # by Django, so per-object locks would not be held (#1603).
        with transaction.atomic():
            cards = self._cards_cascaded_by(queryset)
            peers = {}
            if cards is None:
                self._lock_boards_then_rows(queryset)
            else:
                self._lock_cascade(queryset)
                # One read across the whole selection (#1634; see ColumnAdmin).
                peers = blocked_peers_of(cards)
                # Parent/child links CASCADE too (#1104): record the unlink on each
                # surviving peer and ping its board, while the link rows still exist.
                announce_cards_removal(cards, actor=request.user)
            # Capture identifiers before delete — post-delete each instance's pk is cleared.
            deleted = [(self._board_id(o), self._delete_payload(o)) for o in queryset]
            column_audit = self._snapshot_cascade_audit(queryset)
            super().delete_queryset(request, queryset)
            setting_changes.record_column_cascade_changes(snapshot=column_audit, actor=request.user)
            self._after_delete({board_id for board_id, _ in deleted})
            for board_id, payload in deleted:
                self._emit(board_id, self.event_deleted, payload, request)
            if cards is not None:
                # Cascaded cards left column counts Children mode shows (#2849), throttled.
                from .services.card_links import announce_child_boards_counts_changed

                announce_child_boards_counts_changed({b for b, _ in deleted}, actor_id=request.user.pk)
            publish_blocked_peers(peers, request)


class SwimlaneAdminForm(ColorAdminFormMixin, forms.ModelForm):
    """Validates ``limit_column_ids`` as the API does (#1150).

    The JSON widget accepts any value, so without this a staff user could store
    a non-list, an id of another board's column, or an empty list. The rules
    and the stored form (sorted, deduplicated ids of this board's columns, or
    ``null``) match ``SwimlaneSerializer.validate_limit_column_ids``.
    """

    class Meta:
        model = Swimlane
        fields = "__all__"

    def clean(self):
        cleaned = super().clean()
        value = cleaned.get("limit_column_ids")
        board = cleaned.get("board")
        if value is None or board is None:
            return cleaned
        if (
            not isinstance(value, list) or not value
            or not all(isinstance(pk, int) and not isinstance(pk, bool) for pk in value)
        ):
            raise ValidationError({
                "limit_column_ids": "Enter a non-empty list of column ids, or null for the default.",
            })
        wanted = sorted(set(value))
        known = set(Column.objects.filter(board=board, pk__in=wanted).values_list("pk", flat=True))
        unknown = [pk for pk in wanted if pk not in known]
        if unknown:
            raise ValidationError({
                "limit_column_ids": (
                    "Unknown column(s) for this board: " + ", ".join(str(pk) for pk in unknown) + "."
                ),
            })
        cleaned["limit_column_ids"] = wanted
        return cleaned


class SwimlaneHealthChangeInline(HealthChangeInlineBase):
    """Read-only lane health history (#3052), newest first."""

    model = SwimlaneHealthChange


class BoardHealthChangeInline(HealthChangeInlineBase):
    """Read-only board health history (#3069), newest first."""

    model = BoardHealthChange


@admin.register(Swimlane)
class SwimlaneAdmin(ContainerChangedAdminMixin, _BoardEventAdminMixin, admin.ModelAdmin):
    """Admin for Swimlane that broadcasts mutations (see CardAdmin for rationale)."""

    form = SwimlaneAdminForm
    inlines = [SwimlaneHealthChangeInline]
    # #2245: written only by boards.services.health_compute.
    # #2248: the pin's last-change columns are written only by
    # groups.health_history; attribution must not be editable.
    readonly_fields = (
        "computed_health_status", "health_computed_at", "health_computed_counts",
        "health_status_changed_at", "health_status_changed_by", "health_status_note",
        # #1456: written only by the lane PATCH, which checks the board setting.
        "custom_field_order",
    )
    event_created = _broadcast.EVT_SWIMLANE_CREATED
    event_updated = _broadcast.EVT_SWIMLANE_UPDATED
    event_deleted = _broadcast.EVT_SWIMLANE_DELETED

    def _board_id(self, obj):
        return obj.board_id

    def _payload(self, obj, request):
        # SwimlaneSerializer, never SwimlaneAdminSerializer: every swimlane
        # broadcast must go through the public serializer so contact_email
        # and notes (admin-only PII) never reach viewer-role WebSocket
        # subscribers — the same rule SwimlaneViewSet follows (see
        # SwimlaneSerializer's docstring in serializers.py).
        # team_prefetch() joins the user, so the team payload costs one query,
        # not one per member (#2211 perf-check).
        from django.db.models import prefetch_related_objects

        from .services.swimlane_team import team_prefetch

        getattr(obj, "_prefetched_objects_cache", {}).pop("team_members", None)
        prefetch_related_objects([obj], team_prefetch())
        return SwimlaneSerializer(obj).data

    def _delete_payload(self, obj):
        return {"swimlane_uid": obj.uid}

    def save_model(self, request, obj, form, change):
        # Read by _after_save for the pin's history row (#2248).
        obj._health_actor = request.user
        super().save_model(request, obj, form, change)
        # #2584: an added lane is audited against the unset default, as on the
        # REST create.
        setting_changes.record_swimlane_enforcement_change(
            swimlane=obj, actor=request.user,
            old_value=obj._old_limit_enforcement if change else None,
        )
        # A parent's lane name shows on each child (#2416): the same one
        # coalesced, ids-only ping per child board as the REST rename (#2500),
        # only on a real name change. The old name was read under the lane
        # lock (_lock_for_save); changeform_view's transaction is still open,
        # so the ping publishes on commit.
        old_name = getattr(obj, "_rename_old_name", None)
        if old_name is not None and obj.name != old_name:
            from .services.card_links import announce_parent_container_renamed

            announce_parent_container_renamed(
                obj.board, swimlane_id=obj.pk, actor_id=request.user.pk,
            )

    def _lock_for_save(self, obj, change):
        """Lock order for a lane save: board rows, then the lane (#2245).

        A lane moved to another board writes both boards' roll-ups, so it
        needs both board rows. Taking the new board, then the lane, then the
        board it left (the order this had) inverted the board -> lanes order
        ``compute_board_health`` takes on the board left (it locks that board,
        then every lane on it, the moving one included), so the two could
        deadlock, as could two opposite moves. Both board rows are taken
        first, in pk order (the order every multi-board lock takes), then the
        lane; ``_after_save`` takes no further lock. The board the lane is on
        is read unlocked to know which rows to lock, then re-read under the
        lane lock: a lane moved again in between (a double move, which holds
        the board it now sits on only after our pk-ordered pair) has that
        board locked too, out of order, as the only safe choice left once the
        write is validated. A save that does not move the lane is unchanged.
        """
        old_board_id = (
            Swimlane.objects.filter(pk=obj.pk).values_list("board_id", flat=True).first()
            if change else None
        )
        if old_board_id is None or old_board_id == obj.board_id:
            _lock_board_for_admin_save(obj.board_id, Swimlane, obj.pk if change else None)
            locked = {obj.board_id}
        else:
            locked = set(
                Board.objects.select_for_update(no_key=True)
                .filter(pk__in={old_board_id, obj.board_id}).order_by("pk").values_list("pk", flat=True)
            )
            if obj.board_id not in locked:
                raise Http404("This board was deleted.")
            if Swimlane.objects.select_for_update(no_key=True).filter(pk=obj.pk).first() is None:
                raise Http404("This object was deleted.")
        # The lane's board before this write (see _after_save), read under the
        # lane lock. On the instance, not the admin: one ModelAdmin serves
        # every request.
        # The name too, for the rename ping in save_model (#2500), and the
        # limit enforcement, for its audit row (#2584), from the same read.
        # And the pin, for its history row (#2248).
        (
            obj._health_old_board_id, obj._rename_old_name, obj._old_limit_enforcement,
            obj._health_old_status,
        ) = (
            Swimlane.objects.filter(pk=obj.pk)
            .values_list("board_id", "name", "limit_enforcement", "health_status").first()
            if change else None
        ) or (None, None, None, None)
        if obj._health_old_board_id is not None and obj._health_old_board_id not in locked:
            Board.objects.select_for_update(no_key=True).filter(pk=obj._health_old_board_id).first()

    def _under_board_lock(self, obj):
        """Re-read ``limit_column_ids`` under the board lock (#1150).

        ``SwimlaneAdminForm.clean`` checked the ids before this lock, so a
        column delete that committed in between would leave a stale id; the
        REST save re-reads through the same helper and answers 400. A form
        cannot be refused after validation, so the admin drops the deleted
        id instead, with the delete's own rule: a list left empty becomes
        null.

        ``custom_field_order`` (#1456) is not on the form, but the save writes
        every column: re-read it too, or this save would bring back an order a
        reset cleared after the page was read. A lane leaving its board leaves
        its order behind, since the ids are the old board's fields.
        """
        obj.custom_field_order = (
            Swimlane.objects.filter(pk=obj.pk, board_id=obj.board_id)
            .values_list("custom_field_order", flat=True).first()
        )
        ids = obj.limit_column_ids
        if not isinstance(ids, list):
            return
        missing = set(missing_limit_columns(obj.board_id, ids))
        if missing:
            kept = [pk for pk in ids if pk not in missing]
            obj.limit_column_ids = kept or None

    def _after_save(self, obj, form, change):
        """Keep auto health consistent with an admin lane write, as the REST paths do (#2245).

        A pin change (or a new lane with a pin) re-derives an auto board's
        roll-up, as the lane PATCH does. A lane moved to another board
        carries computed values from the board it left: they are cleared,
        the new board recomputes when it computes (its cards are its own),
        and the board it left re-derives its roll-up without the lane. Both
        roll-ups are no-ops on a board with auto off.
        """
        from groups.health_history import record_if_changed

        from .services.health_compute import compute_board_health, rollup_board_health

        # #2248: a changed pin is recorded, attributed to the admin user, as
        # the lane PATCH records it (no note, no same-value row). Before the
        # roll-up and the mixin's broadcast, so both read the new columns.
        record_if_changed(
            obj, change_model=SwimlaneHealthChange,
            from_status=getattr(obj, "_health_old_status", None), user=getattr(obj, "_health_actor", None),
        )
        old_board_id = getattr(obj, "_health_old_board_id", None)
        if old_board_id is not None and old_board_id != obj.board_id:
            computed = {"computed_health_status": None, "health_computed_at": None, "health_computed_counts": None}
            Swimlane.objects.filter(pk=obj.pk).update(**computed)
            for name, value in computed.items():
                setattr(obj, name, value)
            # Both board rows are already held (_lock_for_save).
            rollup_board_health(old_board_id)
            if compute_board_health(obj.board_id) is not None:
                obj.refresh_from_db(fields=list(computed))
        elif form is None or "health_status" in form.changed_data:
            rollup_board_health(obj.board_id)

    def _after_delete(self, board_ids):
        # A deleted lane no longer counts toward an auto board's roll-up (#2245).
        from .services.health_compute import rollup_board_health

        for board_id in sorted(board_ids):
            rollup_board_health(board_id)

    def _snapshot_cascade_audit(self, queryset):
        # The lane's "not applicable" exceptions CASCADE with it, a change to
        # each stage that tracks one of those fields, as on the REST delete.
        lanes_by_board = {}
        for board_id, pk in queryset.values_list("board_id", "pk"):
            lanes_by_board.setdefault(board_id, []).append(pk)
        return setting_changes.snapshot_column_cascade([
            column_id
            for board_id, lane_ids in lanes_by_board.items()
            for column_id in setting_changes.lane_exception_column_ids(board_id, lane_ids)
        ])

    def _cards_cascaded_by(self, queryset):
        return Card.objects.filter(swimlane__in=queryset.values("pk"))

    def _entry_columns_for(self, queryset):
        # A card enters a swimlane through any column of its board, and every
        # such writer holds that column's row (#1602).
        return Column.objects.filter(board__in=queryset.values("board_id"))

    def _boards_for(self, queryset):
        return Board.objects.filter(pk__in=queryset.values("board_id"))


@admin.register(Label)
class LabelAdmin(_BoardEventAdminMixin, admin.ModelAdmin):
    """Admin for Label that broadcasts mutations (see CardAdmin for rationale)."""

    form = LabelAdminForm
    event_created = _broadcast.EVT_LABEL_CREATED
    event_updated = _broadcast.EVT_LABEL_UPDATED
    event_deleted = _broadcast.EVT_LABEL_DELETED

    def _board_id(self, obj):
        return obj.board_id

    def _payload(self, obj, request):
        return LabelSerializer(obj).data

    def _delete_payload(self, obj):
        return {"label_uid": obj.uid}


class BoardAdminForm(RowVersionFormMixin, forms.ModelForm):
    """The board form with the rendered-state check.

    ``row_version`` covers every field the form writes, ``owner`` and
    ``group`` included; see ``visiban/admin_row_version.py``.
    """

    row_version = RowVersionField(required=False)
    stale_form_message = (
        "This board was changed after this page was opened. Reload the page and "
        "make your changes again."
    )

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # #1429: allowed_priorities is deprecated and never enforced. Override
        # the help text on the form only; changing the model help_text would
        # emit an AlterField migration for a documentation-only change.
        if "allowed_priorities" in self.fields:
            self.fields["allowed_priorities"].help_text = (
                "Deprecated. This setting has no effect: card priorities are not restricted."
            )
        # #1103: only this board's dropdowns, the API's rule. The stored field
        # stays selectable after a retype, as the API accepts it unchanged.
        if "class_of_service_field" in self.fields:
            self.fields["class_of_service_field"].queryset = CustomFieldDefinition.objects.filter(
                Q(field_type=CustomFieldDefinition.FieldType.DROPDOWN)
                | Q(pk=self.instance.class_of_service_field_id),
                board_id=self.instance.pk,
            )
        # #1725: a stored export_min_role outside the allowed set (only a
        # direct ORM or shell write can leave one) has no matching <option>,
        # so the browser would submit the first option, ``viewer``, on an
        # unrelated save. Show the value the export gate applies instead, so
        # the form round-trips it.
        if self.instance.pk and "export_min_role" in self.fields:
            from .views.import_export import _effective_export_min_role

            self.initial["export_min_role"] = _effective_export_min_role(self.instance)

    class Meta:
        model = Board
        fields = "__all__"


class _FlagFlipRefused(Exception):
    """A ``cards_can_have_children`` flip that live card links refuse (#1104)."""


@admin.register(Board)
class BoardAdmin(RowVersionAdminMixin, ContainerChangedAdminMixin, admin.ModelAdmin):
    """Admin for Board that broadcasts mutations to both the board channel and
    the board's group channel.

    Board is the one board-scoped model in this file with a second broadcast
    audience: GroupDetail.tsx's dashboard/boards-list view listens for
    board.created/board.updated/board.deleted exclusively on the group socket
    (useGroupSocket), not the board socket. BoardViewSet's REST handlers in
    boards/views/boards.py broadcast to both channels in one on_commit
    callback, and this admin does the same: a create or delete goes to the
    board's group, and a change goes through the group-move helper that
    perform_update and move_group use, so a change of ``group`` tells the old
    group the board left (``board.deleted``) and the new group it arrived
    (``board.created``) (#1684). A board created, renamed, moved or deleted
    via /admin/ must still reach that view without a manual reload, so this
    class does not use _BoardEventAdminMixin's single-channel pattern —
    Swimlane/Label/BoardMembership have no group-channel counterpart (their
    REST viewsets never call broadcast_group_event either) and stay on that
    mixin below.

    A save writes only the fields the administrator changed, and a form
    rendered against an older state of the board is refused with nothing
    written or broadcast (``RowVersionAdminMixin``).
    """

    form = BoardAdminForm
    inlines = [BoardHealthChangeInline]
    # #2242: written only by groups.health_history (with the history row).
    # #2245: the computed columns are written only by
    # boards.services.health_compute (with their history rows); the admin
    # applies the same service when the auto settings change (save_model).
    # #2208: default_child_board is written only by PATCH /boards/{id}/, which
    # checks ADMIN on both boards and that the target qualifies; fields="__all__"
    # would otherwise make this form a second, unchecked write path.
    # #2212: the parent names are validated in BoardSerializer (stripped, no
    # control or bidi characters), so they are read-only here for the same reason.
    # #970: example_card_uids is written by board creation and Clear examples only.
    readonly_fields = (
        "card_sections", "example_card_uids",
        "health_status_changed_at", "health_status_changed_by", "health_status_note",
        "computed_health_status", "health_computed_at", "health_computed_counts",
        "default_child_board", "parent_name_singular", "parent_name_plural",
        # #1456: turning it off clears every lane's own order, which only
        # PATCH /boards/{id}/ does.
        "per_swimlane_field_order",
    )
    stale_save_message = (
        "This board was changed after this page was opened, so nothing was saved. "
        "The page now shows the current state of the board; make your changes again."
    )

    def changeform_view(self, request, object_id=None, form_url="", extra_context=None):
        """Turn a flag flip refused under the board lock into a message (#1104).

        The refusal is raised inside ``changeform_view``'s transaction, so the
        save rolls back whole, then the staff user is sent back to the form.
        """
        try:
            return super().changeform_view(request, object_id, form_url, extra_context)
        except _FlagFlipRefused as exc:
            self.message_user(request, str(exc), messages.ERROR)
            return HttpResponseRedirect(request.get_full_path())

    # cards_can_have_children is editable here via fields="__all__". The flip
    # is checked against live card links (#1104) under the board row lock that
    # create_link also takes, so a staff flip and a link create serialize.
    def save_model(self, request, obj, form, change):
        old_group_id = None
        stored = None
        old_health_status = None
        if obj.group_id is not None:
            # The target group before the board row (#1719), the group ->
            # board order every board placement takes (#1638): a save into a
            # group deleted meanwhile raises Http404 instead of failing the
            # deferred group foreign key at COMMIT, and a group change no
            # longer holds the board row while asking for the group at COMMIT.
            from groups.services import lock_group_for_board_placement

            if not lock_group_for_board_placement(obj.group_id):
                raise Http404("The selected group no longer exists.")
        if not change:
            # That lock can be waited for, so the acting account is judged
            # again here too (Rule 35).
            require_current_admin_actor(request, Board, "add")
        if change:
            # Board row first (#1602; see _lock_board_for_admin_save).
            _lock_board_for_admin_save(obj.pk)
            # The form carries the owner and the group, so the acting account
            # is judged again once the lock is held (Rule 35).
            require_current_admin_actor(request, Board, "change")
            # The group the board is leaving, read from the locked row rather
            # than ``obj`` (the form's target), as perform_update does (#1684).
            old_group_id = (
                Board.objects.filter(pk=obj.pk).values_list("group_id", flat=True).first()
            )
            if form is not None:
                # BoardAdmin.save_model re-reads fields that are not on the
                # form from the locked row (and form fields the administrator
                # did not change), so a concurrent change to them is not
                # reverted by the earlier read held in ``obj``. The share-link
                # token, token hash and enabler are editable=False, so they are
                # never on the form and always come from the locked row. The
                # expiry (share_token_expires_at) IS on the form: a change to
                # it records share_link.updated below (#1967).
                # A submitted row_version is compared with the locked row
                # first, so a form rendered against an older owner or group
                # is refused before anything is written or broadcast.
                stored = Board.objects.get(pk=obj.pk)
                self.check_row_version(form, stored)
                self.keep_unchanged_fields(obj, form, stored)
        # A new board is "turned on" from off (#2245): one created with auto
        # health on is calculated at once, as a PATCH turning it on is.
        old_auto_settings = (
            None if change else (False, obj.health_off_track_cards, obj.staleness_threshold_days)
        )
        old_name = None
        old_review_days = None
        if change:
            old_review_days = (
                Board.objects.filter(pk=obj.pk).values_list("health_review_days", flat=True).first()
            )
            # Read from the locked row (#2242), like old_group_id above. The
            # auto health settings too (#2245), for apply_auto_health_change,
            # and the name, for the rename ping below (#2500).
            old_health_status, old_name, *old_auto_settings = (
                Board.objects.filter(pk=obj.pk).values_list(
                    "health_status", "name", "health_auto_enabled", "health_off_track_cards",
                    "staleness_threshold_days",
                ).first()
            )
        if change:
            locked_flag = (
                Board.objects.filter(pk=obj.pk)
                .values_list("cards_can_have_children", flat=True).first()
            )
            if locked_flag is not None and locked_flag != obj.cards_can_have_children:
                from .services.card_links import links_blocking_flag_flip

                # Non-zero only when turning the flag ON (turning it off is never
                # refused since #2446), so the message names that direction.
                blocking = links_blocking_flag_flip(obj, obj.cards_can_have_children)
                if blocking:
                    raise _FlagFlipRefused(
                        f"Cannot turn on \"cards can have children\" while {blocking} "
                        "card(s) on this board are children of another board's cards. "
                        "Remove those links first."
                    )
                # #2208 part 2: the REST rule (card_links.flag_flip_refusal).
                if obj.cards_can_have_children:
                    from .services.card_links import boards_defaulting_to

                    if boards_defaulting_to(obj).exists():
                        raise _FlagFlipRefused(
                            "Cannot turn on \"cards can have children\" while this "
                            "board is where another board sends new child cards."
                        )
            # A board that can no longer have children has no default child
            # board (#2208), as on the REST PATCH.
            if not obj.cards_can_have_children and obj.default_child_board_id is not None:
                obj.default_child_board = None
        # #1923: the audited enforcement settings as they stand under the board
        # lock, so this write path records them as the REST PATCH does.
        old_settings = (
            setting_changes.snapshot_board_settings(Board.objects.get(pk=obj.pk))
            if change else None
        )
        super().save_model(request, obj, form, change)
        if change:
            # First, before anything below records a frame (#3062).
            _schedule_board_access_recheck(obj.pk, old_group_id, obj.group_id)
        if old_settings is not None:
            setting_changes.record_board_setting_changes(
                board=obj, actor=request.user, before=old_settings,
            )
        else:
            # #2584: a board added here with non-default settings is audited,
            # as on the REST create.
            setting_changes.record_board_initial_settings(board=obj, actor=request.user)
        # A parent board's name shows on each child (#2416): the same one
        # coalesced, ids-only ping per child board as the REST rename (#2500),
        # only on a real name change, published on commit.
        if old_name is not None and obj.name != old_name:
            from .services.card_links import announce_parent_container_renamed

            announce_parent_container_renamed(obj, actor_id=request.user.pk)
        # A child board's name and WIP enforcement show in each parent board's
        # Children mode (#2654), as the REST PATCH pings them.
        from .services.card_links import CHILD_BOARD_SHOWN_FIELDS, announce_child_board_shown_changed

        if change and (form is None or set(form.changed_data) & CHILD_BOARD_SHOWN_FIELDS):
            announce_child_board_shown_changed(obj, actor_id=request.user.pk)
        if old_auto_settings is not None:
            # The REST PATCH's path (#2245): turning auto off clears every
            # computed value, on or a rule-input change computes now; the
            # board.updated below carries the result. Without this a staff
            # user unticking auto here left the board and its lanes reporting
            # a computed status the nightly job (which skips auto-off boards)
            # never cleared.
            from .services.health_compute import apply_auto_health_change

            old_auto, old_off_track_cards, old_staleness_days = old_auto_settings
            apply_auto_health_change(
                obj, old_auto=old_auto, old_off_track_cards=old_off_track_cards,
                old_staleness_days=old_staleness_days, user=request.user,
            )
        if form is None or "health_status" in form.changed_data:
            # An admin edit records a change only when the value differs, with
            # no note, attributed to the administrator (#2242).
            from groups.health_history import record_if_changed

            record_if_changed(
                obj, change_model=BoardHealthChange, from_status=old_health_status, user=request.user,
            )
        if change and obj.health_review_days != old_review_days:
            # The REST PATCH's re-send of pinned lanes (#2248): their review
            # cue is computed from this setting on read.
            from .services.stages import record_pinned_lane_updates

            record_pinned_lane_updates(obj.pk, request.user.pk)
        if change:
            # An owner or group change can end the admin standing of the
            # share link's enabler (#1865). The refresh is defensive: it keeps
            # ``obj`` in step with the row for anything that reads it after
            # this point (the payload below carries no share fields).
            revoked = revoke_lapsed_share_links(board_ids=[obj.pk])
            obj.refresh_from_db(fields=Board.SHARE_LINK_FIELDS)
            # The expiry is editable here, and board.updated cannot carry it
            # (ADMIN_ONLY_BOARD_FIELDS), so an edit to it on a live link tells
            # admin sessions through share_link.updated (#1967). Skipped when
            # the sweep above just cleared the link: it recorded the event.
            if (
                not revoked
                and stored is not None
                and obj.share_token is not None
                and obj.share_token_expires_at != stored.share_token_expires_at
            ):
                record_share_link_updated(obj)
        # No request in context: BoardSerializer.get_group_detail() reads
        # request.query_params (a DRF Request attribute) to resolve
        # ?expand=group, which the plain Django admin HttpRequest does not
        # have — passing it through would raise AttributeError. Omitting
        # context falls back to is_starred=False / group_detail=None, both
        # of which are documented fallbacks on a bare instance, not a crash.
        board_data = BoardSerializer(obj).data
        if change:
            _record_board_update_event(
                obj.id, old_group_id, obj.group_id, board_data, actor_id=request.user.pk
            )
        else:
            _record_board_and_group_event(
                obj.id, obj.group_id, _broadcast.EVT_BOARD_CREATED, board_data,
                actor_id=request.user.pk,
            )

    def delete_model(self, request, obj):
        board_id = obj.id
        board_uid = obj.uid
        # Cards first, then the board's columns, then the board (#1603,
        # #1602; see lock_cards_for_cascade).
        with transaction.atomic():
            lock_cards_for_cascade(
                Card.objects.filter(board_id=obj.pk),
                entry_columns=Column.objects.filter(board_id=obj.pk),
                boards=Board.objects.filter(pk=obj.pk),
            )
            # The acting account, judged again once the locks are held (Rule 35).
            require_current_admin_actor(request, Board, "delete")
            _require_present_for_admin(Board.objects.filter(pk=obj.pk))
            # The group the board is in when it is deleted, read from the row
            # the lock above now holds rather than from ``obj``: ``obj`` was
            # read before the lock, so a move-group that committed in between
            # would make ``board.deleted`` go to the group the board already
            # left (#1712; same ordering as save_model, #1684).
            group_id = (
                Board.objects.filter(pk=obj.pk).values_list("group_id", flat=True).first()
            )
            # Cards on other boards this board's cards blocked (#1634) — only
            # reachable through this admin's cross-board card move; see
            # BoardViewSet.destroy. Each goes to its own board's channel.
            peers = blocked_peers_of(Card.objects.filter(board_id=obj.pk))
            # Parent/child links CASCADE too (#1104): record the unlink on each
            # surviving peer and ping its board, while the link rows still exist.
            announce_cards_removal(
                Card.objects.filter(board_id=obj.pk), actor=request.user, reason=REASON_BOARD_DELETED,
            )
            losing_default = boards_losing_default([obj.pk])
            super().delete_model(request, obj)
            announce_default_cleared(losing_default)
            _record_board_and_group_event(
                board_id, group_id, _broadcast.EVT_BOARD_DELETED, {"board_uid": board_uid},
                actor_id=request.user.pk,
            )
            publish_blocked_peers(peers, request)

    def get_deleted_objects(self, objs, request):
        """Let a board delete cascade its movement history (#1469).

        ``CardMovementAdmin`` grants no delete permission, and the admin's
        confirmation step checks that permission on every collected object, so
        without this a board with any history could not be deleted here.
        Deleting the whole board is the one sanctioned way movements leave;
        the board's own delete permission is what authorizes it. Also used by
        the ``delete_selected`` action.
        """
        to_delete, model_count, perms_needed, protected = super().get_deleted_objects(objs, request)
        perms_needed.discard(CardMovement._meta.verbose_name)
        # Activity rows are view-only for the same reason (#1799).
        perms_needed.discard(CardActivity._meta.verbose_name)
        return to_delete, model_count, perms_needed, protected

    def delete_queryset(self, request, queryset):
        # One outer atomic across lock + delete (#1603).
        with transaction.atomic():
            lock_cards_for_cascade(
                Card.objects.filter(board__in=queryset.values("pk")),
                entry_columns=Column.objects.filter(board__in=queryset.values("pk")),
                boards=Board.objects.filter(pk__in=queryset.values("pk")),
            )
            require_current_admin_actor(request, Board, "delete")
            # Capture identifiers before delete — post-delete each instance's pk is cleared.
            # Read through a fresh query, not by iterating ``queryset``: the
            # admin action has already evaluated it (to build the confirmation
            # page), so iterating would replay the cached pre-lock rows and
            # send ``board.deleted`` to a group the board has since left (#1712).
            deleted = list(
                Board.objects.filter(pk__in=queryset.values("pk")).values_list(
                    "id", "uid", "group_id"
                )
            )
            # One read across every selected board, so a peer on another
            # selected board (deleted too) gets no frame (#1634).
            peers = blocked_peers_of(Card.objects.filter(board__in=queryset.values("pk")))
            # Parent/child links CASCADE too (#1104): record the unlink on each
            # surviving peer and ping its board, while the link rows still exist.
            announce_cards_removal(
                Card.objects.filter(board__in=queryset.values("pk")), actor=request.user,
                reason=REASON_BOARD_DELETED,
            )
            losing_default = boards_losing_default(list(queryset.values_list("pk", flat=True)))
            super().delete_queryset(request, queryset)
            announce_default_cleared(losing_default)
            for board_id, board_uid, group_id in deleted:
                _record_board_and_group_event(
                    board_id, group_id, _broadcast.EVT_BOARD_DELETED, {"board_uid": board_uid},
                    actor_id=request.user.pk,
                )
            publish_blocked_peers(peers, request)


class BoardMembershipAdminForm(RowVersionFormMixin, forms.ModelForm):
    """The membership form with the rendered-state check.

    ``row_version`` covers every field the form writes, ``role`` and
    ``is_moderator`` included; see ``visiban/admin_row_version.py``.
    """

    row_version = RowVersionField(required=False)
    stale_form_message = (
        "This membership was changed after this page was opened. Reload the page "
        "and make your changes again."
    )

    class Meta:
        model = BoardMembership
        fields = "__all__"

    def clean(self):
        """Apply the board membership role floor (#1942), as the REST endpoint does.

        A stored role below ``admin`` is refused for a user whose group already
        makes them admin of the board. Saving a row with its role, user and
        board unchanged is not a change, so a row stored before this rule can
        still have other fields edited. A blank role, user or board is left to
        the field's own required error.
        """
        cleaned = super().clean()
        role = cleaned.get("role")
        user = cleaned.get("user")
        board = cleaned.get("board")
        if not (role and user and board) or role == BoardMembership.Role.ADMIN:
            return cleaned
        instance = self.instance
        unchanged = (
            instance.pk is not None
            and instance.role == role
            and instance.user_id == user.pk
            and instance.board_id == board.pk
        )
        if not unchanged and group_derived_board_role(user, board) == BoardMembership.Role.ADMIN:
            raise ValidationError({"role": GROUP_ADMIN_FLOOR_MESSAGE})
        return cleaned


@admin.register(BoardMembership)
class BoardMembershipAdmin(
    AtomicBulkDeleteMixin, RowVersionAdminMixin, _BoardEventAdminMixin, admin.ModelAdmin
):
    """Admin for BoardMembership that broadcasts mutations (see CardAdmin for rationale).

    A save writes only the fields the administrator changed, and a form
    rendered against an older state of the membership is refused with nothing
    written or broadcast (``RowVersionAdminMixin``).
    """

    form = BoardMembershipAdminForm
    stale_save_message = (
        "This membership was changed after this page was opened, so nothing was "
        "saved. The page now shows its current state; make your changes again."
    )

    event_created = _broadcast.EVT_MEMBER_ADDED
    event_updated = _broadcast.EVT_MEMBER_UPDATED
    event_deleted = _broadcast.EVT_MEMBER_REMOVED

    def save_model(self, request, obj, form, change):
        """Judge the submission against the membership read under its lock.

        Board row, then the membership row, as ``_BoardEventAdminMixin.save_model``
        locks them (it takes the same locks again, which this transaction
        already holds). The row_version check and the unchanged-field merge
        run before that save, so a refused submission records and broadcasts
        nothing; the change view's transaction holds the locks until commit.
        """
        stored_board_id = None
        if not change:
            _lock_board_for_admin_save(obj.board_id)
            # The acting account, judged again once the lock is held (Rule 35).
            require_current_admin_actor(request, BoardMembership, "add")
        if change:
            # Both boards the save touches, in one pk-ordered statement: the
            # stored board (the form may move the membership off it) and the
            # submitted one, which the mixin's save locks again below.
            stored_board_id = (
                BoardMembership.objects.filter(pk=obj.pk)
                .values_list("board_id", flat=True).first()
            )
            if stored_board_id is not None and stored_board_id != obj.board_id:
                list(
                    Board.objects.select_for_update(no_key=True)
                    .filter(pk__in={stored_board_id, obj.board_id}).order_by("pk")
                    .values_list("pk", flat=True)
                )
            _lock_board_for_admin_save(obj.board_id, BoardMembership, obj.pk)
            require_current_admin_actor(request, BoardMembership, "change")
            stored = BoardMembership.objects.get(pk=obj.pk)
            self.check_row_version(form, stored)
            self.keep_unchanged_fields(obj, form, stored)
        super().save_model(request, obj, form, change)
        # A role change (or a membership moved to another user or board) can
        # end the standing a share link's enabler held (#1865). An add is
        # checked the same way.
        revoke_lapsed_share_links(board_ids={stored_board_id, obj.board_id})

    def delete_model(self, request, obj):
        board_id = obj.board_id
        user_id = obj.user_id
        with transaction.atomic():
            # The mixin takes the same locks again; held here first so the
            # acting account is judged under them (Rule 35).
            _lock_board_for_admin_save(board_id, BoardMembership, obj.pk)
            require_current_admin_actor(request, BoardMembership, "delete")
            super().delete_model(request, obj)
            # Off the board's lane teams, as the REST removal does (#2211), so
            # a re-added member does not return to a team silently.
            remove_from_board_teams(board_id, user_id)
            # A removed admin stops holding a share link they enabled (#1865).
            revoke_lapsed_share_links(board_ids=[board_id])

    def delete_queryset(self, request, queryset):
        with transaction.atomic():
            pairs = set(queryset.values_list("board_id", "user_id"))
            board_ids = {board_id for board_id, _ in pairs}
            self._lock_boards_then_rows(queryset)
            require_current_admin_actor(request, BoardMembership, "delete")
            super().delete_queryset(request, queryset)
            for board_id, user_id in pairs:
                remove_from_board_teams(board_id, user_id)
            revoke_lapsed_share_links(board_ids=board_ids)

    def _board_id(self, obj):
        return obj.board_id

    def _payload(self, obj, request):
        # A ``member.*`` broadcast payload: unfiltered, because the consumer and
        # the change feed strip it per recipient (Rule 8). Not filtered by the
        # Django-admin operator's own board role, which has nothing to do with
        # who receives the frame (#1075).
        return BoardMembershipSerializer(obj, context={BROADCAST_PAYLOAD_CONTEXT_KEY: True}).data

    def _delete_payload(self, obj):
        return {"user_id": obj.user_id}


def _refetched_card_data_or_none(card, request, board):
    """``_refetched_card_data``, or ``None`` when the card was deleted meanwhile.

    The helper raises a DRF ``NotFound`` (#1584), which the Django admin does
    not translate — it would surface as a 500 (#1585). In the admin the write
    the caller just made has already been applied and there is no response body
    to carry a 404, so a vanished card simply has nothing to broadcast: the
    ``card.deleted`` frame from whoever deleted it already told clients.
    """
    try:
        return _refetched_card_data(card, request, board)
    except NotFound:
        return None


class _CardChildBroadcastAdminMixin:
    """Shared broadcast wiring for admin models that hang off a Card.

    CardComment and CardChecklist have no WebSocket event of their own — the
    REST endpoints for comments and checklist items (see
    ``boards/views/cards.py``'s ``comments``/``checklist``/``checklist_item``
    actions) always re-broadcast the *card's* full ``card.updated`` payload
    rather than a comment/checklist-specific event, because the frontend
    renders both inline on the open card panel. This mixin matches that: any
    admin mutation re-broadcasts a freshly refetched ``card.updated`` for the
    parent card (see CardAdmin above for why admin needs this at all).
    """

    def get_readonly_fields(self, request, obj=None):
        # The parent card is chosen when the row is added and fixed afterwards:
        # the broadcast targets the card the row belongs to, and a child moved
        # between cards would leave the previous card's clients out of date.
        fields = tuple(super().get_readonly_fields(request, obj))
        if obj is not None and "card" not in fields:
            fields += ("card",)
        return fields

    def save_model(self, request, obj, form, change):
        if change and obj.pk is not None:
            # Defense in depth next to get_readonly_fields: keep the stored
            # parent card regardless of what the submitted form carried. This
            # read precedes the card lock by necessity (the id is needed to know
            # which card to lock). It is safe unlocked because card is read-only
            # on change and no other path can re-parent the row.
            stored_card_id = (
                type(obj).objects.filter(pk=obj.pk).values_list("card_id", flat=True).first()
            )
            if stored_card_id is not None:
                obj.card_id = stored_card_id
        # Lock the parent card row for the rest of the transaction, as the REST
        # comment/checklist endpoints do (#1587). The child's card foreign key is
        # DEFERRABLE INITIALLY DEFERRED on PostgreSQL, so without the lock a card
        # delete committing before this transaction's COMMIT fails the FK check
        # there, as a 500. A card that is already gone answers 404 instead; the
        # admin's changeform transaction rolls the unsaved row back.
        with transaction.atomic():
            try:
                lock_card_for_write(obj.card_id)
            except CardNotFound:
                raise Http404("Card not found.") from None
            super().save_model(request, obj, form, change)
        card = Card.objects.select_related("board").filter(pk=obj.card_id).first()
        if card is not None:
            self._broadcast_card(request, card)

    @staticmethod
    def _broadcast_card(request, card):
        """Re-broadcast ``card.updated``, or nothing if the card has vanished."""
        card_data = _refetched_card_data_or_none(card, request, card.board)
        if card_data is not None:
            _broadcast.record_board_event(
                card.board_id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.pk
            )

    def delete_model(self, request, obj):
        # Capture the card before deleting obj. It is looked up by id rather
        # than through ``obj.card``, whose lazy FK read raises if the card was
        # deleted since the admin loaded ``obj`` (#1585); a vanished card has
        # nothing to broadcast. The refetch happens after the delete so the
        # broadcast reflects the item's removal, same ordering CardViewSet's
        # comment/checklist endpoints use.
        card = Card.objects.select_related("board").filter(pk=obj.card_id).first()
        super().delete_model(request, obj)
        if card is not None:
            self._broadcast_card(request, card)

    def delete_queryset(self, request, queryset):
        # Dedupe by card: a bulk delete can select several rows on the same
        # card, and each card only needs one post-delete broadcast reflecting
        # its final state, not one per deleted row. Cards are looked up by id so
        # a card deleted since the admin loaded the rows is skipped, not a 500.
        card_ids = {o.card_id for o in queryset}
        cards = list(Card.objects.select_related("board").filter(pk__in=card_ids))
        super().delete_queryset(request, queryset)
        # Refetch every card first, then record: a card deleted part-way
        # through is skipped, instead of leaving the earlier cards' events
        # emitted and the later ones' never emitted (#1585).
        refetched = [
            (card, _refetched_card_data_or_none(card, request, card.board))
            for card in cards
        ]
        for card, card_data in refetched:
            if card_data is None:
                continue
            _broadcast.record_board_event(
                card.board_id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.pk
            )


@admin.register(CardComment)
class CardCommentAdmin(_CardChildBroadcastAdminMixin, admin.ModelAdmin):
    """Admin for CardComment that broadcasts mutations (see CardAdmin for rationale)."""


@admin.register(CardChecklist)
class CardChecklistAdmin(_CardChildBroadcastAdminMixin, admin.ModelAdmin):
    """Admin for CardChecklist that broadcasts mutations (see CardAdmin for rationale)."""


@admin.register(CardAttachment)
class CardAttachmentAdmin(_CardChildBroadcastAdminMixin, admin.ModelAdmin):
    """Admin for CardAttachment that broadcasts mutations (#1744).

    The REST attachment endpoints re-broadcast the parent card's
    ``card.updated`` (its ``attachment_count`` and open card panel change), so
    an admin add, edit or delete does the same instead of leaving connected
    clients on the old attachment list until reload.
    """


@admin.register(CardMovement)
class CardMovementAdmin(admin.ModelAdmin):
    """The movement audit trail, view-only (#1469).

    No add, change or delete: the history is a record of who moved what, and
    an admin edit would rewrite it silently. View permission is Django's
    default, so who can browse it is unchanged. Movements leave only with
    their board (``BoardAdmin.get_deleted_objects``).
    """

    list_display = ("moved_at", "card_title", "card_uid", "from_column_name", "to_column_name",
                    "movement_type", "moved_by")
    list_select_related = ("moved_by",)
    list_filter = ("movement_type",)
    search_fields = ("card_uid", "card_title")

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    def get_readonly_fields(self, request, obj=None):
        return [f.name for f in self.model._meta.fields]

    def get_actions(self, request):
        actions = super().get_actions(request)
        actions.pop("delete_selected", None)
        return actions


@admin.register(CardActivity)
class CardActivityAdmin(CardMovementAdmin):
    """The card activity audit trail, view-only (#1799, as movements since #1469).

    The model refuses ``save()`` on an existing row and every ``delete()``, so
    an editable admin would only 500. Activity rows leave only with their
    board (``BoardAdmin.get_deleted_objects``) or a ``purge_card_history`` run.
    """

    list_display = ("created_at", "card_title", "card_uid", "event_type", "actor")
    list_select_related = ("actor",)
    list_filter = ("event_type",)
    search_fields = ("card_uid", "card_title")


# Notification is per-user, not board-scoped, so it has no board frame to
# send. CardAttachment has its own admin above since #1744.
admin.site.register(Notification)
