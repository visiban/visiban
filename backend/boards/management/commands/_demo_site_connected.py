"""Connected boards, the flagship sales overlay and the full activity vocabulary (#2598, #2599, #2607).

Used by ``seed_demo_data --demo-site``, after every board in
``_demo_site_data.BOARDS`` exists, and by the sample exporter through the same
helper (#3507). Three things happen, in this order:

1. **The overlay board is built out** (#2599). Its spec,
   ``_demo_site_gallery.SALES_OVERLAY``, is also the ``sales_overlay`` gallery
   sample, exported with this layer (#3507). The seeder adds on top: about 90
   more deals (the most active cards of any board on the demo site), a dwell hot spot in Commercial, stages with
   sub-columns, tracks, field sets, WIP and weight limits, entry requirements
   (Block on Commercial, Warn on Commit) with held cards, a Warn record and an
   entry-requirements override, and a health status.
2. **Boards are connected** (#2598): Platform Program gets Software Team below
   it, Product Roadmap and Product Launch get Software Development (#3507, #2978),
   Sales Territory (Overlay) gets Deal Support and Sales Pipeline gets Deal Desk (#3529).
   Links are written directly (the seed is not a request), with the same rows
   the link service writes: a ``CardParentLink`` and one ``parent_linked`` /
   ``child_linked`` activity per end. Children mode reads real work.
3. **The activity vocabulary is completed** (#2607): every
   ``CardActivity.EventType`` appears at least once in the seeded corpus; the
   test derives the list from the model's choices. The dimension plan types
   (#2703) come with the plans themselves.

Entry requirements (#1923) are written directly, like every other seeded row:
the seed is exempt from enforcement (Rule 14), and the unmet lists on the Warn
record and the override come from the evaluator itself, so they carry exactly
the shape a real move stores. Everything here is deterministic (no ``random``;
the only clock read caps event times just before now), so the hourly reset
reproduces it.
"""

import datetime
from decimal import Decimal

from django.utils import timezone

from boards.models import (
    BlockCategory,
    Board,
    Card,
    CardActivity,
    CardBlock,
    CardChecklist,
    CardComment,
    CardDimensionPlan,
    CardOverride,
    CardParentLink,
    CustomFieldDefinition,
    CustomFieldValue,
)
from boards.services.entry_requirements import snapshot, unmet_requirements

from ._demo_site_data import (
    IMPLEMENTATION_BOARD_NAME,
    PROGRAM_BOARD_NAME,
    days_from_today,
)
from ._demo_site_deal_desk import DEAL_DESK_BOARD_NAME as DEAL_DESK
from ._demo_site_deal_support import DEAL_SUPPORT_BOARD_NAME as DEAL_SUPPORT
from ._demo_site_product_launch import PRODUCT_LAUNCH_BOARD_NAME as LAUNCH
from ._seed_history import history_window, write_activity_trail

OVERLAY = "Sales Territory (Overlay)"
SOFTWARE = "Software Team"
ROADMAP = "Product Roadmap"
DEVELOPMENT = "Software Development"
PIPELINE = "Sales Pipeline"

# --- The overlay board (#2599) ----------------------------------------------

#: How many generated deals land in each column of the overlay board, on top
#: of the spec's 42 cards: 131 in all, the most active cards of any board on the site.
#: Validate and Commercial end over their limits (8 and 3, from
#: the spec); the limits below sit at or above their counts (Discover holds
#: 16 of its 16).
OVERLAY_COLUMN_COUNTS = {
    "Identify": 10, "Discover": 12, "Qualify": 12, "Shape": 10,
    "Validate": 3, "Commercial": 3, "Commit": 8, "Won": 31,
}

#: Days since each generated deal's last move, per column, cycled. Commercial
#: is the hot spot: three of its deals have waited 15 to 24 days, the longest on
#: the board; no other open column holds a card that has waited 15 days or more. 3 and 7
#: are avoided for the same reason as in _demo_site_data (they straddle a staleness boundary at any hour).
_OVERLAY_AGES = {
    "Identify": (1, 2, 4, 0, 5, 1), "Discover": (2, 5, 1, 6, 4, 0, 2, 1),
    "Qualify": (1, 4, 6, 2, 5, 0, 2, 1), "Shape": (2, 5, 1, 4, 0, 6, 2),
    "Validate": (5, 6, 4), "Commercial": (15, 19, 24), "Commit": (1, 4, 2, 5, 0),
}
_OVERLAY_DUES = {
    "Identify": (None, 30, None, 21, 45, None), "Discover": (None, 18, 40, None, 25, None, 33, None),
    "Qualify": (14, None, 28, None, 9, 21, None, 35), "Shape": (12, None, -3, 20, None, 6, 15),
    "Validate": (-4, 5, -9), "Commercial": (-6, 2, -12), "Commit": (4, 9, 1, 12, 6),
}
_SUBJECTS = (
    "Platform expansion", "Security add-on", "Analytics rollout", "Integration project", "Data platform pilot",
    "Observability rollout", "AI services pilot", "Support renewal", "Training program", "Reporting add-on",
    "Workflow automation", "Compliance package", "Cloud migration", "Identity add-on", "Backup and recovery",
    "Edge services pilot", "Contact center rollout", "Field service mobility", "Data governance program",
)
#: Deal sizes in dollars; the card weight is the size bucket (see _weight_for).
_DEAL_VALUES = (62000, 95000, 140000, 185000, 240000, 310000, 420000, 515000, 690000, 880000, 1100000, 75000)
_PROBABILITY = {
    "Identify": 10, "Discover": 20, "Qualify": 30, "Shape": 45, "Validate": 60, "Commercial": 75, "Commit": 90, "Won": 100,
}
_FORECAST = {
    "Identify": "Pipeline", "Discover": "Pipeline", "Qualify": "Pipeline", "Shape": "Best case",
    "Validate": "Best case", "Commercial": "Commit", "Commit": "Commit", "Won": "Closed won",
}
_CHAMPIONS = ("VP Operations", "Director of Data", "Head of Security", "Chief Information Officer", "Platform Lead")
#: Legal is done once a deal has left Commercial, so its next step is another one.
_LEGAL_NEXT_STEP = "Get legal review of the redlines"
_NEXT_STEP_AFTER_LEGAL = {"Commit": "Collect the signed order form", "Won": "Introduce the delivery team"}
_NEXT_STEPS = (
    "Schedule the technical deep dive", "Send the revised proposal", "Confirm the pilot success criteria",
    _LEGAL_NEXT_STEP, "Book the executive sponsor call", "Share the reference architecture",
)
_SERVICES = ("Sam Ortega", "Priya Nair", "Alex Rivera", "Jamie Chen")
_COMPETITORS = ("Incumbent", "Hyperscaler native", "Regional reseller", "Build in-house", "None identified")
_PRODUCTS = ("Data Platform", "Security", "AI Services", "Observability", "Integration")
_PRIORITIES = ("medium", "low", "high", "medium", "urgent", "low", "medium")
_ASSIGNEES = ("maya", "jordan", "admin", None, "jordan", "maya", None, "admin")
_LABELS = ("New Workload", "Expansion", "Cross-Sell", "Strategic Initiative", "Renewal", "Competitive Displacement")

