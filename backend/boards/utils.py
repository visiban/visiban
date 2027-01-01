"""Shared board utilities — mention parsing, notification, and board-creation helpers."""

import operator
import re
from functools import reduce


def resolve_board_template(template_slug):
    """Return the active BoardTemplate row to apply for a new board, or None.

    ``template_slug`` must already be the *validated* value from
    ``BoardSerializer.validated_data["template"]`` — an empty string for the
    omitted/blank case (BoardSerializer.validate() rejects any other value
    that doesn't match an active template's slug with a 400 before this is
    ever called, so a lookup miss here is not expected in normal operation).

    Blank resolves to the built-in default (``simple_kanban``) — this
    preserves the pre-#1115 contract for clients that don't send `template`
    at all. If even the default row is missing (e.g. an install's seed data
    has not run), this returns None and the caller creates a board with no
    template-driven columns, the same as the built-in "blank" template,
    rather than raising — a missing default should degrade gracefully, not
    500 every board creation on that install.
    """
    from .models import BoardTemplate

    slug = template_slug or "simple_kanban"
    return BoardTemplate.objects.filter(slug=slug, is_active=True).first()


def create_template_columns(board, template, actor=None):
    """Create Column rows on *board* from *template*.columns_json.

    No-ops when *template* is None or has no columns (the "blank" template,
    or a missing default — see resolve_board_template()).

    Shared by BoardViewSet.perform_create (boards/views/boards.py) and
    GroupViewSet.boards() (groups/views.py) so both board-creation paths
    apply identical column data from the single BoardTemplate table —
    previously each read its own copy of a separate BOARD_TEMPLATES dict,
    and the two silently drifted from what GET /boards/templates/ listed
    (#1115).
    """
    from visiban.colors import normalize_hex_color

    from .column_policy import policy_or_none
    from .models import Column

    if not template or not template.columns_json:
        return
    # .get() with fallbacks rather than col["name"]/col["color"] — a
    # template's columns_json can, in principle, come from a
    # boards.hooks.TEMPLATE_PROVIDERS-registered row (see
    # boards/template_sync.py) rather than only the built-in, trusted
    # BOARD_TEMPLATES data. This is a last line of defense: a malformed
    # column dict should render as an oddly-named/colored column, not a
    # 500 that fails board creation entirely. The color gets the same rule:
    # a non-hex provider value falls back to the default rather than being
    # stored (#2093).
    columns = Column.objects.bulk_create([
        Column(
            board=board,
            name=col.get("name") or f"Column {i + 1}",
            position=i,
            color=normalize_hex_color(col.get("color")) or "#6B7280",
            allow_card_creation=(i == 0),
            is_done=bool(col.get("is_done", False)),
            # Explicit column policy (#1101). policy_or_none, not the
            # raising validator: a malformed provider-supplied policy yields
            # a column with no policy rather than a failed board creation.
            policy=policy_or_none(col.get("policy")),
            # Per-column staleness (#2913). Same defensive rule as policy: a
            # malformed value yields the board default, not a failed create.
            staleness_threshold_days=staleness_days_or_none(col.get("staleness_threshold_days")),
            never_stale=col.get("never_stale") is True,
            last_sub_column_is_work=col.get("last_sub_column_is_work") is True,
        )
        for i, col in enumerate(template.columns_json)
    ])
    # #2916: bulk_create bypasses the REST create audit row; write it for a
    # column that starts with its own staleness. Skipped without an actor
    # (the history needs one); both product callers pass the creating user.
    if actor is not None:
        from .services.setting_changes import record_column_staleness_change
        for column in columns:
            record_column_staleness_change(column=column, actor=actor, old_value="")
    _create_template_stages(board, template.columns_json, columns)


def _template_names(raw, limit, max_length):
    """Unique, non-empty, length-bounded names from a template list, in order."""
    if not isinstance(raw, list):
        return []
    names = []
    for value in raw:
        if isinstance(value, str) and value.strip() and "\x00" not in value:
            name = value.strip()[:max_length]
            if name not in names:
                names.append(name)
    return names[:limit]


