"""Static content for the hosted demo site boards (#1034, #1363, #1389, #1412).

Used only by ``seed_demo_data --demo-site``. Lives beside the command (the
leading underscore keeps Django from registering it as a command of its own)
so the ~100 hand-written cards do not bloat the generator module.

Eight showcase boards, each a different workflow with a different swimlane
entity (#1389, #1412, #1406): Software Team (service area), Property
Management (property), Construction (project), Sales Territory (account),
Sales Territory (Overlay) (account — a second, richer account-coverage shape,
deliberately overlapping Sales Territory per #1412), Content Moderation
(content queue), Logistics Exceptions (shipment) and Rollout Waves (rollout
wave). Simple Kanban, Customer Implementation, Platform Program, the boards of
``_demo_site_gallery.GALLERY_BOARDS``, Deal Support
(``_demo_site_deal_support``) and Deal Desk (``_demo_site_deal_desk``) are
seeded too but are not showcase boards. The
point of the roster is that a visitor recognizes one domain within a click and
sees the swimlane as a real entity with its own fields, not as a Trello-style
grouping.

**The demo site and the import dialog list the same boards** (#3507): every
entry of ``BOARDS`` carries a ``gallery`` dict, ``export_sample_boards`` writes
one sample per entry, and the sample's title is the board's name. The demo site
seeds nothing else.

Seven of the showcase boards are written out below, as are Simple Kanban,
Customer Implementation and Platform Program; the other specs live in
``_demo_site_gallery``, ``_demo_site_deal_support`` and ``_demo_site_deal_desk``. The
place of every entry in ``BOARDS`` is load-bearing (it is the board's URL); see
the comment on the overlay entry.

Everything here is deterministic — no ``random`` — so the hourly reset
produces the same boards every time, and it never touches the ``random``
stream the default seed depends on (the committed ``sample-boards`` snapshot
must stay byte-identical).

Card tuple layout:
    (title, description, column_index, swimlane_index, priority, assignee,
     label_names, comments, last_moved_days_ago, due_offset_days)
where ``assignee`` is a key of DEMO_SITE_USERS or None, and ``comments`` is a
list of (author_key, body) or (author_key, body, days_ago). A body may contain the literal ``{visitor}``,
replaced with the published visitor's username at seed time (it is an
@mention that backs a seeded "mentioned you" notification).

Temporal realism (#1363). ``last_moved_days_ago`` is how many days before
today's midnight (UTC) the card's most recent movement happened; it alone
decides the staleness tint (boards use a 7-day threshold with the default
50% warning, so 0-2 reads fresh, 4-6 aging and 8+ stale; 3 and 7 are avoided
because the hourly reset lands anywhere in the day and they would straddle a
boundary). ``due_offset_days`` is the due date relative to today, or None for
no due date. Both are written out per card instead of derived from the card's
index: a formula is what made 18 of 20 cards stale before #1363. Stale and
overdue are reserved for in-flight work; Done-column cards have no due date
and moved in the last two days.

Each board dict also carries the showcase extras (#1363), all keyed by card
title (titles are unique per board) or swimlane name:
    card_fields          [(name, field_type, choices, show_on_card, help_text[, display])]
    card_field_values    {card_title: {field_name: value}}
    swimlane_fields      [(name, field_type, choices, show_on_row, is_admin_only, help_text[, display])]
    swimlane_field_values {lane_name: {field_name: value}}
    checklists           {card_title: [(text, is_checked), ...]}
    relations            [(from_title, "blocks" | "relates_to", to_title)]
    external_refs        {card_title: (provider, ref, url)}

A board with a column that means "sent back" names it in ``rework`` (#3529):
    rework               {"column": name, "cards": (card_title, ...)}
A card on its way past that column skips it unless ``cards`` names it, and so do
most of the finished cards behind the Analytics tab. Without the key, every card
walks through every column.

A board whose first column holds only unassigned cards sets ``assign_on_pickup``
(#3529): the history dates each card's assignment at its move out of that column.

``display`` is an optional dict of the #1391 display-only definition columns
(``number_prefix``, ``number_suffix``, ``number_decimals``, ``choice_colors``).
A field value is the string the API would store, except that a
``multi_select`` value may be written as a list and a ``date`` value as
``days_from_today(n)``; the seeder runs every value through the same
normalizer the API uses, so a value the API would refuse fails the seed.
"""

from ._demo_site_deal_desk import DEAL_DESK
from ._demo_site_deal_support import DEAL_SUPPORT
from ._demo_site_fill import CHECKS, CONNECTED_VALUES, PLACES, SETTLED, VALUES, CardFacts
from ._demo_site_gallery import GALLERY_BOARDS, INFRA_DEVOPS, PRODUCT_ROADMAP, SALES_OVERLAY
from ._demo_site_structure import STRUCTURE as HAND_WRITTEN_STRUCTURE
from ._demo_site_structure import apply_structure


def days_from_today(days):
    """A date field value ``days`` after the day of the reset.

    Resolved at seed time, like ``due_offset_days``, so a date never drifts
    into the past between resets. A marker tuple rather than a computed date
    keeps this module free of clock reads.
    """
    return ("days_from_today", days)

# key -> (username, first_name, last_name, is_admin). The "visitor" username is
# overridden by settings.DEMO_LOGIN_USERNAME at seed time so the published
# credentials always match the seeded account (#1179: the published account is
# the non-admin visitor, never the site admin).
#
# The visitor is never an assignee, comment author or history mover below — it
# is every visitor at once, so seeded content attributed to it would read as
# someone else's words or work. #1363 narrows that rule by exactly one thing:
# the visitor is the RECIPIENT of the seeded inbox (VISITOR_NOTIFICATIONS) and
# may be @mentioned in a comment someone else wrote, because an empty inbox
# hides a whole feature. Every seeded notification's actor is someone else (or
# nobody, for the system's stale / due-soon alerts), matching the product rule
# that nobody is notified about their own action.
DEMO_SITE_USERS = {
    "admin": ("admin", "Demo", "Admin", True),
    "visitor": ("visitor", "Demo", "Visitor", False),
    "maya": ("maya", "Maya", "Torres", False),
    "jordan": ("jordan", "Jordan", "Lee", False),
}

#: The group tree (#3196): a top-level group and its subgroups, each with the
#: showcase boards it holds. A board not listed here stands alone on purpose
#: (Simple Kanban, every board of ``GALLERY_BOARDS``, Deal Desk), so the demo also
#: shows an ungrouped board. The connected boards sit where their domain
#: is: the program board above Software Team with Engineering, the delivery
#: board and the overlay board's child board, Deal Support, with Revenue.
#: ``labels`` are the group's shared label library.
DEMO_SITE_GROUP_TOP = {
    "name": "Acme Co",
    "description": "The fictional company the demo boards belong to.",
}
DEMO_SITE_SUBGROUPS = (
    {
        "name": "Engineering",
        "description": "Product delivery: the team board, the platform program and the multi-site rollout.",
        "boards": ("Software Team", "Platform Program", "Rollout Waves"),
        "labels": (("Customer-facing", "#EF4444"), ("Internal", "#6366F1")),
    },
    {
        "name": "Operations",
        "description": "Work that keeps the physical business running.",
        "boards": ("Logistics Exceptions", "Property Management", "Construction"),
        "labels": (),
    },
    {
        "name": "Revenue",
        "description": "Territory planning, the help open deals ask for, and the delivery of closed deals.",
        "boards": ("Sales Territory", "Sales Territory (Overlay)", "Deal Support", "Customer Implementation"),
        "labels": (),
    },
    {
        "name": "Trust & Safety",
        "description": "Review queues and policy enforcement.",
        "boards": ("Content Moderation",),
        "labels": (),
    },
)

#: Demo-site boards earlier releases seeded and #1389 and #3507 retired.
#: ``--wipe`` deletes these too, so a database seeded before and reseeded
#: without ``--reset-database`` does not keep them around forever.
RETIRED_BOARD_NAMES = ("Marketing Campaigns", "Hiring Pipeline", "Product Roadmap (Trello import)")

#: The dead-simple first-run board (#2600).
SIMPLE_BOARD_NAME = "Simple Kanban"

#: A delivery board for won deals, a parent of nothing and a child of nothing
#: since #3529, and a program board above Software Team (#2598).
IMPLEMENTATION_BOARD_NAME = "Customer Implementation"
PROGRAM_BOARD_NAME = "Platform Program"

#: The multi-site rollout showcase (#1406); a different name from the
#: Customer Implementation board on purpose, because the seed skips an existing name.
ROLLOUT_BOARD_NAME = "Rollout Waves"

