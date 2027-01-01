import hashlib
import logging
import secrets
from django.db import models, transaction
from django.db.models.signals import pre_delete
from django.dispatch import receiver
from django.db.models import CheckConstraint, Q
from django.db.models.functions import Now
from django.conf import settings
from django.utils import timezone

from .roles import highest_group_role

logger = logging.getLogger(__name__)

# Maximum depth used when walking group hierarchies.  This cap prevents
# unbounded query chains on deep or accidentally cyclic group trees.
# Six levels covers all realistic organizational structures; hierarchies
# deeper than this are unusual and likely indicate a data modelling issue.
# If the cap is reached during a traversal a warning is emitted (see below)
# so operators can detect and address overly deep trees.
_GROUP_TRAVERSAL_MAX_DEPTH = 6

#: ``select_related`` path that loads ``group`` and every ancestor the capped
#: ancestor walks (``_require_group_admin``, ``Group.ancestors``) can touch, in
#: one JOINed query instead of one lazy query per level (#1510).
GROUP_PARENT_CHAIN = "group" + "__parent" * _GROUP_TRAVERSAL_MAX_DEPTH


def user_has_group_access(user, group):
    """True if ``user`` is a member of ``group`` or of any of its ancestors.

    The single predicate behind REST ``_require_group_member`` and the
    ``GroupConsumer`` WebSocket check, so the two transports cannot drift.
    Access inherits downward only: membership in a subgroup grants nothing on
    its parent (contrast ``get_accessible_group_ids``, which also walks up for
    sidebar navigation).

    Ancestor PKs are collected in one traversal (capped at
    ``_GROUP_TRAVERSAL_MAX_DEPTH``) and checked with one batched membership
    query to avoid N+1 on deep trees. ``can_access_all_content`` bypasses.
    ``group_access_resolver`` applies the same rule to many groups at once;
    change both together.

    Only memberships whose stored role is within ``GroupMembership.Role`` count
    (``_access_memberships``): ``choices`` is not enforced on save, so a row
    written by an import, the shell or a migration can carry any string, and
    ``get_board_role`` already treats such a row as no role. Counting it here
    would grant the group routes and channel to a user with no board access
    through the same row (#1829, security invariants Rule 9).
    """
    if getattr(user, "can_access_all_content", False):
        return True
    ancestor_ids = []
    node = group
    depth = 0
    while node and depth < _GROUP_TRAVERSAL_MAX_DEPTH:
        ancestor_ids.append(node.pk)
        node = node.parent
        depth += 1
    return _access_memberships(user).filter(group_id__in=ancestor_ids).exists()


def _access_memberships(user):
    """``user``'s memberships that grant group access: a stored role within ``GroupMembership.Role``.

    The one membership filter behind ``user_has_group_access``,
    ``group_access_resolver`` and ``get_accessible_group_ids``, so the group
    routes, the group list and the group channel cannot disagree on a row with
    an unrecognized role. ``get_group_ids_for_board_access`` and
    ``get_board_role`` apply the same filter for board access.
    """
    return GroupMembership.objects.filter(user=user, role__in=GroupMembership.Role.values)


def group_access_resolver(user):
    """Return ``has_access(group) -> bool``, the bulk form of ``user_has_group_access``.

    Same rule (membership in the group or one of its ancestors, capped at
    ``_GROUP_TRAVERSAL_MAX_DEPTH``; ``can_access_all_content`` bypasses), but
    the user's direct membership group ids are read once, so rendering a list
    of groups costs one query in total instead of one per group. Each call
    walks the group's already-loaded ``parent`` chain; callers serializing
    many groups should ``select_related`` that chain (``GroupViewSet`` does).
    """
    if getattr(user, "can_access_all_content", False):
        return lambda group: True
    member_ids = set(_access_memberships(user).values_list("group_id", flat=True))

    def has_access(group):
        node = group
        depth = 0
        while node and depth < _GROUP_TRAVERSAL_MAX_DEPTH:
            if node.pk in member_ids:
                return True
            node = node.parent
            depth += 1
        return False

    return has_access


def group_role_resolver(user):
    """Return ``role_of(group) -> (role, source)``: the viewer's role on each group (#3029).

    ``role`` is the highest role in the group's capped parent chain, the rule
    boards inherit by (``groups.roles.highest_group_role``), or
    ``"site_admin"`` for ``can_access_all_content``, or None with no
    membership. ``source`` is the ancestor ``Group`` holding that membership
    (the nearest one, for equal roles), None when it is on the group
    itself, for ``site_admin``, or when there is none. The memberships are read
    once (one query for a whole list), like ``group_access_resolver``; each call
    walks the already-loaded ``parent`` chain, so callers serializing many
    groups should ``select_related`` it (``GroupViewSet`` does).

    Display only: it decides no access. Writes keep enforcing
    ``user_is_group_admin`` and ``user_has_group_access``.
    """
    if user is None or not getattr(user, "is_authenticated", False):
        # Absent input (#1075): no viewer holds no role, and an anonymous user
        # cannot be filtered on, so answer None without a query.
        return lambda group: (None, None)
    if _admin_bypass(user):
        return lambda group: ("site_admin", None)
    roles = dict(_access_memberships(user).values_list("group_id", "role"))

    def role_of(group):
        chain = {}
        node = group
        while roles and node is not None and len(chain) < _GROUP_TRAVERSAL_MAX_DEPTH and node.pk not in chain:
            chain[node.pk] = node
            node = node.parent
        role, source_id = highest_group_role(chain, roles)
        return role, (None if source_id in (None, group.pk) else chain[source_id])

    return role_of


