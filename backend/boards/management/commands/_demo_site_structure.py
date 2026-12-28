"""1.3 board structure for the boards that were written without it (#3507).

``_demo_site_data._STRUCTURE`` structures the showcase boards it generates extra
cards for, and Customer Implementation and Platform Program. This module does the same for the
eleven boards written for the import gallery, Product Launch and Rollout Waves, whose cards
are all hand-written: **no card, date, limit or existing field value is made up
here** (one exception, ``stage_values``, is documented below). It only says
where each card stands: which sub-column it is in and what its check says.

Read by ``_demo_site_data._apply_structure`` through ``apply_structure``. Per board:

    sub_columns         {column: [sub-column, ...]}
    placement           {column: rule}; which sub-column each card of the
                        column is in, as an index. Without a rule the cards
                        are spread over the sub-columns in spec order. A card
                        whose check on that column is still open is never
                        spread into the last sub-column.
    stage_values        {column: (field, [values per sub-column])}; for a field
                        that measures progress through the column, so the value
                        agrees with the sub-column. A sub-column with several
                        values gives them to its cards in turn
    checks              [{"name", "column", "choices": (not applicable, open,
                        satisfied), "help", "here": rule, "past": rule,
                        "past_columns"}]; a dropdown dimension field shown as a
                        check on ``column``. ``here`` gives each card in the
                        column its value and ``past`` each card in a later
                        one, because a card's check must agree with where the
                        card is. ``past_columns`` narrows the later columns to
                        the ones a card reaches through the check. ``existing``
                        marks a field the spec already defines.
    field_sets          [(name, description, [field, ...])]
    entry_requirements  {column: ("block" | "warn", [(field or set, operator, operand)])};
                        Block only where every card in the column meets it. The
                        seeder fails on a card that does not.
    health              (status, note). The note states facts about the cards;
                        ``DemoSiteStructureTests`` counts them.
    lane_health         {lane: [(from, to, days before today, note), ...]}

A **rule** is ``rule(title, values, age) -> choice or index``; ``Pick`` builds
one from lists of titles. A title may be shortened to a unique beginning, and a
title that matches no card, or more than one, raises.
"""

NA, OPEN, OK = 0, 1, 2


class Pick:
    """A rule from lists of titles: ``Pick(default, {result: (title beginning, ...)})``."""

    def __init__(self, default, listed=None):
        self.default, self.listed = default, listed or {}

    def __call__(self, title, values, age):
        for result, starts in self.listed.items():
            if any(title.startswith(s) for s in starts):
                return result
        return self.default

    def validate(self, where, titles):
        for starts in self.listed.values():
            for start in starts:
                n = sum(1 for t in titles if t.startswith(start))
                if n != 1:
                    raise ValueError(f"{where}: {start!r} matches {n} cards, expected exactly 1")


def _by_downtime(satisfied, awaiting=()):
    """Infrastructure: a change that needs downtime needs approval; any other is a standard change."""
    def rule(title, values, age):
        if values.get("Requires downtime") != "true":
            return NA
        return OPEN if title in awaiting else satisfied
    return rule


def _budget_rule(title, values, age):
    """Project Delivery: a large budget is still with the sponsor, a small one is approved, none needs none."""
    if not values.get("Budget"):
        return NA
    return OPEN if float(values["Budget"]) >= 200000 else OK


def _interview_stage(title, values, age):
    return 0 if title.startswith("First round") else 2 if title.startswith("Debrief") else 1


def _scorecards(title, values, age):
    """Hiring: interviewers score a panel; a debrief needs every card in, a first round has none."""
    if title.startswith(("First round", "Board presentation")):
        return NA
    return OK if title.startswith("Debrief") or age > 20 else OPEN


def _customer_update(title, values, age):
    """Support: a customer waiting on a fault is kept posted; a feature request is not an incident."""
    if ": Request --" in title:
        return NA
    return OPEN if title.split(":")[0] in ("TKT-3056", "TKT-10009", "TKT-6005", "TKT-3014") else OK


