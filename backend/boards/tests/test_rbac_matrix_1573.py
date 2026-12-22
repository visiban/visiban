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

Adding a route: the failing test names it. Add an ``EXPECTED`` entry from the
route's documented minimum role (``docs/features/rbac/roles.md``,
``docs/api/``), never from what the route happens to return today. If the route
has a path parameter ``MatrixWorld`` cannot fill, give it a fixture row.
"""

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from boards.models import (
    Board,
    BoardFavorite,
    BoardInviteLink,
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
    NON_MEMBER,
    POLICIES,
    PRINCIPALS,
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
    Label, SavedFilter, Swimlane, CardDimensionPlan, BoardFavorite, CardAttachment, CardRelation,
    CardParentLink, ComputedValueDefinition, SwimlaneCustomFieldDefinition, WebhookSubscription,
    Group, GroupMembership, GroupInviteLink, GroupLabel, GroupFavorite,
)

# Request bodies for routes whose handler validates a field before it checks the
# role. Everything else is sent ``{}``.
BODIES = {
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/needed/"): {"needed_at_column": None},
    ("PUT", "/api/v1/boards/{board_pk}/cards/{id}/dimension-plans/{field_pk}/"): {"next_action": "ship it"},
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
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/checklist/"): "annotate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/checklist/reorder/"): "annotate",
    ("DELETE", "/api/v1/boards/{board_pk}/cards/{id}/checklist/{item_pk}/"): "annotate",
    ("PATCH", "/api/v1/boards/{board_pk}/cards/{id}/checklist/{item_pk}/"): "annotate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/children/"): "mutate",
    ("DELETE", "/api/v1/boards/{board_pk}/cards/{id}/children/{child_pk}/"): "mutate",
    ("POST", "/api/v1/boards/{board_pk}/cards/{id}/comments/"): "annotate",
    ("DELETE", "/api/v1/boards/{board_pk}/cards/{id}/comments/{comment_pk}/"): "annotate",
    ("PATCH", "/api/v1/boards/{board_pk}/cards/{id}/comments/{comment_pk}/"): "annotate",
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
    ("POST", "/api/v1/boards/{id}/saved-filters/"): "any_member",
    ("DELETE", "/api/v1/boards/{id}/saved-filters/{filter_pk}/"): "any_member",
    ("DELETE", "/api/v1/boards/{id}/share/"): "admin",
    ("POST", "/api/v1/boards/{id}/share/"): "admin",
    ("POST", "/api/v1/boards/{id}/weight-limits/"): "admin",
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
    @classmethod
    def setUpTestData(cls):
        cls.world = MatrixWorld()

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
                client = APIClient()

                def request():
                    # A real session, not force_authenticate: some routes
                    # (webhook create, rotate, test) refuse anything else.
                    client.force_login(self.world.users[principal])
                    assign_ownership(self.world, self.world.users[principal])
                    before = _denied_write_counts(_EXTRA_AUDITED)
                    response = getattr(client, method.lower())(url, body, format="json")
                    return response.status_code, before, _denied_write_counts(_EXTRA_AUDITED)

                status_code, before, after = run_rolled_back(request)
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
