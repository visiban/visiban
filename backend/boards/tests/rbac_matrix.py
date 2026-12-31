"""Shared machinery for the generated role x endpoint matrix (#1573).

``test_rbac_matrix_1573.py`` owns the expected-outcome table; this module owns
the parts that must not drift from it:

* ``enumerate_write_routes()`` reads every POST/PUT/PATCH/DELETE operation from
  the generated OpenAPI schema, so a new route appears here without anyone
  editing a list;
* ``PRINCIPALS`` and ``POLICIES`` name the seven principals and which of them a
  policy admits;
* ``MatrixWorld`` builds one board with a fixture object for each path
  parameter the matrix can resolve.
"""

import re

from django.db import transaction

from accounts.models import User
from boards.models import (
    Board,
    BoardInviteLink,
    BoardMembership,
    Card,
    CardAttachment,
    CardChecklist,
    CardComment,
    CardParentLink,
    CardReference,
    CardRelation,
    Column,
    ComputedValueDefinition,
    CustomFieldDefinition,
    CustomFieldSet,
    Label,
    SavedFilter,
    Swimlane,
    SwimlaneCustomFieldDefinition,
)
from groups.models import Group, GroupHistoryEntry, GroupHistoryEvent, GroupInviteLink, GroupLabel, GroupMembership
from webhooks.models import WebhookSubscription, generate_secret

WRITE_METHODS = ("POST", "PUT", "PATCH", "DELETE")

NON_MEMBER = "non_member"
VIEWER = "viewer"
COLLABORATOR = "collaborator"
MEMBER = "member"
BOARD_ADMIN = "board_admin"
SITE_ADMIN = "site_admin"
ALL_CONTENT = "all_content"

PRINCIPALS = (NON_MEMBER, VIEWER, COLLABORATOR, MEMBER, BOARD_ADMIN, SITE_ADMIN, ALL_CONTENT)

# A principal with the instance-wide content flag acts as SITE_ADMIN on every
# board (boards.permissions.get_board_role), so each policy lists them together.
_CONTENT = (SITE_ADMIN, ALL_CONTENT)

# Which principals a policy admits. "Admits" means the permission layer lets the
# request through to validation; the request body is empty, so an admitted
# principal usually sees a 400 or 404 from the handler, never a 403.
POLICIES = {
    "admin": frozenset((BOARD_ADMIN, *_CONTENT)),
    "mutate": frozenset((MEMBER, BOARD_ADMIN, *_CONTENT)),
    "annotate": frozenset((COLLABORATOR, MEMBER, BOARD_ADMIN, *_CONTENT)),
    "any_member": frozenset((VIEWER, COLLABORATOR, MEMBER, BOARD_ADMIN, *_CONTENT)),
    "authenticated": frozenset(PRINCIPALS),
    # Only the instance-wide content flag: the object's owner is not one of the
    # seven principals (board delete, group delete).
    "content_admin": frozenset(_CONTENT),
    # Only the owner, whom no principal is; not even all-content access
    # (group ownership transfer, docs/api/group-members.md).
    "owner_only": frozenset(),
}

SKIP_PREFIX = "skip:"

GROUP_PREFIX = "/api/v1/groups/"
SCOPED_PREFIXES = ("/api/v1/boards/", GROUP_PREFIX)

_BOARD_JOIN_TOKEN = "mx-board-join-token"
_GROUP_JOIN_TOKEN = "mx-group-join-token"

_PARAM = re.compile(r"\{(\w+)\}")


def enumerate_write_routes():
    """Return sorted ``(METHOD, path_template)`` pairs for every write operation.

    Scoped to board- and group-scoped routes: anything under
    ``/api/v1/boards/`` or ``/api/v1/groups/``.
    """
    from drf_spectacular.generators import SchemaGenerator

    schema = SchemaGenerator().get_schema(request=None, public=True)
    routes = set()
    for path, item in schema["paths"].items():
        if not path.startswith(SCOPED_PREFIXES):
            continue
        for method in item:
            if method.upper() in WRITE_METHODS:
                routes.add((method.upper(), path))
    return sorted(routes)


def route_params(path):
    """Return ``[(param_name, preceding_segment)]`` for each ``{param}`` in *path*."""
    segments = path.strip("/").split("/")
    found = []
    for index, segment in enumerate(segments):
        match = _PARAM.fullmatch(segment)
        if match:
            found.append((match.group(1), segments[index - 1] if index else ""))
    return found


