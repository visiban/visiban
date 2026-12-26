"""Field values, sub-columns and check answers for the generated demo cards (#3507).

``_demo_site_data`` extends six showcase boards with generated cards, titled
"<subject>: <place>". What such a card holds follows from what it is and where
it stands: a report nobody has scheduled has no vendor yet, a drain goes to the
plumber, a finished change shipped in a release. No ``random``: every value is
worked out from the title, the column, the lane and the card's turn.

``VALUES[board](card)`` returns the plain field values of one generated card.
``PLACES[board]`` names the sub-column (as an index) of a card by its title, or
of generated cards by their subject; any other card takes its turn.
``CHECKS[board](card, sub)`` answers the board's check for any card, hand-written
or generated, in a column that shows it, and ``SETTLED[board](card)`` for any card
past it, where nothing is still waiting for an answer.
"""

import dataclasses


def days_from_today(days):
    return ("days_from_today", days)


@dataclasses.dataclass(frozen=True)
class CardFacts:
    title: str
    column: str
    lane: str
    age: int
    #: The card's turn among its column's cards, and among all the board's.
    k: int
    n: int

    @property
    def subject(self):
        return self.title.split(": ", 1)[0]

    @property
    def place(self):
        return self.title.split(": ", 1)[-1]


def _turn(options, k):
    return options[k % len(options)]


def _some(**values):
    """The values that are set: a field the card does not have yet is left out."""
    return {name.replace("__", " "): value for name, value in values.items() if value is not None}


_POINTS = {
    "Fix flaky test": (3, 2, 5), "Add API docs": (2, 1, 2), "Refactor serializer": (5, 3, 8), "Cache board summary": (5, 8, 3),
    "Handle empty state": (2, 1, 3), "Tighten validation": (3, 2, 3), "Improve error copy": (1, 1, 2),
    "Profile slow query": (3, 5, 3), "Add audit log entry": (2, 3, 2), "Update dependency": (1, 2, 1),
}
_RELEASES = {
    "Backlog": ("1.5", "Later", "1.5", "Later", "1.4"), "In Progress": ("1.4", "1.5"), "Review": ("1.4", "1.4", "1.5"), "Done": ("1.4",),
}


def _software(card):
    return {"Story points": str(_turn(_POINTS[card.subject], card.n)), "Target release": _turn(_RELEASES[card.column], card.k)}


#: Subject: (who does it, usual cost).
_REPAIRS = {
    "Replace smoke detector battery": ("Voltline Electric", 40), "Repair garbage disposal": ("Clearflow Plumbing", 180),
    "Fix hallway light": ("Voltline Electric", 120), "Patch drywall": ("Brightline Painting", 320),
    "Service water heater": ("Clearflow Plumbing", 410), "Unclog bathroom drain": ("Clearflow Plumbing", 140),
    "Reseal window": ("Floorcraft Interiors", 260), "Replace door lock": ("Keystone Locksmiths", 150),
    "Clean dryer vent": ("Summit Heating and Air", 95),
}


def _property(card):
    vendor, cost = _REPAIRS[card.subject]
    booked = card.column != "Reported" and not (card.column == "Scheduled" and card.k % 9 == 4)
    return _some(
        Unit=card.place.removeprefix("unit ") if card.place.startswith("unit ") else card.place.capitalize(),
        # Nobody is booked while the report is new, nor always once it has a date.
        Vendor=vendor if booked else None,
        Cost__estimate=str(cost + 15 * (card.n % 4)) if booked or card.n % 2 else None,
    )


#: Subject: (trade, permit prefix).
_TRADES = {
    "Pour footing": ("Bedrock Concrete", "BP"), "Frame partition wall": ("Timberline Framing", "BP"),
    "Install conduit": ("Brightwire Electrical", "EL"), "Hang drywall": ("Northside Interiors", "BP"),
    "Pressure test piping": ("Clearwater Mechanical", "PL"), "Set rebar": ("Keystone Steel Erectors", "BP"),
    "Mount fixtures": ("Brightwire Electrical", "EL"), "Seal envelope": ("Summit Roofing", "BP"),
    "Install ductwork": ("Clearwater Mechanical", "ME"), "Paint and finish": ("Northside Interiors", "BP"),
}