STRUCTURE = {
    "Software Development": {
        "sub_columns": {"In Review": ["Code review", "Changes requested", "Approved to merge"]},
        "checks": [{
            "name": "Security review", "column": "In Review", "choices": ("Not needed", "In review", "Cleared"),
            "help": "Has security looked at this change? Only changes that touch access or data need it.",
            "here": Pick(NA, {
                OPEN: ("Fix IDOR on the attachment", "Enforce API key scopes", "Audit log writer shared"),
                OK: ("Upgrade the dependency flagged", "Secrets scanning in", "Offline queue for card edits"),
            }),
            "past": Pick(NA, {OK: (
                "Idempotency keys for card creation", "Rate limit the invite accept", "Review file upload limits",
            )}),
        }],
        "field_sets": [
            ("Planning", "Size, type and target of the work", ["Story points", "Issue type", "Release", "Target date"]),
            ("Technical detail", "What a reviewer needs to know", ["Environments", "Needs migration", "Spec"]),
            ("Sign-offs", "Reviews before a change ships", ["Security review"]),
        ],
        # A tester has to know where the change is deployed.
        "entry_requirements": {"Testing": ("block", [("Environments", "filled", None)])},
        "health": ("at_risk", "In Progress is over its limit, and three changes in review wait on security."),
    },
    "Legal & Compliance": {
        "sub_columns": {"Under Review": ["Intake", "Counsel review", "Business sign-off"]},
        "checks": [{
            "name": "Privacy review", "column": "Under Review", "choices": ("Not needed", "In review", "Cleared"),
            "help": "Does this matter involve personal data, and has privacy counsel cleared it?",
            "here": Pick(NA, {
                OPEN: ("New SaaS vendor contract", "Accounting software DPA", "Cyber insurance claim"),
                OK: ("Cloud hosting MSA", "Immigration sponsorship", "Travel insurance policy", "Litigation hold notice"),
            }),
            "past_columns": ("Approved", "Closed"),
            "past": Pick(NA, {OK: (
                "Data subject access request", "PCI-DSS self-assessment", "Anti-money laundering review",
                "Stripe payment processing", "Contractor classification audit",
            )}),
        }],
        "field_sets": [
            ("Matter", "What it is, what it is worth and when it is due",
             ["Risk", "Deadline", "Matter value", "Counterparty", "Jurisdictions"]),
            ("Handling", "Who works it and where the paper is", ["Outside counsel", "Document"]),
            ("Privacy", "Personal data sign-off", ["Privacy review"]),
        ],
        "entry_requirements": {"Approved": ("block", [("Document", "filled", None)])},
        "health": ("at_risk", "Under Review is over its limit, and three matters wait on privacy review."),
    },
    "Team Board": {
        "sub_columns": {"Doing": ["Building", "Testing", "Ready for review"]},
        "checks": [{
            "name": "Design sign-off", "column": "Review", "choices": ("Not needed", "Pending", "Signed off"),
            "help": "Has a designer signed off? Only work marked Needs design asks for it.",
            "here": lambda title, values, age: (
                NA if values.get("Needs design") != "true"
                else OPEN if title.startswith(("A/B test framework", "API versioning header")) else OK
            ),
            "past": lambda title, values, age: OK if values.get("Needs design") == "true" else NA,
        }],
        "field_sets": [
            ("Planning", "Size and timing", ["Story points", "Sprint", "Target date"]),
            ("Scope", "What the work touches", ["Areas", "Needs design", "Spec"]),
            ("Design", "Design sign-off", ["Design sign-off"]),
        ],
        "entry_requirements": {"Review": ("warn", [("Spec", "filled", None)])},
        "health": ("at_risk", "Doing is over its limit, and two items in review wait on design sign-off."),
    },
    "Sales Pipeline": {
        "sub_columns": {"Proposal Sent": ["Delivered", "Under evaluation", "Revisions requested"]},
        "checks": [{
            "name": "Security questionnaire", "column": "Negotiation", "choices": ("Not required", "In progress", "Returned"),
            "help": "Did the buyer send a security questionnaire, and has it gone back?",
            "here": Pick(NA, {
                OPEN: ("Summit Financial", "Bamboo Health", "Coral Coast Health"),
                OK: ("Avon Insurance", "Brightwave Systems", "Cirrus Cloud", "Reykjavik Biotech"),
            }),
            "past_columns": ("Closed Won",),
            "past": Pick(NA, {OK: ("Zurich Insurance", "Bahrain Fintech")}),
        }],
        "field_sets": [
            ("Deal", "What it is worth and when it closes",
             ["Deal value", "Forecast", "Win probability", "Expected close", "Multi-year"]),
            ("Competition and record", "Who else is in the deal, and the CRM entry", ["Competitors", "CRM opportunity"]),
            ("Security", "The buyer's security review", ["Security questionnaire"]),
        ],
        "entry_requirements": {
            "Negotiation": ("block", [("Deal value", "filled", None), ("Expected close", "filled", None)]),
        },
        "health": ("at_risk", "Negotiation is over its limit, and three security questionnaires are still in progress."),
    },
    "Customer Support": {
        "sub_columns": {"Investigating": ["Reproduce", "Find the cause", "Prepare the fix"]},
        # A fault is only looked into once somebody has reproduced it.
        "stage_values": {"Investigating": ("Reproduced", [("false",), ("true",), ("true",)])},
        "checks": [{
            "name": "Customer updated", "column": "Escalated", "choices": ("Not needed", "Due", "Sent"),
            "help": "Has the customer had this week's update on the escalation?",
            "here": _customer_update,
            "past": lambda title, values, age: NA if ": Request --" in title else OK,
        }],
        "field_sets": [
            ("Ticket", "How bad it is and when an answer is due", ["Severity", "Ticket", "SLA due"]),
            ("Impact", "Who and what it affects", ["Users affected", "Components", "Reproduced"]),
            ("Communication", "Keeping the customer posted", ["Customer updated"]),
        ],
        "entry_requirements": {"Escalated": ("block", [("Severity", "filled", None), ("Ticket", "filled", None)])},
        "lane_health": {
            "BlueSky Health": [(None, "on_track", 12, None), ("on_track", "at_risk", 2, "Six open tickets are urgent")],
            "Global Freight Co": [
                (None, "at_risk", 11, "Several tickets had gone quiet"),
                ("at_risk", "on_track", 3, "No open ticket has waited more than two weeks"),
            ],
        },
        "health": ("off_track", "Escalated is over its limit, and four customers are due an update."),
    },
    "Customer Success": {
        "sub_columns": {"Renewal": ["Planning", "Proposal out", "Signature"]},
        "placement": {"Renewal": Pick(0, {
            1: ("Evergreen", "Ironclad", "Atlas Logistics BV", "Federal Research Lab", "Bamboo"),
            2: ("Pinnacle", "Coastal", "Municipal Water"),
        })},
        "checks": [{
            "name": "Executive review", "column": "Renewal", "choices": ("Not needed", "Requested", "Complete"),
            "help": "Does this renewal need an executive to step in, and has that happened?",
            "here": Pick(NA, {
                OPEN: ("Celtic", "Keystone", "Lakeside", "Cobalt"),
                OK: ("Municipal Water", "Coastal", "Pinnacle", "Evergreen"),
            }),
            "past": None,
        }],
        "field_sets": [
            ("Account health", "How the account is doing", ["Health score", "Risk driver", "Products adopted"]),
            ("Renewal", "What is at stake and who is engaged",
             ["ARR at stake", "Next QBR", "Exec sponsor engaged", "Executive review"]),
        ],
        "entry_requirements": {
            "Renewal": ("block", [("ARR at stake", "filled", None), ("Health score", "filled", None)]),
        },
        "health": ("at_risk", "Renewal is over its limit; four renewals score below 30 and wait on an executive review."),
    },
    "Project Delivery": {
        "sub_columns": {"Execution": ["In progress", "Internal QA", "Ready for review"]},
        "stage_values": {"Execution": ("Percent complete", [("30", "25", "35"), ("45", "50", "40"), ("60", "55")])},
        "checks": [{
            "name": "Budget approval", "column": "Milestone Review", "choices": ("Not needed", "Requested", "Approved"),
            "help": "Has the sponsor approved the budget for this piece of work?",
            "here": _budget_rule,
            "past": lambda title, values, age: OK if values.get("Budget") else NA,
        }],
        "field_sets": [
            ("Status", "Where the work stands", ["RAG", "Percent complete", "Milestone date"]),
            ("Budget and sign-off", "What it costs and who approves it",
             ["Budget", "Needs sponsor sign-off", "Budget approval"]),
            ("Team", "Who is involved", ["Workstreams"]),
        ],
        "entry_requirements": {"Milestone Review": ("warn", [("Milestone date", "filled", None)])},
        "lane_health": {
            "Data Platform Migration": [
                (None, "on_track", 16, None), ("on_track", "off_track", 2, "Five open items are past due and four are urgent"),
            ],
            "Mobile App Relaunch": [(None, "on_track", 9, None)],
            "GDPR Deletion Pipeline": [(None, "at_risk", 5, "Four open items are past due against a legal deadline")],
        },
        "health": ("off_track", "Execution is over its limit, and fourteen of its cards are past due."),
    },
    "Content Production": {
        "sub_columns": {"Internal Review": ["Fact check", "Brand and style", "Reviewer sign-off"]},
        "checks": [{
            "name": "Legal check", "column": "Final Approval", "choices": ("Not needed", "With legal", "Cleared"),
            "help": "Does this piece name a customer, a partner or an investor, and has legal cleared it?",
            "here": Pick(NA, {
                OPEN: ("Press release — Series A", "Nordic Finance Group", "Policy update — revised PTO"),
                OK: ("TechNova Inc — from Jira", "Partner webinar — Visiban + Slack", "Win-back campaign", "Media pitch"),
            }),
            "past": Pick(NA, {OK: (
                "How TechNova reduced", "Customer interview video", "Mosaic Creative", "Apex Manufacturing",
                "Partner blog post", "Redwood Therapeutics", "Southern Cross Media",
            )}),
        }],
        "field_sets": [
            ("Publishing", "What it is, when and where it goes out", ["Content type", "Publish date", "Channels"]),
            ("Copy", "The draft itself", ["Word count", "Draft doc", "SEO reviewed"]),
            ("Approvals", "Sign-off before it is scheduled", ["Legal check"]),
        ],
        "entry_requirements": {"Scheduled": ("warn", [("Publish date", "filled", None)])},
        "health": ("on_track", "Internal Review is one over its limit; three pieces in final approval are with legal."),
    },
    "Hiring & Recruiting": {
        "sub_columns": {"Interview": ["First round", "Panel", "Debrief"]},
        "placement": {"Interview": _interview_stage},
        "checks": [{
            "name": "Scorecards", "column": "Interview", "choices": ("Not needed", "Waiting", "All in"),
            "help": "Has every interviewer on the panel filed a scorecard?",
            "here": _scorecards,
            "past_columns": ("Reference Check", "Offer Extended", "Hired"),
            "past": Pick(OK),
        }],
        "field_sets": [
            ("Role", "The job and how we interview for it", ["Level", "Interview loop", "Scorecards"]),
            ("Candidate", "Who they are and when they can start",
             ["Source", "Candidate profile", "Available from", "Visa sponsorship"]),
        ],
        "entry_requirements": {
            "Offer Extended": ("block", [("Level", "filled", None), ("Candidate profile", "filled", None)]),
        },
        "health": ("at_risk", "Interview is over its limit, and most panels still wait on scorecards."),
    },
    "Infrastructure & DevOps": {
        "sub_columns": {"Testing": ["Staging test", "Peer verification", "Ready for a window"]},
        "checks": [{
            "name": "Change approval", "column": "Change Window",
            "choices": ("Standard change", "Awaiting approval", "Approved"),
            "help": "A change that needs downtime needs approval; any other is a standard change.",
            "here": _by_downtime(OK, awaiting=(
                "Real user monitoring (RUM) integration at edge", "Dependency vulnerability triage — critical CVEs",
                "Staging to production drift detection — Terraform plan",
            )),
            "past": _by_downtime(OK),
        }],
        "field_sets": [
            ("Impact", "How bad it is and what it touches", ["Severity", "Environments", "Requires downtime"]),
            ("Change", "The change record and its window",
             ["Change ticket", "Maintenance window", "Estimate", "Change approval"]),
        ],
        "entry_requirements": {"Change Window": ("warn", [("Maintenance window", "filled", None)])},
        "lane_health": {
            "Disaster Recovery": [(None, "on_track", 15, None), ("on_track", "at_risk", 2, "Five open items are past due")],
            "Monitoring Stack": [
                (None, "at_risk", 10, "Old alerts were piling up"),
                ("at_risk", "on_track", 3, "No open item has waited more than two weeks"),
            ],
        },
        "health": ("at_risk", "Change Window is over its limit, and three changes that need downtime await approval."),
    },
    "Product Roadmap": {
        "sub_columns": {"In Build": ["Building", "Internal testing", "Beta ready"]},
        # The webhook dashboard's engineering work is still under way (its child cards), so it is in Building.
        "placement": {"In Build": Pick(0, {
            1: ("Camera-to-checklist", "Cycle time histogram", "Custom date range selector", "Multi-tenant isolation"),
            2: ("Mandatory 2FA", "Search within card comments"),
        })},
        "checks": [{
            "name": "Design review", "column": "In Build", "choices": ("Not needed", "In review", "Approved"),
            "existing": True,
            "here": Pick(OK, {
                OPEN: ("Card cover images", "Board directory with search", "Custom date range selector"),
                NA: ("Role-based API key scoping", "Multi-tenant isolation"),
            }),
            "past": Pick(OK, {NA: (
                "Analytics API", "GDPR", "SOC 2 Type II", "Encrypted card attachments", "Trigger webhook", "Auto-notify",
                "Automated vulnerability disclosure", "IP allowlisting", "Board archival policy",
            )}),
        }],
        "field_sets": [
            ("Prioritization", "Why it is worth building", ["RICE score", "Customer requests", "Target quarter", "Enterprise only"]),
            ("Delivery", "What ships, where and when", ["Platforms", "Beta start", "PRD", "Design review"]),
        ],
        "entry_requirements": {"In Build": ("warn", [("PRD", "filled", None)])},
        "health": ("on_track", "Twelve features are in build; Beta is one over its limit."),
    },
    # The release-readiness recipe (#2978): one check per sign-off, and Ready to ship waits for all of them.
    "Product Launch": {
        "sub_columns": {"In Build": ["Building", "Feature freeze", "Release candidate"]},
        "placement": {"In Build": Pick(0, {
            1: ("Safe retries for card creation", "Faster app start"), 2: ("Dark theme for the web app",),
        })},
        "checks": [
            {
                "name": "QA sign-off", "column": "Sign-offs", "choices": ("Not needed", "Waiting", "Signed off"),
                "help": "Has QA tested this release?",
                "here": Pick(OK, {OPEN: ("Live boards for 500 people",), NA: ("Updated privacy notice",)}),
                "past": Pick(OK),
            },
            {
                "name": "Security sign-off", "column": "Sign-offs", "choices": ("Not needed", "Waiting", "Signed off"),
                "help": "Has security looked at this release? Only changes that touch access or data need it.",
                "here": Pick(OK, {
                    OPEN: ("Share a board by link", "Card photos"), NA: ("Updated privacy notice", "Live boards for 500 people"),
                }),
                "past": Pick(NA, {OK: ("File attachments", "Signed webhook requests", "Search by custom field")}),
            },
            {
                "name": "Docs sign-off", "column": "Sign-offs", "choices": ("Not needed", "Waiting", "Signed off"),
                "help": "Are the release notes and the help pages ready?",
                "here": Pick(OK, {OPEN: ("Share a board by link", "Usage limits"), NA: ("Live boards for 500 people",)}),
                "past": Pick(OK),
            },
            {
                "name": "Support sign-off", "column": "Sign-offs", "choices": ("Not needed", "Waiting", "Signed off"),
                "help": "Does support know what changes for customers?",
                "here": Pick(OK, {OPEN: ("Share a board by link", "Updated privacy notice"), NA: ("Live boards for 500 people",)}),
                "past": Pick(OK, {NA: ("Rate limit headers", "Shortcut help")}),
            },
        ],
        "field_sets": [
            ("Release", "What ships, when and how big it is", ["Version", "Launch date", "Launch size", "Release notes"]),
            ("Sign-offs", "Who has to agree before it ships", ["QA sign-off", "Security sign-off", "Docs sign-off", "Support sign-off"]),
        ],
        # "Not needed" counts as done, so a wording change does not wait for QA.
        "entry_requirements": {"Ready to ship": ("block", [
            ("QA sign-off", "satisfied", None), ("Security sign-off", "satisfied", None),
            ("Docs sign-off", "satisfied", None), ("Support sign-off", "satisfied", None),
        ])},
        "health": ("at_risk", "Sign-offs is over its limit, and two releases wait on security."),
    },
    "Rollout Waves": {
        "sub_columns": {"Preparing": ["Gather site details", "Set up and train", "Final readiness"]},
        "placement": {"Preparing": Pick(1, {0: ("Remote connectivity survey",), 2: ("Regional directory sync",)})},
        "checks": [{
            "name": "Site readiness", "column": "Cutover", "choices": ("Not needed", "Outstanding", "Ready"),
            "help": "Has every site in the wave passed its readiness list?",
            "here": Pick(NA, {OPEN: ("Regional network checks",)}),
            "past": Pick(OK, {NA: ("Pilot hypercare rota",)}),
        }],
        "field_sets": [
            ("Readiness", "What the work is and what it waits on", ["Workstream", "Waiting on", "Runbook"]),
            ("Sign-off", "Go or no-go for the sites", ["Site readiness"]),
        ],
        "entry_requirements": {"Cutover": ("warn", [("Runbook", "filled", None)])},
        "lane_health": {
            "Wave 1: Pilot sites": [(None, "on_track", 6, "Live; the data reconciliation is the last open sign-off")],
            "Wave 2: Regional offices": [(None, "on_track", 12, None), ("on_track", "at_risk", 2, "One office waits on a firewall change")],
            "Wave 3: Distribution centers": [(None, "at_risk", 4, "The scanner integration is slipping")],
            "Wave 4: Remote locations": [(None, "on_track", 5, "Site surveys are under way")],
        },
        "health": ("at_risk", "Wave 2 waits on one office's firewall change, and Wave 3's scanner integration is slipping."),
    },
}