BOARDS = [
    # At id 1, where the default seed's demo board was until #3507: the demo
    # site no longer creates that board, and Sales Territory (Overlay) keeps
    # /boards/6 only with a board in its place.
    PRODUCT_ROADMAP,
    {
        "name": "Software Team",
        "description": "A product engineering board: bugs, features, and tech debt flowing to release. Rollout holds merged work that is being released in stages and is not live everywhere yet.",
        "card_density": "dense",
        "columns": [
            ("Backlog", "#6B7280", False),
            ("In Progress", "#F59E0B", False),
            ("Review", "#8B5CF6", False),
            ("Rollout", "#14B8A6", False),
            ("Done", "#10B981", True),
        ],
        "swimlanes": [("Web app", "#3B82F6"), ("API", "#22C55E"), ("Infrastructure", "#F97316")],
        "labels": [("Bug", "#EF4444"), ("Feature", "#3B82F6"), ("Tech debt", "#F59E0B")],
        "cards": [
            ("Fix login redirect loop on mobile", "Users who open a deep link while signed out land on the dashboard after login instead of the link.", 1, 0, "high", "maya", ("Bug",),
             [("jordan", "Reproduced on iOS Safari. Storing the pre-auth route in sessionStorage.")], 1, 2),
            ("Add keyboard shortcut to create a card", "Press `c` on the board to open the quick-add input in the focused swimlane.", 2, 0, "medium", "jordan", ("Feature",),
             [("maya", "Looks great. Can we show the shortcut in the tooltip too?")], 0, 0),
            ("Dark mode contrast on disabled buttons", "Disabled primary buttons fall below 3:1 contrast in dark mode.", 0, 0, "low", None, ("Bug",), [], 9, None),
            ("Drag handles need larger touch targets", "Touch targets are 24px; aim for 44px per WCAG 2.5.5.", 0, 0, "medium", "maya", ("Tech debt",), [], 5, 10),
            ("Board-level search", "Search card titles and descriptions from the board header.", 1, 0, "high", "admin", ("Feature",),
             [("admin", "Backend endpoint is up; wiring the UI now."), ("jordan", "Remember to debounce the input."),
              ("jordan", "@{visitor} can you try the search box and tell me if the debounce feels right?")], 2, 0),
            ("Empty state copy for a fresh board", "Replace the blank board with a friendly first-card prompt.", 4, 0, "low", "maya", ("Feature",), [], 1, None),
            ("Paginate movement history", "The history endpoint returns everything; add cursor pagination.", 2, 1, "high", "jordan", ("Tech debt",),
             [("admin", "Please keep the response shape backward compatible."), ("jordan", "Parked until the flaky test is fixed; CI is red on this branch.")], 8, -2),
            ("Fix pagination cursors on Safari", "Cursor param is double-encoded when it contains a plus sign.", 4, 1, "medium", "jordan", ("Bug",), [], 2, None),
            ("Rate limit auth endpoints", "Throttle login and password-reset attempts per IP.", 1, 1, "urgent", "admin", ("Feature",), [], 4, -1),
            ("Document the card weight rollup", "Explain how weights roll up per swimlane in the API docs.", 0, 1, "low", None, ("Tech debt",), [], 12, None),
            ("Audit endpoints for IDOR", "Confirm every detail endpoint checks object-level access.", 2, 1, "urgent", "admin", ("Tech debt",),
             [("maya", "Found two candidates in the attachments routes; filed follow-ups.")], 1, 1),
            ("Add health check for the load balancer", "A cheap /healthz that checks the DB connection.", 4, 1, "medium", "jordan", ("Feature",), [], 0, None),
            ("Upgrade PostgreSQL 15 to 16", "Rehearse the switch to a replica and test the restore path.", 0, 2, "medium", None, ("Tech debt",), [], 6, 14),
            ("Automated database backups to S3", "Nightly pg_dump with 14-day retention.", 1, 2, "high", "jordan", ("Feature",),
             [("jordan", "Restore drill scheduled for Friday.")], 2, 5),
            ("Reduce frontend bundle below 200 KB gzipped", "Split the analytics charts into a lazy chunk.", 3, 0, "medium", "jordan", ("Tech debt",), [], 5, 3),
            ("Set up preview environments for merge requests", "One ephemeral stack per MR, torn down on merge.", 0, 2, "low", None, ("Feature",), [], 0, None),
            ("Migrate CI images to kaniko", "Drop Docker-in-Docker from the build jobs.", 4, 2, "medium", "jordan", ("Tech debt",), [], 1, None),
            ("Investigate flaky concurrent-moves test", "Fails roughly one run in twenty; suspect a missing row lock.", 1, 2, "high", "jordan", ("Bug",),
             [("admin", "Bisected to the reorder helper. Adding select_for_update.")], 10, -4),
            ("Structured JSON logging", "Emit one JSON object per log line for the aggregator.", 3, 2, "low", "maya", ("Feature",), [], 2, None),
            ("Write the on-call runbook", "First-response steps for the top five alerts.", 0, 2, "medium", None, ("Tech debt",), [], 1, 7),
        ],
        "card_fields": [
            ("Story points", "number", [], True, "Relative effort, on a Fibonacci scale."),
            ("Target release", "dropdown", ["1.4", "1.5", "Later"], False, "The release this is planned to ship in."),
        ],
        "card_field_values": {
            "Fix login redirect loop on mobile": {"Story points": "3", "Target release": "1.4"},
            "Add keyboard shortcut to create a card": {"Story points": "2", "Target release": "1.4"},
            "Dark mode contrast on disabled buttons": {"Story points": "1", "Target release": "Later"},
            "Drag handles need larger touch targets": {"Story points": "3", "Target release": "1.5"},
            "Board-level search": {"Story points": "8", "Target release": "1.4"},
            "Empty state copy for a fresh board": {"Story points": "1", "Target release": "1.4"},
            "Paginate movement history": {"Story points": "5", "Target release": "1.4"},
            "Fix pagination cursors on Safari": {"Story points": "2", "Target release": "1.4"},
            "Rate limit auth endpoints": {"Story points": "5", "Target release": "1.4"},
            "Audit endpoints for IDOR": {"Story points": "8", "Target release": "1.4"},
            "Add health check for the load balancer": {"Story points": "2"},
            "Upgrade PostgreSQL 15 to 16": {"Story points": "8", "Target release": "1.5"},
            "Automated database backups to S3": {"Story points": "5", "Target release": "1.4"},
            "Reduce frontend bundle below 200 KB gzipped": {"Story points": "5", "Target release": "1.4"},
            "Migrate CI images to kaniko": {"Story points": "3"},
            "Investigate flaky concurrent-moves test": {"Story points": "3", "Target release": "1.4"},
            "Structured JSON logging": {"Story points": "3", "Target release": "1.4"},
            "Write the on-call runbook": {"Story points": "2", "Target release": "1.5"},
        },
        "swimlane_fields": [
            ("Service tier", "dropdown", ["Tier 1", "Tier 2", "Tier 3"], True, False, "How quickly an outage here must be answered."),
            ("Cost center", "text", [], True, True, ""),
        ],
        "swimlane_field_values": {
            "Web app": {"Service tier": "Tier 1", "Cost center": "ENG-110"},
            "API": {"Service tier": "Tier 1", "Cost center": "ENG-120"},
            "Infrastructure": {"Service tier": "Tier 2", "Cost center": "ENG-140"},
        },
        "checklists": {
            "Add keyboard shortcut to create a card": [
                ("Code review approved", True), ("Changelog entry", True),
                ("Docs updated", False), ("QA on Safari and Firefox", False),
            ],
            "Board-level search": [
                ("Search endpoint with pagination", True), ("Debounced search input", True),
                ("Highlight matches in card titles", False), ("Keyboard shortcut to focus search", False),
            ],
            "Paginate movement history": [
                ("Cursor pagination on the history endpoint", True),
                ("Backward-compatible response shape", True), ("Update the API docs", False),
            ],
            "Rate limit auth endpoints": [
                ("Throttle login per IP", True), ("Throttle password reset", False),
                ("Return a Retry-After header", False), ("Alert on sustained 429s", False),
            ],
            "Audit endpoints for IDOR": [
                ("Boards and cards", True), ("Attachments", True), ("Comments", False),
                ("Saved filters", False), ("Webhooks", False),
            ],
            "Automated database backups to S3": [
                ("Nightly pg_dump job", True), ("Upload to S3 with a 14-day lifecycle", True),
                ("Restore drill", False), ("Document restore steps in the runbook", False),
            ],
            "Investigate flaky concurrent-moves test": [
                ("Reproduce locally under load", True), ("Bisect to the offending commit", True),
                ("Add select_for_update to the reorder helper", False), ("Run the suite 100 times", False),
            ],
            "Migrate CI images to kaniko": [
                ("Swap the build jobs to kaniko", True), ("Remove the dind service", True),
                ("Release checklist signed off", True),
            ],
        },
        "relations": [
            ("Automated database backups to S3", "blocks", "Upgrade PostgreSQL 15 to 16"),
            ("Investigate flaky concurrent-moves test", "blocks", "Paginate movement history"),
            ("Fix pagination cursors on Safari", "relates_to", "Paginate movement history"),
            ("Write the on-call runbook", "relates_to", "Add health check for the load balancer"),
        ],
        # Deliberately fictional hosts (example.com subdomains) and demo paths.
        "external_refs": {
            "Add keyboard shortcut to create a card": (
                "gitlab", "demo/visiban-web!212", "https://gitlab.example.com/demo/visiban-web/-/merge_requests/212",
            ),
            "Paginate movement history": (
                "github", "demo-org/visiban-api#87", "https://github.example.com/demo-org/visiban-api/pull/87",
            ),
            "Audit endpoints for IDOR": (
                "gitlab", "demo/visiban-api!341", "https://gitlab.example.com/demo/visiban-api/-/merge_requests/341",
            ),
            "Fix pagination cursors on Safari": (
                "github", "demo-org/visiban-web#58", "https://github.example.com/demo-org/visiban-web/pull/58",
            ),
            "Reduce frontend bundle below 200 KB gzipped": (
                "gitlab", "demo/visiban-web!219", "https://gitlab.example.com/demo/visiban-web/-/merge_requests/219",
            ),
        },
    },
    # ── Swimlane-as-entity boards (#1389) ─────────────────────────────────────
    # Each board below makes the swimlane a real-world entity (a property, a
    # project, an account, a content queue, a shipment) with three pinned row
    # fields everyone can see, plus one admin-only row field so both
    # visibility modes stay on show. Every URL points at an example.com
    # subdomain (RFC 2606): the links are decorative, never an integration.
    {
        "name": "Property Management",
        "description": "Maintenance requests across a small rental portfolio. Which properties have unresolved work?",
        "columns": [
            ("Reported", "#6B7280", False),
            ("Scheduled", "#3B82F6", False),
            ("In Progress", "#F59E0B", False),
            ("Resolved", "#10B981", True),
        ],
        "swimlanes": [
            ("Maple Court Apartments", "#22C55E"),
            ("Harbor View Lofts", "#3B82F6"),
            ("Cedar Ridge Townhomes", "#F97316"),
        ],
        # Labels are board-wide, so they carry the small fixed set (issue
        # type); the unit is a card field instead, or a label per unit would
        # multiply by the number of properties.
        "labels": [
            ("Plumbing", "#3B82F6"), ("Electrical", "#F59E0B"), ("HVAC", "#14B8A6"),
            ("Pest", "#84CC16"), ("Appliance", "#8B5CF6"), ("Turnover", "#EC4899"),
        ],
        "cards": [
            ("Kitchen sink leaking under cabinet", "Resident reports a slow drip and a swollen cabinet floor.", 2, 0, "high", "maya", ("Plumbing",),
             [("jordan", "Plumber found a cracked P-trap; the replacement part arrives tomorrow.")], 1, 1),
            ("No heat in bedroom radiator", "Bedroom radiator stays cold; the rest of the unit is fine.", 1, 0, "urgent", "jordan", ("HVAC",),
             [("maya", "Resident has space heaters for now. @{visitor} can you confirm the HVAC tech's arrival window?")], 0, 0),
            ("Mice reported in basement storage", "Droppings found near the storage cages.", 0, 0, "medium", None, ("Pest",), [], 9, -3),
            ("Turnover: repaint and deep clean", "Move-out was last week; new lease starts on the first.", 2, 0, "medium", "maya", ("Turnover",), [], 5, 4),
            ("Replace hallway light fixtures", "Third-floor hallway fixtures flicker.", 3, 0, "low", "jordan", ("Electrical",), [], 1, None),
            ("Dishwasher not draining", "Standing water after every cycle.", 0, 1, "medium", None, ("Appliance", "Plumbing"), [], 2, 6),
            ("Tripping breaker in unit kitchen", "Kitchen circuit trips when the microwave and kettle run together.", 1, 1, "high", "admin", ("Electrical",),
             [("admin", "Electrician booked for Thursday morning.")], 4, 2),
            ("Rooftop condenser making grinding noise", "Noise started after the last cold snap.", 2, 1, "high", "jordan", ("HVAC",),
             [("jordan", "Fan bearing is going. Waiting on a quote for a replacement motor.")], 10, -2),
            ("Turnover: replace carpet with vinyl plank", "Carpet is past its useful life.", 1, 1, "medium", "maya", ("Turnover",), [], 0, 9),
            ("Refrigerator ice maker leaking", "Water pooling under the refrigerator.", 3, 1, "low", "admin", ("Appliance",), [], 2, None),
            ("Annual smoke detector battery sweep", "Every unit and common area, logged per unit.", 0, 1, "low", None, ("Electrical",), [], 1, 14),
            ("Water heater pilot keeps going out", "Second call this month for the same heater.", 2, 2, "urgent", "admin", ("Plumbing",),
             [("maya", "Ask the vendor about replacing the thermocouple instead of relighting again.")], 1, 0),
            ("Ants along the patio doors", "Trail of ants along the sliding door track.", 1, 2, "low", "maya", ("Pest",), [], 6, 3),
            ("Turnover: unit 11 make-ready", "Paint, clean, rekey, and photos for the listing.", 0, 2, "high", None, ("Turnover",), [], 8, -1),
            ("Garbage disposal jammed", "Resident reports a humming disposal that will not spin.", 3, 2, "low", "jordan", ("Appliance",), [], 0, None),
            ("Bathroom exhaust fan not working", "Fan is silent; mirror fogs for an hour after a shower.", 0, 2, "medium", None, ("Electrical",), [], 2, None),
        ],
        "card_fields": [
            ("Unit", "text", [], True, "Unit number or area at the property."),
            ("Vendor", "text", [], False, "Contractor booked for the work."),
            ("Cost estimate", "number", [], True, "Estimated cost of the repair.",
             {"number_prefix": "$", "number_decimals": 0}),
        ],
        "card_field_values": {
            "Kitchen sink leaking under cabinet": {"Unit": "4B", "Vendor": "Clearflow Plumbing", "Cost estimate": "240"},
            "No heat in bedroom radiator": {"Unit": "2A", "Vendor": "Summit Heating and Air", "Cost estimate": "380"},
            "Mice reported in basement storage": {"Unit": "Basement", "Cost estimate": "150"},
            "Turnover: repaint and deep clean": {"Unit": "1C", "Vendor": "Brightline Painting", "Cost estimate": "1850"},
            "Replace hallway light fixtures": {"Unit": "Common area", "Cost estimate": "320"},
            "Dishwasher not draining": {"Unit": "3D"},
            "Tripping breaker in unit kitchen": {"Unit": "3D", "Vendor": "Voltline Electric", "Cost estimate": "275"},
            "Rooftop condenser making grinding noise": {"Unit": "Roof", "Vendor": "Summit Heating and Air", "Cost estimate": "1200"},
            "Turnover: replace carpet with vinyl plank": {"Unit": "5A", "Vendor": "Floorcraft Interiors", "Cost estimate": "2600"},
            "Refrigerator ice maker leaking": {"Unit": "2C", "Cost estimate": "90"},
            "Annual smoke detector battery sweep": {"Unit": "All units"},
            "Water heater pilot keeps going out": {"Unit": "14", "Vendor": "Clearflow Plumbing", "Cost estimate": "410"},
            "Ants along the patio doors": {"Unit": "9", "Vendor": "Greenleaf Pest Control", "Cost estimate": "125"},
            "Turnover: unit 11 make-ready": {"Unit": "11", "Cost estimate": "1400"},
            "Garbage disposal jammed": {"Unit": "6"},
            "Bathroom exhaust fan not working": {"Unit": "12"},
        },
        "swimlane_fields": [
            ("Property manager", "text", [], True, False, "Who owns resident communication for this property."),
            ("Region", "dropdown", ["North", "Central", "South"], True, False, "",
             {"choice_colors": {"North": "blue", "Central": "violet", "South": "amber"}}),
            ("Unit count", "number", [], True, False, "Rentable units at this property.", {"number_decimals": 0}),
            ("Owner entity", "text", [], False, True, "Visible to board admins only."),
        ],
        "swimlane_field_values": {
            "Maple Court Apartments": {
                "Property manager": "Rosa Delgado", "Region": "North", "Unit count": "24",
                "Owner entity": "Maple Court Holdings LLC",
            },
            "Harbor View Lofts": {
                "Property manager": "Ethan Park", "Region": "Central", "Unit count": "48",
                "Owner entity": "Harbor View Partners LP",
            },
            "Cedar Ridge Townhomes": {
                "Property manager": "Nadia Okafor", "Region": "South", "Unit count": "16",
                "Owner entity": "Cedar Ridge Residential LLC",
            },
        },
        "checklists": {
            "Kitchen sink leaking under cabinet": [
                ("Photograph the damage", True), ("Replace the P-trap", False), ("Check the cabinet floor for mold", False),
            ],
            "No heat in bedroom radiator": [
                ("Drop off space heaters", True), ("Bleed the radiators", True),
                ("HVAC tech diagnosis", False), ("Follow-up call with the resident", False),
            ],
            "Turnover: repaint and deep clean": [
                ("Patch and paint walls", True), ("Deep clean kitchen and bath", False),
                ("Replace smoke detector batteries", False), ("Final walkthrough", False),
            ],
            "Turnover: replace carpet with vinyl plank": [
                ("Measure the unit", True), ("Order flooring", False), ("Schedule the install", False),
            ],
            "Rooftop condenser making grinding noise": [
                ("Vendor diagnosis", True), ("Quote approved", False), ("Replace the fan motor", False),
            ],
            "Replace hallway light fixtures": [
                ("Buy fixtures", True), ("Install", True), ("Test the emergency lighting", True),
            ],
        },
        "relations": [
            ("Tripping breaker in unit kitchen", "blocks", "Dishwasher not draining"),
            ("Mice reported in basement storage", "relates_to", "Ants along the patio doors"),
            ("Annual smoke detector battery sweep", "relates_to", "Replace hallway light fixtures"),
        ],
        "external_refs": {},
    },
    {
        "name": "Construction",
        "description": "Open issues across three active job sites. What is going to delay the project?",
        "columns": [
            ("Not Started", "#6B7280", False),
            ("Waiting", "#8B5CF6", False),
            ("In Progress", "#F59E0B", False),
            ("Complete", "#10B981", True),
        ],
        "swimlanes": [
            ("Riverside Library Renovation", "#3B82F6"),
            ("Oakmont Medical Office", "#22C55E"),
            ("Elm Street Mixed-Use", "#F97316"),
        ],
        "labels": [
            ("Permit", "#3B82F6"), ("Inspection", "#8B5CF6"), ("Change order", "#F59E0B"),
            ("Weather risk", "#14B8A6"), ("Safety", "#EF4444"),
        ],
        "cards": [
            ("Fire marshal final inspection", "Needed before the certificate of occupancy.", 1, 0, "urgent", "admin", ("Inspection",),
             [("admin", "The marshal's office has no slots until next month; we are on the cancellation list.")], 9, -2),
            ("Install reading room light fixtures", "Pendants arrived; lift is booked.", 2, 0, "medium", "jordan", (), [], 1, 4),
            ("Replace ceiling tiles after roof leak", "Stained tiles in the children's section.", 3, 0, "low", "maya", ("Change order",), [], 0, None),
            ("Elevator code compliance upgrade", "Controller swap plus a witnessed load test.", 1, 0, "high", "admin", ("Permit", "Inspection"),
             [("jordan", "The state inspector wants the updated load test report before scheduling.")], 2, 1),
            ("Paint and signage punch list", "Walkthrough items from the architect.", 0, 0, "low", None, (), [], 2, 12),
            ("Structural steel delivery delayed", "The mill pushed the ship date by a week.", 1, 1, "urgent", "jordan", ("Weather risk",),
             [("jordan", "Re-sequencing the crane schedule around the new delivery date.")], 4, 0),
            ("Framing inspection, level 2", "Book once the shear walls are nailed off.", 0, 1, "high", "admin", ("Inspection",), [], 1, 2),
            ("Change order: add exam room sink", "Owner request after the layout review.", 2, 1, "medium", "maya", ("Change order",),
             [("admin", "Owner signed the change order; the plumber is estimating the rough-in.")], 0, 6),
            ("Window submittal review", "Architect has not returned the storefront submittal.", 1, 1, "medium", None, (), [], 10, -4),
            ("Temporary power to level 3", "Panel and temporary lighting for the upper floor.", 3, 1, "low", "jordan", ("Safety",), [], 1, None),
            ("Rain plan for open roof deck", "Tarps and pumps on standby until the roof is dried in.", 2, 1, "high", "maya", ("Weather risk", "Safety"), [], 9, 1),
            ("Permit amendment for revised footings", "Footings were redesigned after the soils report.", 1, 2, "urgent", "admin", ("Permit",),
             [("maya", "The city wants stamped calculations for the revised footing. The engineer is on it.")], 8, -1),
            ("Soil compaction testing", "Testing lab on site for the building pad.", 2, 2, "high", "jordan", ("Inspection",), [], 1, 0),
            ("Dewatering pump rental", "Two pumps for the excavation.", 3, 2, "medium", "maya", (), [], 2, None),
            ("Utility locate before excavation", "Mark-out request for the north property line.", 0, 2, "high", None, ("Safety",), [], 0, 5),
            ("Concrete pour schedule", "Pour sequence for footings and stem walls.", 0, 2, "medium", "jordan", ("Weather risk",), [], 6, 9),
        ],
        "card_fields": [
            ("Subcontractor", "text", [], True, "Trade partner responsible for this work."),
            ("Permit #", "text", [], False, "Municipal permit or ticket number."),
            ("Permit portal", "url", [], True, "Link to the permit record (fictional)."),
        ],
        "card_field_values": {
            "Fire marshal final inspection": {
                "Subcontractor": "Ironclad Fire Protection", "Permit #": "BP-2026-04417",
                "Permit portal": "https://permits.example.com/records/BP-2026-04417",
            },
            "Install reading room light fixtures": {"Subcontractor": "Brightwire Electrical"},
            "Replace ceiling tiles after roof leak": {"Subcontractor": "Northside Interiors"},
            "Elevator code compliance upgrade": {
                "Subcontractor": "Vertex Elevator Co.", "Permit #": "EL-2026-0193",
                "Permit portal": "https://permits.example.com/records/EL-2026-0193",
            },
            "Paint and signage punch list": {"Subcontractor": "Northside Interiors"},
            "Structural steel delivery delayed": {"Subcontractor": "Keystone Steel Erectors"},
            "Framing inspection, level 2": {
                "Subcontractor": "Timberline Framing", "Permit #": "BP-2026-03881",
                "Permit portal": "https://permits.example.com/records/BP-2026-03881",
            },
            "Change order: add exam room sink": {"Subcontractor": "Clearwater Mechanical"},
            "Window submittal review": {"Subcontractor": "Glassline Storefronts"},
            "Rain plan for open roof deck": {"Subcontractor": "Summit Roofing"},
            "Permit amendment for revised footings": {
                "Permit #": "BP-2026-05102",
                "Permit portal": "https://permits.example.com/records/BP-2026-05102",
            },
            "Soil compaction testing": {"Subcontractor": "Groundwork Testing Labs"},
            "Utility locate before excavation": {"Subcontractor": "Groundwork Excavation", "Permit #": "UL-2026-7720"},
            "Concrete pour schedule": {"Subcontractor": "Bedrock Concrete"},
        },
        "swimlane_fields": [
            ("Project manager", "text", [], True, False, "Who runs the job site day to day."),
            ("Region", "dropdown", ["North", "Central", "South"], True, False, "",
             {"choice_colors": {"North": "blue", "Central": "violet", "South": "amber"}}),
            ("Phase", "dropdown", ["Preconstruction", "Foundation", "Framing", "MEP rough-in", "Finishes"], True, False,
             "Where the project is in the build.",
             {"choice_colors": {
                 "Preconstruction": "slate", "Foundation": "amber", "Framing": "blue",
                 "MEP rough-in": "violet", "Finishes": "green",
             }}),
            ("Owner's representative", "text", [], False, True, "Visible to board admins only."),
        ],
        "swimlane_field_values": {
            "Riverside Library Renovation": {
                "Project manager": "Grace Whitfield", "Region": "North", "Phase": "Finishes",
                "Owner's representative": "L. Moreno, county facilities",
            },
            "Oakmont Medical Office": {
                "Project manager": "Daniel Osei", "Region": "Central", "Phase": "Framing",
                "Owner's representative": "P. Sandoval, Oakmont Health Partners",
            },
            "Elm Street Mixed-Use": {
                "Project manager": "Hannah Kowalski", "Region": "South", "Phase": "Foundation",
                "Owner's representative": "R. Iverson, Elm Street Development",
            },
        },
        "checklists": {
            "Fire marshal final inspection": [
                ("Fire alarm acceptance test", True), ("Sprinkler certification uploaded", True),
                ("Exit signage verified", False), ("Marshal walkthrough", False),
            ],
            "Elevator code compliance upgrade": [
                ("Controller replaced", True), ("Load test", True),
                ("Report sent to the inspector", False), ("State inspection", False),
            ],
            "Structural steel delivery delayed": [
                ("Confirm the new ship date", True), ("Re-sequence the crane", False),
                ("Tell the owner about the schedule impact", False),
            ],
            "Change order: add exam room sink": [
                ("Owner signature", True), ("Plumbing estimate", False), ("Update the drawings", False),
            ],
            "Permit amendment for revised footings": [
                ("Stamped calculations from the engineer", False), ("Submit the amendment", False),
                ("Address plan review comments", False),
            ],
            "Temporary power to level 3": [
                ("Panel set", True), ("Inspection", True), ("Energized", True),
            ],
        },
        "relations": [
            ("Permit amendment for revised footings", "blocks", "Concrete pour schedule"),
            ("Soil compaction testing", "blocks", "Concrete pour schedule"),
            ("Structural steel delivery delayed", "blocks", "Framing inspection, level 2"),
            ("Rain plan for open roof deck", "relates_to", "Structural steel delivery delayed"),
        ],
        "external_refs": {},
    },
    {
        "name": "Sales Territory",
        "description": "Account work across one territory, one row per account. Which accounts are not getting attention?",
        "columns": [
            ("Up Next", "#6B7280", False),
            ("In Progress", "#3B82F6", False),
            ("Waiting on Customer", "#F59E0B", False),
            ("Done", "#10B981", True),
        ],
        "swimlanes": [
            ("Brightwater Health", "#14B8A6"),
            ("Kestrel Aerospace", "#6366F1"),
            ("Lumen Retail Group", "#EC4899"),
            ("Pinecrest Manufacturing", "#F97316"),
        ],
        "labels": [("New logo", "#22C55E"), ("Expansion", "#3B82F6"), ("Renewal", "#8B5CF6"), ("At risk", "#EF4444")],
        # Pinecrest is the deliberately neglected account: its row carries the
        # board's stale work, so the aging tint answers the board's question.
        "cards": [
            ("Radiology department pilot", "Pilot with the imaging team ahead of a wider rollout.", 1, 0, "high", "maya", ("New logo",),
             [("jordan", "Security questionnaire sent; 14 questions left on data residency.")], 1, 2),
            ("Pilot success criteria sign-off", "Agree on what a successful pilot looks like.", 2, 0, "medium", "jordan", (),
             [("maya", "Waiting on their clinical operations lead to sign off.")], 4, 3),
            ("Executive business review deck", "Outcomes from the first quarter, for their CIO.", 0, 0, "medium", None, (), [], 2, 8),
            ("Mutual close plan", "Shared timeline agreed with the champion.", 3, 0, "low", "maya", ("New logo",), [], 1, None),
            ("Engineering org expansion", "Three more engineering teams want in.", 1, 1, "urgent", "admin", ("Expansion",),
             [("admin", "Our champion is building the business case for the three new teams.")], 0, 0),
            ("Procurement redlines on the MSA", "Their legal team returned the master agreement.", 2, 1, "high", "admin", (),
             [("jordan", "Legal returned redlines on the liability clause."),
              ("maya", "Our counsel is reviewing; expect a turn by Friday.")], 2, 1),
            ("Technical deep-dive with the avionics team", "Architecture review with their platform leads.", 0, 1, "medium", "jordan", (), [], 1, 6),
            ("Kestrel onboarding kickoff", "Kickoff for the first expansion team.", 3, 1, "low", "jordan", ("Expansion",), [], 0, None),
            ("Renewal: store operations workspace", "Annual renewal for the store operations team.", 1, 2, "high", "maya", ("Renewal",), [], 5, 10),
            ("Usage review ahead of renewal", "Adoption by region, to frame the renewal conversation.", 0, 2, "medium", None, ("Renewal",), [], 2, 5),
            ("Reference call for a prospect", "Their operations director agreed to a reference call.", 3, 2, "low", "maya", (), [], 2, None),
            ("EMEA data processing addendum", "Their privacy office needs the addendum countersigned.", 2, 2, "high", "admin", (),
             [("admin", "Sent the addendum to their privacy office.")], 6, 1),
            ("Follow up after the plant tour", "Send notes and next steps from the site visit.", 0, 3, "high", None, ("At risk",), [], 12, -5),
            ("Proposal for the APAC plants", "Rollout proposal for four plants in the region.", 1, 3, "high", "jordan", ("Expansion", "At risk"),
             [("jordan", "Our champion went quiet after the plant tour.")], 9, -2),
            ("Quarterly check-in with the operations lead", "Standing check-in, missed last quarter.", 2, 3, "medium", None, ("At risk",), [], 8, None),
            ("Find a new champion at Pinecrest", "Our champion moved roles; map the new org.", 0, 3, "urgent", "maya", ("At risk",), [], 1, 1),
        ],
        "card_fields": [
            ("Deal value", "number", [], True, "Expected contract value of the opportunity.",
             {"number_prefix": "$", "number_decimals": 0}),
            ("CRM record", "url", [], True, "Link to the opportunity in the CRM (fictional)."),
            ("Stage", "dropdown", ["Discovery", "Evaluation", "Proposal", "Negotiation", "Closed won"], False,
             "Where the opportunity stands.",
             {"choice_colors": {
                 "Discovery": "slate", "Evaluation": "blue", "Proposal": "violet",
                 "Negotiation": "amber", "Closed won": "green",
             }}),
        ],
        "card_field_values": {
            "Radiology department pilot": {
                "Deal value": "84000", "CRM record": "https://crm.example.com/opportunities/OPP-1001", "Stage": "Evaluation",
            },
            "Pilot success criteria sign-off": {
                "CRM record": "https://crm.example.com/opportunities/OPP-1001", "Stage": "Evaluation",
            },
            "Mutual close plan": {"Deal value": "84000", "Stage": "Negotiation"},
            "Engineering org expansion": {
                "Deal value": "215000", "CRM record": "https://crm.example.com/opportunities/OPP-1002", "Stage": "Proposal",
            },
            "Procurement redlines on the MSA": {
                "Deal value": "215000", "CRM record": "https://crm.example.com/opportunities/OPP-1002", "Stage": "Negotiation",
            },
            "Kestrel onboarding kickoff": {
                "Deal value": "60000", "CRM record": "https://crm.example.com/opportunities/OPP-0987", "Stage": "Closed won",
            },
            "Renewal: store operations workspace": {
                "Deal value": "96000", "CRM record": "https://crm.example.com/opportunities/OPP-1003", "Stage": "Negotiation",
            },
            "Usage review ahead of renewal": {
                "CRM record": "https://crm.example.com/opportunities/OPP-1003", "Stage": "Discovery",
            },
            "EMEA data processing addendum": {
                "CRM record": "https://crm.example.com/opportunities/OPP-1003", "Stage": "Negotiation",
            },
            "Follow up after the plant tour": {"Stage": "Discovery"},
            "Proposal for the APAC plants": {
                "Deal value": "140000", "CRM record": "https://crm.example.com/opportunities/OPP-1004", "Stage": "Proposal",
            },
            "Find a new champion at Pinecrest": {"Stage": "Discovery"},
        },
        "swimlane_fields": [
            ("AE", "text", [], True, False, "Account executive who owns the relationship."),
            ("SA", "text", [], True, False, "Solutions architect on the account."),
            ("Region", "dropdown", ["AMER East", "AMER West", "EMEA", "APAC"], True, False, "",
             {"choice_colors": {"AMER East": "blue", "AMER West": "teal", "EMEA": "violet", "APAC": "amber"}}),
            ("Executive sponsor", "text", [], False, True, "Visible to board admins only."),
        ],
        # Fictional names, distinct per account.
        "swimlane_field_values": {
            "Brightwater Health": {
                "AE": "Olivia Grant", "SA": "Ravi Menon", "Region": "AMER East",
                "Executive sponsor": "K. Alvarez, CIO",
            },
            "Kestrel Aerospace": {
                "AE": "Tom Becker", "SA": "Leila Haddad", "Region": "AMER West",
                "Executive sponsor": "S. Novak, VP Engineering",
            },
            "Lumen Retail Group": {
                "AE": "Sophie Laurent", "SA": "Kenji Watanabe", "Region": "EMEA",
                "Executive sponsor": "M. Dubois, COO",
            },
            "Pinecrest Manufacturing": {
                "AE": "Daniel Cho", "SA": "Amara Nwosu", "Region": "APAC",
                "Executive sponsor": "J. Tan, Head of Operations",
            },
        },
        "checklists": {
            "Radiology department pilot": [
                ("Security questionnaire", True), ("Pilot environment ready", True),
                ("Success criteria agreed", False), ("Executive readout", False),
            ],
            "Engineering org expansion": [
                ("Business case draft", True), ("Champion review", False), ("Finance approval", False),
            ],
            "Procurement redlines on the MSA": [
                ("Redlines received", True), ("Counsel review", False), ("Final signature", False),
            ],
            "Renewal: store operations workspace": [
                ("Usage summary", True), ("Renewal paperwork sent", False), ("Signed order form", False),
            ],
            "Kestrel onboarding kickoff": [
                ("Kickoff call", True), ("Admin training", True), ("Success plan shared", True),
            ],
        },
        "relations": [
            ("Pilot success criteria sign-off", "blocks", "Radiology department pilot"),
            ("Procurement redlines on the MSA", "blocks", "Engineering org expansion"),
            ("Find a new champion at Pinecrest", "blocks", "Proposal for the APAC plants"),
            ("Usage review ahead of renewal", "relates_to", "Renewal: store operations workspace"),
        ],
        "external_refs": {},
    },
    # ── #1412: a second account-coverage board, deliberately overlapping ──────
    # Sales Territory above: a layered enterprise overlay model (AD, AE, SA,
    # services lead, plus an overlay AE/SA pod per account). It is also the
    # ``sales_overlay`` gallery sample, so its spec lives with the other gallery
    # specs in ``_demo_site_gallery`` and ``export_sample_boards`` writes
    # ``sample_boards/sales_overlay.json`` from it (#1889, #2774).
    #
    # Keep this entry SIXTH, and keep its name. The hosted demo's reset empties
    # the database and restarts its id sequences, so each board's id, and with
    # it its URL (/boards/<id>), is its position in this list: this one is
    # /boards/6. Moving an entry, adding a board ahead of one, or creating any
    # other board row first would move URLs; a new board goes last.
    # OverlayBoardUrlTests pins them all.
    SALES_OVERLAY,
    {
        "name": "Content Moderation",
        "description": "User reports by content queue. What has waited longest for review?",
        "columns": [
            ("New Reports", "#6B7280", False),
            ("In Review", "#3B82F6", False),
            ("Escalated", "#EF4444", False),
            ("Actioned", "#10B981", True),
        ],
        "swimlanes": [("Comments", "#3B82F6"), ("Marketplace listings", "#22C55E"), ("Live streams", "#8B5CF6")],
        "labels": [("Appeal", "#8B5CF6"), ("Repeat account", "#F59E0B"), ("Legal hold", "#EF4444"), ("Coordinated", "#EC4899")],
        "cards": [
            ("Reply thread flooded with link spam", "Dozens of near-identical replies linking off-site.", 0, 0, "medium", None, ("Coordinated",), [], 9, -1),
            ("Harassment reports on a pinned comment", "Several reports against replies to a creator's pinned comment.", 1, 0, "high", "maya", (),
             [("maya", "Pattern matches last week's pile-on. @{visitor} can you check the card history and confirm when this was first reported?")], 1, 0),
            ("Impersonation of a support account", "Account copying the official support handle and avatar.", 2, 0, "urgent", "admin", ("Repeat account",),
             [("admin", "Escalated to the identity team; third report this month.")], 2, 1),
            ("Off-topic posts in a help thread", "Unrelated promotions in a help thread.", 3, 0, "low", "jordan", (), [], 1, None),
            ("Misleading health claim in a comment", "Comment presents an unproven remedy as a cure.", 0, 0, "medium", None, (), [], 5, 2),
            ("Counterfeit sneaker listings", "Same photos reused across listings from new accounts.", 1, 1, "high", "jordan", ("Repeat account",),
             [("jordan", "The seller relisted under a new handle; linking the accounts.")], 4, 1),
            ("Listing photo shows a weapon", "Reported listing in the collectibles category.", 2, 1, "urgent", "admin", ("Legal hold",), [], 8, -2),
            ("Too-good-to-be-true electronics deals", "Listings far below market value that ask buyers to pay off-platform.", 0, 1, "medium", None, ("Coordinated",), [], 2, 4),
            ("Appeal: removed vintage poster listing", "Seller says the artwork is historical, not graphic.", 1, 1, "low", "maya", ("Appeal",), [], 6, 5),
            ("Duplicate listings from one seller", "The same item listed eleven times.", 3, 1, "low", "jordan", (), [], 0, None),
            ("Seller using a brand's logo as avatar", "Avatar suggests an official store.", 0, 1, "medium", None, (), [], 1, 6),
            ("Stream showing a dangerous stunt", "Stream promoted a stunt that viewers could copy.", 2, 2, "urgent", "admin", ("Legal hold",),
             [("maya", "The stream has ended; the recording is preserved for review.")], 1, 0),
            ("Hateful messages in live chat", "Chat overlay repeated a slur during a stream.", 1, 2, "urgent", "jordan", (), [], 10, -3),
            ("Viewer-bot inflation on a channel", "Viewer count jumps with no chat activity.", 0, 2, "medium", None, ("Coordinated",), [], 0, 3),
            ("Appeal: stream ended for background music", "Streamer disputes the automated takedown.", 3, 2, "low", "maya", ("Appeal",), [], 2, None),
            ("Fake giveaway in a stream title", "Title promises a prize for following a link.", 1, 2, "high", "maya", (), [], 2, 2),
        ],
        "card_fields": [
            ("Report reason", "multi_select",
             ["Spam", "Harassment", "Hate speech", "Misinformation", "Impersonation", "Graphic content", "Scam"], True,
             "Every reason reporters selected.",
             {"choice_colors": {
                 "Spam": "slate", "Harassment": "red", "Hate speech": "red", "Misinformation": "amber",
                 "Impersonation": "violet", "Graphic content": "pink", "Scam": "teal",
             }}),
            ("Reporter count", "number", [], True, "Distinct accounts that reported this item.", {"number_decimals": 0}),
        ],
        "card_field_values": {
            "Reply thread flooded with link spam": {"Report reason": ["Spam", "Scam"], "Reporter count": "37"},
            "Harassment reports on a pinned comment": {"Report reason": ["Harassment"], "Reporter count": "12"},
            "Impersonation of a support account": {"Report reason": ["Impersonation", "Scam"], "Reporter count": "8"},
            "Off-topic posts in a help thread": {"Report reason": ["Spam"], "Reporter count": "3"},
            "Misleading health claim in a comment": {"Report reason": ["Misinformation"], "Reporter count": "6"},
            "Counterfeit sneaker listings": {"Report reason": ["Scam"], "Reporter count": "21"},
            "Listing photo shows a weapon": {"Report reason": ["Graphic content"], "Reporter count": "5"},
            "Too-good-to-be-true electronics deals": {"Report reason": ["Spam", "Scam"], "Reporter count": "14"},
            "Appeal: removed vintage poster listing": {"Report reason": ["Graphic content"], "Reporter count": "2"},
            "Duplicate listings from one seller": {"Report reason": ["Spam"], "Reporter count": "4"},
            "Seller using a brand's logo as avatar": {"Report reason": ["Impersonation"], "Reporter count": "3"},
            "Stream showing a dangerous stunt": {"Report reason": ["Graphic content"], "Reporter count": "46"},
            "Hateful messages in live chat": {"Report reason": ["Harassment", "Hate speech"], "Reporter count": "29"},
            "Viewer-bot inflation on a channel": {"Report reason": ["Spam"], "Reporter count": "9"},
            "Appeal: stream ended for background music": {"Reporter count": "1"},
            "Fake giveaway in a stream title": {"Report reason": ["Impersonation", "Scam"], "Reporter count": "18"},
        },
        "swimlane_fields": [
            ("Moderator lead", "text", [], True, False, "Who owns the queue this shift."),
            ("Region", "dropdown", ["Americas", "EMEA", "APAC"], True, False, "",
             {"choice_colors": {"Americas": "blue", "EMEA": "violet", "APAC": "amber"}}),
            ("Policy tier", "dropdown", ["Tier 1: safety", "Tier 2: integrity", "Tier 3: quality"], True, False,
             "How severe the policies enforced in this queue are.",
             {"choice_colors": {"Tier 1: safety": "red", "Tier 2: integrity": "amber", "Tier 3: quality": "blue"}}),
            ("Escalation contact", "text", [], False, True, "Visible to board admins only."),
        ],
        "swimlane_field_values": {
            "Comments": {
                "Moderator lead": "Bianca Ferreira", "Region": "Americas", "Policy tier": "Tier 3: quality",
                "Escalation contact": "Trust and safety on-call, rota A",
            },
            "Marketplace listings": {
                "Moderator lead": "Jonas Lindqvist", "Region": "EMEA", "Policy tier": "Tier 2: integrity",
                "Escalation contact": "Marketplace integrity on-call",
            },
            "Live streams": {
                "Moderator lead": "Mei Lin Zhou", "Region": "APAC", "Policy tier": "Tier 1: safety",
                "Escalation contact": "Trust and safety on-call, rota B",
            },
        },
        "checklists": {
            "Harassment reports on a pinned comment": [
                ("Review the reported replies", True), ("Check for coordinated accounts", False), ("Notify the creator", False),
            ],
            "Impersonation of a support account": [
                ("Verify the official account", True), ("Suspend the impersonator", False), ("Post a support notice", False),
            ],
            "Counterfeit sneaker listings": [
                ("Remove the active listings", True), ("Link related accounts", True), ("Notify the brand's rights contact", False),
            ],
            "Stream showing a dangerous stunt": [
                ("End the stream", True), ("Preserve the recording", True),
                ("Policy decision", False), ("Notify the streamer", False),
            ],
            "Duplicate listings from one seller": [
                ("Merge the duplicates", True), ("Warn the seller", True),
            ],
        },
        "relations": [
            ("Counterfeit sneaker listings", "blocks", "Too-good-to-be-true electronics deals"),
            ("Impersonation of a support account", "relates_to", "Seller using a brand's logo as avatar"),
            ("Hateful messages in live chat", "relates_to", "Harassment reports on a pinned comment"),
            ("Viewer-bot inflation on a channel", "relates_to", "Fake giveaway in a stream title"),
        ],
        "external_refs": {},
    },
    {
        "name": "Logistics Exceptions",
        "description": "Shipments that went off plan, one row per shipment. Which shipments need intervention?",
        "columns": [
            ("New Exception", "#6B7280", False),
            ("Investigating", "#3B82F6", False),
            ("Awaiting Carrier", "#F59E0B", False),
            ("Resolved", "#10B981", True),
        ],
        "swimlanes": [
            ("SHP-24817", "#3B82F6"),
            ("SHP-25102", "#22C55E"),
            ("SHP-25390", "#14B8A6"),
            ("SHP-25544", "#F97316"),
        ],
        "labels": [
            ("Expedite", "#EF4444"), ("Temperature-controlled", "#14B8A6"),
            ("Hazmat", "#F59E0B"), ("Claim filed", "#8B5CF6"),
        ],
        "cards": [
            ("Container held for customs inspection", "Selected for inspection at the port of entry.", 2, 0, "urgent", "admin", (),
             [("admin", "The broker resubmitted the commercial invoice; waiting on the customs release.")], 9, -2),
            ("Missing commercial invoice copy", "Customs needs a signed copy from the shipper.", 1, 0, "high", "maya", (), [], 1, 0),
            ("Vessel rolled to the next sailing", "Carrier rolled the container one week.", 3, 0, "medium", "jordan", (), [], 1, None),
            ("Notify the customer of the revised ETA", "Send the new arrival window and the reason.", 0, 0, "medium", None, ("Expedite",), [], 0, 1),
            ("Pallet damaged at cross-dock", "Forklift damage reported at the transfer point.", 1, 1, "high", "jordan", ("Claim filed",),
             [("jordan", "Photos uploaded to the carrier portal; the claim number is pending."),
              ("maya", "The customer asked for a replacement shipment instead of a credit.")], 2, 2),
            ("Missed pickup at the Dallas warehouse", "Driver did not arrive in the pickup window.", 2, 1, "medium", None, (), [], 5, 1),
            ("Replacement order for the damaged pallet", "Pick, pack and ship a replacement pallet.", 0, 1, "high", "maya", ("Expedite",), [], 1, 4),
            ("Carrier claim paperwork", "Bill of lading and inspection report attached.", 3, 1, "low", "jordan", ("Claim filed",), [], 2, None),
            ("Temperature excursion during transfer", "Logger shows readings above range during the hub transfer.", 1, 2, "urgent", "admin", ("Temperature-controlled",),
             [("admin", "The logger shows 40 minutes above 8 °C. The quality team is reviewing.")], 0, 0),
            ("Quality hold on received vials", "Receiving placed the delivered lot on hold.", 0, 2, "high", None, ("Temperature-controlled",), [], 4, 5),
            ("Dry ice replenishment at the transit hub", "Top up dry ice before the next leg.", 3, 2, "medium", "jordan", ("Temperature-controlled", "Hazmat"), [], 0, None),
            ("Flight offloaded for weight", "Freight bumped to the next departure.", 2, 2, "high", "maya", (), [], 1, 3),
            ("Wrong dock door on the delivery address", "Delivery went to the retail entrance, not receiving.", 1, 3, "medium", None, (), [], 8, -1),
            ("Consignee closed on arrival", "Store receiving was closed for inventory.", 2, 3, "medium", "jordan", (), [], 10, -3),
            ("Driver hours limit reached", "Driver hit the hours limit two stops short.", 0, 3, "low", None, (), [], 6, 2),
            ("Reschedule the delivery appointment", "Book a new appointment with store receiving.", 0, 3, "high", "maya", ("Expedite",), [], 2, 1),
        ],
        "card_fields": [
            ("Exception type", "dropdown",
             ["Delay", "Damage", "Customs hold", "Address issue", "Temperature excursion", "Missed pickup"], True,
             "What went off plan.",
             {"choice_colors": {
                 "Delay": "amber", "Damage": "red", "Customs hold": "violet", "Address issue": "blue",
                 "Temperature excursion": "teal", "Missed pickup": "slate",
             }}),
            ("ETA", "date", [], False, "Current estimated arrival."),
            ("Tracking link", "url", [], True, "Carrier tracking page (fictional)."),
        ],
        # ETAs are days from the day of the reset (see days_from_today), so
        # they never drift into the past between resets.
        "card_field_values": {
            "Container held for customs inspection": {
                "Exception type": "Customs hold", "ETA": days_from_today(6),
                "Tracking link": "https://tracking.example.com/shipments/SHP-24817",
            },
            "Missing commercial invoice copy": {"Exception type": "Customs hold"},
            "Vessel rolled to the next sailing": {
                "Exception type": "Delay", "ETA": days_from_today(6),
                "Tracking link": "https://tracking.example.com/shipments/SHP-24817",
            },
            "Notify the customer of the revised ETA": {"Exception type": "Delay", "ETA": days_from_today(6)},
            "Pallet damaged at cross-dock": {
                "Exception type": "Damage", "Tracking link": "https://tracking.example.com/shipments/SHP-25102",
            },
            "Missed pickup at the Dallas warehouse": {"Exception type": "Missed pickup", "ETA": days_from_today(3)},
            "Replacement order for the damaged pallet": {"Exception type": "Damage"},
            "Carrier claim paperwork": {"Exception type": "Damage"},
            "Temperature excursion during transfer": {
                "Exception type": "Temperature excursion", "ETA": days_from_today(2),
                "Tracking link": "https://tracking.example.com/shipments/SHP-25390",
            },
            "Quality hold on received vials": {"Exception type": "Temperature excursion"},
            "Dry ice replenishment at the transit hub": {"Exception type": "Delay"},
            "Flight offloaded for weight": {
                "Exception type": "Delay", "ETA": days_from_today(2),
                "Tracking link": "https://tracking.example.com/shipments/SHP-25390",
            },
            "Wrong dock door on the delivery address": {"Exception type": "Address issue", "ETA": days_from_today(1)},
            "Consignee closed on arrival": {
                "Exception type": "Address issue", "Tracking link": "https://tracking.example.com/shipments/SHP-25544",
            },
            "Driver hours limit reached": {"Exception type": "Delay", "ETA": days_from_today(1)},
            "Reschedule the delivery appointment": {"Exception type": "Address issue", "ETA": days_from_today(1)},
        },
        "swimlane_fields": [
            ("Carrier", "text", [], True, False, "Carrier currently holding the freight."),
            ("Lane", "text", [], True, False, "Origin to destination."),
            ("Customer", "text", [], True, False, "Who the shipment is for."),
            ("Customer contact", "text", [], False, True, "Visible to board admins only."),
        ],
        "swimlane_field_values": {
            "SHP-24817": {
                "Carrier": "Bluefin Ocean Lines", "Lane": "Rotterdam to Chicago", "Customer": "Harbor Goods Co.",
                "Customer contact": "ops@harborgoods.example.com",
            },
            "SHP-25102": {
                "Carrier": "Cedar Line Freight", "Lane": "Dallas to Denver", "Customer": "Alpine Outfitters",
                "Customer contact": "receiving@alpineoutfitters.example.com",
            },
            "SHP-25390": {
                "Carrier": "Skyward Air Cargo", "Lane": "Singapore to Los Angeles", "Customer": "Meridian Medical Supply",
                "Customer contact": "quality@meridianmedical.example.com",
            },
            "SHP-25544": {
                "Carrier": "Ridgeway Trucking", "Lane": "Atlanta to Charlotte", "Customer": "Fernway Grocers",
                "Customer contact": "dock@fernwaygrocers.example.com",
            },
        },
        "checklists": {
            "Container held for customs inspection": [
                ("Commercial invoice resubmitted", True), ("Broker confirms the filing", True),
                ("Customs release", False), ("Book drayage", False),
            ],
            "Pallet damaged at cross-dock": [
                ("Photos of the damage", True), ("Carrier claim opened", False), ("Customer notified", True),
            ],
            "Temperature excursion during transfer": [
                ("Download the logger data", True), ("Quality review", False), ("Customer disposition", False),
            ],
            "Reschedule the delivery appointment": [
                ("Call the consignee", True), ("Confirm the dock door", False),
            ],
            "Dry ice replenishment at the transit hub": [
                ("Hub confirms dry ice stock", True), ("Repack", True), ("Update the hazmat paperwork", True),
            ],
        },
        "relations": [
            ("Missing commercial invoice copy", "blocks", "Container held for customs inspection"),
            ("Pallet damaged at cross-dock", "relates_to", "Replacement order for the damaged pallet"),
            ("Temperature excursion during transfer", "relates_to", "Quality hold on received vials"),
            ("Wrong dock door on the delivery address", "relates_to", "Reschedule the delivery appointment"),
        ],
        "external_refs": {},
    },
    # At id 9, where the retired Trello import was (#3507), so the boards after
    # it keep their URLs.
    INFRA_DEVOPS,
    # The dead-simple first-run board (#2600): one swimlane, the Simple Kanban
    # template's columns minus Review, ten visible cards (archived analytics
    # history aside) and nothing else on the board. The board list is ordered by -updated_at, and this
    # overlay is listed first, ahead of this board, because keep_overlay_board_first
    # touches it last (#2456: the account -> opportunity -> execution story leads;
    # this reverses #2600, which listed this board first). Empty extras on purpose: no custom
    # fields, checklists, relations or links, because simple is the feature.
    {
        "name": SIMPLE_BOARD_NAME,
        "description": "The simplest possible board: one swimlane, four columns, a handful of cards.",
        "columns": [
            ("Backlog", "#6B7280", False),
            ("To Do", "#3B82F6", False),
            ("Doing", "#F59E0B", False),
            ("Done", "#10B981", True),
        ],
        "swimlanes": [("Team", "#3B82F6")],
        "labels": [("Idea", "#8B5CF6"), ("Task", "#3B82F6"), ("Bug", "#EF4444")],
        "cards": [
            ("Plan the team offsite", "Pick a date and a place everyone can get to.", 0, 0, "low", None, ("Idea",), [], 9, None),
            ("Update the onboarding checklist", "Add the new laptop setup steps.", 0, 0, "low", "maya", ("Task",), [], 1, None),
            ("Collect feedback from last sprint", "Ask each person for one thing to keep and one to change.", 0, 0, "medium", "jordan", ("Idea",), [], 5, 10),
            ("Draft the launch announcement", "A short note for the team channel.", 1, 0, "high", "maya", ("Task",),
             [("jordan", "Happy to review once there is a first draft.")], 1, 2),
            ("Fix the broken link on the help page", "The getting started link goes to a missing page.", 1, 0, "medium", "jordan", ("Bug",), [], 6, None),
            ("Review the new logo options", "Pick a favorite from the three shortlisted.", 2, 0, "medium", "admin", ("Task",),
             [("maya", "I like the second one best."), ("admin", "Agreed, let us go with it.")], 2, 0),
            ("Write the release notes", "Summarize what changed this month.", 2, 0, "high", "maya", ("Task",), [], 5, -1),
            ("Set up the shared calendar", "One calendar for time off and deadlines.", 3, 0, "low", "jordan", ("Task",), [], 1, None),
            ("Book the team lunch", "Table for eight on Friday.", 3, 0, "low", "maya", ("Task",),
             [("jordan", "Booked for noon.")], 2, None),
            ("Choose a project name", "Shortlist agreed, final pick made.", 3, 0, "medium", "admin", ("Idea",), [], 0, None),
        ],
        "card_fields": [],
        "card_field_values": {},
        "swimlane_fields": [],
        "swimlane_field_values": {},
        "checklists": {},
        "relations": [],
        "external_refs": {},
    },

    # Connected boards (#2598, #2599): appended after Simple Kanban so every
    # board above keeps its id (the overlay stays /boards/6, Simple Kanban
    # /boards/10). The parent/child links are written by _demo_site_connected.
    # The delivery board: each customer's implementation work after the deal is
    # won. It hangs off no board since #3529, when Deal Support took its place
    # under Sales Territory (Overlay).
    {
        "name": IMPLEMENTATION_BOARD_NAME,
        "description": "Delivery work for the deals the sales overlay board has won. Which implementations are waiting on the customer?",
        "columns": [
            ("Backlog", "#6B7280", False),
            ("Kickoff", "#3B82F6", False),
            ("Build", "#F59E0B", False),
            ("UAT", "#8B5CF6", False),
            ("Live", "#10B981", True),
        ],
        "swimlanes": [
            ("Harborview Bank", "#3B82F6"), ("Copperline Telecom", "#8B5CF6"),
            ("Orion State Transit Authority", "#22C55E"), ("Evergreen Health System", "#F97316"),
            ("Halcyon Pharma", "#EC4899"), ("Bluefin Insurance", "#14B8A6"),
        ],
        "labels": [("Integration", "#3B82F6"), ("Training", "#8B5CF6"), ("Data migration", "#F59E0B"), ("Go-live", "#10B981")],
        "cards": [
            ("Migrate branch reporting data", "Move the branch reports onto the new analytics workspace.", 2, 0, "high", "maya", ("Data migration",),
             [("jordan", "Two of the five source systems are loaded.")], 2, 6),
            ("Train branch analysts", "Two live sessions and a recorded walkthrough.", 1, 0, "medium", "jordan", ("Training",), [], 4, 12),
            ("Connect network telemetry feeds", "Wire the three telemetry sources into the platform.", 3, 1, "high", "jordan", ("Integration",),
             [("maya", "Acceptance testing starts Monday.")], 1, 3),
            ("Cutover plan and rollback", "Agree the cutover window and the rollback steps.", 2, 1, "urgent", "admin", ("Go-live",), [], 5, -2),
            ("Integrate screen reader audit tool", "Hook the audit tool into the release checklist.", 4, 2, "medium", "maya", ("Integration",), [], 1, None),
            ("Accessibility acceptance testing", "Customer walks the key flows with their own reviewers.", 3, 2, "medium", "jordan", ("Go-live",), [], 5, 4),
            ("Build cohort dashboards", "Five dashboards agreed in the workshop.", 2, 3, "high", "maya", ("Integration",),
             [("admin", "Waiting on one data definition from the customer.")], 6, 5),
            ("Load historical encounter data", "Three years of history, loaded and reconciled.", 4, 3, "medium", "jordan", ("Data migration",), [], 0, None),
            ("Clinician training sessions", "Role-based sessions for the care teams.", 1, 3, "medium", "maya", ("Training",), [], 5, 14),
            ("Provision research workspaces", "One workspace per research group.", 4, 4, "low", "admin", ("Go-live",), [], 2, None),
            ("Migrate legacy notebooks", "Convert the old notebooks to the shared format.", 2, 4, "high", "jordan", ("Data migration",),
             [("maya", "Blocked until the customer confirms the data-sharing terms.")], 9, 2),
            ("Plan the security analytics rollout", "Sequence the add-on once the order is signed.", 0, 0, "medium", "maya", ("Integration",), [], 1, 28),
            ("Billing interface design review", "Review the interface design with the finance team.", 0, 1, "medium", "jordan", ("Integration",), [], 2, 24),
            ("Security control mapping workshop", "Map the customer's controls to the review checklist.", 0, 3, "medium", None, ("Integration",), [], 4, 21),
            ("Claims data validation", "Validate a sample extract before the renewal term begins.", 0, 5, "low", "maya", ("Data migration",), [], 5, 35),
            ("Reporting template build", "Build the compliance report templates agreed in the order.", 1, 4, "medium", "jordan", ("Integration",), [], 1, 9),
            ("Standard onboarding checklist", "The checklist every implementation starts from.", 0, 0, "low", "admin", ("Training",), [], 6, None),
            ("Quarterly health check", "A standing review of usage and open requests.", 4, 0, "low", "maya", ("Go-live",), [], 1, None),
            ("Sandbox environment request", "A customer asked for a second sandbox.", 0, 1, "medium", None, ("Integration",), [], 4, 8),
            ("Success plan for new owners", "Hand over to the customer's new platform owners.", 1, 5, "medium", "jordan", ("Training",), [], 5, 15),
            # The third UAT card, so each UAT stage holds one (#2599).
            ("Claims portal acceptance run", "Customer testers walk the claims flows end to end.", 3, 5, "medium", "maya", ("Go-live",),
             [("jordan", "Two defects logged, both cosmetic.")], 2, 6),
        ],
        "card_fields": [],
        "card_field_values": {},
        "swimlane_fields": [],
        "swimlane_field_values": {},
        "checklists": {
            "Cutover plan and rollback": [("Agree the cutover window", True), ("Write the rollback steps", False), ("Dry run in staging", False)],
            "Build cohort dashboards": [("Confirm the data definitions", False), ("Build the first three dashboards", True)],
        },
        "relations": [],
        "external_refs": {},
    },
    # A program board above the Software Team board: initiatives here, the
    # team's cards as their children. cards_can_have_children makes it the
    # parent tier (Children mode); Software Team stays the child tier.
    {
        "name": PROGRAM_BOARD_NAME,
        "description": "Platform initiatives and the team work behind them. Which initiatives are waiting on work that has not started?",
        "cards_can_have_children": True,
        "columns": [
            ("Proposed", "#6B7280", False),
            ("Planned", "#3B82F6", False),
            ("In Delivery", "#F59E0B", False),
            ("Shipped", "#10B981", True),
        ],
        "swimlanes": [("Reliability", "#3B82F6"), ("Performance", "#22C55E"), ("Security", "#F97316"), ("Developer experience", "#8B5CF6")],
        "labels": [("Q4", "#3B82F6"), ("Q1", "#8B5CF6"), ("Committed", "#10B981")],
        "cards": [
            ("Zero-downtime upgrades", "Upgrade the database and the platform without a maintenance window.", 2, 0, "high", "admin", ("Q4", "Committed"),
             [("maya", "The database upgrade is the long pole.")], 2, 20),
            ("Faster board loads", "Cut the time to a usable board for the largest boards.", 2, 1, "high", "maya", ("Q4",), [], 1, 25),
            ("Operational readiness", "Runbooks, logs and preview environments before the next release.", 1, 0, "medium", "jordan", ("Q1",), [], 4, 40),
            ("Secure by default", "Close the open security findings from the last review.", 3, 2, "medium", "admin", ("Q4", "Committed"), [], 1, None),
            ("Keyboard-first navigation", "Every board action reachable without the mouse.", 0, 3, "low", None, ("Q1",), [], 1, None),
            ("Accessible by default", "Meet the accessibility baseline on every screen.", 0, 3, "medium", "maya", ("Q1",), [], 9, None),
            ("Audit log retention", "Keep the audit trail as long as the contract says.", 1, 2, "medium", "admin", ("Q1",), [], 1, 45),
            ("Search that scales", "Search stays fast on the largest boards.", 2, 1, "medium", "jordan", ("Q4",), [], 6, 30),
        ],
        "card_fields": [],
        "card_field_values": {},
        "swimlane_fields": [],
        "swimlane_field_values": {},
        "checklists": {},
        "relations": [],
        "external_refs": {},
    },
    # A multi-site rollout showcase (#1406), appended after the boards above so no
    # earlier board moves (the gallery boards, #2774, are appended after it). Its swimlane entity is the rollout WAVE (a batch of customer sites
    # cut over together), which neither Property Management (property / unit /
    # vendor), Sales Territory (account / deal) nor the Customer Implementation
    # board (one lane per customer) uses. Cards are the readiness work for a wave,
    # so the question the board answers is about timing, not about one account.
    # Every date is relative to the reset day and nothing here reads the clock
    # or ``random``. A distinct name matters: the seed skips a board whose name
    # already exists, so this can never reuse "Customer Implementation".
    {
        "name": ROLLOUT_BOARD_NAME,
        "description": "Cutting a customer's sites over in waves. Which waves are ready to go live, and what is each one waiting on?",
        "columns": [
            ("Scheduled", "#6B7280", False),
            ("Preparing", "#3B82F6", False),
            ("Cutover", "#F59E0B", False),
            ("Stabilizing", "#8B5CF6", False),
            ("Complete", "#10B981", True),
        ],
        "swimlanes": [
            ("Wave 1: Pilot sites", "#3B82F6"), ("Wave 2: Regional offices", "#22C55E"),
            ("Wave 3: Distribution centers", "#F97316"), ("Wave 4: Remote locations", "#8B5CF6"),
        ],
        "labels": [("Customer action", "#F59E0B"), ("Slipping", "#EF4444"), ("Needs sign-off", "#8B5CF6")],
        "cards": [
            ("Pilot hypercare rota", "Name who answers pilot questions in the first two weeks.", 3, 0, "medium", "maya", (),
             [("jordan", "Rota covers both time zones.")], 4, None),
            ("Pilot data reconciliation", "Compare migrated records with the source totals.", 3, 0, "high", "jordan", ("Needs sign-off",), [], 2, 0),
            ("Pilot site go-live", "Cut over the first three sites.", 4, 0, "high", "admin", (), [], 1, None),
            ("Regional user training", "Role-based sessions for each regional office.", 1, 1, "medium", "maya", ("Customer action",),
             [("maya", "Two offices have not confirmed attendees.")], 4, 10),
            ("Regional directory sync", "Sync the regional directory before accounts are created.", 1, 1, "high", "jordan", (), [], 1, 6),
            ("Regional network checks", "Confirm firewall rules from each office.", 2, 1, "medium", None, ("Slipping",),
             [("admin", "One office still needs a firewall change from their carrier.")], 9, -1),
            ("Regional cutover rehearsal", "Dry run of the cutover steps with the regional leads.", 2, 1, "high", "admin", (), [], 2, 3),
            ("Scanner integration", "Connect the warehouse scanners to the platform.", 1, 2, "high", "jordan", ("Slipping",),
             [("jordan", "The scanner vendor has not shipped the driver update.")], 8, 14),
            ("Shift handover training", "Train each shift lead on the new handover flow.", 0, 2, "medium", "maya", ("Customer action",), [], 1, 24),
            ("Inventory data load", "Load opening stock for each distribution center.", 1, 2, "urgent", "admin", ("Needs sign-off",), [], 5, 8),
            ("Freeze window agreement", "Agree the change-freeze dates with each center.", 0, 2, "low", None, ("Customer action",), [], 6, 28),
            ("Remote connectivity survey", "Check bandwidth at each remote location.", 1, 3, "medium", "maya", (), [], 4, 18),
            ("Offline mode pilot", "Try offline mode at the two least connected locations.", 0, 3, "medium", "jordan", (), [], 2, 35),
            ("Remote runbook", "Write the self-service runbook for locations with no on-site help.", 0, 3, "low", None, (), [], 9, 40),
            ("Wave 4 schedule confirmation", "Customer confirms the cutover weekend.", 0, 3, "medium", "admin", ("Customer action",), [], 1, 21),
            ("Regional go-live", "Cut over the regional offices once the rehearsal passes.", 0, 1, "high", "admin", (), [], 2, 12),
        ],
        "card_fields": [
            ("Workstream", "dropdown", ["Data", "Training", "Integrations", "Cutover"], True,
             "The kind of readiness work.",
             {"choice_colors": {"Data": "blue", "Training": "violet", "Integrations": "amber", "Cutover": "teal"}}),
            ("Waiting on", "dropdown", ["Our team", "Customer", "Third party"], True,
             "Who has the next move.",
             {"choice_colors": {"Our team": "blue", "Customer": "amber", "Third party": "slate"}}),
            ("Runbook", "url", [], False, "The step-by-step runbook (fictional)."),
        ],
        "card_field_values": {
            "Pilot hypercare rota": {"Workstream": "Training", "Waiting on": "Our team"},
            "Pilot data reconciliation": {"Workstream": "Data", "Waiting on": "Our team"},
            "Pilot site go-live": {
                "Workstream": "Cutover", "Waiting on": "Our team",
                "Runbook": "https://runbooks.example.com/rollout/pilot-cutover",
            },
            "Regional user training": {"Workstream": "Training", "Waiting on": "Customer"},
            "Regional directory sync": {"Workstream": "Integrations", "Waiting on": "Our team"},
            "Regional network checks": {"Workstream": "Integrations", "Waiting on": "Third party"},
            "Regional cutover rehearsal": {
                "Workstream": "Cutover", "Waiting on": "Our team",
                "Runbook": "https://runbooks.example.com/rollout/regional-cutover",
            },
            "Scanner integration": {"Workstream": "Integrations", "Waiting on": "Third party"},
            "Shift handover training": {"Workstream": "Training", "Waiting on": "Customer"},
            "Inventory data load": {"Workstream": "Data", "Waiting on": "Our team"},
            "Freeze window agreement": {"Workstream": "Cutover", "Waiting on": "Customer"},
            "Remote connectivity survey": {"Workstream": "Integrations", "Waiting on": "Customer"},
            "Offline mode pilot": {"Workstream": "Integrations", "Waiting on": "Our team"},
            "Remote runbook": {"Workstream": "Cutover", "Waiting on": "Our team"},
            "Wave 4 schedule confirmation": {"Workstream": "Cutover", "Waiting on": "Customer"},
            "Regional go-live": {"Workstream": "Cutover", "Waiting on": "Our team"},
        },
        # Three public pinned row fields plus one admin-only, the same shape as
        # the other entity boards (#1389).
        "swimlane_fields": [
            ("Wave lead", "text", [], True, False, "Who runs the cutover for this wave."),
            ("Target go-live", "date", [], True, False, "When the wave is due to cut over."),
            ("Sites in wave", "number", [], True, False, "Customer sites cut over together.", {"number_decimals": 0}),
            ("Sponsor of record", "text", [], False, True, "Visible to board admins only."),
        ],
        "swimlane_field_values": {
            "Wave 1: Pilot sites": {
                "Wave lead": "Priya Raman", "Target go-live": days_from_today(-4), "Sites in wave": "3",
                "Sponsor of record": "Marcus Webb",
            },
            "Wave 2: Regional offices": {
                "Wave lead": "Tomas Ortega", "Target go-live": days_from_today(12), "Sites in wave": "9",
                "Sponsor of record": "Marcus Webb",
            },
            "Wave 3: Distribution centers": {
                "Wave lead": "Hannah Lindqvist", "Target go-live": days_from_today(30), "Sites in wave": "6",
                "Sponsor of record": "Elena Petrova",
            },
            "Wave 4: Remote locations": {
                "Wave lead": "Kofi Mensah", "Target go-live": days_from_today(45), "Sites in wave": "14",
                "Sponsor of record": "Elena Petrova",
            },
        },
        "checklists": {
            "Pilot data reconciliation": [
                ("Customer records", True), ("Open orders", True), ("Historical invoices", False),
            ],
            "Regional user training": [
                ("Book a room at each office", True), ("Confirm attendees", False), ("Send the joining notes", False),
            ],
            "Regional cutover rehearsal": [("Confirm the rehearsal date", True), ("Walk through the steps", False), ("Record timings", False)],
            "Inventory data load": [("Export opening stock", True), ("Validate against the count sheets", False)],
            "Remote connectivity survey": [
                ("Send the survey to each location", True), ("Chase the missing replies", False),
            ],
        },
        # Every blocker is active (its blocking card is not done), and the
        # rehearsal gates the regional go-live it rehearses.
        "relations": [
            ("Regional network checks", "blocks", "Regional cutover rehearsal"),
            ("Scanner integration", "blocks", "Inventory data load"),
            ("Regional cutover rehearsal", "blocks", "Regional go-live"),
            ("Pilot data reconciliation", "relates_to", "Inventory data load"),
        ],
        "external_refs": {},
    },
]