#: Where each deal in Validate and Commercial stands: (sub-column, the answer
#: to that stage's check). Written out rather than cycled, so both agree with
#: the deal's own comments, checklist and next step. A deal missing here fails
#: the seed, and a test holds the list to the cards in the two columns.
OVERLAY_DEALS = {
    # Technical validation, Pilot, Customer sign-off / Security review.
    "Validate": {
        "Core ledger modernization": (0, "In progress"),
        "Supply chain security assessment": (0, "In progress"),
        "Sepsis early-warning model": (0, "Complete"),
        "Store inventory integration": (0, "Not required"),
        "Observability rollout: Evergreen": (0, "Not required"),
        "NOC consolidation observability": (1, "Complete"),
        "Claims automation proof of concept": (1, "In progress"),
        "Workflow automation: Altair": (1, "In progress"),
        "Pharmacovigilance data lake": (2, "Complete"),
        "Data platform pilot: Evergreen": (2, "Complete"),
    },
    # Pricing, Legal review, Approval / Legal review.
    "Commercial": {
        "Underwriting workflow expansion": (0, "Not needed"),
        "Cross-dock pilot proposal": (0, "Not needed"),
        "Grid telemetry observability": (1, "Redlines out"),
        "Integration project: Evergreen": (1, "Redlines out"),
        "Contact center rollout: Orion": (1, "Redlines out"),
        "Field service mobility: Orion": (1, "Redlines out"),
        "Clinical data platform expansion": (2, "Signed off"),
    },
}
#: Deals (by title or generated subject) that never needed the review; nor does
#: a renewal on unchanged terms. Every other deal past the stage has passed it.
_NO_SECURITY_REVIEW = (
    "Training program", "Reporting add-on", "Observability rollout", "Field service mobility", "Cross-dock pilot proposal",
    "Billing integration refresh",
)
_NO_LEGAL_REVIEW = ("Training program", "Reporting add-on", "Analytics rollout", "Backup and recovery")

_RESOLUTIONS = {
    "Security review": {"Not required": "not_applicable", "In progress": "open", "Complete": "satisfied"},
    "Legal review": {"Not needed": "not_applicable", "Redlines out": "open", "Signed off": "satisfied"},
}

OVERLAY_STRUCTURE = {
    "wip": {"Discover": (16, None), "Qualify": (18, None), "Shape": (18, None)},
    # Per-lane limits on a few account lanes; Harborview Bank and Copperline
    # Telecom each hold more deals than their limit, Granite Peak Energy does not.
    "lane_wip": {"Harborview Bank": 4, "Copperline Telecom": 5, "Granite Peak Energy": 12},
    "sub_columns": {
        "Validate": ["Technical validation", "Pilot", "Customer sign-off"],
        "Commercial": ["Pricing", "Legal review", "Approval"],
    },
    "tracks": {"Validate": ["Security review"], "Commercial": ["Legal review"]},
    "placement": {column: {title: sub for title, (sub, _) in deals.items()} for column, deals in OVERLAY_DEALS.items()},
    "field_sets": [
        ("Deal", "What it is worth and where it stands",
         ["Deal value", "Forecast", "Win probability", "Expected close", "Primary competitor"]),
        ("Coverage", "Who is working the deal", ["Overlay products", "Overlay engaged", "Champion", "Services"]),
        ("Next action", "Follow-up and the reviews a deal waits on", ["Next step", "CRM opportunity", "Security review", "Legal review"]),
    ],
    # Nothing enters Commercial without a deal value and a next step (Block);
    # entering Commit without a champion or below 75% is recorded (Warn).
    "entry_requirements": {
        "Commercial": ("block", [("Deal value", "filled", None), ("Next step", "filled", None)]),
        "Commit": ("warn", [("Champion", "filled", None), ("Win probability", "gte", Decimal("75"))]),
    },
    "lane_health": {
        "Harborview Bank": [(None, "at_risk", 20, "Renewal paperwork stalled"), ("at_risk", "on_track", 6, "Signed and onboarding")],
        "Granite Peak Energy": [(None, "on_track", 12, None), ("on_track", "on_track", 2, "Counsel is turning the redlines on the telemetry deal")],
        "Copperline Telecom": [(None, "at_risk", 9, "Open deals passed the limit"), ("at_risk", "off_track", 2, "Nine open deals against a limit of five")],
    },
    "health": (
        "at_risk",
        "Commercial is over its limit and three of its deals have waited 15 to 24 days, the longest on the board; Keystone has no overlay coverage.",
    ),
}


def _weight_for(value):
    """The card weight for a deal size: a rough log scale, 1 (small) to 8 (seven figures)."""
    for ceiling, weight in ((80000, 1), (100000, 2), (200000, 3), (250000, 4), (350000, 5), (550000, 6), (800000, 7)):
        if value < ceiling:
            return weight
    return 8


def _check_answers(title, column):
    """What a deal's checks say: ``{check: answer}`` for its own stage and the ones it has passed.

    A deal before the stage has no answer yet, and a lost one keeps none.
    """
    if column not in ("Validate", "Commercial", "Commit", "Won"):
        return {}
    if column == "Validate":
        return {"Security review": OVERLAY_DEALS[column][title][1]}
    subject, renewal = title.split(": ")[0], "renewal" in title.lower()
    security = "Not required" if renewal or subject in _NO_SECURITY_REVIEW else "Complete"
    if column == "Commercial":
        return {"Security review": security, "Legal review": OVERLAY_DEALS[column][title][1]}
    return {
        "Security review": security,
        "Legal review": "Not needed" if renewal or subject in _NO_LEGAL_REVIEW else "Signed off",
    }


def _overlay_cards(columns, lanes):
    """Deterministic deal tuples (the layout of ``_demo_site_data``) plus ``{title: field values}``.

    Interleaves the columns by each deal's fractional position in its own
    column, so ids and ages do not clump, then pairs a subject with an account.
    19 subjects (prime, and coprime with the stride 7) over 10 account lanes:
    a (subject, account) pair never repeats within 190 deals, so titles are unique.
    """
    by_name = {c.name: i for i, c in enumerate(columns)}
    order = sorted(
        ((k + 0.5) / n, name) for name, n in OVERLAY_COLUMN_COUNTS.items() for k in range(n)
    )
    seen_in_column = {}
    tuples, values = [], {}
    for n, (_frac, col_name) in enumerate(order):
        k = seen_in_column.get(col_name, 0)
        seen_in_column[col_name] = k + 1
        lane_i = n % len(lanes)
        account = lanes[lane_i].name
        subject = _SUBJECTS[(n * 7) % len(_SUBJECTS)]
        title = f"{subject}: {account.split()[0]}"
        if col_name == "Won":
            age, due = k % 3, None
        else:
            ages, dues = _OVERLAY_AGES[col_name], _OVERLAY_DUES[col_name]
            age, due = ages[k % len(ages)], dues[k % len(dues)]
        comments = []
        if col_name == "Commercial":
            comments = [("maya", "Legal is on the second round of redlines."), ("jordan", "Pricing approval is the open item.")]
        value = _DEAL_VALUES[(n * 5) % len(_DEAL_VALUES)]
        next_step = _NEXT_STEPS[n % len(_NEXT_STEPS)]
        if next_step == _LEGAL_NEXT_STEP:
            next_step = _NEXT_STEP_AFTER_LEGAL.get(col_name, next_step)
        tuples.append((
            title, f"{subject} at {account}.", by_name[col_name], lane_i, _PRIORITIES[n % len(_PRIORITIES)],
            _ASSIGNEES[n % len(_ASSIGNEES)], ("Renewal" if col_name == "Won" else _LABELS[n % len(_LABELS)],),
            comments, age, due,
        ))
        values[title] = {
            "Deal value": str(value), "Forecast": _FORECAST[col_name], "Win probability": str(_PROBABILITY[col_name]),
            "Expected close": days_from_today(10 + (n * 9) % 120), "Overlay products": [_PRODUCTS[n % len(_PRODUCTS)]],
            "Overlay engaged": "true" if n % 3 else "false", "Champion": _CHAMPIONS[n % len(_CHAMPIONS)],
            "Primary competitor": _COMPETITORS[n % len(_COMPETITORS)], "Next step": next_step,
            "Services": _SERVICES[n % len(_SERVICES)], "CRM opportunity": f"https://crm.example.com/opportunities/OPP-{6000 + n}",
        }
    return tuples, values


