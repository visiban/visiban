"""Generated role x endpoint authorization matrix at the API level (#1573).

Existing authorization tests (``test_rbac.py``, ``test_rbac_boundaries.py``,
``test_explicit_permissions.py``) check one case at a time, and ``rbac-coverage``
(#1143) is a static check. Nothing walked *every* board- and group-scoped write
endpoint for *every* role, so a new route could ship with a role gap no test
exercised. This does, in three steps:

1. **Enumerate** every POST/PUT/PATCH/DELETE under ``/api/v1/boards/`` and
   ``/api/v1/groups/`` from the generated OpenAPI schema (never a hand-kept
   list), so a new route shows up here by itself.
2. **Require an entry** in ``EXPECTED`` for each one. ``test_every_write_route_has_an_expected_outcome``
   fails, naming the route, when a route is missing or when an entry no longer
   matches a route. The entry is a policy name from ``rbac_matrix.POLICIES``, or
   ``"skip:<reason>"`` for a route the harness cannot address (none today).
3. **Run** each non-skipped route as the seven principals (non-member, viewer,
   collaborator, member, board or group admin, site admin, access-all-content
   account) and compare the outcome to the policy. A denied principal must also
   leave every audited row count unchanged (the #1402 idea, applied here).

How an outcome is classified: the request carries a real session and an empty
JSON body (the routes in ``BODIES`` get the one field they read first), so an
admitted principal reaches the handler and sees a 400, 404, or 2xx; a denied one
sees 401 or 403. A non-member also sees 404 (the board's or group's existence is
not disclosed). The matrix checks the permission layer, not the handler's
validation. Webhooks are turned on for the run.

Ownership: members and collaborators may edit only content they created, a
separate gate covered by ``test_ownership_gating.py``. Each request therefore
runs as the author of the fixture card, comment, checklist item, and attachment,
and as the actor of the fixture group move that the undo route reverses
(``rbac_matrix.assign_ownership``), so the role gate is what is measured.

A second axis swaps each child id for one belonging to another board or group,
which must be a 404 that changes nothing. A 5xx from any request fails the run.

Adding a route: the failing test names it. Add an ``EXPECTED`` entry from the
route's documented minimum role (``docs/features/rbac/roles.md``,
``docs/api/``), never from what the route happens to return today. If the route
has a path parameter ``MatrixWorld`` cannot fill, give it a fixture row.
"""

from datetime import timedelta