# The rest of the boards ``_demo_site_gallery`` defines (#2774), after every
# board above so no earlier board id, and so no demo URL, moves.
BOARDS.extend(b for b in GALLERY_BOARDS if b["name"] not in {listed["name"] for listed in BOARDS})

# The child boards of the two sales boards (#3529), last for the same reason.
BOARDS.extend((DEAL_SUPPORT, DEAL_DESK))

#: The import dialog's entry for each board defined in this module (#3507);
#: the ``_demo_site_gallery`` specs carry their own. ``id`` is the sample's file
#: name and its public API id: never rename one. The title is the board's name.
_GALLERY = {
    "Software Team": {
        "id": "software_team",
        "order": 13,
        "summary": "See a product team's bugs, features and tech debt move through review and a staged rollout to done.",
        "swimlane_theme": "service area",
        "highlights": "Story points, target release, a QA sign-off check, merge and pull request links",
    },
    "Property Management": {
        "id": "property_management",
        "order": 14,
        "summary": "Track maintenance requests across a rental portfolio, property by property.",
        "swimlane_theme": "property",
        "highlights": "Unit, vendor, cost estimate, a Tenant notified check",
    },
    "Construction": {
        "id": "construction",
        "order": 15,
        "summary": "Follow open issues across active job sites and see what could delay each project.",
        "swimlane_theme": "project",
        "highlights": "Subcontractor, permit number and portal links, an Inspection status check",
    },
    "Sales Territory": {
        "id": "sales_territory",
        "order": 16,
        "summary": "Keep every account in one territory moving, with its next step on the card.",
        "swimlane_theme": "account",
        "highlights": "Deal value, CRM record, stage, a Next step booked check",
    },
    "Content Moderation": {
        "id": "content_moderation",
        "order": 17,
        "summary": "Work user reports from first review to action, by content queue.",
        "swimlane_theme": "content queue",
        "highlights": "Report reason, reporter count, a Legal review check",
    },
    "Logistics Exceptions": {
        "id": "logistics_exceptions",
        "order": 18,
        "summary": "Resolve shipments that went off plan, one row per shipment.",
        "swimlane_theme": "shipment",
        "highlights": "Exception type, ETA, tracking links, a Customer notified check",
    },
    ROLLOUT_BOARD_NAME: {
        "id": "rollout_waves",
        "order": 19,
        "summary": "Cut a customer's sites over in waves and see what each wave is waiting on.",
        "swimlane_theme": "rollout wave",
        "highlights": "Workstream, waiting on, runbook links, a Site readiness check, health per wave",
    },
    IMPLEMENTATION_BOARD_NAME: {
        "id": "customer_implementation",
        "order": 20,
        "summary": "Take won deals from kickoff to go-live, one row per customer.",
        "swimlane_theme": "customer",
        "highlights": "Go-live date, customer sponsor, environment, a Customer sign-off check, entry requirements on UAT and Live",
    },
    PROGRAM_BOARD_NAME: {
        "id": "platform_program",
        "order": 21,
        "summary": "Follow platform initiatives from proposal to shipped.",
        "swimlane_theme": "initiative theme",
        "highlights": "Target quarter, executive sponsor, design doc links, a Funding check",
    },
    SIMPLE_BOARD_NAME: {
        "id": "simple_kanban_one_lane",
        "order": 22,
        "summary": "Start with the simplest board: one swimlane, four columns, a few cards.",
        "swimlane_theme": "team",
        "highlights": "One swimlane, no custom fields, no limits",
    },
}