def _build_overlay(cmd, board, cards, users, anchor):
    """Add the 1.3 build-out to the imported overlay board (#2599). Returns the new ``{title: Card}``."""
    columns = list(board.columns.order_by("position"))
    lanes = list(board.swimlanes.order_by("position"))
    labels = {label.name: label for label in board.labels.all()}
    people = [u for key, u in users.items() if key != "visitor"]

    # Two review gates as dimension fields, shown as tracks on their stage.
    definitions = {d.name: d for d in CustomFieldDefinition.objects.filter(board=board)}
    base = len(definitions)
    for pos, (name, choices) in enumerate(_RESOLUTIONS.items()):
        definitions[name] = CustomFieldDefinition.objects.create(
            board=board, name=name, field_type="dropdown", choices_json=list(choices), position=base + pos,
            show_on_card=False, help_text=f"Where the {name.lower()} stands.",
            is_dimension=True, choice_resolutions=dict(_RESOLUTIONS[name]),
        )

    tuples, field_values = _overlay_cards(columns, lanes)
    new = cmd._seed_spec_cards(board, tuples, columns, lanes, labels, users, anchor, start_idx=len(cards))
    rows = []
    for title, card in new.items():
        values = field_values[title]
        for name, value in values.items():
            definition = definitions[name]
            rows.append(CustomFieldValue(
                card=card, field_definition=definition, value=cmd._demo_site_field_value(definition, value, anchor.date()),
            ))
        # Weight is the deal size, as on the sample's own cards.
        weight = _weight_for(int(values["Deal value"]))
        Card.objects.filter(pk=card.pk).update(weight=weight)
        card.weight = weight
    cards.update(new)
    column_names = {c.pk: c.name for c in columns}
    for title, card in cards.items():
        for name, answer in _check_answers(title, column_names[card.column_id]).items():
            rows.append(CustomFieldValue(
                card=card, field_definition=definitions[name],
                value=cmd._demo_site_field_value(definitions[name], answer, anchor.date()),
            ))
    CustomFieldValue.objects.bulk_create(rows)

    cmd._add_demo_site_structure(board, {"cards": [], "structure": OVERLAY_STRUCTURE}, columns, cards, users, anchor)

    cmd._record_check_history(board, cards, users, anchor)

    # Soft limits on, so an over-limit column is a decision somebody made and
    # the overrides seeded below have something to have overridden.
    Board.objects.filter(pk=board.pk).update(
        enforce_wip_limits=True, enforce_weight_limits=True, cards_can_have_children=True,
        # A US zone, so flow metrics date days and weeks the way the sales team does (#2051).
        time_zone="America/New_York",
    )
    # Last, once the cards are final: the activity the API would have written.
    for card in new.values():
        write_activity_trail(card, actors=people)
    return new


# --- Connected boards (#2598) ------------------------------------------------