def apply_structure(spec, structure):
    """Resolve ``structure`` against the spec's cards: field definitions, values and ``spec["structure"]``.

    Values land in ``spec["card_field_values"]`` like any other, so the seeder,
    the history and the exported sample need nothing special for them.
    """
    board = spec["name"]
    col_index = {c[0]: i for i, c in enumerate(spec["columns"])}
    values = spec["card_field_values"]

    def in_column(col_name):
        return [c for c in spec["cards"] if c[2] == col_index[col_name]]

    def resolve(rule, cards, where):
        if isinstance(rule, Pick):
            rule.validate(where, [c[0] for c in cards])
        return {c[0]: rule(c[0], values.get(c[0], {}), c[8]) for c in cards}

    open_titles = {}
    tracks = {}
    for check in structure["checks"]:
        name, stage, choices = check["name"], check["column"], list(check["choices"])
        if not check.get("existing"):
            spec["card_fields"] = list(spec["card_fields"]) + [(
                name, "dropdown", choices, False, check["help"],
                {"is_dimension": True, "choice_resolutions": dict(zip(choices, ("not_applicable", "open", "satisfied")))},
            )]
        here = resolve(check["here"], in_column(stage), f"{board} / {name}")
        open_titles.setdefault(stage, set()).update(t for t, v in here.items() if v == OPEN)
        resolved = dict(here)
        if check["past"] is not None:
            later = check.get("past_columns") or [c for c, i in col_index.items() if i > col_index[stage]]
            resolved.update(resolve(check["past"], [c for col in later for c in in_column(col)], f"{board} / {name}, past"))
        for title, choice in resolved.items():
            values.setdefault(title, {})[name] = choices[choice]
        tracks.setdefault(stage, []).append(name)

    placement = {}
    for col_name, subs in structure["sub_columns"].items():
        cards, rule = in_column(col_name), structure.get("placement", {}).get(col_name)
        still_open = open_titles.get(col_name, set())
        if rule is not None:
            placed = resolve(rule, cards, f"{board} / {col_name}")
        else:
            placed = {}
            turn = {True: 0, False: 0}
            for card in cards:
                waiting = card[0] in still_open
                placed[card[0]] = turn[waiting] % (len(subs) - 1 if waiting else len(subs))
                turn[waiting] += 1
        if set(placed.values()) != set(range(len(subs))):
            raise ValueError(f"{board} / {col_name}: a sub-column holds no card")
        if any(placed[t] == len(subs) - 1 for t in still_open):
            raise ValueError(f"{board} / {col_name}: a card with an open check is in the last sub-column")
        placement[col_name] = placed
        if col_name in structure.get("stage_values", {}):
            field, per_sub = structure["stage_values"][col_name]
            turn = [0] * len(per_sub)
            for title, index in placed.items():
                values[title][field] = per_sub[index][turn[index] % len(per_sub[index])]
                turn[index] += 1

    spec["structure"] = {
        "wip": {}, "sub_columns": structure["sub_columns"], "placement": placement, "tracks": tracks,
        "dimensions": [c["name"] for c in structure["checks"]],
        "field_sets": structure["field_sets"], "entry_requirements": structure["entry_requirements"],
        "health": structure["health"], "lane_health": structure.get("lane_health", {}),
    }