def _create_template_stages(board, columns_json, columns):
    """Sub-columns (#1102) and stage tracks (#1921) a template column carries.

    Optional ``sub_columns: [names]`` and ``tracks: [names]`` on a template
    column. Same leniency as the column dicts above (provider data may be
    malformed): a sub-column list that does not have 2 to the cap valid names
    is dropped rather than failing board creation. Each track becomes a
    dimension dropdown with the "Add track" defaults, shared by name across
    columns and bounded by the per-board custom field cap.
    """
    from .models import CustomFieldDefinition, StageTrack, SubColumn

    sub_rows, track_rows, fields = [], [], {}
    sub_max = SubColumn._meta.get_field("name").max_length
    field_max = CustomFieldDefinition._meta.get_field("name").max_length
    for col_data, column in zip(columns_json, columns):
        if not isinstance(col_data, dict):
            continue
        subs = _template_names(col_data.get("sub_columns"), SubColumn.MAX_PER_COLUMN, sub_max)
        if len(subs) >= 2:
            sub_rows += [SubColumn(column=column, position=p, name=n) for p, n in enumerate(subs)]
        for p, name in enumerate(
            _template_names(col_data.get("tracks"), CustomFieldDefinition.MAX_PER_BOARD, field_max)
        ):
            if name not in fields:
                if len(fields) >= CustomFieldDefinition.MAX_PER_BOARD:
                    continue
                fields[name] = CustomFieldDefinition.objects.create(
                    board=board, name=name, field_type="dropdown", position=len(fields),
                    choices_json=["Done", "Not applicable"], is_dimension=True,
                    choice_resolutions={"Done": "satisfied", "Not applicable": "not_applicable"},
                )
            track_rows.append(StageTrack(column=column, field_definition=fields[name], position=p))
    SubColumn.objects.bulk_create(sub_rows)
    StageTrack.objects.bulk_create(track_rows)
    if track_rows:
        # A stage track needs the Dimensions section (#2891, owner ruling
        # 2026-12-05): a create that sent it off with a template that tracks
        # a dimension gets it back on, as an import does.
        from .card_sections import stored_card_sections

        sections = stored_card_sections(board.card_sections)
        if not sections["dimensions"]:
            board.card_sections = {**sections, "dimensions": True}
            board.save(update_fields=["card_sections"])


# Markdown's backslash escapes. The rich editor (#2896) writes a mention node as
# a bare ``@username``, but a username typed as text rather than picked from the
# list is escaped by the Markdown serializer (``@ana\_lee``).
_MARKDOWN_ESCAPE_RE = re.compile(r"\\([\\`*_{}\[\]()#+\-.!~|<>])")
# The username charset (Django's ``[\w.@+-]`` minus ``@``), as the client's
# ``@[\w.+-]+`` split renders it. A mention starts and ends on a word character,
# so the full stop or hyphen that ends a sentence (``thanks @ana.``) is not part
# of the name, which is how every mention parsed before #2896. The lookbehind
# keeps ``user@example.com`` from matching.
_MENTION_RE = re.compile(r"(?<![\w.+-])@(\w(?:[\w.+-]*\w)?)")


def extract_mentions(text: str, body_format: str = "plain") -> set:
    """Return the set of @usernames found in text.

    ``body_format="markdown"`` (#2896) first undoes Markdown's backslash
    escapes, so a mention typed into the rich editor notifies the same person it
    would in a plain comment. Mentions come only from the ``@username`` syntax;
    a name inside a link's text or target is not special-cased.
    """
    if body_format == "markdown":
        text = _MARKDOWN_ESCAPE_RE.sub(r"\1", text)
    return set(_MENTION_RE.findall(text))


def _explicit_membership_roles(board):
    """Return ``{user_id: role}`` for every explicit BoardMembership row.

    Uses the prefetch cache populated by get_board_for_user() when available.
    The stored role is returned as is (possibly outside the enum): callers
    decide what an unrecognized value means.
    """
    prefetched = getattr(board, "_prefetched_memberships", None)
    if prefetched is not None:
        return {m.user_id: m.role for m in prefetched}
    return dict(board.memberships.values_list("user_id", "role"))


def _group_inherited_roles(board):
    """Return ``{user_id: role}`` inherited through the board's group chain.

    The rule is ``groups.roles.highest_group_role``, as in ``get_board_role``:
    the highest role in the chain wins, and a stored group role outside the
    enum is skipped. One GroupMembership query (none when the serializer has already
    cached the rows on the board instance, #695/#927).
    """
    if not board.group_id:
        return {}
    from boards.permissions import _group_ancestor_ids
    from groups.models import GroupMembership
    from groups.roles import highest_group_role

    ancestor_ids = _group_ancestor_ids(board)
    if not ancestor_ids:
        return {}
    rows = getattr(board, "_cached_group_memberships", None)
    if rows is None:
        rows = GroupMembership.objects.filter(group_id__in=ancestor_ids).only(
            "group_id", "user_id", "role"
        )
    per_user = {}
    for gm in rows:
        per_user.setdefault(gm.user_id, {})[gm.group_id] = gm.role
    roles = {uid: highest_group_role(ancestor_ids, by_group)[0] for uid, by_group in per_user.items()}
    return {uid: role for uid, role in roles.items() if role is not None}