def user_is_group_admin(user, group):
    """True if ``user`` holds the admin role on ``group`` or on any of its ancestors.

    The predicate behind ``groups.views._require_group_admin`` and the group
    parent validation in ``GroupSerializer.validate_parent``, so the two cannot
    drift. Same traversal shape as ``user_has_group_access``: one capped walk
    up the parent chain, then one batched membership query.
    ``can_access_all_content`` bypasses.

    ``group_admin_resolver`` is the bulk form; both are built from
    ``_admin_bypass``, ``_admin_memberships`` and ``_capped_chain_ids`` so the
    rule is written once.
    """
    if _admin_bypass(user):
        return True
    return _admin_memberships(user).filter(group_id__in=_capped_chain_ids(group)).exists()


def user_may_end_group_access(user, group, destination_id):
    """True if ``user`` may take something out of ``group`` to ``destination_id``.

    The one rule behind taking a board out of a group
    (``groups.views.require_group_admin_to_leave``), changing a subgroup's
    parent (``groups.serializers.check_parent_change``) and deleting a subgroup
    (``GroupViewSet.destroy``), so the three cannot drift (#3605).

    What moves loses the access given by each group in ``group``'s chain
    (``group`` and up) that is neither the destination nor above it. The
    admins above the highest of those decide:

    - Some groups of the chain stay above it: admin on one of them (which an
      admin role higher up also satisfies). With P > S > T, a move from T to S
      needs admin on S or P, and a move from T to another subgroup of P needs
      admin on P.
    - None stays, because it leaves the whole tree or has no destination
      (``None``: a personal board, a group made top level): the highest group
      losing it is the top-level one, which has no parent, so admin on that
      top-level group. Leaving P's tree from T needs admin on P; admin on S or
      T is not enough.
    - Nothing is lost (a board moving further down its own group): admin on
      ``group`` or an ancestor, the standing every leave needs. A group being
      moved always loses its own place, so it needs admin above it.

    A top-level ``group`` is its own top, so its admins decide alone.
    ``can_access_all_content`` always qualifies. A destination that does not
    exist keeps nothing. An absent or anonymous user is denied (#1075).

    Pass a group read inside the write transaction: the ``parent`` cached on an
    older instance can name a parent the group has since left.
    """
    if user is None or not getattr(user, "is_authenticated", False):
        return False
    if _admin_bypass(user):
        return True
    chain = _capped_chain_ids(group)
    kept = set() if destination_id is None else set(_ancestor_ids_from(destination_id, _GROUP_TRAVERSAL_MAX_DEPTH))
    # Everything above the highest group that loses it. Chains only merge going
    # up, so this is also every group of the chain that stays above it.
    lost = [level for level, pk in enumerate(chain) if pk not in kept]
    staying = chain[lost[-1] + 1:] if lost else chain
    return _admin_memberships(user).filter(group_id__in=staying or chain[-1:]).exists()


def group_admin_resolver(user):
    """Return ``is_admin(group) -> bool``, the bulk form of ``user_is_group_admin``.

    Placing a board in a group (``POST /groups/{id}/boards/``, move-group,
    import) requires ``user_is_group_admin``; ``GroupSerializer.can_place_boards``
    reports it through this resolver (#1692), so a list of groups costs one
    membership query in total instead of one per group. Each call walks the
    group's already-loaded ``parent`` chain; callers should ``select_related``
    that chain (``GroupViewSet`` does).
    """
    if _admin_bypass(user):
        return lambda group: True
    admin_ids = set(_admin_memberships(user).values_list("group_id", flat=True))

    def is_admin(group):
        return not admin_ids.isdisjoint(_capped_chain_ids(group))

    return is_admin


def _admin_bypass(user):
    return bool(getattr(user, "can_access_all_content", False))


def _admin_memberships(user):
    return GroupMembership.objects.filter(user=user, role=GroupMembership.Role.ADMIN)