from django.db.models import Model
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from boards.models import (
    Board,
    BoardFavorite,
    BoardInviteLink,
    BoardLaneView,
    BoardMembership,
    CardAttachment,
    CardDimensionPlan,
    CardParentLink,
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
from boards.tests.conftest import _denied_write_counts
from boards.tests.rbac_matrix import (
    BOARD_ADMIN,
    NON_MEMBER,
    POLICIES,
    PRINCIPALS,
    SITE_ADMIN,
    SKIP_PREFIX,
    MatrixWorld,
    assign_ownership,
    enumerate_write_routes,
    run_rolled_back,
)
from groups.models import Group, GroupFavorite, GroupInviteLink, GroupLabel, GroupMembership
from webhooks.models import WebhookSubscription

# Models whose row counts must not move when a request is denied, on top of the
# card-family models ``_denied_write_counts`` already audits.
_EXTRA_AUDITED = (
    Board, BoardMembership, BoardInviteLink, Column, CustomFieldDefinition, CustomFieldSet,
    Label, SavedFilter, BoardLaneView, Swimlane, CardDimensionPlan, BoardFavorite, CardAttachment, CardRelation,
    CardParentLink, ComputedValueDefinition, SwimlaneCustomFieldDefinition, WebhookSubscription,
    Group, GroupMembership, GroupInviteLink, GroupLabel, GroupFavorite,
)

# Request bodies for routes whose handler validates a field before it checks the
# role. Everything else is sent ``{}``.
BODIES = {
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/needed/"): {"needed_at_column": None},
    ("PUT", "/api/v1/boards/{board_pk}/cards/{id}/dimension-plans/{field_pk}/"): {"next_action": "ship it"},
    ("PATCH", "/api/v1/boards/{board_pk}/cards/{id}/dimension-plans/{field_pk}/"): {"next_action": "ship it"},
}

_CARD = "/api/v1/boards/{board_pk}/cards/{id}/"

# The foreign-id axis needs the handler to reach its lookup, so routes that
# validate the body first get a valid one (built from this board's rows).
SCOPING_BODIES = {
    ("POST", _CARD + "block/"): lambda world: {"reason": "waiting"},
    ("PUT", _CARD + "block/category/"): lambda world: {"category": "internal"},
    ("PUT", _CARD + "block/until/"): lambda world: {
        "until": str(timezone.localdate() + timedelta(days=3)), "reason": "waiting",
    },
    ("POST", _CARD + "move/"): lambda world: {
        "column_id": world.column2.pk, "swimlane_id": world.swimlane.pk, "position": 0,
    },
    ("POST", _CARD + "parent/"): lambda world: {"parent_id": world.card.pk},
    ("PUT", "/api/v1/boards/{board_pk}/columns/{id}/configuration/"): lambda world: {
        "column": {"name": "Renamed"},
    },
}

# Routes whose card id must name another fixture card to be addressable: the
# fixture card has no parent to unlink, and cannot be linked under itself.
SCOPING_RESOURCES = {
    ("DELETE", _CARD + "parent/"): {"id": "child_card"},
    ("POST", _CARD + "parent/"): {"id": "related_card"},
}

# (method, path template) -> policy name from ``rbac_matrix.POLICIES`` or
# ``"skip:<reason>"``. ``content_admin`` rows are board and group delete: only
# the owner or an access-all-content account may delete, and the owner is not one
# of the seven principals, so a plain admin is denied. ``admin`` on a group route
# means group admin. Group policies follow docs/api/groups.md and the group rows
# of docs/features/rbac/roles.md.
EXPECTED = {
    ("POST", "/api/v1/boards/"): "authenticated",
    ("POST", "/api/v1/boards/import/"): "authenticated",
    ("POST", "/api/v1/boards/import/trello/"): "authenticated",
    ("POST", "/api/v1/boards/join/{token}/"): "authenticated",
    ("POST", "/api/v1/boards/{board_pk}/cards/"): "mutate",
    ("DELETE", "/api/v1/boards/{board_pk}/cards/{id}/"): "mutate",
    ("PATCH", "/api/v1/boards/{board_pk}/cards/{id}/"): "mutate",
    ("PUT", "/api/v1/boards/{board_pk}/cards/{id}/"): "mutate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/archive/"): "mutate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/attachments/"): "annotate",
    ("DELETE", "/api/v1/boards/{board_pk}/cards/{id}/attachments/{attachment_pk}/"): "annotate",
    ("PATCH", "/api/v1/boards/{board_pk}/cards/{id}/attachments/{attachment_pk}/"): "annotate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/references/"): "annotate",
    ("PATCH", "/api/v1/boards/{board_pk}/cards/{id}/references/{reference_pk}/"): "annotate",
    ("DELETE", "/api/v1/boards/{board_pk}/cards/{id}/references/{reference_pk}/"): "annotate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/block/"): "mutate",
    ("PUT", "/api/v1/boards/{board_pk}/cards/{id}/block/category/"): "mutate",
    ("PUT", "/api/v1/boards/{board_pk}/cards/{id}/block/until/"): "mutate",
    ("PUT", "/api/v1/boards/{board_pk}/cards/{id}/dimension-plans/{field_pk}/"): "mutate",
    ("PATCH", "/api/v1/boards/{board_pk}/cards/{id}/dimension-plans/{field_pk}/"): "mutate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/checklist/"): "annotate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/checklist/reorder/"): "annotate",
    ("DELETE", "/api/v1/boards/{board_pk}/cards/{id}/checklist/{item_pk}/"): "annotate",
    ("PATCH", "/api/v1/boards/{board_pk}/cards/{id}/checklist/{item_pk}/"): "annotate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/children/"): "mutate",
    ("DELETE", "/api/v1/boards/{board_pk}/cards/{id}/children/{child_pk}/"): "mutate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/comments/"): "annotate",
    ("DELETE", "/api/v1/boards/{board_pk}/cards/{id}/comments/{comment_pk}/"): "annotate",
    ("PATCH", "/api/v1/boards/{board_pk}/cards/{id}/comments/{comment_pk}/"): "annotate",
    # #2452: OSS registers no extension, so no fixture addresses one, and the
    # role is the extension's own. The matrix is in test_card_extension_edit_2452.py.
    ("PATCH", "/api/v1/boards/{board_pk}/cards/{id}/extensions/{ext_id}/"): (
        "skip:no extension is registered in OSS; see RoleMatrixTests in test_card_extension_edit_2452.py"
    ),
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/move/"): "mutate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/needed/"): "mutate",
    ("DELETE", "/api/v1/boards/{board_pk}/cards/{id}/parent/"): "mutate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/parent/"): "mutate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/relations/"): "mutate",
    ("DELETE", "/api/v1/boards/{board_pk}/cards/{id}/relations/{relation_pk}/"): "mutate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/unarchive/"): "mutate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/unblock/"): "mutate",
    ("POST", "/api/v1/boards/{board_pk}/columns/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/columns/reorder/"): "admin",
    ("DELETE", "/api/v1/boards/{board_pk}/columns/{id}/"): "admin",
    ("PATCH", "/api/v1/boards/{board_pk}/columns/{id}/"): "admin",
    ("PUT", "/api/v1/boards/{board_pk}/columns/{id}/"): "admin",
    ("PUT", "/api/v1/boards/{board_pk}/columns/{id}/stage/"): "admin",
    ("PUT", "/api/v1/boards/{board_pk}/columns/{id}/configuration/"): "admin",
    ("PUT", "/api/v1/boards/{board_pk}/columns/{id}/entry-requirements/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/columns/{id}/entry-requirements-preview/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/custom-fields/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/custom-fields/reorder/"): "admin",
    ("DELETE", "/api/v1/boards/{board_pk}/custom-fields/{id}/"): "admin",
    ("PATCH", "/api/v1/boards/{board_pk}/custom-fields/{id}/"): "admin",
    ("PUT", "/api/v1/boards/{board_pk}/custom-fields/{id}/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/field-sets/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/field-sets/copy/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/field-sets/reorder/"): "admin",
    ("DELETE", "/api/v1/boards/{board_pk}/field-sets/{id}/"): "admin",
    ("PATCH", "/api/v1/boards/{board_pk}/field-sets/{id}/"): "admin",
    ("PUT", "/api/v1/boards/{board_pk}/field-sets/{id}/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/labels/"): "admin",
    ("DELETE", "/api/v1/boards/{board_pk}/labels/{id}/"): "admin",
    ("PATCH", "/api/v1/boards/{board_pk}/labels/{id}/"): "admin",
    ("PUT", "/api/v1/boards/{board_pk}/labels/{id}/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/computed-values/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/computed-values/reorder/"): "admin",
    ("DELETE", "/api/v1/boards/{board_pk}/computed-values/{id}/"): "admin",
    ("PATCH", "/api/v1/boards/{board_pk}/computed-values/{id}/"): "admin",
    ("PUT", "/api/v1/boards/{board_pk}/computed-values/{id}/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/swimlane-custom-fields/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/swimlane-custom-fields/reorder/"): "admin",
    ("DELETE", "/api/v1/boards/{board_pk}/swimlane-custom-fields/{id}/"): "admin",
    ("PATCH", "/api/v1/boards/{board_pk}/swimlane-custom-fields/{id}/"): "admin",
    ("PUT", "/api/v1/boards/{board_pk}/swimlane-custom-fields/{id}/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/swimlanes/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/swimlanes/reorder/"): "admin",
    ("DELETE", "/api/v1/boards/{board_pk}/swimlanes/{id}/"): "admin",
    ("PATCH", "/api/v1/boards/{board_pk}/swimlanes/{id}/"): "admin",
    ("PUT", "/api/v1/boards/{board_pk}/swimlanes/{id}/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/swimlanes/{id}/health-status/"): "admin",
    ("PATCH", "/api/v1/boards/{board_pk}/swimlanes/{id}/set-collapsed/"): "admin",
    ("PATCH", "/api/v1/boards/{board_pk}/swimlanes/{id}/set_collapsed/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/webhooks/"): "admin",
    ("DELETE", "/api/v1/boards/{board_pk}/webhooks/{id}/"): "admin",
    ("PATCH", "/api/v1/boards/{board_pk}/webhooks/{id}/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/webhooks/{id}/disable/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/webhooks/{id}/end-overlap/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/webhooks/{id}/reenable/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/webhooks/{id}/rotate/"): "admin",
    ("POST", "/api/v1/boards/{board_pk}/webhooks/{id}/test/"): "admin",
    ("DELETE", "/api/v1/boards/{id}/"): "content_admin",
    ("PATCH", "/api/v1/boards/{id}/"): "admin",
    ("PUT", "/api/v1/boards/{id}/"): "admin",
    ("POST", "/api/v1/boards/{id}/health-recompute/"): "admin",
    ("POST", "/api/v1/boards/{id}/health-status/"): "admin",
    ("POST", "/api/v1/boards/{id}/preview/"): "admin",
    ("POST", "/api/v1/boards/{id}/invite-links/"): "admin",
    ("POST", "/api/v1/boards/{id}/invite-links/send/"): "admin",
    ("DELETE", "/api/v1/boards/{id}/invite-links/{link_id}/"): "admin",
    ("POST", "/api/v1/boards/{id}/members/"): "admin",
    ("DELETE", "/api/v1/boards/{id}/members/{user_id}/"): "admin",
    ("POST", "/api/v1/boards/{id}/move-group/"): "admin",
    ("PUT", "/api/v1/boards/{id}/lane-view/"): "any_member",
    ("DELETE", "/api/v1/boards/{id}/lane-view/"): "any_member",
    ("POST", "/api/v1/boards/{id}/lane-view/seen/"): "any_member",
    ("POST", "/api/v1/boards/{id}/saved-filters/"): "any_member",
    ("DELETE", "/api/v1/boards/{id}/saved-filters/{filter_pk}/"): "any_member",
    ("DELETE", "/api/v1/boards/{id}/share/"): "admin",
    ("POST", "/api/v1/boards/{id}/share/"): "admin",
    ("POST", "/api/v1/boards/{id}/weight-limits/"): "admin",
    ("POST", "/api/v1/boards/{id}/clear-example-cards/"): "admin",
    ("DELETE", "/api/v1/boards/{id}/star/"): "any_member",
    ("POST", "/api/v1/boards/{id}/star/"): "any_member",
    ("POST", "/api/v1/groups/"): "authenticated",
    ("POST", "/api/v1/groups/import/"): "authenticated",
    ("POST", "/api/v1/groups/join/{token}/"): "authenticated",
    ("PATCH", "/api/v1/groups/{id}/"): "admin",
    ("PUT", "/api/v1/groups/{id}/"): "admin",
    ("DELETE", "/api/v1/groups/{id}/"): "content_admin",
    ("PATCH", "/api/v1/groups/{id}/board-defaults/"): "admin",
    ("POST", "/api/v1/groups/{id}/boards/"): "admin",
    ("POST", "/api/v1/groups/{id}/health-status/"): "admin",
    # Group admin, and only the move's actor (assign_ownership makes each
    # principal the actor; the not-actor 403 is tested in groups/tests).
    ("POST", "/api/v1/groups/{id}/history/{entry_id}/undo/"): "admin",
    # Group admin plus the move rules (#3036); the matrix body has no
    # parent, so a principal past the admin gate gets 400, not 403 (#3031).
    ("POST", "/api/v1/groups/{id}/move/"): "admin",
    ("POST", "/api/v1/groups/{id}/invite-links/"): "admin",
    ("POST", "/api/v1/groups/{id}/invite-links/send/"): "admin",
    ("DELETE", "/api/v1/groups/{id}/invite-links/{link_id}/"): "admin",
    ("POST", "/api/v1/groups/{id}/labels/"): "admin",
    ("PATCH", "/api/v1/groups/{id}/labels/{label_id}/"): "admin",
    ("DELETE", "/api/v1/groups/{id}/labels/{label_id}/"): "admin",
    ("PATCH", "/api/v1/groups/{id}/members/{user_id}/"): "admin",
    ("DELETE", "/api/v1/groups/{id}/members/{user_id}/"): "admin",
    ("POST", "/api/v1/groups/{id}/star/"): "any_member",
    ("DELETE", "/api/v1/groups/{id}/star/"): "any_member",
    ("POST", "/api/v1/groups/{id}/transfer-ownership/"): "owner_only",
}


