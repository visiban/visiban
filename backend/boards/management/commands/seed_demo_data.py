"""
Generate and load realistic demo data for Visiban.

Creates a "Visiban Demo Board" with 5 columns, 10 swimlanes, 122 cards,
checklists, comments, movement history, and activity records suitable for
product demos, sales calls, and integration testing.

Uses random.seed(42) by default so titles, layout and day offsets are
deterministic; due dates and movement dates are counted from the (UTC) day the
command runs, so the calendar dates move with the run date.
Pass --seed N to override (e.g. for generating alternate datasets in CI).


Usage:
    python manage.py seed_demo_data
        Create the demo board (skip silently if it already exists).
        Requires DEBUG=True or --force to prevent accidental runs on production.

    python manage.py seed_demo_data --wipe
        Delete the existing demo board and recreate from scratch.
        Requires DEBUG=True or --force to prevent accidental use on production data.

    python manage.py seed_demo_data --wipe --force
        Override the DEBUG=True guard. Intended for CI/CD pipelines where
        DEBUG=False but you still need a clean board refresh.

    python manage.py seed_demo_data --force
        Run on a production-like environment where DEBUG=False.
        Only safe on dedicated demo environments — never on a live database.

    python manage.py seed_demo_data --export
        Retired (#1459): refuses to run. The importable sample boards are
        exported from the demo board specs by `manage.py export_sample_boards`
        (#2774); this command only seeds the live demo database.

    python manage.py seed_demo_data --seed N
        Override the random seed (integer). The default seed (42) produces the same
        titles, layout and day offsets every run; due dates and movement
        dates are counted from the run date (UTC).

        To generate data that varies by day (e.g. in a CI refresh job),
        pass today's date as an integer:
            --seed $(date +%Y%m%d)
        This yields a different board layout each calendar day while still
        being reproducible for the same day across runs.

        Note: changing the seed changes card titles, descriptions, and
        ordering. Only use a non-default seed for the live demo
        environment refresh.

    python manage.py seed_demo_data --force --scale 20 --with-notifications
        Seed a SEPARATE, larger "Visiban Load Test Board" (#1082) instead of
        the normal demo board: --scale replicates the 10 swimlanes that many
        times (20 -> 200 swimlanes, ~2,400 cards), and --with-notifications
        also seeds unread Notification rows for 'demo2' so the notification-
        poll endpoints have realistic data. Used by the nightly-load-test CI
        job (see docs/development/nightly-load-test.md).

    python manage.py seed_demo_data --force --scale 20 --extra-boards 199 --with-notifications
        Also seed 199 small extra boards owned by 'demo3' (#1810), so demo3
        can access 200 boards (these plus the load-test board). The nightly
        load test runs its card_search_multi_board scenario as demo3 to
        measure the many-board access-filter plan. Requires --scale > 1; no
        other user's board list or access changes.

    python manage.py seed_demo_data --force --wipe --demo-site
        Hosted demo instance (#1034, try.visiban.com). Seeds the boards of
        ``_demo_site_data.BOARDS`` instead of the normal demo board (#3507):
        the same boards, under the same names, as the import dialog's samples.
        Seven are the showcase boards, each with a different swimlane entity
        (#1389, #1412, #1406): Software Team, Property Management, Construction,
        Sales Territory (Overlay), Content Moderation,
        Logistics Exceptions and Rollout Waves (a hand-written core of 16-20
        cards each, with comments, assignees, labels,
        movement history, checklists, card and swimlane custom fields, card
        relations and, on Software Team, MR/PR links; #1363 also gives them a
        fresh/aging/stale and due-date mix and seeds the visitor's
        notification inbox) plus a site admin, the published visitor account
        and two member accounts. It also seeds an Acme Co group tree (#3196);
        --wipe deletes it. Sales Territory (Overlay) is built from
        the same spec the sales_overlay gallery sample is exported from
        (#1889, #2774). Every seeded card's history accounts for its state: each
        label, assignee, priority, weight, due date, checklist item, comment
        and archive has the movement or activity the API writes for it. Passwords come from the DEMO_LOGIN_PASSWORD
        (visitor, published), DEMO_ADMIN_PASSWORD (admin, never published) and
        DEMO_MEMBER_PASSWORD environment variables (never from source); the
        command refuses to run without all three. #1179: the visitor is a
        MEMBER on every board, never a site or board admin, and the instance
        is seeded with uploads off and registration closed. See
        docs/administration/demo-data.md.

    python manage.py seed_demo_data --force --wipe --demo-site --reset-database
        The hosted demo's reset (#1180: the Helm chart's demo seed hook and
        hourly reset CronJob run exactly this). Empties EVERY table first
        (Django's ``flush``), which also deletes every session, so each
        visitor is signed out, and removes rows a per-board ``--wipe`` cannot
        reach (``BoardEvent.board_id`` is deliberately not a foreign key).
        Only valid with --demo-site, which itself refuses to run unless
        DEMO_MODE is on.
"""

import datetime
import os
import random
import re
from django.conf import settings
from django.contrib.sites.models import Site
from django.core.management import call_command
from django.core.files.base import ContentFile
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError as DRFValidationError

from accounts.credentials import lock_user_row, revoke_auth_token
from accounts.models import SiteSetting, User
from boards.notifications_email import suppress_notification_email
from boards.serializers import SavedFilterSerializer, _normalize_custom_field_value
from boards.services.notifications import quoted_card_verb
from boards.models import (
    Board,
    BoardHealthChange,
    SwimlaneHealthChange,
    BoardMembership,
    Card,
    CardActivity,
    CardAttachment,
    CardChecklist,
    CardComment,
    CardExternalRef,
    CardGateTransition,
    CardMovement,
    CardOverride,
    CardRelation,
    Column,
    ColumnEntryRequirement,
    CustomFieldDefinition,
    CustomFieldSet,
    CustomFieldValue,
    Label,
    Notification,
    SavedFilter,
    StageTrack,
    SubColumn,
    Swimlane,
    SwimlaneCustomFieldDefinition,
    SwimlaneCustomFieldValue,
)
from groups.models import Group, GroupInviteLink, GroupLabel, GroupMembership
from groups.serializers import GROUP_INVITE_LINK_MAX_EXPIRY_DAYS

from ._analytics_history import add_analytics_history, add_history_gates
from ._load_test_fixtures import (
    GENERATION_SPACING_DAYS,
    LOAD_TEST_AGED_BOARD_NAME,
    LOAD_TEST_CHILDREN_VIEW_BOARD_NAME,
    LOAD_TEST_CHILDREN_VIEW_CHILD_BOARD_NAME,
    LOAD_TEST_COMPUTED_VALUES_BOARD_NAME,
    LOAD_TEST_DIMENSION_MATRIX_BOARD_NAME,
    LOAD_TEST_DIMENSION_MATRIX_SMALL_BOARD_NAME,
    LOAD_TEST_READS_BOARD_NAME,
    LOAD_TEST_LINKED_BOARD_NAME,
    LOAD_TEST_MOVE_BOARD_PREFIX,
    LOAD_TEST_MOVE_GROUP_NAME,
    LOAD_TEST_MOVE_SOURCE_GROUP_NAME,
    LOAD_TEST_MOVE_TARGET_GROUP_NAME,
    LOAD_TEST_OWNED_CHECKS_BOARD_PREFIX,
    LOAD_TEST_PARENT_BOARD_PREFIX,
    LOAD_TEST_SHARE_LINK_BOARD_NAME,
    assign_extra_board_cards,
    copy_archived_generations,
    ensure_analytics_user,
    seed_children_view_boards,
    seed_computed_values_board,
    seed_dimension_matrix_boards,
    seed_owned_checks_boards,
    seed_reads_board,
    seed_gate_rows,
    seed_linked_boards,
    seed_move_preview_group,
    seed_share_link_board,
)
from ._seed_history import (
    CREATED_NOTE,
    delete_seed_boards,
    history_window,
    record_archive,
    record_creation,
    record_move,
    write_activity_trail,
)
from . import _demo_site_connected as connected
from ._demo_site_data import (
    BOARDS as DEMO_SITE_BOARDS,
    DEMO_SITE_GROUP_TOP,
    DEMO_SITE_SUBGROUPS,
    DEMO_SITE_USERS,
    RETIRED_BOARD_NAMES as RETIRED_DEMO_SITE_BOARD_NAMES,
    SAVED_FILTERS as DEMO_SITE_SAVED_FILTERS,
    VISITOR_NOTIFICATIONS as DEMO_SITE_VISITOR_NOTIFICATIONS,
)

BOARD_NAME = "Visiban Demo Board"
# Distinct name for the --scale > 1 fixture (#1082) so a large-fixture run can
# never collide with, or be mistaken for, the real demo board — most visibly
# on the shared "demo" environment, where the manual seed-demo-data
# job must keep operating on BOARD_NAME regardless of what other scale this
# command has ever been invoked with elsewhere.
LOAD_TEST_BOARD_NAME = "Visiban Load Test Board"
# Name prefix for the --extra-boards fixture (#1810). --wipe deletes by this
# prefix so a re-seed with a different count never leaves stale extras behind.
LOAD_TEST_EXTRA_BOARD_PREFIX = "Visiban Load Test Extra Board"
# Cards on each extra board: enough that a literal id list spanning them all
# makes the card SELECT scan-and-sort, small enough to seed 200 boards quickly.
LOAD_TEST_EXTRA_BOARD_CARDS = 8
DEMO_GROUP_NAME = "Visiban Demo Workspace"
RANDOM_SEED = 42

# ── Demo users ────────────────────────────────────────────────────────────────

# Total members on the --scale > 1 load-test board (#1723): realistic for a busy
# team and enough that a members x cards join blow-up is measurable.
LOAD_TEST_MEMBER_COUNT = 20

DEMO_USERS = [
    {"username": "demo1", "email": "demo1@visiban.example", "first_name": "Alex",   "last_name": "Rivera"},
    {"username": "demo2", "email": "demo2@visiban.example", "first_name": "Sam",    "last_name": "Chen"},
    {"username": "demo3", "email": "demo3@visiban.example", "first_name": "Jordan", "last_name": "Patel"},
    {"username": "demo4", "email": "demo4@visiban.example", "first_name": "Morgan", "last_name": "Wu"},
    {"username": "demo5", "email": "demo5@visiban.example", "first_name": "Casey",  "last_name": "Osei"},
]

# ── Board structure ───────────────────────────────────────────────────────────

COLUMNS = [
    {"name": "Backlog",  "color": "#6B7280", "allow_card_creation": True},
    {"name": "To Do",    "color": "#3B82F6", "allow_card_creation": False},
    {"name": "Doing",    "color": "#F59E0B", "allow_card_creation": False},
    {"name": "Review",   "color": "#8B5CF6", "allow_card_creation": False},
    {"name": "Done",     "color": "#10B981", "allow_card_creation": False, "is_done": True},
]

SWIMLANES = [
    {"name": "Acme Corp",        "color": "#EF4444", "contact_email": "dev@acme.example",       "notes": "Enterprise client — SLA 4h response"},
    {"name": "Beta Team",        "color": "#F97316", "contact_email": "beta@visiban.example",    "notes": "Internal feature team"},
    {"name": "Cloudstride Ltd",  "color": "#EAB308", "contact_email": "tech@cloudstride.example","notes": "Migrating from Jira"},
    {"name": "DevOps Guild",     "color": "#22C55E", "contact_email": "infra@visiban.example",   "notes": "Platform and infrastructure work"},
    {"name": "Ember Studio",     "color": "#14B8A6", "contact_email": "pm@ember.example",        "notes": "Design-heavy track"},
    {"name": "Frontier AI",      "color": "#3B82F6", "contact_email": "ml@frontier.example",     "notes": "ML pipeline integrations"},
    {"name": "Growth Squad",     "color": "#6366F1", "contact_email": "growth@visiban.example",  "notes": "Marketing and analytics"},
    {"name": "Hardrock Systems", "color": "#8B5CF6", "contact_email": "ops@hardrock.example",    "notes": "Hardware integrations"},
    {"name": "Indigo Labs",      "color": "#EC4899", "contact_email": "api@indigo.example",      "notes": "API-first customer"},
    {"name": "Just Ship It",     "color": "#F43F5E", "contact_email": "lead@justship.example",   "notes": "Startup — moves fast"},
]

LABELS = [
    {"name": "Bug",         "color": "#EF4444"},
    {"name": "Feature",     "color": "#3B82F6"},
    {"name": "Improvement", "color": "#10B981"},
]

# ── Card data corpus ──────────────────────────────────────────────────────────