for _spec in BOARDS:
    if _spec["name"] in _GALLERY:
        _spec["gallery"] = {"title": _spec["name"], **_GALLERY[_spec["name"]]}

# --- 1.3 board structure (#2597) -------------------------------------------
# Applied once ``BOARDS`` is complete, so the roster above (and the URLs its
# order fixes) stay untouched. Two things happen per showcase board:
#   1. ``_FILLER`` extends ``cards`` with deterministic, generated cards so the
#      larger boards read like a busy board (WIP limits and aging only mean
#      something with volume). They follow the same tuple layout and the same
#      age/due rules as the hand-written cards.
#   2. a ``structure`` entry is added: WIP and weight limits, stages split into
#      sub-columns (#1102), dimension fields shown as tracks (#1920), field
#      sets (#2570), column entry requirements (#1923, ``entry_requirements``)
#      and a board health status (#1133). The seeder reads it in
#      ``_add_demo_site_structure``.
# Customer Implementation and Platform Program (#2599) carry structure too but
# no filler: their cards stay hand-written.
# The boards with only hand-written cards are in ``_demo_site_structure`` (#3507).
# ``held`` names (card, field) values left empty on purpose, so a card reads as
# held back by the next column's entry requirements.
# A board time zone is seeded only on the overlay board (America/New_York, in
# ``_demo_site_connected``); the other demo boards use the site default.