def _capped_chain_ids(group):
    """PKs of ``group`` and its ancestors, capped at ``_GROUP_TRAVERSAL_MAX_DEPTH``.

    Walks the already-loaded ``parent`` chain (``select_related``). Where the
    chain stops being loaded, the remaining ancestor ids are read in one query
    instead of one lazy query per level, so a caller that serializes a single
    group without loading its chain still costs the same at any depth (#1692).
    """
    ids = []
    node = group
    parent_field = Group._meta.get_field("parent")
    while node is not None:
        ids.append(node.pk)
        if len(ids) >= _GROUP_TRAVERSAL_MAX_DEPTH or node.parent_id is None:
            break
        if not parent_field.is_cached(node):
            ids.extend(_ancestor_ids_from(node.parent_id, _GROUP_TRAVERSAL_MAX_DEPTH - len(ids)))
            break
        node = node.parent
    return ids


def _ancestor_ids_from(group_id, limit):
    """``group_id`` and up to ``limit - 1`` of its ancestors' ids, in one query."""
    if limit <= 1:
        return [group_id]
    paths = ["__".join(["parent"] * d) for d in range(1, limit)]
    row = Group.objects.filter(pk=group_id).values_list("pk", *paths).first()
    ids = []
    for value in row or (group_id,):
        if value is None:
            break
        ids.append(value)
    return ids


def get_accessible_group_ids(user):
    """
    Return all group IDs accessible to user: groups where they are a direct
    member, plus all descendant sub-groups of those groups.
    Site admins have access to all groups.

    Ancestors are listed for navigation only, so that the chain from the
    member's group up has at most _GROUP_TRAVERSAL_MAX_DEPTH groups, the same
    chain ``user_has_group_access`` walks (#2080).
    Descendants are listed up to _GROUP_TRAVERSAL_MAX_DEPTH - 1 levels below a
    membership, the reach of ``user_has_group_access``.
    Groups nested deeper than this limit will not appear in the result set.

    Membership is read through ``_access_memberships``, the filter
    ``user_has_group_access`` uses, so a row whose stored role is outside
    ``GroupMembership.Role`` lists nothing (#1829). Ownership alone is not a
    rung (it was until #1829): a group's owner always holds a direct admin
    membership (created with the group, kept by ownership transfer, guarded
    against removal and demotion, restored by migration 0022, #1786 and
    security invariants Rule 11), so for well-formed data the rung added
    nothing. Where that row is missing or carries an unrecognized role, the
    owner rung was the one path that still listed the group, its ancestors and
    subgroups, and resolved the detail routes (retrieve, delete, ownership
    transfer) for a user every member check refuses. A superuser repairs such
    a group with the Django admin ownership transfer, which offers only the
    group's other active members; a group with no other member first needs one
    added through the API by a user with ``can_access_all_content``.
    """
    # Use can_access_all_content (not is_site_admin) — the documented privilege
    # model reserves is_site_admin for /api/admin/* UI access only, while
    # can_access_all_content is the flag that grants broad content read/write.
    # Using is_site_admin here would let a site admin without can_access_all_content
    # enumerate all groups, violating the documented flag semantics.
    if getattr(user, "can_access_all_content", False):
        return set(Group.objects.values_list("id", flat=True))
    direct_ids = set(_access_memberships(user).values_list("group_id", flat=True))
    # ``all_ids`` is the result; the down-walk keeps its own ``seen`` set.
    # Seeding it from the ancestors the up-walk adds would exclude a
    # descendant that is also an ancestor-side sibling's child (a member of
    # both R and L under R > M > N > L must still reach M2 under M); and an
    # ancestor must never seed the down-walk, or its other children would
    # become visible (#2080).
    all_ids = set(direct_ids)
    # Walk UP: include ancestor groups so the user can navigate to their
    # subgroup through the sidebar tree.  Ancestors are read-only — the user
    # won't have write permissions on them unless they have an explicit
    # membership there.
    # One query whatever the depth: a fixed-width ``parent__parent...`` join
    # reads up to _GROUP_TRAVERSAL_MAX_DEPTH - 1 ancestors of every direct
    # group, so the chain (group plus ancestors) is capped at
    # _GROUP_TRAVERSAL_MAX_DEPTH groups, as in ``_capped_chain_ids``.
    # The old per-level loop stopped at the immediate parent (#2080); a fixed
    # join width also makes a parent cycle harmless, since it cannot loop.
    paths = ["__".join(["parent"] * d) for d in range(1, _GROUP_TRAVERSAL_MAX_DEPTH)]
    for row in Group.objects.filter(id__in=direct_ids, parent__isnull=False).values_list(*paths):
        for ancestor_id in row:
            if ancestor_id is None:
                break
            all_ids.add(ancestor_id)
    # Walk DOWN: include descendant sub-groups.
    seen = set(direct_ids)
    frontier = set(direct_ids)
    # One level fewer than the cap: the access chain (group plus ancestors) is
    # at most _GROUP_TRAVERSAL_MAX_DEPTH groups, so a member reaches
    # descendants at most MAX_DEPTH - 1 levels down, as in
    # ``get_group_ids_for_board_access``.
    for depth in range(_GROUP_TRAVERSAL_MAX_DEPTH - 1):
        if not frontier:
            break
        children = set(
            Group.objects.filter(parent__in=frontier)
            .exclude(id__in=seen)
            .values_list("id", flat=True)
        )
        seen |= children
        all_ids |= children
        frontier = children
    else:
        # The loop used every step without the frontier emptying. The frontier
        # being non-empty only means the last level was reached; warn only when
        # a group really exists below it and was left out.
        if frontier and Group.objects.filter(parent__in=frontier).exists():
            logger.warning(
                "Group descendant traversal capped at depth %d for user %s. "
                "Groups nested deeper than this limit are not included in the accessible set.",
                _GROUP_TRAVERSAL_MAX_DEPTH - 1,
                getattr(user, "pk", user),
            )
    return all_ids