class MatrixWorld:
    """One board and one group, seven principals, and a row per path param.

    The board is deliberately not in the group, so a group role never changes
    a board outcome (or the reverse).
    """

    # The segment before a path parameter names the resource it addresses.
    RESOURCE_BY_SEGMENT = {
        "boards": "board",
        "cards": "card",
        "columns": "column",
        "swimlanes": "swimlane",
        "labels": "label",
        "field-sets": "field_set",
        "comments": "comment",
        "checklist": "checklist_item",
        "saved-filters": "saved_filter",
        "invite-links": "invite_link",
        "members": "member_user",
        "dimension-plans": "dimension_field",
        "join": "board_join_token",
        "attachments": "attachment",
        "references": "reference",
        "relations": "relation",
        "children": "child_card",
        "custom-fields": "custom_field",
        "computed-values": "computed_value",
        "swimlane-custom-fields": "swimlane_field",
        "webhooks": "webhook",
    }
    # Group routes reuse segment names (``members``, ``labels``, ``join``).
    GROUP_RESOURCE_BY_SEGMENT = {
        "groups": "group",
        "members": "group_member_user",
        "labels": "group_label",
        "invite-links": "group_invite_link",
        "join": "group_join_token",
        "history": "group_history_entry",
    }

    def __init__(self, prefix="mx", principals=True):
        """Build the world. A second one (another *prefix*, no principals)
        supplies the ids that belong to some other board and group."""
        self.prefix = prefix
        self.owner = User.objects.create_user(username=f"{prefix}-owner", password="pass")
        self.board = Board.objects.create(name=f"Matrix board {prefix}", owner=self.owner)
        BoardMembership.objects.create(
            board=self.board, user=self.owner, role=BoardMembership.Role.ADMIN
        )
        self.column = Column.objects.create(
            board=self.board, name="Todo", position=0, allow_card_creation=True
        )
        self.column2 = Column.objects.create(board=self.board, name="Done", position=1)
        self.swimlane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.label = Label.objects.create(board=self.board, name="bug", color="#112233")
        self.field_set = CustomFieldSet.objects.create(board=self.board, name="Set", position=0)
        self.dimension_field = CustomFieldDefinition.objects.create(
            board=self.board, name="Track", field_type="text", position=0, is_dimension=True,
        )
        self.card = Card.objects.create(
            board=self.board, column=self.column, swimlane=self.swimlane,
            title="Fixture card", created_by=self.owner, position=0,
        )
        self.comment = CardComment.objects.create(card=self.card, author=self.owner, body="hi")
        self.checklist_item = CardChecklist.objects.create(
            card=self.card, text="item", position=0, created_by=self.owner
        )
        self.saved_filter = SavedFilter.objects.create(
            board=self.board, user=self.owner, name="mine", state_json={},
        )
        self.invite_link = BoardInviteLink.objects.create(
            board=self.board, role=BoardMembership.Role.VIEWER, created_by=self.owner,
            token_hash=BoardInviteLink._hash_token(f"{self.prefix}-{_BOARD_JOIN_TOKEN}"), prefix="aaaaaaaa",
        )
        self._make_card_children()
        self._make_field_rows()
        self._make_group()
        self.users = {}
        for name in PRINCIPALS if principals else ():
            self.users[name] = self._make_principal(name)

    def _make_card_children(self):
        """Attachment, relation and child link hanging off the fixture card."""
        self.related_card, self.child_card = (
            Card.objects.create(
                board=self.board, column=self.column, swimlane=self.swimlane,
                title=title, created_by=self.owner, position=position,
            )
            for position, title in ((1, "Related card"), (2, "Child card"))
        )
        self.attachment = CardAttachment.objects.create(
            card=self.card, file="attachments/mx.txt", filename="mx.txt", size=1,
            uploaded_by=self.owner,
        )
        self.reference = CardReference.objects.create(
            card=self.card, url="https://example.com/mx", title="mx", created_by=self.owner,
        )
        self.relation = CardRelation.objects.create(
            from_card=self.card, to_card=self.related_card,
            relation_type=CardRelation.Type.choices[0][0], created_by=self.owner,
        )
        CardParentLink.objects.create(
            parent=self.card, child=self.child_card, created_by=self.owner
        )

    def _make_field_rows(self):
        self.custom_field = CustomFieldDefinition.objects.create(
            board=self.board, name="Plain", field_type="text", position=1,
        )
        self.swimlane_field = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Lane field", field_type="text", position=0,
        )
        self.computed_value = ComputedValueDefinition.objects.create(
            board=self.board, label="Total", aggregate="count", position=0,
        )
        self.webhook = WebhookSubscription(
            board=self.board, name="hook", event_types=["card.created"],
            created_by=self.owner, configured_by=self.owner,
        )
        self.webhook.set_url("https://example.com/hook", "example.com")
        self.webhook.set_secret(generate_secret())
        self.webhook.save()

    def _make_group(self):
        self.group = Group.objects.create(name=f"Matrix group {self.prefix}", owner=self.owner)
        GroupMembership.objects.create(
            group=self.group, user=self.owner, role=GroupMembership.Role.ADMIN
        )
        # The target of the member routes: a plain member who is no principal.
        self.group_target = User.objects.create_user(username=f"{self.prefix}-target", password="pass")
        GroupMembership.objects.create(
            group=self.group, user=self.group_target, role=GroupMembership.Role.MEMBER
        )
        self.group_label = GroupLabel.objects.create(
            group=self.group, name="shared", color="#445566"
        )
        self.group_invite_link = GroupInviteLink.objects.create(
            group=self.group, role=GroupInviteLink.Role.VIEWER, created_by=self.owner,
            token_hash=GroupInviteLink._hash_token(f"{self.prefix}-{_GROUP_JOIN_TOKEN}"), prefix="bbbbbbbb",
        )
        # The undo route's entry: a move of this group from top level to top
        # level. Undo is the move's actor's alone, so assign_ownership makes
        # each principal the actor and the matrix measures the admin gate.
        self.group_history_entry = GroupHistoryEntry.objects.create(
            group=self.group, event=GroupHistoryEvent.MOVED, source="api", actor=self.owner,
        )

    def _make_principal(self, name):
        flags = {
            SITE_ADMIN: {"is_site_admin": True, "can_access_all_content": True},
            ALL_CONTENT: {"can_access_all_content": True},
        }.get(name, {})
        user = User.objects.create_user(username=f"mx-{name}", password="pass", **flags)
        if name in (VIEWER, COLLABORATOR, MEMBER, BOARD_ADMIN):
            # BOARD_ADMIN is the group admin on group routes.
            role = {
                VIEWER: "viewer",
                COLLABORATOR: "collaborator",
                MEMBER: "member",
                BOARD_ADMIN: "admin",
            }[name]
            BoardMembership.objects.create(board=self.board, user=user, role=role)
            GroupMembership.objects.create(group=self.group, user=user, role=role)
        return user

    def fixture_for(self, resource):
        return {
            "board": self.board.pk,
            "card": self.card.pk,
            "column": self.column.pk,
            "swimlane": self.swimlane.pk,
            "label": self.label.pk,
            "field_set": self.field_set.pk,
            "comment": self.comment.pk,
            "checklist_item": self.checklist_item.pk,
            "saved_filter": self.saved_filter.pk,
            "invite_link": self.invite_link.pk,
            "member_user": self.owner.pk,
            "dimension_field": self.dimension_field.pk,
            "board_join_token": f"{self.prefix}-{_BOARD_JOIN_TOKEN}",
            "attachment": self.attachment.pk,
            "reference": self.reference.pk,
            "relation": self.relation.pk,
            "child_card": self.child_card.pk,
            "related_card": self.related_card.pk,
            "custom_field": self.custom_field.pk,
            "computed_value": self.computed_value.pk,
            "swimlane_field": self.swimlane_field.pk,
            "webhook": self.webhook.pk,
            "group": self.group.pk,
            "group_member_user": self.group_target.pk,
            "group_label": self.group_label.pk,
            "group_invite_link": self.group_invite_link.pk,
            "group_join_token": f"{self.prefix}-{_GROUP_JOIN_TOKEN}",
            "group_history_entry": self.group_history_entry.pk,
        }.get(resource)

    def _resources(self, path):
        if path.startswith(GROUP_PREFIX):
            return self.GROUP_RESOURCE_BY_SEGMENT
        return self.RESOURCE_BY_SEGMENT

    def child_params(self, path):
        """Names of *path*'s ids that must belong to the board or group in the URL.

        Every parameter except the container itself and the join tokens.
        """
        resources = self._resources(path)
        return [
            name for name, segment in route_params(path)
            if name != "board_pk" and resources.get(segment) not in (
                "board", "group", "board_join_token", "group_join_token",
            )
        ]

    def resolve_url(self, path, foreign=None, foreign_params=(), as_resource=None):
        """Fill *path*'s parameters with fixture ids; ``None`` when one has no fixture.

        Parameters named in *foreign_params* take their id from the *foreign*
        world instead. *as_resource* maps a parameter name to another fixture
        than its path segment names.
        """
        url = path
        resources = self._resources(path)
        for name, segment in route_params(path):
            source = foreign if name in foreign_params else self
            if name == "board_pk":
                value = source.board.pk
            else:
                value = source.fixture_for((as_resource or {}).get(name) or resources.get(segment))
            if value is None:
                return None
            url = url.replace("{%s}" % name, str(value), 1)
        return url