_FILLER_AGES = (0, 1, 2, 4, 5, 6, 1, 2, 9, 0, 5, 1, 2, 4)
_FILLER_DUES = (None, 2, None, 5, None, -2, 0, None, 9, None, 1, None, -1, 4)
_FILLER_PRIORITIES = ("medium", "low", "high", "medium", "urgent", "low", "medium")
_FILLER_ASSIGNEES = ("maya", "jordan", "admin", None, "jordan", "maya", None, "admin")


def _filler_cards(spec, count, subjects, places, column_counts, label_names):
    """``count`` deterministic cards: a subject at a place, spread by ``column_cycle``.

    ``column_counts`` is how many generated cards land in each column (by
    column index), interleaved down the list, so it decides which columns run
    over their WIP limit and by how much. A Done card is
    never overdue and moved in the last two days, the same rule the
    hand-written cards follow (``test_every_card_has_an_explicit_age_and_due_offset``).
    """
    done = {i for i, (_n, _c, is_done) in enumerate(spec["columns"]) if is_done}
    taken = {card[0] for card in spec["cards"]}
    lanes = len(spec["swimlanes"])
    assert sum(column_counts) == count, f"{spec['name']}: column counts must sum to {count}"
    # Interleave the columns by each card's fractional position in its column.
    column_cycle = [
        col for _frac, col in sorted(
            ((k + 0.5) / n, col) for col, n in enumerate(column_counts) for k in range(n)
        )
    ]
    out = []
    # Every (subject, place) pair once, diagonals first so neighbors differ.
    pairs = [
        (subjects[s], places[(s + p) % len(places)])
        for p in range(len(places)) for s in range(len(subjects))
    ]
    for subject, place in pairs:
        if len(out) >= count:
            break
        title = f"{subject}: {place}"
        if title in taken:
            continue
        taken.add(title)
        n = len(out)
        col_i = column_cycle[n % len(column_cycle)]
        if col_i in done:
            age, due = n % 3, None
        else:
            age, due = _FILLER_AGES[n % len(_FILLER_AGES)], _FILLER_DUES[n % len(_FILLER_DUES)]
        out.append((
            title, f"{subject} at {place}.", col_i, n % lanes,
            _FILLER_PRIORITIES[n % len(_FILLER_PRIORITIES)], _FILLER_ASSIGNEES[n % len(_FILLER_ASSIGNEES)],
            (label_names[n % len(label_names)],), [], age, due,
        ))
    assert len(out) == count, f"{spec['name']}: only {len(out)} unique filler titles"
    return out


