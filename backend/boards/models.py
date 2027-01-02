import hashlib
import logging
import types
import uuid

from django.contrib.postgres.indexes import GinIndex
from django.core.exceptions import ValidationError
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models, transaction
from django.db.models.signals import post_delete, pre_delete
from django.dispatch import receiver
from django.utils import timezone
from django.conf import settings

from boards.card_sections import STORED_CARD_SECTION_KEYS, default_card_sections
from boards.uid import _generate_uid
from groups.models import HealthStatus, HealthStatusChangeBase
from groups.models import HEALTH_NOTE_MAX_LENGTH

logger = logging.getLogger(__name__)


class BoardPresetId(models.TextChoices):
    """Ids of the code-defined board presets (#1146).

    Mirrors `frontend/src/boardPresets/registry.ts`. An id is a persisted and
    public contract (stored in ``Board.default_preset`` and in ``?preset=``
    links), so a shipped id is never renamed or removed; the label is free to
    be reworded.
    """

    CLASSIC = "classic", "Classic"
    DEFAULT = "default", "Default"


class BoardTemplate(models.Model):
    """
    A pre-configured board layout that users can select at board creation time.
    Templates are seeded via a data migration and are not user-editable —
    they are applied once at board creation to create columns and a first swimlane.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=100)
    slug = models.SlugField(max_length=100, unique=True)
    description = models.CharField(max_length=120)
    icon = models.CharField(max_length=32, blank=True)
    lane_label = models.CharField(
        max_length=50, blank=True,
        help_text="Label shown in the swimlane prompt (e.g. 'Account', 'Project').",
    )
    lane_placeholder = models.CharField(
        max_length=100, blank=True,
        help_text="Placeholder text in the first-swimlane name input.",
    )
    columns_json = models.JSONField(
        default=list,
        help_text="Ordered list of column dicts: [{name, color, position}].",
    )
    sort_order = models.PositiveSmallIntegerField(default=0)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "board_templates"
        ordering = ["sort_order", "name"]

    def __str__(self):
        return self.name


# Largest staleness_threshold_days a board may store; see the field's comment.
MAX_STALENESS_THRESHOLD_DAYS = 36500
# Twin of services.staleness.MSG_ZERO_BOARD (that module imports no models; a test asserts they match).
MSG_ZERO_BOARD = "Use 1 day or more."
# Twin of services.staleness.MSG_ZERO, for the column field's validator (the column's Django admin).
MSG_ZERO_COLUMN = "Use 1 day or more. To turn staleness off here, choose Never goes stale."


class Board(models.Model):
    """A kanban board containing columns, swimlanes, cards, and members."""

    uid = models.CharField(max_length=16, unique=True, editable=False, default=_generate_uid)
    name = models.CharField(max_length=255)
    description = models.TextField(blank=True)
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="owned_boards"
    )
    members = models.ManyToManyField(
        settings.AUTH_USER_MODEL, through="BoardMembership", related_name="boards"
    )
    group = models.ForeignKey(
        "groups.Group", null=True, blank=True, on_delete=models.SET_NULL, related_name="boards"
    )
    # Capped because every consumer does ``now - timedelta(days=N)``, which raises OverflowError
    # (an HTTP 500 on write, and on every later read) once N passes about 739,000 days. 100 years
    # is far past any real use. Existing stored values are untouched; only new writes are checked.
    staleness_threshold_days = models.PositiveIntegerField(
        default=7,
        # 1 or more since #3022, with its own message, MSG_ZERO_BOARD (#3061; the column's
        # message advises "Never goes stale", which a board has no control for): 0 made every card stale at once. A tightening of new writes
        # only. Rows already holding 0 (and a JSON import of an export that
        # carries 0, kept for the round trip by #2916) stay readable: every
        # consumer that does date math reads the value through staleness.board_stale_days, which
        # treats 0 as 1, and the API keeps returning the stored number.
        validators=[MinValueValidator(1, message=MSG_ZERO_BOARD), MaxValueValidator(MAX_STALENESS_THRESHOLD_DAYS)],
        help_text="Days a card may sit in a column before it is stale, when the column has no threshold of its own. 1 to %d." % MAX_STALENESS_THRESHOLD_DAYS,
    )
    stale_warning_pct = models.PositiveSmallIntegerField(
        default=50,
        validators=[MaxValueValidator(100)],
        help_text=(
            "Percentage of staleness_threshold_days at which heatmap cells turn yellow. "
            "At 100% of the threshold they turn red. Must be 0–100."
        ),
    )
    allowed_priorities = models.JSONField(
        default=list,
        help_text="Allowed card priorities on this board. Empty list means all priorities are allowed.",
    )
    enforce_wip_limits = models.BooleanField(
        default=True,
        help_text=(
            "When enabled, moving, creating, or restoring a card into a column at or over its "
            "WIP limit is blocked with a 409 response, as is saving a card in the Django admin. "
            "Board admins can override with ?force=true (not in the Django admin). "
            "Board import is not checked."
        ),
    )
    enforce_wip_hard = models.BooleanField(
        default=False,
        help_text=(
            "When True, WIP limits become a hard stop for all roles including board admins. "
            "No override is possible. Active regardless of enforce_wip_limits."
        ),
    )
    enforce_weight_limits = models.BooleanField(
        default=True,
        help_text=(
            "When enabled, moving, creating, or restoring a card into a column that would exceed "
            "its weight budget, or raising a card's weight with PATCH/PUT, is blocked with a 409 "
            "response, as is saving a card in the Django admin. Board admins can override with "
            "?force=true (not in the Django admin). Board import is not checked."
        ),
    )
    # #2894: weight limits switched to card counts. Every ``weight_limit``
    # stays stored but none is enforced, including a swimlane that chose its
    # own ``limit_enforcement`` (that choice otherwise overrides the board
    # flag, ``services/cards.py::_swimlane_limit_modes``). Set only by
    # ``services.weight_limits`` "card_counts"; it is also the marker that
    # lets turning weight back on offer to restore them, so a board that was
    # merely configured with ``enforce_weight_limits`` off is never offered a
    # restore. Effective only while ``enforce_weight_limits`` is off; turning
    # that flag on through any save clears it (``Board.save``).
    # ``db_default`` so the add is zero-downtime and older pods' INSERTs work.
    weight_limits_suspended = models.BooleanField(
        default=False,
        db_default=False,
        help_text=(
            "Weight limits were switched to card counts (#2894): every column and swimlane "
            "weight limit is kept but not enforced, a swimlane's own limit_enforcement "
            "included, until they are restored. Cleared when enforce_weight_limits is "
            "turned on."
        ),
    )
    # #2894: whether ``enforce_weight_limits`` was on when the weight limits
    # were switched to card counts, so a restore puts back exactly the
    # enforcement the switch turned off and never turns on a board flag that
    # was off (on such a board only the lanes with their own
    # ``limit_enforcement`` enforced a weight limit; a column's stored limit
    # was informational and must stay so). Internal: never on a serializer
    # and never in an export (#3611). Importing a switched board sets it,
    # so a restore of an imported board does turn the board flag on.
    # Meaningful only while ``weight_limits_suspended`` is set; cleared with it.
    weight_limits_restore_enforcement = models.BooleanField(
        default=False,
        db_default=False,
        help_text=(
            "Internal (#2894): enforce_weight_limits was on when the weight limits were "
            "switched to card counts, so restoring them turns it back on. Meaningful only "
            "while weight_limits_suspended is set."
        ),
    )
    # #1923: off by default so existing installs keep "only board admins can
    # force" (CLAUDE.md § Settings). ``db_default`` so an older pod's INSERT
    # mid-rolling-deploy survives. Never on a public serializer.
    allow_assignee_override = models.BooleanField(
        default=False,
        db_default=False,
        help_text=(
            "When enabled, a card's assignee (board role member or higher) can move it past a "
            "Block WIP or weight limit with a reason, unless they assigned the card to "
            "themselves. Hard limits still stop everyone. Every flip is recorded in "
            "BoardSettingChange."
        ),
    )
    share_token = models.UUIDField(
        null=True, blank=True, default=None, editable=False, unique=True,
        help_text="Public share token. Null means sharing is disabled. Never set directly — use the share action.",
    )
    # SHA-256 of the share token (#1880), the value public share links are
    # resolved by, as the invite models resolve theirs by ``token_hash``. Set
    # and cleared together with ``share_token`` (``issue_share_token``,
    # ``SHARE_LINK_CLEARED``). ``share_token`` itself stays for the admin-only
    # API fields that return it and is not used to look a link up. No
    # field-level unique/index: the unique constraint in Meta.constraints is
    # built concurrently in its own migration. Never serialized.
    share_token_hash = models.CharField(
        max_length=64, null=True, blank=True, default=None, editable=False,
    )
    share_token_expires_at = models.DateTimeField(
        null=True, blank=True, default=None,
        help_text=(
            "Optional TTL on the public share link (#804). Null means the token "
            "never expires. Past this timestamp the share endpoint returns 410 "
            "Gone — the token is not auto-rotated, only refused."
        ),
    )
    # The admin who enabled the current share link (#1865). The link lasts only
    # while that account keeps the standing that let it enable sharing (active,
    # and board admin or site admin on this board): losing it clears the link
    # (``boards.services.share_links.revoke_lapsed_share_links``) and the public view
    # re-checks it on every read. A link with NULL here (enabled before this
    # field existed) has no standing: the public view refuses and clears it
    # until a board admin enables sharing again (#1939). SET_NULL alone would
    # turn a deleted enabler's link into such a link, so a pre_delete receiver
    # clears the link first. db_index=False: the partial index in Meta.indexes
    # is built concurrently in its own migration. Never serialized.
    share_enabled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+", db_index=False, editable=False,
    )
    class ExportMinRole(models.TextChoices):
        """Board-relative roles accepted as an export threshold (#843, #1725).

        The allowed set for the serializer field, the admin form and the model
        field; a test ties the export gate's rank table to the same values.
        ``site_admin`` and ``owner`` are deliberately absent: they always
        bypass the threshold, so they are not meaningful setting values.
        """
        VIEWER = "viewer"
        COLLABORATOR = "collaborator"
        MEMBER = "member"
        ADMIN = "admin"

    export_min_role = models.CharField(
        max_length=20,
        default="viewer",
        choices=ExportMinRole.choices,
        help_text=(
            "Minimum BoardMembership.Role required to export this board (#843). "
            "Limits only the export action and its file formats (board and "
            "movement exports); it does not change what a member can read "
            "through the board, card list, or MCP endpoints. "
            "Default ``viewer`` preserves pre-1.1 behavior where every role with "
            "read access can export. Owners and site admins always bypass this "
            "threshold. The valid values are viewer / collaborator / member / "
            "admin — validated at the serializer layer; a stored value outside "
            "that set is treated as admin-only by the export gate."
        ),
    )
    card_density = models.CharField(
        max_length=20,
        default="comfortable",
        help_text=(
            "Per-board card layout density (#961): how much the card face "
            "draws. ``comfortable``: the title on up to two lines with its "
            "subtitle, one label plus an overflow count, and the status line "
            "(overdue, due soon or stale) on its own row. ``standard``: a "
            "one-line title and a second label, with the status line sharing "
            "the metadata row, plus a due date not already in the status line, "
            "a weight above 1, the attachment count and the reference link "
            "text. ``dense``: a single row with the title, a short status and "
            "the first pinned field with a value, and the assignee avatar. New "
            "boards default to ``comfortable``; boards that existed at 1.1 "
            "were set to ``dense``. The middle tier is named ``standard`` "
            "rather than ``compact`` to avoid colliding with the per-user "
            "*Card layout: Compact / Expanded* toolbar pref. Validated at the "
            "serializer layer."
        ),
    )
    # ``db_default`` keeps the DB-level default so an old pod's INSERT that omits
    # this column survives a rolling deploy (#1661).
    show_wip_at_limit = models.BooleanField(
        default=False,
        db_default=False,
        help_text=(
            "When enabled, a column's header stat row shows a calm 'WIP n/n' "
            "indicator (in place of the normal card count) once the column's "
            "card count exactly equals its wip_limit (#973). Purely ambient — "
            "does not affect move enforcement, which is controlled by "
            "enforce_wip_limits / enforce_wip_hard. Off by default so existing "
            "boards are unchanged."
        ),
    )
    # Board lock for column rules (#3174). When on, everyone on this board sees
    # each column's rules (entry requirements and stale thresholds) all the
    # time, whatever their own ``User.show_column_rules`` says. Off by default,
    # so the person's own switch decides. Presentation only: the rules are in
    # every role's payload either way, and no write is gated on this. Rides
    # ``board.updated`` so members pick up a change live. ``db_default`` for
    # the rolling-deploy reason above (#1661).
    always_show_column_rules = models.BooleanField(
        default=False,
        db_default=False,
        help_text=(
            "When enabled, everyone on this board sees each column's rules (entry "
            "requirements and stale thresholds) all the time, overriding their own "
            "'Show column rules' setting (#3174). Display only: it changes no rule and "
            "no payload. Off by default."
        ),
    )
    # ``db_default`` as well as ``default``: AddField with only ``default`` drops
    # the column default after backfilling, so an older pod creating a board
    # mid-rolling-deploy (its INSERT omits this column) would hit NOT NULL.
    show_row_chip_field_names = models.BooleanField(
        default=True,
        db_default=True,
        help_text=(
            "When enabled (the default), pinned custom-field chips on a "
            "swimlane row label each value with its field name, e.g. "
            "'AD: Diane Foster' (#1418). When disabled, row chips show the "
            "value alone; the name stays in the chip tooltip, for screen "
            "readers, and in the row's field list. Checkbox fields always "
            "show their name. Board-level admin setting, not a per-viewer "
            "preference; card-face chips are unaffected."
        ),
    )
    # Lane details cap (#2439): how many swimlane fields a lane's "Show N more"
    # details grid holds before the rest must be Hidden. NOT NULL with a
    # ``db_default`` rather than nullable: an older pod's INSERT omits the
    # column and still gets 6, and there is one representation of "the
    # default" instead of NULL-or-6. The choices are the settings select.
    LANE_DETAILS_CAP_CHOICES = [(n, str(n)) for n in (4, 6, 9, 12, 16)]
    lane_details_cap = models.PositiveSmallIntegerField(
        choices=LANE_DETAILS_CAP_CHOICES,
        default=6,
        db_default=6,
        help_text=(
            "The most swimlane fields a lane's details grid holds (#2439). "
            "Fields beyond it are Hidden: listed last, under Hidden on band."
        ),
    )
    # Per-swimlane field order (#1456). False: every lane lists its fields in the
    # board order, and no lane stores its own (a write that turns this off clears
    # them). A stored flag rather than "any lane has an order", so an admin can
    # turn it on before arranging a lane. ``db_default`` for the rolling-deploy
    # reason above (#1661).
    per_swimlane_field_order = models.BooleanField(
        default=False,
        db_default=False,
        help_text=(
            "When enabled, a swimlane can list its fields in its own order in the "
            "lane details and Edit swimlane (#1456). The band always uses the board "
            "order. Turning it off clears every swimlane's own order."
        ),
    )
    # Health status (#1133): null = inherit from the nearest group above the
    # board that sets one (groups.health resolves it on read; never stored).
    # Values are limited to HealthStatus by the serializer; no index and no
    # database constraint (nothing filters on it).
    health_status = models.CharField(
        max_length=16, null=True, blank=True, default=None, choices=HealthStatus.choices,
    )
    # Last change of health_status (#2242), denormalized from the history so
    # list endpoints read it with a join, not a query per row. Written only by
    # groups.health_history in the same transaction as the history row; null
    # when the status was never set through it (set before #2242, or never).
    # db_index=False: the FK index is built concurrently (boards/0103).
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
    # Auto health status (#2245). Opt-in per board (off = exactly the pre-1.3
    # behavior). When on, boards.services.health_compute stores each lane's
    # status from its own open cards and this board's roll-up (worst lane)
    # in the computed_* columns; the effective status is the pin
    # (health_status) if set, else the computed value, else the group's.
    # health_off_track_cards is an ABSOLUTE count of flagged cards in a lane
    # (owner decision 2026-11-15, frozen at 1.3 GA): >= 1 flagged is at risk,
    # >= this many is off track. All columns are nullable or db_default, so
    # ADD COLUMN is catalog-only; no index (nothing filters on them).
    health_auto_enabled = models.BooleanField(default=False, db_default=False)
    health_off_track_cards = models.PositiveSmallIntegerField(
        default=3, db_default=3, validators=[MinValueValidator(1)],
    )
    computed_health_status = models.CharField(
        max_length=16, null=True, blank=True, default=None, choices=HealthStatus.choices,
    )
    # When the last computation ran (advanced on every run, changed or not);
    # null = never computed (e.g. the scheduler is off).
    health_computed_at = models.DateTimeField(null=True, blank=True)
    # {open, overdue, stale, blocked, flagged} summed over the board's lanes.
    health_computed_counts = models.JSONField(null=True, blank=True, default=None)
    # Commitment point (#2050): the uid of the column where cycle time and WIP
    # age start. null (the default) = the flow-metric ADR's rule, the first pull
    # out of the creation column, so a board that does not opt in measures
    # exactly as before. A uid rather than a foreign key, the same identity the
    # ADR keys every column by: no index and no constraint to build, and a
    # deleted column simply stops matching (read as unset) instead of needing
    # SET NULL. The serializer accepts only a non-done column of this board.
    commitment_column_uid = models.CharField(
        max_length=16, null=True, blank=True, default=None,
        help_text=(
            "Uid of the column where cycle time and WIP age start (#2050): the "
            "commitment point. Must be a column of this board that is not done. "
            "null (the default) keeps the flow-metric ADR's rule: the first move "
            "out of the column a card was created in."
        ),
    )
    # The IANA time zone flow metrics date their days and ISO weeks in (#2051).
    # null (the default) = the flow-metric ADR's UTC rule, so a board that does
    # not opt in measures exactly as before. Not defaulted from
    # INSTANCE_TIMEZONE, which decides "today" for due dates: that default
    # would move every existing board's buckets on an install that sets it.
    # The serializer accepts only names the tz database has; a name that later
    # disappears from it reads as UTC (flow_metrics.zone_of).
    time_zone = models.CharField(
        max_length=64, null=True, blank=True, default=None,
        help_text=(
            "IANA time zone (for example America/Los_Angeles) that flow metrics "
            "date their days and weeks in (#2051). null (the default) keeps UTC."
        ),
    )
    # Two-tier card links (#2208, prerequisite for #1104): a board with this on
    # is a "parent tier" board whose cards may have child cards on another
    # board. Since #2446 the rule is per card: a board with it off keeps any
    # parent cards it already has, with their children, and turning it off is
    # never refused (boards/services/card_links.py holds the shared predicate). db_default
    # keeps the column add zero-downtime and existing boards behave as before.
    cards_can_have_children = models.BooleanField(
        default=False, db_default=False,
        help_text=(
            "Cards on this board can have child cards on another board (#2208). "
            "Off (the default) stops cards that are not already parents from "
            "getting children; a parent card left from before keeps its "
            "children, and turning this off is never refused (#2446)."
        ),
    )
    # Card section switches (#2891): which card sections this board shows.
    # Display only (boards/card_sections.py): turning one off hides it and
    # never deletes, refuses or rewrites a card value. ``db_default`` all-on
    # keeps the add zero-downtime and every existing board unchanged; a key
    # missing from the stored object reads as on.
    card_sections = models.JSONField(
        default=default_card_sections, blank=True,
        db_default=models.Value(
            {key: True for key in STORED_CARD_SECTION_KEYS}, output_field=models.JSONField(),
        ),
        help_text=(
            "Which card sections this board shows (#2891): priority, due_date, "
            "weight, checklist, relations, pull_requests, dimensions. Display only; "
            "off never deletes a value. The API's child_cards key is derived from "
            "cards_can_have_children and never stored here."
        ),
    )
    # Where "Add child" creates a new child card (#2208 part 2): a preference,
    # not a relationship. Upstream/downstream between boards is derived from
    # the card links (#2207 decision D), so clearing or changing this never
    # touches an existing link, and a deleted target just clears it
    # (SET_NULL). Different parents on one board may still use different child
    # boards (#2206 decision D): this is only where Add child starts.
    # db_index=False: the index is built CONCURRENTLY in its own migration
    # (0126), the zero-downtime rule for indexes (database-migrations.md).
    default_child_board = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.SET_NULL,
        related_name="default_child_board_of", db_index=False,
        help_text=(
            "The board where Add child on this board's cards creates the new "
            "child card, in its first column (#2208). Empty means ask each time."
        ),
    )
    # What this board calls its cards when they are parents (#2212), e.g.
    # "Initiative" / "Initiatives". Plain terminology, no schema: empty means
    # the UI says "Parent" / "Parents", and each field falls back on its own.
    # Validated on API writes only (BoardSerializer: stripped, no control or
    # bidi characters, 24 max); JSON import applies the same rules (#2454);
    # ORM and migration writes skip them.
    # Read-only in the Django admin.
    # Stable extension point from 1.3. db_default keeps the add zero-downtime.
    parent_name_singular = models.CharField(
        max_length=24, blank=True, default="", db_default="",
        help_text="What a parent card on this board is called, e.g. Initiative (#2212). Empty means Parent.",
    )
    parent_name_plural = models.CharField(
        max_length=24, blank=True, default="", db_default="",
        help_text="The plural of parent_name_singular, e.g. Initiatives (#2212). Empty means Parents.",
    )
    # Board presets (#1146): the preset a member sees on this board until they
    # choose one themselves. Presets are code-defined bundles in 1.3 (the
    # definitions live in the frontend's `boardPresets` registry), so the board
    # stores only an id. null = no board default: the board's own density, no
    # overlay (the same as ``classic``, which names no separate look). A
    # ``BoardPreset`` table for authored presets (#2047) would be additive next to this column, which is why the
    # 1.3 architect review chose an id here over a table now.
    default_preset = models.CharField(
        max_length=32, null=True, blank=True, default=None, choices=BoardPresetId.choices,
        help_text=(
            "Id of the board preset members see by default (#1146): ``classic`` "
            "or ``default``, or null for none. A member's own preset choice and a "
            "``?preset=`` link both take precedence. Validated at the serializer layer."
        ),
    )
    # Swimlane rollup (#2275): the card number field whose values each lane band
    # sums over its open cards (cards not in a done column). null = no rollup,
    # which is how every board rendered before. The serializer accepts only a
    # number field on this board; a field later retyped away from number keeps
    # the id here and clients simply hide the rollup, so undoing the retype
    # restores it. Deleting the field clears it (SET_NULL). The sum is computed
    # by clients from /full/ card values, which every member already sees:
    # card fields have no admin-only visibility. Revisit if they ever gain it.
    # Nullable, no default, no index (a definition delete is a rare admin
    # action on a small table), so ADD COLUMN is catalog-only.
    swimlane_rollup_field = models.ForeignKey(
        "CustomFieldDefinition", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+", db_index=False,
        help_text=(
            "Card number field summed in each swimlane band over cards not in a "
            "done column (#2275), or null for none."
        ),
    )
    # Class of service (#1103, ADR 0039): the card dropdown field whose choices
    # are this board's classes, so a column can limit each one
    # (``Column.class_wip_limits``). null = no classes, which is every board
    # before 1.3. The serializer accepts only a dropdown on this board. Deleting
    # the field clears it (SET_NULL). Nullable, no default, no index, so ADD
    # COLUMN is catalog-only, as for ``swimlane_rollup_field``.
    class_of_service_field = models.ForeignKey(
        "CustomFieldDefinition", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+", db_index=False,
        help_text=(
            "Card dropdown field whose choices are this board's classes of service "
            "(#1103), or null for none."
        ),
    )
    # Example cards of a first board (#970): the uids of the cards
    # ``services.example_cards`` made, or null once they were cleared (and on
    # every board that never had any). On the board rather than a flag on every
    # card: it concerns three cards of one board, once. Nullable, no default,
    # no index, so ADD COLUMN is catalog-only.
    example_card_uids = models.JSONField(
        null=True, blank=True,
        help_text=(
            "Uids of the example cards this board was created with (#970), or null when it "
            "has none or they were cleared."
        ),
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "boards"
        ordering = ["-updated_at"]
        indexes = [
            # Serves the enabler lookup when an account loses access, and the
            # SET_NULL update on account delete. Partial: only boards whose
            # share link records its enabler have a value.
            models.Index(
                fields=["share_enabled_by"],
                name="board_share_enabled_by_idx",
                condition=models.Q(share_enabled_by__isnull=False),
            ),
            # #2242: the FK index, built concurrently (boards/0103). Partial:
            # serves the user-delete SET NULL, and most rows have no value.
            models.Index(
                fields=["health_status_changed_by"],
                name="board_health_changed_by_idx",
                condition=models.Q(health_status_changed_by__isnull=False),
            ),
            # #2208: the FK index, built concurrently (boards/0126). Partial:
            # serves the target-delete SET NULL and the "this board is a
            # default" flag-flip check; most boards have no default.
            models.Index(
                fields=["default_child_board"],
                name="board_default_child_idx",
                condition=models.Q(default_child_board__isnull=False),
            ),
        ]
        constraints = [
            # Serves the public share-link lookup (#1880). Partial: only boards
            # with a share link have a hash, and a partial unique constraint is
            # a plain unique index on every backend, which boards/0089 builds
            # with CREATE UNIQUE INDEX CONCURRENTLY.
            models.UniqueConstraint(
                fields=["share_token_hash"], name="board_share_token_hash_uniq",
                condition=models.Q(share_token_hash__isnull=False),
            ),
        ]

    #: The column values of a board with no share link. Every route that
    #: clears a link writes all four, so the hash a link is resolved by never
    #: outlives its token (#1880).
    SHARE_LINK_CLEARED = types.MappingProxyType({
        "share_token": None,
        "share_token_hash": None,
        "share_token_expires_at": None,
        "share_enabled_by": None,
    })
    #: The share-link columns, for ``update_fields`` and ``refresh_from_db``.
    SHARE_LINK_FIELDS = tuple(SHARE_LINK_CLEARED)

    def save(self, *args, **kwargs):
        # #2894: turning weight enforcement on, through any path (the board
        # PATCH, the Django admin, a template), ends a switch to card counts,
        # so a later turn-off never revives a stale suspension. It also shows
        # the Weight card section again, as a restore does: weight limits
        # enforced while weight is hidden refuse moves by a number nobody can
        # see, the state the switch exists to prevent.
        if self.enforce_weight_limits and self.weight_limits_suspended:
            from .card_sections import stored_card_sections

            self.weight_limits_suspended = False
            self.weight_limits_restore_enforcement = False
            self.card_sections = {**stored_card_sections(self.card_sections), "weight": True}
            update_fields = kwargs.get("update_fields")
            if update_fields is not None:
                kwargs["update_fields"] = {
                    *update_fields, "weight_limits_suspended", "weight_limits_restore_enforcement", "card_sections",
                }
        super().save(*args, **kwargs)

    def __str__(self):
        return self.name

    @staticmethod
    def hash_share_token(token):
        """Return the stored hash of a share token (#1880).

        SHA-256 hex, the scheme the invite models use for ``token_hash``, over
        the canonical UUID string (lowercase, hyphenated), so every spelling
        ``uuid.UUID`` accepts for one token hashes the same. Raises
        ``ValueError`` for a value that is not a UUID. Migration
        ``boards/0088_backfill_board_share_token_hash`` inlines this; a test
        keeps the two in step.
        """
        canonical = str(token if isinstance(token, uuid.UUID) else uuid.UUID(str(token)))
        return hashlib.sha256(canonical.encode()).hexdigest()

    def issue_share_token(self):
        """Set a fresh share token and its hash on this instance; return the token.

        Does not save: the caller saves ``share_token`` and
        ``share_token_hash`` (with any other share fields) in one write.
        """
        token = uuid.uuid4()
        self.share_token = token
        self.share_token_hash = self.hash_share_token(token)
        return token

    def clear_share_link(self):
        """Set every share-link column to its cleared value on this instance (no save)."""
        for name, value in self.SHARE_LINK_CLEARED.items():
            setattr(self, name, value)

    def has_live_share_link(self):
        """True when this board has a share link that can resolve.

        The single rule behind both ``/full/``'s ``share_link_active``
        (``BoardFullSerializer._has_live_share_link``) and the ``active`` flag
        of the ``share_link.updated`` event
        (``boards.services.share_links.share_link_state_payload``), so the two
        cannot drift apart. A link with no recorded enabler never resolves
        (#1939), so it counts as no link. If this rule is ever re-derived
        (for example from ``share_token_hash`` once the stored token goes),
        change it here and both readers follow.
        """
        return self.share_token is not None and self.share_enabled_by_id is not None


class BoardMembership(models.Model):
    """Junction table recording a user's role on a board.

    Role hierarchy (highest to lowest):
      - ADMIN       Full board control: manage members, columns, swimlanes, labels,
                    board settings, and all card operations.
      - MEMBER      Create, edit, move, archive, and delete cards (own cards or any
                    card when is_moderator=True). Add/delete comments, attachments,
                    and checklist items.
      - COLLABORATOR  Read-only access to cards. May add/delete own comments,
                    add/delete own attachments, and add/edit/delete checklist items.
                    Cannot create, update, move, or delete cards.
      - VIEWER      Read-only. Cannot add comments, attachments, or checklist items.

    The COLLABORATOR role is intentionally distinct from MEMBER: it is suited for
    external contributors (e.g. contractors, support staff) who need to annotate
    work without being able to change card state.  This distinction is enforced in
    CardViewSet (perform_create, update, move, archive) and is the stable public
    API contract from 1.0 onward.
    """

    class Role(models.TextChoices):
        ADMIN = "admin"
        MEMBER = "member"
        COLLABORATOR = "collaborator"
        VIEWER = "viewer"

    board = models.ForeignKey(Board, on_delete=models.CASCADE, related_name="memberships")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="memberships"
    )
    role = models.CharField(max_length=20, choices=Role.choices, default=Role.MEMBER)
    is_moderator = models.BooleanField(
        default=False,
        help_text="Grants content-moderation rights (delete/archive others' content) without full admin.",
    )
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "board_memberships"
        unique_together = ["board", "user"]


class BoardInviteLink(models.Model):
    """A board-scoped invite token that grants a board role on redemption (#1444).

    The third invite kind beside the site ``InviteLink`` (``vbnl_``) and the
    ``GroupInviteLink`` (``vbng_``); its tokens carry the ``vbnb_`` prefix.
    Only the SHA-256 of the raw token is stored. The raw value travels once —
    in the invite email — and is never returned by the API.

    Roles are deliberately capped at member/collaborator/viewer: an invite is a
    bearer credential, and a forwarded email must never be able to mint a
    board admin.

    ``delivery`` supports ``link`` for the shareable multi-use links of #439;
    #1444 itself only mints ``email`` invites (single-use, one address).

    An emailed invite is bound to the address it was sent to (#1678): only a
    keyed hash of that address is stored (``recipient_hash``), and redemption
    compares it with the redeeming account's addresses. Shareable links store
    NULL and stay usable by whoever holds them.
    """

    BOARD_INVITE_PREFIX = "vbnb_"

    class Delivery(models.TextChoices):
        LINK = "link"
        EMAIL = "email"

    class Role(models.TextChoices):
        MEMBER = "member"
        COLLABORATOR = "collaborator"
        VIEWER = "viewer"

    #: The only roles an invite may ever grant. Enforced in ``generate()`` and
    #: again at redemption, not just in the serializer, so no future caller
    #: (shareable links, #439; a management command) can mint or honor an
    #: admin-granting bearer token.
    GRANTABLE_ROLES = frozenset(Role.values)

    board = models.ForeignKey(Board, on_delete=models.CASCADE, related_name="invite_links")
    token_hash = models.CharField(max_length=64, unique=True)
    # First 8 chars of the raw token ("vbnb_XXX") — safe for display.
    prefix = models.CharField(max_length=8)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True,
        related_name="created_board_invite_links",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    name = models.CharField(max_length=100, blank=True, default="")
    role = models.CharField(max_length=20, choices=Role.choices, default=Role.MEMBER)
    # Nullable at the column level for #439's shareable links; the email send
    # path always sets it.
    expires_at = models.DateTimeField(null=True, blank=True)
    single_use = models.BooleanField(default=False)
    used_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="revoked_board_invite_links",
    )
    # Successful redemptions, for audit; a single-use invite stops at 1.
    use_count = models.PositiveIntegerField(default=0)
    delivery = models.CharField(max_length=8, choices=Delivery.choices, default=Delivery.LINK)
    # Keyed hash of the emailed invite's address (#1678; see
    # visiban/invite_recipient.py). NULL for shareable links and for emailed
    # invites minted before #1678, which redeem as they always have. Never
    # serialized.
    recipient_hash = models.CharField(max_length=64, null=True, blank=True, editable=False)
    # The account this emailed invite is waiting on (#1704). Under
    # EMAIL_VERIFICATION=mandatory, registering with the invited address while
    # it is still unverified records the new account here instead of granting
    # the membership; the grant happens when that account confirms the invited
    # address (``boards.invites.redeem_reserved_board_invites``). NULL in every
    # other case. SET_NULL: deleting the account releases the invite.
    # db_index=False because the index is declared in Meta.indexes (partial)
    # and built concurrently in its own migration. Never serialized.
    reserved_for = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+", db_index=False, editable=False,
    )

    class Meta:
        db_table = "board_invite_links"
        indexes = [
            # Serves the confirmation lookup and the SET_NULL update on account
            # delete. Partial: only invites awaiting a confirmation have a value.
            models.Index(
                fields=["reserved_for"],
                name="board_invite_reserved_for_idx",
                condition=models.Q(reserved_for__isnull=False),
            ),
        ]
        constraints = [
            # Same invariant as GroupInviteLink: only a single-use invite can be
            # consumed, so a stamped used_at on a multi-use link (which would
            # report it "used" and block every later join) cannot be written.
            models.CheckConstraint(
                condition=models.Q(single_use=True) | models.Q(used_at__isnull=True),
                name="board_invite_link_used_at_requires_single_use",
            ),
        ]

    @property
    def is_expired(self):
        from django.utils import timezone

        return self.expires_at is not None and self.expires_at < timezone.now()

    @property
    def status(self):
        """pending / used / expired / revoked, with the precedence the site and
        group invite models use: revoked > used > expired > pending."""
        if self.revoked_at:
            return "revoked"
        if self.used_at:
            return "used"
        if self.is_expired:
            return "expired"
        return "pending"

    @classmethod
    def _hash_token(cls, raw_token):
        import hashlib

        return hashlib.sha256(raw_token.encode()).hexdigest()

    @classmethod
    def generate(
        cls, board, created_by, *, role=None, expires_at=None, single_use=False,
        delivery=None, name="", recipient_email=None,
    ):
        """Create an invite with a hashed token. Returns ``(instance, raw_token)``.

        ``recipient_email`` (the send-invite endpoint's address) binds the
        invite to that address (#1678); only its keyed hash is stored.
        """
        import secrets

        from visiban.invite_recipient import hash_recipient

        role = role or cls.Role.MEMBER
        if role not in cls.GRANTABLE_ROLES:
            raise ValueError(f"A board invite cannot grant the role {role!r}.")
        delivery = delivery or cls.Delivery.LINK
        recipient_hash = hash_recipient(recipient_email)
        # An emailed invite is always bound to its address (#1678): minting one
        # without an address would silently create an invite anyone can use.
        if delivery == cls.Delivery.EMAIL and recipient_hash is None:
            raise ValueError("An emailed board invite needs a recipient_email.")
        raw = cls.BOARD_INVITE_PREFIX + secrets.token_hex(20)
        instance = cls.objects.create(
            board=board,
            created_by=created_by,
            token_hash=cls._hash_token(raw),
            prefix=raw[:8],
            name=name,
            role=role,
            expires_at=expires_at,
            single_use=single_use,
            delivery=delivery,
            recipient_hash=recipient_hash,
        )
        return instance, raw

    @classmethod
    def lookup_by_token(cls, raw_token):
        """Return the invite for ``raw_token`` whatever its state, or None.

        Unlike ``GroupInviteLink.lookup_by_token`` this also returns revoked
        invites: the join endpoints answer a known-but-unusable token with
        ``410 {code: "revoked"}`` rather than a 404 (#1444). Read-only — the
        join path takes its own row lock.
        """
        try:
            return cls.objects.select_related("created_by", "board").get(
                token_hash=cls._hash_token(raw_token),
            )
        except cls.DoesNotExist:
            return None


class BoardInviteRedemption(models.Model):
    """Durable record of who redeemed a board invite, and what it granted (#1444).

    The ``member.added`` change-feed row also names the invite, but the board
    event feed is pruned after 30 days; this table is the provenance that
    survives. ``membership_created`` is False when the redeemer already had
    equal or higher access and nothing was granted. No column is added to
    ``board_memberships`` for this.
    """

    class Via(models.TextChoices):
        JOIN = "join"
        REGISTRATION = "registration"

    invite = models.ForeignKey(BoardInviteLink, on_delete=models.CASCADE, related_name="redemptions")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True,
        related_name="board_invite_redemptions",
    )
    role_granted = models.CharField(max_length=20)
    membership_created = models.BooleanField(default=False)
    via = models.CharField(max_length=16, choices=Via.choices)
    redeemed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "board_invite_redemptions"
        constraints = [
            models.UniqueConstraint(fields=["invite", "user"], name="board_invite_redemption_unique_user"),
        ]


class BoardFavorite(models.Model):
    """Records that a user has starred a board; unique per user-board pair."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="board_favorites"
    )
    board = models.ForeignKey(Board, on_delete=models.CASCADE, related_name="favorites")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "board_favorites"
        unique_together = ["user", "board"]


class Column(models.Model):
    """A vertical stage column on a board (e.g. Backlog, In Progress, Done)."""

    uid = models.CharField(max_length=16, unique=True, editable=False, default=_generate_uid)
    board = models.ForeignKey(Board, on_delete=models.CASCADE, related_name="columns")
    name = models.CharField(max_length=255)
    position = models.IntegerField(default=0)
    color = models.CharField(max_length=7, default="#6B7280")
    wip_limit = models.IntegerField(null=True, blank=True)
    weight_limit = models.IntegerField(null=True, blank=True)
    allow_card_creation = models.BooleanField(default=False)
    is_done = models.BooleanField(
        default=False,
        help_text="Columns marked as done are used as completion targets for cycle-time and throughput metrics.",
    )
    # Explicit column policy (#1101): entry criteria and definition of done,
    # one versioned JSON object, shape and rules in boards.column_policy.
    # Nullable with no default, so the column is catalog-only on PostgreSQL
    # and an older pod's INSERT that omits it stores NULL (no policy).
    policy = models.JSONField(null=True, blank=True, default=None)

    class EntryEnforcement(models.TextChoices):
        WARN = "warn", "Warn"
        BLOCK = "block", "Block"
        HARD = "hard", "Hard"

    # Entry requirements (#1923): how a forward entry that leaves a
    # ``ColumnEntryRequirement`` unmet is treated. NULL means "not evaluated"
    # (no requirements, or turned off with the rows kept), which is what
    # keeps a column without requirements at zero extra queries per move.
    entry_enforcement = models.CharField(
        max_length=8, choices=EntryEnforcement.choices, null=True, blank=True, default=None,
    )
    # Per-column staleness (#2913). NULL means "use the board's
    # staleness_threshold_days", so every existing column keeps today's
    # behavior with no backfill. Nullable with no default: catalog-only ADD
    # COLUMN, and an older pod's INSERT stores NULL. The only rule that reads
    # these is ``boards.services.staleness``; the API validates them in
    # ``ColumnSerializer`` (PositiveIntegerField adds an inline ``>= 0`` CHECK,
    # as on Board.staleness_threshold_days; no index).
    staleness_threshold_days = models.PositiveIntegerField(
        null=True, blank=True, default=None,
        validators=[MinValueValidator(1, message=MSG_ZERO_COLUMN), MaxValueValidator(MAX_STALENESS_THRESHOLD_DAYS)],
        help_text=(
            "Days in this column before a card is considered stale. Empty uses the board's "
            "threshold. 1 to %d." % MAX_STALENESS_THRESHOLD_DAYS
        ),
    )
    # Cards here never go stale. The stored days are kept while this is on, so
    # turning it off restores them. ``db_default`` so an older pod's INSERT
    # mid-rolling-deploy survives (same as ``Board.allow_assignee_override``).
    never_stale = models.BooleanField(
        default=False,
        db_default=False,
        help_text="Cards in this column never go stale. Any days set above are kept for when this is turned off.",
    )
    # What time in the last sub-column counts as (#3493). False is #1102's rule
    # (it waits for the next column to pull it). On the column and not on
    # ``SubColumn`` because "last" is a position, not a property of one row.
    # Read only through ``boards.sub_column_split``. ``db_default`` so an older
    # pod's INSERT mid-rolling-deploy survives, as for ``never_stale``.
    last_sub_column_is_work = models.BooleanField(
        default=False,
        db_default=False,
        help_text=(
            "Time in this column's last sub-column counts as work instead of waiting. "
            "Ignored when the column has no sub-columns."
        ),
    )
    # Limits per class of service (#1103): null, or ``{"field": <definition id>,
    # "limits": {"Expedite": 1}}``. Applied only while ``field`` is the board's
    # ``class_of_service_field``; read it through
    # ``boards.services.class_limits.active_class_limits``, never directly.
    class_wip_limits = models.JSONField(
        null=True, blank=True, default=None,
        help_text="Most cards of each class of service this column holds, or null for none.",
    )

    class Meta:
        db_table = "columns"
        ordering = ["position"]
        unique_together = [["board", "position"], ["board", "name"]]

    def __str__(self):
        return f"{self.board.name} / {self.name}"

    def clean(self):
        # The Django admin edits ``policy`` as raw JSON; hold it to the same
        # shape the API enforces (#1101) and store the normalized form.
        from .column_policy import PolicyError, normalize_policy

        super().clean()
        try:
            self.policy = normalize_policy(self.policy)
        except PolicyError as exc:
            raise ValidationError({"policy": str(exc)}) from None


class Swimlane(models.Model):
    """A horizontal row grouping cards on a board, typically representing a customer or workstream."""

    uid = models.CharField(max_length=16, unique=True, editable=False, default=_generate_uid)
    board = models.ForeignKey(Board, on_delete=models.CASCADE, related_name="swimlanes")
    name = models.CharField(max_length=255)
    contact_email = models.EmailField(blank=True)
    notes = models.TextField(blank=True)
    position = models.IntegerField(default=0)
    color = models.CharField(max_length=7, default="#3B82F6")
    is_collapsed = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class LimitEnforcement(models.TextChoices):
        """How a swimlane's own limits are enforced (#1150).

        The two column modes, chosen per lane. ``NULL`` (no choice) inherits
        the board flags exactly as a column does, so a board that never sets
        this behaves as before. A warn-only mode was deliberately left out of
        1.3 (#2048): adding a value later is additive, removing one is not.
        """

        BLOCK = "block", "Block (board admins can override)"
        HARD = "hard", "Hard (no override for any role)"

    # Per-row limits (#1150). All four are nullable with no default, so the
    # columns are catalog-only on PostgreSQL and an older pod's INSERT that
    # omits them stores NULL: no limit, which is today's behavior. The rules
    # they feed live in ``boards.services.cards.enforce_column_limits``; the
    # OpenAPI descriptions in ``visiban.field_enforcement``.
    wip_limit = models.IntegerField(null=True, blank=True, validators=[MinValueValidator(1)])
    weight_limit = models.IntegerField(null=True, blank=True, validators=[MinValueValidator(1)])
    limit_enforcement = models.CharField(
        max_length=8, null=True, blank=True, default=None, choices=LimitEnforcement.choices,
    )
    # Which columns' cards count toward this row's limits: a list of column
    # ids, or NULL for "every column not marked done". Ids rather than names
    # so a rename or reorder never changes what counts. A column delete
    # removes its id (``boards.signals.prune_swimlane_limit_columns``).
    limit_column_ids = models.JSONField(null=True, blank=True, default=None)
    # This lane's own field order (#1456): swimlane custom field ids, or NULL for
    # "follows the board order". May hold ids of deleted fields and lack new ones;
    # readers resolve it (``boards.services.lane_field_order``), so a field create
    # or delete writes no lane.
    custom_field_order = models.JSONField(null=True, blank=True, default=None)
    # Lane health status (#2243): the lane's manual pin, same HealthStatus
    # enum as Board.health_status. Unlike a board, null here means "no
    # status", NOT "inherit": a lane's status is independent of its board's
    # (no cascade down). Since #2245 an auto-health board rolls its lanes'
    # effective statuses up into Board.computed_health_status. The computed
    # lane status sits beside this column, which is why it holds only what an
    # admin pinned. Nullable with no default, so ADD COLUMN is catalog-only;
    # no index.
    health_status = models.CharField(
        max_length=16, null=True, blank=True, default=None, choices=HealthStatus.choices,
    )
    # Last change of the pin (#2248), same columns as Board (#2242): written
    # only by groups.health_history in the same transaction as the
    # SwimlaneHealthChange row. Null when the pin was set before #2248 (no
    # backfill: such a pin gets no review cue). Computed changes never touch
    # them. db_index=False: the FK index is built concurrently (boards/0169).
    health_status_changed_at = models.DateTimeField(null=True, blank=True)
    health_status_changed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+", db_index=False,
    )
    health_status_note = models.CharField(max_length=HEALTH_NOTE_MAX_LENGTH, null=True, blank=True)
    # Auto health status (#2245): written only by
    # boards.services.health_compute, and only while the board has
    # health_auto_enabled (turning it off clears them). Null status = no open
    # cards or never computed; counts are {open, overdue, stale, blocked,
    # flagged}.
    computed_health_status = models.CharField(
        max_length=16, null=True, blank=True, default=None, choices=HealthStatus.choices,
    )
    health_computed_at = models.DateTimeField(null=True, blank=True)
    health_computed_counts = models.JSONField(null=True, blank=True, default=None)
    # Default team (#2211): the board members who work this row. Stored
    # settings only; nothing pre-assigns new cards from it yet (#2206
    # decision G has no ruling). A join table rather than a column, so the
    # swimlanes table is not altered; the order of the rows
    # (``SwimlaneTeamMember.id``) is the order the team was built in.
    default_team = models.ManyToManyField(
        settings.AUTH_USER_MODEL,
        through="SwimlaneTeamMember",
        blank=True,
        related_name="default_team_swimlanes",
    )

    class Meta:
        db_table = "swimlanes"
        ordering = ["position"]
        unique_together = ["board", "name"]
        indexes = [
            # #2248: the FK index, built concurrently (boards/0169). Partial:
            # serves the user-delete SET NULL; most lanes have no value.
            models.Index(
                fields=["health_status_changed_by"],
                name="swimlane_health_changed_by_idx",
                condition=models.Q(health_status_changed_by__isnull=False),
            ),
        ]

    def __str__(self):
        return self.name

    def counts_column(self, column):
        """Whether cards in ``column`` count toward this row's limits."""
        if self.limit_column_ids is None:
            return not column.is_done
        if not isinstance(self.limit_column_ids, list):
            # Only a raw ORM write can store a non-list (the API, admin and
            # import validate it). Fail closed: every column counts.
            return True
        return column.pk in self.limit_column_ids


class SwimlaneTeamMember(models.Model):
    """One person on a swimlane's default team (#2211).

    The team acts: new cards in the lane (Add card) and children added from
    its cards (Add child) are pre-assigned to its first eligible member, who is
    notified (``services.cards.create_card``). Limited to the board's listed,
    active, non-viewer members when written (the serializer, re-checked under
    the board lock in ``boards.services.swimlane_team.set_team``). The JSON
    import (#2761) is the exception: it matches usernames against the
    visible-user pool only, so it can write rows for people not (yet) on the
    new board; those stay inert until a reader's filter
    (``swimlane_team.listed_team_ids``) passes them. Removing a
    member from the board deletes their rows on that board's lanes
    (``BoardViewSet.remove_member``). A row is not rewritten when its person is
    demoted to viewer or loses access another way, so every reader filters on
    read: Edit Swimlane and Add card in the web app, Add child and its chooser
    through ``swimlane_team.listed_team_ids``, and the team-access warning by
    applying the same listed-non-viewer filter inline (it keeps deactivated
    members so the warning can name them).
    """

    swimlane = models.ForeignKey(Swimlane, on_delete=models.CASCADE, related_name="team_members")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="swimlane_team_memberships",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "swimlane_team_members"
        # Insertion order is the team's order (see Swimlane.default_team).
        ordering = ["id"]
        constraints = [
            models.UniqueConstraint(fields=["swimlane", "user"], name="swimlane_team_member_uniq"),
        ]

    def __str__(self):
        return f"{self.user_id} on {self.swimlane_id}"


class Label(models.Model):
    """A color-coded tag that can be applied to cards on a board."""

    uid = models.CharField(max_length=16, unique=True, editable=False, default=_generate_uid)
    board = models.ForeignKey(Board, on_delete=models.CASCADE, related_name="labels")
    name = models.CharField(max_length=50)
    color = models.CharField(max_length=7, default="#EAB308")

    class Meta:
        db_table = "labels"
        unique_together = ["board", "name"]

    def __str__(self):
        return self.name


class Card(models.Model):
    """A work item positioned in a column/swimlane cell on a board."""

    uid = models.CharField(max_length=16, unique=True, editable=False, default=_generate_uid)

    class Priority(models.TextChoices):
        """Priority levels available for a card."""
        LOW = "low"
        MEDIUM = "medium"
        HIGH = "high"
        URGENT = "urgent"

    board = models.ForeignKey(Board, on_delete=models.CASCADE, related_name="cards")
    column = models.ForeignKey(Column, on_delete=models.CASCADE, related_name="cards")
    swimlane = models.ForeignKey(Swimlane, on_delete=models.CASCADE, related_name="cards")
    title = models.CharField(max_length=500)
    description = models.TextField(blank=True)
    priority = models.CharField(max_length=10, choices=Priority.choices, default=Priority.MEDIUM)
    assignee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_cards",
    )
    # #1923: who set the current ``assignee``. Set to the actor on every
    # assignee write path and cleared with it; import and seed leave it NULL.
    # The assignee override is refused when this is NULL or the actor (a
    # self-assignment must not turn the override into an any-member override).
    # ``db_constraint=False`` / ``db_index=False``: the FK is added NOT VALID by
    # hand and validated in a second migration, and the partial index is built
    # concurrently in a third (docs/development/database-migrations.md).
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        db_index=False,  # pragma: no mutate -- covered by card_assigned_by_idx
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    labels = models.ManyToManyField(Label, blank=True, related_name="cards")
    due_date = models.DateField(null=True, blank=True)
    weight = models.IntegerField(default=1)
    position = models.IntegerField(default=0)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        related_name="created_cards",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    # Optimistic concurrency control — incremented by a field update
    # (update_card), a block or unblock (block_card/unblock_card, #1149), a
    # move (move_card) and a Django admin change save
    # (CardAdmin.save_model, #2040, including one that only archives or
    # restores) only; archive_card/unarchive_card, comments, attachments,
    # checklists and relations leave it unchanged.
    # Clients send the version they have; the server rejects the request with
    # 409 if it has been modified in the meantime. The web client also drops a
    # card copy whose version is lower than the one it holds (#1969), so the
    # value must never go down.
    # Source of change: Gemini Pro external codebase review (2026-04-01).
    version = models.PositiveIntegerField(default=1)
    # Soft-delete: set when a card is archived; null for active cards.
    # Analytics uses this as the terminal timestamp so dwell time reflects
    # only the active period, not the time since archiving.
    archived_at = models.DateTimeField(null=True, blank=True, db_index=True)
    # Re-notification guard for description @mentions.
    # Stores the PKs of users already notified for a mention in this card's
    # description; prevents duplicate notifications when the description is
    # edited without removing an existing @username.
    mentioned_user_ids = models.JSONField(default=list, blank=True)
    # Next action (#2893): what the owner says happens next, shown on the
    # opened card's first screen. Optional free text; "" means "not typed",
    # and the client then falls back to the first open checklist item and the
    # first open child card the viewer can open (never computed on board
    # load). db_default so an INSERT from an older release during a rolling
    # upgrade still succeeds. Distinct from CardDimensionPlan.next_action,
    # which stays per dimension and is not part of the fallback chain.
    next_action = models.CharField(
        max_length=200,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
        db_default="",
    )
    # Manual blocked state (#1149), denormalized from the open ``CardBlock``
    # row so the board payload reads it from the card row with no join. Both
    # are written only by ``services.cards.block_card`` / ``unblock_card``,
    # which keep them in step with ``CardBlock`` under the card lock; the
    # REST serializer treats them as read-only. ``blocked_at`` NULL means
    # "not manually blocked" — a relation block (#449) is separate and is
    # counted by ``blocker_count``. db_default on the reason so an INSERT from
    # an older release during a rolling upgrade still succeeds.
    blocked_at = models.DateTimeField(null=True, blank=True)
    blocked_reason = models.CharField(
        max_length=500,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
        db_default="",
    )
    # "Waiting until" on a manual block (#1842): until this date the card does
    # not read as stale. Set and cleared with the block by the same services;
    # every reader decides through ``card_signals.is_waiting``, which needs an
    # open block too, so a date alone means nothing. A plain date judged in
    # INSTANCE_TIMEZONE, like ``due_date``. Expiry writes nothing: the card is
    # then simply blocked again. Not on ``CardBlock``: the activity rows
    # (``block_until_changed``) are the history of the date.
    blocked_until = models.DateField(null=True, blank=True)
    # Gated stages (#1102): the index of the card's sub-column in its column,
    # i.e. how many of the stage's gates it has passed. 0 on a column with no
    # sub-columns. Written only by ``services.cards.move_card`` and the stage
    # settings remap (``services.stages``), each of which records one
    # ``CardGateTransition`` per gate crossed. A plain SmallIntegerField, not
    # PositiveSmallIntegerField: the positive variant adds an inline CHECK,
    # which validates every existing row under ACCESS EXCLUSIVE on ``cards``.
    # The range is validated in the service instead. db_default so an INSERT
    # from an older release during a rolling upgrade still succeeds.
    gates_passed = models.SmallIntegerField(default=0, db_default=0)

    class Meta:
        db_table = "cards"
        ordering = ["position"]
        indexes = [
            # #1923: the user-delete SET_NULL cascade (UPDATE cards WHERE
            # assigned_by_id = ...). Partial: most cards have no assigner.
            models.Index(
                fields=["assigned_by"], name="card_assigned_by_idx",
                condition=models.Q(assigned_by__isnull=False),
            ),
            # Composite index to speed up WIP count queries: filter by board + column,
            # then filter active cards (archived_at IS NULL). Avoids a full table scan
            # when enforcement is enabled and card moves are frequent.
            models.Index(fields=["board", "column", "archived_at"], name="card_board_col_archived_idx"),
            # Supports the cross-board card query endpoint (#1112): filtering by
            # board and ordering/cursoring on updated_at (?board=, ?updated_since=,
            # cursor pagination on (updated_at, id)). Partial + descending because
            # both existing card-list consumers (CardViewSet.get_queryset(),
            # BoardFullSerializer.get_cards()) — and the dominant query shape on the
            # new endpoint, since include_archived defaults off — filter out archived
            # cards; indexing the (usually much smaller) active-card subset only keeps
            # the index cheaper to build and maintain. Built CONCURRENTLY per #1081 —
            # see the migration that adds this index.
            models.Index(
                fields=["board", "-updated_at"],
                name="card_board_updated_idx",
                condition=models.Q(archived_at__isnull=True),
            ),
            # #3148: the group move preview reads each subtree board's open assigned
            # cards by (board, assignee). Partial: unassigned and archived cards are
            # never read by it. Built concurrently.
            models.Index(
                fields=["board", "assignee"], name="card_board_open_assignee_idx",
                condition=models.Q(archived_at__isnull=True, assignee__isnull=False),
            ),
            # #3356: the archived-cards list, newest first. Without it the page
            # walks archived_at over every board's cards and discards the rest.
            # Partial: active cards are never read by it. Built concurrently.
            models.Index(
                fields=["board", "-archived_at", "-id"], name="card_board_archived_idx",
                condition=models.Q(archived_at__isnull=False),
            ),
            # Trigram indexes for server-side card search. They serve ILIKE on
            # the bare columns, not Django's icontains (which PostgreSQL gets as
            # UPPER(col) LIKE). Card search therefore filters with the
            # ``ci_contains`` lookup (boards/lookups.py), which renders ILIKE on
            # PostgreSQL (#1809). Verified once on PostgreSQL 17 (60k cards, 20
            # boards) against the real GET /api/v1/cards/ query (board_id IN,
            # ORDER BY updated_at DESC, id DESC, LIMIT 51): a selective term
            # plans a BitmapOr over both trigram indexes, not card_board_updated_idx.
            # A broad or 1-2 character term walks card_board_updated_idx for a
            # viewer of one board; a viewer of several can get a scan or a
            # BitmapOr. In a scan ILIKE costs more per row than UPPER(col) LIKE
            # (it folds case per row). Figures: docs/development/nightly-load-test-query-plans.md
            # (#2063). Board search and GET /api/v1/cards/?search= have no minimum
            # term length (owner ruling 2026-12-27, #2063).
            # Requires: CREATE EXTENSION IF NOT EXISTS pg_trgm (migration 0030).
            GinIndex(fields=["title"], name="card_title_trgm_idx", opclasses=["gin_trgm_ops"]),
            GinIndex(fields=["description"], name="card_desc_trgm_idx", opclasses=["gin_trgm_ops"]),
        ]

    def __str__(self):
        return self.title


def set_null_keeping_board(collector, field, sub_objs, using):
    """``on_delete`` for ``CardMovement.card`` and ``CardActivity.card``: SET_NULL
    that keeps the row reachable (#1469, #1799).

    A movement or activity row written by an older release during a rolling
    upgrade has no ``board`` or card snapshot yet. (Every writer in this
    release fills them, ``save()`` and ``CardActivityManager.bulk_create``
    alike, so after the upgrade only such older rows lack them.)
    Plain SET_NULL would leave such a row with neither a card nor a board:
    hidden from the board's History and never removed with the board. So, before the card goes, fill ``board`` and the
    snapshot on exactly those rows, from the card being deleted, then defer to
    SET_NULL. For every row written by this release the extra UPDATE matches
    nothing (one indexed statement per deleted batch of cards).

    Skipped for the admin's ``NestedObjects``, which runs the collector only
    to list what a delete would remove (on a GET) and must not write.
    Python-level only: ``on_delete`` emits no SQL, like SET_NULL.
    """
    from django.contrib.admin.utils import NestedObjects

    if not isinstance(collector, NestedObjects):
        card = Card.objects.using(using).filter(pk=models.OuterRef("card_id"))
        sub_objs.filter(board__isnull=True).update(
            board_id=models.Subquery(card.values("board_id")[:1]),
            card_uid=models.Subquery(card.values("uid")[:1]),
            card_title=models.Subquery(card.values("title")[:1]),
        )
    models.SET_NULL(collector, field, sub_objs, using)


# Like SET_NULL: the collector need not evaluate sub_objs before calling this.
set_null_keeping_board.lazy_sub_objs = True


class AppendOnlyViolation(Exception):
    """An application write tried to change or delete a ``CardMovement`` (#1469)."""


def fill_entered_sub_columns(movements):
    """Set ``to_sub_column_name`` on unsaved ``CardMovement`` rows that lack it (#3709).

    ``save()`` and ``bulk_create`` both call this, so a future writer cannot
    forget it. ``to_gates_passed`` is an index into the column's sub-columns as
    they are now, which is right only for a move happening now. An imported row
    (``imported_from_username`` is not NULL) is history from another time and
    board, so it is never looked up: it keeps the name its file carried, or
    NULL. One query for the whole batch, and none when every row with a gate
    position already has its name, as ``services.cards`` writes it.
    """
    pending = [
        mv for mv in movements
        if mv.to_gates_passed is not None
        and mv.to_sub_column_name is None
        and mv.to_column_id is not None
        and mv.imported_from_username is None
    ]
    if not pending:
        return
    names = {}
    for column_id, name in (
        SubColumn.objects.filter(column_id__in={mv.to_column_id for mv in pending})
        .order_by("position", "id")
        .values_list("column_id", "name")
    ):
        names.setdefault(column_id, []).append(name)
    for mv in pending:
        mv.to_sub_column_name = sub_column_name_at(names.get(mv.to_column_id, ()), mv.to_gates_passed)


def sub_column_name_at(names, index):
    """The name at gate position ``index`` of a column's ordered sub-column names, or ``None``."""
    return names[index] if 0 <= index < len(names) else None


class CardMovementQuerySet(models.QuerySet):
    """``bulk_create`` skips ``save()``, so it fills the sub-column names itself (#3709).

    On the queryset, not only the manager, so ``filter().bulk_create()``,
    ``using().bulk_create()`` and ``abulk_create()`` cannot skip it.
    """

    def bulk_create(self, objs, *args, **kwargs):
        objs = list(objs)
        fill_entered_sub_columns(objs)
        return super().bulk_create(objs, *args, **kwargs)


class CardMovement(models.Model):
    """
    Automatic audit log entry created whenever a card is moved between
    columns and/or swimlanes. Full pipeline movement history with timestamps.

    The FK fields (from_column, to_column, from_swimlane, to_swimlane) use
    SET_NULL so that deleting a column or swimlane does not cascade-delete the
    movement history. The corresponding *_name fields are denormalized copies of
    the names at write time, ensuring the human-readable history is preserved
    even after the referenced column/swimlane is deleted.

    The movement_type field distinguishes regular moves from archive/restore
    system events. This allows history consumers to filter out system events
    (e.g. exclude_type=archived,unarchived) and focus on workflow transitions.

    Append-only (#1469). Hard-deleting a card keeps its movements: ``card`` is
    SET_NULL and ``card_uid`` / ``card_title`` keep the card identifiable.
    Only deleting the whole board removes them, through ``board`` (CASCADE),
    apart from an operator's audited ``purge_card_history`` run (#1797).
    ``save()`` refuses to update an existing row and ``delete()`` always
    refuses; both are a guard against accidental application writes, not
    tamper-proofing — a queryset ``update()``/``delete()`` bypasses them, and
    the deletion collector relies on that (SET_NULL is a queryset update).
    """

    # Mutation testing (#1503): the no-mutate pragmas below mark a schema
    # constant (max_length, blank, db_index, related_name, index definition)
    # that no behavioral test can observe and that CI `migration-check` already
    # guards. The pragma is per physical line, so each field is split so that
    # the constants sit on their own lines and the behavioral arguments
    # (default, on_delete, null, choices) stay mutated and tested.
    class MovementType(models.TextChoices):
        MOVE = "move", "Move"
        ARCHIVED = "archived", "Archived"
        UNARCHIVED = "unarchived", "Unarchived"

    # SET_NULL, not CASCADE (#1469): a hard-deleted card keeps its history.
    # The row then reads its identity from card_uid / card_title below.
    # set_null_keeping_board is SET_NULL plus filling board and the snapshot
    # on rows that lack them (rows an older release wrote mid-upgrade).
    card = models.ForeignKey(
        Card,
        on_delete=set_null_keeping_board,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        related_name="movements",  # pragma: no mutate -- schema constant (migration-check)
    )
    # The board the movement happened on, captured at write time (#1469). It is
    # what still ties a deleted card's history to its board: the board-level
    # History reads by it, and deleting the board cascades through it. Nullable
    # only because rows predating migration 0080's backfill (or written by an
    # older release during a rolling upgrade) may not carry it yet.
    board = models.ForeignKey(
        Board,
        on_delete=models.CASCADE,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        db_index=False,  # pragma: no mutate -- schema constant (migration-check)
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    # The card's uid and title at the time of the movement (#1469), parallel to
    # the *_column_name / *_column_uid snapshots below. Read only when ``card``
    # is NULL; a live card's current uid/title is served instead, so payloads
    # for live cards are unchanged. db_default so an INSERT from an older
    # release that does not know these columns still succeeds.
    card_uid = models.CharField(
        max_length=16,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
        db_default="",
    )
    card_title = models.CharField(
        max_length=500,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
        db_default="",
    )
    from_column = models.ForeignKey(
        Column,
        on_delete=models.SET_NULL,
        null=True,
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    to_column = models.ForeignKey(
        Column,
        on_delete=models.SET_NULL,
        null=True,
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    from_swimlane = models.ForeignKey(
        Swimlane,
        on_delete=models.SET_NULL,
        null=True,
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    to_swimlane = models.ForeignKey(
        Swimlane,
        on_delete=models.SET_NULL,
        null=True,
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    from_column_name = models.CharField(
        max_length=255,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    to_column_name = models.CharField(
        max_length=255,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    from_swimlane_name = models.CharField(
        max_length=255,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    to_swimlane_name = models.CharField(
        max_length=255,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    # Stable UIDs captured at write time — parallel to the *_name fields above.
    # Rows where the FK was already NULL at migration time cannot be backfilled
    # and remain ""; this is intentional and consistent with the _name fields.
    from_column_uid = models.CharField(
        max_length=16,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    to_column_uid = models.CharField(
        max_length=16,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    from_swimlane_uid = models.CharField(
        max_length=16,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    to_swimlane_uid = models.CharField(
        max_length=16,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    moved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True
    )
    moved_at = models.DateTimeField(
        auto_now_add=True,
        db_index=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    notes = models.CharField(
        max_length=500,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    movement_type = models.CharField(
        max_length=20,  # pragma: no mutate -- schema constant (migration-check)
        choices=MovementType.choices,
        default=MovementType.MOVE,
    )
    # Set only on rows created by a board import with history (#1675). An
    # imported row is attributed to the importer (``moved_by``) and this keeps
    # the username the source file named as plain text, so the original author
    # stays readable without being matched to a local account. ``""`` means the
    # file named nobody; NULL means the row was not imported. History imported
    # by earlier versions also carries NULL, since the original name was not kept.
    imported_from_username = models.CharField(
        max_length=150,  # pragma: no mutate -- schema constant (migration-check)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    # Gated stages (#1102): the card's gate position at both ends of the move,
    # and how many of the source stage's gates were still open when it left.
    # NULL when that end's column has no sub-columns, and on rows written
    # before 1.3. "Left with gates open" (warn and record only, phase 1) is
    # ``from_gates_open > 0``. Nullable so they are catalog-only on PostgreSQL.
    from_gates_passed = models.SmallIntegerField(
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    from_gates_open = models.SmallIntegerField(
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    to_gates_passed = models.SmallIntegerField(
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    # The name of the sub-column at ``to_gates_passed`` when the move was
    # written (#3709), kept through a later rename, reorder or removal, like
    # the *_name fields above. NULL when that end is not a gated stage and on
    # older rows, which show the position: never look their name up in the
    # column's current sub-columns. Filled by ``fill_entered_sub_columns``.
    to_sub_column_name = models.CharField(
        max_length=100,  # pragma: no mutate -- schema constant (migration-check)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    # The Warn record (#1923): the entry requirements the card did not meet
    # when it entered a ``warn`` column. Requirement/field uids and operators
    # only, never field values. NULL when nothing was unmet or not checked.
    entry_unmet = models.JSONField(
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default=None,
    )

    objects = models.Manager.from_queryset(CardMovementQuerySet)()

    class Meta:
        db_table = "card_movements"
        ordering = ["-moved_at"]
        indexes = [
            # Speeds up per-card movement history queries (card detail timeline,
            # analytics dwell-time calculations) by covering the card FK and the
            # default descending moved_at ordering in a single B-tree scan.
            models.Index(
                fields=["card", "-moved_at"],  # pragma: no mutate -- schema constant (migration-check)
                name="movement_card_moved_idx",  # pragma: no mutate -- schema constant (migration-check)
            ),
            # Board-level History (#1469) reads by board, newest first, with an
            # "-id" tie-break (#2400); the board-delete cascade's
            # DELETE ... WHERE board_id IN (...) uses it too. Ending the index
            # at moved_at made PostgreSQL add an Incremental Sort above the
            # joins, three times slower at a deep offset. Built concurrently in
            # migration 0116. It replaced movement_board_moved_idx
            # (board, -moved_at, migration 0081), a prefix of this index,
            # which migration 0117 dropped (#2408).
            models.Index(
                fields=["board", "-moved_at", "-id"],  # pragma: no mutate -- schema constant (migration-check)
                name="movement_board_moved_id_idx",  # pragma: no mutate -- schema constant (migration-check)
            ),
            # The flow loaders' "which of this board's cards moved in the
            # range" subqueries (#2579, flow_metrics.movements_on_board): an
            # index-only range read of one board's recent movements. Without
            # card_id in the index every match is a heap fetch, so the planner
            # preferred the instance-wide card_movements_moved_at scan on an
            # aged board. card is a trailing key column, not INCLUDE: SQLite
            # has no INCLUDE (Django warns models.W040 and drops it), and a key
            # column is covering on both backends. Built concurrently in
            # migration 0145.
            models.Index(
                fields=["board", "moved_at", "card"],  # pragma: no mutate -- schema constant (migration-check)
                name="movement_board_moved_card_idx",  # pragma: no mutate -- schema constant (migration-check)
            ),
            # The JSON export's deleted_card_history (#2581): a board's
            # card-less rows, oldest first. Without it the read walks every
            # board's rows. Partial, so a live card's movement costs nothing.
            # Built concurrently in migration 0146.
            models.Index(
                fields=["board", "moved_at", "id"],  # pragma: no mutate -- schema constant (migration-check)
                condition=models.Q(card__isnull=True),  # pragma: no mutate -- schema constant (migration-check)
                name="movement_deleted_board_idx",  # pragma: no mutate -- schema constant (migration-check)
            ),
        ]

    def save(self, *args, **kwargs):
        """Insert only (#1469): an existing movement is never rewritten.

        A pk already set means Django would try an UPDATE, so that is refused
        too. On insert, fill the board and card snapshots from the card when
        the caller did not; services pass the card instance, so this reads the
        cached object and costs no query. ``bulk_create`` skips ``save()``,
        so the import path sets them itself. The entered sub-column's name is
        filled on both paths (``fill_entered_sub_columns``).
        """
        if self.pk is not None or not self._state.adding:
            raise AppendOnlyViolation(
                "CardMovement rows are append-only; an existing movement cannot be changed."
            )
        if self.card_id is not None:
            card = self.card
            if self.board_id is None:
                self.board_id = card.board_id
            if not self.card_uid:
                self.card_uid = card.uid
            if not self.card_title:
                self.card_title = card.title
        fill_entered_sub_columns([self])
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        """Refused (#1469): movements leave only with their board.

        The board-delete cascade deletes them with a queryset-level SQL delete
        that never calls this method, so that path is unaffected. So does the
        operator's ``purge_card_history`` command (#1797), the one deliberate,
        audited exception.
        """
        raise AppendOnlyViolation(
            "CardMovement rows are append-only; a movement is removed only by deleting "
            "its board or by an operator's purge_card_history run."
        )


class CardComment(models.Model):
    """A text comment left by a user on a card.

    Card content, not audit trail (#1799): hard-deleting a card deletes its
    comments (``card`` CASCADE), like its description and checklist. A comment
    is something a person wrote *on* the card, not a record of what happened
    to it, and deleting the card is how its content is removed. The record
    that a comment was posted is the ``comment_added`` ``CardActivity`` row,
    which outlives the card like every activity row does.
    """

    card = models.ForeignKey(Card, on_delete=models.CASCADE, related_name="comments")
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True
    )
    body = models.TextField()
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    # Same meaning as CardMovement.imported_from_username (#1675, #1702): set
    # only on comments created by an import, whose ``author`` is the importer.
    # It keeps the name the source named (a JSON file's ``author``, a Trello
    # member's display name) as plain text, never matched to an account.
    # ``""`` means the source named nobody; NULL means the comment was posted
    # on this board, or imported by an earlier version that did not keep it.
    imported_from_username = models.CharField(
        max_length=150,  # pragma: no mutate -- schema constant (migration-check)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    # #3136: when the author last edited the body, NULL if never edited.
    # Separate from ``updated_at`` (auto_now), which any save touches and an
    # import backfill also moves: ``edited_at`` is set only by the author's
    # edit, so "edited" in the UI means a person changed the words. Nullable
    # so the column adds without a table rewrite and every existing row reads
    # as never edited.
    edited_at = models.DateTimeField(
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )

    class BodyFormat(models.TextChoices):
        """How ``body`` is rendered (#2896).

        ``plain`` is every comment written before 1.3 and anything an API client
        posts without naming a format: rendered as text with @mentions, exactly
        as before. ``markdown`` is what the web composer writes: links, inline
        images by ``attachment:<id>`` and mentions.
        """
        PLAIN = "plain", "Plain"
        MARKDOWN = "markdown", "Markdown"

    # db_default so an older release's INSERT (which names no format) still
    # works during a rolling upgrade, and every existing row reads as plain.
    body_format = models.CharField(
        max_length=16,  # pragma: no mutate -- schema constant (migration-check)
        choices=BodyFormat.choices,
        default=BodyFormat.PLAIN,
        db_default=BodyFormat.PLAIN,
    )

    class Meta:
        db_table = "card_comments"
        ordering = ["created_at"]
        indexes = [
            # Covers per-card comment list queries (card detail, always ordered
            # by ascending created_at). Avoids a sequential scan on large boards.
            models.Index(fields=["card", "created_at"], name="comment_card_created_idx"),
        ]


def fill_activity_snapshots(activities):
    """Set ``board`` and the card snapshot on unsaved ``CardActivity`` rows.

    Every writer must record them (#1799): a row with no board is not moved
    with its card by the admin's board move (``exclude(board_id=...)`` matches
    NULL), and once it has a board the delete-time repair
    (``set_null_keeping_board``, which only looks at rows with no board) skips
    it, leaving ``card_uid`` empty so ``purge_card_history --card`` and the
    export cannot name it. ``save()`` and ``bulk_create`` both call this, so a
    future writer cannot forget. Rows built with ``card=`` read the cached
    instance (no query, so hot-path query budgets do not move); rows built
    with only ``card_id=`` are resolved in one query for the whole batch.
    Fields a caller set (an imported retained row) are left as they are.
    """
    card_field = CardActivity._meta.get_field("card")
    pending = [
        act for act in activities
        if act.card_id is not None
        and (act.board_id is None or not act.card_uid or not act.card_title)
    ]
    uncached = {act.card_id for act in pending if not card_field.is_cached(act)}
    fetched = (
        {
            row["pk"]: row
            for row in Card.objects.filter(pk__in=uncached).values("pk", "board_id", "uid", "title")
        }
        if uncached else {}
    )
    for act in pending:
        if card_field.is_cached(act):
            card = act.card
            board_id, uid, title = card.board_id, card.uid, card.title
        else:
            row = fetched.get(act.card_id)
            if row is None:
                continue  # the insert's FK check reports a missing card
            board_id, uid, title = row["board_id"], row["uid"], row["title"]
        if act.board_id is None:
            act.board_id = board_id
        if not act.card_uid:
            act.card_uid = uid
        if not act.card_title:
            act.card_title = title


class CardActivityManager(models.Manager):
    """``bulk_create`` skips ``save()``, so it fills the snapshots itself (#1799)."""

    def bulk_create(self, objs, *args, **kwargs):
        objs = list(objs)
        fill_activity_snapshots(objs)
        return super().bulk_create(objs, *args, **kwargs)


class CardActivity(models.Model):
    """Immutable audit log entry for a field change or action on a card.

    Audit trail, like ``CardMovement`` (#1799, the #1469 pattern). Hard-deleting
    a card keeps its activity rows: ``card`` is SET_NULL, ``board`` ties them
    to the board (deleting the board removes them) and ``card_uid`` /
    ``card_title`` keep them identifiable. ``save()`` refuses to update an
    existing row and ``delete()`` always refuses: a guard against accidental
    application writes, not tamper-proofing (a queryset ``update()`` or
    ``delete()`` bypasses both, which the deletion collector and the operator's
    ``purge_card_history`` rely on).

    No API surface reads a deleted card's activities by card (the timeline and
    the MCP card detail are per live card, and answer 404 once it is gone); they
    leave the board only in its JSON export (``deleted_card_history``, #1796),
    behind the same export gate as every other row.
    """

    class EventType(models.TextChoices):
        """Types of field-change events that are logged as card activity."""
        PRIORITY_CHANGE = "priority_change", "Priority changed"
        WEIGHT_CHANGE = "weight_change", "Weight changed"
        ASSIGNEE_CHANGE = "assignee_change", "Assignee changed"
        LABEL_CHANGE = "label_change", "Labels changed"
        DESCRIPTION_CHANGE = "description_change", "Description changed"
        COMMENT_ADDED = "comment_added", "Comment added"
        ATTACHMENT_ADDED = "attachment_added", "Attachment added"
        ATTACHMENT_DELETED = "attachment_deleted", "Attachment deleted"
        TITLE_CHANGE = "title_change", "Title changed"
        CHECKLIST_ITEM_ADDED = "checklist_item_added", "Checklist item added"
        CHECKLIST_ITEM_CHECKED = "checklist_item_checked", "Checklist item checked"
        CHECKLIST_ITEM_UNCHECKED = "checklist_item_unchecked", "Checklist item unchecked"
        CHECKLIST_ITEM_DELETED = "checklist_item_deleted", "Checklist item deleted"
        # #445: from/to are the assignee's username (blank = unassigned).
        CHECKLIST_ITEM_ASSIGNED = "checklist_item_assigned", "Checklist item assigned"
        # #445: from/to are ISO dates (blank = no due date).
        CHECKLIST_ITEM_DUE_CHANGED = "checklist_item_due_changed", "Checklist item due date changed"
        DUE_DATE_CHANGE = "due_date_change", "Due date changed"
        # Manual block state (#1149). ``blocked``: to_value is the reason.
        # ``unblocked``: from_value is the reason the block carried, to_value
        # the optional resolution. The full record with durations lives in
        # ``CardBlock``; these rows keep the card's activity trail complete.
        BLOCKED = "blocked", "Blocked"
        UNBLOCKED = "unblocked", "Unblocked"
        # #3020: the open block's category set, changed or cleared. from/to are
        # the stored values ("internal", "external", "" = uncategorized).
        BLOCK_CATEGORY_CHANGED = "block_category_changed", "Block category changed"
        # #1842: the block's "Waiting until" date was set, changed or cleared,
        # on its own or with a block or unblock. from/to are ISO dates (blank =
        # no date); ``item_text`` is the reason given for the change.
        BLOCK_UNTIL_CHANGED = "block_until_changed", "Waiting date changed"
        # #1909 / #1921: any custom field value set, changed or cleared, on
        # every transport. ``item_text`` is the field's name at write time;
        # from/to are the stored values ("" = no value).
        CUSTOM_FIELD_CHANGED = "custom_field_changed", "Custom field changed"
        # #1104: a cross-board parent/child link was made or removed. Recorded
        # on both cards with from/to left blank: the other card may be on a
        # board the reader of this card's history cannot open, so not even its
        # id is stored.
        PARENT_LINKED = "parent_linked", "Parent linked"
        PARENT_UNLINKED = "parent_unlinked", "Parent unlinked"
        CHILD_LINKED = "child_linked", "Child linked"
        CHILD_UNLINKED = "child_unlinked", "Child unlinked"
        # #2208: the other end's whole board was deleted. ``to_value`` on the
        # parent's row is how many children it lost (a count, never a board
        # name: the reader may be unable to open that board). The child's row
        # carries nothing.
        CHILDREN_REMOVED_BOARD_DELETED = "children_removed_board_deleted", "Children removed: board deleted"
        PARENT_REMOVED_BOARD_DELETED = "parent_removed_board_deleted", "Parent removed: board deleted"
        # #2371: planned children. Like the link rows above, their values name
        # nothing about the parent (not its title, board, column or the person
        # who moved it): the reader may be unable to open the parent's board.
        # A release by the parent's move also keeps that move's id in
        # ``cause_movement_id`` (#2551), which only
        # ``planned_children.release_moves_for_viewer`` resolves, per viewer.
        # ``from_value`` is the cause, ``to_value`` the child's own due date
        # (ISO, blank = none), which is the child's data.
        # ``planned_released``: from_value ``parent_reached`` | ``pulled``.
        # ``needed_changed``: from_value ``manual`` | ``column_deleted``;
        # to_value is ``planned`` or ``now``.
        PLANNED_RELEASED = "planned_released", "Planned child released"
        NEEDED_CHANGED = "needed_changed", "Needed changed"
        # #1923: a card was placed past a soft limit with ``force``.
        # ``item_text`` is the override reason ("" when an admin gave none);
        # from_value is the actor basis (admin | site_admin | assignee),
        # to_value the comma-joined kinds tripped (wip, weight). On the
        # assignee basis ``assigned_by`` is who assigned the card (#2594).
        OVERRIDE_USED = "override_used", "Override used"
        # #2703: one row per changed part of a dimension plan (#1922), so a
        # retrospective can see who reassigned a dimension or moved its
        # target. ``item_text`` is the dimension field's name at write time.
        # Owner: from/to are usernames (blank = Unassigned), as for checklist
        # assignees (#445). Next action: the full text (at most 200
        # characters, the same text the card payload carries). Target date:
        # ISO dates (blank = none). A purge removes them with the card's other
        # activity rows.
        DIMENSION_OWNER_CHANGED = "dimension_owner_changed", "Dimension owner changed"
        DIMENSION_NEXT_ACTION_CHANGED = "dimension_next_action_changed", "Dimension next action changed"
        DIMENSION_TARGET_DATE_CHANGED = "dimension_target_date_changed", "Dimension target date changed"
        # #2890: links (``CardReference``) and file details. ``item_text`` is
        # the item's title at write time (the file name for an untitled file).
        # Added rows also carry it in ``to_value``, removed rows in ``from_value``
        # (what the timeline labels read). ``*_changed`` rows are one per
        # changed part, with from/to as ``<part>: <value>``, where part is
        # ``title``, ``description``, ``url`` or ``pinned`` (value ``yes``/``no``),
        # so the history says which part changed without a column of its own.
        # ATTACHMENT_ADDED / ATTACHMENT_DELETED above are written since #2890 too.
        REFERENCE_ADDED = "reference_added", "Link added"
        REFERENCE_REMOVED = "reference_removed", "Link removed"
        REFERENCE_CHANGED = "reference_changed", "Link changed"
        ATTACHMENT_CHANGED = "attachment_changed", "Attachment changed"
        # #2893: the card's typed Next action changed. from/to are the old and
        # new text ("" = none typed); the text is the card's own data, at most
        # 200 characters, like a title change.
        NEXT_ACTION_CHANGE = "next_action_change", "Next action changed"
        # #3136: the author edited their comment. from/to are blank: the
        # comment itself carries the text, and history keeps no copy of the
        # old wording (a typo fix should not be preserved in the audit trail).
        COMMENT_EDITED = "comment_edited", "Comment edited"
        # #3137: a comment was deleted. No body is stored (from/to blank);
        # the row records only that, when and by whom.
        COMMENT_DELETED = "comment_deleted", "Comment deleted"
        # #3137: a same-board relation (``CardRelation``, #449) was added or
        # removed. Written on BOTH cards. ``item_text`` is the other card's
        # title at write time; the added row carries this card's side of the
        # relation in ``to_value``, the removed row in ``from_value``:
        # ``blocks``, ``blocked_by`` or ``relates_to``. Storing the title is
        # safe where the #1104 parent/child rows store nothing: relations are
        # only made and removed between cards on the same board (#2229), so
        # every reader of either card's history could open the other card at
        # the moment the row was written.
        RELATION_ADDED = "relation_added", "Relation added"
        RELATION_REMOVED = "relation_removed", "Relation removed"
        # #2452: a card-detail extension's record was edited from the card.
        # Only who and when: from/to and ``item_text`` stay blank, so the row
        # names no extension, field or value. Every reader of the card reads
        # this row, while the section itself is filtered by the extension's
        # ``min_role`` (and by ``section()``, which may narrow by user), and
        # OSS cannot tell later who was allowed to see it.
        EXTENSION_EDITED = "extension_edited", "Extension details edited"

    # Event types whose ``item_text`` is meaningful (#2199, #1921): the
    # checklist item's text on assign/due rows, the custom field's name on
    # ``custom_field_changed``, the link or file title on the #2890 rows, the
    # reason on ``block_until_changed`` (#1842). The
    # timeline endpoint sends ``item_text`` and
    # JSON import keeps it only for these; defined once so the copies can't drift.
    ITEM_TEXT_EVENT_TYPES = frozenset({
        EventType.RELATION_ADDED,
        EventType.RELATION_REMOVED,
        EventType.ATTACHMENT_ADDED,
        EventType.ATTACHMENT_DELETED,
        EventType.ATTACHMENT_CHANGED,
        EventType.REFERENCE_ADDED,
        EventType.REFERENCE_REMOVED,
        EventType.REFERENCE_CHANGED,
        EventType.BLOCK_UNTIL_CHANGED,
        EventType.CHECKLIST_ITEM_ASSIGNED,
        EventType.CHECKLIST_ITEM_DUE_CHANGED,
        EventType.CUSTOM_FIELD_CHANGED,
        EventType.OVERRIDE_USED,
        EventType.DIMENSION_OWNER_CHANGED,
        EventType.DIMENSION_NEXT_ACTION_CHANGED,
        EventType.DIMENSION_TARGET_DATE_CHANGED,
    })

    # SET_NULL, not CASCADE (#1799): a hard-deleted card keeps its activity
    # trail. set_null_keeping_board also fills board and the snapshot on rows
    # that lack them (bulk_create paths, rows an older release wrote).
    card = models.ForeignKey(
        Card,
        on_delete=set_null_keeping_board,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        related_name="activities",  # pragma: no mutate -- schema constant (migration-check)
    )
    # Captured at write time (#1799, as CardMovement.board, #1469): what ties a
    # deleted card's activities to its board, and what removes them with it.
    # Nullable because rows predating migration 0120's backfill, and rows an
    # older release writes during a rolling upgrade, do not carry it yet. The
    # FK constraint was added NOT VALID (0121) and validated after the backfill
    # (0122) so card_activities was never scanned under ACCESS EXCLUSIVE.
    board = models.ForeignKey(
        Board,
        on_delete=models.CASCADE,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        db_index=False,  # pragma: no mutate -- covered by activity_board_created_idx
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    # The card's uid and title when the row was written (#1799), read only
    # once ``card`` is NULL. db_default so an older release's INSERT works.
    card_uid = models.CharField(
        max_length=16,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
        db_default="",
    )
    card_title = models.CharField(
        max_length=500,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
        db_default="",
    )
    event_type = models.CharField(max_length=30, choices=EventType.choices)
    from_value = models.TextField(blank=True)
    to_value = models.TextField(blank=True)
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True
    )
    created_at = models.DateTimeField(auto_now_add=True)
    # Same meaning as CardMovement.imported_from_username (#1675): the source
    # file's username for an imported row, whose ``actor`` is the importer.
    imported_from_username = models.CharField(
        max_length=150,  # pragma: no mutate -- schema constant (migration-check)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    # #2199: the checklist item's text when the row was written, on
    # ``checklist_item_assigned`` and ``checklist_item_due_changed`` rows, whose
    # from/to already carry the username or date, so History can say which item
    # changed. A snapshot, like from/to: it stays readable after the item is
    # renamed or deleted. NULL on every other event type and on rows written
    # before 1.3, which the History label shows without an item name.
    item_text = models.CharField(
        max_length=500,  # pragma: no mutate -- schema constant (CardChecklist.text)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    # #2594: on an ``override_used`` row with the ``assignee`` basis, who
    # assigned the card (``CardOverride.assigned_by``, snapshotted at the
    # override), so History can say " · Assigned by {name}". NULL on every other
    # row, on admin overrides, on rows written before 1.3, and once the
    # assigner's account is deleted (SET_NULL, like ``actor``): History then
    # shows no assigner rather than a stale name. ``db_index=False``: the FK
    # was added NOT VALID and validated in migrations 0142/0143, and the
    # partial index is built concurrently in 0144.
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        db_index=False,  # pragma: no mutate -- covered by activity_assigned_by_idx
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    # #2571: on an ``override_used`` row, the name of the column the override
    # applied to (a move's destination, else the card's own), snapshotted at the override like ``CardOverride.column_name``,
    # so History can say "Moved this to Proposal anyway". A column field, not a
    # read-time join to ``CardOverride``: the activity row has no key to its
    # override rows, and matching by card, actor and time is a heuristic that
    # could name the wrong column. NULL on every other row and on rows written
    # before it existed; History then names no column.
    column_name = models.CharField(
        max_length=255,  # pragma: no mutate -- schema constant (Column.name)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    # #1392: what ``from_value`` / ``to_value`` hold on a ``custom_field_changed``
    # row when it is not plain text. ``person`` (the only value so far) means
    # user ids. The row keeps only the field's name, so after a rename, or a
    # delete and recreate with another type, nothing else says that "42" is a
    # person. NULL on every other row.
    value_type = models.CharField(
        max_length=20,  # pragma: no mutate -- schema constant (CustomFieldDefinition.field_type)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    # #2551: on a ``planned_released`` row written by the parent's move, the id
    # of that ``CardMovement``. NULL on every other row, on a release with no
    # movement (a column reorder, a Django admin edit) and on rows written
    # before it existed.
    # A bare id, not a snapshot: this row is read by the CHILD's board, and the
    # parent's title, column or mover stored here would reach readers who
    # cannot open the parent and would outlive a purge of its history. Not a
    # foreign key either: these rows are insert-only, so nothing may UPDATE
    # them when the movement goes; a dangling id simply resolves to nothing.
    # Never serialize it: ``planned_children.release_moves_for_viewer`` is the
    # one reader (Security Invariants Rule 19). Never exported or imported.
    cause_movement_id = models.BigIntegerField(null=True, blank=True, editable=False)

    objects = CardActivityManager()

    class Meta:
        db_table = "card_activities"
        ordering = ["-created_at"]
        indexes = [
            # Covers per-card activity queries (card detail timeline, always
            # ordered by descending created_at). Avoids sequential scans on
            # boards with heavy activity history.
            models.Index(fields=["card", "-created_at"], name="activity_card_created_idx"),
            # A deleted card's retained rows, read by board (export, #1796), and
            # the board-delete cascade's DELETE ... WHERE board_id IN (...).
            # Built concurrently in migration 0123, after the 0120 backfill.
            models.Index(
                fields=["board", "-created_at"],  # pragma: no mutate -- schema constant (migration-check)
                name="activity_board_created_idx",  # pragma: no mutate -- schema constant (migration-check)
            ),
            # The user-delete SET_NULL on ``assigned_by`` (#2594). Partial:
            # only assignee override rows carry an assigner. Built
            # concurrently in migration 0144.
            models.Index(
                fields=["assigned_by"],  # pragma: no mutate -- schema constant (migration-check)
                name="activity_assigned_by_idx",  # pragma: no mutate -- schema constant (migration-check)
                condition=models.Q(assigned_by__isnull=False),
            ),
            # The export's card-less read (#2581), as movement_deleted_board_idx.
            # Built concurrently in migration 0147.
            models.Index(
                fields=["board", "created_at", "id"],  # pragma: no mutate -- schema constant (migration-check)
                condition=models.Q(card__isnull=True),  # pragma: no mutate -- schema constant (migration-check)
                name="activity_deleted_board_idx",  # pragma: no mutate -- schema constant (migration-check)
            ),
        ]

    def save(self, *args, **kwargs):
        """Insert only (#1799, as ``CardMovement.save``): a row is never rewritten.

        On insert, fill the board and card snapshots from the card when the
        caller did not; callers pass the card instance, so this reads the
        cached object. ``bulk_create`` skips ``save()``, so the manager's
        ``bulk_create`` fills them the same way (``fill_activity_snapshots``).
        """
        if self.pk is not None or not self._state.adding:
            raise AppendOnlyViolation(
                "CardActivity rows are append-only; an existing activity cannot be changed."
            )
        fill_activity_snapshots([self])
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        """Refused (#1799): activity rows leave only with their board.

        The board-delete cascade and ``purge_card_history`` delete with a
        queryset-level SQL delete that never calls this method.
        """
        raise AppendOnlyViolation(
            "CardActivity rows are append-only; an activity is removed only by deleting "
            "its board or by an operator's purge_card_history run."
        )


class BlockCategory(models.TextChoices):
    """Where a manual block's cause sits (#3020); a block may also have none (null)."""

    INTERNAL = "internal", "Internal"
    EXTERNAL = "external", "External"


class CardBlock(models.Model):
    """One manual block of a card, from block to unblock (#1149).

    Blocked is a *state*, not a dependency: a card can be blocked on the
    customer, a vendor or a decision, none of which is a card a ``blocks``
    relation (#449) could point at. Each block is one row; ``unblocked_at``
    NULL means the block is still open, and at most one row per card is open
    (``cardblock_one_open_per_card``). The open row's ``blocked_at`` and
    ``reason`` are mirrored onto ``Card.blocked_at`` / ``Card.blocked_reason``
    so the board payload needs no join.

    Its own table rather than ``CardMovement`` rows (architect review,
    2026-11-01): movements feed the dwell and cycle-time math (#1532), and a
    block is not a change of cell. Rows are written only by
    ``services.cards.block_card`` / ``unblock_card`` (and the JSON import),
    and an unblock only fills the closing fields of the open row; nothing
    rewrites a closed block. ``column`` is where the card sat when it was
    blocked, so blocked time can be summed per column even after the card
    moves on or the column is deleted (``column_name`` / ``column_uid`` keep
    it readable, like ``CardMovement``'s ``*_name`` snapshots).

    Hard-deleting a card keeps its blocks, like its movements (#1469):
    ``card`` is SET_NULL and ``card_uid`` / ``card_title`` keep the row
    identifiable. Deleting the board removes them through ``board``.
    """

    card = models.ForeignKey(
        Card,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        db_index=False,  # pragma: no mutate -- covered by cardblock_card_blocked_idx
        related_name="blocks",  # pragma: no mutate -- schema constant (migration-check)
    )
    # Captured at write time (#1469 pattern): what ties a deleted card's
    # blocks to its board, and what the board-level analytics read by.
    board = models.ForeignKey(
        Board,
        on_delete=models.CASCADE,
        db_index=False,  # pragma: no mutate -- covered by cardblock_board_blocked_idx
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    card_uid = models.CharField(
        max_length=16,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    card_title = models.CharField(
        max_length=500,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    # A plain default, not auto_now_add: the JSON import restores the file's
    # timestamp, and auto_now_add would overwrite it on INSERT.
    blocked_at = models.DateTimeField(default=timezone.now)
    blocked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    reason = models.CharField(
        max_length=500,  # pragma: no mutate -- schema constant (migration-check)
    )
    unblocked_at = models.DateTimeField(null=True, blank=True)
    unblocked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    resolution = models.CharField(
        max_length=500,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    column = models.ForeignKey(
        Column,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    column_name = models.CharField(
        max_length=255,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    column_uid = models.CharField(
        max_length=16,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
    )
    # Same meaning as CardMovement.imported_from_username (#1675): set only on
    # rows created by a board import, whose ``blocked_by`` is the importer. It
    # keeps the username the file named as the blocker, as plain text.
    imported_from_username = models.CharField(
        max_length=150,  # pragma: no mutate -- schema constant (migration-check)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    # Whether the block is on the team itself or outside it (#3020). Null is
    # "uncategorized", every block from before the field and every block
    # nobody categorized, and reads exactly as blocks always did. Only
    # External changes anything, and only where analytics is asked to leave
    # external blocks out (``exclude_external_blocks``). Not derivable from
    # ``reason``, which is free text.
    category = models.CharField(
        max_length=8,  # pragma: no mutate -- schema constant (migration-check)
        choices=BlockCategory.choices,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )

    class Meta:
        db_table = "card_blocks"
        ordering = ["-blocked_at", "-id"]
        indexes = [
            # Per-card block history (card detail, newest first).
            models.Index(fields=["card", "-blocked_at"], name="cardblock_card_blocked_idx"),
            # Board analytics: blocked time per column and top reasons.
            models.Index(fields=["board", "-blocked_at"], name="cardblock_board_blocked_idx"),
        ]
        constraints = [
            # The service checks this under the card lock; the constraint is
            # the backstop that keeps Card.blocked_at and the open row from
            # ever disagreeing about which block is current.
            models.UniqueConstraint(
                fields=["card"],
                condition=models.Q(unblocked_at__isnull=True),
                name="cardblock_one_open_per_card",
            ),
        ]

    def __str__(self):
        return f"{self.card_uid}: {self.reason}"


class CardChecklist(models.Model):
    """A checklist item (to-do) attached to a card."""

    card = models.ForeignKey(Card, on_delete=models.CASCADE, related_name="checklist_items")
    text = models.CharField(max_length=500)
    is_checked = models.BooleanField(default=False)
    position = models.IntegerField(default=0)
    # Ownership field — mirrors the pattern on CardComment and CardAttachment so
    # collaborators can only edit/delete items they created. Nullable so existing
    # rows (before this migration) remain valid; the view layer treats null
    # created_by as moderator-only (fails closed, #1943).
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_checklist_items",
    )
    # #445: optional per-item assignee and due date. The assignee is limited to
    # the board's assignable members at write time (CardChecklistSerializer);
    # like Card.assignee it is NOT cleared when the member leaves the board.
    # db_index=False on the AddField so the FK index can be built concurrently
    # in its own non-atomic migration (0100) instead of locking the table.
    assignee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_checklist_items",
        db_index=False,
    )
    # A checklist item's due date feeds only the card-face checklist suffix;
    # it never feeds the card's urgency badge, border, staleness or due-soon
    # notifications (design A-Q9).
    due_date = models.DateField(null=True, blank=True)

    class Meta:
        db_table = "card_checklist_items"
        # id breaks ties (#3418): rows written before positions were unique per
        # card can share one, and PostgreSQL may return those in any order.
        ordering = ["position", "id"]
        indexes = [
            # Covers the default ORDER BY position for a given card without a
            # filesort on cards with many checklist items.
            models.Index(fields=["card", "position"], name="checklist_card_pos_idx"),
            # #445: the FK index, built concurrently (migration 0100). Serves the
            # user-delete SET NULL and "items assigned to me" lookups.
            models.Index(fields=["assignee"], name="checklist_assignee_idx"),
        ]

    def __str__(self):
        return self.text


class CardAttachment(models.Model):
    """A file uploaded and attached to a card."""

    card = models.ForeignKey(Card, on_delete=models.CASCADE, related_name="attachments")
    file = models.FileField(upload_to="attachments/%Y/%m/")
    filename = models.CharField(max_length=255)
    size = models.PositiveBigIntegerField()
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True
    )
    uploaded_at = models.DateTimeField(auto_now_add=True)
    # #2890: details shown in the card's "Links and files" list. All nullable
    # or db_default, so an older release's INSERT (which names none of them)
    # still works during a rolling upgrade. ``title`` NULL means "show the
    # file name". ``pinned_at`` NULL means not pinned; the client sorts pinned
    # items first by it.
    title = models.CharField(
        max_length=200,  # pragma: no mutate -- schema constant (migration-check)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    description = models.CharField(
        max_length=500,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
        db_default="",
    )
    pinned_at = models.DateTimeField(null=True, blank=True)

    class Source(models.TextChoices):
        """How the file reached the card (#2890). Paste and drop land in #2895."""
        UPLOAD = "upload", "Upload"
        PASTE = "paste", "Paste"
        DESCRIPTION = "description", "Description"
        COMMENT = "comment", "Comment"

    source = models.CharField(
        max_length=16,  # pragma: no mutate -- schema constant (migration-check)
        choices=Source.choices,
        default=Source.UPLOAD,
        db_default=Source.UPLOAD,
    )
    # Same meaning as CardActivity.imported_from_username (#1675).
    imported_from_username = models.CharField(
        max_length=150,  # pragma: no mutate -- schema constant (migration-check)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )
    # Hex SHA-256 of the stored bytes, written on upload since #2890 so a later
    # paste or import can recognize the same file. NULL on older rows.
    content_sha256 = models.CharField(
        max_length=64,  # pragma: no mutate -- schema constant (migration-check)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )

    class Meta:
        db_table = "card_attachments"
        ordering = ["-uploaded_at"]


def validate_reference_url(value):
    """Referenced by the #2890 migration — do not rename or remove.

    ``CardReference.url`` rule: exactly ``validate_external_ref_url`` (absolute
    http(s), a host, no credentials, backslashes or invisible characters). A
    module-level wrapper because that validator is defined further down this
    module, after the class body that needs it.
    """
    validate_external_ref_url(value)


class CardReference(models.Model):
    """A general link on a card: a URL with a title and optional description (#2890).

    Named "reference", never "link": "card links" means the parent/child
    relationship (``CardParentLink``, ``boards/services/card_links.py``), and
    the transport parity test fails any MCP or export key with a ``link``
    segment. Kept apart from ``CardAttachment`` because that model, the media
    view, the quota and ``purge_orphaned_attachments`` all assume a stored file.

    Nothing about the URL is fetched or stored server-side beyond the URL
    itself (security invariant 15): the client recognizes the provider from the
    URL. ``url`` uses the ``external_ref`` validator, since it renders as an href.
    """

    # No separate card_id index: cardref_card_created_idx (card, created_at) leads with it.
    card = models.ForeignKey(Card, on_delete=models.CASCADE, related_name="references", db_index=False)
    url = models.CharField(
        max_length=2048,  # pragma: no mutate -- schema constant (migration-check)
        validators=[validate_reference_url],
    )
    title = models.CharField(max_length=200)  # pragma: no mutate -- schema constant (migration-check)
    description = models.CharField(
        max_length=500,  # pragma: no mutate -- schema constant (migration-check)
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        default="",
        db_default="",
    )
    pinned_at = models.DateTimeField(null=True, blank=True)
    position = models.PositiveIntegerField(default=0, db_default=0)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    imported_from_username = models.CharField(
        max_length=150,  # pragma: no mutate -- schema constant (migration-check)
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )

    class Meta:
        db_table = "card_references"
        ordering = ["created_at", "pk"]
        indexes = [
            models.Index(fields=["card", "created_at"], name="cardref_card_created_idx"),
        ]

    def __str__(self):
        return self.title


@receiver(post_delete, sender=CardAttachment, dispatch_uid="boards_remove_deleted_attachment_file")
def remove_file_of_deleted_attachment(sender, instance, **kwargs):
    """Remove an attachment's file from storage once its row is gone (#1817).

    A post_delete receiver, not a call in one delete view, so every path that
    cascades attachment rows is covered: card, column, swimlane and board
    deletes, Django admin ``delete_selected``, ``QuerySet.delete()`` and the
    single-attachment endpoint. Without it the rows vanish but the file names
    and contents outlive the card in media storage.

    Storage deletion is irreversible, so it is deferred to commit: if the
    surrounding transaction rolls back (the row survives) the file must too
    (#1584). The shared-name check runs at commit time, after the cascade, so a
    row that still points at the same path (possible through Django admin)
    keeps its file. Failure-isolated: a storage error is logged by class only
    (never a path) and must not drop other on_commit callbacks, such as the
    deferred board broadcast. The ``purge_orphaned_attachments`` command is the
    repair path for a file this misses.
    """
    file_name = instance.file.name if instance.file else ""
    # Uploads always land under attachments/; refuse anything else (or a ``..``
    # that stays inside MEDIA_ROOT) so a name written by a future import path
    # can never make this receiver delete a file outside that tree.
    if not file_name.startswith("attachments/") or ".." in file_name.split("/"):
        return
    file_storage = instance.file.storage
    pk = instance.pk

    def _remove_file():
        try:
            if CardAttachment.objects.filter(file=file_name).exclude(pk=pk).exists():
                return
            file_storage.delete(file_name)
        except Exception as exc:
            logger.warning(
                "attachment file removal failed after commit: %s",
                type(exc).__name__,
            )

    transaction.on_commit(_remove_file, robust=True)


class Notification(models.Model):
    """An in-app notification delivered to a user about a card or board event.

    The ``verb`` field stores a human-readable summary assembled from
    system-controlled templates; it is displayed via React text content (never
    innerHTML) so user-supplied substrings are escaped by the framework.

    ``actor`` and ``action_type`` provide structured data for future use cases
    such as notification grouping, i18n, or programmatic filtering. They are
    intentionally separate from ``verb`` so callers can render a localized
    message without re-parsing a free-form string.
    """

    class ActionType(models.TextChoices):
        ASSIGNED = "assigned", "assigned"
        MENTIONED = "mentioned", "mentioned"
        CARD_MOVED = "card_moved", "card moved"
        STALE = "stale", "stale"
        BOARD_INVITE = "board_invite", "board invite"
        # Added in 1.2 (#356). Purely additive: ``action_type`` is a CharField
        # with ``choices`` and no database CHECK constraint, so a new value emits
        # no DDL and locks nothing. Existing clients that switch on the value
        # must treat an unknown action_type as generic — the API docs say so.
        DUE_SOON = "due_soon", "due soon"
        # Added in 1.2 (#1277). Additive in exactly the same way as DUE_SOON:
        # no CHECK constraint, so migration 0062 is state-only. Recipients are the
        # card's implicit watchers (creator + assignee); see card_watcher_ids().
        COMMENT_ADDED = "comment_added", "comment added"
        # Added in 1.3 (#863). State-only like the two above. Sent to the
        # board's admins when a webhook subscription is disabled automatically;
        # it is the one action type that is emailed regardless of the
        # recipient's email opt-in (notifications_email.MANDATORY_EMAIL_ACTIONS).
        WEBHOOK_DISABLED = "webhook_disabled", "webhook disabled"
        # Added in 1.3 (#3033). State-only like the others (migration 0170).
        # One row per (board admin, board), card=None, upserted in place by
        # notify_needs_reassignment while the board's queue is non-empty and
        # deleted when it empties or the recipient stops being admin. The verb
        # carries a count only, never card titles: the inbox filters rows on
        # board access, not on the admin role this notice is scoped to.
        NEEDS_REASSIGNMENT = "needs_reassignment", "needs reassignment"

    recipient = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="notifications"
    )
    # actor is the user who triggered the notification; stored as a FK so we
    # can look up display names without embedding them directly in ``verb``.
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="triggered_notifications",
    )
    action_type = models.CharField(
        max_length=32,
        choices=ActionType.choices,
        blank=False,
    )
    verb = models.CharField(max_length=500)
    card = models.ForeignKey(Card, on_delete=models.CASCADE, null=True, blank=True)
    board = models.ForeignKey(Board, on_delete=models.CASCADE, null=True, blank=True)
    read = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class MentionSource(models.TextChoices):
        COMMENT = "comment", "comment"
        DESCRIPTION = "description", "description"

    # Where a MENTIONED notification's @mention lives (#2203), so a link can
    # open the card on the tab that holds it: a comment mention opens the
    # Comments tab, a description mention the default one. Nullable on
    # purpose: rows written before 1.3 have no source and their links stay
    # tab-less rather than guessing (an email link outlives any later fix).
    # Null for every other action type. Additive and unindexed: nothing
    # filters on it, so the column add is a metadata-only ALTER.
    mention_source = models.CharField(
        max_length=16, choices=MentionSource.choices, null=True, blank=True,
    )

    class Meta:
        db_table = "notifications"
        ordering = ["-created_at"]
        indexes = [
            # Covers the default notification list query: unread notifications
            # for a recipient, ordered by most recent first. Avoids a sequential
            # scan on the notifications table for the badge count and inbox list.
            models.Index(fields=["recipient", "read", "-created_at"], name="notif_recipient_unread_idx"),
        ]


class SavedFilter(models.Model):
    """A named filter combination saved by a user for a specific board.

    Filters are private to the owning user — no sharing across board members.
    Shared presets are deferred to a future release so the RBAC model can be
    designed properly (see #343 follow-up).

    ``state_json`` stores the serialized FilterState object from the frontend:
    {search, assigneeIds, labelIds, priorities, dueDate}. Shape validation
    lives in the serializer so malformed payloads (including from future
    board-import flows) never reach the database. The frontend also
    normalizes defensively on load via ``hydrateFilter`` in useSavedFilters.

    ``state_version`` is a monotonically increasing integer stamped on
    every write. It exists so that when the ``state_json`` shape eventually
    changes in a non-additive way (e.g. ``assigneeIds: number[]`` → UID
    strings), the frontend can dispatch to a version-specific migrator. No
    registry exists yet — we will not cargo-cult one until there is a real
    v2 (#698). Existing rows backfill to ``1`` via the column default.

    All columns are nullable or have defaults so this migration is zero-downtime.
    """

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="saved_filters",
    )
    board = models.ForeignKey(
        Board,
        on_delete=models.CASCADE,
        related_name="saved_filters",
    )
    name = models.CharField(max_length=100)
    state_json = models.JSONField(
        default=dict,
        help_text="Serialized FilterState: {search, assigneeIds, labelIds, priorities, dueDate}.",
    )
    state_version = models.PositiveSmallIntegerField(
        default=1,
        help_text="Schema version for state_json. Bump when the shape changes in a non-additive way.",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "saved_filters"
        ordering = ["name"]
        # One name per user per board — prevents duplicate filter names from
        # being created via rapid concurrent requests.
        unique_together = ["user", "board", "name"]

    def __str__(self):
        return f"{self.user} / {self.board} / {self.name}"


class BoardLaneView(models.Model):
    """One user's own swimlane order on one board: "My view" (#2705, ADR 0040).

    Private to ``user``: it is never broadcast, never recorded as a board event
    and never written to ``Swimlane.position``. It is its own small record and
    not a preset (#2047), so there is at most one per user and board.

    ``sort`` and ``lane_ids`` are both kept, and ``kind`` says which applies, so
    picking a sort does not destroy an order made by hand. ``is_active`` false
    means the user looks at the board order and keeps the view for later.

    ``sort`` names fields by id (``f:<id>``, ``sum:<id>``) plus the label each
    had when it was saved, so a field deleted since can still be named. The
    label of an admin-only field is stored as null.

    ``seen_board_order`` is the shared order this user last looked at. It is how
    a change made while they were away is detected: ``BoardEvent`` rows are
    pruned (30 days by default), so they can name who did it but not prove that
    nothing happened.

    Lane ids are JSON rather than rows: a deleted lane is dropped when the view
    is read, and nothing queries by lane.
    """

    class Kind(models.TextChoices):
        SORT = "sort", "Sort"
        MANUAL = "manual", "Manual"

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="lane_views",
    )
    board = models.ForeignKey(Board, on_delete=models.CASCADE, related_name="lane_views")
    is_active = models.BooleanField(default=True, db_default=True)
    kind = models.CharField(max_length=8, choices=Kind.choices)
    sort = models.JSONField(null=True, blank=True)
    lane_ids = models.JSONField(default=list, blank=True)
    seen_board_order = models.JSONField(default=list, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "board_lane_views"
        constraints = [
            models.UniqueConstraint(fields=["user", "board"], name="board_lane_view_user_board_uniq"),
        ]

    def __str__(self):
        return f"{self.user_id} / {self.board_id} / {self.kind}"


class BoardExportLog(models.Model):
    """Audit entry for a successful board export (#842).

    Written by ``BoardImportExportMixin.export`` (and one row per board by a
    group export, ``views/group_bundle.py``, #2972): after the response body is
    assembled for JSON, and before the first byte is sent for the streamed
    CSV (#2585), where ``row_count`` is the board's card count until the
    stream completes. A CSV download that is cut off therefore still has its
    row, since data left the server. A denied attempt never reached the data,
    so it is not an exfiltration event and is not recorded.

    The ``actor`` FK is SET_NULL so the audit row survives user
    deactivation — admins investigating a past export must still be able to
    see *who* ran it even after that user has been removed. ``role_at_export``
    is captured verbatim at write time rather than recomputed on read, so
    subsequent role changes do not rewrite history. The special sentinel
    ``"owner"`` is used when the actor is the board owner (distinct from a
    promoted admin); ``"site_admin"`` is used when a site admin without
    board membership exports.
    """

    board = models.ForeignKey(
        Board, on_delete=models.CASCADE, related_name="export_logs"
    )
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="board_export_logs",
    )
    role_at_export = models.CharField(
        max_length=20,
        help_text=(
            "Board role the actor held when the export ran. "
            "One of: viewer, collaborator, member, admin, owner, site_admin. "
            "Captured verbatim so later role changes do not rewrite history."
        ),
    )
    export_format = models.CharField(
        max_length=20,
        help_text="Export format string as requested (e.g. ``json`` / ``csv``).",  # "group": in a group export (#2972)
    )
    row_count = models.PositiveIntegerField(
        help_text=(
            "Number of rows exported: cards for a board export, "
            "movements for a movement-history export."
        ),
    )
    created_at = models.DateTimeField(auto_now_add=True)
    # Export with files (#2897): whether the download carried the card files,
    # how many and how many bytes. db_default so an older release's INSERT
    # (which names none of them) still works during a rolling upgrade.
    files_included = models.BooleanField(default=False, db_default=False)
    file_count = models.PositiveIntegerField(null=True, blank=True)
    file_bytes = models.PositiveBigIntegerField(null=True, blank=True)

    class Meta:
        db_table = "board_export_logs"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["board", "-created_at"], name="bel_board_created_idx"),
        ]

    def __str__(self):
        return f"{self.board_id} / {self.actor_id} / {self.export_format} @ {self.created_at}"


class BoardPreviewLog(models.Model):
    """One "Preview as…" a member, started by a board admin (#3202).

    A narrow operational log in the shape ``BoardExportLog`` (#842) set: the
    board's admins can read who previewed whom and when, through
    ``GET /boards/{id}/preview-history/``. The previewed person is not
    notified, and nothing here is a CardActivity, a broadcast or a webhook.

    Only ids are stored. ``subject`` is null for the explicit ``default``
    sentinel ("a member with default settings"), and also after the subject's
    account is deleted, so ``subject_kind`` says which of the two a null means.
    No name, preference or role is snapshotted: the preview reads none of the
    subject's content, so the log has nothing about them to keep.

    Starts are deduped per (actor, board, subject) within
    ``boards.services.board_preview.PREVIEW_LOG_WINDOW``: a second start in
    the window returns the existing row instead of adding one, so an admin
    flipping between previews does not fill the table. ``prune_board_preview_logs``
    bounds it.

    OSS boundary (enterprise-check, #3202): it stays OSS while it records this
    one action, board-scoped, ids only, with retention only through the
    operator's prune command. Configurable retention, export, SIEM, cross-board
    reporting or snapshots of names belong to the enterprise audit log
    (``docs/architecture/open-core-boundary.md``, "Audit log (split)").
    """

    class SubjectKind(models.TextChoices):
        MEMBER = "member"
        DEFAULT = "default"

    board = models.ForeignKey(
        Board, on_delete=models.CASCADE, related_name="preview_logs"
    )
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="board_preview_logs",
    )
    subject = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )
    subject_kind = models.CharField(
        max_length=10,
        choices=SubjectKind.choices,
        db_default=SubjectKind.MEMBER,
        default=SubjectKind.MEMBER,
        help_text="member: a board member was previewed; default: a member with default settings.",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "board_preview_logs"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["board", "-created_at"], name="bpl_board_created_idx"),
            models.Index(fields=["actor", "board", "created_at"], name="bpl_actor_board_created_idx"),
        ]

    def __str__(self):
        return f"{self.board_id} / {self.actor_id} -> {self.subject_kind}:{self.subject_id} @ {self.created_at}"


class BoardEvent(models.Model):
    """One committed board mutation, appended to a durable, resumable feed (#1114).

    Why this exists
    ---------------
    Before this table the only way to observe a board mutation from outside the
    Django process was to hold a WebSocket open. ``broadcast_board_event`` is
    fire-and-forget, so a consumer that dropped its connection could not ask
    "what did I miss?" — it had to re-fetch ``/full/`` and diff. A second front
    end, CRM-style sync jobs and the MCP REST client all need a cursor they can
    resume from instead.

    A row is written by ``boards.broadcast.record_board_event`` **inside the same
    transaction as the mutation it describes**, and the broadcast that publishes
    it is registered with ``transaction.on_commit``. A rolled-back mutation
    therefore writes no row and sends nothing: both halves fall out of the
    transaction rather than out of extra bookkeeping.

    ``data`` is the broadcast payload verbatim, so the feed row and the
    WebSocket frame carry the same bytes and a consumer can switch between the
    two without a second representation to reconcile.

    Why ``board_id`` and ``actor_id`` are plain integers and not ForeignKeys
    ----------------------------------------------------------------------
    This table is append-only, and a ForeignKey would quietly break that:
    ``on_delete=CASCADE`` on ``board`` lets deleting a board rewrite the history
    a consumer was mid-way through reading, and ``SET_NULL`` on ``actor`` lets
    deactivating a user rewrite who did what. ``board.deleted`` is itself an
    emitted event type that must be persisted, and under a CASCADE FK that row
    could never survive the transaction that produced it.

    Nothing is given up for it. Read access is resolved through
    ``get_board_for_user`` on the board id, not through the relation, so scoping
    is unchanged; and because ``actor_id`` is a local column rather than a join,
    serializing a page of events cannot N+1 on the actor. Row lifecycle belongs
    to retention pruning (``manage.py prune_board_events``), not to referential
    integrity.

    The one sanctioned rewrite (#1816)
    ----------------------------------
    ``manage.py purge_card_history`` is an operator's erase-on-request, and a
    card's stored payloads (``card.created``, ``card.updated``,
    ``card.unarchived`` and the ``card``/``movement`` objects of
    ``card.moved``) hold its title, description, block reason, notes, custom
    field values and external reference. Deleting those rows would put gaps in a cursor
    stream that consumers page through, so the purge **redacts** them instead:
    the content values become ``null``, every key stays, and ``redacted_at``
    records when. Nothing else updates a stored row.
    """

    board_id = models.BigIntegerField(
        help_text="Board this event belongs to. Deliberately not a ForeignKey — see the model docstring.",
    )
    event = models.CharField(
        max_length=64,
        help_text="Event type, exactly as broadcast over the WebSocket (e.g. 'card.moved').",
    )
    data = models.JSONField(
        default=dict,
        help_text="The broadcast payload, verbatim — identical to the WebSocket frame's 'data' object.",
    )
    # The API wording of this field is BoardEventSerializer.Meta.extra_kwargs.
    actor_id = models.BigIntegerField(
        null=True,
        blank=True,
        help_text="User who caused the event; NULL for events with no authenticated actor.",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    redacted_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text=(
            "When purge_card_history redacted this row's card content (#1816); "
            "NULL for a row that was never redacted."
        ),
    )

    class Meta:
        db_table = "board_events"
        # id order is the feed's contract: the `after` cursor is an id. Ids are
        # drawn at INSERT, not at COMMIT, so id order is insertion order, and a
        # lower id can commit after a higher one (#2053). Paging the feed stays
        # gap-free because every read that moves a cursor over rows (the REST
        # feed, its 410 next_cursor, the webhook dispatcher) stops at
        # services.feed.feed_horizon, below which nothing is uncommitted, and
        # every insert goes through broadcast.persist_board_event, which draws
        # the id under the shared feed lock the horizon probes (board.deleted
        # excepted, see there). A webhook's "latest" start point
        # (webhooks.dispatch.latest_event_id) uses the horizon too, but falls
        # back to the newest id when a write stays open past its probes, so an
        # event written before the request can then be left out. Never reorder
        # by created_at: two rows can share a timestamp.
        ordering = ["id"]
        indexes = [
            # Serves the only read query the feed has: board scope + id > cursor,
            # returned in id order.
            models.Index(fields=["board_id", "id"], name="bev_board_id_idx"),
            # Serves the retention pruner's single scan.
            models.Index(fields=["created_at"], name="bev_created_idx"),
        ]

    def __str__(self):
        return f"{self.pk} / board {self.board_id} / {self.event}"


class BoardEventPruneMark(models.Model):
    """The prune record's type-blind part for one board (#2058, #2079).

    Why this exists
    ---------------
    A feed cursor is expired only if an event *after* it was pruned. Without a
    record of what was pruned, the feed had to guess from what survived: a
    missing cursor row plus newer rows meant 410. That guess is wrong both
    ways. A consumer idle on a quiet board for longer than retention lost its
    cursor row, missed nothing, and still got 410 when the next event arrived;
    and a consumer whose missed events were all pruned, with nothing newer yet,
    got an empty 200 and never learned it had lost events.

    #2058 recorded the highest pruned id per board here. #2079 moved the exact
    record to ``BoardEventPruneTypeMark``, per event type, so that a reader is
    not expired by a pruned row it could never have seen. This row keeps what
    has no type detail, in two columns that differ in who they count for:

    * ``max_pruned_id`` counts for **every reader and every webhook**, the
      conservative direction. It holds a mark a #2058 pruner wrote before the
      per-type marks existed, kept as is with no data migration. That pruner
      only ever ran on builds from main, and if one is still running it raises
      this too. The current pruner never raises it, and writes 0 on a new row.
    * ``unrecorded_floor`` counts for **change-feed readers only**. A board's
      first prune by the current pruner sets it one below the lowest id that
      batch deleted: a pre-#2058 pruner recorded nothing, can only have removed
      ids below that, and without this those gaps would go unreported once the
      board has a record. A webhook does not count it, because webhooks ship in
      the same release as the record, so no released install has a webhook older
      than it; counting it would expire a webhook at cursor 0 for events it
      could never have received. The exposure is a build from main that ran
      webhooks before #2058, or a pre-#2058 pruner still scheduled on 1.3, which
      the upgrade guide tells operators not to do.

    Invariants
    ----------
    * Only ``manage.py prune_board_events`` writes it, in the same transaction
      as the batch delete it describes.
    * Monotonic: the current pruner only inserts a missing row, and a #2058
      pruner takes ``GREATEST(stored, new)`` on ``max_pruned_id``.
    * It is only correct while that command is the sole thing that deletes
      ``BoardEvent`` rows. ``purge_card_history`` redacts rather than deletes
      for exactly this reason (see ``BoardEvent``).
    * Every recording prune leaves a row here, so a board with no row has no
      type marks either.

    No row means "never pruned since this table existed", not "never pruned":
    an install that pruned before #2058 has no mark, and the feed keeps its
    previous inference for such a board rather than reading the absence as
    "nothing lost".

    ``board_id`` is a plain integer primary key, not a ForeignKey, for the same
    reason ``BoardEvent.board_id`` is: events outlive their board, and so must
    the record of which of them were pruned. This model is never serialized.
    """

    board_id = models.BigIntegerField(
        primary_key=True,
        help_text="Board whose change feed was pruned. Deliberately not a ForeignKey — see the model docstring.",
    )
    max_pruned_id = models.BigIntegerField(
        help_text=(
            "Events of this board at or below this id were deleted with no type recorded, "
            "so it counts for every reader and webhook. 0 if none. Never decreases."
        ),
    )
    unrecorded_floor = models.BigIntegerField(
        default=0,
        db_default=0,
        help_text=(
            "One below the lowest id of this board's first recorded prune: anything a "
            "pre-#2058 pruner removed is below it. Counts for change-feed readers only."
        ),
    )

    class Meta:
        db_table = "board_event_prune_marks"

    def __str__(self):
        return f"board {self.board_id} pruned through {self.max_pruned_id}"


class BoardEventPruneTypeMark(models.Model):
    """The highest event id pruned from one board, per event type and owner (#2079).

    These rows expire a cursor only for a pruned event *its reader could have
    seen*; the type-blind ``BoardEventPruneMark`` still counts on top of them.
    ``boards.services.feed.prune_marks`` filters these rows with the same
    rule the feed filters ``BoardEvent`` rows with, which is why ``event`` and
    ``actor_id`` have the same names here, and a webhook narrows further to the
    types it subscribes to. One row per type, rather than one per visibility
    class, because a webhook's subscription can name any subset of types.

    ``actor_id`` is the owner of a per-user event (``PER_USER_EVENTS``) and 0 for
    every other row, so that the uniqueness below holds (NULLs would not
    collide). Size is bounded by the board's distinct event types plus three per
    user with a pruned star or saved filter, and a row is a few integers.

    Same invariants as ``BoardEventPruneMark``: written only by
    ``prune_board_events`` in the delete's transaction, monotonic, not a
    ForeignKey, never serialized.
    """

    board_id = models.BigIntegerField(
        help_text="Board whose change feed was pruned. Deliberately not a ForeignKey — see BoardEventPruneMark.",
    )
    event = models.CharField(max_length=64, help_text="Event type of the pruned rows.")
    actor_id = models.BigIntegerField(
        default=0,
        db_default=0,
        help_text="Owner of a per-user event; 0 for every other event type.",
    )
    max_pruned_id = models.BigIntegerField(
        help_text="Highest BoardEvent id of this board, type and owner that was deleted. Never decreases.",
    )

    class Meta:
        db_table = "board_event_prune_type_marks"
        constraints = [
            # Also the index every read uses: board_id is its leading column.
            models.UniqueConstraint(fields=["board_id", "event", "actor_id"], name="bev_prune_type_mark_uniq"),
        ]

    def __str__(self):
        return f"board {self.board_id} {self.event} pruned through {self.max_pruned_id}"


class CustomFieldSet(models.Model):
    """A named, ordered group of a board's card custom fields (#2570).

    Display grouping only: a set has no values of its own and does not count
    against ``CustomFieldDefinition.MAX_PER_BOARD``. Membership lives on the
    definition (``CustomFieldDefinition.field_set``, SET_NULL), so a field is in
    at most one set and deleting a set ungroups its fields rather than deleting
    them. Entry requirements (#1923) will reference a set; nothing here
    enforces anything.

    ``SET_CAP`` is a count over a board's rows, so like the field caps it is
    enforced at the serializer boundary and re-checked in the viewset under the
    board row lock (``boards.serializers.assert_field_set_cap``).

    ``swimlanes`` is an M2M rather than a JSON id list (owner ruling,
    2026-11-24): a deleted swimlane drops out of every set through the CASCADE
    on the through table, so no list can name a lane that no longer exists.
    """

    SET_CAP = 10
    MAX_DESCRIPTION_LENGTH = 120

    class Size(models.TextChoices):
        COLLAPSED = "collapsed", "Collapsed"
        SUMMARY = "summary", "Summary"
        EXPANDED = "expanded", "All fields"

    class Scope(models.TextChoices):
        ALL = "all", "Every card"
        SWIMLANES = "swimlanes", "Only cards in these swimlanes"

    uid = models.CharField(max_length=16, unique=True, editable=False, default=_generate_uid)
    board = models.ForeignKey(Board, on_delete=models.CASCADE, related_name="custom_field_sets")
    name = models.CharField(max_length=100)
    description = models.CharField(max_length=MAX_DESCRIPTION_LENGTH, blank=True, null=True)
    position = models.IntegerField(default=0)
    default_size = models.CharField(
        max_length=10, choices=Size.choices, default=Size.SUMMARY, db_default=Size.SUMMARY,
    )
    scope = models.CharField(
        max_length=10, choices=Scope.choices, default=Scope.ALL, db_default=Scope.ALL,
    )
    swimlanes = models.ManyToManyField(Swimlane, blank=True, related_name="custom_field_sets")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "custom_field_sets"
        ordering = ["position", "id"]
        # Built with the new table, so exempt from the concurrent-build rule.
        # Name uniqueness makes a set addressable by name, which export/import
        # re-keys on (the StageTrack precedent).
        constraints = [
            models.UniqueConstraint(fields=["board", "name"], name="custom_field_set_board_name_uniq"),
        ]

    def __str__(self):
        return f"{self.board_id} / {self.name}"


class NumberStyle(models.TextChoices):
    """The number-format preset a definition was set up with (#3017).

    Shared by :class:`CustomFieldDefinition` and
    :class:`SwimlaneCustomFieldDefinition` (each exposes it as a nested
    ``NumberStyle`` attribute). Display-only intent metadata: renderers keep
    reading ``number_prefix`` / ``number_suffix`` / ``number_decimals``, and
    the stored value is never rescaled by it — a percent field stores ``"25"``
    for 25%. It drives the editor's preset control and, later, how the
    derived-field engine (#2665) reads a percent (``value / 100``). Fields
    created before #3017, including legacy ones with a ``%`` suffix, stay
    ``plain``.
    """

    PLAIN = "plain", "Number"
    PERCENT = "percent", "Percent"
    CURRENCY = "currency", "Currency"


#: The threshold-marking columns (#1122, #2217, #2219) and their "off" values, shared
#: by both definition models, their serializers and the redaction in
#: ``boards.permissions``.
THRESHOLD_DEFAULTS = {
    "threshold_direction": "",
    "threshold_warn": None,
    "threshold_alert": None,
    "threshold_warn_days": None,
    "threshold_alert_days": None,
    "threshold_low_alert": None,
    "threshold_low_warn": None,
    "threshold_high_warn": None,
    "threshold_high_alert": None,
    "threshold_warn_date": None,
    "threshold_alert_date": None,
}


class CustomFieldDefinition(models.Model):
    """A typed metadata field that every card on one board may carry (#371).

    Labels are untyped tags: they can say "backend" but not "hypervisors = 4".
    A definition is the *schema* half of that — the board-scoped declaration of
    a name, a type, and (for dropdowns) the permitted choices. The per-card half
    is :class:`CustomFieldValue`.

    Why an auto PK plus ``uid`` rather than the UUID PK the issue sketched:
    every other board-scoped model here (Column, Swimlane, Label, Card) uses an
    integer PK for the URL and a random ``uid`` as the stable external handle,
    and the nested routers, the WebSocket payloads and the export format all
    assume that shape. A UUID PK on this one model would buy nothing the ``uid``
    does not already provide and would make it the odd one out.

    The two caps below are enforced at the serializer boundary (see
    ``boards.serializers.assert_definition_caps``) rather than by a database
    constraint, because neither is expressible as one: both are counts over a
    board's rows.
    """

    class FieldType(models.TextChoices):
        """Value types a definition can declare. Casting/validation is per type."""
        TEXT = "text"
        NUMBER = "number"
        DATE = "date"
        DROPDOWN = "dropdown"
        CHECKBOX = "checkbox"
        # Text-backed like every other type; the value is validated as an
        # absolute http(s) URL on write (#1390, see
        # ``boards.serializers._normalize_custom_field_value``).
        URL = "url", "URL"
        # Several of the definition's ``choices_json`` at once (#1391). Still
        # text-backed: the value is a canonical compact JSON array string,
        # entries ordered as in ``choices_json`` (see
        # ``boards.custom_field_types``). The wire value stays a string.
        MULTI_SELECT = "multi_select", "Multi-select"
        # One person (#1392, ADR 0037). Still text-backed: the value is the
        # user's id as a decimal string, checked against the board's member
        # list on write and kept when the person leaves. The database does not
        # enforce the reference, so every reader has to resolve it.
        PERSON = "person", "Person"

    # EAV with a cap: /full/ joins every card against every value row, so an
    # uncapped field count is a Cartesian blow-up waiting to happen. 500 cards
    # x 30 fields = 15,000 value rows, which the prefetch handles in one query.
    MAX_PER_BOARD = 30
    # Card-face real estate. The card is a summary, not a record view.
    MAX_PINNED_PER_BOARD = 2
    # Dimension fields (#1922) pin from their own pool: they render as state
    # chips under the title, not as value chips in the metadata row, so they
    # never take one of the two generic pin slots.
    MAX_PINNED_DIMENSIONS_PER_BOARD = 3
    # Cap on a stored value, enforced in the serializer. It is not cosmetic: the
    # (field_definition, value) index below is a btree, and PostgreSQL rejects an
    # index tuple larger than ~2704 bytes at INSERT time. 500 characters cannot
    # exceed that even at 4 bytes per character, so no legal value can be written
    # and then fail to index. Raising this cap later is backward compatible;
    # lowering it is not, so it starts deliberately conservative.
    MAX_VALUE_LENGTH = 500

    uid = models.CharField(max_length=16, unique=True, editable=False, default=_generate_uid)
    board = models.ForeignKey(
        Board, on_delete=models.CASCADE, related_name="custom_field_definitions"
    )
    name = models.CharField(max_length=100)
    field_type = models.CharField(
        max_length=20, choices=FieldType.choices, default=FieldType.TEXT
    )
    choices_json = models.JSONField(
        default=list,
        blank=True,
        help_text=(
            "Permitted values, used only when field_type is 'dropdown'. Stored on "
            "the definition rather than in a separate table so the choices are "
            "always loaded with the field they belong to."
        ),
    )
    position = models.IntegerField(default=0)
    show_on_card = models.BooleanField(
        default=False,
        help_text="Pin this field's value to the card face. Max 2 per board.",
    )
    # Deprecated (#1433): kept for the 1.x API contract and never enforced in
    # 1.x; column entry requirements (#1923) are the per-column rule. The
    # help_text below is left as-is because changing it emits an AlterField
    # migration; the API description lives in visiban/field_enforcement.py.
    is_required = models.BooleanField(
        default=False,
        help_text=(
            "Declared but NOT enforced in v1 — the column exists so the flag can "
            "be set and read before enforcement lands. Do not add enforcement "
            "without a release note: it would turn existing valid card writes "
            "into 400s."
        ),
    )
    help_text = models.CharField(max_length=255, blank=True)
    # Display-only number formatting (#1391). Meaningful only when field_type is
    # "number" — the serializer refuses them on any other type and clears them
    # when a field is retyped away from number. They never touch the stored
    # value: CustomFieldValue.value stays the plain number string, so export,
    # filtering and sorting all keep working on the raw number. Typed columns
    # rather than a JSON config blob so the API schema (and the fuzz/parity
    # checks built on it) can describe each option exactly. ``db_default`` keeps
    # a database DEFAULT so pre-0065 code still running mid-deploy can INSERT.
    number_prefix = models.CharField(max_length=10, blank=True, default="", db_default="")
    number_suffix = models.CharField(max_length=10, blank=True, default="", db_default="")
    # Fixed decimal places for display; null means "as typed" (pre-#1391 behavior).
    number_decimals = models.PositiveSmallIntegerField(null=True, blank=True)
    # The preset that filled the three options above (#3017); see NumberStyle.
    # ``db_default`` so old pods mid-deploy can still INSERT (same reason as
    # number_prefix), and so the AddField is metadata-only.
    NumberStyle = NumberStyle
    number_style = models.CharField(
        max_length=10, choices=NumberStyle.choices,
        default=NumberStyle.PLAIN, db_default=NumberStyle.PLAIN,
    )
    # Per-choice display color (#1391): ``{choice_text: palette_key}``, keys a
    # subset of ``choices_json`` and values from the closed palette in
    # ``boards.custom_field_types.CHOICE_COLOR_KEYS`` — palette *keys*, never
    # hex, so the frontend owns the light/dark rendering and contrast. A
    # separate map rather than objects inside ``choices_json`` so ``choices``
    # stays the plain string list every existing client, export and template
    # reads. Display-only: values are never touched. The serializer prunes
    # entries for choices that no longer exist and clears the map when the
    # field is retyped away from a choice type. ``db_default`` keeps a database
    # DEFAULT so pre-0066 code still running mid-deploy can INSERT.
    #
    # Superseded in part 2026-11-20 (#2096, "custom colors everywhere"): a
    # value may also be a custom ``#RRGGBB`` hex, stored upper-cased. The
    # frontend now derives a legible light/dark pair for any hex through its
    # contrast helper, so "palette keys, never hex" no longer protects contrast.
    # Palette keys still render as before; the column and its shape are
    # unchanged (no migration), only the accepted values widened.
    choice_colors = models.JSONField(
        default=dict, blank=True, db_default=models.Value({}, output_field=models.JSONField()),
    )

    # Threshold marking (#1122). Display-only, like number formatting: the
    # card face marks a value that crosses a threshold with a shape and bold
    # weight (never a hue; red/amber are reserved for urgency and priority).
    # ``threshold_direction`` "" means off. Number fields use the float pair;
    # date fields use the signed day-offset pair (value date minus today, in
    # the viewer's timezone), so the two types never share a column whose
    # meaning depends on the type. Every rule (direction/value coupling,
    # strict warn/alert ordering, bounds) is serializer-level, like the rest
    # of this model, so there is no CheckConstraint. Float rather than
    # Decimal so DRF serializes a JSON number, which the client compares
    # directly. ``db_default`` keeps a DEFAULT so pre-0101 code mid-deploy
    # can INSERT; the value columns are nullable for the same reason.
    #
    # #2219 adds two shapes, each in columns of its own: ``band`` (number
    # fields; too low or too high) in the four low/high columns, and fixed
    # dates (date fields; the value is compared with that date, not with
    # today) in the date pair, which reuses ``above`` / ``below``. A new
    # shape never puts a value in an older column: a client from before it
    # finds both of those null and shows no mark, where a reused column
    # would make it mark the wrong values.
    class ThresholdDirection(models.TextChoices):
        OFF = "", "Off"
        ABOVE = "above", "Above"
        BELOW = "below", "Below"
        BAND = "band", "Band"

    threshold_direction = models.CharField(
        max_length=5, choices=ThresholdDirection.choices, blank=True,
        default="", db_default="",
    )
    threshold_warn = models.FloatField(null=True, blank=True)
    threshold_alert = models.FloatField(null=True, blank=True)
    threshold_warn_days = models.SmallIntegerField(null=True, blank=True)
    threshold_alert_days = models.SmallIntegerField(null=True, blank=True)
    threshold_low_alert = models.FloatField(null=True, blank=True)
    threshold_low_warn = models.FloatField(null=True, blank=True)
    threshold_high_warn = models.FloatField(null=True, blank=True)
    threshold_high_alert = models.FloatField(null=True, blank=True)
    threshold_warn_date = models.DateField(null=True, blank=True)
    threshold_alert_date = models.DateField(null=True, blank=True)
    # Dimension fields (#1921): a dropdown whose choices each resolve to
    # ``open``, ``satisfied`` or ``not_applicable``. A stage track (#1920) is a
    # dimension bound to a column through ``StageTrack``. ``choice_resolutions``
    # is a parallel map like ``choice_colors`` (keys a subset of
    # ``choices_json``), so ``choices`` stays the plain string list; a choice
    # missing from the map, and an unset value, resolve to ``open``. Both are
    # valid only on a dropdown (serializer-enforced). Transitions between
    # values are free-form. db_default so pre-0111 code mid-deploy can INSERT.
    is_dimension = models.BooleanField(default=False, db_default=False)
    choice_resolutions = models.JSONField(
        default=dict, blank=True, db_default=models.Value({}, output_field=models.JSONField()),
    )
    # The field set this field displays under (#2570); null means "Other
    # fields". SET_NULL so deleting a set ungroups, never deletes. Written only
    # through the field-set endpoint, never a definition PATCH, so membership
    # has one write path. Index built concurrently (0139).
    field_set = models.ForeignKey(
        CustomFieldSet, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="fields", db_index=False,
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "custom_field_definitions"
        ordering = ["position", "id"]
        # (board, position) keeps the display order unambiguous — the reorder
        # action does a two-pass update to stay inside it, same as columns.
        # (board, name) makes a field addressable by name, which the CSV export
        # header and the (future) import both rely on.
        unique_together = [("board", "position"), ("board", "name")]
        indexes = [models.Index(fields=["field_set"], name="cfdef_field_set_idx")]

    def __str__(self):
        return f"{self.board_id} / {self.name}"


class CustomFieldValue(models.Model):
    """One card's value for one :class:`CustomFieldDefinition` (#371).

    A single ``value`` text column holds every type. The alternative — one
    typed column per type — trades a cast for a table full of sparse nulls and
    a migration every time a type is added; casting and validation live in the
    serializer instead. Typed columns (``value_number``, ``value_date``) are
    deferred to the enterprise analytics work that would actually need SUM/AVG.

    A row is only written when a card has a value: clearing a field deletes the
    row rather than storing an empty string, so "unset" has exactly one
    representation.
    """

    card = models.ForeignKey(
        Card, on_delete=models.CASCADE, related_name="custom_field_values"
    )
    field_definition = models.ForeignKey(
        CustomFieldDefinition, on_delete=models.CASCADE, related_name="values"
    )
    value = models.TextField(blank=True)
    # When ``value`` last really changed (#2651): age in state for the
    # dimension matrix and the health roll-up. Written by
    # ``boards.services.custom_fields`` only when the stored value differs, so
    # re-saving the same choice keeps the clock. A choice rename (#3489) is the
    # exception: it rewrites ``value`` and leaves this alone, because the card's
    # state did not change. Kept on the value row rather
    # than in a table of its own so the card read carries it in the
    # ``custom_field_values`` prefetch it already runs (no added query).
    # Clearing a value deletes the row, so a cleared field has no time here;
    # its "not set" age is the card's ``column_entered_at`` (the matrix design).
    # Nullable, no default: rows older than this column are backfilled from
    # CardActivity where history exists (migration 0152) and stay NULL
    # ("unknown") otherwise, as does a row an older release inserts during a
    # rolling upgrade, and a row the CSV import or the seed/demo commands
    # create (they do not stamp it; it is stamped on the next real edit).
    value_changed_at = models.DateTimeField(
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
    )

    class Meta:
        db_table = "custom_field_values"
        # No Meta.ordering: ordering by the definition's position would force a
        # join on every query that touches this table. The read path orders
        # explicitly in its Prefetch queryset instead, paying for the join once.
        unique_together = [("card", "field_definition")]
        indexes = [
            # Supports "which cards have <value> for <field>" lookups: locking
            # the cards a choice rename moves, the rename itself and the
            # per-choice card counts (#3489).
            models.Index(
                fields=["field_definition", "value"], name="cfv_definition_value_idx"
            ),
        ]

    def __str__(self):
        return f"{self.card_id} / {self.field_definition_id}"


class CardDimensionPlanManager(models.Manager):
    """Only the plans whose field is a dimension now (#3488).

    Turning Dimension off keeps a field's plans and hides them, so that turning
    it back on brings them back. The filter is here, on the default manager,
    and not a queryset method each reader calls: ``card.dimension_plans`` and a
    bare ``Prefetch`` use the default manager, so a new reader cannot show a
    hidden plan by forgetting it.

    A filtering default manager has three limits to know about:

    * a lookup *across* the relation (``Card.objects.filter(dimension_plans__...)``)
      joins the table and never sees this filter; add ``is_dimension`` there;
    * cascades and ``SET_NULL`` go through the base manager, which must stay
      unfiltered (do not set ``Meta.base_manager_name``), or deleting a card
      would fail on the hidden plan still pointing at it;
    * ``manage.py dumpdata`` leaves hidden plans out unless ``--all`` is passed.
    """

    def get_queryset(self):
        return super().get_queryset().filter(field_definition__is_dimension=True)


class CardDimensionPlan(models.Model):
    """Who owns a card's dimension and what happens next (#1922).

    One optional row per (card, dimension field). It is separate from
    :class:`CustomFieldValue` on purpose: clearing a dimension's value deletes
    its value row ("unset" has one representation), and an owner and a next
    action are most useful exactly while the dimension is still open and may
    have no value yet. A row with no owner, no next action and no target date
    is deleted rather than kept, so "no plan" also has one representation.

    ``target_date`` drives the card face's "N need attention" count: an open
    dimension past its target date needs attention. A card nobody has planned
    therefore never reads as needing attention.

    A plan outlives its field's Dimension switch: while the field is not a
    dimension the row is kept but hidden (:class:`CardDimensionPlanManager`).
    It goes when the card or the field is deleted.
    """

    NEXT_ACTION_MAX_LENGTH = 200

    # Declared first, so it is the default manager that related managers and
    # prefetches use.
    objects = CardDimensionPlanManager()
    # Hidden plans included. Say why at each use.
    all_objects = models.Manager()

    card = models.ForeignKey(
        Card, on_delete=models.CASCADE, related_name="dimension_plans"
    )
    field_definition = models.ForeignKey(
        CustomFieldDefinition, on_delete=models.CASCADE, related_name="dimension_plans"
    )
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+",
    )
    next_action = models.CharField(
        max_length=NEXT_ACTION_MAX_LENGTH, blank=True, default="", db_default="",
    )
    target_date = models.DateField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+",
    )

    class Meta:
        db_table = "card_dimension_plans"
        # Built with the new, empty table (CreateModel), so no lock on a
        # populated table; see docs/development/database-migrations.md.
        constraints = [
            models.UniqueConstraint(
                fields=["card", "field_definition"], name="card_dimension_plan_uniq",
            ),
        ]

    def __str__(self):
        return f"{self.card_id} / {self.field_definition_id}"


class SwimlaneCustomFieldDefinition(models.Model):
    """A typed metadata field that every swimlane row on one board may carry (#1140).

    The row-level counterpart to :class:`CustomFieldDefinition`. A swimlane
    represents an entity — an account, a customer, a project, a candidate — and
    before this everything but ``name``/``contact_email``/``notes`` had to be
    stuffed into ``notes`` as prose that cannot be filtered or sorted.

    **Why a separate table rather than a ``target_type`` discriminator on
    :class:`CustomFieldDefinition`:** the discriminator shares one row space
    between two owners, and every existing card-level reader would then have to
    filter for its own scope or silently start seeing row fields. Three of those
    readers reach a 1.0 response body — ``BoardFullSerializer``'s
    ``custom_field_definitions``, the CSV export header list, and the per-board
    cap count — so a missed filter is a contract break that no test failure
    announces. It would also mean altering ``unique_together`` and adding a
    check constraint on a populated ``custom_field_values`` table, which under
    ``docs/development/database-migrations.md`` is three migrations, two of them
    ``atomic = False`` and therefore without rollback. A second table costs one
    ``CreateModel`` pair and changes no existing response.

    What is *not* duplicated is the behavior: the type enum below is
    :class:`CustomFieldDefinition`'s by reference, and the value normalizer, the
    validator hooks and the cap helper in ``boards.serializers`` are shared
    outright. Same pattern, second owner.
    """

    #: One enum, referenced rather than copied — a second copy of the enum would
    #: be free to drift, and the TypeScript side has a single ``CustomFieldType``
    #: union that both models' definitions are checked against.
    FieldType = CustomFieldDefinition.FieldType

    # Re-derived for swimlane cardinality rather than copied from the card cap
    # of 30, whose justification does not transfer. That cap bounds the /full/
    # join per card: 30 fields x the board's cards, 15,000 value rows on a
    # 500-card board. (No import cap bounds the card count to 500: since #3164
    # one import may write 5,000 cards, ``_IMPORT_MAX_CARDS``, and boards grow
    # past any import through the API.) The parallel row ceiling is
    # ``_IMPORT_MAX_SWIMLANES`` = 100, so the join constraint alone would permit
    # 300 per field-set — it does not bind. What binds is that row values ride
    # in the *same* /full/ response as card values. The cap was 15 (100 lanes x
    # 15 = 1,500 value rows, one prefetch query) until #2438 raised it to card
    # parity: 100 lanes x 30 fields = up to ~3,000 value rows, still one
    # prefetch query and a fifth of a 500-card board's card side. The raise is gated on the benchmark (``benchmark
    # --swimlane-fields``): query count is flat in the field count, and the
    # payload grows linearly with the rows. Only 18 fields show on a band (2 +
    # 16 details, #2439); the rest are reached through Hidden, search and filters.
    # Raising a cap later is backward compatible; lowering it is not, so any
    # further raise needs the same measurement.
    MAX_PER_BOARD = 30
    # Server-side cap on `show_on_row`, kept for the 1.0 API contract. Since 1.3
    # the flag has no effect on the board (#2303): the swimlane header band
    # shows the first two fields by order and the rest behind `+N`, and the UI
    # no longer reads or writes the flag. History: the cap was 3 until #1416
    # raised it so the Sales Territory (Overlay) demo could pin AD, AE, OAE, OSA
    # and SVC, and #1417 kept it at 8 when chips stacked down the old sticky
    # label column (removed in #2271). Raising it stays backward compatible;
    # lowering it does not.
    MAX_PINNED_PER_BOARD = 8
    # Referenced, not re-chosen. The constraint behind the number is the same
    # one the card model documents: ``scfv_definition_value_idx`` is a btree,
    # and PostgreSQL rejects an index tuple over ~2704 bytes at INSERT time, so
    # no legal value may be writable and then fail to index. Two independently
    # chosen limits on the same constraint would be free to drift.
    MAX_VALUE_LENGTH = CustomFieldDefinition.MAX_VALUE_LENGTH

    uid = models.CharField(max_length=16, unique=True, editable=False, default=_generate_uid)
    board = models.ForeignKey(
        Board, on_delete=models.CASCADE, related_name="swimlane_custom_field_definitions"
    )
    name = models.CharField(max_length=100)
    field_type = models.CharField(
        max_length=20,
        choices=CustomFieldDefinition.FieldType.choices,
        default=CustomFieldDefinition.FieldType.TEXT,
    )
    choices_json = models.JSONField(
        default=list,
        blank=True,
        help_text=(
            "Permitted values, used only when field_type is 'dropdown'. Stored on "
            "the definition rather than in a separate table so the choices are "
            "always loaded with the field they belong to."
        ),
    )
    position = models.IntegerField(default=0)
    show_on_row = models.BooleanField(
        default=False,
        help_text="Pin this field's value to the swimlane row header. Max 3 per board.",
    )
    is_admin_only = models.BooleanField(
        default=True,
        help_text=(
            "Serve this field's values only to board admins, reusing the existing "
            "SwimlaneSerializer/SwimlaneAdminSerializer split rather than adding a "
            "second visibility rule. Defaults to True because the default is not "
            "symmetrically reversible: loosening a field later is an additive, "
            "per-field admin action, while tightening one would change what an "
            "existing install already exposes — a 1.0 contract break. Rows carry "
            "entity data (this model was called Customer until migration 0005), "
            "so the safe default is the closed one."
        ),
    )
    # Deprecated (#1433): kept for the 1.x API contract and never enforced in
    # 1.x; column entry requirements (#1923) are the per-column rule. The
    # help_text below is left as-is because changing it emits an AlterField
    # migration; the API description lives in visiban/field_enforcement.py.
    is_required = models.BooleanField(
        default=False,
        help_text=(
            "Declared but NOT enforced in v1 — the column exists so the flag can "
            "be set and read before enforcement lands. Do not add enforcement "
            "without a release note: it would turn existing valid swimlane writes "
            "into 400s."
        ),
    )
    class BandVisibility(models.TextChoices):
        BAND = "band", "Band"
        DETAILS = "details", "Details"
        HIDDEN = "hidden", "Hidden"

    # Where the field shows on a lane band (#2439). NULL means "derived from
    # position" and is what every pre-#2439 row holds: a board whose rows are
    # all NULL resolves at read time to the first two Band and the rest
    # Details, its cap grown to fit (#2658; an admin may mark up to six Band,
    # #2663). The first tier-affecting write materializes exactly that, every
    # NULL row and the grown cap, under the board lock (``boards.services.lane_field_tiers``), so after that a
    # reorder never moves a field between tiers. Nullable rather than a
    # ``db_default`` because the legacy tier depends on position, which a
    # column default cannot express.
    band_visibility = models.CharField(
        max_length=10, choices=BandVisibility.choices, null=True, blank=True,
    )
    help_text = models.CharField(max_length=255, blank=True)
    # Display-only number formatting (#1391) — same columns and same rules as
    # CustomFieldDefinition's; see the notes there. Duplicated because the two
    # models deliberately share no abstract base.
    number_prefix = models.CharField(max_length=10, blank=True, default="", db_default="")
    number_suffix = models.CharField(max_length=10, blank=True, default="", db_default="")
    number_decimals = models.PositiveSmallIntegerField(null=True, blank=True)
    # #3017 — same column and rules as CustomFieldDefinition.number_style.
    NumberStyle = NumberStyle
    number_style = models.CharField(
        max_length=10, choices=NumberStyle.choices,
        default=NumberStyle.PLAIN, db_default=NumberStyle.PLAIN,
    )
    # Per-choice display color (#1391; hex since #2096) — same column and same
    # rules as CustomFieldDefinition.choice_colors; see the notes there.
    choice_colors = models.JSONField(
        default=dict, blank=True, db_default=models.Value({}, output_field=models.JSONField()),
    )
    # Threshold marking (#2217): same columns, meaning and serializer-level
    # rules as CustomFieldDefinition's (#1122, #2219); see the notes there. One rule is
    # the lane model's own: on an ``is_admin_only`` field the config is for
    # board admins, like the field's values, although the rest of the
    # definition reaches every role. ``boards.permissions
    # .without_admin_only_lane_thresholds`` applies it on every read surface.
    ThresholdDirection = CustomFieldDefinition.ThresholdDirection
    threshold_direction = models.CharField(
        max_length=5, choices=CustomFieldDefinition.ThresholdDirection.choices, blank=True,
        default="", db_default="",
    )
    threshold_warn = models.FloatField(null=True, blank=True)
    threshold_alert = models.FloatField(null=True, blank=True)
    threshold_warn_days = models.SmallIntegerField(null=True, blank=True)
    threshold_alert_days = models.SmallIntegerField(null=True, blank=True)
    threshold_low_alert = models.FloatField(null=True, blank=True)
    threshold_low_warn = models.FloatField(null=True, blank=True)
    threshold_high_warn = models.FloatField(null=True, blank=True)
    threshold_high_alert = models.FloatField(null=True, blank=True)
    threshold_warn_date = models.DateField(null=True, blank=True)
    threshold_alert_date = models.DateField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "swimlane_custom_field_definitions"
        ordering = ["position", "id"]
        # Same two reasons as the card-level model: (board, position) keeps the
        # display order unambiguous for the two-pass reorder, and (board, name)
        # makes a field addressable by name, which the export header relies on.
        unique_together = [("board", "position"), ("board", "name")]

    def __str__(self):
        return f"{self.board_id} / {self.name}"


class SwimlaneCustomFieldValue(models.Model):
    """One swimlane's value for one :class:`SwimlaneCustomFieldDefinition` (#1140).

    Storage decisions are :class:`CustomFieldValue`'s, deliberately: one untyped
    text column for every type, casting and validation at the serializer
    boundary, and a row written only when a value exists so that "unset" has
    exactly one representation. Typed columns stay deferred to the enterprise
    analytics work that would actually need SUM/AVG.

    Values die with their swimlane through the FK cascade, and with their board
    through ``Swimlane.board``'s cascade — no cleanup path of its own.
    """

    swimlane = models.ForeignKey(
        Swimlane, on_delete=models.CASCADE, related_name="custom_field_values"
    )
    field_definition = models.ForeignKey(
        SwimlaneCustomFieldDefinition, on_delete=models.CASCADE, related_name="values"
    )
    value = models.TextField(blank=True)

    class Meta:
        db_table = "swimlane_custom_field_values"
        # No Meta.ordering, same reason as CustomFieldValue: ordering by the
        # definition's position would force a join on every query touching this
        # table. The read path orders explicitly in its Prefetch queryset.
        unique_together = [("swimlane", "field_definition")]
        indexes = [
            models.Index(
                fields=["field_definition", "value"], name="scfv_definition_value_idx"
            ),
        ]

    def __str__(self):
        return f"{self.swimlane_id} / {self.field_definition_id}"


class CardRelation(models.Model):
    """A typed, directional link between two cards on the same board (#449).

    **Why one canonical direction rather than two mirrored rows or a symmetric
    M2M:** "A blocks B" and "B is blocked by A" are the same fact stated from
    two ends. Storing both would make every write a two-row transaction and
    leave the pair free to drift out of sync; storing one and deriving the
    inverse at read time makes the inverse unrepresentable-as-wrong. The
    serializer resolves direction by asking which side of the row the card in
    hand sits on: rows reached through ``outgoing_relations`` read forwards
    ("blocks"), rows reached through ``incoming_relations`` read backwards
    ("blocked by").

    **Why same-board only:** enforced in the view, not here — Django's
    ``CheckConstraint`` cannot span a join, so ``from_card.board_id ==
    to_card.board_id`` has no database-level expression. Cross-board relations
    are deferred, and admitting one would leak the existence and title of a
    card on a board the requesting user may not be a member of.

    **Cycles:** self-relations are rejected by ``cardrel_no_self_relation``
    below and direct two-cycles (A blocks B while B blocks A) by the
    serializer. Longer cycles (A→B→C→A) are deliberately NOT detected: that
    needs an unbounded graph walk on the write path against the busiest table
    in the schema, and nothing in v1 consumes the graph as an ordering — the
    only readers are a count and a list, both of which render correctly in a
    cycle. Revisit if "auto-clear when the blocker resolves" ever lands, where
    a cycle becomes a livelock rather than a curiosity.
    """

    class Type(models.TextChoices):
        """Relation types. ``duplicates`` is deferred — do not add it here
        without also adding it to ``SYMMETRIC_TYPES`` below if it is symmetric."""
        BLOCKS = "blocks", "Blocks"
        RELATES_TO = "relates_to", "Relates to"

    #: Types whose meaning does not depend on which end you read them from.
    #: These are normalized at write time (lower card id becomes ``from_card``)
    #: so that ``unique_together`` actually dedupes them — without the
    #: normalization, (A, B, relates_to) and (B, A, relates_to) are two distinct
    #: rows that both satisfy the constraint, and a card ends up listing the
    #: same neighbor twice because two people added it from opposite ends.
    SYMMETRIC_TYPES = frozenset({Type.RELATES_TO})

    from_card = models.ForeignKey(
        Card, on_delete=models.CASCADE, related_name="outgoing_relations"
    )
    to_card = models.ForeignKey(
        Card, on_delete=models.CASCADE, related_name="incoming_relations"
    )
    relation_type = models.CharField(max_length=20, choices=Type.choices)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_card_relations",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "card_relations"
        unique_together = [("from_card", "to_card", "relation_type")]
        indexes = [
            # Serves the blocker_count prefetch, which is always
            # `WHERE to_card_id IN (...) AND relation_type = 'blocks'`.
            # `to_card` leads so the IN() drives the scan; `relation_type`
            # trails so the blocks-only filter is satisfied from the index.
            #
            # There is deliberately NO index on `from_card` alone: the
            # unique_together above already creates a composite unique index
            # with `from_card` leading, which Postgres uses for `from_card`
            # lookups. A second one would be dead weight on every write.
            models.Index(
                fields=["to_card", "relation_type"], name="cardrel_to_type_idx"
            ),
        ]
        constraints = [
            # A card cannot block or relate to itself. Declared at the database
            # level rather than left to the serializer because it is the one
            # invariant here that gets materially harder to add later: on a
            # populated table it needs AddConstraintNotValid + ValidateConstraint
            # plus a cleanup migration for whatever rows slipped through. On a
            # table created in the same migration it is free.
            #
            # ``condition=`` rather than ``check=``: the latter is deprecated in
            # Django 5.1+ and removed in 6.0. The older ``check=`` spelling still
            # in ``groups/models.py`` predates the deprecation.
            models.CheckConstraint(
                condition=~models.Q(from_card=models.F("to_card")),
                name="cardrel_no_self_relation",
            ),
        ]

    def __str__(self):
        return f"{self.from_card_id} {self.relation_type} {self.to_card_id}"


def _has_unsafe_chars(value):
    """Whitespace, C0/DEL control characters, or invisible Unicode formatting.

    ``str.isspace()`` misses the Cf/Zl/Zp categories (zero-width space, bidi
    overrides), which can visually spoof a reference on the card face or hide
    inside a URL host.
    """
    import unicodedata

    return any(
        ch.isspace() or ord(ch) < 32 or ord(ch) == 127
        or unicodedata.category(ch) in ("Cf", "Zl", "Zp")
        for ch in value
    )


def validate_external_ref_ref(value):
    """Referenced by migration 0061 — do not rename or remove.

    ``CardExternalRef.ref`` rule (#352): freeform, but no whitespace or
    invisible characters. Run by the API serializer and by ``full_clean()``."""
    if _has_unsafe_chars(value):
        raise ValidationError("Must not contain whitespace, control, or formatting characters.")


def validate_external_ref_url(value):
    """Referenced by migration 0061 — do not rename or remove.

    ``CardExternalRef.url`` rule (#352). Run as a field validator by the API
    serializer and by ``full_clean()``, so any writer — the REST API, JSON import, or
    an integration writing the table directly — gets the same guarantee.

    The URL is rendered as an ``href``, so anything but an absolute http(s)
    URL with a host is an XSS vector. Backslashes are rejected because
    browsers treat ``\\`` as ``/`` in http(s) URLs while Python's parser does
    not, so ``http://evil.com\\github.com`` would read as one host here and
    open another in the browser. Credentials (``user:pass@``) are rejected so
    they are never stored or displayed. The host is deliberately not checked
    against the provider — self-hosted forges live on arbitrary hosts.
    """
    from urllib.parse import urlsplit

    if _has_unsafe_chars(value):
        raise ValidationError("Must not contain whitespace, control, or formatting characters.")
    if "\\" in value:
        raise ValidationError("Enter a valid URL.")
    try:
        parts = urlsplit(value)
        parts.port  # noqa: B018 — raises ValueError on a malformed port
    except ValueError:
        raise ValidationError("Enter a valid URL.")
    # urlsplit lower-cases the scheme, so "JaVaScript:" is caught here too.
    if parts.scheme not in ("http", "https"):
        raise ValidationError("Only http and https URLs are allowed.")
    if not parts.hostname:
        raise ValidationError("Enter a valid URL.")
    # Browsers percent-decode the host before resolving it; Python keeps the
    # literal "%". Rejecting it keeps both sides agreeing on the real host.
    if "%" in parts.hostname:
        raise ValidationError("Enter a valid URL.")
    if "@" in parts.netloc:
        raise ValidationError("URLs containing credentials are not allowed.")


class CardParentLink(models.Model):
    """A cross-board parent/child link between two cards (#1104, epic #2206).

    **Why a separate model and not a ``CardRelation`` type:** ``CardRelation``
    is same-board only on purpose (see its docstring), and every reader of it
    relies on that to render the other end's title. This link crosses boards,
    so keeping it in its own table keeps the same-board guarantee true for
    every existing relation reader, and makes every cross-board read path a
    new, explicit one that has to resolve the viewer's role on the other board
    (``boards.services.card_links``).

    **Shape:** a tree of exactly two tiers. Each child has at most one parent
    (the ``OneToOneField`` below), a parent's children all live on one board,
    and a parent is never itself a child. The tiers are a property of the
    boards (``Board.cards_can_have_children``, #2208); the write path checks
    them, and the per-card "a child is not a parent" rule, under row locks on
    both boards and both cards (``card_links.create_link``). None of the
    cross-row rules can be a database constraint: a ``CheckConstraint`` cannot
    span a join.

    **Why the board ids are not stored on the row:** they are derived through
    ``parent__board_id`` / ``child__board_id``. A stored copy would have to be
    kept in step with every path that can move a card between boards, and a
    stale copy would be read as an authorization input. Every path that moves
    a card to another board removes its links instead (``unlink_all``).

    A single-board export never carries a link. A group export (#2972) does,
    between boards of that one file, and its import recreates them (ADR 0020).
    Deleting either card removes the link with it (``CASCADE``).
    """

    parent = models.ForeignKey(
        Card, on_delete=models.CASCADE, related_name="child_links"
    )
    child = models.OneToOneField(
        Card, on_delete=models.CASCADE, related_name="parent_link"
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_card_parent_links",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    # Planned children (#2371, since 1.3): the column on the PARENT's board at
    # which this child is needed. Null means "Needed: Now" (every link before
    # 1.3). Stored on the link, not the card, because it only means anything
    # while the link exists: unlinking (or moving the child off its board,
    # which unlinks) drops it with the row, so the child's date goes live with
    # no extra write. SET_NULL when the column is deleted: the child becomes
    # "Needed: Now" (the view records the history note first,
    # ``planned_children.clear_for_deleted_column``). Its index is the partial
    # one in Meta, built concurrently (migration 0132), not the FK default.
    needed_at_column = models.ForeignKey(
        Column,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_index=False,
        related_name="+",
    )
    # When the child stopped being planned: the parent reached or skipped past
    # ``needed_at_column``, or someone pulled the child out of To do. Stored so
    # a parent moving back never re-plans it. "Planned" is
    # ``needed_at_column`` set and this null (``card_signals.planned_link_exists``).
    planned_released_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "card_parent_links"
        # The parent FK index serves the children list and the per-parent
        # count; the OneToOne's unique index serves "this card's parent".
        indexes = [
            # Serves the SET NULL when a column is deleted and the release
            # lookup on a parent move; partial, so pre-1.3 links cost nothing.
            models.Index(
                fields=["needed_at_column"],
                name="cardparentlink_needed_col_idx",
                condition=models.Q(needed_at_column__isnull=False),
            ),
        ]
        constraints = [
            models.CheckConstraint(
                condition=~models.Q(parent=models.F("child")),
                name="cardparentlink_no_self_link",
            ),
        ]

    def __str__(self):
        return f"{self.parent_id} -> {self.child_id}"


class CardParentUnlink(models.Model):
    """A parent/child pair whose :class:`CardParentLink` was removed (#2447).

    **Why it exists:** an archived parent gets no new children
    (``parent_archived``), but a child that was linked to it and then
    unlinked (an accidental Unlink, or Undo of one) may be linked back. The
    link and unlink history rows (``CardActivity``) deliberately store no
    reference to the other card, so history cannot answer "was this pair
    linked before"; this row does. Written by ``card_links.remove_link`` and deleted by
    ``card_links.create_link`` under the same card locks, so a pair has at
    most one row and only while it is unlinked.

    **Who reads it:** only ``card_links._check_link_rules_under_lock`` (the
    archived-parent exception) and ``child_candidates_for_viewer`` (the
    picker's ``disabled_reason``). It is never serialized, exported,
    imported, broadcast or sent to MCP or webhooks: it carries no field a
    viewer could not already see and nothing reads it per viewer, so every
    per-viewer rule on the link reads is unaffected. Deleting either card
    removes the row (``CASCADE``).
    """

    parent = models.ForeignKey(
        Card, on_delete=models.CASCADE, related_name="unlinked_child_pairs"
    )
    child = models.ForeignKey(
        Card, on_delete=models.CASCADE, related_name="unlinked_parent_pairs"
    )
    unlinked_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "card_parent_unlinks"
        # The unique index leads with ``parent``, so it also serves the one
        # per-parent read (the picker's batched lookup and the write check).
        constraints = [
            models.UniqueConstraint(fields=["parent", "child"], name="cardparentunlink_pair_uniq"),
        ]

    def __str__(self):
        return f"{self.parent_id} -/- {self.child_id}"


class CardExternalRef(models.Model):
    """A card's link to a merge request / pull request on an external forge (#352).

    Exposed on the card API as ``external_ref: {provider, ref, url} | null``.
    That shape is a stable public contract from 1.2: the enterprise auto-link
    integration reads and writes it, so the field names and value rules must
    not change.

    **Why a child table rather than a JSONField or three columns on ``cards``:**
    the enterprise lookup is "find cards linked to provider X, ref Y". A
    JSONField makes that an unindexable key query whose semantics differ
    between SQLite (worktree tests) and Postgres, and three columns on
    ``cards`` would need a concurrent index build plus a NOT VALID/VALIDATE
    constraint dance on the busiest table. A new table is created with its
    index for free and leaves ``cards`` untouched.

    **Why OneToOne:** Phase 1 is one link per card. A later multi-link feature
    alters this to a ForeignKey on a small table and adds an ``external_refs``
    list to the API, keeping ``external_ref`` as the primary — additive.

    Validation (http/https scheme only, no userinfo, no whitespace in ``ref``)
    is done by the ``ref``/``url`` field validators below. The API serializer
    runs the same validators; any other writer gets them via
    ``full_clean()``, which callers writing rows directly must call.
    """

    class Provider(models.TextChoices):
        GITLAB = "gitlab", "GitLab"
        GITHUB = "github", "GitHub"
        OTHER = "other", "Other"

    card = models.OneToOneField(
        Card, on_delete=models.CASCADE, related_name="external_ref"
    )
    provider = models.CharField(max_length=16, choices=Provider.choices)
    # Freeform: "owner/repo#123" (GitHub), "group/proj!45" (GitLab), or
    # anything for "other". Stored exactly as given — no case normalization.
    ref = models.CharField(max_length=255, validators=[validate_external_ref_ref])
    # CharField rather than URLField: scheme validation is done by the
    # validate_external_ref_url field validator (run by full_clean() and by
    # the API serializer), and URLField's default max_length of 200 is too
    # short for real forge URLs.
    url = models.CharField(max_length=2048, validators=[validate_external_ref_url])
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "card_external_refs"
        indexes = [
            # Serves the enterprise "which cards link this PR?" lookup. Deliberately
            # NOT unique: the same PR can be linked from several cards (and boards),
            # and a global unique constraint would leak cross-board existence of a
            # link through the integrity error it raises.
            models.Index(fields=["provider", "ref"], name="cardextref_provider_ref_idx"),
        ]

    def __str__(self):
        return f"{self.provider}:{self.ref}"


@receiver(pre_delete, sender=settings.AUTH_USER_MODEL, dispatch_uid="boards_clear_deleted_enabler_share_links")
def clear_share_links_of_deleted_enabler(sender, instance, **kwargs):
    """Clear the public share links a user enabled before the user row goes (#1865).

    ``Board.share_enabled_by`` is SET_NULL, which on its own would leave the
    link in place with no recorded enabler, the state of a link enabled
    before the field existed. A pre_delete receiver covers every deletion
    path, as ``revoke_board_invite_links_of_deleted_creator`` below does.
    Boards the user owns are skipped: they are deleted with the user
    (``Board.owner`` is CASCADE), and an event row recorded for one here would
    reference a board the delete has already collected.
    """
    enabled = list(
        Board.objects.filter(share_enabled_by=instance, share_token__isnull=False)
        .exclude(owner=instance)
        .values_list("pk", flat=True).order_by("pk")
    )
    if not enabled:
        return

    from .serializers import BoardSerializer
    from .services.share_links import record_share_link_updated, record_share_state_board_updated

    for board_id in enabled:
        # Keywords spelled out (the columns of Board.SHARE_LINK_CLEARED): the
        # group-placement entry-point check reads update() keywords statically.
        updated = Board.objects.filter(pk=board_id, share_enabled_by=instance).update(
            share_token=None, share_token_hash=None, share_token_expires_at=None,
            share_enabled_by=None,
        )
        if not updated:
            continue
        board = Board.objects.filter(pk=board_id).first()
        if board is not None:
            record_share_state_board_updated(board_id, BoardSerializer(board).data)
            # The cleared share state, for admin sessions only (#1967).
            record_share_link_updated(board)


@receiver(pre_delete, sender=settings.AUTH_USER_MODEL, dispatch_uid="boards_clear_deleted_assignee_provenance")
def clear_assigned_by_of_deleted_assignee(sender, instance, **kwargs):
    """Clear ``assigned_by`` on a deleted user's cards (#1923).

    ``Card.assignee`` is SET_NULL, which would leave the provenance of an
    assignment that no longer exists; a later write that set an assignee
    without stamping it would then inherit it. Archived cards included.
    """
    Card._base_manager.filter(assignee=instance).update(assigned_by=None)


@receiver(pre_delete, sender=settings.AUTH_USER_MODEL, dispatch_uid="boards_ping_parents_of_deleted_assignee")
def ping_parents_of_deleted_assignee_children(sender, instance, **kwargs):
    """Tell parent boards that a deleted user's child cards lose their assignee (#2851).

    The ``SET_NULL`` runs after ``pre_delete`` with no save, so no card write
    path sends the #2654 Children ping. Read here, while the cards still name
    the user; the frames publish on commit of the deletion, so a rolled-back
    deletion sends nothing.
    """
    from .services.card_links import announce_deleted_assignee_children

    announce_deleted_assignee_children(instance)


@receiver(pre_delete, sender=settings.AUTH_USER_MODEL, dispatch_uid="boards_revoke_deleted_creator_links")
def revoke_board_invite_links_of_deleted_creator(sender, instance, **kwargs):
    """Revoke a user's pending board invite links before the user row goes (#1578).

    so they stop appearing as pending and stop counting against the
    per-board invite caps. A pre_delete receiver, not a call in one delete view, so
    every deletion path (admin API, Django admin ``delete_selected``, shell,
    cascade, ``QuerySet.delete()``) is covered. Revocation sets ``revoked_at``
    like the explicit revoke path; consumed links keep their history.
    """
    pending = list(
        BoardInviteLink.objects.filter(
            created_by=instance, used_at__isnull=True, revoked_at__isnull=True,
        ).values_list("pk", "board_id")
    )
    if not pending:
        return
    BoardInviteLink.objects.filter(pk__in=[pk for pk, _ in pending]).update(
        revoked_at=timezone.now(),
    )

    from . import broadcast as _board_broadcast

    for link_id, board_id in pending:
        _board_broadcast.record_board_event(
            board_id, _board_broadcast.EVT_INVITE_LINK_REVOKED, {"id": link_id},
        )


class BoardHealthChange(HealthStatusChangeBase):
    """A board's health status change (#2242); see ``groups.models.HealthStatusChangeBase``."""

    board = models.ForeignKey(Board, on_delete=models.CASCADE, related_name="health_changes")

    class Meta:
        db_table = "board_health_changes"
        indexes = [
            models.Index(fields=["board", "-changed_at", "-id"], name="board_health_change_idx"),
        ]


class SwimlaneHealthChange(HealthStatusChangeBase):
    """A swimlane's health status change (#2248); see ``groups.models.HealthStatusChangeBase``.

    Manual rows record a pin set or reconfirm; computed rows (#2245) record a
    change of the lane's auto status and never touch the pin's last-change
    columns. Never imported or exported, and a copied lane starts empty.
    """

    swimlane = models.ForeignKey("Swimlane", on_delete=models.CASCADE, related_name="health_changes")

    class Meta:
        db_table = "swimlane_health_changes"
        indexes = [
            models.Index(fields=["swimlane", "-changed_at", "-id"], name="swimlane_health_change_idx"),
        ]


class SubColumn(models.Model):
    """One sub-column of a gated stage (#1102).

    A stage with K+1 sub-columns has K implicit gates: a card's
    ``Card.gates_passed`` is the index of the sub-column it sits in. Sub-columns
    are not ``Column`` rows, so ``card.column`` still points at the stage and
    WIP, flow metrics and every column-keyed consumer are unchanged. A column
    has either no rows here or at least two, never one; the stage settings
    service (``services.stages``) enforces that and the cap, and writes the
    rows in two passes to stay inside the unique constraints, like
    ``CustomFieldDefinition`` reorders. Not stored in ``Column.policy``: that
    JSON is the column's written policy only (see ``boards.column_policy``).
    """

    MAX_PER_COLUMN = 4

    uid = models.CharField(max_length=16, unique=True, editable=False, default=_generate_uid)
    column = models.ForeignKey(Column, on_delete=models.CASCADE, related_name="sub_columns")
    position = models.SmallIntegerField(default=0)
    name = models.CharField(max_length=100)

    class Meta:
        db_table = "sub_columns"
        ordering = ["position", "id"]
        unique_together = [("column", "position"), ("column", "name")]

    def __str__(self):
        return f"{self.column_id} / {self.position}: {self.name}"


class CardGateTransition(models.Model):
    """One gate of a stage passed or reopened by one card (#1102).

    Append-only, like ``CardMovement`` and ``CardBlock``, and in its own table
    for the same reason as ``CardBlock``: movements feed the dwell and
    cycle-time replay, which assumes every movement changes column or lane. One
    row per gate crossed, so passing two gates at once writes two rows.
    ``movement`` links rows written as part of a column move (a card entering a
    stage with ``gates_passed`` sent). The column and sub-column are
    snapshotted so the row stays readable after either is deleted.
    """

    class Kind(models.TextChoices):
        PASS = "pass", "Passed"
        REOPEN = "reopen", "Reopened"

    class Cause(models.TextChoices):
        MOVE = "move", "Move"
        STAGE_EDITED = "stage_edited", "Stage edited"
        IMPORT = "import", "Import"

    # Plain SET_NULL like CardBlock, not set_null_keeping_board: that exists
    # for movement rows an older release wrote without a board, and every row
    # in this new table carries its board from the first write.
    card = models.ForeignKey(
        Card,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        db_index=False,  # pragma: no mutate -- covered by gatetr_card_created_idx
        related_name="gate_transitions",  # pragma: no mutate -- schema constant (migration-check)
    )
    board = models.ForeignKey(
        Board,
        on_delete=models.CASCADE,
        db_index=False,  # pragma: no mutate -- covered by gatetr_board_created_idx
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    card_uid = models.CharField(max_length=16, blank=True, default="", db_default="")
    card_title = models.CharField(max_length=500, blank=True, default="", db_default="")
    column = models.ForeignKey(
        Column, on_delete=models.SET_NULL, null=True, blank=True, related_name="+",
    )
    column_name = models.CharField(max_length=255, blank=True, default="", db_default="")
    column_uid = models.CharField(max_length=16, blank=True, default="", db_default="")
    # The sub-column the card ended in after this gate.
    sub_column_name = models.CharField(max_length=100, blank=True, default="", db_default="")
    sub_column_uid = models.CharField(max_length=16, blank=True, default="", db_default="")
    kind = models.CharField(max_length=10, choices=Kind.choices)
    from_index = models.SmallIntegerField()
    to_index = models.SmallIntegerField()
    reason = models.CharField(max_length=500, blank=True, default="", db_default="")
    cause = models.CharField(
        max_length=20, choices=Cause.choices, default=Cause.MOVE, db_default=Cause.MOVE,
    )
    movement = models.ForeignKey(
        CardMovement, on_delete=models.SET_NULL, null=True, blank=True, related_name="+",
    )
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+",
    )
    # Same meaning as CardMovement.imported_from_username (#1675).
    imported_from_username = models.CharField(max_length=150, null=True, blank=True)
    # A plain default, not auto_now_add, so the JSON import can restore the
    # file's timestamp (same reason as CardBlock.blocked_at).
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "card_gate_transitions"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["card", "-created_at"], name="gatetr_card_created_idx"),
            models.Index(fields=["board", "-created_at"], name="gatetr_board_created_idx"),
        ]

    def save(self, *args, **kwargs):
        """Insert only, like ``CardMovement.save`` (#1469)."""
        if self.pk is not None or not self._state.adding:
            raise AppendOnlyViolation(
                "CardGateTransition rows are append-only; an existing row cannot be changed."
            )
        if self.card_id is not None:
            card = self.card
            if self.board_id is None:
                self.board_id = card.board_id
            if not self.card_uid:
                self.card_uid = card.uid
            if not self.card_title:
                self.card_title = card.title
        super().save(*args, **kwargs)


class CardOverride(models.Model):
    """One soft limit a card was placed past with ``force`` (#1923).

    Append-only, like ``CardGateTransition``: one row per kind tripped, so a
    move forced past both a WIP and a weight limit writes two rows. Before
    #1923 ``?force=true`` left no audit row anywhere. ``entry_requirements``
    is written since #1923 MR B and ``class_wip`` since #1103; ``stage_gates``
    is reserved for #1102. ``unmet`` holds ids and operators only,
    never field values. ``assigned_by`` is the assignment provenance that made
    an ``assignee`` basis eligible, snapshotted because the card's value can
    change after the override.
    """

    class Kind(models.TextChoices):
        ENTRY_REQUIREMENTS = "entry_requirements", "Entry requirements"
        STAGE_GATES = "stage_gates", "Stage gates"
        WIP = "wip", "WIP limit"
        WEIGHT = "weight", "Weight limit"
        CLASS_WIP = "class_wip", "Class limit"

    class Trigger(models.TextChoices):
        MOVE = "move", "Move"
        CREATE = "create", "Create"
        RESTORE = "restore", "Restore"
        WEIGHT_UPDATE = "weight_update", "Weight update"
        CLASS_UPDATE = "class_update", "Class update"

    class ActorBasis(models.TextChoices):
        ADMIN = "admin", "Board admin"
        SITE_ADMIN = "site_admin", "Site admin"
        ASSIGNEE = "assignee", "Assignee"

    card = models.ForeignKey(
        Card,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,  # pragma: no mutate -- schema constant (migration-check)
        db_index=False,  # pragma: no mutate -- covered by override_card_created_idx
        related_name="overrides",  # pragma: no mutate -- schema constant (migration-check)
    )
    board = models.ForeignKey(
        Board,
        on_delete=models.CASCADE,
        db_index=False,  # pragma: no mutate -- covered by override_board_created_idx
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
    )
    card_uid = models.CharField(max_length=16, blank=True, default="", db_default="")
    card_title = models.CharField(max_length=500, blank=True, default="", db_default="")
    column = models.ForeignKey(
        Column, on_delete=models.SET_NULL, null=True, blank=True, related_name="+",
    )
    column_name = models.CharField(max_length=255, blank=True, default="", db_default="")
    column_uid = models.CharField(max_length=16, blank=True, default="", db_default="")
    kind = models.CharField(max_length=20, choices=Kind.choices)
    trigger = models.CharField(max_length=20, choices=Trigger.choices)
    actor_basis = models.CharField(max_length=20, choices=ActorBasis.choices)
    reason = models.CharField(max_length=500, blank=True, default="", db_default="")
    unmet = models.JSONField(default=list, blank=True)
    movement = models.ForeignKey(
        CardMovement, on_delete=models.SET_NULL, null=True, blank=True, related_name="+",
    )
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+",
    )
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+",
    )
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "card_overrides"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["card", "-created_at"], name="override_card_created_idx"),
            models.Index(fields=["board", "-created_at"], name="override_board_created_idx"),
        ]

    def save(self, *args, **kwargs):
        """Insert only, like ``CardGateTransition.save``.

        ``purge_card_history`` deletes the rows with a queryset ``delete``,
        which does not pass through here.
        """
        if self.pk is not None or not self._state.adding:
            raise AppendOnlyViolation(
                "CardOverride rows are append-only; an existing row cannot be changed."
            )
        super().save(*args, **kwargs)


class BoardSettingChange(models.Model):
    """One change to an audited board setting (#1923, #2584).

    Board saves otherwise leave only a ``board.updated`` ``BoardEvent`` with no
    old or new value, pruned after ``BOARD_EVENT_RETENTION_DAYS``. Every
    enforcement toggle is written here so who widened or relaxed a limit, and
    when, survives: ``allow_assignee_override``, ``enforce_wip_limits``,
    ``enforce_wip_hard``, ``enforce_weight_limits``, and a swimlane's
    ``limit_enforcement`` (``setting`` = ``swimlane:<uid>:limit_enforcement``).
    Values are stored as strings ("true"/"false", or the enum value).
    """

    board = models.ForeignKey(
        Board,
        on_delete=models.CASCADE,
        db_index=False,  # pragma: no mutate -- covered by setting_change_board_idx
        related_name="setting_changes",  # pragma: no mutate -- schema constant (migration-check)
    )
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+",
    )
    setting = models.CharField(max_length=100)
    old_value = models.CharField(max_length=100, blank=True, default="", db_default="")
    new_value = models.CharField(max_length=100, blank=True, default="", db_default="")
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "board_setting_changes"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["board", "-created_at"], name="setting_change_board_idx"),
        ]


class StageTrack(models.Model):
    """A dimension field shown as a track on one stage (#1920 / #1921).

    The stage's display list of tracks. Removing a track keeps the dimension
    field and every card's value; once no stage tracks the field, its
    ``SwimlaneTrackException`` rows are deleted too (#2832).
    """

    column = models.ForeignKey(Column, on_delete=models.CASCADE, related_name="stage_tracks")
    field_definition = models.ForeignKey(
        CustomFieldDefinition, on_delete=models.CASCADE, related_name="stage_tracks",
    )
    position = models.SmallIntegerField(default=0)

    class Meta:
        db_table = "stage_tracks"
        ordering = ["position", "id"]
        unique_together = [("column", "field_definition")]


class SwimlaneTrackException(models.Model):
    """A dimension marked not applicable for every card in one swimlane (#1921).

    Keyed by dimension, not by stage, so a later rule (#1923) can treat a
    lane's N/A as satisfied. The effective state is ``not_applicable``; each
    card's own value is kept underneath.
    """

    swimlane = models.ForeignKey(
        Swimlane, on_delete=models.CASCADE, related_name="track_exceptions",
    )
    field_definition = models.ForeignKey(
        CustomFieldDefinition, on_delete=models.CASCADE, related_name="lane_exceptions",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "swimlane_track_exceptions"
        unique_together = [("swimlane", "field_definition")]


class ColumnEntryRequirement(models.Model):
    """One condition a card must meet to enter a column (#1923).

    A column's requirements are AND-ed. Typed rows rather than JSON on
    ``Column.policy`` (``column_policy`` forbids that) so that deleting a field
    definition or a field set CASCADE-deletes the requirements that name it.

    Exactly one target: ``field_definition`` for a field condition, or
    ``field_set`` with ``set_complete`` ("every field in the set is filled").
    ``operand`` is set only for the operators that compare against a number.
    Lane scope is not stored here: it is derived from the field set the
    requirement belongs to (see ``boards.services.entry_requirements``).

    ``MAX_PER_COLUMN`` is a count over a column's rows, so it is enforced in
    the replace-all write under the board and column locks, like the field
    caps.
    """

    MAX_PER_COLUMN = 10

    class Operator(models.TextChoices):
        FILLED = "filled", "is filled"
        MIN_COUNT = "min_count", "has at least N choices"
        GT = "gt", "is more than"
        GTE = "gte", "is at least"
        SATISFIED = "satisfied", "is satisfied"
        SET_COMPLETE = "set_complete", "whole field set complete"
        # Upper bounds (#2718). Added after the rest, so existing rows and the
        # order of the choices above are untouched (1.0 contract: additive only).
        LT = "lt", "is less than"
        LTE = "lte", "is at most"

    #: Operators that compare against ``operand``.
    OPERAND_OPERATORS = (Operator.MIN_COUNT, Operator.GT, Operator.GTE, Operator.LT, Operator.LTE)

    uid = models.CharField(max_length=16, unique=True, editable=False, default=_generate_uid)
    column = models.ForeignKey(Column, on_delete=models.CASCADE, related_name="entry_requirements")
    field_definition = models.ForeignKey(
        CustomFieldDefinition, null=True, blank=True, on_delete=models.CASCADE,
        related_name="entry_requirements",
    )
    field_set = models.ForeignKey(
        CustomFieldSet, null=True, blank=True, on_delete=models.CASCADE,
        related_name="entry_requirements",
    )
    operator = models.CharField(max_length=16, choices=Operator.choices)
    operand = models.DecimalField(max_digits=20, decimal_places=6, null=True, blank=True)
    position = models.IntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "column_entry_requirements"
        ordering = ["position", "id"]
        # Built with the new table, so exempt from the concurrent-build rule
        # (the operand rule was later replaced concurrently, 0151).
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(field_definition__isnull=False, field_set__isnull=True)
                    | models.Q(field_definition__isnull=True, field_set__isnull=False)
                ),
                name="entry_req_exactly_one_target",
            ),
            # Renamed with lt/lte (#2718): migration 0151 adds this one NOT VALID
            # and validates it, then 0152 drops "entry_req_operand_iff_needed",
            # so the table is never without the rule. Keep the list equal to
            # OPERAND_OPERATORS (test_operand_constraint_matches_operand_operators).
            models.CheckConstraint(
                condition=(
                    models.Q(operator__in=["min_count", "gt", "gte", "lt", "lte"], operand__isnull=False)
                    | (
                        ~models.Q(operator__in=["min_count", "gt", "gte", "lt", "lte"])
                        & models.Q(operand__isnull=True)
                    )
                ),
                name="entry_req_operand_iff_needed_v2",
            ),
            models.CheckConstraint(
                condition=(
                    models.Q(operator="set_complete", field_set__isnull=False)
                    | (~models.Q(operator="set_complete") & models.Q(field_definition__isnull=False))
                ),
                name="entry_req_set_complete_iff_set",
            ),
        ]

    def __str__(self):
        return f"{self.column_id} / {self.operator}"


class ComputedValueDefinition(models.Model):
    """One per-board aggregate over a card number field (#1851).

    "Seats total", "Average deal": a sum, average, minimum, maximum or count
    over the cards of each swimlane, computed by the server
    (``boards.services.computed_values``) so every client reads the same
    number. The REST API and the MCP ``list_computed_values`` tool serve the
    results; JSON board export and import carry the definitions. The design record is "Computed values" in
    ``docs/adr/0028-computed-values.md``.

    **Generic on purpose.** A definition is an aggregate plus a field plus a
    card scope, not a band setting: ``placement`` says where it renders
    (``swimlane`` for the band, ``summary`` for a Summary-tab widget, #2664),
    and ``group_by`` says what each result is broken down by: swimlanes,
    columns, or the choices of a dropdown field (``group_field``). A swimlane
    placement always groups by swimlane. Both placements share one table, one
    evaluator and one position space; each has its own cap of eight.

    **Why no typed value column.** Values stay text-backed in
    ``CustomFieldValue.value`` and are parsed in Python at evaluation time. A
    cast in SQL fails the whole query on one non-numeric string, which a field
    retyped away from number still holds; parsing per value skips that value
    and counts it as "no number" instead.

    The caps are enforced in the view under the board row lock, not by a
    constraint: each is a count over a board's rows of one placement. ``position`` carries no
    unique constraint, so a reorder is one ``bulk_update`` with no parking pass.
    """

    #: Per-board cap (design decision 5 on #1851). Raising it later is backward
    #: compatible; lowering it is not.
    MAX_PER_BOARD = 8
    #: Per-board cap on Summary widgets (#2664), counted apart from the
    #: swimlane values' ``MAX_PER_BOARD``.
    MAX_SUMMARY_PER_BOARD = 8
    #: "Label on the band (24 characters max)".
    LABEL_MAX_LENGTH = 24
    #: Columns a "Cards in chosen columns" scope may name.
    MAX_SCOPE_COLUMNS = 50

    class Aggregate(models.TextChoices):
        SUM = "sum", "Sum"
        AVERAGE = "average", "Average"
        MIN = "min", "Minimum"
        MAX = "max", "Maximum"
        COUNT = "count", "Count"

    class CardScope(models.TextChoices):
        ALL = "all", "All cards"
        OPEN = "open", "Cards not in a done column"
        LABEL = "label", "Cards with a label"
        COLUMNS = "columns", "Cards in chosen columns"

    class FilterMode(models.TextChoices):
        # Counts only the cards the viewer can see while a filter is on: the
        # client sends the shown card ids to the results endpoint.
        FOLLOW = "follow", "Follow the filter"
        # Always counts every card in the lane, whatever the client sends.
        WHOLE_LANE = "whole_lane", "Whole swimlane"

    class Placement(models.TextChoices):
        SWIMLANE = "swimlane", "Swimlane band"
        SUMMARY = "summary", "Summary tab"

    class GroupBy(models.TextChoices):
        # One result entry per swimlane, per column (the stage, not its
        # sub-columns), or per choice of ``group_field`` (#2664).
        SWIMLANE = "swimlane", "Swimlane"
        COLUMN = "column", "Column"
        FIELD = "field", "Dropdown field"

    uid = models.CharField(max_length=16, unique=True, editable=False, default=_generate_uid)
    board = models.ForeignKey(
        Board, on_delete=models.CASCADE, related_name="computed_value_definitions"
    )
    position = models.IntegerField(default=0, db_default=0)
    label = models.CharField(
        max_length=LABEL_MAX_LENGTH, blank=True, default="", db_default="",
    )
    aggregate = models.CharField(
        max_length=10, choices=Aggregate.choices,
        default=Aggregate.SUM, db_default=Aggregate.SUM,
    )
    # Nullable: a count may count cards rather than a field's values. CASCADE
    # because a definition over a deleted field has nothing left to compute;
    # clients drop it on the existing ``custom_field.deleted`` frame.
    field = models.ForeignKey(
        "CustomFieldDefinition", on_delete=models.CASCADE, null=True, blank=True,
        related_name="computed_value_definitions",
    )
    card_scope = models.CharField(
        max_length=10, choices=CardScope.choices,
        default=CardScope.ALL, db_default=CardScope.ALL,
    )
    # SET_NULL, not CASCADE: deleting a label must not silently delete an
    # admin's definition. A ``label`` scope with no label counts no cards
    # (the evaluator denies on the absent input, #1075) until an admin edits it.
    scope_label = models.ForeignKey(
        "Label", on_delete=models.SET_NULL, null=True, blank=True, related_name="+",
    )
    # Column ids, validated on write to belong to this board. Not a M2M: the
    # evaluator only needs the id set, and an id of a deleted column simply
    # matches no card.
    scope_column_ids = models.JSONField(
        default=list, blank=True,
        db_default=models.Value([], output_field=models.JSONField()),
    )
    filter_mode = models.CharField(
        max_length=12, choices=FilterMode.choices,
        default=FilterMode.FOLLOW, db_default=FilterMode.FOLLOW,
    )
    placement = models.CharField(
        max_length=12, choices=Placement.choices,
        default=Placement.SWIMLANE, db_default=Placement.SWIMLANE,
    )
    group_by = models.CharField(
        max_length=10, choices=GroupBy.choices,
        default=GroupBy.SWIMLANE, db_default=GroupBy.SWIMLANE,
    )
    # The dropdown field a ``group_by="field"`` definition groups by. CASCADE
    # like ``field``: a widget grouped by a deleted field has no groups left.
    # The field delete announces ``computed_value.deleted`` for it. The index
    # is built concurrently in its own migration (``db_index=False`` here).
    group_field = models.ForeignKey(
        "CustomFieldDefinition", on_delete=models.CASCADE, null=True, blank=True,
        db_index=False, related_name="computed_value_groupings",
    )
    # Whether anonymous holders of the board's public share link see this
    # value (#3224). Off by default: a share link served no custom-field data
    # before this field existed, so turning it on is an admin's informed
    # choice (the form warns that a minimum, a maximum or a one-card lane
    # shows one card's value). Swimlane placement only: the serializer refuses
    # it on a Summary widget, and the share read filters on placement too.
    show_on_share_link = models.BooleanField(
        default=False, db_default=False,
        help_text=(
            "Show this swimlane value to anyone holding the board's public share "
            "link (#3224). Off by default."
        ),
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "computed_value_definitions"
        ordering = ["position", "id"]
        indexes = [
            # Serves the CASCADE from a custom field delete (#2664).
            models.Index(fields=["group_field"], name="cvd_group_field_idx"),
        ]

    def __str__(self):
        return f"{self.board_id} / {self.aggregate} / {self.label}"


class ImportByteCharge(models.Model):
    """Bytes of files one archive import stored, for the per-user allowance (#2897).

    ``IMPORT_USER_DAILY_BYTES`` bounds what one user may import in a rolling
    24 hours: a per-board budget cannot bound repeated imports into new
    boards. Written in the import's transaction, so a failed import charges
    nothing. Rows older than 24 hours are no longer read; they are small and
    deleted with the user.
    """

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE,
        related_name="+",  # pragma: no mutate -- schema constant (migration-check)
        db_index=False,
    )
    bytes = models.PositiveBigIntegerField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "import_byte_charges"
        indexes = [
            models.Index(fields=["user", "created_at"], name="importcharge_user_created_idx"),
        ]