def assign_ownership(world, user):
    """Make *user* the author of the fixture card, comment, and checklist item.

    Members and collaborators may edit only content they created (ownership
    gate, covered by ``test_ownership_gating.py``). The matrix tests the *role*
    gate, so each request runs as the author of what it touches; otherwise every
    below-admin principal reads as denied on an edit route for the wrong reason.
    """
    Card.objects.filter(pk=world.card.pk).update(created_by=user)
    CardComment.objects.filter(pk=world.comment.pk).update(author=user)
    CardChecklist.objects.filter(pk=world.checklist_item.pk).update(created_by=user)
    CardAttachment.objects.filter(pk=world.attachment.pk).update(uploaded_by=user)
    CardReference.objects.filter(pk=world.reference.pk).update(created_by=user)
    # Undo a move: only its actor may (403 undo_not_actor for any other group
    # admin, groups/tests/test_group_history_3032.py), a gate like ownership.
    GroupHistoryEntry.objects.filter(pk=world.group_history_entry.pk).update(actor=user)


def run_rolled_back(callable_):
    """Run *callable_* in a savepoint that is always rolled back; return its value.

    Allowed principals reach real handlers (a DELETE with an empty body can
    succeed), so every request must leave the shared world untouched.
    """
    with transaction.atomic():
        try:
            return callable_()
        finally:
            transaction.set_rollback(True)