CARD_TITLES = [
    # Bug fixes
    "Fix login redirect loop on mobile",
    "Fix WebSocket reconnect on token refresh",
    "Fix drag-and-drop on touch screens",
    "Fix stale WebSocket after board rename",
    "Fix broken avatar URL for OAuth users",
    "Fix CSV import skipping blank description",
    "Fix swimlane collapse state not persisting",
    "Fix notification bell count mismatch",
    "Fix date picker timezone offset",
    "Fix due-date badge color for overdue cards",
    "Fix column separator drag on Firefox",
    "Fix empty state not showing on fresh board",
    "Fix checklist item delete losing position",
    "Fix XSS via card title in notifications",
    "Fix pagination cursors on Safari",
    "Fix Dockerfile layer caching regression",
    "Fix Google OAuth callback 500 on new user",
    "Fix column WIP limit badge wrapping",
    "Fix card z-index overlap during drag",
    "Fix board settings not saving on blur",
    "Fix comment timestamp showing UTC instead of local",
    "Fix label color picker not closing on click-outside",
    "Fix card weight not updating in swimlane rollup",
    "Fix keyboard navigation skipping collapsed swimlanes",
    "Fix OAuth state param not validated on callback",
    "Fix mobile layout overflow on narrow screens",
    "Fix dark mode contrast on disabled buttons",
    "Fix SSE reconnect flooding server after wake",
    "Fix archived cards still appearing in search results",
    "Fix board member removal not revoking WebSocket access",
    # Features
    "Add CSV export for board activity",
    "Implement due-date reminder notifications",
    "Refactor swimlane reorder endpoint",
    "Add keyboard shortcut to create card",
    "Support dark mode in email notifications",
    "Write API docs for /boards/{id}/full/",
    "Add bulk archive action to card list",
    "Add attachment preview for PDFs",
    "Add pagination to movement history endpoint",
    "Implement board-level search",
    "Add invite-only registration toggle",
    "Support @mentions in card descriptions",
    "Add priority filter to FilterBar",
    "Add Prometheus metrics endpoint",
    "Implement card weight rollup per swimlane",
    "Add group-level board visibility setting",
    "Support emoji in card titles",
    "Add time-in-stage heatmap to analytics",
    "Add card duplication action",
    "Add read-only viewer role enforcement",
    "Add column-level WIP enforcement",
    "Add label filter to board view",
    "Add OAuth2 PKCE flow for mobile clients",
    "Implement rate limiting on auth endpoints",
    "Add board activity feed",
    "Add card quick-add shortcut to swimlane",
    "Add bulk label assignment",
    "Implement card template system",
    "Add swimlane color picker to edit modal",
    "Add read receipt to comments",
    "Add offline mode banner",
    "Add card age indicator",
    "Implement board copy feature",
    "Add card position audit log",
    "Add export to Markdown option",
    "Add column archival (soft delete)",
    "Add SAML SSO support (enterprise)",
    "Add multi-board dashboard view",
    "Add card dependency linking",
    "Add swimlane WIP limits",
    "Add board-level custom fields",
    "Add recurring card automation",
    "Add email-to-card creation via unique board address",
    "Add card timer for time tracking",
    "Add board export to PDF",
    "Add card voting and prioritization",
    "Add global search across all boards",
    "Add user activity heatmap to profile",
    "Add custom notification rules per board",
    "Add card subtasks with progress bar",
    "Add personal card favorites list",
    "Add column auto-archive after N days",
    "Add drag-to-select multiple cards",
    "Add board access audit log for admins",
    # Infrastructure / DevOps
    "Investigate slow card load on large boards",
    "Increase test coverage for CardMovement",
    "Optimize full-board query with select_related",
    "Migrate CI from Docker-in-Docker to kaniko",
    "Investigate memory leak in frontend bundle",
    "Write runbook for on-call rotation",
    "Benchmark board load with 1000+ cards",
    "Write integration test for card move API",
    "Create Helm chart for staging deployment",
    "Document card weight feature",
    "Set up MinIO for local dev attachments",
    "Integrate Sentry for frontend error tracking",
    "Write migration guide from v0.9 to v1.0",
    "Investigate flaky test in test_concurrent_moves",
    "Write performance test for /boards/{id}/full/",
    "Review and update CONTRIBUTING.md",
    "Set up weekly demo data refresh job",
    "Clean up unused CSS utility classes",
    "Update Python dependencies to latest patch",
    "Improve accessibility of drag handles",
    "Audit all endpoints for IDOR vulnerabilities",
    "Remove deprecated /api/v1/ aliases",
    "Set up staging environment seed job",
    "Improve error messages on 403 responses",
    "Improve onboarding empty state copy",
    "Add database connection pooling via pgBouncer",
    "Reduce frontend bundle size below 200 KB gzipped",
    "Set up canary deploys in Kubernetes",
    "Write load test for WebSocket connections at scale",
    "Upgrade PostgreSQL from 15 to 16",
    "Add structured JSON logging for backend",
    "Configure automated database backups to S3",
    "Set up preview environments for MRs",
    "Profile and optimize N+1 queries in analytics endpoint",
    "Add health check endpoint for load balancer",
    "Document disaster recovery runbook",
    "Set up Renovate for automated dependency PRs",
    "Add Redis cache layer for board state",
    "Migrate from REST polling to Server-Sent Events",
    "Write end-to-end Playwright test suite",
    "Add Terraform module for production infrastructure",
    "Set up OpenTelemetry tracing for API requests",
    "Configure rate limiting on public API endpoints",
    "Implement graceful shutdown for background workers",
    "Add Dependabot alerts to Slack channel",
]

CARD_DESCRIPTIONS = [
    """\
## Problem

The login flow redirects to `/dashboard` even when the user came from a protected \
route like `/boards/42`.

## Steps to reproduce

1. Open a board URL while logged out
2. Log in via OAuth
3. Observe redirect goes to dashboard, not the original URL

## Expected

Redirect to the originally requested URL after auth.

## Fix

Store the pre-auth route in `sessionStorage` and restore on callback.""",

    """\
## Goal

Allow board admins to download a CSV of all card movements for external reporting.

## Acceptance criteria

- Columns: card ID, title, from column, to column, from swimlane, to swimlane, moved by, moved at
- Scoped to the requesting user's visible boards
- File name: `{board_slug}-activity-{date}.csv`

## Notes

Reuse the existing `/api/boards/{id}/export/` infrastructure.""",

    """\
## Observed

Loading `/api/boards/{id}/full/` takes 2–3 s on a board with 800+ cards and 15 members.

## Root cause (hypothesis)

The `get_members()` method in `BoardFullSerializer` runs a separate query per member \
to resolve group-inherited roles. This is O(n) on member count.

## Investigation needed

- Profile with `django-silk` on staging
- Check if `select_related` / `prefetch_related` is missing anywhere in `BoardFullViewSet`""",

    """\
## Background

Users frequently miss due dates because there is no proactive notification. Currently \
they only see the overdue badge after loading the board.

## Proposed solution

- Daily cron job (similar to `notify_stale_cards`) that finds cards due in ≤ 24 h
- Creates a `Notification` for the assignee and board admins
- Idempotent: skips cards already notified today

## Out of scope

Email/push notifications (follow-up issue).""",

    """\
## What

The `POST /api/boards/{board_id}/swimlanes/reorder/` endpoint re-fetches all swimlanes \
inside the view rather than relying on the serializer's validated data. This causes an \
extra query per reorder and complicates the test setup.

## Refactor goal

Move reorder logic into a dedicated `SwimlaneReorderSerializer` that validates positions \
and bulk-updates in a single query using `Case/When`.""",

    """\
Keyboard shortcut `N` (when focus is outside an input) should open a quick-add modal \
pre-scoped to the last focused column/swimlane cell. This mirrors Jira's quick-add \
behavior and was frequently requested in the user survey.

Implementation notes:

- Listen for `keydown` in `BoardView`
- Track last focused cell in a ref
- Open `CreateCardModal` with column + swimlane pre-filled""",

    """\
The WebSocket connection silently dies when the Django backend rotates the JWT access \
token (every 15 min). `useBoardSocket` detects the close but doesn't attempt re-auth \
before reconnecting, so the first reconnect fails with 401 and the hook backs off for 30 s.

Fix: on 4401/1008 close code, call `refreshAccessToken()` first, then reconnect.""",

    """\
Dark-mode email templates should match the app's dark theme (`bg-gray-900` palette). \
Currently all transactional emails use a white background which looks jarring when the \
OS is in dark mode.

Scope: notification emails only. OAuth welcome emails are out of scope for now.""",

    """\
The `/api/boards/{id}/full/` endpoint is the most-called endpoint in production but is \
only described in a one-liner in the README. Add a full OpenAPI-style doc block covering:

- Response schema (columns, swimlanes, cards, labels, members)
- Performance characteristics (typical payload size, query count)
- When to use this vs incremental WebSocket updates""",

    """\
Add a "Archive selected" action to the bulk action toolbar. Archived cards should be \
hidden from the main board view but remain accessible via a filter toggle ("Show archived").

Model change: add `is_archived` BooleanField to `Card` (default False, db_index=True).

Migration: nullable, safe to deploy without downtime.""",

    """\
Touch-based drag-and-drop is broken on iOS Safari 17. The `@dnd-kit/core` pointer sensor \
requires a 250 ms press delay on touch which conflicts with iOS's native scroll.

Fix: configure `TouchSensor` with `activationConstraint: { delay: 250, tolerance: 5 }` \
and ensure the scroll lock is applied only to the dragged card's container, not the full \
viewport.""",

    """\
Current coverage for `CardMovement` creation and the `from_*_name` denormalization is \
only at integration level (through the move endpoint). Add dedicated unit tests that:

- Verify `from_column_name` and `to_column_name` are written at move time
- Verify they are preserved if the column is later deleted
- Verify movement ordering (`-moved_at`)""",
]

COMMENT_BODIES = [
    "Taking a look at this now — I can reproduce it on iOS 16 as well.",
    "Pushed a first draft to the branch. The main challenge is the scroll lock interaction.",
    "Reviewed. Two nits: the `delay` should be `300` not `250` per the dnd-kit docs, and the tolerance should be `8` for fat-finger friendliness. Otherwise LGTM.",
    "Confirmed fixed on my iPhone 14 after pulling the latest.",
    "This has been sitting in Backlog for 3 weeks — can we prioritise it? It's blocking the Acme Corp demo.",
    "Blocked on the auth token rotation ticket (#184). Can't fix the reconnect without a stable refresh API.",
    "I'll pick this up after the rc.5 release. Assigning to myself.",
    "The `django-silk` profile is attached. The N+1 is in `get_members()` as suspected — 14 extra queries for a 14-member board.",
    "Added `prefetch_related('memberships__user__groups')` — query count dropped from 28 to 4 on the large test board.",
    "Can we scope this to the current quarter? It's a nice-to-have but not blocking anything.",
    "Agreed. Moving to Backlog for now.",
    "The CSV format question: should we include card description or just metadata? Description can be very long.",
    "Metadata only for the first version. We can add description as an opt-in column later.",
    "Opened a follow-up: #221 — CSV export: add optional description column.",
    "The Helm chart change needs a review from DevOps before we ship this.",
    "@demo3 can you take a pass at the Helm config?",
    "Done. Left two comments on the chart — nothing blocking, just housekeeping.",
    "Merged the Helm review comments. Ready for QA.",
    "QA sign-off. Deploying to staging.",
    "Deployed. Monitoring Sentry for regressions.",
    "This is a P0 for the Frontier AI integration. Their pipeline ingests board data daily.",
    "Filed a hotfix MR. ETA 2h.",
    "Hotfix deployed. Frontier AI confirmed their pipeline is healthy again.",
    "I reproduced this on Firefox 124. The column separator drag stops working after the first drop.",
    "Root cause: Firefox handles `pointermove` differently when a CSS transition is active. Workaround: disable the resize transition during drag.",
    "Scope question: should this also cover the row separator?",
    "Yes, same root cause. Fixing both in the same MR.",
]

CHECKLIST_SETS = [
    ["Read existing code and write notes", "Identify all affected tests", "Implement fix", "Update docs", "Request review"],
    ["Reproduce issue locally", "Add failing test", "Fix root cause", "Verify test passes", "Add regression test"],
    ["Draft API design doc", "Get team sign-off", "Implement endpoint", "Write tests", "Update OpenAPI spec"],
    ["Profile query performance", "Add select_related / prefetch", "Measure improvement", "Add comment explaining why"],
    ["Design mockup approved", "Implement component", "Add unit test", "Verify on mobile", "Accessibility check"],
    ["Write migration", "Test rollback", "Deploy to staging", "Monitor error rate", "Deploy to prod"],
    ["Update CHANGELOG", "Bump version", "Tag release", "Push Docker images", "Post release notes"],
    ["Identify affected endpoints", "Add permission check", "Write test", "Security review"],
    ["Scope defined", "Dependencies checked", "Implementation started", "Code review done"],
    ["Create feature branch", "Implement", "Write tests", "Open MR"],
]


#: Outcome columns that mean the work did not succeed, by name (#2774).
_LOST_OUTCOME_RE = re.compile(r"lost|rejected|denied|churned", re.IGNORECASE)