def _is_denied(principal, status_code):
    if status_code in (401, 403):
        return True
    # A non-member is told the board does not exist.
    return principal == NON_MEMBER and status_code == 404


# Webhook writes answer 403 to everyone while the feature is off, so the matrix
# turns it on to measure the role gate (#863).
@override_settings(WEBHOOKS_ENABLED=True, DEMO_MODE=False)
class RbacMatrixTests(TestCase):
    maxDiff = None

    @classmethod
    def setUpTestData(cls):
        cls.world = MatrixWorld()
        # Another board and group that the board_admin principal has no role on.
        cls.foreign = MatrixWorld(prefix="other", principals=False)

    def test_every_write_route_has_an_expected_outcome(self):
        routes = set(enumerate_write_routes())
        self.assertGreater(len(routes), 50, "route enumeration looks empty")
        missing = sorted(routes - set(EXPECTED))
        stale = sorted(set(EXPECTED) - routes)
        self.assertEqual(
            missing, [],
            "Write routes with no EXPECTED entry in test_rbac_matrix_1573.py "
            "(add one from the route's documented minimum role):",
        )
        self.assertEqual(stale, [], "EXPECTED entries that match no route (remove or rename):")

    def test_every_expected_entry_names_a_known_policy(self):
        known = set(POLICIES)
        for route, policy in EXPECTED.items():
            if policy.startswith(SKIP_PREFIX):
                self.assertGreater(len(policy), len(SKIP_PREFIX) + 8, f"{route}: give a reason")
            else:
                self.assertIn(policy, known, f"{route}: unknown policy")

    def test_skipped_routes_are_exactly_those_without_a_fixture(self):
        """``skip:`` means "no fixture can address this", in both directions."""
        for (method, path), policy in EXPECTED.items():
            self.assertEqual(
                policy.startswith(SKIP_PREFIX),
                self.world.resolve_url(path) is None,
                f"{method} {path}: mark it skip: only while it has no fixture",
            )

    def test_unresolvable_parameter_is_never_silently_addressed(self):
        """Guard for the absent-input branch (#1075): no fixture means no URL."""
        self.assertIsNone(self.world.resolve_url("/api/v1/boards/{board_pk}/unknown/{unknown_pk}/"))
        # A board segment name means nothing on a group route without its own entry.
        self.assertIsNone(self.world.resolve_url("/api/v1/groups/{id}/columns/{column_id}/"))

    def test_role_matrix(self):
        mismatches = []
        exercised = 0
        for (method, path), policy in sorted(EXPECTED.items()):
            if policy.startswith(SKIP_PREFIX):
                continue
            url = self.world.resolve_url(path)
            self.assertIsNotNone(url, f"{method} {path} has a policy but no fixture")
            body = BODIES.get((method, path), {})
            admitted = POLICIES[policy]
            for principal in PRINCIPALS:
                exercised += 1
                # A crashed handler answers 500 here, and is reported below.
                client = APIClient(raise_request_exception=False)

                def request():
                    # A real session, not force_authenticate: some routes
                    # (webhook create, rotate, test) refuse anything else.
                    client.force_login(self.world.users[principal])
                    assign_ownership(self.world, self.world.users[principal])
                    before = _denied_write_counts(_EXTRA_AUDITED)
                    response = getattr(client, method.lower())(url, body, format="json")
                    return response.status_code, before, _denied_write_counts(_EXTRA_AUDITED)

                status_code, before, after = run_rolled_back(request)
                if status_code >= 500:
                    mismatches.append(f"{method} {path} as {principal}: server error {status_code}")
                denied = _is_denied(principal, status_code)
                if denied == (principal in admitted):
                    mismatches.append(
                        f"{method} {path} as {principal}: got {status_code}, "
                        f"policy {policy!r} says {'deny' if principal not in admitted else 'allow'}"
                    )
                if denied and before != after:
                    mismatches.append(
                        f"{method} {path} as {principal}: denied with {status_code} but rows changed "
                        f"{ {k: (before[k], after[k]) for k in before if before[k] != after[k]} }"
                    )
        self.assertGreater(exercised, 700, "matrix exercised too few requests")
        self.assertEqual(mismatches, [], "role x endpoint mismatches:")

    def _send_as(self, principal, method, url, body):
        """Send one rolled-back request; return ``(status, before, after)``."""
        user = self.world.users[principal]
        client = APIClient(raise_request_exception=False)

        def request():
            client.force_login(user)
            for world in (self.world, self.foreign):
                assign_ownership(world, user)
                SavedFilter.objects.filter(pk=world.saved_filter.pk).update(user=user)
            before = self._state()
            response = getattr(client, method.lower())(url, body, format="json")
            return response.status_code, before, self._state()

        return run_rolled_back(request)

    def _state(self):
        """Row counts, plus every column of each foreign fixture row."""
        rows = {
            name: type(row).objects.filter(pk=row.pk).values().first()
            for name, row in vars(self.foreign).items()
            if isinstance(row, Model)
        }
        return {**_denied_write_counts(_EXTRA_AUDITED), **rows}

    def test_child_id_from_another_board_or_group_is_refused(self):
        """A child id from elsewhere under this URL is a 404 and changes nothing.

        Run as the admin of this board and group, and as a site admin, who may
        open both: the URL still has to match. Each route is also sent with its
        own ids, which must not be a 404, so a route that answers 404 to
        everything cannot pass.
        """
        mismatches = []
        exercised = 0
        for (method, path), policy in sorted(EXPECTED.items()):
            children = self.world.child_params(path)
            if not children or policy.startswith(SKIP_PREFIX):
                continue
            route = (method, path)
            build = SCOPING_BODIES.get(route)
            body = build(self.world) if build else BODIES.get(route, {})
            as_resource = SCOPING_RESOURCES.get(route)
            # Each child id swapped alone, then all of them together.
            swaps = [(name,) for name in children]
            if len(children) > 1:
                swaps.append(tuple(children))
            for principal in (BOARD_ADMIN, SITE_ADMIN):
                if principal not in POLICIES[policy]:
                    continue
                own_url = self.world.resolve_url(path, as_resource=as_resource)
                self.assertIsNotNone(own_url, f"{method} {path} has no fixture")
                own, _, _ = self._send_as(principal, method, own_url, body)
                if own == 404 or own >= 500:
                    mismatches.append(f"{method} {path} as {principal}: own ids got {own}")
                for swap in swaps:
                    exercised += 1
                    url = self.world.resolve_url(path, self.foreign, swap, as_resource=as_resource)
                    status_code, before, after = self._send_as(principal, method, url, body)
                    case = f"{method} {path} as {principal}, foreign {swap}"
                    if status_code != 404:
                        mismatches.append(f"{case}: got {status_code}")
                    if before != after:
                        changed = [k for k in before if before[k] != after[k]]
                        mismatches.append(f"{case}: rows changed {changed}")
        self.assertGreater(exercised, 100, "foreign-id axis exercised too few requests")
        self.assertEqual(mismatches, [], "ids from another board or group:")