def _detail_filler(spec, generated, details):
    """Give the generated cards ``details`` names their own description, lane, label and, if it names one, assignee."""
    if set(details) - generated:
        raise ValueError(f"{spec['name']}: no generated card is called {sorted(set(details) - generated)}")
    lanes = [lane[0] for lane in spec["swimlanes"]]
    for i, card in enumerate(spec["cards"]):
        if card[0] in details:
            description, lane, label, *assignee = details[card[0]]
            spec["cards"][i] = (
                card[0], description, card[2], lanes.index(lane), card[4], *(assignee or card[5:6]), (label,), *card[7:],
            )


def _resolutions(**by_choice):
    return {"is_dimension": True, "choice_resolutions": dict(by_choice)}


_STRUCTURE = {
    "Software Team": {
        "filler": (
            70,
            ("Fix flaky test", "Add API docs", "Refactor serializer", "Cache board summary", "Handle empty state",
             "Tighten validation", "Improve error copy", "Profile slow query", "Add audit log entry", "Update dependency"),
            ("card detail", "board header", "search", "saved filters", "notifications", "import", "export",
             "webhooks", "attachments", "swimlane settings", "analytics", "keyboard shortcuts"),
            (32, 5, 18, 0, 15),
            ("Bug", "Feature", "Tech debt"),
        ),
        # The four generated cards that are children on Platform Program, in words a reader of
        # that board understands, and in the lane that does the work (#3529).
        "filler_details": {
            "Cache board summary: swimlane settings": ("Keep the row settings in the board summary cache, so a large board loads without reading them again.", "API", "Tech debt"),
            "Profile slow query: board header": ("The query that counts cards for the board header is slow on large boards.", "API", "Bug"),
            "Tighten validation: attachments": ("Refuse a file that is too large or not what its name says, a finding of the last security review.", "API", "Bug"),
            "Add audit log entry: board header": ("Record who renamed a board or changed its settings, a finding of the last security review.", "API", "Feature", "maya"),
        },
        "wip": {"In Progress": (8, 30), "Review": (24, 80)},
        "sub_columns": {"Review": ["Code review", "QA", "Ready to merge"]},
        "dimensions": [(
            "QA sign-off", ["Not needed", "Pending", "Passed"], "Has QA signed off on this change?",
            _resolutions(**{"Not needed": "not_applicable", "Pending": "open", "Passed": "satisfied"}),
        )],
        "tracks": {"Review": ["QA sign-off"]},
        "entry_requirements": {"Review": ("warn", [("Target release", "filled", None)])},
        "field_sets": [
            ("Planning", "Sizing and release target", ["Story points", "Target release"]),
            ("Quality", "Sign-offs before a change ships", ["QA sign-off"]),
        ],
        "lane_health": {
            "API": [(None, "on_track", 14, None), ("on_track", "on_track", 4, "Cursor pagination is in review")],
            "Infrastructure": [(None, "at_risk", 10, "No tested restore of a backup"), ("at_risk", "on_track", 3, "Nightly backups upload and the restore drill is booked")],
        },
        "health": ("at_risk", "Seven open items for release 1.4 are past due, and In Progress is two over its limit."),
    },
    "Property Management": {
        "filler": (
            55,
            ("Replace smoke detector battery", "Repair garbage disposal", "Fix hallway light", "Patch drywall",
             "Service water heater", "Unclog bathroom drain", "Reseal window", "Replace door lock", "Clean dryer vent"),
            ("unit 1A", "unit 2B", "unit 3C", "unit 4D", "unit 5A", "unit 6B", "unit 7C", "lobby", "laundry room",
             "parking garage", "roof", "courtyard"),
            (26, 14, 5, 10),
            ("Plumbing", "Electrical", "HVAC", "Pest", "Appliance", "Turnover"),
        ),
        "wip": {"Scheduled": (18, None), "In Progress": (7, None)},
        "sub_columns": {"In Progress": ["On site", "Awaiting parts", "Final walkthrough"]},
        "dimensions": [(
            "Tenant notified", ["Yes", "No", "Not needed"], "Has the tenant been told when the crew arrives?",
            _resolutions(Yes="satisfied", No="open", **{"Not needed": "not_applicable"}),
        )],
        "tracks": {"Scheduled": ["Tenant notified"]},
        "entry_requirements": {"Scheduled": ("warn", [("Vendor", "filled", None)])},
        "field_sets": [
            ("Work order", "Where the work is and who does it", ["Unit", "Vendor"]),
            ("Cost", "What the repair is expected to cost", ["Cost estimate"]),
            ("Tenant", "Access and notice", ["Tenant notified"]),
        ],
        "health": ("at_risk", "Two properties have repairs waiting on parts, and In Progress is two over its limit."),
    },
    "Construction": {
        "filler": (
            60,
            ("Pour footing", "Frame partition wall", "Install conduit", "Hang drywall", "Pressure test piping",
             "Set rebar", "Mount fixtures", "Seal envelope", "Install ductwork", "Paint and finish"),
            ("level 1", "level 2", "level 3", "stairwell A", "mechanical room", "north elevation", "south elevation",
             "lobby", "roof deck", "loading dock"),
            (30, 11, 7, 12),
            ("Permit", "Inspection", "Change order", "Weather risk", "Safety"),
        ),
        "wip": {"Waiting": (16, None), "In Progress": (10, 40)},
        "sub_columns": {"In Progress": ["Rough-in", "Inspection", "Punch list"]},
        "dimensions": [(
            "Inspection status", ["Not required", "Scheduled", "Passed"], "Where the inspector sign-off stands.",
            _resolutions(**{"Not required": "not_applicable", "Scheduled": "open", "Passed": "satisfied"}),
        )],
        "tracks": {"In Progress": ["Inspection status"]},
        "entry_requirements": {"In Progress": ("warn", [("Permit #", "filled", None)])},
        "field_sets": [
            ("Permitting", "Permit and inspection record", ["Permit #", "Permit portal", "Inspection status"]),
            ("Trade", "Who does the work", ["Subcontractor"]),
        ],
        "health": ("off_track", "Elm Street is behind: the amended permit for its footings is past due."),
    },
    "Sales Territory": {
        "filler": (
            50,
            ("Intro call", "Send case study", "Schedule demo", "Review contract redlines", "Quarterly business review",
             "Prepare proposal", "Follow up on trial", "Map the buying committee", "Renewal outreach"),
            ("security team", "finance lead", "regional office", "new hire onboarding", "pilot group", "VP sponsor",
             "procurement", "support team", "data team"),
            (26, 6, 9, 9),
            ("New logo", "Expansion", "Renewal", "At risk"),
        ),
        "wip": {"In Progress": (9, None), "Waiting on Customer": (14, None)},
        "sub_columns": {"In Progress": ["Outreach", "Meeting held", "Proposal out"]},
        "dimensions": [(
            "Next step booked", ["Yes", "No"], "Is the next meeting on the calendar?",
            _resolutions(Yes="satisfied", No="open"),
        )],
        "tracks": {"Waiting on Customer": ["Next step booked"]},
        "entry_requirements": {"In Progress": ("warn", [("Deal value", "filled", None)])},
        "field_sets": [
            ("Opportunity", "What the deal is worth and where it stands", ["Deal value", "CRM record", "Stage"]),
            ("Follow-up", "Keeping the account warm", ["Next step booked"]),
        ],
        "lane_health": {
            "Brightwater Health": [(None, "at_risk", 20, "No pilot environment yet"), ("at_risk", "on_track", 6, "The pilot environment is ready")],
            "Kestrel Aerospace": [(None, "on_track", 12, None), ("on_track", "on_track", 3, "Three more engineering teams want in")],
            "Pinecrest Manufacturing": [(None, "at_risk", 9, "Decisions are slow"), ("at_risk", "off_track", 2, "Our champion moved to another role")],
        },
        "health": ("at_risk", "Pinecrest has three open items past due, more than any other account."),
    },
    "Content Moderation": {
        "filler": (
            70,
            ("Spam wave", "Harassment report", "Impersonation claim", "Counterfeit listing", "Graphic content flag",
             "Scam link", "Repeat offender review", "Appeal", "Misleading claim", "Coordinated posting"),
            ("reply thread", "product listing", "live chat", "profile bio", "stream title", "review section",
             "group post", "direct message report", "video comment", "seller storefront"),
            (41, 9, 8, 12),
            ("Appeal", "Repeat account", "Legal hold", "Coordinated"),
        ),
        "wip": {"In Review": (12, None), "Escalated": (12, None)},
        "sub_columns": {"In Review": ["Triage", "Policy check", "Decision"]},
        "dimensions": [(
            "Legal review", ["Not needed", "Pending", "Cleared"], "Does legal need to look before an action?",
            _resolutions(**{"Not needed": "not_applicable", "Pending": "open", "Cleared": "satisfied"}),
        )],
        "tracks": {"Escalated": ["Legal review"]},
        # Warn: an automated takedown escalates with no reporter's reason to fill in.
        "entry_requirements": {"Escalated": ("warn", [("Report reason", "filled", None)])},
        "field_sets": [
            ("Report", "What was reported and how often", ["Report reason", "Reporter count"]),
            ("Legal", "Counsel sign-off", ["Legal review"]),
        ],
        "lane_health": {
            "Comments": [(None, "at_risk", 9, "Spam wave outpacing reviewers"), ("at_risk", "on_track", 2, "No report in review has waited a week")],
            "Live streams": [(None, "on_track", 7, None), ("on_track", "at_risk", 1, "Four reports are escalated, two of them past due")],
        },
        "health": ("at_risk", "In Review is two over its limit of 12, and four escalations wait on legal review."),
    },
    "Logistics Exceptions": {
        "filler": (
            50,
            ("Delayed at hub", "Damaged pallet", "Customs documents missing", "Wrong delivery address",
             "Cold chain alert", "Missed pickup", "Refused delivery", "Carrier rerouted", "Short shipment"),
            ("Chicago hub", "port of Savannah", "Denver depot", "Dallas cross-dock", "Reno warehouse",
             "Atlanta hub", "Seattle terminal", "Memphis hub", "Newark port"),
            (27, 6, 8, 9),
            ("Expedite", "Temperature-controlled", "Hazmat", "Claim filed"),
        ),
        "wip": {"Investigating": (8, None), "Awaiting Carrier": (12, None)},
        "sub_columns": {"Investigating": ["Locate shipment", "Contact carrier", "Decide remedy"]},
        "dimensions": [(
            "Customer notified", ["Yes", "No", "Not needed"], "Has the customer been told about the exception?",
            _resolutions(Yes="satisfied", No="open", **{"Not needed": "not_applicable"}),
        )],
        "tracks": {"Investigating": ["Customer notified"], "Awaiting Carrier": ["Customer notified"]},
        "entry_requirements": {"Awaiting Carrier": ("warn", [("Tracking link", "filled", None)])},
        "field_sets": [
            ("Exception", "What went wrong and when it lands", ["Exception type", "ETA"]),
            ("Tracking", "Where to follow it", ["Tracking link"]),
            ("Customer", "Communication with the customer", ["Customer notified"]),
        ],
        "lane_health": {
            "SHP-25102": [(None, "on_track", 8, None), ("on_track", "on_track", 2, "The customer chose a replacement shipment")],
            "SHP-25544": [(None, "at_risk", 6, "The dock door was wrong on the paperwork"), ("at_risk", "off_track", 1, "The delivery is past due: the store was closed on arrival")],
        },
        "health": ("at_risk", "SHP-25390 is temperature-controlled and has four exceptions waiting on the carrier."),
    },
    # Two boards without generated cards (#2599): structure in their own vocabulary.
    IMPLEMENTATION_BOARD_NAME: {
        "fields": [
            ("Go-live date", "date", [], True, "The day the customer goes live."),
            ("Customer sponsor", "dropdown", ["VP Operations", "Director of Data", "Head of IT", "Finance Director"], False,
             "Who signs off on the customer side."),
            ("Environment", "dropdown", ["Sandbox", "Staging", "Production"], False, "Where the work is being done."),
        ],
        "wip": {"Build": (4, 14), "UAT": (3, None)},
        "sub_columns": {"Build": ["Configure", "Integrate", "Verify"], "UAT": ["Customer testing", "Fixes", "Sign-off"]},
        "dimensions": [(
            "Customer sign-off", ["Not needed", "Pending", "Signed"], "Has the customer accepted this piece of work?",
            _resolutions(**{"Not needed": "not_applicable", "Pending": "open", "Signed": "satisfied"}),
        )],
        "tracks": {"UAT": ["Customer sign-off"]},
        "check_values": {"Customer sign-off": {
            "Connect network telemetry feeds": "Pending", "Accessibility acceptance testing": "Pending",
            "Claims portal acceptance run": "Signed",
            # Live: every delivery was accepted; the standing review is not one.
            "Integrate screen reader audit tool": "Signed", "Load historical encounter data": "Signed",
            "Provision research workspaces": "Signed", "Quarterly health check": "Not needed",
        }},
        "field_sets": [
            ("Implementation", "Go-live plan and the customer's sponsor", ["Go-live date", "Customer sponsor", "Environment"]),
            ("Acceptance", "Customer sign-off before go-live", ["Customer sign-off"]),
        ],
        # Nothing enters UAT without a go-live date and an environment (Block);
        # going live with the Implementation set incomplete is recorded (Warn).
        "entry_requirements": {
            "UAT": ("block", [("Go-live date", "filled", None), ("Environment", "filled", None)]),
            "Live": ("warn", [("Implementation", "set_complete", None)]),
        },
        # The cutover window is not agreed yet, so the card is held in Build.
        "held": [("Cutover plan and rollback", "Go-live date")],
        "health": ("at_risk", "Two implementations wait on the customer: data-sharing terms and a cutover window."),
    },
    PROGRAM_BOARD_NAME: {
        "fields": [
            ("Target quarter", "dropdown", ["Q4", "Q1", "Q2"], True, "The quarter the initiative is planned to ship in."),
            ("Executive sponsor", "dropdown", ["VP Engineering", "Head of Platform", "Head of Security"], False,
             "Who owns the initiative's outcome."),
            ("Design doc", "url", [], False, "Where the initiative is written up."),
        ],
        "wip": {"In Delivery": (3, None)},
        "sub_columns": {"In Delivery": ["Design", "Build", "Rollout"]},
        "dimensions": [(
            "Funding", ["Not needed", "Requested", "Approved"], "Has the initiative's budget been approved?",
            _resolutions(**{"Not needed": "not_applicable", "Requested": "open", "Approved": "satisfied"}),
        )],
        "tracks": {"In Delivery": ["Funding"]},
        # Set per initiative rather than cycled, the shipped one included.
        "check_values": {"Funding": {
            "Zero-downtime upgrades": "Requested", "Faster board loads": "Approved", "Search that scales": "Not needed",
            "Secure by default": "Approved",
        }},
        "field_sets": [
            ("Initiative", "Who sponsors it, when it ships and where it is written up",
             ["Target quarter", "Executive sponsor", "Design doc"]),
            ("Funding", "Budget approval", ["Funding"]),
        ],
        "entry_requirements": {"In Delivery": ("warn", [("Initiative", "set_complete", None)])},
        # Its design doc is not written, so it would enter delivery with a warning.
        "held": [("Operational readiness", "Design doc")],
        "health": ("on_track", "Three initiatives are in delivery; Operational readiness still needs its design doc."),
    },
}