class Command(BaseCommand):
    help = "Seed the Visiban Demo Board with realistic demo/test data."

    def add_arguments(self, parser):
        parser.add_argument(
            "--wipe",
            action="store_true",
            help=(
                "Delete the existing demo board and recreate from scratch. "
                "Requires DEBUG=True unless --force is also passed."
            ),
        )
        parser.add_argument(
            "--force",
            action="store_true",
            help=(
                "Override the DEBUG=True guard (CI / dedicated demo environments only). "
                "Applies to both plain runs and --wipe."
            ),
        )
        parser.add_argument(
            "--export",
            action="store_true",
            help="Retired (#1459): refuses to run. Use manage.py export_sample_boards.",
        )
        parser.add_argument(
            "--seed",
            type=int,
            default=RANDOM_SEED,
            help=f"Random seed for data generation (default: {RANDOM_SEED}).",
        )
        parser.add_argument(
            "--scale",
            type=int,
            default=1,
            help=(
                "Swimlane-replication factor for a large-fixture board (#1082). "
                "1 (default) seeds the normal 'Visiban Demo Board' unchanged — "
                "identical output to every prior release. Any value > 1 seeds a SEPARATE board named "
                f"'{LOAD_TEST_BOARD_NAME}' instead, replicating the 10 swimlanes "
                "--scale times (so --scale 20 yields 200 swimlanes, ~2,400 cards) "
                "for the nightly load-test job."
            ),
        )
        parser.add_argument(
            "--extra-boards",
            type=int,
            default=0,
            help=(
                "Also seed N small extra boards owned by 'demo3' (#1810) so one user "
                "can access many boards, for the nightly load test's multi-board "
                "card_search scenario. Requires --scale > 1. 0 (default) seeds none, "
                "so default output is unchanged."
            ),
        )
        parser.add_argument(
            "--aged-generations",
            type=int,
            default=0,
            help=(
                "Also seed a SEPARATE aged board (#2430): the --scale board's shape "
                "again, plus N archived generations of its active cards, "
                f"{GENERATION_SPACING_DAYS} days apart, movements included (4 is about a year "
                "of history, 12 about three). The nightly load test cannot see how "
                "analytics breaks on board age without it. Requires --scale > 1. "
                "Owned by its own user, so no existing scenario's data changes. 0 "
                "(default) seeds none."
            ),
        )
        parser.add_argument(
            "--linked-boards",
            action="store_true",
            help=(
                "Also seed the card-parent-link fixture (#2424): a 500-card child "
                "board whose every card has a parent on one of 5 parent boards, "
                "and (#2538) a 500-parent board with about 100 children each for the "
                "children-view scenario. Requires --scale > 1. Off by default."
            ),
        )
        parser.add_argument(
            "--assign-extra-board-cards",
            action="store_true",
            help=(
                "Also assign every open card on the --extra-boards boards to their owner, 'demo3' "
                "(#3192), so GET /cards/mine/ has an account with many open assigned cards across "
                "many boards. Requires --extra-boards. Off by default."
            ),
        )
        parser.add_argument(
            "--move-preview-group",
            action="store_true",
            help=(
                "Also seed the group move-preview fixture (#3148): a group subtree with 4 boards "
                "of 2,500 cards, half of them assigned to members who lose access when the group "
                "moves. Requires --scale > 1."
            ),
        )
        parser.add_argument(
            "--dimension-matrix-boards",
            action="store_true",
            help=(
                "Also seed the dimension matrix fixtures (#2745): a 2,000-card and a 500-card board, "
                "each with 12 dimension fields, values on 11 of 12 cells and plans on a third, for the "
                "dimension_matrix scenarios. Requires --scale > 1. Off by default."
            ),
        )
        parser.add_argument(
            "--owned-checks-boards",
            action="store_true",
            help=(
                "Also seed the owned-checks fixture (#3503): 4 boards of 500 cards x 6 checks, every "
                "check owned by 'loadtest_checks', for the my_checks scenario. Requires --scale > 1. "
                "Off by default."
            ),
        )
        parser.add_argument(
            "--computed-values-board",
            action="store_true",
            help=(
                "Also seed the computed-values fixture (#2858): a 5,000-card board with two "
                "number fields, a dropdown field, the maximum 8 swimlane values and (#2664) "
                "3 Summary widgets, one per grouping, for the computed_values_results and "
                "computed_values_summary_results scenarios. Requires --scale > 1. Off by default."
            ),
        )
        parser.add_argument(
            "--share-link-board",
            action="store_true",
            help=(
                "Also seed the public share-link fixture (#3054): a 500-card board whose every card "
                "sits in an open column with movement history, for the share_link_board scenario "
                "(the share token is issued by the scenario, not seeded). Requires --scale > 1. "
                "Off by default."
            ),
        )
        parser.add_argument(
            "--demo-site",
            action="store_true",
            help=(
                "Seed the hosted demo instead of the default demo board (#1034, #3507): the same "
                "boards as the import dialog's samples, plus a site admin, the published visitor "
                "account and two member accounts, and an Acme Co group tree (#3196; --wipe deletes "
                "it). Passwords are read from "
                "DEMO_LOGIN_PASSWORD / DEMO_ADMIN_PASSWORD / "
                "DEMO_MEMBER_PASSWORD. Off by default."
            ),
        )
        parser.add_argument(
            "--reset-database",
            action="store_true",
            help=(
                "Hosted demo reset (#1180): empty EVERY table (Django's flush — "
                "sessions included, so every visitor is signed out) before "
                "seeding. Only valid with --demo-site, which requires "
                "DEMO_MODE=true. Never use on an instance holding real data."
            ),
        )
        parser.add_argument(
            "--with-notifications",
            action="store_true",
            help=(
                "Also seed unread Notification rows for 'demo2' so the "
                "notification-poll endpoints (list/unread-count) have realistic "
                "data. Off by default: the manual demo-board refresh job's "
                "existing behavior is left untouched unless this is passed "
                "explicitly (used by the nightly load-test job, #1082)."
            ),
        )

    def handle(self, *args, **options):
        # The importable sample boards are written only by
        # export_sample_boards (#1459, #2774). This command used to export
        # an older-format demo_board.json/.csv of its own.
        if options["export"]:
            raise CommandError(
                "--export has been retired: the sample files are exported from the demo "
                "board specs by `manage.py export_sample_boards` (see "
                "docs/getting-started/sample-boards.md)."
            )

        # Seeding creates hundreds of card movements and notifications through the
        # same funnel real events use (#356), and card movements fire their
        # notification receiver outside any atomic block — so on a machine with
        # working SMTP configured, seeding would send hundreds of real emails to
        # whatever addresses the demo data contains. Nobody asked to be told
        # about fixtures.
        demo_site = options.get("demo_site")
        if demo_site:
            # Validate before touching the database: a demo site with a blank
            # admin password would be an open admin account, and --scale
            # is a CI load-test fixture, not the public demo.
            # Require DEMO_MODE so the command can never take over (reset the
            # password of, and promote) a pre-existing "admin" account on an
            # ordinary install that merely has DEMO_LOGIN_PASSWORD set.
            if not settings.DEMO_MODE:
                raise CommandError("--demo-site requires DEMO_MODE=true.")
            if not settings.DEMO_LOGIN_PASSWORD:
                raise CommandError(
                    "--demo-site requires the DEMO_LOGIN_PASSWORD environment variable."
                )
            # The demo promises two usable member accounts; an unusable
            # password would silently ship two accounts nobody can sign in to.
            if not settings.DEMO_MEMBER_PASSWORD:
                raise CommandError(
                    "--demo-site requires the DEMO_MEMBER_PASSWORD environment variable."
                )
            # #1179: the site admin has its own, unpublished password. Refuse a
            # missing one (an open admin account) and one equal to the
            # published password (which would publish the admin credential).
            if not settings.DEMO_ADMIN_PASSWORD:
                raise CommandError(
                    "--demo-site requires the DEMO_ADMIN_PASSWORD environment variable."
                )
            if settings.DEMO_ADMIN_PASSWORD == settings.DEMO_LOGIN_PASSWORD:
                raise CommandError(
                    "DEMO_ADMIN_PASSWORD must differ from DEMO_LOGIN_PASSWORD: "
                    "the login password is published on the login page."
                )
            # The published username must not be one of the other seeded
            # accounts, or the seeder would publish (and re-password) the site
            # admin or a member under the visitor's name.
            reserved = {
                username.lower()
                for key, (username, *_rest) in DEMO_SITE_USERS.items()
                if key != "visitor"
            }
            if settings.DEMO_LOGIN_USERNAME.lower() in reserved:
                raise CommandError(
                    f"DEMO_LOGIN_USERNAME={settings.DEMO_LOGIN_USERNAME!r} collides with a "
                    "seeded non-visitor account; use a dedicated name such as 'visitor'."
                )
            if options["scale"] != 1:
                raise CommandError("--demo-site cannot be combined with --scale.")
            # Those notifications are about the default demo board, which the
            # demo site does not create (#3507); it seeds the visitor's own inbox.
            if options["with_notifications"]:
                raise CommandError("--demo-site cannot be combined with --with-notifications.")
        if options.get("reset_database"):
            # Scoped to the demo so a copy-pasted command can never empty a real
            # install: --demo-site (validated above) already demands DEMO_MODE.
            if not demo_site:
                raise CommandError("--reset-database is only valid with --demo-site.")
            # --force is required unconditionally (not just when DEBUG is False):
            # DEBUG-gating this was a latent foot-gun (security-review, #1180) — a
            # destructive flush should never be one flag away from running just
            # because DEBUG happens to be on, on any deployment shape.
            if not options["force"]:
                raise CommandError(
                    "Refusing to reset the database: --reset-database requires --force "
                    "(only safe on a dedicated demo instance)."
                )
            # completeness-check (#1180): the flush and the reseed must be one
            # transaction, or a failure between them (an OOM kill, the Job's
            # activeDeadlineSeconds, any exception in _seed/_seed_demo_site)
            # leaves the database flushed but not reseeded — the published
            # login dead and most boards missing, exactly the "reset takes the
            # demo down" outcome the docs promise cannot happen. Wrapping in
            # atomic() means a mid-run failure rolls back to the PRE-reset
            # state (the old data, the old still-working login) rather than a
            # half-flushed one. PostgreSQL TRUNCATE (what `flush` issues) is
            # fully transactional and nests under an outer atomic() as a
            # savepoint, so this does not change flush's own behavior.
            # suppress_notification_email() must be the OUTER context manager
            # (re-check of the first fix, #1180): atomic()'s on_commit callbacks
            # fire at the moment the transaction commits, which is when the
            # atomic() block exits. If suppress_notification_email() were
            # nested inside atomic() instead, it would reset _suppressed to
            # False on its own __exit__ before atomic() commits and fires
            # those callbacks, so any notification queued via on_commit during
            # the seed would send for real. Wrapping it outside keeps
            # suppression active through the commit.
            with suppress_notification_email():
                with transaction.atomic():
                    self._reset_database()
                    self._seed(*args, **options)
                    if demo_site:
                        self._seed_demo_site(options)
        else:
            with suppress_notification_email():
                self._seed(*args, **options)
                if demo_site:
                    self._seed_demo_site(options)

    def _seed(self, *args, **options):
        random.seed(options["seed"])
        # Movement timestamps use today's date in normal runs so analytics
        # windows (7d, 30d, 90d) always show recent data.
        self._movement_anchor = timezone.now().date()  # UTC, same clock as _due_date_anchor
        # The --scale > 1 load-test fixture gives every card a deep movement
        # history (#1883); see _add_rework_movements().
        self._deep_history = options["scale"] > 1

        # Production guard: refuse to run on any non-DEBUG environment unless
        # --force is explicitly passed. This applies to both plain runs (which
        # create demo users and a demo board) and --wipe runs (which delete
        # existing data). Running against a live database would corrupt it.
        if not settings.DEBUG and not options["force"]:
            raise CommandError(
                "Refusing to seed: DEBUG is False. "
                "Pass --force to override (only safe on dedicated demo environments)."
            )

        scale = options["scale"]
        if scale < 1:
            raise CommandError("--scale must be >= 1.")
        board_name = BOARD_NAME if scale == 1 else LOAD_TEST_BOARD_NAME
        extra_boards = options["extra_boards"]
        if extra_boards < 0:
            raise CommandError("--extra-boards must be >= 0.")
        if extra_boards and scale == 1:
            raise CommandError("--extra-boards requires --scale > 1.")
        if options["assign_extra_board_cards"] and not extra_boards:
            raise CommandError("--assign-extra-board-cards requires --extra-boards.")
        aged_generations = options["aged_generations"]
        if aged_generations < 0:
            raise CommandError("--aged-generations must be >= 0.")
        if (aged_generations or options["linked_boards"] or options["computed_values_board"]
                or options["share_link_board"] or options["move_preview_group"]
                or options["dimension_matrix_boards"] or options["owned_checks_boards"]) and scale == 1:
            raise CommandError(
                "--aged-generations, --linked-boards, --computed-values-board, --share-link-board, "
                "--move-preview-group, --dimension-matrix-boards and --owned-checks-boards require --scale > 1."
            )

        if options["wipe"]:
            # With the container-delete locks (#1602): the demo cronjob runs
            # --wipe against a live instance.
            wipe_qs = Board.objects.filter(name=board_name)
            if board_name == LOAD_TEST_BOARD_NAME:
                wipe_qs = Board.objects.filter(
                    Q(name=board_name)
                    | Q(name__startswith=LOAD_TEST_EXTRA_BOARD_PREFIX)
                    | Q(name__in=(
                        LOAD_TEST_AGED_BOARD_NAME, LOAD_TEST_LINKED_BOARD_NAME,
                        LOAD_TEST_CHILDREN_VIEW_BOARD_NAME, LOAD_TEST_CHILDREN_VIEW_CHILD_BOARD_NAME,
                        LOAD_TEST_COMPUTED_VALUES_BOARD_NAME, LOAD_TEST_SHARE_LINK_BOARD_NAME,
                        LOAD_TEST_DIMENSION_MATRIX_BOARD_NAME, LOAD_TEST_DIMENSION_MATRIX_SMALL_BOARD_NAME,
                        LOAD_TEST_READS_BOARD_NAME,
                    ))
                    | Q(name__startswith=LOAD_TEST_PARENT_BOARD_PREFIX)
                    | Q(name__startswith=LOAD_TEST_MOVE_BOARD_PREFIX)
                    | Q(name__startswith=LOAD_TEST_OWNED_CHECKS_BOARD_PREFIX)
                )
            deleted, _ = delete_seed_boards(wipe_qs)
            if board_name == BOARD_NAME:
                # Board.group uses on_delete=SET_NULL, so deleting the board does
                # NOT cascade to the demo Group created by _create_demo_group()
                # (#1125) — that direction of the FK only nulls Board.group when
                # the *Group* is deleted, not the reverse. Without this, every
                # --wipe leaves an orphaned "Visiban Demo Workspace" behind and
                # the next seed creates another one — an unbounded leak on the
                # CI cronjob that reseeds daily with --wipe --force. Scoped to
                # the real demo board only — the --scale load-test board (#1082)
                # has no associated demo Group to clean up.
                Group.objects.filter(name=DEMO_GROUP_NAME).delete()
            if board_name == LOAD_TEST_BOARD_NAME:
                # The move-preview groups (#3148): subgroups cascade with their parent.
                Group.objects.filter(name__in=(
                    LOAD_TEST_MOVE_SOURCE_GROUP_NAME, LOAD_TEST_MOVE_GROUP_NAME,
                    LOAD_TEST_MOVE_TARGET_GROUP_NAME,
                )).delete()
            if deleted:
                self.stdout.write(f"Deleted existing '{board_name}' and all related data.")

        if options.get("demo_site"):
            # The demo site is its own board list and nothing else (#3507):
            # _seed_demo_site creates it. Everything above still ran, so --wipe
            # clears a default board (and its group) an older release left.
            return

        if Board.objects.filter(name=board_name).exists():
            self.stdout.write(
                self.style.WARNING(
                    f"'{board_name}' already exists — skipping. Use --wipe to recreate."
                )
            )
            return

        users = self._ensure_demo_users()
        board = self._create_board(users[0], board_name)
        columns = self._create_columns(board)
        swimlanes = self._create_swimlanes(board, scale)
        if board_name == BOARD_NAME:
            # Row-level custom field schema (#1140) — scoped to the real demo
            # board for the same reason as the #1125 fixtures below: the
            # --scale load-test board (#1082) is regenerated fresh in an
            # ephemeral CI database purely to measure card/swimlane-volume
            # latency, and its committed budget file was derived without this
            # feature present — adding it here would be an unrelated fixture
            # change riding along with an unrelated feature.
            self._create_swimlane_custom_fields(board, swimlanes)
        labels = self._create_labels(board)
        self._add_members(board, users)
        if scale > 1:
            self._add_load_test_members(board)
        cards = self._create_cards(board, columns, swimlanes, labels, users)
        n_archived = self._archive_some_cards(cards)
        if scale > 1 and board_name == LOAD_TEST_BOARD_NAME:
            # #2405: a gated stage with gate rows, so card_timeline measures gate work.
            n_gates, _ = seed_gate_rows(board, columns)
            self.stdout.write(f"Seeded {n_gates} gate transitions on the gated stage.")

        if board_name == BOARD_NAME:
            # ── #1125: fixtures for resource families schemathesis_hooks.py
            # (#1120) otherwise has no seeded row to pull a real id from.
            # Deliberately run *after* card/movement/archival generation and
            # use fixed literals rather than `random.*` — inserting these
            # earlier, or drawing from the shared `random` stream, would shift
            # every subsequent random draw and silently change the seeded
            # card corpus for reasons unrelated to this fixture set. Scoped to the real demo
            # board only — the --scale load-test board (#1082) is ephemeral
            # CI fixture data with no schemathesis route dependency on these
            # rows.
            self._create_demo_group(board, users[0], users[1:])
            self._create_custom_field(board, cards)
            self._create_saved_filter(board, users[0])
            self._create_attachment(cards, users[0])
            # ── #1570: the schema-fuzz job authenticates as users[1] (a plain
            # MEMBER). Give that user one card whose sub-resources it owns, so
            # the ownership-gated writes (DELETE card/comment/attachment) can
            # reach their success path instead of answering 403.
            self._create_member_fixture_card(board, users[1])
            # Last, once every card and fixture row exists (#1889).
            self._complete_demo_history(board, users)
            # Enough finished work per lane for a lane median on the Analytics
            # Swimlanes tab (#2759). After the #1889 pass, which these cards do
            # not need (their history is written complete), and deterministic,
            # so the random card corpus above is unchanged.
            n_history = add_analytics_history(
                board, key=board.name, actor=users[0], anchor=self._demo_site_anchor(), recent=6, older=2,
                assignees=users,
            )
            self.stdout.write(f"Seeded {n_history} finished history cards for Analytics.")

        if options["with_notifications"]:
            n_notifications = len(self._create_notifications(board, cards, users))
        else:
            n_notifications = 0

        if extra_boards:
            self._create_extra_boards(users[2], extra_boards)
            self.stdout.write(
                f"Seeded {extra_boards} extra boards owned by '{users[2].username}' "
                f"({extra_boards + 1} accessible boards)."
            )
            if options["assign_extra_board_cards"]:
                n_mine = assign_extra_board_cards(users[2], LOAD_TEST_EXTRA_BOARD_PREFIX)
                self.stdout.write(f"Assigned {n_mine} extra-board cards to '{users[2].username}'.")

        if aged_generations:
            self._create_aged_board(scale, aged_generations)
        if options["linked_boards"]:
            _, _, n_links = seed_linked_boards(ensure_analytics_user(), self._create_columns)
            self.stdout.write(f"Seeded the linked-board fixture: {n_links} card parent links.")
            _, _, n_cv = seed_children_view_boards(ensure_analytics_user(), self._create_columns)
            self.stdout.write(f"Seeded the children-view fixture: {n_cv} card parent links.")
            seed_reads_board(ensure_analytics_user(), self._create_columns)
            self.stdout.write("Seeded the feed and relations fixture.")
        if options["computed_values_board"]:
            _, n_defs = seed_computed_values_board(ensure_analytics_user(), self._create_columns)
            self.stdout.write(f"Seeded the computed-values fixture: {n_defs} definitions.")
        if options["move_preview_group"]:
            _, n_open = seed_move_preview_group(ensure_analytics_user(), self._create_columns)
            self.stdout.write(f"Seeded the move-preview fixture: {n_open} open assigned cards.")
        if options["share_link_board"]:
            _, n_moves = seed_share_link_board(ensure_analytics_user(), self._create_columns)
            self.stdout.write(f"Seeded the share-link fixture: {n_moves} movements.")
        if options["dimension_matrix_boards"]:
            seeded = seed_dimension_matrix_boards(ensure_analytics_user(), self._create_columns)
            sizes = ", ".join(str(n) for _board, n in seeded)
            self.stdout.write(f"Seeded the dimension matrix fixtures: boards of {sizes} cards.")
        if options["owned_checks_boards"]:
            _, checks_boards, n_plans = seed_owned_checks_boards(self._create_columns)
            self.stdout.write(
                f"Seeded the owned-checks fixture: {n_plans} checks on {len(checks_boards)} boards."
            )

        self.stdout.write(
            self.style.SUCCESS(
                f"Seeded '{board_name}': "
                f"{len(columns)} columns, {len(swimlanes)} swimlanes, "
                f"{len(labels)} labels, {len(cards)} cards "
                f"({n_archived} archived, {n_notifications} notifications)."
            )
        )

    # ── Hosted demo site (#1034) ───────────────────────────────────────────────

    def _reset_database(self):
        """Empty every table, then restore the one row the seed does not create.

        Why a whole-database flush rather than ``--wipe`` alone (#1180): the
        hosted demo's reset must end every session (sessions are
        database-backed, and the login page promises visitors they will be
        signed out) and must not leak rows across resets — ``--wipe`` deletes
        the seeded boards by name, which leaves sessions, ``BoardEvent`` rows
        (``board_id`` is deliberately not a foreign key) and anything a
        visitor created elsewhere. The retired Compose demo got the same
        effect from ``docker compose down -v``.

        ``flush`` re-runs post_migrate, which restores content types, the
        board templates and a placeholder Site. The Site's domain is what
        ``ensure_site_admin`` keeps in sync with SITE_DOMAIN at pod start, so
        it is re-applied here rather than left as example.com until the next
        backend restart.
        """
        call_command("flush", interactive=False, verbosity=0)
        Site.objects.update_or_create(
            id=settings.SITE_ID,
            defaults={"domain": os.environ.get("SITE_DOMAIN", "localhost:8000"), "name": "Visiban"},
        )
        self.stdout.write("Reset the database: every table emptied, every session ended.")

    def _seed_demo_site(self, options):
        """Seed the try.visiban.com boards and accounts.

        Never draws from ``random``: fully deterministic. The production
        guard already ran in ``_seed``, which creates no board of its own here.
        """
        # Every showcase board is created or imported as the demo admin, so a
        # board is the seed's only if that account owns it. Names like "Team
        # Board" are ordinary enough for anyone else to use (#2774).
        demo_boards = Board.objects.filter(owner__username=DEMO_SITE_USERS["admin"][0])
        if options["wipe"]:
            # delete_seed_boards, not a bare delete (#1889, #1636): the feed
            # records board.deleted for each board, so a re-seed without
            # --reset-database leaves no board's change feed without an end.
            delete_seed_boards(demo_boards.filter(
                name__in=[b["name"] for b in DEMO_SITE_BOARDS] + list(RETIRED_DEMO_SITE_BOARD_NAMES)
            ))
            # Board.group is SET_NULL, so deleting the boards leaves the groups
            # behind; delete the top group and its subgroups cascade (#3196).
            # Scoped to the demo admin like the boards, so another owner's
            # group of the same name survives.
            Group.objects.filter(
                name=DEMO_SITE_GROUP_TOP["name"], parent__isnull=True,
                owner__username=DEMO_SITE_USERS["admin"][0],
            ).delete()

        users = self._ensure_demo_site_users()
        self._lock_down_site_settings()
        # One instant for the whole run, passed down rather than re-read, so a
        # caller can date a board from a fixed day instead (#2774).
        anchor = self._demo_site_anchor()
        specs = []
        for spec in DEMO_SITE_BOARDS:
            if demo_boards.filter(name=spec["name"]).exists():
                self.stdout.write(
                    self.style.WARNING(f"'{spec['name']}' already exists — skipping. Use --wipe to recreate.")
                )
                continue
            specs.append(spec)
        seeded = self._seed_demo_site_boards(specs, users, anchor)
        self._create_demo_site_saved_filters(seeded, users["visitor"])
        n = self._create_demo_site_notifications(seeded, users, anchor)
        if n:
            self.stdout.write(self.style.SUCCESS(f"Seeded {n} notifications for the published visitor."))
        self._seed_demo_site_groups(users, demo_boards)
        connected.keep_overlay_board_first(seeded)

    def _seed_demo_site_boards(self, specs, users, anchor):
        """Create ``specs`` in order and connect them; return ``{name: (board, {title: card})}``.

        The one path to a demo board, shared by ``--demo-site`` and
        ``export_sample_boards`` (#3507): a sample is exported from the same
        rows the demo shows, so the two cannot differ except where
        ``_sample_export`` says so.
        """
        seeded = {}
        for spec in specs:
            board, cards = self._create_demo_site_board(spec, users, anchor)
            seeded[spec["name"]] = (board, cards)
            self.stdout.write(self.style.SUCCESS(f"Seeded '{spec['name']}': {len(cards)} cards."))
        # The flagship overlay board, the links between boards and the rest of the
        # activity vocabulary (#2598, #2599, #2607). Builds on the boards above.
        connected.seed_connected(self, seeded, users, anchor)
        # The overlay's stages are split into sub-columns by the connected layer,
        # after its spec and history are written, so its history cards get their
        # gate passes here (#2759).
        if connected.OVERLAY in seeded:
            add_history_gates(seeded[connected.OVERLAY][0], actor=users["admin"])
        return seeded

    def _seed_demo_site_groups(self, users, demo_boards):
        """Group the showcase boards under one tree (#3196).

        ``admin`` owns every group (ADMIN on the top one). The other demo
        accounts, ``visitor`` included, are plain MEMBERs of the top group only,
        so they reach every subgroup by inheritance and no admin-only group
        surface is offered to the published login. The per-board memberships
        stay: an explicit board role outranks a group-inherited one
        (``get_board_role``), so nothing the visitor could do before changes.
        No invite link is created: the one the default seed adds exists for
        schema-fuzz reachability and would be an unusable artifact here.
        Idempotent without --wipe (``get_or_create``); --wipe deletes the tree
        first. Memberships are written on a tree this method just created.
        """
        admin = users["admin"]
        top, _ = Group.objects.get_or_create(
            name=DEMO_SITE_GROUP_TOP["name"], parent=None, owner=admin,
            defaults={"description": DEMO_SITE_GROUP_TOP["description"]},
        )
        GroupMembership.objects.get_or_create(
            group=top, user=admin, defaults={"role": GroupMembership.Role.ADMIN},
        )
        for key, user in users.items():
            if key != "admin":
                GroupMembership.objects.get_or_create(
                    group=top, user=user, defaults={"role": GroupMembership.Role.MEMBER},
                )
        for spec in DEMO_SITE_SUBGROUPS:
            sub, _ = Group.objects.get_or_create(
                name=spec["name"], parent=top, owner=admin,
                defaults={"description": spec["description"]},
            )
            for label_name, color in spec["labels"]:
                GroupLabel.objects.get_or_create(group=sub, name=label_name, defaults={"color": color})
            demo_boards.filter(name__in=spec["boards"]).update(group=sub)

    def _ensure_demo_site_users(self):
        """Create/refresh the admin and member accounts; return {key: User}.

        Passwords are re-applied on every run so a rotated env value takes
        effect at the next nightly reset. Never printed or logged.
        """
        users = {}
        for key, (username, first, last, is_admin) in DEMO_SITE_USERS.items():
            if key == "visitor":
                # The one PUBLISHED account (#1179): SiteConfigView prints
                # exactly this pair, so seed from the same settings.
                username = settings.DEMO_LOGIN_USERNAME
                password = settings.DEMO_LOGIN_PASSWORD
            elif is_admin:
                password = settings.DEMO_ADMIN_PASSWORD
            else:
                password = settings.DEMO_MEMBER_PASSWORD
            # Lock the row, re-set the password and revoke the credentials issued
            # under the previous one in one transaction (#1600, Rule 3 in
            # docs/development/security-invariants.md). The visitor's password
            # is published, so a re-seed that kept an old PAT or DRF Token alive
            # would leave a credential the reset was meant to cut off; the same
            # step runs for every demo account.
            # require_password_change_after_admin_set is deliberately not used:
            # it would set must_change_password on the demo accounts,
            # including the visitor, who signs in with the published password.
            with transaction.atomic():
                user, created = User.objects.get_or_create(
                    username=username,
                    defaults={
                        "email": f"{username}@visiban.example",
                        "first_name": first,
                        "last_name": last,
                    },
                )
                user = lock_user_row(user)
                user.is_site_admin = is_admin
                user.set_password(password)
                # The published visitor (#1179) is seeded with the tour already
                # completed: finishing the tour saves via PATCH /api/v1/auth/me/,
                # which the demo fence refuses (it is not on DEMO_ALLOWED_WRITES), so
                # an auto-running tour would end every visitor's first minute on a
                # refusal toast. A visitor is evaluating the product, not onboarding
                # onto a team. The unpublished accounts keep the old behavior: reset
                # on every run, since --wipe deletes boards, not users, and an
                # account that finished the tour yesterday would otherwise never see
                # it again.
                user.has_completed_tour = key == "visitor"
                user.save()
                if not created:
                    # A new account has issued nothing to revoke.
                    user.personal_access_tokens.all().delete()
                    revoke_auth_token(user)
            users[key] = user
        return users

    @staticmethod
    def _demo_site_membership(key):
        """Membership fields for a demo-site account on a seeded board.

        The visitor (#1179) is a plain MEMBER — never ADMIN, and deliberately
        not a moderator. Editing the admin-created seeded cards is granted by
        the DEMO_MODE-gated carve-out in boards.permissions._is_demo_visitor
        instead, so the grant disappears the moment DEMO_MODE is off rather
        than persisting as a row in this database.
        """
        if key == "admin":
            return {"role": BoardMembership.Role.ADMIN}
        return {"role": BoardMembership.Role.MEMBER}

    def _lock_down_site_settings(self):
        """Uploads off, registration closed (#1179).

        Uploads would let the demo's domain host arbitrary files until the next
        reset, and self-registration is how a visitor would mint an account the
        seeder did not create. DemoModeMiddleware refuses both writes anyway;
        seeding the settings too makes the SPA hide the affordances instead of
        offering them and refusing.
        """
        setting = SiteSetting.get()
        setting.uploads_enabled = False
        setting.registration_mode = SiteSetting.RegistrationMode.CLOSED
        # SiteSetting.save() invalidates the cached reads of both values.
        setting.save()

    def _create_demo_site_board(self, spec, users, anchor):
        admin = users["admin"]
        board = Board.objects.create(
            name=spec["name"], description=spec["description"], owner=admin, staleness_threshold_days=7,
            # One board shows the Dense layout (#1889), where every badge and
            # the #1843 aging meter are on the card face; the rest keep the
            # Comfortable default a new board gets.
            card_density=spec.get("card_density", "comfortable"),
            # The parent tier of a connected pair (#2598); off everywhere else.
            cards_can_have_children=spec.get("cards_can_have_children", False),
        )
        for user_key, user in users.items():
            BoardMembership.objects.create(
                board=board, user=user, **self._demo_site_membership(user_key),
            )
        # A gallery board (#2774) carries its column limits and lane notes in
        # the spec; the showcase boards set limits through ``structure``.
        limits = spec.get("column_limits", {})
        columns = [
            Column.objects.create(
                board=board, position=i, name=name, color=color,
                allow_card_creation=(i == 0), is_done=is_done,
                wip_limit=limits.get(name, (None, None))[0], weight_limit=limits.get(name, (None, None))[1],
            )
            for i, (name, color, is_done) in enumerate(spec["columns"])
        ]
        notes = spec.get("swimlane_notes", {})
        lanes = [
            Swimlane.objects.create(board=board, position=i, name=name, color=color, notes=notes.get(name, ""))
            for i, (name, color) in enumerate(spec["swimlanes"])
        ]
        labels = {
            name: Label.objects.create(board=board, name=name, color=color)
            for name, color in spec["labels"]
        }

        cards = self._seed_spec_cards(
            board, spec["cards"], columns, lanes, labels, users, anchor, weights=spec.get("card_weights", {}),
            rework=spec.get("rework"),
        )
        self._add_demo_site_extras(board, spec, cards, lanes, users, anchor)
        self._add_demo_site_structure(board, spec, columns, cards, users, anchor)
        self._record_unmet_entries(board, columns, cards)
        self._record_check_history(board, cards, users, anchor)
        # Last, once each card is in its final state (#1889): every label,
        # weight, checklist item and comment it holds gets the activity the
        # API would have written for it.
        people = [u for key, u in users.items() if key != "visitor"]
        pickup = columns[0] if spec.get("assign_on_pickup") else None
        # A card behind one of the visitor's "assigned" notifications was the
        # visitor's first, assigned by the notification's actor, and has moved
        # on since: the API only notifies the person it assigns.
        assigned = {
            title: users[by] for board_name, title, kind, by in DEMO_SITE_VISITOR_NOTIFICATIONS
            if board_name == spec["name"] and kind == Notification.ActionType.ASSIGNED
        }
        for title, card in cards.items():
            if title in assigned:
                write_activity_trail(card, actors=people, earlier_assignee=users["visitor"],
                                     earlier_assigned_by=assigned[title], assigned_on_leaving=pickup)
            else:
                write_activity_trail(card, actors=people, assigned_on_leaving=pickup)
        # After the trail, so its generic rows do not describe these states twice.
        connected.add_card_states(spec, cards, users, anchor)
        self._add_demo_site_analytics_history(
            board, users, anchor, spec.get("rework"), spec.get("assign_on_pickup", False),
        )
        return board, cards

    @staticmethod
    def _add_demo_site_analytics_history(board, users, anchor, rework=None, assign_on_pickup=False):
        """Finished, archived cards for the Analytics tab (#2759), on every board (#2774).

        The cards a showcase board shows are too few to give a lane a verdict
        or a trend; this adds about 180 days of finished work behind them
        (see ``_analytics_history``). A board with one or two lanes gets it too.
        Written last, so the cards above keep their history.
        """
        # The visitor is every visitor at once, so it is never the assignee.
        people = [u for key, u in users.items() if key != "visitor"]
        add_analytics_history(
            board, key=board.name, actor=users["admin"], anchor=anchor, assignees=people,
            rework_column=rework["column"] if rework else None, assign_on_pickup=assign_on_pickup,
        )

    def _seed_spec_cards(self, board, card_specs, columns, lanes, labels, users, anchor, start_idx=0, weights=None,
                         rework=None):
        """Create cards from spec tuples with their history and comments; return ``{title: Card}``.

        Shared by the hand-built boards and the cards the overlay board gets on
        top of its imported sample (#2599). ``start_idx`` keeps the per-card
        mover and weight deterministic when cards are added to a board that
        already holds some. Does not write the activity trail: the caller does
        that last, once each card is in its final state. ``weights`` is the
        spec's ``card_weights`` (#2774): a card it names gets that weight, any
        other the deterministic one from its index. ``rework`` is the spec's
        ``rework`` (#3529): cards it does not name skip that column.
        """
        weights = weights or {}
        today = anchor.date()
        visitor_name = users["visitor"].username
        admin = users["admin"]
        positions = dict(
            Card.objects.filter(board=board).order_by().values_list("column").annotate(n=Count("id")).values_list("column", "n")
        )
        cards = {}
        for offset, (title, desc, col_i, lane_i, priority, assignee, label_names, comments,
                     last_moved, due_offset) in enumerate(card_specs):
            idx = start_idx + offset
            column, lane = columns[col_i], lanes[lane_i]
            pos = positions.get(column.id, 0)
            positions[column.id] = pos + 1
            card = Card.objects.create(
                board=board, column=column, swimlane=lane, title=title, description=desc,
                priority=priority, assignee=users[assignee] if assignee else None,
                # Explicit per card in _demo_site_data (#1363): overdue, due
                # today, upcoming and undated, never overdue in a Done column.
                due_date=(today + datetime.timedelta(days=due_offset)) if due_offset is not None else None,
                weight=weights.get(title, (idx % 5) + 1), position=pos, created_by=admin,
            )
            if label_names:
                card.labels.set([labels[n] for n in label_names])
            skipped = rework["column"] if rework and title not in rework["cards"] else None
            created_age = self._add_demo_site_history(card, columns, col_i, anchor, idx, last_moved, users, skipped)
            for c_i, (author, body, *written) in enumerate(comments):
                comment = CardComment.objects.create(
                    card=card, author=users[author], body=body.replace("{visitor}", visitor_name),
                )
                # The last comment lands on the day of the card's last move and
                # earlier ones a day apart before it, never before the card existed;
                # a comment that says how many days ago it was written keeps that (#3529).
                age = min(written[0] if written else last_moved + len(comments) - 1 - c_i, created_age)
                CardComment.objects.filter(pk=comment.pk).update(
                    created_at=anchor - datetime.timedelta(days=age)
                )
            cards[title] = card
        return cards

    def _add_demo_site_structure(self, board, spec, columns, cards, users, anchor):
        """1.3 board structure (#2597): limits, stages, tracks, field sets, entry requirements, health.

        Read from ``spec["structure"]`` (absent on a board that stays plain, so
        it is a no-op for the simple board). Some columns are over their limit on
        purpose (cards are written directly, so no limit blocks the seed). Everything is derived from the
        spec by name, so a typo raises KeyError at seed time.
        """
        structure = spec.get("structure")
        if not structure:
            return
        admin = users["admin"]
        by_name = {c.name: c for c in columns}
        last_moved = {card[0]: card[8] for card in spec["cards"]}

        def days_since_last_move(card):
            # A card the spec does not list (the overlay's imported sample)
            # is dated by its own last movement.
            if card.title in last_moved:
                return last_moved[card.title]
            moved_at = card.movements.order_by("-moved_at").values_list("moved_at", flat=True).first()
            return max(0, (anchor - moved_at).days)

        for col_name, (wip, weight) in structure["wip"].items():
            Column.objects.filter(pk=by_name[col_name].pk).update(wip_limit=wip, weight_limit=weight)

        # Per-lane WIP limits (#2599). The limit is on the account lane, not on the
        # account director: AD is a lane field, and a limit belongs to the lane.
        for lane_name, lane_wip in structure.get("lane_wip", {}).items():
            Swimlane.objects.filter(board=board, name=lane_name).update(wip_limit=lane_wip)

        # Stages split into sub-columns (#1102). A card sits in the sub-column
        # its ``gates_passed`` indexes, and each gate it passed leaves one
        # transition row, as a real move through the stage would.
        for col_name, names in structure["sub_columns"].items():
            column = by_name[col_name]
            subs = [SubColumn.objects.create(column=column, position=i, name=n) for i, n in enumerate(names)]
            stage_cards = sorted((c for c in cards.values() if c.column_id == column.pk), key=lambda c: c.pk)
            for card in stage_cards:
                passed = structure["placement"][col_name][card.title]
                Card.objects.filter(pk=card.pk).update(gates_passed=passed)
                for gate in range(1, passed + 1):
                    CardGateTransition.objects.create(
                        card=card, board=board, card_uid=card.uid, card_title=card.title, column=column,
                        column_name=column.name, column_uid=column.uid, sub_column_name=subs[gate].name,
                        sub_column_uid=subs[gate].uid, kind=CardGateTransition.Kind.PASS,
                        from_index=gate - 1, to_index=gate, actor=card.assignee or admin,
                        created_at=anchor - datetime.timedelta(days=days_since_last_move(card)),
                    )

        # Tracks (#1920): a dimension field bound to the stage it gates, with
        # the answer among each card's field values: the spec gives every card
        # its own, so it agrees with the rest of the card (#3507).
        definitions = {d.name: d for d in CustomFieldDefinition.objects.filter(board=board)}
        for col_name, dim_names in structure["tracks"].items():
            column = by_name[col_name]
            for pos, dim_name in enumerate(dim_names):
                StageTrack.objects.create(column=column, field_definition=definitions[dim_name], position=pos)

        # Field sets (#2570): display grouping only.
        for pos, (set_name, description, field_names) in enumerate(structure["field_sets"]):
            field_set = CustomFieldSet.objects.create(
                board=board, name=set_name, description=description, position=pos,
            )
            CustomFieldDefinition.objects.filter(
                pk__in=[definitions[n].pk for n in field_names]
            ).update(field_set=field_set)

        self._add_demo_site_entry_requirements(board, structure.get("entry_requirements", {}), by_name)

        status, note = structure["health"]
        changed_at = anchor - datetime.timedelta(days=2)
        BoardHealthChange.objects.create(
            board=board, from_status=None, to_status=status, changed_by=admin, changed_at=changed_at, note=note,
        )
        Board.objects.filter(pk=board.pk).update(
            health_status=status, health_status_changed_at=changed_at,
            health_status_changed_by=admin, health_status_note=note,
        )
        self._seed_demo_lane_health(board, admin, anchor, structure.get("lane_health", {}))

    @staticmethod
    def _seed_demo_lane_health(board, admin, anchor, spec):
        """Lane health history for the demo (#3052).

        ``spec`` is the structure's ``lane_health``: ``{lane name: [(from, to,
        days before the anchor, note), ...]}``, oldest first, the last row the
        pin. A board whose structure defines none gets no lane history, so one
        board's domain text never lands on another's lanes. Written directly,
        not through the importer: history is never imported or exported
        (attribution must not be forgeable).
        """
        for lane in board.swimlanes.filter(name__in=list(spec)):
            rows = spec[lane.name]
            for from_status, to_status, days, note in rows:
                SwimlaneHealthChange.objects.create(
                    swimlane=lane, from_status=from_status, to_status=to_status, changed_by=admin,
                    changed_at=anchor - datetime.timedelta(days=days), note=note,
                )
            _, status, days, note = rows[-1]
            Swimlane.objects.filter(pk=lane.pk).update(
                health_status=status, health_status_changed_at=anchor - datetime.timedelta(days=days),
                health_status_changed_by=admin, health_status_note=note,
            )

    @staticmethod
    def _add_demo_site_entry_requirements(board, spec, columns_by_name):
        """Column entry requirements (#1923), written directly (#2599).

        ``spec`` is ``{column: (enforcement, [(field or field set name, operator,
        operand), ...])}``; ``set_complete`` names a field set, every other
        operator a field. The seed is exempt from enforcement like an import
        (Rule 14), so cards already placed are not re-checked; each row is
        still held to the operators its field type accepts, so a typo or an
        operator the API would refuse fails the seed instead of the demo.
        """
        from boards.services.entry_requirements import operators_for

        definitions = {d.name: d for d in CustomFieldDefinition.objects.filter(board=board)}
        field_sets = {s.name: s for s in CustomFieldSet.objects.filter(board=board)}
        Op = ColumnEntryRequirement.Operator
        for col_name, (enforcement, rows) in spec.items():
            column = columns_by_name[col_name]
            if len(rows) > ColumnEntryRequirement.MAX_PER_COLUMN:
                raise CommandError(f"{board.name} / {col_name}: too many entry requirements")
            requirements = []
            for pos, (target, operator, operand) in enumerate(rows):
                if operator == Op.SET_COMPLETE:
                    requirements.append(ColumnEntryRequirement(
                        column=column, field_set=field_sets[target], operator=operator, position=pos,
                    ))
                    continue
                definition = definitions[target]
                if operator not in operators_for(definition.field_type, is_dimension=definition.is_dimension):
                    raise CommandError(f"{board.name} / {col_name}: {target!r} does not accept {operator!r}")
                requirements.append(ColumnEntryRequirement(
                    column=column, field_definition=definition, operator=operator,
                    operand=operand, position=pos,
                ))
            ColumnEntryRequirement.objects.bulk_create(requirements)
            Column.objects.filter(pk=column.pk).update(entry_enforcement=enforcement)
            column.entry_enforcement = enforcement

    @staticmethod
    def _record_unmet_entries(board, columns, cards):
        """Give each card the entry record its column's requirements would have left (#3507).

        Every active card that entered the column is checked, on its last move
        into it, whether or not it has moved on since. A Warn column records
        what the card was missing on that move; a Block column would have
        refused it, so a card that does not meet one is a mistake in the spec
        and fails the seed, unless it was forced in with an override. The unmet
        lists come from the evaluator a real move uses.

        A card still lacks a value it never had, but a number moves with the
        deal: a lost deal is at 0% now and was not when it entered Commit. So a
        card that has left the column is not judged on a comparison.
        """
        from boards.services.entry_requirements import unmet_requirements

        Enforcement = Column.EntryEnforcement
        Op = ColumnEntryRequirement.Operator
        comparisons = {Op.GT, Op.GTE, Op.LT, Op.LTE}
        forced = set(CardOverride.objects.filter(
            board_id=board.pk, kind=CardOverride.Kind.ENTRY_REQUIREMENTS,
        ).values_list("card_id", "column_id"))
        for column in columns:
            if not column.entry_requirements.exists():
                continue
            entries = {
                move.card_id: move for move in CardMovement.objects.filter(
                    card__board=board, to_column=column, movement_type=CardMovement.MovementType.MOVE,
                ).order_by("moved_at", "id")
            }
            for card in cards.values():
                movement, here = entries.get(card.pk), card.column_id == column.pk
                if card.archived_at is not None or not (here or movement):
                    continue
                unmet = [
                    item for item in unmet_requirements(column=column, card=card, swimlane_id=card.swimlane_id)
                    if here or item["operator"] not in comparisons
                ]
                if not unmet or (card.pk, column.pk) in forced:
                    continue
                if column.entry_enforcement == Enforcement.BLOCK:
                    raise CommandError(f"{board.name} / {column.name}: {card.title!r} does not meet a blocking requirement")
                if movement is None:
                    raise CommandError(f"{board.name} / {column.name}: {card.title!r} has no move into its column")
                CardMovement.objects.filter(pk=movement.pk).update(entry_unmet=unmet)

    @staticmethod
    def _record_check_history(board, cards, users, anchor):
        """Date each check's answer, and write the history row that goes with it (#3507).

        The row is the one ``apply_custom_field_values`` writes, and the value's
        ``value_changed_at`` is its time, as there. It falls halfway through the
        card's first stay in a column that shows the check, which is when
        somebody answers it; an answer given ahead of that stage (a Product
        Roadmap feature with its design review done) falls in the card's stay in
        the column it is in now. Check values only: the board's other fields are
        part of the card as it was made up.
        """
        columns_of = {}
        for column_id, field_id in StageTrack.objects.filter(column__board=board).values_list("column_id", "field_definition_id"):
            columns_of.setdefault(field_id, set()).add(column_id)
        by_id = {card.pk: card for card in cards.values() if card.archived_at is None}
        moves = {}
        for card_id, to_column_id, at in CardMovement.objects.filter(card_id__in=by_id).order_by("moved_at", "id").values_list(
            "card_id", "to_column_id", "moved_at",
        ):
            moves.setdefault(card_id, []).append((to_column_id, at))
        values = list(
            CustomFieldValue.objects.filter(card_id__in=by_id, field_definition_id__in=columns_of)
            .select_related("field_definition").order_by("card_id", "field_definition__position")
        )
        rows = []
        for value in values:
            card, path = by_id[value.card_id], moves[value.card_id]
            i = next(
                (i for i, (column_id, _at) in enumerate(path) if column_id in columns_of[value.field_definition_id]),
                len(path) - 1,
            )
            arrived = path[i][1]
            left = path[i + 1][1] if i + 1 < len(path) else anchor
            value.value_changed_at = arrived + (left - arrived) / 2
            rows.append(CardActivity(
                card=card, event_type=CardActivity.EventType.CUSTOM_FIELD_CHANGED, from_value="", to_value=value.value,
                actor=card.assignee or users["admin"], item_text=value.field_definition.name,
            ))
        CustomFieldValue.objects.bulk_update(values, ["value_changed_at"])
        # created_at is auto_now_add, so it is set after the insert.
        for value, row in zip(values, CardActivity.objects.bulk_create(rows)):
            row.created_at = value.value_changed_at
        CardActivity.objects.bulk_update(rows, ["created_at"])

    @staticmethod
    def _demo_site_anchor():
        """Today's midnight (UTC): the instant every demo-site age counts back from.

        The UTC date (timezone.now() is UTC-aware) rather than date.today():
        the host's local date can run a day ahead of UTC, which would put the
        anchor — and every "0 days ago" move and notification — in the future.
        """
        today = timezone.now().date()
        return datetime.datetime(today.year, today.month, today.day, tzinfo=datetime.timezone.utc)

    def _add_demo_site_history(self, card, columns, col_i, anchor, idx, last_moved, users, skipped=None):
        """Backdated creation + one movement per stage the card has passed.

        Every card gets a creation movement so the History tab is never empty,
        and the card is dated to it. Deterministic offsets: the most recent
        movement lands exactly ``last_moved`` days before ``anchor`` — that one
        value drives the staleness tint, so it is authored per card (#1363);
        the earlier stages are spaced back from it by a 3-6 day dwell.
        ``skipped`` names a column the card did not pass on its way (#3529).
        Returns the card's age in days (its creation).
        """
        # The visitor is excluded: it is every visitor at once, so seeded
        # history attributed to it would read as the current visitor's moves.
        people = [u for key, u in users.items() if key != "visitor"]
        mover = people[idx % len(people)]
        lane = card.swimlane
        dwell = 3 + idx % 4
        # A card does not pass through a lost-type outcome, or through another
        # outcome on its way to one (#2774): a Denied card was never Approved.
        ends_lost = columns[col_i].is_done and _LOST_OUTCOME_RE.search(columns[col_i].name)
        path = [
            column for i, column in enumerate(columns[: col_i + 1])
            if i in (0, col_i) or not (
                column.name == skipped or column.is_done and (ends_lost or _LOST_OUTCOME_RE.search(column.name))
            )
        ]
        steps = len(path) - 1
        created_age = last_moved + dwell * steps
        # Created by its creator (the admin, who owns every seeded card), then
        # moved along by the card's mover.
        record_creation(card, column=columns[0], swimlane=lane, actor=card.created_by,
                        at=anchor - datetime.timedelta(days=created_age))
        for step in range(steps):
            record_move(
                card, src=path[step], dst=path[step + 1], swimlane=lane, actor=mover,
                at=anchor - datetime.timedelta(days=last_moved + dwell * (steps - 1 - step)),
            )
        return created_age

    def _add_demo_site_extras(self, board, spec, cards, lanes, users, anchor):
        """Custom fields, row fields, checklists, relations and MR/PR links (#1363).

        Everything is read from the board spec, so a typo in a card title or
        field name raises a KeyError at seed time (and in the tests) instead of
        silently seeding less than the demo promises.
        """
        admin = users["admin"]
        definitions = {}
        for pos, (name, field_type, choices, show_on_card, help_text, *display) in enumerate(spec["card_fields"]):
            definitions[name] = CustomFieldDefinition.objects.create(
                board=board, name=name, field_type=field_type, choices_json=list(choices),
                position=pos, show_on_card=show_on_card, help_text=help_text,
                **(display[0] if display else {}),
            )
        for title, values in spec["card_field_values"].items():
            for name, value in values.items():
                definition = definitions[name]
                CustomFieldValue.objects.create(
                    card=cards[title], field_definition=definition,
                    value=self._demo_site_field_value(definition, value, anchor.date()),
                )

        # Same shape as _create_swimlane_custom_fields on the generic board: a
        # public field everyone sees plus an admin-only one, so both visibility
        # modes are on show. Row fields the visitor must see (#1389) carry
        # is_admin_only=False explicitly: the model default is True.
        row_definitions = {}
        for pos, (name, field_type, choices, show_on_row, admin_only, help_text, *display) in enumerate(
            spec["swimlane_fields"]
        ):
            row_definitions[name] = SwimlaneCustomFieldDefinition.objects.create(
                board=board, name=name, field_type=field_type, choices_json=list(choices),
                position=pos, show_on_row=show_on_row, is_admin_only=admin_only, help_text=help_text,
                **(display[0] if display else {}),
            )
        lanes_by_name = {lane.name: lane for lane in lanes}
        for lane_name, values in spec["swimlane_field_values"].items():
            for name, value in values.items():
                definition = row_definitions[name]
                SwimlaneCustomFieldValue.objects.create(
                    swimlane=lanes_by_name[lane_name], field_definition=definition,
                    value=self._demo_site_field_value(definition, value, anchor.date()),
                )

        for title, items in spec["checklists"].items():
            card = cards[title]
            for pos, (text, checked) in enumerate(items):
                CardChecklist.objects.create(
                    card=card, text=text, is_checked=checked, position=pos,
                    created_by=card.assignee or admin,
                )

        for from_title, relation_type, to_title in spec["relations"]:
            low, high = cards[from_title], cards[to_title]
            # Symmetric types are stored with the lower card id first, the
            # same normalization CardRelationSerializer applies, so the seeded
            # rows look exactly like ones created through the API.
            if relation_type in CardRelation.SYMMETRIC_TYPES and low.pk > high.pk:
                low, high = high, low
            # Only a hand-built board gets here (_create_demo_site_board); an
            # imported sample keeps the sample's own relations (#1448) and
            # never runs these extras, so no pair pre-exists. get_or_create
            # only keeps a spec that lists a pair twice (in either order, for
            # a symmetric type) from failing the reset on unique_together.
            CardRelation.objects.get_or_create(
                from_card=low, to_card=high, relation_type=relation_type,
                defaults={"created_by": low.assignee or admin},
            )

        for title, (provider, ref, url) in spec["external_refs"].items():
            link = CardExternalRef(card=cards[title], provider=provider, ref=ref, url=url)
            # The model's docstring: writers outside the API must run the field
            # validators themselves.
            link.full_clean()
            link.save()

    @staticmethod
    def _demo_site_field_value(definition, value, today):
        """Return the stored form of one spec value, validated like an API write.

        Runs the API's own normalizer (#1389) so a URL, number, date or
        multi-select value the API would refuse fails the seed instead of
        reaching the demo, and a multi-select list is stored in its canonical
        JSON encoding. A ``days_from_today(n)`` marker becomes an ISO date
        relative to ``today``, the anchor's date.
        """
        if isinstance(value, tuple) and value[:1] == ("days_from_today",):
            value = (today + datetime.timedelta(days=value[1])).isoformat()
        try:
            return _normalize_custom_field_value(definition, value)
        except DRFValidationError as exc:
            raise CommandError(f"Demo field {definition.name!r} rejects {value!r}: {exc.detail}") from None

    def _create_demo_site_saved_filters(self, seeded, visitor):
        """Give the published visitor a few saved filters worth trying (#1889).

        Saved filters are private to their owner, so a filter only the admin
        owned would be invisible to every visitor. Creating one is a write the
        demo fence refuses, so these are the visitor's whole list, and the
        reset restores them. A filter is a view preference, not authored
        content, so this does not break the rule that nothing seeded is
        credited to the visitor.
        """
        for board_name, name, state in DEMO_SITE_SAVED_FILTERS:
            if board_name not in seeded:
                continue  # board skipped (already existed without --wipe)
            board, _cards = seeded[board_name]
            labels = dict(board.labels.values_list("name", "pk"))
            state_json = {
                "search": state.get("search", ""), "assigneeIds": [],
                "labelIds": [labels[n] for n in state.get("labels", [])],
                "priorities": state.get("priorities", []), "dueDate": state.get("dueDate"),
            }
            # Validated as the saved-filter endpoint validates it, so a shape
            # the SPA cannot load fails the seed instead of reaching the demo.
            try:
                state_json = SavedFilterSerializer().validate_state_json(state_json)
            except DRFValidationError as exc:
                raise CommandError(f"Demo saved filter {name!r} is invalid: {exc.detail}") from None
            SavedFilter.objects.create(user=visitor, board=board, name=name, state_json=state_json)

    def _create_demo_site_notifications(self, seeded, users, anchor):
        """Seed the published visitor's inbox (#1363); return the row count.

        Every actor and timestamp is derived from the seeded card (see the
        VISITOR_NOTIFICATIONS docstring), so a notification can never disagree
        with the card it points at. The actor is never the visitor: the product
        does not notify anyone about their own action.
        """
        visitor = users["visitor"]
        ActionType = Notification.ActionType
        count = 0
        for board_name, title, action_type, assigned_by in DEMO_SITE_VISITOR_NOTIFICATIONS:
            if board_name not in seeded:
                continue  # board skipped (already existed without --wipe)
            board, cards = seeded[board_name]
            card = cards[title]
            last_move = card.movements.order_by("-moved_at").first()
            if action_type == ActionType.MENTIONED:
                mention = f"@{visitor.username}"
                comment = next(c for c in card.comments.order_by("created_at") if mention in c.body)
                actor, at = comment.author, comment.created_at
                verb = quoted_card_verb(f"{actor.username} mentioned you in", card.title)
            elif action_type == ActionType.COMMENT_ADDED:
                comment = card.comments.order_by("-created_at").first()
                actor, at = comment.author, comment.created_at
                verb = quoted_card_verb(f"{actor.username} commented on", card.title)
            elif action_type == ActionType.CARD_MOVED:
                actor, at = last_move.moved_by, last_move.moved_at
                verb = f"{actor.username} moved \"{card.title}\" to {last_move.to_column_name}"
            elif action_type == ActionType.ASSIGNED:
                # The assignment the card's history records (#1889).
                change = card.activities.get(
                    event_type=CardActivity.EventType.ASSIGNEE_CHANGE, to_value=visitor.username,
                )
                actor, at = change.actor, change.created_at
                verb = f"You were assigned to \"{card.title}\""
            elif action_type == ActionType.STALE:
                actor, at = None, anchor
                days = (anchor - last_move.moved_at).days
                verb = f"\"{card.title}\" has been in {card.column.name} for {days} days (board: {board.name})"
            elif action_type == ActionType.DUE_SOON:
                actor, at = None, anchor
                verb = f'"{card.title}" is due soon'
            else:
                raise CommandError(f"Unsupported demo notification type {action_type!r}.")
            if actor is not None and actor.pk == visitor.pk:
                raise CommandError(f"Demo notification on {title!r} would credit the visitor's own action.")
            notification = Notification.objects.create(
                recipient=visitor, actor=actor, action_type=action_type, verb=verb,
                card=card, board=board, read=False,
                # Every demo mention is found in a comment above (#2203).
                mention_source=(
                    Notification.MentionSource.COMMENT if action_type == ActionType.MENTIONED else None
                ),
            )
            # auto_now_add ignores a value passed to create().
            Notification.objects.filter(pk=notification.pk).update(created_at=at)
            count += 1
        return count

    # ── Private helpers ────────────────────────────────────────────────────────

    def _ensure_demo_users(self):
        users = []
        for u in DEMO_USERS:
            user, created = User.objects.get_or_create(
                username=u["username"],
                defaults={
                    "email": u["email"],
                    "first_name": u["first_name"],
                    "last_name": u["last_name"],
                },
            )
            if created:
                # Demo accounts are not for login — password intentionally unusable.
                user.set_unusable_password()
                user.save()
            users.append(user)
        return users

    def _create_board(self, owner, board_name=BOARD_NAME):
        return Board.objects.create(
            name=board_name,
            description=(
                "Demo board pre-loaded with realistic data for product demos, "
                "sales calls, and integration testing."
                if board_name == BOARD_NAME
                else "Large fixture board for the nightly load-test job (#1082). "
                "Not for demos — regenerated fresh in an ephemeral CI database "
                "on every run."
            ),
            owner=owner,
            staleness_threshold_days=7,
        )

    def _create_columns(self, board):
        cols = []
        for i, c in enumerate(COLUMNS):
            cols.append(Column.objects.create(board=board, position=i, **c))
        return cols

    def _create_swimlanes(self, board, scale=1):
        """Create `scale` replicas of SWIMLANES so a large fixture (#1082) has

        proportionally more rows to spread cards across, instead of stuffing an
        unrealistic card count into 10 swimlanes. scale=1 (the default) creates
        exactly SWIMLANES with no name suffix, unchanged from every prior
        release.
        """
        lanes = []
        position = 0
        for replica in range(scale):
            for s in SWIMLANES:
                data = dict(s)
                if replica > 0:
                    # Swimlane names are unique-per-board in the UI; suffix
                    # replicas so multiple copies of "Acme Corp" etc. don't
                    # collide. Replica 0 is untouched — see docstring above.
                    data["name"] = f"{s['name']} ({replica + 1})"
                lanes.append(Swimlane.objects.create(board=board, position=position, **data))
                position += 1
        return lanes

    def _create_swimlane_custom_fields(self, board, lanes):
        """Seed the row field schema and a value per lane (#1140).

        Two definitions rather than one, and deliberately one of each
        visibility: the admin-only default is what the schemathesis fuzz job
        and any manual poke at the API will meet first, and a demo board with
        only admin-only fields would look empty to every non-admin viewer.
        """
        region = SwimlaneCustomFieldDefinition.objects.create(
            board=board, name="Region", field_type="dropdown",
            choices_json=["EMEA", "AMER", "APAC"], position=0,
            show_on_row=True, is_admin_only=False,
            help_text="Sales region for this account",
        )
        owner = SwimlaneCustomFieldDefinition.objects.create(
            board=board, name="Account owner", field_type="text", position=1,
            show_on_row=True, is_admin_only=True,
        )
        regions = ["EMEA", "AMER", "APAC"]
        owners = ["J. Rivera", "P. Okafor", "L. Nakamura", "S. Brandt"]
        for i, lane in enumerate(lanes):
            SwimlaneCustomFieldValue.objects.create(
                swimlane=lane, field_definition=region, value=regions[i % len(regions)]
            )
            SwimlaneCustomFieldValue.objects.create(
                swimlane=lane, field_definition=owner, value=owners[i % len(owners)]
            )

    def _create_labels(self, board):
        return [Label.objects.create(board=board, **lbl) for lbl in LABELS]

    def _add_members(self, board, users):
        BoardMembership.objects.create(board=board, user=users[0], role=BoardMembership.Role.ADMIN)
        for user in users[1:]:
            BoardMembership.objects.create(board=board, user=user, role=BoardMembership.Role.MEMBER)

    def _add_load_test_members(self, board, total=LOAD_TEST_MEMBER_COUNT):
        """Pad the --scale board up to ``total`` members (#1723).

        Board-list latency used to scale with members x cards (two multi-valued
        joins multiplying), which a 5-member fixture could not expose. Fillers
        are plain MEMBERs with unusable passwords, created only for --scale > 1
        so the default demo board is unchanged. They are deliberately NOT added
        to the ``users`` list the card generator draws from, so the seeded card
        corpus is identical to before.
        """
        existing = board.memberships.count()
        extra = max(0, total - existing)
        if not extra:
            return
        fillers = []
        for i in range(1, extra + 1):
            f = User(
                username=f"loadtest{i:02d}",
                email=f"loadtest{i:02d}@visiban.example",
                first_name="Load",
                last_name=f"Tester {i}",
            )
            f.set_unusable_password()
            fillers.append(f)
        User.objects.bulk_create(fillers, ignore_conflicts=True)
        names = [f.username for f in fillers]
        BoardMembership.objects.bulk_create(
            [
                BoardMembership(board=board, user=u, role=BoardMembership.Role.MEMBER)
                for u in User.objects.filter(username__in=names)
            ],
            ignore_conflicts=True,
        )

    def _create_aged_board(self, scale, generations):
        """Seed the aged board (#2430): the load-test board's shape plus archived generations.

        Runs after every other step and reseeds ``random`` from its own key, so
        the main fixture's seeded stream, and so every committed budget derived
        from it, is untouched. The board has one member, the analytics user, so
        no demo user's accessible-board set (and with it the ``card_search``
        plans) changes.
        """
        random.seed(f"aged-board-{scale}")
        owner = ensure_analytics_user()
        board = self._create_board(owner, LOAD_TEST_AGED_BOARD_NAME)
        BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
        columns = self._create_columns(board)
        swimlanes = self._create_swimlanes(board, scale)
        labels = self._create_labels(board)
        cards = self._create_cards(board, columns, swimlanes, labels, self._ensure_demo_users())
        anchor = datetime.datetime(
            self._movement_anchor.year, self._movement_anchor.month, self._movement_anchor.day,
            tzinfo=datetime.timezone.utc,
        )
        n_cards, n_moves = copy_archived_generations(board, generations, anchor)
        self.stdout.write(
            f"Seeded '{LOAD_TEST_AGED_BOARD_NAME}': {len(cards)} active cards plus "
            f"{n_cards} archived over {generations} generations ({n_moves} copied movements)."
        )

    def _create_extra_boards(self, owner, count):
        """Create ``count`` small boards owned by ``owner`` (#1810).

        The card list filters on a literal list of the caller's accessible board
        ids, and PostgreSQL plans that differently with one id (walk the
        board/updated index, stop at the first page) than with many (scan the
        matching cards and sort). The nightly load test needs a user on the
        many-board side. The owner is demo3, not demo1 or demo2: demo1's board
        list is the board_list scenario and demo2 is the one-board user, so
        giving either extra boards would silently change a committed scenario.

        Uses its own Random so the main fixture's seeded stream is untouched,
        and runs after every other seeding step for the same reason.
        """
        rng = random.Random(f"extra-boards-{count}")
        for i in range(1, count + 1):
            board = Board.objects.create(
                name=f"{LOAD_TEST_EXTRA_BOARD_PREFIX} {i:03d}",
                description="Extra board for the nightly load test's multi-board scenario (#1810).",
                owner=owner,
                staleness_threshold_days=7,
            )
            BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
            columns = self._create_columns(board)
            lane = Swimlane.objects.create(board=board, position=0, **SWIMLANES[0])
            for pos in range(LOAD_TEST_EXTRA_BOARD_CARDS):
                Card.objects.create(
                    board=board,
                    column=columns[0],
                    swimlane=lane,
                    title=rng.choice(CARD_TITLES),
                    description=rng.choice(CARD_DESCRIPTIONS),
                    position=pos,
                    created_by=owner,
                )

    @staticmethod
    def _due_date_anchor():
        """Today (UTC): the date every card due date is an offset from.

        Why not a fixed date: the Helm reset CronJob reseeds try.visiban.com
        hourly, and a constant anchor regenerated the same deadlines around that
        constant, so the demo read as overdue as the calendar moved on (#1948).
        --seed determinism is about titles, layout and the random draws, which
        are unchanged: only the base date moves, so the day-offsets are stable.
        The UTC date matches the demo-site anchor and avoids a host-local date
        that runs ahead of UTC.
        """
        return timezone.now().date()

    def _create_cards(self, board, columns, swimlanes, labels, users):
        today = self._due_date_anchor()
        titles = list(CARD_TITLES)
        random.shuffle(titles)

        pipeline = list(columns)  # Backlog → To Do → Doing → Review → Done
        cards = []
        title_idx = 0
        col_positions = {c.id: 0 for c in columns}

        for swimlane in swimlanes:
            n_cards = random.randint(11, 13)

            for _ in range(n_cards):
                if title_idx < len(titles):
                    # Corpus not yet exhausted: unique title, unchanged from
                    # every prior release (scale=1 never reaches the else
                    # branch — 10 swimlanes x <=13 cards < len(titles) — so
                    # the seeded corpus is unchanged).
                    title = titles[title_idx]
                else:
                    # Large-fixture (--scale > 1) corpus exhaustion: cycle the
                    # corpus with a numeric suffix rather than breaking early,
                    # so a --scale N run reaches its intended card count
                    # instead of silently truncating at len(titles) cards.
                    title = f"{titles[title_idx % len(titles)]} (#{title_idx})"
                title_idx += 1

                description = random.choice(CARD_DESCRIPTIONS)
                priority = random.choices(
                    ["low", "medium", "high", "urgent"],
                    weights=[15, 40, 30, 15],
                )[0]

                # Due dates: 20% overdue, 30% no date, 50% near-term future
                due_roll = random.random()
                if due_roll < 0.20:
                    due_date = today - datetime.timedelta(days=random.randint(1, 30))
                elif due_roll < 0.50:
                    due_date = None
                else:
                    due_date = today + datetime.timedelta(days=random.randint(1, 30))

                # Weight distribution toward Backlog and Done
                current_col = random.choices(columns, weights=[25, 20, 20, 15, 20])[0]
                assignee = random.choice([None] + users)

                card = Card.objects.create(
                    board=board,
                    column=current_col,
                    swimlane=swimlane,
                    title=title,
                    description=description,
                    priority=priority,
                    assignee=assignee,
                    due_date=due_date,
                    weight=random.randint(1, 8),
                    position=col_positions[current_col.id],
                    created_by=random.choice(users),
                )
                col_positions[current_col.id] += 1

                n_labels = random.choices([0, 1, 2], weights=[40, 40, 20])[0]
                if n_labels:
                    card.labels.set(random.sample(labels, n_labels))

                # Checklist: ~40% of cards
                if random.random() < 0.40:
                    items = random.choice(CHECKLIST_SETS)
                    n_items = random.randint(2, min(5, len(items)))
                    for pos, text in enumerate(items[:n_items]):
                        CardChecklist.objects.create(
                            card=card,
                            text=text,
                            is_checked=random.random() < 0.5,
                            position=pos,
                        )

                # Comments: ~60% of cards
                if random.random() < 0.60:
                    n_comments = random.randint(1, 3)
                    for body in random.sample(COMMENT_BODIES, min(n_comments, len(COMMENT_BODIES))):
                        comment = CardComment.objects.create(
                            card=card,
                            author=random.choice(users),
                            body=body,
                        )
                        anchor = datetime.datetime(
                            self._movement_anchor.year, self._movement_anchor.month, self._movement_anchor.day,
                            tzinfo=datetime.timezone.utc,
                        )
                        comment_at = anchor - datetime.timedelta(days=random.randint(1, 60))
                        CardComment.objects.filter(pk=comment.pk).update(created_at=comment_at)

                # Movement history for cards not in Backlog
                self._add_movement_history(card, current_col, pipeline, users)

                # Activity records: ~30% of cards. On the demo board the
                # draws are still made, so the seeded corpus stays what it has
                # always been, but nothing is written: _complete_demo_history
                # writes the card's whole trail once the board is finished
                # (#1889). The --scale load-test board keeps the old rows: its
                # timeline budget was measured with them.
                if random.random() < 0.30:
                    self._add_activity(card, users, write=board.name != BOARD_NAME)

                cards.append(card)

        return cards

    def _add_movement_history(self, card, current_col, pipeline, users):
        """
        Simulate the card having progressed through pipeline stages to reach its
        current column. Cards in Backlog (index 0) are new and get no history.
        Each stage transition gets a backdated CardMovement record.

        auto_now_add=True ignores explicit values at create time, so moved_at is
        back-filled with update() after creation.

        Date anchoring: movements are calculated relative to self._movement_anchor
        (today), so analytics windows stay fresh.

        Spread: each stage occupies 5–18 days so that:
          - cards in mid-pipeline show realistic dwell times across a 30–90 day window
          - ~half the active cards have their last movement >7 days ago, populating
            the stalled-cards list in the analytics endpoint
        """
        col_idx = pipeline.index(current_col)

        # Anchor movements to self._movement_anchor (today) so
        # analytics windows stay fresh.
        anchor = datetime.datetime(
            self._movement_anchor.year,
            self._movement_anchor.month,
            self._movement_anchor.day,
            tzinfo=datetime.timezone.utc,
        )
        # Build cumulative days_ago from the anchor working backwards through stages.
        # Each stage takes 5–18 days; the most-recent transition lands 3–10 days
        # before the anchor so roughly half of active cards appear stalled.
        cumulative_days = random.randint(3, 10)
        stage_offsets = []
        for _ in range(col_idx):
            stage_offsets.append(cumulative_days)
            cumulative_days += random.randint(5, 18)
        # stage_offsets[0] = days_ago for the most recent transition, so reverse
        # so that i=0 corresponds to the earliest (largest days_ago) transition.
        stage_offsets.reverse()

        # Always create a "card created" movement (from_column=None) so that
        # the History tab is never empty — even for cards still in Backlog.
        created_days_ago = (
            cumulative_days + random.randint(5, 15) if col_idx > 0 else random.randint(10, 60)
        )
        created_at = anchor - datetime.timedelta(days=created_days_ago)
        mv = CardMovement.objects.create(
            card=card,
            from_column=None,
            to_column=pipeline[0],
            from_swimlane=None,
            to_swimlane=card.swimlane,
            from_column_name="",
            to_column_name=pipeline[0].name,
            from_column_uid="",
            to_column_uid=pipeline[0].uid,
            from_swimlane_name="",
            to_swimlane_name=card.swimlane.name,
            from_swimlane_uid="",
            to_swimlane_uid=card.swimlane.uid,
            moved_by=random.choice(users),
            notes=CREATED_NOTE,
        )
        CardMovement.objects.filter(pk=mv.pk).update(moved_at=created_at)

        for i in range(col_idx):
            from_col = pipeline[i]
            to_col = pipeline[i + 1]
            moved_at = anchor - datetime.timedelta(days=stage_offsets[i])

            mv = CardMovement.objects.create(
                card=card,
                from_column=from_col,
                to_column=to_col,
                from_swimlane=card.swimlane,
                to_swimlane=card.swimlane,
                from_column_name=from_col.name,
                to_column_name=to_col.name,
                from_column_uid=from_col.uid,
                to_column_uid=to_col.uid,
                from_swimlane_name=card.swimlane.name,
                to_swimlane_name=card.swimlane.name,
                from_swimlane_uid=card.swimlane.uid,
                to_swimlane_uid=card.swimlane.uid,
                moved_by=random.choice(users),
                notes="",
            )
            # Back-fill moved_at; auto_now_add=True ignores values at create time.
            CardMovement.objects.filter(pk=mv.pk).update(moved_at=moved_at)

        if getattr(self, "_deep_history", False) and col_idx > 0:
            self._add_rework_movements(card, pipeline, users, created_at)

    REWORK_MOVEMENTS = 10

    def _add_rework_movements(self, card, pipeline, users, created_at):
        """Add ``REWORK_MOVEMENTS`` back-and-forth moves right after creation.

        Real cards accumulate ~10+ lifetime movements (rework, re-triage), and
        a read that loads the whole history per card is invisible to
        query-count guards (#1883). The nightly load test seeds this depth so
        a regression back to loading every movement shows up as latency. The
        moves are dated hours after creation, which is always earlier than the
        first real stage transition, so ``last_moved_at`` and the card's
        current column are unchanged. No randomness is consumed, so the rest
        of the seeded fixture is identical to a run without this.
        """
        first, second = pipeline[0], pipeline[1]
        for i in range(self.REWORK_MOVEMENTS):
            from_col, to_col = (first, second) if i % 2 == 0 else (second, first)
            mv = CardMovement.objects.create(
                card=card,
                from_column=from_col,
                to_column=to_col,
                from_swimlane=card.swimlane,
                to_swimlane=card.swimlane,
                from_column_name=from_col.name,
                to_column_name=to_col.name,
                from_column_uid=from_col.uid,
                to_column_uid=to_col.uid,
                from_swimlane_name=card.swimlane.name,
                to_swimlane_name=card.swimlane.name,
                from_swimlane_uid=card.swimlane.uid,
                to_swimlane_uid=card.swimlane.uid,
                moved_by=users[i % len(users)],
                notes="",
            )
            CardMovement.objects.filter(pk=mv.pk).update(
                moved_at=created_at + datetime.timedelta(hours=i + 1)
            )

    def _add_activity(self, card, users, write=True):
        """Add one field-change activity record.

        Covers priority, assignee, label, comment, and weight changes so that
        the history panel shows a realistic mix of event types. (#364)

        Only the --scale load-test board still writes these (#1889): the
        values are drawn at random and do not match the card. ``write=False``
        makes exactly the same draws and writes nothing.

        created_at is back-filled because auto_now_add=True ignores explicit
        values, with filter().update() after creation, same pattern as movements.
        """
        actor = random.choice(users)
        event = random.choice([
            CardActivity.EventType.PRIORITY_CHANGE,
            CardActivity.EventType.ASSIGNEE_CHANGE,
            CardActivity.EventType.LABEL_CHANGE,
            CardActivity.EventType.COMMENT_ADDED,
            CardActivity.EventType.WEIGHT_CHANGE,
        ])
        anchor = datetime.datetime(
            self._movement_anchor.year,
            self._movement_anchor.month,
            self._movement_anchor.day,
            tzinfo=datetime.timezone.utc,
        )
        activity_at = anchor - datetime.timedelta(days=random.randint(1, 30))

        if event == CardActivity.EventType.PRIORITY_CHANGE:
            old_priority = random.choice(["low", "medium", "high"])
            if not write:
                return
            act = CardActivity.objects.create(
                card=card,
                event_type=event,
                from_value=old_priority,
                to_value=card.priority,
                actor=actor,
            )
        elif event == CardActivity.EventType.ASSIGNEE_CHANGE:
            old_user = random.choice(users)
            if not write:
                return
            act = CardActivity.objects.create(
                card=card,
                event_type=event,
                from_value=old_user.username,
                to_value=card.assignee.username if card.assignee else "",
                actor=actor,
            )
        elif event == CardActivity.EventType.LABEL_CHANGE:
            sample_labels = ["Bug", "Feature", "Urgent", "Review", "Blocked"]
            label = random.choice(sample_labels)
            if not write:
                return
            act = CardActivity.objects.create(
                card=card,
                event_type=event,
                from_value="",
                to_value=label,
                actor=actor,
            )
        elif event == CardActivity.EventType.COMMENT_ADDED:
            sample_comments = [
                "Looks good — moving forward.",
                "Needs another review pass.",
                "Blocked on dependencies.",
                "Updated per feedback.",
                "Ready for QA.",
            ]
            body = random.choice(sample_comments)
            if not write:
                return
            act = CardActivity.objects.create(
                card=card,
                event_type=event,
                from_value="",
                to_value=body,
                actor=actor,
            )
        else:  # WEIGHT_CHANGE
            old_weight = random.randint(1, 8)
            new_weight = random.randint(1, 8)
            if not write:
                return
            act = CardActivity.objects.create(
                card=card,
                event_type=event,
                from_value=str(old_weight),
                to_value=str(new_weight),
                actor=actor,
            )
        # Back-fill created_at; auto_now_add=True ignores values at create time.
        CardActivity.objects.filter(pk=act.pk).update(created_at=activity_at)

    def _complete_demo_history(self, board, users):
        """Make every demo-board card's history match the card (#1889).

        The generator above decides each card's state from the shared random
        stream, which must not change, so the history is finished afterwards
        from the state alone: the card is dated to its creation movement, its
        comments are placed inside its lifetime (they were drawn independently
        and could predate the card), an archived card gets the archive
        movement the API writes and an archive time after its last move, and
        every value the card holds gets its activity. A card the #1570 fixture
        created without any history gets its creation movement now.
        """
        cards = Card.objects.filter(board=board).select_related("column", "swimlane", "assignee", "created_by")
        for card in cards.order_by("id"):
            first = card.movements.order_by("moved_at", "id").first()
            if first is None:
                record_creation(card, column=card.column, swimlane=card.swimlane,
                                actor=card.created_by or users[0], at=card.created_at)
            else:
                # created_by and the creation movement's actor were drawn
                # separately; the API writes them as one user (#1889). The
                # draws stay, so the corpus does not change.
                Card.objects.filter(pk=card.pk).update(created_at=first.moved_at)
                CardMovement.objects.filter(pk=first.pk).update(moved_by=card.created_by)
            start, end = history_window(card)
            comments = list(card.comments.order_by("created_at", "id"))
            for i, comment in enumerate(comments):
                at = start + (end - start) * (0.35 + 0.6 * (i + 1) / (len(comments) + 1))
                CardComment.objects.filter(pk=comment.pk).update(created_at=at)
            if card.archived_at:
                at = max(card.archived_at, end + datetime.timedelta(hours=1))
                at = min(at, timezone.now() - datetime.timedelta(seconds=30))
                record_archive(card, actor=card.created_by or users[0], at=at)
            write_activity_trail(card, actors=users)

    def _archive_some_cards(self, cards):
        """
        Archive 7–10 randomly selected cards to populate the Archived tab on
        the demo board. Archived dates are back-filled between 3 and 45 days ago
        so the panel shows a realistic spread of recently-archived work.
        """
        n = random.randint(7, 10)
        to_archive = random.sample(cards, min(n, len(cards)))
        anchor = datetime.datetime(
            self._movement_anchor.year, self._movement_anchor.month, self._movement_anchor.day,
            tzinfo=datetime.timezone.utc,
        )
        for card in to_archive:
            days_ago = random.randint(3, 45)
            archived_at = anchor - datetime.timedelta(days=days_ago)
            Card.objects.filter(pk=card.pk).update(archived_at=archived_at)
            card.archived_at = archived_at  # keep in-memory object consistent
        return len(to_archive)

    def _create_notifications(self, board, cards, users, count=60):
        """Seed unread Notification rows for 'demo2' (--with-notifications only).

        NotificationListView and NotificationUnreadCountView both cap their
        query at 50 rows, so `count` deliberately exceeds that: it exercises
        the same "more unread than the cap" path a real busy inbox hits,
        rather than a queryset that always returns everything it filters.

        'demo2' is the fixed recipient because it is also the default
        --username for provision_fuzz_token, which the nightly load-test job
        (#1082) reuses unchanged to mint its bearer token — this keeps that
        token's owner and the notification-poll fixture data pointed at the
        same account without wiring a second convention through the job.
        """
        recipient = next((u for u in users if u.username == "demo2"), users[0])
        actors = [u for u in users if u.pk != recipient.pk] or list(users)
        anchor = datetime.datetime(
            self._movement_anchor.year, self._movement_anchor.month, self._movement_anchor.day,
            tzinfo=datetime.timezone.utc,
        )
        sample = random.sample(cards, min(count, len(cards)))
        created = []
        for card in sample:
            actor = random.choice(actors)
            action_type = random.choice([
                Notification.ActionType.ASSIGNED,
                Notification.ActionType.MENTIONED,
                Notification.ActionType.CARD_MOVED,
                Notification.ActionType.STALE,
            ])
            if action_type == Notification.ActionType.ASSIGNED:
                verb = f"assigned you to \"{card.title}\""
            elif action_type == Notification.ActionType.MENTIONED:
                verb = f"mentioned you on \"{card.title}\""
            elif action_type == Notification.ActionType.CARD_MOVED:
                verb = f"moved \"{card.title}\" to {card.column.name}"
            else:
                verb = f"\"{card.title}\" has had no activity in {random.randint(7, 21)} days"
            notif = Notification.objects.create(
                recipient=recipient,
                actor=actor,
                action_type=action_type,
                verb=verb,
                card=card,
                board=board,
                read=False,
                mention_source=(
                    Notification.MentionSource.COMMENT
                    if action_type == Notification.ActionType.MENTIONED
                    else None
                ),
            )
            # Back-fill created_at; auto_now_add=True ignores values at create time.
            created_at = anchor - datetime.timedelta(hours=random.randint(1, 240))
            Notification.objects.filter(pk=notif.pk).update(created_at=created_at)
            created.append(notif)
        return created

    def _create_demo_group(self, board, owner, members=()):
        """Create a demo Group and attach the demo board to it (#1125).

        `seed_demo_data` previously left `Board.group` null, so the
        `map_path_parameters` schemathesis hook (#1120) had no seeded Group id
        to reach `/api/v1/groups/{id}/...` routes with — every one of those
        operations 404ed under fuzzing. Attaching the *existing* demo board to
        a new group (rather than building an unrelated second board) keeps the
        seeded data self-consistent: `GroupViewSet.boards`/`descendant_boards`
        surface a real board, matching what an actual workspace looks like.

        A `GroupLabel` and a `GroupInviteLink` are added too so those
        sub-resource routes (`labels/{label_id}`, `invite-links/{link_id}`)
        have a real row as well. `GroupInviteLink.generate()` hashes a
        `secrets.token_hex()` token — per this repo's token-generation rule,
        tokens are never `random`-derived — so the token itself is
        non-deterministic across runs. That's fine: the token is not part of
        anything a test compares, only the Group/label/link
        *rows existing* matters for schemathesis reachability.
        """
        group = Group.objects.create(
            name=DEMO_GROUP_NAME,
            description=(
                "Demo workspace bundling the demo board and its group-scoped "
                "sub-resources (labels, invite links, subgroups)."
            ),
            owner=owner,
        )
        board.group = group
        board.save(update_fields=["group"])
        # Real group creation always makes the owner an ADMIN member; the
        # invite link below is only honored while its creator administers the
        # group (#1490).
        GroupMembership.objects.get_or_create(
            group=group, user=owner, defaults={"role": GroupMembership.Role.ADMIN},
        )
        # #1570: every route under /groups/{id}/ resolves the group through
        # get_accessible_group_ids(), which admits only members (#1829). The
        # schema-fuzz user is a plain board MEMBER (never the group owner), so
        # without a GroupMembership row all ~17 group operations answered 404
        # no matter which id the hook supplied. MEMBER, not ADMIN: the fuzzer
        # must keep exercising the real 403s of admin-only group actions.
        # An explicit board membership always outranks a group-inherited role
        # (get_board_role), so this changes no board permission for these users.
        for member in members:
            GroupMembership.objects.get_or_create(
                group=group, user=member, defaults={"role": GroupMembership.Role.MEMBER},
            )
        GroupLabel.objects.create(group=group, name="Demo", color="#6366F1")
        # Expires like any shareable link created through the API (#1727), so
        # the demo never shows a "Never" row.
        GroupInviteLink.generate(
            group=group,
            created_by=owner,
            name="Demo invite link",
            role=GroupInviteLink.Role.MEMBER,
            expires_at=timezone.now() + datetime.timedelta(days=GROUP_INVITE_LINK_MAX_EXPIRY_DAYS),
        )
        return group

    def _create_member_fixture_card(self, board, member):
        """Give ``member`` a card carrying its own attachment, comment, checklist
        item and relation (#1570).

        Card, comment and attachment deletes are gated on authorship ("You can
        only delete your own ..."), and the hook can only supply one card id
        per path. Without a card whose rows were all created by the fuzz user,
        those 403s were an artifact of the fixture, not of the role rules.
        Fixed literals only: drawing from the shared ``random`` stream would
        shift the seeded card corpus.
        """
        candidates = list(
            Card.objects.filter(board=board, archived_at__isnull=True).order_by("id")
        )
        card = next((c for c in candidates if c.created_by_id == member.id), None)
        if card is None:
            # Authorship is drawn from the shared RNG, so a small or unlucky
            # corpus may have no card by this user. Create a new one with fixed
            # literals (no RNG draw) rather than reassigning authorship of a
            # seeded card, which would rewrite history on the published demo.
            column = board.columns.order_by("position").first()
            swimlane = board.swimlanes.order_by("position").first()
            if column is None or swimlane is None:
                return None
            last = Card.objects.filter(column=column, swimlane=swimlane).order_by("-position").first()
            card = Card.objects.create(
                board=board, column=column, swimlane=swimlane,
                title="Schema-fuzz fixture card", created_by=member,
                position=(last.position + 1) if last else 0,
            )
        # The hook hands the fuzz user this card's first checklist item, and a
        # member may only edit items it created. Items with no creator yet
        # (the generator draws none) are the member's: _complete_demo_history
        # would otherwise credit them to someone else (#1889).
        card.checklist_items.filter(created_by__isnull=True).update(created_by=member)
        content = b"Member-owned attachment seeded by seed_demo_data (#1570).\n"
        CardAttachment.objects.create(
            card=card,
            file=ContentFile(content, name="member-notes.txt"),
            filename="member-notes.txt",
            size=len(content),
            uploaded_by=member,
        )
        CardComment.objects.create(
            card=card, author=member, body="Seeded member-owned comment (#1570).",
        )
        if not card.checklist_items.exists():
            CardChecklist.objects.create(card=card, text="Seeded checklist item", position=0, created_by=member)
        other = next((c for c in candidates if c.pk != card.pk), None)
        if other is not None:
            # relates_to is symmetric: stored lower id first, as the API does.
            low, high = sorted((card, other), key=lambda c: c.pk)
            CardRelation.objects.get_or_create(
                from_card=low, to_card=high,
                relation_type=CardRelation.Type.RELATES_TO,
                defaults={"created_by": member},
            )
        return card

    def _create_custom_field(self, board, cards):
        """Create one board-scoped CustomFieldDefinition and a value on one
        card (#371, #1125), so `/boards/{board_pk}/custom-fields/{id}/` has a
        real definition id to seed for schemathesis (#1120)."""
        field = CustomFieldDefinition.objects.create(
            board=board,
            name="Story Points",
            field_type=CustomFieldDefinition.FieldType.NUMBER,
            position=0,
            show_on_card=True,
            help_text="Estimated relative effort for this card.",
        )
        if cards:
            CustomFieldValue.objects.create(
                card=cards[0],
                field_definition=field,
                value="5",
            )
        return field

    def _create_saved_filter(self, board, owner):
        """Create one SavedFilter on the demo board (#1125) so
        `/boards/{id}/saved-filters/{filter_pk}/` has a real row for
        schemathesis (#1120) to reach."""
        return SavedFilter.objects.create(
            user=owner,
            board=board,
            name="High priority, overdue",
            state_json={
                "search": "",
                "assigneeIds": [],
                "labelIds": [],
                "priorities": ["high", "urgent"],
                "dueDate": "overdue",
            },
        )

    def _create_attachment(self, cards, uploaded_by):
        """Attach one small, deterministic file to a card (#1125) so
        `/boards/{board_pk}/cards/{id}/attachments/{attachment_pk}/` has a
        real row for schemathesis (#1120) to reach.

        Kept tiny and fixed-content (a DB row for the fuzz job only)."""
        if not cards:
            return None
        content = b"Demo attachment seeded by seed_demo_data (#1125).\n"
        return CardAttachment.objects.create(
            card=cards[0],
            file=ContentFile(content, name="demo-notes.txt"),
            filename="demo-notes.txt",
            size=len(content),
            uploaded_by=uploaded_by,
        )