def get_group_ids_for_board_access(user):
    """Return group IDs whose boards `user` may access via group inheritance:
    groups the user is a member of plus their descendant sub-groups only.
    Site admins have access to every group's boards.

    Group-derived board access is read from GroupMembership rows, the same
    source as `get_board_role()` and `user_has_group_access()`. A membership
    whose stored role is outside ``GroupMembership.Role`` is skipped, as
    `get_board_role()` skips it.

    Deliberately NOT `get_accessible_group_ids()`: that function also walks
    UP to ancestor groups so a user can navigate to their subgroup through the
    sidebar tree, and its own docstring says those ancestors are "read-only"
    for exactly that reason — membership in group S does not grant a role on
    S's ancestor A's boards, only on S's and S's descendants' boards. That
    matches `get_board_role()` (backend/boards/permissions.py), which walks
    UP from a board's own group through its ancestors looking for a
    membership — i.e. membership in an ancestor grants access to a
    descendant board, never the reverse. Using the ancestor-inclusive
    function here would let a user whose only membership is in a low-level
    subgroup read every board (and, via CardQueryViewSet, every card) in
    every ancestor group above it — a real IDOR, not just an extra list
    entry, since `get_board_role()` would deny that same user a role on the
    same board (#1112 rbac-check finding).

    Reach matches `get_board_role()` exactly: its ancestor walk evaluates at
    most _GROUP_TRAVERSAL_MAX_DEPTH groups counting the board's own group, so
    a membership reaches a board at most _GROUP_TRAVERSAL_MAX_DEPTH - 1 levels
    below the member's group. The descendant walk below therefore takes
    _GROUP_TRAVERSAL_MAX_DEPTH - 1 steps; one more would list boards on which
    `get_board_role()` resolves no role.
    """
    if getattr(user, "can_access_all_content", False):
        return set(Group.objects.values_list("id", flat=True))
    direct_ids = set(_access_memberships(user).values_list("group_id", flat=True))
    all_ids = set(direct_ids)
    frontier = set(direct_ids)
    for depth in range(_GROUP_TRAVERSAL_MAX_DEPTH - 1):
        if not frontier:
            break
        children = set(
            Group.objects.filter(parent__in=frontier)
            .exclude(id__in=all_ids)
            .values_list("id", flat=True)
        )
        all_ids |= children
        frontier = children
    else:
        if frontier and Group.objects.filter(parent__in=frontier).exists():
            logger.warning(
                "Group descendant traversal capped at depth %d for user %s "
                "(board-access scoping). Groups nested deeper than this limit "
                "are not included.",
                _GROUP_TRAVERSAL_MAX_DEPTH - 1,
                getattr(user, "pk", user),
            )
    return all_ids


class HealthStatus(models.TextChoices):
    """Board and group health status values (#1133); see ``groups.health``.

    Public API contract since 1.3: never rename or remove a value. Declared
    here rather than in ``groups.health`` so ``Board`` and ``Group`` can name
    them as ``choices`` (which also gives the Django admin a select) without
    an import cycle. ``choices`` is not a database constraint; the API
    serializers enforce the set.
    """

    ON_TRACK = "on_track", "On track"
    AT_RISK = "at_risk", "At risk"
    OFF_TRACK = "off_track", "Off track"


#: Longest note a health status change may carry (#2242). Enforced by the
#: serializers (the boundary); the column is sized to match.
HEALTH_NOTE_MAX_LENGTH = 280


HEALTH_REASON_MAX_LENGTH = 200


class HealthChangeKind(models.TextChoices):
    """Who made a health status change (#2245). Public API values: never rename."""

    MANUAL = "manual"
    COMPUTED = "computed"