def _card_facts(spec):
    """Every card of ``spec`` as ``CardFacts``, in spec order."""
    turn = {}
    facts = []
    for n, card in enumerate(spec["cards"]):
        turn[card[2]] = turn.get(card[2], -1) + 1
        facts.append(CardFacts(
            title=card[0], column=spec["columns"][card[2]][0], lane=spec["swimlanes"][card[3]][0], age=card[8],
            k=turn[card[2]], n=n,
        ))
    return facts


def _place_cards(name, structure, facts):
    """``{column: {title: sub-column index}}``: where ``PLACES`` puts a card, else in turn."""
    placement = {}
    for column, subs in structure["sub_columns"].items():
        named = PLACES[name][column]
        cards = [f for f in facts if f.column == column]
        unknown = set(named) - {f.title for f in cards} - {f.subject for f in facts}
        if unknown:
            raise ValueError(f"{name} / {column}: no card is called {sorted(unknown)}")
        placement[column] = {f.title: named.get(f.title, named.get(f.subject, f.k % len(subs))) for f in cards}
        if set(placement[column].values()) != set(range(len(subs))):
            raise ValueError(f"{name} / {column}: a sub-column holds no card")
    return placement


def _apply_structure():
    by_name = {spec["name"]: spec for spec in BOARDS}
    for name, structure in _STRUCTURE.items():
        spec = by_name[name]
        generated = set()
        if "filler" in structure:
            count, subjects, places, cycle, labels = structure["filler"]
            spec["cards"] = list(spec["cards"]) + _filler_cards(spec, count, subjects, places, cycle, labels)
            generated = {card[0] for card in spec["cards"][-count:]}
            _detail_filler(spec, generated, structure.get("filler_details", {}))
        else:
            # A connected board (#2599): its own fields, valued on every card.
            spec["card_fields"] = list(spec["card_fields"]) + list(structure["fields"])
        for dim_name, choices, help_text, display in structure["dimensions"]:
            spec["card_fields"] = list(spec["card_fields"]) + [(dim_name, "dropdown", choices, False, help_text, display)]
        facts = _card_facts(spec)
        values = spec["card_field_values"]
        by_title = {card[0]: card for card in spec["cards"]}
        for card in facts:
            if card.title in generated:
                values[card.title] = VALUES[name](card)
            elif name in CONNECTED_VALUES:
                values[card.title] = CONNECTED_VALUES[name](card, due=by_title[card.title][9], labels=by_title[card.title][6])
        for title, field_name in structure.get("held", ()):
            del values[title][field_name]
        placement = _place_cards(name, structure, facts)
        # The check's answer is part of the card like any other value, so the
        # seeder has nothing left to choose.
        for dim_name, answers in structure.get("check_values", {}).items():
            for title, value in answers.items():
                values[title][dim_name] = value
        if name in CHECKS:
            for column, checks in structure["tracks"].items():
                for card in (f for f in facts if f.column == column):
                    sub = placement.get(column, {}).get(card.title)
                    for check in checks:
                        values.setdefault(card.title, {})[check] = CHECKS[name](card, sub)
            # A card past every column that shows the check has its answer already.
            order = [c[0] for c in spec["columns"]]
            past = set(order[max(map(order.index, structure["tracks"])) + 1:])
            for card in (f for f in facts if f.column in past):
                for check in {check for checks in structure["tracks"].values() for check in checks}:
                    values.setdefault(card.title, {})[check] = SETTLED[name](card)
        spec["structure"] = {
            k: v for k, v in structure.items() if k not in ("filler", "filler_details", "dimensions", "fields", "held", "check_values")
        }
        spec["structure"].update(
            placement=placement, dimensions=[d[0] for d in structure["dimensions"]],
        )
    for name, structure in HAND_WRITTEN_STRUCTURE.items():
        apply_structure(by_name[name], structure)


