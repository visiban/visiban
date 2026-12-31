"""Pin the MCP tool error `code` vocabulary (#1953).

`code` is a public, never-removed contract for agents. These tests make it
impossible to add a `CardServiceError` subclass, or a new tool-level code,
without choosing its wire code deliberately and documenting it.
"""
import re
from pathlib import Path

from django.test import SimpleTestCase

from boards.services import errors as service_errors
from boards.services.errors import CardServiceError
from mcp_server import tools

SNAKE_CASE = re.compile(r"^[a-z][a-z0-9_]*$")

DOCS = Path(__file__).resolve().parents[3] / "docs" / "api" / "mcp.md"

# One constructor per CardServiceError subclass. A subclass missing from this
# table fails test_every_subclass_has_a_factory, forcing whoever adds it here.
FACTORIES = {
    "NotPermitted": lambda: service_errors.NotPermitted(),
    "MoveNotPermitted": lambda: service_errors.MoveNotPermitted(),
    "ForceNotPermitted": lambda: service_errors.ForceNotPermitted("wip"),
    "OverrideReasonRequired": lambda: service_errors.OverrideReasonRequired(),
    "InvalidOverrideReason": lambda: service_errors.InvalidOverrideReason("bad"),
    "ObjectNotFound": lambda: service_errors.ObjectNotFound(),
    "CardNotFound": lambda: service_errors.CardNotFound(),
    "ColumnNotFound": lambda: service_errors.ColumnNotFound(),
    "SwimlaneNotFound": lambda: service_errors.SwimlaneNotFound(),
    "BoardNotFound": lambda: service_errors.BoardNotFound(),
    "InvalidVersion": lambda: service_errors.InvalidVersion(),
    "InvalidPosition": lambda: service_errors.InvalidPosition(),
    "InvalidGatesPassed": lambda: service_errors.InvalidGatesPassed(),
    "InvalidGateReason": lambda: service_errors.InvalidGateReason("bad"),
    "VersionConflict": lambda: service_errors.VersionConflict(3),
    "ContainerChanged": lambda: service_errors.ContainerChanged(),
    "LinksChanged": lambda: service_errors.LinksChanged(),
    "WipLimitExceeded": lambda: service_errors.WipLimitExceeded(
        column_name="c", current_count=1, wip_limit=1),
    "WipHardBlocked": lambda: service_errors.WipHardBlocked(
        column_name="c", current_count=1, wip_limit=1),
    "WeightLimitExceeded": lambda: service_errors.WeightLimitExceeded(
        column_name="c", current_weight=1, weight_limit=1, card_weight=1),
    "SwimlaneWipLimitExceeded": lambda: service_errors.SwimlaneWipLimitExceeded(
        swimlane_name="s", column_name="c", current_count=1, wip_limit=1),
    "SwimlaneWipHardBlocked": lambda: service_errors.SwimlaneWipHardBlocked(
        swimlane_name="s", column_name="c", current_count=1, wip_limit=1),
    "ClassWipLimitExceeded": lambda: service_errors.ClassWipLimitExceeded(
        column_name="c", class_name="e", current_count=1, wip_limit=1),
    "ClassWipHardBlocked": lambda: service_errors.ClassWipHardBlocked(
        column_name="c", class_name="e", current_count=1, wip_limit=1),
    "SwimlaneWeightLimitExceeded": lambda: service_errors.SwimlaneWeightLimitExceeded(
        swimlane_name="s", column_name="c", current_weight=1, weight_limit=1, card_weight=1),
    "CardCreationNotAllowed": lambda: service_errors.CardCreationNotAllowed(),
    "UseMoveEndpoint": lambda: service_errors.UseMoveEndpoint(
        "column", board_pk=1, card_pk=2),
    "CardAlreadyBlocked": lambda: service_errors.CardAlreadyBlocked(),
    "CardNotBlocked": lambda: service_errors.CardNotBlocked(),
    "EntryRequirementsUnmet": lambda: service_errors.EntryRequirementsUnmet(
        column_name="c", mode="hard", unmet=[]),
}

# CardServiceError subclasses no MCP tool can raise, so they get no wire code: a
# documented code that is never sent would be a promise for nothing. The tools
# have no card-extension edit (#2452); test_rest_only_errors_have_no_mcp_path
# fails when one is added, and the class then needs a code and a factory.
# InvalidReversesMovement (#3651): move_card has no reverses_movement argument.
REST_ONLY = {"ExtensionValuesInvalid", "ExtensionFailed", "InvalidReversesMovement"}

# Codes that do not come from a CardServiceError: built directly in
# mcp_server/server.py, mcp_server/throttling.py and _error_payload itself.
NON_SERVICE_CODES = {
    "validation_error", "missing_scope", "maintenance_mode", "throttled",
    "demo_read_only",
    # The analytics gate's refusals (#2428), from board_flow_metrics and aging_cards.
    "analytics_busy", "analytics_timeout", "analytics_too_large",
}