class HealthStatusChangeBase(models.Model):
    """One set of a board's or group's health status (#2242); abstract.

    Concrete tables (``groups.GroupHealthChange``, ``boards.BoardHealthChange``)
    add the entity FK. Written only by ``groups.health_history``, under the
    entity's row lock, in the same transaction as the entity's denormalized
    last-change columns. A row with ``from_status == to_status`` is a
    reconfirm (the explicit "Confirm status" action); there is no separate
    flag. ``changed_by`` is null for a removed account or a system change
    (#2245). Never imported or exported: attribution must not be forgeable
    (docs/development/security-invariants.md, Rule 5).
    """

    from_status = models.CharField(max_length=16, null=True, blank=True, choices=HealthStatus.choices)
    to_status = models.CharField(max_length=16, null=True, blank=True, choices=HealthStatus.choices)
    changed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+",
    )
    changed_at = models.DateTimeField(db_default=Now())
    note = models.CharField(max_length=HEALTH_NOTE_MAX_LENGTH, null=True, blank=True)
    # #2245: "manual" for a person's set or reconfirm, "computed" for a change
    # of the auto health status (written by boards.services.health_compute,
    # changed_by null). db_default so an older pod's INSERT that omits the
    # column stores "manual", which is what every row before #2245 was.
    kind = models.CharField(
        max_length=16, choices=HealthChangeKind.choices,
        default=HealthChangeKind.MANUAL, db_default=HealthChangeKind.MANUAL,
    )
    # Why a computed change happened, e.g. "Auto: 2 lanes off track (Acme,
    # Beta)". Null on manual rows (their free text is ``note``).
    reason = models.CharField(max_length=HEALTH_REASON_MAX_LENGTH, null=True, blank=True)

    class Meta:
        abstract = True


class Group(models.Model):
    """A workspace that groups boards and members; supports nested subgroups up to 6 levels deep.

    Creating a subgroup or moving a group under a new parent is refused when
    the resulting tree would exceed ``_GROUP_TRAVERSAL_MAX_DEPTH`` levels;
    trees created deeper before #1690 are left as they are.
    """

    class DefaultMemberRole(models.TextChoices):
        ADMIN = "admin"
        MEMBER = "member"
        COLLABORATOR = "collaborator"
        VIEWER = "viewer"

    name = models.CharField(max_length=255)
    description = models.TextField(blank=True, default="")
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="owned_groups"
    )
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.CASCADE, related_name="subgroups"
    )
    default_board_member_role = models.CharField(
        max_length=20,
        choices=DefaultMemberRole.choices,
        default=DefaultMemberRole.MEMBER,
    )
    allowed_priorities = models.JSONField(
        default=list,
    )
    # Health status (#1133): null = inherit from the nearest ancestor group
    # that sets one. The effective value is resolved on read (groups.health),
    # never stored, so the cascade is live and an override is sticky. Values
    # are limited to HealthStatus by the serializer; no index and no database
    # constraint (nothing filters on it).
    health_status = models.CharField(
        max_length=16, null=True, blank=True, default=None, choices=HealthStatus.choices,
    )
    # Last change of health_status (#2242), denormalized from the history so
    # list endpoints read it with a join, not a query per row. Written only by
    # groups.health_history in the same transaction as the history row; null
    # when the status was never set through it (set before #2242, or never).
    # db_index=False: the FK index is built concurrently (groups/0026).
    health_status_changed_at = models.DateTimeField(null=True, blank=True)
    health_status_changed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+", db_index=False,
    )
    health_status_note = models.CharField(max_length=HEALTH_NOTE_MAX_LENGTH, null=True, blank=True)
    # "Review status every N days" (#2244): null = off (the default). Past
    # health_status_changed_at + N days the status is shown as not reviewed;
    # a reconfirm (POST .../health-status/ with the same value) resets the
    # clock. Range 1..365 is enforced by the serializer. No index: nothing
    # filters on it.
    health_review_days = models.PositiveSmallIntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "groups"
        indexes = [
            # #2242: the FK index, built concurrently (groups/0026). Partial:
            # serves the user-delete SET NULL, and most rows have no value.
            models.Index(
                fields=["health_status_changed_by"],
                name="group_health_changed_by_idx",
                condition=models.Q(health_status_changed_by__isnull=False),
            ),
        ]

    def __str__(self):
        return self.name

    def get_allowed_priorities(self):
        """Return allowed_priorities, falling back to all priorities if empty."""
        if self.allowed_priorities:
            return self.allowed_priorities
        return ["low", "medium", "high", "urgent"]

    def ancestors(self, max_depth=_GROUP_TRAVERSAL_MAX_DEPTH):
        """Return list of ancestor groups from immediate parent up to root.

        The traversal is capped at *max_depth* levels (default:
        _GROUP_TRAVERSAL_MAX_DEPTH) to guard against runaway queries on
        unexpectedly deep or cyclic trees.  A warning is emitted if the cap
        is hit so operators can detect the truncation.
        """
        chain = []
        node = self.parent
        depth = 0
        while node and depth < max_depth:
            chain.append(node)
            node = node.parent
            depth += 1
        if node is not None:
            # Loop exited because of the depth cap, not because we reached the
            # root.  Remaining ancestors were silently omitted.
            logger.warning(
                "Group ancestor traversal capped at depth %d for group %s (id=%s). "
                "Ancestors at deeper levels were not returned.",
                max_depth,
                self.name,
                self.pk,
            )
        return chain