_apply_structure()

#: The published visitor's saved filters (#1889): (board_name, filter name,
#: state). ``labels`` are label names, resolved to ids at seed time; the rest
#: is the SPA's FilterState as SavedFilter.state_json stores it.
SAVED_FILTERS = [
    ("Software Team", "Urgent and high", {"priorities": ["urgent", "high"]}),
    ("Software Team", "Overdue", {"dueDate": "overdue"}),
    ("Sales Territory (Overlay)", "Coverage gaps", {"labels": ["Coverage Gap"]}),
    ("Sales Territory (Overlay)", "Exec escalations", {"labels": ["Exec Escalation"]}),
    ("Logistics Exceptions", "Due this week", {"dueDate": "this_week"}),
]

#: The published visitor's seeded inbox (#1363). Deterministic, newest-first
#: ordering comes from timestamps the seeder derives from the board data, so a
#: notification always agrees with what the card itself shows:
#:   mentioned      actor = author of the card's comment containing "@{visitor}",
#:                  at that comment's time
#:   comment_added  actor = author of the card's most recent comment, at its time
#:   card_moved     actor = whoever made the card's last move, at that move's time
#:   assigned       actor = the key given below, who assigned the card to the
#:                  visitor at the time that assignee_change records; the card
#:                  has since passed to its current assignee (or none), so the
#:                  visitor is never its assignee (#1889)
#:   stale/due_soon no actor (system alerts, as notify_stale_cards and
#:                  notify_due_soon create them), at today's midnight
#: The visitor can open these but cannot mark them read: the demo fence (#1179)
#: refuses notifications/mark-read, so the unread ones stay unread until the
#: next reset. Every row is seeded unread: the notification list endpoint and
#: the navbar inbox show unread notifications only, so a row seeded as read
#: would never be seen at all.
#:
#: (board_name, card_title, action_type, assigned_by_key)
VISITOR_NOTIFICATIONS = [
    ("Software Team", "Board-level search", "mentioned", None),
    ("Software Team", "Write the on-call runbook", "assigned", "maya"),
    ("Software Team", "Audit endpoints for IDOR", "card_moved", None),
    ("Software Team", "Investigate flaky concurrent-moves test", "stale", None),
    ("Software Team", "Add keyboard shortcut to create a card", "due_soon", None),
    ("Property Management", "No heat in bedroom radiator", "mentioned", None),
    ("Property Management", "Mice reported in basement storage", "stale", None),
    ("Construction", "Structural steel delivery delayed", "due_soon", None),
    ("Construction", "Change order: add exam room sink", "card_moved", None),
    ("Sales Territory", "Procurement redlines on the MSA", "comment_added", None),
    ("Sales Territory", "Renewal: store operations workspace", "assigned", "admin"),
    ("Sales Territory (Overlay)", "Cross-dock pilot proposal", "comment_added", None),
    ("Sales Territory (Overlay)", "Warehouse automation competitive eval", "stale", None),
    ("Content Moderation", "Harassment reports on a pinned comment", "mentioned", None),
    ("Content Moderation", "Listing photo shows a weapon", "stale", None),
    ("Logistics Exceptions", "Temperature excursion during transfer", "due_soon", None),
    ("Logistics Exceptions", "Pallet damaged at cross-dock", "comment_added", None),
    ("Rollout Waves", "Pilot data reconciliation", "due_soon", None),
]