#: (parent board, parent card, child board, child card, needed-at column on the parent board, kind).
#: ``kind``: None is a plain link ("Needed: Now"); ``planned`` is child work
#: for a later parent stage (#2371); ``released`` is a planned child whose
#: parent has reached the stage; ``relinked`` was linked, unlinked and linked
#: again, so the timeline shows both directions. A child is work its parent
#: needs, judged from the two titles alone (#3529), and its progress fits its
#: parent's stage: ``LinkedCardsAgreeTests`` holds the rules.
LINKS = (
    # What an open deal needs from another person (#3529). The help a won deal got came before it closed.
    (OVERLAY, "Core ledger modernization", DEAL_SUPPORT, "Walk Harborview's architects through the core ledger design", None, None),
    (OVERLAY, "Core ledger modernization", DEAL_SUPPORT, "Line up a tier-one bank reference for Harborview's deputy CIO", None, None),
    (OVERLAY, "Core ledger modernization", DEAL_SUPPORT, "Answer Harborview's core ledger security questionnaire", None, None),
    (OVERLAY, "Core ledger modernization", DEAL_SUPPORT, "Draft Harborview's core ledger contract terms", "Commercial", "planned"),
    (OVERLAY, "Claims automation proof of concept", DEAL_SUPPORT, "Assign an overlay AE to Bluefin's claims automation deal", None, None),
    (OVERLAY, "Claims automation proof of concept", DEAL_SUPPORT, "Prepare Bluefin's claims proof of concept readout", None, None),
    (OVERLAY, "Clinical data platform expansion", DEAL_SUPPORT, "Approve a three-year ramp for Evergreen's clinical platform", None, None),
    (OVERLAY, "Clinical data platform expansion", DEAL_SUPPORT, "Scope services for Evergreen's four new hospitals", None, None),
    (OVERLAY, "Clinical data platform expansion", DEAL_SUPPORT, "Settle final terms with Evergreen's procurement team", None, None),
    (OVERLAY, "Warehouse automation competitive eval", DEAL_SUPPORT, "Assign an overlay AE and SA to Keystone's warehouse evaluation", None, None),
    (OVERLAY, "Warehouse automation competitive eval", DEAL_SUPPORT, "Write a competitive brief for Keystone's warehouse evaluation", None, None),
    (OVERLAY, "Grid telemetry observability", DEAL_SUPPORT, "Turn Granite Peak's data residency redlines", None, None),
    (OVERLAY, "Grid telemetry observability", DEAL_SUPPORT, "Agree two-region terms with Granite Peak's infrastructure team", None, None),
    (OVERLAY, "Contract renewal at risk", DEAL_SUPPORT, "Get our CRO on a call with Keystone's VP Operations", None, None),
    (OVERLAY, "Contract renewal at risk", DEAL_SUPPORT, "Draft Keystone's base platform renewal proposal", None, None),
    (OVERLAY, "Underwriting workflow expansion", DEAL_SUPPORT, "Find an underwriting reference customer for Bluefin", None, None),
    (OVERLAY, "Underwriting workflow expansion", DEAL_SUPPORT, "Brief our VP for Bluefin's underwriting alignment call", None, None),
    (OVERLAY, "Fab yield analytics", DEAL_SUPPORT, "Run Altair's fab yield architecture workshop", None, None),
    (OVERLAY, "Fare system data platform", DEAL_SUPPORT, "Check our state cooperative listing for Orion's fare platform", None, None),
    (OVERLAY, "NOC consolidation observability", DEAL_SUPPORT, "Connect Copperline's third NOC to the proof of value", None, None),
    (OVERLAY, "NOC consolidation observability", DEAL_SUPPORT, "Prepare Copperline's NOC readout for their SVP", None, None),
    (OVERLAY, "NOC consolidation observability", DEAL_SUPPORT, "Draft Copperline's NOC consolidation proposal", "Commercial", "planned"),
    (OVERLAY, "Board presentation on modernization", DEAL_SUPPORT, "Draft slides for Orion's public board meeting", None, None),
    (OVERLAY, "Board presentation on modernization", DEAL_SUPPORT, "Clear Orion's board meeting slides for public release", None, None),
    (OVERLAY, "Pharmacovigilance data lake", DEAL_SUPPORT, "Answer Halcyon's data residency question for the safety data lake", None, None),
    (OVERLAY, "5G core security assessment", DEAL_SUPPORT, "Book a security specialist for Copperline's 5G core assessment", "Validate", "relinked"),
    (OVERLAY, "Compliance reporting add-on", DEAL_SUPPORT, "Name a delivery lead for Halcyon's compliance reporting", "Commit", "released"),
    (OVERLAY, "Population health dashboards", DEAL_SUPPORT, "Demo the dashboards to Evergreen's population health team", None, None),
    (OVERLAY, "Branch analytics renewal", DEAL_SUPPORT, "Compile Harborview's branch analytics usage review", None, None),
    (OVERLAY, "Store inventory integration", DEAL_SUPPORT, "Run the load test for Summit Retail's store inventory sync", None, None),
    (OVERLAY, "Sepsis early-warning model", DEAL_SUPPORT, "Explain the sepsis model's false positives to Evergreen's clinicians", None, None),
    (OVERLAY, "Cross-dock pilot proposal", DEAL_SUPPORT, "Quote the overlay engagement for Keystone's cross-dock pilot", None, None),
    (PROGRAM_BOARD_NAME, "Zero-downtime upgrades", SOFTWARE, "Upgrade PostgreSQL 15 to 16", None, None),
    (PROGRAM_BOARD_NAME, "Zero-downtime upgrades", SOFTWARE, "Automated database backups to S3", None, None),
    (PROGRAM_BOARD_NAME, "Zero-downtime upgrades", SOFTWARE, "Add health check for the load balancer", None, None),
    (PROGRAM_BOARD_NAME, "Faster board loads", SOFTWARE, "Cache board summary: swimlane settings", None, None),
    (PROGRAM_BOARD_NAME, "Faster board loads", SOFTWARE, "Profile slow query: board header", None, None),
    (PROGRAM_BOARD_NAME, "Faster board loads", SOFTWARE, "Reduce frontend bundle below 200 KB gzipped", None, None),
    (PROGRAM_BOARD_NAME, "Operational readiness", SOFTWARE, "Write the on-call runbook", "In Delivery", "planned"),
    (PROGRAM_BOARD_NAME, "Operational readiness", SOFTWARE, "Set up preview environments for merge requests", "In Delivery", "planned"),
    (PROGRAM_BOARD_NAME, "Secure by default", SOFTWARE, "Tighten validation: attachments", None, None),
    (PROGRAM_BOARD_NAME, "Secure by default", SOFTWARE, "Add audit log entry: board header", None, None),
    # The gallery's pairs (#3507). A feature and the engineering work behind it.
    (ROADMAP, "Webhook retry dashboard with manual replay", DEVELOPMENT, "Webhook retry with exponential backoff", None, None),
    (ROADMAP, "Webhook retry dashboard with manual replay", DEVELOPMENT, "Manual replay of failed webhook deliveries", None, None),
    (ROADMAP, "Offline-first card editing", DEVELOPMENT, "Offline queue for card edits on flaky connections", None, None),
    (ROADMAP, "Role-based API key scoping", DEVELOPMENT, "Enforce API key scopes on every endpoint", None, None),
    (ROADMAP, "Analytics API -- public endpoints", DEVELOPMENT, "Typed client SDK for the analytics endpoints", None, None),
    (ROADMAP, "Analytics API -- public endpoints", DEVELOPMENT, "Add curl examples to the analytics endpoint pages", None, None),
    (ROADMAP, "Tablet split-view for board and card detail", DEVELOPMENT, "Tablet split view remembers its divider position", None, None),
    (ROADMAP, "SOC 2 Type II -- audit logging", DEVELOPMENT, "Audit log writer shared by every service", None, None),
    (ROADMAP, "Saved filter views per board", DEVELOPMENT, "Store saved filter views per board in the API", None, None),
    (ROADMAP, "Content Security Policy headers", DEVELOPMENT, "Add CSP headers to the web app", None, None),
    (ROADMAP, "SOC 2 Type II -- audit logging", DEVELOPMENT, "Collect audit log evidence for the SOC 2 auditor", "Launched", "planned"),
    (ROADMAP, "Push notification preferences", DEVELOPMENT, "Push notification for cards assigned to me", "In Build", "planned"),
    (ROADMAP, "Keyboard-driven command palette for navigation", DEVELOPMENT, "Keyboard shortcut that opens the command palette", "In Build", "planned"),
    # The paperwork a pipeline deal waits for (#3529).
    (PIPELINE, "Atlas Retail Group -- 200-Store Operations Deal", DEAL_DESK, "Approve a 200-store discount for Atlas Retail Group", None, None),
    (PIPELINE, "Atlas Retail Group -- 200-Store Operations Deal", DEAL_DESK, "Agree one contract for all Atlas Retail Group stores", None, None),
    (PIPELINE, "Brightwave Systems -- 300-Seat Migration from Jira", DEAL_DESK, "Approve a volume discount for Brightwave Systems", None, None),
    (PIPELINE, "Brightwave Systems -- 300-Seat Migration from Jira", DEAL_DESK, "Answer Brightwave Systems' security questionnaire", None, None),
    (PIPELINE, "Summit Financial -- Compliance Workflow Package", DEAL_DESK, "Answer Summit Financial's security questionnaire", None, None),
    (PIPELINE, "Summit Financial -- Compliance Workflow Package", DEAL_DESK, "Agree multi-year terms with Summit Financial", None, None),
    (PIPELINE, "Avon Insurance -- Claims Processing Board", DEAL_DESK, "Settle the flagged contract clause with Avon Insurance", None, None),
    (PIPELINE, "Avon Insurance -- Claims Processing Board", DEAL_DESK, "Answer Avon Insurance's security questionnaire", None, None),
    (PIPELINE, "Jeddah Retail -- 200-Store Operations License", DEAL_DESK, "Approve a multi-year discount for Jeddah Retail", None, None),
    (PIPELINE, "Cirrus Cloud -- DevOps Pipeline Board License", DEAL_DESK, "Answer Cirrus Cloud's security questionnaire", None, None),
    (PIPELINE, "Cirrus Cloud -- DevOps Pipeline Board License", DEAL_DESK, "Approve a prepayment discount for Cirrus Cloud", None, None),
    (PIPELINE, "Coral Coast Health -- Patient Journey Board", DEAL_DESK, "Answer Coral Coast Health's security questionnaire", None, None),
    (PIPELINE, "Coral Coast Health -- Patient Journey Board", DEAL_DESK, "Agree a data residency clause with Coral Coast Health", None, None),
    (PIPELINE, "Iberian Software -- Platform Migration 200 Users", DEAL_DESK, "Approve a 200-user discount for Iberian Software", None, None),
    (PIPELINE, "Iberian Software -- Platform Migration 200 Users", DEAL_DESK, "Review Iberian Software's license terms", None, None),
    (PIPELINE, "Outback Mining -- Safety Incident Board", DEAL_DESK, "Approve a competitive discount for Outback Mining", None, None),
    (PIPELINE, "Outback Mining -- Safety Incident Board", DEAL_DESK, "Review the liability cap Outback Mining asked for", None, None),
    (PIPELINE, "Acme Corp -- Annual Platform License", DEAL_DESK, "Draft Acme Corp's annual license contract", "Negotiation", "planned"),
    (PIPELINE, "Celtic Insurance -- Claims Processing Board", DEAL_DESK, "Approve a three-year discount for Celtic Insurance", None, None),
    (PIPELINE, "Celtic Insurance -- Claims Processing Board", DEAL_DESK, "Answer Celtic Insurance's security questionnaire", "Negotiation", "planned"),
    (PIPELINE, "Nordic Finance Group -- SOC 2 Compliance Package", DEAL_DESK, "Approve a package discount for Nordic Finance Group", None, None),
    (PIPELINE, "Frankfurt Finance -- Compliance Workflow Deal", DEAL_DESK, "Review Frankfurt Finance's data processing agreement", None, None),
    (PIPELINE, "Vanguard Logistics -- 150-Seat Renewal + Expansion", DEAL_DESK, "Review Vanguard Logistics' renewal and expansion terms", None, None),
    (PIPELINE, "Vanguard Logistics -- 150-Seat Renewal + Expansion", DEAL_DESK, "Approve a renewal discount for Vanguard Logistics", None, None),
    # What a release waits for (#2978). Last, so no row above changes its actor.
    (LAUNCH, "Biometric sign-in on phones", DEVELOPMENT, "Biometric unlock for the saved session", None, None),
    (LAUNCH, "Retire the v0 API", DEVELOPMENT, "Return 410 Gone for the retired v0 endpoints", None, None),
    (LAUNCH, "Retire the v0 API", DEVELOPMENT, "Migration guide for the retired v0 endpoints", None, None),
    (LAUNCH, "Safe retries for card creation", DEVELOPMENT, "Idempotency keys for card creation", None, None),
    (LAUNCH, "Safe retries for card creation", DEVELOPMENT, "Document the idempotency key header", "Sign-offs", "planned"),
    (LAUNCH, "Live boards for 500 people", DEVELOPMENT, "Load test the card move endpoint at 500 concurrent users", None, None),
    (LAUNCH, "Share a board by link", DEVELOPMENT, "Threat model for the new sharing feature", None, None),
    (LAUNCH, "File attachments on cards", DEVELOPMENT, "Review file upload limits and allowed types", None, None),
)