class GroupLabel(models.Model):
    """Shared label library for a group — copied to new boards on creation."""
    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="labels")
    name = models.CharField(max_length=50)
    color = models.CharField(max_length=7, default="#EAB308")

    class Meta:
        db_table = "group_labels"
        unique_together = ["group", "name"]

    def __str__(self):
        return f"{self.group.name} / {self.name}"


class GroupMembership(models.Model):
    """Junction table recording a user's role in a group (admin/member/collaborator/viewer)."""

    class Role(models.TextChoices):
        ADMIN = "admin"
        MEMBER = "member"
        COLLABORATOR = "collaborator"
        VIEWER = "viewer"

    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="memberships")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="group_memberships"
    )
    role = models.CharField(max_length=16, choices=Role.choices, default=Role.MEMBER)
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "group_memberships"
        unique_together = ["group", "user"]
        indexes = [
            # member_preview (#2557): the per-group ROW_NUMBER() over
            # (joined_at, id) reads each group's rows in index order instead of
            # sorting every direct membership of the group.
            models.Index(fields=["group", "joined_at", "id"], name="group_member_joined_idx"),
        ]


class GroupInviteLink(models.Model):
    """A shareable invite link that grants the recipient a specified role in a group on use."""

    GROUP_INVITE_PREFIX = "vbng_"

    class Delivery(models.TextChoices):
        LINK = "link"
        EMAIL = "email"

    class Role(models.TextChoices):
        ADMIN = "admin"
        MEMBER = "member"
        COLLABORATOR = "collaborator"
        VIEWER = "viewer"

    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="invite_links")
    token_hash = models.CharField(max_length=64, unique=True, db_index=True, null=True)
    prefix = models.CharField(max_length=8, blank=True, default="")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True
    )
    created_at = models.DateTimeField(auto_now_add=True)
    is_active = models.BooleanField(default=True)
    name = models.CharField(max_length=100, blank=True, default="")
    role = models.CharField(
        max_length=16, choices=Role.choices, default=Role.MEMBER
    )
    expires_at = models.DateTimeField(null=True, blank=True)
    # Single-use mode: if True, the link is consumed atomically on first join
    # and cannot be reused. Matches the behaviour of the site-level InviteLink.
    single_use = models.BooleanField(default=False)
    used_at = models.DateTimeField(null=True, blank=True)
    # How the link reached its recipient (#731). "link" links are copied and
    # shared by an admin and count against the 5-active cap; "email" links are
    # minted by the send-invite endpoint, delivered straight to one address, and
    # have their own cap. The plaintext recipient address is never stored; see
    # recipient_hash below.
    delivery = models.CharField(
        max_length=8, choices=Delivery.choices, default=Delivery.LINK,
        # db_default keeps the column default in the database after AddField
        # (Django drops a plain default), so a pre-#731 pod still running
        # during a rolling deploy can INSERT without hitting NOT NULL.
        db_default=Delivery.LINK,
    )
    # Keyed hash of the address an emailed invite was sent to (#1678; see
    # visiban/invite_recipient.py). Redemption compares it with the redeeming
    # account's addresses. NULL for shareable links and for emailed invites
    # minted before #1678, which redeem as they always have. Never serialized.
    recipient_hash = models.CharField(max_length=64, null=True, blank=True, editable=False)
    # The account this emailed invite is waiting on (#1704); see
    # ``BoardInviteLink.reserved_for``. The grant happens in
    # ``groups.invite_registration.redeem_reserved_group_invites``. Never
    # serialized.
    reserved_for = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+", db_index=False, editable=False,
    )

    class Meta:
        db_table = "group_invite_links"
        indexes = [
            # Serves the confirmation lookup and the SET_NULL update on account
            # delete. Partial: only invites awaiting a confirmation have a value.
            models.Index(
                fields=["reserved_for"],
                name="group_invite_reserved_for_idx",
                condition=Q(reserved_for__isnull=False),
            ),
        ]
        constraints = [
            # Enforce the invariant that used_at may only be non-null when
            # single_use=True. The application code already respects this,
            # but the constraint prevents a future migration or management
            # command from accidentally stamping used_at on a multi-use link,
            # which would silently report that link as "used" and block joins.
            CheckConstraint(
                check=Q(single_use=True) | Q(used_at__isnull=True),
                name="group_invite_link_used_at_requires_single_use",
            ),
        ]

    @property
    def is_expired(self):
        return self.expires_at is not None and self.expires_at < timezone.now()

    @classmethod
    def redeemable_roles(cls):
        """Roles a link may hold and still redeem: the membership roles but admin.

        The queryset twin of ``role_refusal``: the invite caps count only
        links whose role is in this set, so a link that reports ``revoked``
        for its role also frees its cap slot (#2006, #2015).
        """
        return [r for r in GroupMembership.Role.values if r != cls.Role.ADMIN]

    @property
    def role_refusal(self):
        """Why this link's stored role can never redeem: ``admin``, ``invalid_role`` or None.

        The one definition of a redeemable role, shared by the join preview,
        join, registration and ``status`` (#2015, Rule 9). No invite grants
        admin (#2006), and ``choices`` is not enforced on save, so a row
        written outside the API may hold a role that is not a membership role.
        """
        if self.role == self.Role.ADMIN:
            return "admin"
        if self.role not in GroupMembership.Role.values:
            return "invalid_role"
        return None

    @property
    def role_redeemable(self):
        """Whether the stored role may be granted by redeeming this link."""
        return self.role_refusal is None

    @property
    def status(self):
        """Return canonical link status: pending / used / expired / revoked.

        GroupInviteLink uses is_active=False for revocation (no revoked_at
        timestamp), unlike the site InviteLink model which has revoked_at.
        Precedence: revoked > used > expired > pending.

        An unused admin-role link reports ``revoked`` (#2006): no invite
        grants admin any more, so one minted before the cap can never redeem
        and must not look pending; so does one holding a role outside the
        enum (#2015). A used one keeps ``used``: it did join
        someone, and the audit trail should say so.
        """
        if not self.is_active:
            return "revoked"
        if not self.role_redeemable and not self.used_at:
            return "revoked"
        if self.used_at:
            return "used"
        if self.is_expired:
            return "expired"
        return "pending"

    @classmethod
    def _hash_token(cls, raw_token):
        """Return the SHA-256 hex digest of a raw token string."""
        return hashlib.sha256(raw_token.encode()).hexdigest()

    @classmethod
    def generate(
        cls, group, created_by, name="", role=None, expires_at=None, single_use=False,
        delivery=None, recipient_email=None,
    ):
        """Create a new invite link with a hashed token. Returns (instance, raw_token).

        ``recipient_email`` (the send-invite endpoint's address) binds the
        invite to that address (#1678); only its keyed hash is stored.
        """
        from visiban.invite_recipient import hash_recipient

        delivery = delivery or cls.Delivery.LINK
        recipient_hash = hash_recipient(recipient_email)
        # An emailed invite is always bound to its address (#1678): minting one
        # without an address would silently create an invite anyone can use.
        if delivery == cls.Delivery.EMAIL and recipient_hash is None:
            raise ValueError("An emailed group invite needs a recipient_email.")
        # A shareable link never grants admin (#1727): it is a bearer
        # credential, and a group admin is board admin across the subtree.
        # The create serializer refuses it first; this keeps any other caller
        # (a management command, a future endpoint) from minting one. Rows
        # minted before #1727 are revoked by migration 0023 (#1940), and the
        # join view refuses a shareable admin link even if one is reactivated.
        # An emailed invite is capped the same way (#2006): a forwarded or
        # misdirected email must not mint a group admin.
        if role == cls.Role.ADMIN:
            raise ValueError("A group invite cannot grant admin.")
        # Rule 9 (#2015): refuse a role outside the enum at the writer, as
        # BoardInviteLink.generate does.
        if role is not None and role not in GroupMembership.Role.values:
            raise ValueError(f"A group invite cannot grant the role {role!r}.")
        raw = cls.GROUP_INVITE_PREFIX + secrets.token_hex(20)
        instance = cls.objects.create(
            group=group,
            created_by=created_by,
            token_hash=cls._hash_token(raw),
            prefix=raw[:8],
            name=name,
            role=role or cls.Role.MEMBER,
            expires_at=expires_at,
            is_active=True,
            single_use=single_use,
            delivery=delivery,
            recipient_hash=recipient_hash,
        )
        return instance, raw

    @classmethod
    def lookup_by_token(cls, raw_token):
        """Look up an active invite link by its raw token. Returns instance or None.

        Joins ``created_by`` and ``group``: the public join preview reads the
        group name and, for ``can_register`` (#1481), the sender, so loading
        them here saves a query each. Read-only — callers that need a row lock
        do their own ``select_for_update`` lookup.
        """
        try:
            return cls.objects.select_related(
                "created_by", GROUP_PARENT_CHAIN,
            ).get(
                token_hash=cls._hash_token(raw_token), is_active=True,
            )
        except cls.DoesNotExist:
            return None