# Exact class -> wire code mapping. Pinned per class, not just as a set, so
# remapping a class to another valid code (e.g. ColumnNotFound -> card_not_found)
# fails here.
EXPECTED_SERVICE_CODES = {
    "NotPermitted": "permission_denied",
    "MoveNotPermitted": "permission_denied",
    "ForceNotPermitted": "force_not_permitted",
    "OverrideReasonRequired": "override_reason_required",
    "InvalidOverrideReason": "invalid_override_reason",
    "ObjectNotFound": "object_not_found",
    "CardNotFound": "card_not_found",
    "ColumnNotFound": "column_not_found",
    "SwimlaneNotFound": "swimlane_not_found",
    "BoardNotFound": "board_not_found",
    "InvalidVersion": "invalid_version",
    "InvalidPosition": "invalid_position",
    "InvalidGatesPassed": "invalid_gates_passed",
    "InvalidGateReason": "invalid_gate_reason",
    "VersionConflict": "version_conflict",
    "ContainerChanged": "container_changed",
    "LinksChanged": "links_changed",
    "WipLimitExceeded": "wip_limit_exceeded",
    "WipHardBlocked": "wip_hard_blocked",
    "WeightLimitExceeded": "weight_limit_exceeded",
    "SwimlaneWipLimitExceeded": "swimlane_wip_limit_exceeded",
    "SwimlaneWipHardBlocked": "swimlane_wip_hard_blocked",
    "ClassWipLimitExceeded": "class_wip_limit_exceeded",  # #1103
    "ClassWipHardBlocked": "class_wip_hard_blocked",
    "SwimlaneWeightLimitExceeded": "swimlane_weight_limit_exceeded",
    "CardCreationNotAllowed": "card_creation_not_allowed",
    "UseMoveEndpoint": "use_move_endpoint",
    "CardAlreadyBlocked": "card_already_blocked",
    "CardNotBlocked": "card_not_blocked",
    "EntryRequirementsUnmet": "entry_requirements_unmet",
}

# The complete public vocabulary. Adding to it means updating docs/api/mcp.md
# (test_documented_codes_match_pinned_set); removing from it is a breaking change.
PINNED_CODES = set(EXPECTED_SERVICE_CODES.values()) | {"internal_error"} | NON_SERVICE_CODES


def _all_subclasses(cls):
    # __subclasses__() returns direct children only; ObjectNotFound's children
    # would be missed without the recursion.
    for sub in cls.__subclasses__():
        yield sub
        yield from _all_subclasses(sub)


class ErrorCodeVocabularyTests(SimpleTestCase):
    def test_every_subclass_has_a_factory(self):
        # Classes defined by other tests in this module (e.g. BrandNewError)
        # linger in __subclasses__() until GC; counting them would make this
        # test depend on execution order.
        names = {
            c.__name__ for c in _all_subclasses(CardServiceError)
            if c.__module__ != __name__
        }
        self.assertEqual(names, set(FACTORIES) | REST_ONLY)
        self.assertFalse(REST_ONLY & set(FACTORIES))

    def test_rest_only_errors_have_no_mcp_path(self):
        for path in Path(tools.__file__).parent.glob("*.py"):
            source = path.read_text()
            for name in REST_ONLY | {"update_section"}:
                with self.subTest(module=path.name, name=name):
                    self.assertNotIn(name, source)

    def test_every_subclass_yields_its_pinned_snake_case_code(self):
        self.assertEqual(set(FACTORIES), set(EXPECTED_SERVICE_CODES))
        for name, factory in FACTORIES.items():
            with self.subTest(name):
                with self.assertNoLogs(tools.logger, level="ERROR"):
                    payload = tools._error_payload(factory())
                code = payload["error"]["code"]
                self.assertRegex(code, SNAKE_CASE)
                self.assertEqual(code, EXPECTED_SERVICE_CODES[name])

    def test_unregistered_subclass_never_leaks_its_class_name(self):
        class BrandNewError(CardServiceError):
            def body(self):
                return {"detail": "x"}

        with self.assertLogs(tools.logger, level="ERROR"):
            payload = tools._error_payload(BrandNewError())
        self.assertEqual(payload["error"]["code"], "internal_error")
        self.assertEqual(payload["error"]["detail"], "x")

    def test_validation_error_carries_errors_not_detail(self):
        payload = tools._error_payload(tools.ValidationFailed({"f": ["bad"]}))
        self.assertEqual(
            payload, {"error": {"code": "validation_error", "errors": {"f": ["bad"]}}})

    def test_non_service_codes_are_emitted_by_their_modules(self):
        # Guards the hand-listed NON_SERVICE_CODES against drifting from the
        # code that actually builds them.
        server_src = (Path(tools.__file__).parent / "server.py").read_text()
        for code in ("missing_scope", "maintenance_mode"):
            self.assertIn(f'"code": "{code}"', server_src)
        from visiban.demo import DEMO_READ_ONLY_CODE
        self.assertEqual(DEMO_READ_ONLY_CODE, "demo_read_only")
        throttling_src = (Path(tools.__file__).parent / "throttling.py").read_text()
        self.assertIn('ERROR_CODE_THROTTLED = "throttled"', throttling_src)

    def test_documented_codes_match_pinned_set(self):
        text = DOCS.read_text()
        section = text.split("### Tool errors", 1)[1].split("\n### ", 1)[0]
        documented = set()
        for line in section.splitlines():
            if line.startswith("| `"):
                cell = line.split("|")[1]
                documented.update(re.findall(r"`([a-z][a-z0-9_]*)`", cell))
        documented.discard("code")
        self.assertEqual(documented, PINNED_CODES)
