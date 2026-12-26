"""The Deal Support board: the help overlay deals ask other people for (#3529).

The child board of Sales Territory (Overlay); ``_demo_site_connected.LINKS``
says which card belongs to which deal. The columns answer one question the
deal's own stage cannot: who has my request? Requested means nobody has picked
it up, so a card there has no assignee; a card in Assigned or In progress always
has one. Waiting on a customer is the blocked flag, never a column. A lane is
the kind of help. Every card names its customer, and its description says who is
asked for what. Work the deal's own owner does is a checklist item on the deal,
not a card here.

Card tuples have the layout ``_demo_site_data`` documents. **The order of the
cards is load-bearing:** a card's place in the list sets how long it stayed in
each column, and a card must not be older than the deal it helps.
``DealSupportTests`` and ``LinkedCardsAgreeTests`` hold these rules.

No sub-columns, checks, field sets or entry requirements, on purpose: the four
columns are the whole workflow.
"""

DEAL_SUPPORT_BOARD_NAME = "Deal Support"

DEAL_SUPPORT = {
    "name": DEAL_SUPPORT_BOARD_NAME,
    "description": "Who has my request? Each card is one thing an overlay deal needs from another person; each row is the kind of help. A card in Requested has nobody on it yet.",
    "gallery": {
        "id": "deal_support",
        "order": 23,
        "title": DEAL_SUPPORT_BOARD_NAME,
        "summary": "See who has picked up each request your open deals made, and which ones nobody has.",
        "swimlane_theme": "kind of help",
        "highlights": "Four plain columns, an owner on every request that was picked up, and a contact per kind of help",
    },
    "columns": [
        ("Requested", "#6B7280", False),
        ("Assigned", "#3B82F6", False),
        ("In progress", "#F59E0B", False),
        ("Done", "#10B981", True),
    ],
    # A Requested card has nobody on it, so its history names somebody only
    # from the move that picked it up (#3529).
    "assign_on_pickup": True,
    "column_limits": {"In progress": (8, None)},
    "swimlanes": [
        ("Solutions engineering", "#3B82F6"), ("Overlay specialists", "#8B5CF6"), ("Legal and deal desk", "#F97316"),
        ("Services", "#22C55E"), ("Executive sponsors", "#EC4899"),
    ],
    "labels": [("Customer is waiting", "#F59E0B"), ("Escalated", "#EF4444")],
    "cards": [
        ("Walk Harborview's architects through the core ledger design", "The overlay SA is asked for a session on the event-streaming design with the bank's architects.",
         3, 1, "high", "jordan", (), [("jordan", "Session done. No blockers on our side.")], 2, None),
        ("Line up a tier-one bank reference for Harborview's deputy CIO", "An executive sponsor is asked to find a bank of the same size that will take a call before Harborview's board meeting.",
         2, 4, "high", "admin", ("Customer is waiting",), [("admin", "Two banks asked. One has agreed to a call.")], 1, 6),
        ("Answer Harborview's core ledger security questionnaire", "A solutions engineer is asked to complete the bank's questionnaire so the security review can finish.",
         2, 0, "high", "jordan", ("Customer is waiting",), [], 2, -2),
        ("Draft Harborview's core ledger contract terms", "Deal desk is asked for a first draft once the bank has signed off on the design.",
         0, 2, "medium", None, (), [], 4, 24),
        ("Assign an overlay AE to Bluefin's claims automation deal", "The overlay manager is asked for an AE to run the commercial side; the overlay SA is carrying the deal alone.",
         0, 1, "urgent", None, ("Escalated",), [("jordan", "Asked the overlay manager again. Every overlay AE is fully booked this month.")], 8, -1),
        ("Prepare Bluefin's claims proof of concept readout", "A solutions engineer is asked to turn the triage results into a readout for the claims team.",
         1, 0, "high", "jordan", ("Customer is waiting",), [], 5, -2),
        ("Approve a three-year ramp for Evergreen's clinical platform", "Deal desk is asked to approve the ramp that Evergreen's procurement team wants.",
         3, 2, "high", "admin", (), [("admin", "Structure approved.")], 4, None),
        ("Scope services for Evergreen's four new hospitals", "The services lead is asked for a plan to bring four more hospitals onto the platform.",
         3, 3, "medium", "maya", (), [("maya", "Scoping done. Dana has the plan.")], 2, None),
        ("Settle final terms with Evergreen's procurement team", "Deal desk is asked to close the last open terms so the contract can be signed.",
         2, 2, "high", "admin", (), [], 1, 4),
        ("Assign an overlay AE and SA to Keystone's warehouse evaluation", "The overlay director is asked for a pod to position us against the rival platform.",
         0, 1, "urgent", None, ("Escalated",), [("maya", "Flagged to the overlay director. Still no owner.")], 9, -4),
        ("Write a competitive brief for Keystone's warehouse evaluation", "A solutions engineer is asked to compare us with the rival platform for the new distribution center.",
         0, 0, "medium", None, (), [], 10, 5),
        ("Demo the dashboards to Evergreen's population health team", "A solutions engineer is asked for a demo on sample data before the team decides.",
         3, 0, "medium", "jordan", (), [], 20, None),
        ("Agree two-region terms with Granite Peak's infrastructure team", "The overlay AE is asked to settle the commercial terms for both substation regions.",
         2, 1, "medium", "admin", (), [], 4, 8),
        ("Get our CRO on a call with Keystone's VP Operations", "Our CRO is asked to call their VP Operations directly; the renewal has no executive sponsor.",
         2, 4, "urgent", "admin", ("Escalated",), [("admin", "Our CRO is ready. Two times offered, no answer from their side yet.")], 4, 2),
        ("Draft Keystone's base platform renewal proposal", "Deal desk is asked for a proposal the CRO can refer to on the call.",
         1, 2, "high", "maya", (), [], 2, 6),
        ("Find an underwriting reference customer for Bluefin", "An executive sponsor is asked for a customer that already automates underwriting and will talk to Bluefin.",
         2, 4, "high", "maya", ("Customer is waiting", "Escalated"), [], 6, 1),
        ("Brief our VP for Bluefin's underwriting alignment call", "Our VP is asked to join the executive call, and needs a one-page brief first.",
         1, 4, "medium", "maya", (), [], 5, 8),
        ("Check our state cooperative listing for Orion's fare platform", "The overlay AE is asked to confirm that Orion can buy through the state cooperative.",
         2, 1, "medium", "admin", (), [], 1, 5),
        ("Run Altair's fab yield architecture workshop", "The overlay SA is asked to run the workshop with the data teams of both fabs.",
         1, 1, "high", "jordan", (), [], 1, 2),
        ("Quote the overlay engagement for Keystone's cross-dock pilot", "Deal desk is asked what the overlay engagement costs; Keystone's champion wants the figure.",
         0, 2, "high", None, ("Customer is waiting",), [("jordan", "Keystone's champion asked again. Nobody has taken this yet.")], 2, 3),
        ("Connect Copperline's third NOC to the proof of value", "A solutions engineer is asked to connect the last NOC once the firewall change lands.",
         3, 0, "high", "maya", (), [("maya", "All three NOCs are reporting.")], 1, None),
        ("Prepare Copperline's NOC readout for their SVP", "A solutions engineer is asked to turn the proof of value results into an executive readout.",
         2, 0, "high", "maya", (), [], 1, 3),
        ("Draft Copperline's NOC consolidation proposal", "Deal desk is asked for a commercial proposal once the SVP has seen the readout.",
         0, 2, "medium", None, (), [], 2, 16),
        ("Draft slides for Orion's public board meeting", "A solutions engineer is asked for a modernization roadmap deck that a public board can follow.",
         0, 0, "medium", None, (), [], 1, 12),
        ("Answer Halcyon's data residency question for the safety data lake", "The overlay SA is asked to explain where the adverse-event data is stored.",
         3, 1, "high", "jordan", (), [("jordan", "Their compliance team accepted the answer.")], 2, None),
        ("Clear Orion's board meeting slides for public release", "Counsel is asked to review the slides, because the meeting materials are public.",
         0, 2, "low", None, (), [], 1, 18),
        ("Book a security specialist for Copperline's 5G core assessment", "The overlay team is asked for a telecom security specialist once the scope is agreed.",
         0, 1, "medium", None, (), [], 2, 20),
        ("Name a delivery lead for Halcyon's compliance reporting", "Services is asked who will lead the rollout, so Halcyon meets them before signing.",
         1, 3, "medium", "admin", (), [], 1, 9),
        ("Turn Granite Peak's data residency redlines", "Counsel is asked to answer the redlines on where the telemetry is stored.",
         2, 2, "high", "jordan", ("Customer is waiting",), [("jordan", "Counsel has the redlines and is turning them now.")], 1, 5),
        ("Compile Harborview's branch analytics usage review", "Services is asked for a year of usage figures to support the renewal.",
         3, 3, "medium", "maya", (), [], 9, None),
        ("Run the load test for Summit Retail's store inventory sync", "A solutions engineer is asked to run the load test now that the holiday freeze is over.",
         1, 0, "high", "jordan", ("Customer is waiting",), [], 4, 9),
        ("Explain the sepsis model's false positives to Evergreen's clinicians", "The overlay SA is asked to take the ICU clinicians through the validation results.",
         2, 1, "high", "jordan", ("Customer is waiting",), [], 1, 4),
    ],
    "card_fields": [("Customer", "text", [], False, "The customer whose deal needs the help.")],
    "card_field_values": {
        "Walk Harborview's architects through the core ledger design": {"Customer": "Harborview Bank"},
        "Line up a tier-one bank reference for Harborview's deputy CIO": {"Customer": "Harborview Bank"},
        "Answer Harborview's core ledger security questionnaire": {"Customer": "Harborview Bank"},
        "Draft Harborview's core ledger contract terms": {"Customer": "Harborview Bank"},
        "Assign an overlay AE to Bluefin's claims automation deal": {"Customer": "Bluefin Insurance"},
        "Prepare Bluefin's claims proof of concept readout": {"Customer": "Bluefin Insurance"},
        "Approve a three-year ramp for Evergreen's clinical platform": {"Customer": "Evergreen Health System"},
        "Scope services for Evergreen's four new hospitals": {"Customer": "Evergreen Health System"},
        "Settle final terms with Evergreen's procurement team": {"Customer": "Evergreen Health System"},
        "Assign an overlay AE and SA to Keystone's warehouse evaluation": {"Customer": "Keystone Logistics"},
        "Write a competitive brief for Keystone's warehouse evaluation": {"Customer": "Keystone Logistics"},
        "Turn Granite Peak's data residency redlines": {"Customer": "Granite Peak Energy"},
        "Agree two-region terms with Granite Peak's infrastructure team": {"Customer": "Granite Peak Energy"},
        "Get our CRO on a call with Keystone's VP Operations": {"Customer": "Keystone Logistics"},
        "Draft Keystone's base platform renewal proposal": {"Customer": "Keystone Logistics"},
        "Find an underwriting reference customer for Bluefin": {"Customer": "Bluefin Insurance"},
        "Brief our VP for Bluefin's underwriting alignment call": {"Customer": "Bluefin Insurance"},
        "Check our state cooperative listing for Orion's fare platform": {"Customer": "Orion State Transit Authority"},
        "Run Altair's fab yield architecture workshop": {"Customer": "Altair Semiconductor"},
        "Connect Copperline's third NOC to the proof of value": {"Customer": "Copperline Telecom"},
        "Prepare Copperline's NOC readout for their SVP": {"Customer": "Copperline Telecom"},
        "Draft Copperline's NOC consolidation proposal": {"Customer": "Copperline Telecom"},
        "Draft slides for Orion's public board meeting": {"Customer": "Orion State Transit Authority"},
        "Answer Halcyon's data residency question for the safety data lake": {"Customer": "Halcyon Pharma"},
        "Clear Orion's board meeting slides for public release": {"Customer": "Orion State Transit Authority"},
        "Book a security specialist for Copperline's 5G core assessment": {"Customer": "Copperline Telecom"},
        "Name a delivery lead for Halcyon's compliance reporting": {"Customer": "Halcyon Pharma"},
        "Demo the dashboards to Evergreen's population health team": {"Customer": "Evergreen Health System"},
        "Compile Harborview's branch analytics usage review": {"Customer": "Harborview Bank"},
        "Run the load test for Summit Retail's store inventory sync": {"Customer": "Summit Retail Holdings"},
        "Explain the sepsis model's false positives to Evergreen's clinicians": {"Customer": "Evergreen Health System"},
        "Quote the overlay engagement for Keystone's cross-dock pilot": {"Customer": "Keystone Logistics"},
    },
    "swimlane_fields": [
        ("Lead", "text", [], True, False, "Who to ask for this kind of help."),
        ("Backup", "text", [], True, False, "Who to ask when the lead is away."),
    ],
    "swimlane_field_values": {
        "Solutions engineering": {"Lead": "Nina Kowalski", "Backup": "Theo Lindgren"},
        "Overlay specialists": {"Lead": "Ravi Menon", "Backup": "Carla Mendes"},
        "Legal and deal desk": {"Lead": "Grace Oduya", "Backup": "Peter Novak"},
        "Services": {"Lead": "Dana Whitfield", "Backup": "Sam Ortega"},
        "Executive sponsors": {"Lead": "Helen Marsh", "Backup": "Victor Osei"},
    },
    "checklists": {
        "Answer Harborview's core ledger security questionnaire": [
            ("Access control answers", True), ("Encryption answers", True), ("Incident response answers", False),
        ],
        "Prepare Copperline's NOC readout for their SVP": [
            ("Collect results from all three NOCs", True), ("Draft the slides", False), ("Rehearse with the account team", False),
        ],
        "Settle final terms with Evergreen's procurement team": [
            ("Three-year ramp approved", True), ("Services plan attached", True), ("Final terms agreed", False),
        ],
    },
    "relations": [],
    "external_refs": {},
    "blocks": [
        ("Agree two-region terms with Granite Peak's infrastructure team", "admin", "Waiting for their team to confirm the figures for the second region.", None, "external", None, 2),
        ("Get our CRO on a call with Keystone's VP Operations", "admin", "Their VP Operations has not agreed to a call.", None, "external", None, 2),
    ],
    "structure": {
        "wip": {}, "sub_columns": {}, "placement": {}, "tracks": {}, "field_sets": [], "entry_requirements": {},
        "health": ("at_risk", "In progress is two over its limit, two requests for an overlay specialist have waited more than a week, and two wait on the customer."),
    },
}