class GroupFavorite(models.Model):
    """Records that a user has starred a group; unique per user-group pair."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="group_favorites"
    )
    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="favorites")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "group_favorites"
        unique_together = ["user", "group"]


@receiver(pre_delete, sender=settings.AUTH_USER_MODEL, dispatch_uid="groups_revoke_deleted_creator_links")
def revoke_invite_links_of_deleted_creator(sender, instance, **kwargs):
    """Deactivate a user's unused group invite links before the user row goes (#1513).

    ``GroupInviteLink.created_by`` is SET_NULL, so without this the links of a
    deleted creator stay ``is_active`` with no creator: they admit nobody
    (preview/join refuse a creatorless link) but sit in the admin list as
    active and hold per-group cap slots forever. A pre_delete receiver, not a
    call in one delete view, so every deletion path (admin API, shell,
    cascade, ``QuerySet.delete()``) is covered. Consumed single-use links keep
    their history (``used_at`` is set; #1445).
    """
    links = list(
        GroupInviteLink.objects.filter(
            created_by=instance, is_active=True, used_at__isnull=True,
        ).values_list("pk", "group_id")
    )
    if not links:
        return
    GroupInviteLink.objects.filter(pk__in=[pk for pk, _ in links]).update(is_active=False)

    def _announce():
        from . import broadcast as _group_broadcast
        for link_id, group_id in links:
            _group_broadcast.broadcast_group_event(
                group_id, _group_broadcast.EVT_INVITE_LINK_REVOKED, {"id": link_id},
            )

    transaction.on_commit(_announce)


class GroupHealthChange(HealthStatusChangeBase):
    """A group's health status change (#2242); see :class:`HealthStatusChangeBase`."""

    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="health_changes")

    class Meta:
        db_table = "group_health_changes"
        indexes = [
            models.Index(fields=["group", "-changed_at", "-id"], name="group_health_change_idx"),
        ]