#: Which board is each board's default child board ("Add child" starts there).
#: One entry per connected pair: ``LINKS`` joins no other boards. Two parents may share a
#: child board, as Product Roadmap and Product Launch do; a card still has one parent.
DEFAULT_CHILD_BOARDS = {
    OVERLAY: DEAL_SUPPORT, PROGRAM_BOARD_NAME: SOFTWARE, ROADMAP: DEVELOPMENT, PIPELINE: DEAL_DESK,
    LAUNCH: DEVELOPMENT,
}

#: The boards the flagship layer and the activity vocabulary are written on. All
#: or nothing, because the vocabulary spans them.
FLAGSHIP_BOARDS = (OVERLAY, DEAL_SUPPORT, IMPLEMENTATION_BOARD_NAME, PROGRAM_BOARD_NAME, SOFTWARE)


class _Activities:
    """Collects activity rows with explicit times and writes them in one go.

    ``CardActivity.created_at`` is ``auto_now_add``; like ``write_activity_trail``
    this bulk-inserts and then sets the times, so a row reads as it would have
    when the event happened. Times are capped just before now, so a reset in
    the first hours of the UTC day dates nothing in the future.
    """

    def __init__(self):
        self.rows = []
        self.latest = timezone.now() - datetime.timedelta(minutes=1)

    def add(self, card, event_type, at, actor, from_value="", to_value="", item_text=None, column_name=None):
        self.rows.append((min(at, self.latest), CardActivity(
            card=card, event_type=event_type, from_value=from_value, to_value=to_value, actor=actor,
            item_text=item_text, column_name=column_name,
        )))

    def flush(self):
        self.rows.sort(key=lambda r: r[0])
        created = CardActivity.objects.bulk_create([row for _, row in self.rows])
        for (at, _), row in zip(self.rows, created):
            row.created_at = at
        CardActivity.objects.bulk_update(created, ["created_at"])
        self.rows = []


def _at(card, frac):
    """A moment ``frac`` of the way through the card's history window."""
    start, end = history_window(card)
    return start + (end - start) * frac


def _link_boards(seeded, users, acts, pairs):
    """Write the parent/child links, planned children and their activity (#2598), for these board ``pairs``."""
    admin, maya, jordan = users["admin"], users["maya"], users["jordan"]
    actors = (admin, maya, jordan)
    columns = {
        name: {c.name: c for c in seeded[name][0].columns.all()} for name, _child in pairs
    }
    cards = {name: seeded[name][1] for name in seeded}
    ET = CardActivity.EventType
    for n, (pboard, ptitle, cboard, ctitle, needed, kind) in enumerate(LINKS):
        if (pboard, cboard) not in pairs:
            continue
        parent, child = cards[pboard][ptitle], cards[cboard][ctitle]
        actor = actors[n % len(actors)]
        # Linked after both cards existed, never before either.
        linked_at = max(_at(parent, 0), _at(child, 0)) + datetime.timedelta(hours=2)
        needed_column = columns[pboard][needed] if needed else None
        link = CardParentLink.objects.create(
            parent=parent, child=child, created_by=actor, needed_at_column=needed_column,
        )
        pair_times = [linked_at]
        if kind == "relinked":
            # Linked, unlinked by mistake, linked again.
            pair_times = [linked_at, linked_at + datetime.timedelta(hours=3), linked_at + datetime.timedelta(hours=5)]
        for i, at in enumerate(pair_times):
            unlinking = i == 1
            acts.add(child, ET.PARENT_UNLINKED if unlinking else ET.PARENT_LINKED, at, actor)
            acts.add(parent, ET.CHILD_UNLINKED if unlinking else ET.CHILD_LINKED, at, actor)
        CardParentLink.objects.filter(pk=link.pk).update(created_at=min(pair_times[-1], acts.latest))
        due = child.due_date.isoformat() if child.due_date else ""
        if kind in ("planned", "relinked"):
            acts.add(child, ET.NEEDED_CHANGED, pair_times[-1] + datetime.timedelta(minutes=10), actor, "manual", "planned")
        if kind == "released":
            # The service releases a planned child in the same transaction as the parent's move
            # into the needed column, so the release carries that move's own time (never earlier:
            # a release before the parent arrived is an impossible history).
            arrival = parent.movements.filter(to_column=needed_column).order_by("-moved_at", "-id").first()
            released_at = max(arrival.moved_at, pair_times[-1] + datetime.timedelta(minutes=11))
            acts.add(child, ET.NEEDED_CHANGED, pair_times[-1] + datetime.timedelta(minutes=10), actor, "manual", "planned")
            # No actor, as the service writes it (planned_children.py): the parent's mover
            # must stay hidden on a hidden-parent timeline.
            acts.add(child, ET.PLANNED_RELEASED, released_at, None, "parent_reached", due)
            CardParentLink.objects.filter(pk=link.pk).update(planned_released_at=min(released_at, acts.latest))


def _block(acts, card, actor, reason, start_frac, resolution=None, end_frac=None, category=None, until_days=None,
           blocked_at=None):
    """A manual block (#1149), open when ``resolution`` is None: row, card mirror and activity.

    ``category`` (#3020) is the block's Internal/External category; a block
    opened with one records it as a ``block_category_changed`` row from "" at
    the block's own time, as ``block_card`` does. ``until_days`` (#1842) is its
    "Waiting until" date, counted from the day it started; the
    ``block_until_changed`` rows are the ones block and unblock write.
    ``blocked_at`` replaces the time ``start_frac`` gives, which is never after
    the card's last move.
    """
    ET = CardActivity.EventType
    blocked_at = blocked_at or _at(card, start_frac)
    unblocked_at = _at(card, end_frac) if resolution is not None else None
    CardBlock.objects.create(
        card=card, board_id=card.board_id, card_uid=card.uid, card_title=card.title, blocked_at=blocked_at,
        blocked_by=actor, reason=reason, unblocked_at=unblocked_at, unblocked_by=actor if resolution is not None else None,
        resolution=resolution or "", column=card.column, column_name=card.column.name, column_uid=card.column.uid,
        category=category,
    )
    acts.add(card, ET.BLOCKED, blocked_at, actor, "", reason)
    if category is not None:
        acts.add(card, ET.BLOCK_CATEGORY_CHANGED, blocked_at, actor, "", category)
    until = None
    if until_days is not None:
        until = blocked_at.date() + datetime.timedelta(days=until_days)
        acts.add(card, ET.BLOCK_UNTIL_CHANGED, blocked_at, actor, "", until.isoformat(), item_text=reason)
    if resolution is None:
        Card.objects.filter(pk=card.pk).update(blocked_at=blocked_at, blocked_reason=reason, blocked_until=until)
    else:
        acts.add(card, ET.UNBLOCKED, unblocked_at, actor, reason, resolution)
        if until is not None:
            acts.add(card, ET.BLOCK_UNTIL_CHANGED, unblocked_at, actor, until.isoformat(), "", item_text=resolution)