def _get_effective_member_ids(board, site_admin_ids=None):
    """
    Return the set of user IDs that are effective members of the board.

    Includes direct board memberships, the board owner, site admins, and
    group-inherited members (up to 6 ancestor levels).

    Follows the same role-resolution ladder as ``get_board_role``: a user with
    an explicit BoardMembership row is judged by that row alone, so a row whose
    role is outside the enum (which grants no access) does not make the user a
    member, and group membership does not re-admit them. Group-inherited users
    are added only when they have no explicit row.

    ``site_admin_ids`` may be passed by callers that have already loaded the
    site-admin set (e.g. BoardFullSerializer.get_cards()) to avoid a duplicate
    ``can_access_all_content`` query on the same request.
    """
    from accounts.models import User
    from boards.models import BoardMembership

    explicit = _explicit_membership_roles(board)
    allowed = BoardMembership.Role.values
    eff_ids = {uid for uid, role in explicit.items() if role in allowed}
    eff_ids.add(board.owner_id)
    if site_admin_ids is not None:
        eff_ids.update(site_admin_ids)
    else:
        eff_ids.update(User.objects.filter(can_access_all_content=True).values_list("id", flat=True))
    eff_ids.update(
        uid for uid in _group_inherited_roles(board) if uid not in explicit
    )
    return eff_ids


def _get_assignable_member_ids(board, site_admin_ids=None, *, listed_only=False):
    """Return the set of user IDs that may be assigned to a card on this board.

    Viewers must not appear in card assignee dropdowns — assigning a viewer
    implies work ownership, which contradicts the viewer role's read-only
    semantics.  Only admin, member, and collaborator roles are eligible.

    Derived from the same ladder as ``get_board_role``.  An explicit
    BoardMembership row decides before anything inherited from a group, so a
    viewer or out-of-enum row excludes a user even if a group would have made
    them a member. The exception is an admin of the board's groups, whom a
    lower row does not limit (``boards.permissions.explicit_board_role``). A
    user with no explicit row is judged by the highest role in the group chain,
    as in ``get_board_role``.  The board
    owner and site admins are always included (implicit admin-level access).

    ``listed_only`` includes a site admin only when the board's member list
    shows them to a board admin: one with an explicit row or a group role here.
    What one particular user may assign is ``assignable_ids_for``.
    """
    from accounts.models import User
    from boards.models import BoardMembership
    from boards.permissions import explicit_board_role

    _VIEWER = BoardMembership.Role.VIEWER

    explicit = _explicit_membership_roles(board)
    inherited = _group_inherited_roles(board)
    eff_ids = {
        uid for uid, role in explicit.items()
        if explicit_board_role(role, inherited.get(uid)) not in (None, _VIEWER)
    }
    eff_ids.add(board.owner_id)
    eff_ids.update(
        uid
        for uid, role in inherited.items()
        if uid not in explicit and role != _VIEWER
    )
    if listed_only:
        rest = (set(explicit) | set(inherited)) - eff_ids
        if rest:
            eff_ids.update(
                User.objects.filter(pk__in=rest, can_access_all_content=True).values_list("id", flat=True)
            )
    elif site_admin_ids is not None:
        eff_ids.update(site_admin_ids)
    else:
        eff_ids.update(User.objects.filter(can_access_all_content=True).values_list("id", flat=True))
    return eff_ids


def assignable_ids_for(board, user, role):
    """The user ids *user*, whose role on *board* is *role*, may assign work to there.

    The people the board's member list shows that user as assignable, so every
    path that takes an assignee gives the answer the picker gives:

    - a site admin: every assignable account, on the board's list or not;
    - a board admin: the people listed on the board, where a site admin counts
      as assignable whatever role their row stores;
    - everyone else, and an absent user or role (#1075): the people whose
      listed role is assignable.

    A card's or item's current assignee is kept by the serializers, not here.
    """
    from boards.models import BoardMembership
    from boards.permissions import site_admin_roster_visible

    if user is None or role is None:
        return _get_assignable_member_ids(board, site_admin_ids=())
    if site_admin_roster_visible(role, getattr(user, "is_site_admin", False)):
        return _get_assignable_member_ids(board)
    if role == BoardMembership.Role.ADMIN:
        return _get_assignable_member_ids(board, listed_only=True)
    return _get_assignable_member_ids(board, site_admin_ids=())