class GroupHistoryEvent(models.TextChoices):
    """The closed event set of a group's History tab (#3032).

    Pinned by ``groups/tests/test_group_history_event_enum_pinned_3032.py``.
    Anything broader (arbitrary diffs, retention, export) is the Enterprise
    compliance log, not this table.
    """

    MOVED = "group.moved", "Group moved"
    ROLE_CHANGED = "group.role_changed", "Role changed"


class GroupHistoryEntry(models.Model):
    """One immutable History row: a move of the group or a member's role change (#3032).

    Written only by ``groups.moves.reparent_group`` and
    ``groups.services.set_member_role``, in the same transaction as the change.
    Rows are deleted with the group and are never imported or exported.

    ``from_parent_id`` and ``to_parent_id`` are plain integers, not foreign
    keys: null means top level, and an id that no longer resolves means a group
    that was since deleted. A SET_NULL foreign key would make a deleted parent
    look like top level. No group name is stored; the read path resolves names
    against what the viewer may see, so a stored name cannot leak.

    The access and card counts stay null until the move confirmation supplies
    the access diff.
    """

    class CardAssignment(models.TextChoices):
        KEEP_FLAG = "keep_flag", "Keep and flag"
        UNASSIGN = "unassign", "Unassign now"

    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="history_entries")
    event = models.CharField(max_length=32, choices=GroupHistoryEvent.choices)
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+",
    )
    source = models.CharField(max_length=16)
    created_at = models.DateTimeField(db_default=Now())
    from_parent_id = models.IntegerField(null=True, blank=True)
    to_parent_id = models.IntegerField(null=True, blank=True)
    subject_user = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+",
    )
    from_role = models.CharField(max_length=20, null=True, blank=True)
    to_role = models.CharField(max_length=20, null=True, blank=True)
    groups_moved = models.PositiveIntegerField(null=True, blank=True)
    boards_moved = models.PositiveIntegerField(null=True, blank=True)
    access_lost = models.PositiveIntegerField(null=True, blank=True)
    access_gained = models.PositiveIntegerField(null=True, blank=True)
    access_changed = models.PositiveIntegerField(null=True, blank=True)
    cards_affected = models.PositiveIntegerField(null=True, blank=True)
    card_assignment = models.CharField(max_length=16, null=True, blank=True, choices=CardAssignment.choices)
    undoes = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.SET_NULL, related_name="undone_by",
    )
    undone_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "group_history"
        indexes = [
            models.Index(fields=["group", "-created_at", "-id"], name="group_history_group_idx"),
            models.Index(fields=["from_parent_id"], name="group_history_from_parent_idx"),
            models.Index(fields=["to_parent_id"], name="group_history_to_parent_idx"),
        ]
        constraints = [
            # A move is undone at most once (consume-once, security invariants Rule 4).
            models.UniqueConstraint(
                fields=["undoes"], condition=Q(undoes__isnull=False), name="group_history_undoes_once",
            ),
        ]


class GroupMoveUnassignment(models.Model):
    """A card a move unassigned ("Unassign now"), kept so undo can restore it (#3032).

    Internal: never serialized, never exported. Rows are written by
    ``groups.moves._unassign_cards`` when a move confirmation chooses
    "Unassign now" (#3031); undo reads them to restore the cards.

    ``card_id`` is a plain integer, not a foreign key, on purpose: a CASCADE FK
    to Card makes Django's delete collector issue one more DELETE on every card
    delete, a hot path with a fixed query budget, for rows that only undo ever
    reads. Undo already re-reads each card under its row lock and skips one that
    is gone or archived, so a row naming a deleted card is inert, and the rows
    go with the group (``entry`` cascades). Nothing reads by card, so the column
    carries no index of its own.
    """

    entry = models.ForeignKey(GroupHistoryEntry, on_delete=models.CASCADE, related_name="unassignments")
    card_id = models.BigIntegerField()
    previous_assignee = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")

    class Meta:
        db_table = "group_move_unassignments"