def _override(acts, card, actor, kinds, reason):
    """A move forced past a soft limit (#1923): one ``CardOverride`` per kind, one ``override_used`` row."""
    column = card.column
    movement = card.movements.order_by("-moved_at", "-id").first()
    limits = {"wip": column.wip_limit, "weight": column.weight_limit}
    CardOverride.objects.bulk_create([
        CardOverride(
            card=card, board_id=card.board_id, card_uid=card.uid, card_title=card.title, column=column,
            column_name=column.name, column_uid=column.uid, kind=kind, trigger=CardOverride.Trigger.MOVE,
            actor_basis=CardOverride.ActorBasis.ADMIN, reason=reason,
            unmet=[{"kind": kind, "scope": "column", "uid": column.uid, "limit": limits[kind]}],
            movement=movement, actor=actor, created_at=movement.moved_at,
        )
        for kind in kinds
    ])
    acts.add(
        card, CardActivity.EventType.OVERRIDE_USED, movement.moved_at + datetime.timedelta(seconds=1), actor,
        CardOverride.ActorBasis.ADMIN, ",".join(kinds), item_text=reason, column_name=column.name,
    )


#: Entry requirements in use on the overlay (#1923, #2599): (column the card
#: is in, field cleared, what it shows). ``held`` cards sit one column short of
#: Commercial without a next step, so Block holds them; ``warned`` entered
#: Commit (Warn) without a champion, so its move carries the Warn record;
#: ``forced`` is in Commercial without a next step because an admin forced it
#: past the Block requirement and the WIP limit, with a reason (one override
#: per kind, as the move service writes them).
ENTRY_REQUIREMENT_CASES = (
    ("Validate", "Next step", "held"),
    ("Validate", "Next step", "held"),
    ("Commercial", "Next step", "forced"),
    ("Commit", "Champion", "warned"),
)


def _seed_entry_requirement_cases(board, new, users, acts):
    """Held cards, a Warn record and a forced move on the overlay (#2599).

    Generated deals only, first by id in their column, so no case collides with
    the sample cards that carry the WIP overrides. The unmet lists come from
    the evaluator (``unmet_requirements``), so the Warn record is what a Warn
    move stores and the override's ``unmet`` is the ``snapshot`` a forced move
    stores; a case whose value did not leave a requirement unmet fails the seed.
    """
    columns = {c.name: c for c in board.columns.all()}
    used = set()
    for col_name, field_name, case in ENTRY_REQUIREMENT_CASES:
        column = columns[col_name]
        card = next(
            c for c in sorted(new.values(), key=lambda c: c.pk) if c.column_id == column.pk and c.pk not in used
        )
        used.add(card.pk)
        CustomFieldValue.objects.filter(card=card, field_definition__name=field_name).delete()
        if case == "held":
            target = columns["Commercial"]
        else:
            target = column
        unmet = unmet_requirements(column=target, card=card, swimlane_id=card.swimlane_id)
        if not unmet:
            raise RuntimeError(f"{card.title}: clearing {field_name} left no {target.name} entry requirement unmet.")
        if case == "held":
            continue
        movement = card.movements.filter(to_column=column).order_by("-moved_at", "-id").first()
        if case == "warned":
            type(movement).objects.filter(pk=movement.pk).update(entry_unmet=unmet)
            continue
        reason = "Customer committed to the next step on the call; the CRM update is pending."
        # A real admin force writes one row per tripped kind (cards.py): Commercial is
        # also over its Block WIP limit, so the wip row comes first, then the entry
        # requirement row with the evaluator's snapshot, and one activity row names both.
        kinds = (CardOverride.Kind.WIP, CardOverride.Kind.ENTRY_REQUIREMENTS)
        unmet_by_kind = {
            CardOverride.Kind.WIP: [
                {"kind": "wip", "scope": "column", "uid": column.uid, "limit": column.wip_limit}
            ],
            CardOverride.Kind.ENTRY_REQUIREMENTS: snapshot(unmet),
        }
        CardOverride.objects.bulk_create([
            CardOverride(
                card=card, board_id=card.board_id, card_uid=card.uid, card_title=card.title, column=column,
                column_name=column.name, column_uid=column.uid, kind=kind, trigger=CardOverride.Trigger.MOVE,
                actor_basis=CardOverride.ActorBasis.ADMIN, reason=reason, unmet=unmet_by_kind[kind],
                movement=movement, actor=users["admin"], created_at=movement.moved_at,
            )
            for kind in kinds
        ])
        acts.add(
            card, CardActivity.EventType.OVERRIDE_USED, movement.moved_at + datetime.timedelta(seconds=1),
            users["admin"], CardOverride.ActorBasis.ADMIN, ",".join(kinds), item_text=reason, column_name=column.name,
        )


#: (dimension, stage it is a track on, value that is still open, next action,
#: target date in days from today). A negative offset is overdue, so the card
#: face shows "needs attention".
DIMENSION_PLANS = (
    ("Security review", "Validate", "In progress", "Send the completed security questionnaire", -2),
    ("Legal review", "Commercial", "Redlines out", "Follow up with customer counsel on the redlines", 5),
)


def _seed_dimension_plans(board, users, acts, anchor):
    """Plan an open dimension on a card in each tracked stage (#1922), with its history (#2703).

    The rows ``set_dimension_plan`` writes for a first plan: one per part, from
    an empty side, with ``item_text`` naming the dimension.
    """
    ET = CardActivity.EventType
    for n, (name, column, value, action, days) in enumerate(DIMENSION_PLANS):
        row = (
            CustomFieldValue.objects.filter(
                card__board=board, card__column__name=column, card__archived_at__isnull=True,
                field_definition__name=name, value=value,
            ).select_related("card", "field_definition").order_by("card_id").first()
        )
        if row is None:
            raise RuntimeError(f"No open {name} card in {column} to carry a dimension plan.")
        card, actor = row.card, (users["maya"], users["jordan"])[n % 2]
        owner = (users["jordan"], users["maya"])[n % 2]
        target = (anchor.date() + datetime.timedelta(days=days)).isoformat()
        # Planned once the check had its answer, never before.
        planned_at = min(max(_at(card, 0.65), row.value_changed_at), acts.latest)
        plan = CardDimensionPlan.objects.create(
            card=card, field_definition=row.field_definition, owner=owner,
            next_action=action, target_date=target, updated_by=actor,
        )
        CardDimensionPlan.objects.filter(pk=plan.pk).update(updated_at=planned_at)
        for event_type, new in (
            (ET.DIMENSION_OWNER_CHANGED, owner.username),
            (ET.DIMENSION_NEXT_ACTION_CHANGED, action),
            (ET.DIMENSION_TARGET_DATE_CHANGED, target),
        ):
            acts.add(card, event_type, planned_at, actor, "", new, item_text=name)