def notify_new_mentions(card, actor, old_text: str, new_text: str) -> None:
    """
    Fire MENTIONED notifications for usernames that appear in new_text but
    not in old_text, skipping users already recorded in card.mentioned_user_ids.

    The re-notification guard (card.mentioned_user_ids) prevents duplicate
    notifications when a description is edited without removing an existing
    mention. The guard is intentionally stored on the card rather than querying
    the Notification table — notification records may be pruned, so relying on
    them for idempotency would silently break.

    Must be called via transaction.on_commit() to ensure the card row exists
    in the database before we read it back.
    """
    from accounts.models import User
    from .models import Card, Notification
    from .services.notifications import create_notifications, quoted_card_verb

    # Descriptions are Markdown from the rich editor (#2896): undo its
    # backslash escapes, or ``@ana\_lee`` would notify ``ana``.
    added_usernames = extract_mentions(new_text, "markdown") - extract_mentions(old_text, "markdown")
    if not added_usernames:
        return

    # Re-fetch to get the latest mentioned_user_ids — the lambda closure captures
    # the card object at on_commit registration time, which may be stale.
    # select_related("board") avoids a deferred FK hit when _get_effective_member_ids
    # and the Notification bulk_create both access fresh_card.board below.
    try:
        fresh_card = Card.objects.select_related("board").get(pk=card.pk)
    except Card.DoesNotExist:
        return

    eff_ids = _get_effective_member_ids(fresh_card.board)

    already_notified = set(fresh_card.mentioned_user_ids or [])
    # Case-insensitive username lookup: @mentions typed in any casing
    # should match the user regardless of how the username is stored.
    from django.db.models import Q
    username_q = reduce(operator.or_, (Q(username__iexact=u) for u in added_usernames))
    recipients = (
        User.objects.filter(username_q, pk__in=eff_ids, notif_mentioned=True)
        .exclude(pk=actor.pk)
        .exclude(pk__in=already_notified)
    )

    new_ids = []
    notifications = []
    for u in recipients:
        notifications.append(
            Notification(
                recipient=u,
                actor=actor,
                action_type=Notification.ActionType.MENTIONED,
                verb=quoted_card_verb(f"{actor.username} mentioned you in", fresh_card.title),
                card=fresh_card,
                board=fresh_card.board,
                mention_source=Notification.MentionSource.DESCRIPTION,
            )
        )
        new_ids.append(u.pk)

    if notifications:
        # Write the re-notification guard BEFORE handing the batch to
        # create_notifications. This function is always called from an
        # on_commit hook, so no transaction is open and the nested on_commit
        # inside create_notifications runs inline — meaning delivery happens
        # before this line would otherwise be reached. If delivery then blocked
        # or crashed, mentioned_user_ids would be left unwritten and the same
        # users would be notified all over again on the next description save.
        Card.objects.filter(pk=fresh_card.pk).update(
            mentioned_user_ids=list(already_notified | set(new_ids))
        )
        created = create_notifications(notifications, context={"source": "description"})
        # The funnel can drop recipients it does not deliver to. Record only the
        # users who actually received a row, so a dropped user is notified of
        # this mention if they become eligible later. Known limitation: this
        # rewrite starts from the already_notified snapshot taken at the top of
        # the function, so it can overwrite ids a concurrent save added in the
        # meantime. It only runs when the funnel dropped someone (rare), and the
        # first write above has always used the same snapshot pattern.
        created_ids = {n.recipient_id for n in created}
        if created_ids != set(new_ids):
            Card.objects.filter(pk=fresh_card.pk).update(
                mentioned_user_ids=list(already_notified | created_ids)
            )


def staleness_days_or_none(value):
    """A template column's ``staleness_threshold_days``, or None when invalid (#2913).

    Template data comes from providers, so a bad value falls back to the board
    default rather than failing board creation (see ``policy_or_none``).
    """
    from .services.staleness import StalenessDaysError, parse_staleness_days

    try:
        return parse_staleness_days(value, allow_empty=True)
    except StalenessDaysError:
        return None
