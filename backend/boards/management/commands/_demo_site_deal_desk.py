"""The Deal Desk board: the paperwork pipeline deals wait for (#3529).

The child board of Sales Pipeline; ``_demo_site_connected.LINKS`` says which
card belongs to which deal. The columns answer one question the deal's own stage
cannot: who is holding the paperwork? Needs changes means it went back to the
rep, and the card's comment says what to change. Discounts, contract terms and
security questionnaires only; what a rep does alone (a pitch deck, a demo) is a
checklist item on the deal. Every card names its customer.

Card tuples have the layout ``_demo_site_data`` documents. **The order of the
cards is load-bearing**, as in ``_demo_site_deal_support``. ``DealDeskTests`` and
``LinkedCardsAgreeTests`` hold these rules. It is the work-intake recipe (#2978), so it
stays small on purpose: one check, and no sub-columns, field sets or entry requirements.
"""

DEAL_DESK_BOARD_NAME = "Deal Desk"

DEAL_DESK = {
    "name": DEAL_DESK_BOARD_NAME,
    "description": "Who is holding the paperwork? Each card is a discount, contract terms or a security questionnaire that one deal waits for. A card in Needs changes is back with the rep, and its comment says what to change.",
    "gallery": {
        "id": "deal_desk",
        "order": 24,
        "title": DEAL_DESK_BOARD_NAME,
        "summary": "Follow discounts, contract terms and security questionnaires from request to approval.",
        "swimlane_theme": "kind of review",
        "highlights": "Four plain columns, a Finance approval check, a comment on every request that was sent back, and a contact per kind of review",
        "recipe": {
            "job": "Procurement and work intake",
            "uses": [
                "Four columns: Submitted, In review, Needs changes and Approved",
                "One check, Finance approval, on In review",
                "A checklist on a request that takes several steps",
                "A swimlane per kind of review, with a lead and a backup",
            ],
            "leaves_out": [
                "Entry requirements, sub-columns and field sets: add them when requests arrive incomplete",
                "A request form: somebody with access to the board adds each card",
            ],
        },
    },
    "columns": [
        ("Submitted", "#6B7280", False),
        ("In review", "#3B82F6", False),
        ("Needs changes", "#F97316", False),
        ("Approved", "#10B981", True),
    ],
    "column_limits": {"In review": (8, None)},
    # Most requests are approved the first time. One that is named here was sent back
    # on the way, and has the comment that says why.
    "rework": {"column": "Needs changes", "cards": ("Agree one contract for all Atlas Retail Group stores",)},
    "swimlanes": [("Pricing", "#22C55E"), ("Contract terms", "#8B5CF6"), ("Security review", "#0EA5E9")],
    "labels": [("Closing soon", "#F59E0B"), ("Non-standard terms", "#EF4444"), ("Renewal", "#3B82F6")],
    "cards": [
        ("Approve a 200-store discount for Atlas Retail Group", "One discount for every store, instead of one per region.",
         3, 0, "high", "admin", (), [("admin", "Approved for all 200 stores.")], 2, None),
        ("Agree one contract for all Atlas Retail Group stores", "One agreement that covers all 200 stores, with a list of stores attached.",
         3, 1, "high", "jordan", ("Non-standard terms",),
         [("jordan", "Sent back: the list of stores is missing. Attach it to the agreement.", 8), ("jordan", "List attached. Approved.")], 4, None),
        ("Approve a volume discount for Brightwave Systems", "300 users in one order. The discount is above what the region can approve.",
         1, 0, "high", "admin", ("Closing soon",), [], 2, 3),
        ("Answer Brightwave Systems' security questionnaire", "Their standard supplier questionnaire, 60 questions.",
         3, 2, "medium", "jordan", (), [], 9, None),
        ("Answer Summit Financial's security questionnaire", "Their bank supervisor asks for it before signature.",
         1, 2, "urgent", "jordan", ("Closing soon",), [("jordan", "Half of the answers are in. Encryption and backups are left.")], 1, 2),
        ("Agree multi-year terms with Summit Financial", "A three-year term.",
         2, 1, "high", "maya", ("Non-standard terms", "Closing soon"), [("jordan", "Sent back: add a cap on the yearly increase, and put the start date in the order form.")], 1, 4),
        ("Settle the flagged contract clause with Avon Insurance", "New wording for the one clause that legal review flagged.",
         1, 1, "high", "admin", ("Non-standard terms", "Closing soon"), [("admin", "New wording sent to their counsel.")], 4, -1),
        ("Answer Avon Insurance's security questionnaire", "Their questionnaire for suppliers that hold claims data.",
         3, 2, "medium", "maya", (), [], 5, None),
        ("Approve a multi-year discount for Jeddah Retail", "A discount on the 200-store renewal in exchange for three years.",
         2, 0, "high", "maya", ("Renewal",), [("admin", "Sent back: the request has no figure for year three. Add it, and show the discount per store.")], 9, -2),
        ("Answer Cirrus Cloud's security questionnaire", "A short questionnaire from their DevOps lead.",
         3, 2, "low", "jordan", (), [], 4, None),
        ("Approve a prepayment discount for Cirrus Cloud", "They pay the year up front and ask for a discount in return.",
         1, 0, "medium", "admin", ("Closing soon",), [], 0, 5),
        ("Answer Coral Coast Health's security questionnaire", "Their hospital group asks where patient data is stored and who can read it.",
         2, 2, "high", "maya", ("Closing soon",), [("jordan", "Sent back: questions 14 to 18 describe the old hosting region. Update them and attach the latest penetration test summary.")], 2, 1),
        ("Approve a 200-user discount for Iberian Software", "The customer wants a bigger discount for their 200 users.",
         2, 0, "high", "maya", (), [("admin", "Sent back: the discount is too high for a one-year term. Lower it, or add a second year.")], 4, 2),
        ("Review Iberian Software's license terms", "Their procurement team marked up our standard license.",
         1, 1, "high", "jordan", ("Non-standard terms",), [], 2, 1),
        ("Approve a competitive discount for Outback Mining", "A competitor's offer is lower than ours.",
         1, 0, "medium", "admin", (), [], 1, 3),
        ("Review the liability cap Outback Mining asked for", "They want a higher cap because the board tracks safety incidents.",
         0, 1, "medium", None, ("Non-standard terms",), [], 1, 9),
        ("Draft Acme Corp's annual license contract", "The contract they sign if they accept the proposal.",
         0, 1, "medium", None, (), [], 2, 18),
        ("Approve a three-year discount for Celtic Insurance", "They want one figure for three years before they ask their board.",
         0, 0, "medium", None, (), [], 1, 8),
        ("Answer Celtic Insurance's security questionnaire", "They send the questionnaire once the discount is agreed.",
         0, 2, "low", None, (), [], 5, 24),
        ("Approve a package discount for Nordic Finance Group", "One discount on the licenses and the compliance package together.",
         0, 0, "medium", None, (), [], 6, 6),
        ("Review Frankfurt Finance's data processing agreement", "They use their own agreement instead of ours.",
         1, 1, "medium", "jordan", ("Non-standard terms",), [], 1, 7),
        ("Review Vanguard Logistics' renewal and expansion terms", "The renewal and the 150-user expansion in one agreement.",
         1, 1, "medium", "jordan", ("Renewal",), [], 1, 5),
        ("Approve a renewal discount for Vanguard Logistics", "They ask to renew at last year's rate.",
         0, 0, "medium", None, ("Renewal",), [], 1, 10),
        ("Agree a data residency clause with Coral Coast Health", "They need a clause that names the region where patient data stays.",
         1, 1, "high", "jordan", ("Non-standard terms", "Closing soon"), [], 4, 3),
    ],
    "card_fields": [("Customer", "text", [], False, "The customer whose deal waits for this."), (
        "Finance approval", "dropdown", ["Not needed", "Waiting", "Approved"], False, "Does finance have to agree, and has it?",
        {"is_dimension": True, "choice_resolutions": {"Not needed": "not_applicable", "Waiting": "open", "Approved": "satisfied"}},
    )],
    "card_field_values": {
        "Approve a 200-store discount for Atlas Retail Group": {"Customer": "Atlas Retail Group", "Finance approval": "Approved"},
        "Agree one contract for all Atlas Retail Group stores": {"Customer": "Atlas Retail Group", "Finance approval": "Not needed"},
        "Approve a volume discount for Brightwave Systems": {"Customer": "Brightwave Systems", "Finance approval": "Waiting"},
        "Answer Brightwave Systems' security questionnaire": {"Customer": "Brightwave Systems", "Finance approval": "Not needed"},
        "Answer Summit Financial's security questionnaire": {"Customer": "Summit Financial", "Finance approval": "Not needed"},
        "Agree multi-year terms with Summit Financial": {"Customer": "Summit Financial"},
        "Settle the flagged contract clause with Avon Insurance": {"Customer": "Avon Insurance", "Finance approval": "Not needed"},
        "Answer Avon Insurance's security questionnaire": {"Customer": "Avon Insurance", "Finance approval": "Not needed"},
        "Approve a multi-year discount for Jeddah Retail": {"Customer": "Jeddah Retail"},
        "Answer Cirrus Cloud's security questionnaire": {"Customer": "Cirrus Cloud", "Finance approval": "Not needed"},
        "Approve a prepayment discount for Cirrus Cloud": {"Customer": "Cirrus Cloud", "Finance approval": "Approved"},
        "Answer Coral Coast Health's security questionnaire": {"Customer": "Coral Coast Health"},
        "Approve a 200-user discount for Iberian Software": {"Customer": "Iberian Software"},
        "Review Iberian Software's license terms": {"Customer": "Iberian Software", "Finance approval": "Not needed"},
        "Approve a competitive discount for Outback Mining": {"Customer": "Outback Mining", "Finance approval": "Waiting"},
        "Review the liability cap Outback Mining asked for": {"Customer": "Outback Mining"},
        "Draft Acme Corp's annual license contract": {"Customer": "Acme Corp"},
        "Approve a three-year discount for Celtic Insurance": {"Customer": "Celtic Insurance"},
        "Answer Celtic Insurance's security questionnaire": {"Customer": "Celtic Insurance"},
        "Approve a package discount for Nordic Finance Group": {"Customer": "Nordic Finance Group"},
        "Review Frankfurt Finance's data processing agreement": {"Customer": "Frankfurt Finance", "Finance approval": "Not needed"},
        "Review Vanguard Logistics' renewal and expansion terms": {"Customer": "Vanguard Logistics", "Finance approval": "Not needed"},
        "Approve a renewal discount for Vanguard Logistics": {"Customer": "Vanguard Logistics"},
        "Agree a data residency clause with Coral Coast Health": {"Customer": "Coral Coast Health", "Finance approval": "Not needed"},
    },
    "swimlane_fields": [
        ("Lead", "text", [], True, False, "Who reviews these requests."),
        ("Backup", "text", [], True, False, "Who to ask when the lead is away."),
    ],
    "swimlane_field_values": {
        "Pricing": {"Lead": "Grace Oduya", "Backup": "Peter Novak"},
        "Contract terms": {"Lead": "Peter Novak", "Backup": "Grace Oduya"},
        "Security review": {"Lead": "Theo Lindgren", "Backup": "Nina Kowalski"},
    },
    "checklists": {
        "Answer Summit Financial's security questionnaire": [
            ("Access control answers", True), ("Incident response answers", True), ("Encryption answers", False), ("Backup answers", False),
        ],
        "Answer Coral Coast Health's security questionnaire": [
            ("First draft of every answer", True), ("Correct the hosting answers", False), ("Attach the penetration test summary", False),
        ],
        "Review Iberian Software's license terms": [("Read their changes", True), ("Agree the wording with counsel", False)],
    },
    "relations": [],
    "external_refs": {},
    "blocks": [
        ("Settle the flagged contract clause with Avon Insurance", "admin", "Waiting for the customer's counsel to answer.", None, "external", None, 2),
    ],
    "structure": {
        "wip": {}, "sub_columns": {}, "placement": {}, "tracks": {"In review": ["Finance approval"]}, "field_sets": [], "entry_requirements": {},
        "health": ("at_risk", "In review is one over its limit, four requests are back with the rep for changes, and one waits on a customer's counsel."),
    },
}