def _seed_vocabulary(seeded, users, acts, anchor):
    """Seed every activity type the trail and the links do not (#2607), on cards in their own history window."""
    ET = CardActivity.EventType
    admin, maya, jordan = users["admin"], users["maya"], users["jordan"]
    overlay, impl, program, software = (seeded[n][1] for n in (OVERLAY, IMPLEMENTATION_BOARD_NAME, PROGRAM_BOARD_NAME, SOFTWARE))

    # Blocked and unblocked (#1149): two open blocks and two that were cleared.
    # The blocked child cards of Children mode are in the Deal Support and Deal Desk specs (#3529).
    # Both open ones wait on the customer, so they are External (#3020) and
    # "Exclude external blocks" in analytics has something to leave out.
    _block(acts, overlay["Contract renewal at risk"], maya, "Their VP Operations has not agreed to a call about the renewal.", 0.8,
           category=BlockCategory.EXTERNAL)
    _block(acts, impl["Migrate legacy notebooks"], jordan, "Waiting for the customer to confirm the data-sharing terms.", 0.7,
           category=BlockCategory.EXTERNAL)
    _block(acts, overlay["Claims automation proof of concept"], jordan, "Sandbox access not yet granted.", 0.4,
           resolution="Access granted; testing resumed.", end_frac=0.6)
    _block(acts, software["Fix pagination cursors on Safari"], maya, "Cannot reproduce without a Safari device.", 0.3,
           resolution="Reproduced on a borrowed device.", end_frac=0.5)

    # Forced past a limit (#1923). Commercial is over its WIP limit on purpose (and near its weight limit).
    _override(acts, overlay["Underwriting workflow expansion"], admin, ("wip",), "Customer wants pricing this week.")
    _override(acts, overlay["Cross-dock pilot proposal"], admin, ("wip",), "Exec sponsor asked for it by Friday.")
    _override(acts, overlay["Claims automation proof of concept"], admin, ("wip",), "Pilot window closes at month end.")

    # Custom field changes (#1909): Forecast steps up, and the deal grew once.
    prior_forecast = {"Best case": "Pipeline", "Commit": "Best case", "Closed won": "Commit"}
    definitions = {d.name: d for d in CustomFieldDefinition.objects.filter(board=seeded[OVERLAY][0])}
    for i, title in enumerate((
        "Core ledger modernization", "Grid telemetry observability", "Clinical data platform expansion", "Security analytics add-on",
    )):
        card = overlay[title]
        forecast = CustomFieldValue.objects.get(card=card, field_definition=definitions["Forecast"]).value
        acts.add(card, ET.CUSTOM_FIELD_CHANGED, _at(card, 0.6), (maya, jordan)[i % 2],
                 prior_forecast[forecast], forecast, item_text="Forecast")
    deal = overlay["Grid telemetry observability"]
    current = int(CustomFieldValue.objects.get(card=deal, field_definition=definitions["Deal value"]).value)
    acts.add(deal, ET.CUSTOM_FIELD_CHANGED, _at(deal, 0.7), jordan, str(round(current * 0.93, -4)).removesuffix(".0"),
             str(current), item_text="Deal value")

    # Attachments (#1541-era timeline rows): attached and later removed, so no
    # card is left pointing at a file that is not there (uploads are off on the demo).
    for card, name, actor in (
        (overlay["Core ledger modernization"], "mutual-action-plan.xlsx", maya),
        (software["Reduce frontend bundle below 200 KB gzipped"], "bundle-report.html", jordan),
    ):
        acts.add(card, ET.ATTACHMENT_ADDED, _at(card, 0.45), actor, "", name)
        acts.add(card, ET.ATTACHMENT_DELETED, _at(card, 0.6), actor, name, "")
    # A file's details and a link's whole life (#2890), in the shapes the live
    # writes use (models.py EventType comment). The link is added and later
    # removed, like the files above, so no CardReference row has to back it.
    card = overlay["Core ledger modernization"]
    acts.add(card, ET.ATTACHMENT_CHANGED, _at(card, 0.5), maya, "pinned: no", "pinned: yes",
             item_text="mutual-action-plan.xlsx")
    link = "Customer success plan"
    acts.add(card, ET.REFERENCE_ADDED, _at(card, 0.4), jordan, "", link, item_text=link)
    acts.add(card, ET.REFERENCE_CHANGED, _at(card, 0.5), jordan, "description: ", "description: Shared with the customer",
             item_text=link)
    acts.add(card, ET.REFERENCE_REMOVED, _at(card, 0.65), maya, link, "", item_text=link)

    # Renames and description edits.
    for board, title, was, actor in (
        (program, "Faster board loads", "Board load speed", maya),
        (impl, "Plan the security analytics rollout", "Security rollout plan", jordan),
    ):
        card = board[title]
        acts.add(card, ET.TITLE_CHANGE, _at(card, 0.3), actor, was, card.title)
    for card in (program["Zero-downtime upgrades"], impl["Cutover plan and rollback"]):
        acts.add(card, ET.DESCRIPTION_CHANGE, _at(card, 0.35), admin)

    # A typed Next action (#2893), recorded the way update_card writes it.
    card = program["Zero-downtime upgrades"]
    card.next_action = "Rehearse the upgrade on a copy of production"
    card.save(update_fields=["next_action"])
    acts.add(card, ET.NEXT_ACTION_CHANGE, _at(card, 0.4), maya, "", card.next_action)

    # Checklist item lifecycle on one Software Team card: assigned and given a
    # due date, ticked and unticked, and one item added then deleted.
    item = (
        CardChecklist.objects.filter(card__board=seeded[SOFTWARE][0], is_checked=False, card__archived_at__isnull=True)
        .select_related("card").order_by("card_id", "position").first()
    )
    if item is None:
        raise RuntimeError("The Software Team board has no unchecked checklist item to carry the activity vocabulary.")
    card = item.card
    due = anchor.date() + datetime.timedelta(days=5)
    CardChecklist.objects.filter(pk=item.pk).update(assignee=maya, due_date=due)
    acts.add(card, ET.CHECKLIST_ITEM_ASSIGNED, _at(card, 0.5), admin, "", maya.username, item_text=item.text)
    acts.add(card, ET.CHECKLIST_ITEM_DUE_CHANGED, _at(card, 0.52), admin, "", due.isoformat(), item_text=item.text)
    acts.add(card, ET.CHECKLIST_ITEM_CHECKED, _at(card, 0.75), maya, "", item.text)
    acts.add(card, ET.CHECKLIST_ITEM_UNCHECKED, _at(card, 0.8), maya, "", item.text)
    acts.add(card, ET.CHECKLIST_ITEM_ADDED, _at(card, 0.55), admin, "", "Draft a rollback plan")
    acts.add(card, ET.CHECKLIST_ITEM_DELETED, _at(card, 0.7), admin, "Draft a rollback plan", "")

    # The other end's whole board was deleted (#2208): counts and nothing else.
    acts.add(overlay["Cross-dock pilot proposal"], ET.CHILDREN_REMOVED_BOARD_DELETED, _at(overlay["Cross-dock pilot proposal"], 0.5), admin, "", "2")
    standalone = impl["Standard onboarding checklist"]
    acts.add(standalone, ET.PARENT_REMOVED_BOARD_DELETED, _at(standalone, 0.5), admin)