def _construction(card):
    trade, prefix = _TRADES[card.subject]
    # Work that has not started may still be waiting for its permit to be filed.
    permit = None if card.column == "Not Started" and card.k % 3 == 2 else f"{prefix}-2026-{5200 + 7 * card.n:05d}"
    return _some(
        Subcontractor=trade, **{"Permit #": permit},
        Permit__portal=f"https://permits.example.com/records/{permit}" if permit else None,
    )


#: What each account's deals are worth; every generated follow-up is on a deal of its own.
_DEALS = {
    "Brightwater Health": (36000, 52000, 24000), "Kestrel Aerospace": (120000, 48000, 175000),
    "Lumen Retail Group": (28000, 64000, 41000), "Pinecrest Manufacturing": (52000, 98000, 75000),
}
_DEAL_STAGES = {
    "Intro call": "Discovery", "Send case study": "Discovery", "Schedule demo": "Evaluation",
    "Review contract redlines": "Negotiation", "Quarterly business review": "Negotiation", "Prepare proposal": "Proposal",
    "Follow up on trial": "Evaluation", "Map the buying committee": "Discovery", "Renewal outreach": "Negotiation",
}


def _territory(card):
    stage = _DEAL_STAGES[card.subject]
    if card.subject == "Quarterly business review" and card.column == "Done":
        stage = "Closed won"  # Only a finished review has its deal closed.
    return {
        "Deal value": str(_turn(_DEALS[card.lane], card.n // 4)), "Stage": stage,
        "CRM record": f"https://crm.example.com/opportunities/OPP-{1100 + card.n}",
    }


_REASONS = {
    "Spam wave": ["Spam"], "Harassment report": ["Harassment"], "Impersonation claim": ["Impersonation"],
    "Counterfeit listing": ["Scam"], "Graphic content flag": ["Graphic content"], "Scam link": ["Scam", "Spam"],
    "Repeat offender review": ["Harassment", "Hate speech"], "Appeal": ["Misinformation"],
    "Misleading claim": ["Misinformation"], "Coordinated posting": ["Spam", "Misinformation"],
}
_REPORTERS = {"New Reports": (1, 2, 4), "In Review": (6, 5, 3), "Escalated": (18, 9, 5), "Actioned": (3, 4, 3)}


def _moderation(card):
    low, step, turns = _REPORTERS[card.column]
    return {"Report reason": _REASONS[card.subject], "Reporter count": str(low + step * (card.k % turns) + card.n % 3)}


_EXCEPTIONS = {
    "Delayed at hub": "Delay", "Damaged pallet": "Damage", "Customs documents missing": "Customs hold",
    "Wrong delivery address": "Address issue", "Cold chain alert": "Temperature excursion", "Missed pickup": "Missed pickup",
    "Refused delivery": "Address issue", "Carrier rerouted": "Delay", "Short shipment": "Damage",
}
#: Days until each shipment lands; an exception adds up to two more.
_ARRIVALS = {"SHP-24817": 6, "SHP-25102": 3, "SHP-25390": 2, "SHP-25544": 1}


def _logistics(card):
    return {
        "Exception type": _EXCEPTIONS[card.subject], "ETA": days_from_today(_ARRIVALS[card.lane] + card.k % 3),
        "Tracking link": f"https://tracking.example.com/shipments/{card.lane}",
    }


#: Customer: days until it goes live.
_GO_LIVES = {
    "Harborview Bank": 14, "Copperline Telecom": 10, "Orion State Transit Authority": 8, "Evergreen Health System": 16,
    "Bluefin Insurance": 17, "Halcyon Pharma": 12,
}
_SPONSORS = ("VP Operations", "Director of Data", "Head of IT", "Finance Director")
_ENVIRONMENTS = {"Backlog": "Sandbox", "Kickoff": "Sandbox", "Build": "Staging", "UAT": "Staging", "Live": "Production"}


def _implementation(card, due, labels):
    """A customer has one sponsor and one go-live date; work due after it belongs to a later one."""
    live = -card.age if card.column == "Live" else _GO_LIVES[card.lane]
    return {
        "Go-live date": days_from_today(max(live, due + 3) if due is not None else live),
        "Customer sponsor": _SPONSORS[list(_GO_LIVES).index(card.lane) % len(_SPONSORS)],
        "Environment": _ENVIRONMENTS[card.column],
    }


_QUARTERS = {"Shipped": "Q4", "In Delivery": "Q1", "Planned": "Q2", "Proposed": "Q2"}
_PROGRAM_SPONSORS = {
    "Reliability": "VP Engineering", "Performance": "Head of Platform", "Security": "Head of Security",
    "Developer experience": "Head of Platform",
}


def _program(card, due, labels):
    """The quarter is the one the card is labeled with, if it has one."""
    slug = card.title.lower().replace(" ", "-")
    return {
        "Target quarter": next((x for x in labels if x.startswith("Q")), _QUARTERS[card.column]), "Executive sponsor": _PROGRAM_SPONSORS[card.lane],
        "Design doc": f"https://docs.example.com/initiatives/{slug}",
    }


VALUES = {
    "Software Team": _software, "Property Management": _property, "Construction": _construction,
    "Sales Territory": _territory, "Content Moderation": _moderation, "Logistics Exceptions": _logistics,
}
#: Customer Implementation and Platform Program have hand-written cards only; their values need the due date and labels too.
CONNECTED_VALUES = {"Customer Implementation": _implementation, "Platform Program": _program}


PLACES = {
    # By what the card's own checklist and comments say is done.
    "Software Team": {"Review": {
        "Add keyboard shortcut to create a card": 1, "Paginate movement history": 0, "Audit endpoints for IDOR": 0,
        "Reduce frontend bundle below 200 KB gzipped": 0,
    }},
    "Property Management": {"In Progress": {
        "Kitchen sink leaking under cabinet": 1, "Turnover: repaint and deep clean": 0,
        "Rooftop condenser making grinding noise": 1, "Water heater pilot keeps going out": 0,
        "Replace smoke detector battery": 2, "Fix hallway light": 2, "Replace door lock": 2, "Unclog bathroom drain": 0,
        "Service water heater": 0,
    }},
    "Construction": {"In Progress": {
        "Install reading room light fixtures": 0, "Change order: add exam room sink": 0, "Rain plan for open roof deck": 0,
        "Soil compaction testing": 1, "Pressure test piping": 1, "Pour footing": 1, "Set rebar": 1, "Install conduit": 2,
        "Install ductwork": 2, "Frame partition wall": 0, "Seal envelope": 0,
    }},
    "Sales Territory": {"In Progress": {
        "Radiology department pilot": 1, "Engineering org expansion": 1, "Renewal: store operations workspace": 1,
        "Proposal for the APAC plants": 2, "Quarterly business review": 1, "Review contract redlines": 2,
        "Prepare proposal": 1, "Follow up on trial": 1, "Intro call": 0, "Send case study": 0, "Schedule demo": 0,
        "Map the buying committee": 0, "Renewal outreach": 0,
    }},
    "Content Moderation": {"In Review": {
        "Harassment reports on a pinned comment": 0, "Counterfeit sneaker listings": 1,
        "Appeal: removed vintage poster listing": 2, "Hateful messages in live chat": 1, "Fake giveaway in a stream title": 1,
    }},
    "Logistics Exceptions": {"Investigating": {
        "Missing commercial invoice copy": 1, "Pallet damaged at cross-dock": 1, "Temperature excursion during transfer": 1,
        "Wrong dock door on the delivery address": 0, "Damaged pallet": 2, "Wrong delivery address": 2,
        "Customs documents missing": 1, "Delayed at hub": 0, "Cold chain alert": 1,
    }},
    "Customer Implementation": {
        "Build": {
            "Migrate legacy notebooks": 0, "Migrate branch reporting data": 1, "Build cohort dashboards": 1,
            "Cutover plan and rollback": 2,
        },
        "UAT": {"Connect network telemetry feeds": 0, "Accessibility acceptance testing": 1, "Claims portal acceptance run": 2},
    },
    # As far as each initiative's child cards on Software Team have got.
    "Platform Program": {"In Delivery": {"Search that scales": 0, "Zero-downtime upgrades": 1, "Faster board loads": 2}},
}

#: Changes with nothing for QA to test: words, dependencies and build size.
_NO_QA = ("Add API docs", "Improve error copy", "Update dependency", "Reduce frontend bundle below 200 KB gzipped",
          "Empty state copy for a fresh board")


def _qa(card, sub):
    return "Not needed" if card.subject in _NO_QA else "Passed" if sub == 2 else "Pending"


def _nobody_lives_there(card):
    return card.title.startswith(("Turnover", "Replace hallway light fixtures", "Rooftop condenser")) or (
        ": " in card.title and not card.place.startswith("unit ")
    )


def _tenant(card, sub):
    if card.title in ("No heat in bedroom radiator", "Ants along the patio doors"):
        return "Yes"
    if _nobody_lives_there(card):
        return "Not needed"
    return _turn(("No", "Yes"), card.k)


def _inspection(card, sub):
    if sub != 0:
        return ("Scheduled", "Passed")[sub - 1]
    return "Scheduled" if card.subject == "Frame partition wall" else "Not required"


def _next_step(card, sub):
    known = {
        "Pilot success criteria sign-off": "Yes", "Procurement redlines on the MSA": "No",
        "EMEA data processing addendum": "Yes", "Quarterly check-in with the operations lead": "No",
    }
    return known.get(card.title) or _turn(("Yes", "No"), card.k)


def _legal(card, sub):
    known = {
        "Impersonation of a support account": "Not needed", "Listing photo shows a weapon": "Pending",
        "Stream showing a dangerous stunt": "Cleared",
    }
    return known.get(card.title) or _turn(("Not needed", "Pending", "Cleared"), card.k)


def _customer(card, sub):
    known = {
        "Missing commercial invoice copy": "Yes", "Pallet damaged at cross-dock": "Yes",
        "Temperature excursion during transfer": "No", "Wrong dock door on the delivery address": "Yes",
        "Container held for customs inspection": "Yes", "Consignee closed on arrival": "Yes",
        "Missed pickup at the Dallas warehouse": "No", "Flight offloaded for weight": "Yes",
    }
    # Nobody decides a remedy before the customer has heard.
    return known.get(card.title) or _turn(("Yes", "Not needed") if sub == 2 else ("Yes", "No", "Not needed"), card.k)


CHECKS = {
    "Software Team": _qa, "Property Management": _tenant, "Construction": _inspection, "Sales Territory": _next_step,
    "Content Moderation": _legal, "Logistics Exceptions": _customer,
}


def _qa_settled(card):
    return "Not needed" if card.subject in _NO_QA else "Passed"


def _tenant_settled(card):
    return "Not needed" if _nobody_lives_there(card) else "Yes"


def _inspection_settled(card):
    uninspected = ("Seal envelope", "Replace ceiling tiles after roof leak", "Dewatering pump rental")
    return "Not required" if card.subject in uninspected else "Passed"


def _next_step_settled(card):
    return "Yes"  # The check has no "not needed" answer.


def _legal_settled(card):
    """Counsel looks at a claim on somebody's name, goods, person or music; not at spam."""
    looked_at = (
        "Impersonation claim", "Counterfeit listing", "Graphic content flag", "Harassment report",
        "Appeal: stream ended for background music",
    )
    return "Cleared" if card.title.startswith(looked_at) else "Not needed"


def _customer_settled(card):
    """The customer heard of every exception but the ones between us and the carrier."""
    return "Not needed" if card.subject in ("Carrier claim paperwork", "Dry ice replenishment at the transit hub", "Carrier rerouted") else "Yes"


SETTLED = {
    "Software Team": _qa_settled, "Property Management": _tenant_settled, "Construction": _inspection_settled,
    "Sales Territory": _next_step_settled, "Content Moderation": _legal_settled, "Logistics Exceptions": _customer_settled,
}