def add_card_states(spec, cards, users, anchor):
    """The card states a gallery spec lists beyond fields and checklists (#2774).

    Every key is optional, and each writes the row the API would write together
    with its activity, so the card and its history agree. A card, field, item
    or user the spec names wrongly raises at seed time.

        blocks           [(card, actor, reason, resolution[, category[, until[, since]]])]; an open
                         block when resolution is None, else a closed one;
                         category (#3020) is "internal" or "external", absent
                         for uncategorized; until (#1842) is the "Waiting until"
                         date in days from the block's start, absent for none;
                         since (#3529) is how many days ago an open block
                         started, for one that began in the card's current column
        overrides        [(card, actor, (kind, ...), reason)]
        next_actions     {card: (text, actor)}
        checklist_plans  {card: (item_text, assignee, due_days_from_anchor)}
        dimension_plans  {card: (dimension, owner, next_action, target_days_from_anchor)}
                         a plan on a dimension field the card holds, with the
                         three rows ``set_dimension_plan`` writes (#2774)
        custom_field_changes
                         [(card, field, actor)] a ``custom_field_changed`` row
                         whose new value is the card's current one (#1921)
        edit_history     [(card, event_type, actor, from_value, to_value, frac)]
                         an edit the card's current state already reflects (a
                         title or description change, a checklist item added
                         then deleted, checked then unchecked), written at
                         ``frac`` of the card's history window (#2774)
        comment_and_relation_history
                         True to write the #3136/#3137 rows: ``relation_added``
                         on both cards of every spec relation, a ``relates_to``
                         added and later removed between the first blocked card
                         and another card, one comment edited by its author
                         and one ``comment_deleted`` row. Cards are picked by
                         title order, so no spec card is named twice.
    """
    ET = CardActivity.EventType
    acts = _Activities()
    for title, actor, reason, resolution, *rest in spec.get("blocks", ()):
        category, until_days, since = (*rest, None, None, None)[:3]
        if resolution is None:
            blocked_at = anchor - datetime.timedelta(days=since) if since is not None else None
            _block(acts, cards[title], users[actor], reason, 0.9, category=category, until_days=until_days,
                   blocked_at=blocked_at)
        else:
            _block(acts, cards[title], users[actor], reason, 0.45, resolution, 0.6, category=category, until_days=until_days)
    for title, actor, kinds, reason in spec.get("overrides", ()):
        _override(acts, cards[title], users[actor], kinds, reason)
    for title, (text, actor) in spec.get("next_actions", {}).items():
        card = cards[title]
        card.next_action = text
        card.save(update_fields=["next_action"])
        acts.add(card, ET.NEXT_ACTION_CHANGE, _at(card, 0.4), users[actor], "", text)
    for title, (item_text, assignee, due_days) in spec.get("checklist_plans", {}).items():
        card = cards[title]
        item = CardChecklist.objects.get(card=card, text=item_text)
        item.assignee = users[assignee]
        item.due_date = anchor.date() + datetime.timedelta(days=due_days)
        item.save(update_fields=["assignee", "due_date"])
        at = _at(card, 0.5)
        acts.add(card, ET.CHECKLIST_ITEM_ASSIGNED, at, users["admin"], "", users[assignee].username, item_text=item_text)
        acts.add(card, ET.CHECKLIST_ITEM_DUE_CHANGED, at, users["admin"], "", item.due_date.isoformat(),
                 item_text=item_text)
    for title, (dimension, owner, action, days) in spec.get("dimension_plans", {}).items():
        card = cards[title]
        definition = CustomFieldDefinition.objects.get(board=card.board, name=dimension, is_dimension=True)
        target = (anchor.date() + datetime.timedelta(days=days)).isoformat()
        value = CustomFieldValue.objects.get(card=card, field_definition=definition)
        planned_at = max(_at(card, 0.65), value.value_changed_at)
        plan = CardDimensionPlan.objects.create(
            card=card, field_definition=definition, owner=users[owner], next_action=action,
            target_date=target, updated_by=users[owner],
        )
        CardDimensionPlan.objects.filter(pk=plan.pk).update(updated_at=planned_at)
        for event_type, new in (
            (ET.DIMENSION_OWNER_CHANGED, owner),
            (ET.DIMENSION_NEXT_ACTION_CHANGED, action),
            (ET.DIMENSION_TARGET_DATE_CHANGED, target),
        ):
            acts.add(card, event_type, planned_at, users[owner], "", new, item_text=dimension)
    for title, field, actor in spec.get("custom_field_changes", ()):
        card = cards[title]
        value = CustomFieldValue.objects.get(card=card, field_definition__name=field).value
        acts.add(card, ET.CUSTOM_FIELD_CHANGED, _at(card, 0.3), users[actor], "", value, item_text=field)
    for title, event_type, actor, old, new, frac in spec.get("edit_history", ()):
        card = cards[title]
        acts.add(card, ET(event_type), _at(card, frac), users[actor], old, new)
    if spec.get("comment_and_relation_history"):
        _comment_and_relation_history(acts, spec, cards, users)
    acts.flush()


def _comment_and_relation_history(acts, spec, cards, users):
    """History rows for relations and comment edits and deletions (#3136, #3137).

    The shapes the REST endpoints write: relation rows on both cards, told from
    each card's side, with the other card's title in ``item_text``; comment rows
    with nothing about the comment.
    """
    ET = CardActivity.EventType
    inverse = {"blocks": "blocked_by", "relates_to": "relates_to"}

    def pair(event_type, a, kind, b, actor, frac):
        at = max(_at(a, frac), _at(b, frac))
        added = event_type == ET.RELATION_ADDED
        for card, side, other in ((a, kind, b), (b, inverse[kind], a)):
            acts.add(card, event_type, at, actor, "" if added else side, side if added else "",
                     item_text=other.title)

    for from_title, kind, to_title in spec["relations"]:
        a, b = cards[from_title], cards[to_title]
        pair(ET.RELATION_ADDED, a, kind, b, a.assignee or users["admin"], 0.55)
    blocked = cards[next(to for _, kind, to in spec["relations"] if kind == "blocks")]
    related = {t for rel in spec["relations"] for t in (rel[0], rel[2])}
    other = cards[min(t for t in cards if t not in related and cards[t].archived_at is None)]
    pair(ET.RELATION_ADDED, blocked, "relates_to", other, users["admin"], 0.5)
    pair(ET.RELATION_REMOVED, blocked, "relates_to", other, users["admin"], 0.7)

    commented = sorted(
        (c for c in CardComment.objects.filter(card__in=cards.values(), author__isnull=False)
         .select_related("card", "author").order_by("card__title", "created_at", "pk")),
        key=lambda c: (c.card.title, c.created_at, c.pk),
    )
    firsts = list({c.card_id: c for c in reversed(commented)}.values())
    edited, deleted = sorted(firsts, key=lambda c: (c.card.title, c.pk))[:2]
    edited.edited_at = edited.created_at + datetime.timedelta(minutes=5)
    edited.save(update_fields=["edited_at"])
    acts.add(edited.card, ET.COMMENT_EDITED, edited.edited_at, edited.author)
    acts.add(deleted.card, ET.COMMENT_DELETED, _at(deleted.card, 0.95), deleted.author)


def seed_connected(cmd, seeded, users, anchor):
    """Build out the overlay, connect the boards and complete the activity vocabulary.

    Idempotent the way the rest of the demo seed is: a board that already
    existed is skipped by the caller, and nothing here touches a board that was
    not created in this run (``--wipe`` recreates them all). The flagship
    boards are all or nothing; any other pair is linked when both its boards
    are new.
    """
    acts = _Activities()
    flagship = all(name in seeded for name in FLAGSHIP_BOARDS)
    if flagship:
        board, cards = seeded[OVERLAY]
        new = _build_overlay(cmd, board, cards, users, anchor)
        _seed_entry_requirement_cases(board, new, users, acts)
        # After the cases, so a cleared value and the forced move are both seen.
        cmd._record_unmet_entries(board, list(board.columns.order_by("position")), cards)
    else:
        cmd.stdout.write(cmd.style.WARNING(
            "Skipping the flagship overlay build-out, its connected boards and the activity "
            "vocabulary: some of the boards they build on already existed and were not "
            "recreated. Re-run with --wipe to seed them."
        ))
    pairs = [
        (parent, child) for parent, child in DEFAULT_CHILD_BOARDS.items()
        if parent in seeded and child in seeded and (flagship or parent not in FLAGSHIP_BOARDS)
    ]
    _link_boards(seeded, users, acts, pairs)
    if flagship:
        _seed_vocabulary(seeded, users, acts, anchor)
        _seed_dimension_plans(board, users, acts, anchor)
    acts.flush()
    for parent, child in pairs:
        Board.objects.filter(pk=seeded[parent][0].pk).update(
            default_child_board=seeded[child][0], cards_can_have_children=True,
        )


def keep_overlay_board_first(seeded):
    """Touch the flagship overlay board last (#2456): the board list is ordered by -updated_at.

    The account -> opportunity -> execution story leads, so the overlay is listed
    first. This deliberately reverses #2600, which listed Simple Kanban first.
    Everything that writes to a board while the rest of the seed runs is newer
    than it unless this runs at the very end, which is why it does.
    """
    if OVERLAY in seeded:
        Board.objects.filter(pk=seeded[OVERLAY][0].pk).update(updated_at=timezone.now())
