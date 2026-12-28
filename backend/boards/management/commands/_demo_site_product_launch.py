"""The Product Launch board: is this release ready to ship? (#2978)

The release-readiness recipe. A lane is a product and a card is one release of it.
Sign-offs shows one check per sign-off, and Ready to ship refuses a release while
one of them is open, so the board answers its question without a meeting. Where
each card stands and what its checks say is in
``_demo_site_structure.STRUCTURE``.

The parent board of Software Development (which has a second parent, Product
Roadmap): ``_demo_site_connected.LINKS`` says which engineering work a release
waits for. Docs and support work is a check, not a child card, because a board has
one default child board.

It has the place in ``BOARDS`` that Sales Territory had, so Sales Territory
(Overlay) keeps ``/boards/6``. Card tuples have the layout ``_demo_site_data``
documents.
"""

from ._demo_site_fill import days_from_today

PRODUCT_LAUNCH_BOARD_NAME = "Product Launch"

PRODUCT_LAUNCH = {
    "name": PRODUCT_LAUNCH_BOARD_NAME,
    "description": "Is this release ready to ship? Each swimlane is a product and each card is one release. A release leaves Sign-offs once QA, security, docs and support have each signed off or are not needed.",
    "gallery": {
        "id": "product_launch",
        "order": 16,
        "title": PRODUCT_LAUNCH_BOARD_NAME,
        "summary": "Take each release from plan to launch, with a check for every sign-off.",
        "swimlane_theme": "product",
        "highlights": "A check per sign-off (QA, security, docs, support), a column that blocks a release with an open sign-off, version and launch date",
        "recipe": {
            "job": "Release readiness",
            "uses": [
                "A swimlane per product and a card per release",
                "Four checks on Sign-offs, one per sign-off: QA, security, docs and support",
                "Ready to ship blocks a release until every sign-off is done or not needed",
                "A child board, Software Development, for the engineering work a release waits for",
            ],
            "leaves_out": [
                "A second child board: docs and support work is a check here, not a card",
                "Deployment: the board records the go-ahead, it does not ship anything",
            ],
        },
    },
    "columns": [
        ("Planned", "#6B7280", False),
        ("In Build", "#F59E0B", False),
        ("Sign-offs", "#8B5CF6", False),
        ("Ready to ship", "#3B82F6", False),
        ("Launched", "#10B981", True),
    ],
    "column_limits": {"In Build": (6, None), "Sign-offs": (5, None)},
    "swimlanes": [("Web app", "#3B82F6"), ("Mobile app", "#EC4899"), ("Public API", "#8B5CF6"), ("Integrations", "#14B8A6")],
    "labels": [("Major", "#EF4444"), ("Customer request", "#22C55E"), ("Announced", "#F59E0B")],
    "cards": [
        ("Saved dashboards for team leads", "Keep a set of charts and open it again with one click.", 0, 0, "medium", "maya", ("Customer request",), [], 5, 45),
        ("Right-to-left languages in the web app", "Mirror the board for Arabic and Hebrew.", 0, 0, "low", None, (), [], 1, 60),
        ("Home screen widgets", "Show my cards on the phone's home screen.", 0, 1, "low", None, (), [], 9, None),
        ("Bulk card endpoint", "Create up to 100 cards in one request.", 0, 2, "medium", "jordan", ("Customer request",), [], 2, 38),
        ("Calendar feed for due dates", "A private calendar link per person, read-only.", 0, 3, "medium", None, ("Customer request",), [], 6, 50),
        ("Guest access for outside reviewers", "Let someone outside the team comment on one board.", 0, 0, "high", "admin", ("Major",), [], 1, 55),
        ("Biometric sign-in on phones", "Unlock the app with a fingerprint or a face instead of the password.", 1, 1, "high", "maya", ("Customer request",),
         [("maya", "The unlock itself is still in progress. Everything after it is ready to merge.")], 2, 16),
        ("Retire the v0 API", "Turn off the endpoints we replaced two years ago, with a guide for whoever still calls them.", 1, 2, "high", "admin", ("Major", "Announced"),
         [("admin", "The end date is in the changelog and in every v0 response.")], 5, 21),
        ("Safe retries for card creation", "A client that sends the same request twice gets one card, not two.", 1, 2, "medium", "maya", (), [], 1, 18),
        ("Dark theme for the web app", "A dark theme that follows the system setting.", 1, 0, "medium", "jordan", ("Customer request",),
         [("jordan", "Release candidate is on staging since yesterday.")], 4, 9),
        ("Two-way sync with issue trackers", "A change on either side shows on the other.", 1, 3, "medium", "admin", (), [], 8, 30),
        ("Faster app start on older phones", "Open the last board in under three seconds on a five-year-old phone.", 1, 1, "medium", "jordan", (), [], 6, 14),
        ("Live boards for 500 people", "Moves stay quick when 500 people work on one board.", 2, 0, "high", "maya", ("Major", "Announced"),
         [("maya", "QA signs off when the load test has passed.")], 4, 6),
        ("Share a board by link", "A read-only link that the owner can turn off.", 2, 0, "urgent", "admin", ("Announced",),
         [("admin", "Security signs off when the threat model is done.")], 2, 4),
        ("Card photos from the phone camera", "Take a photo and attach it to the card in one step.", 2, 1, "medium", "jordan", ("Customer request",), [], 5, 8),
        ("Usage limits for API keys", "A limit per key, with a clear error when a key goes over it.", 2, 2, "medium", "jordan", (), [], 9, -1),
        ("Updated privacy notice in the app", "New wording only. No code changes.", 2, 1, "medium", "maya", ("Announced",), [], 1, 7),
        ("Card updates in team chat channels", "Post a card's changes to a channel the team picks.", 2, 3, "medium", "admin", ("Customer request",), [], 1, 3),
        ("Shortcut help in every menu", "Show each action's keyboard shortcut beside its name.", 3, 0, "low", "jordan", (), [], 4, 2),
        ("Rate limit headers on every response", "Tell a client how many requests it has left.", 3, 2, "medium", "maya", (), [], 1, 1),
        ("Quiet hours for push notifications", "No push between the hours a person sets.", 3, 1, "medium", "admin", ("Customer request",), [], 2, 5),
        ("File attachments on cards", "Attach a file to a card, with limits on size and type.", 4, 0, "high", "jordan", ("Major", "Announced"),
         [("jordan", "Live for everyone.")], 1, None),
        ("Signed webhook requests", "Every webhook carries a signature the receiver can verify.", 4, 3, "medium", "maya", (), [], 2, None),
        ("Swipe between boards", "Swipe left or right to open the next starred board.", 4, 1, "low", "admin", (), [], 1, None),
        ("Search by custom field in the API", "Filter cards by any custom field value.", 4, 2, "medium", "jordan", ("Customer request",), [], 2, None),
    ],
    "card_weights": {},
    "card_fields": [
        ("Version", "text", [], True, "The version this release ships as."),
        ("Launch date", "date", [], True, "The day customers get it."),
        ("Launch size", "dropdown", ["Major", "Minor", "Patch"], False, "How much customers will notice.",
         {"choice_colors": {"Major": "red", "Minor": "blue", "Patch": "slate"}}),
        ("Release notes", "url", [], False, "The draft or published release notes."),
    ],
    "card_field_values": {
        "Saved dashboards for team leads": {"Version": "Web 5.4", "Launch size": "Minor"},
        "Right-to-left languages in the web app": {"Version": "Web 5.5", "Launch size": "Minor"},
        "Home screen widgets": {"Launch size": "Minor"},
        "Bulk card endpoint": {"Version": "API 1.9", "Launch size": "Minor"},
        "Calendar feed for due dates": {"Launch size": "Minor"},
        "Guest access for outside reviewers": {"Version": "Web 6.0", "Launch size": "Major"},
        "Biometric sign-in on phones": {"Version": "Mobile 4.3", "Launch date": days_from_today(24), "Launch size": "Minor"},
        "Retire the v0 API": {"Version": "API 2.0", "Launch date": days_from_today(30), "Launch size": "Major", "Release notes": "https://notes.example.com/api/2-0"},
        "Safe retries for card creation": {"Version": "API 1.8", "Launch date": days_from_today(22), "Launch size": "Minor"},
        "Dark theme for the web app": {"Version": "Web 5.3", "Launch date": days_from_today(16), "Launch size": "Minor", "Release notes": "https://notes.example.com/web/5-3"},
        "Two-way sync with issue trackers": {"Launch date": days_from_today(40), "Launch size": "Major"},
        "Faster app start on older phones": {"Version": "Mobile 4.2.1", "Launch date": days_from_today(20), "Launch size": "Patch"},
        "Live boards for 500 people": {"Version": "Web 5.2", "Launch date": days_from_today(10), "Launch size": "Major", "Release notes": "https://notes.example.com/web/5-2"},
        "Share a board by link": {"Version": "Web 5.2", "Launch date": days_from_today(10), "Launch size": "Minor", "Release notes": "https://notes.example.com/web/5-2"},
        "Card photos from the phone camera": {"Version": "Mobile 4.2", "Launch date": days_from_today(12), "Launch size": "Minor", "Release notes": "https://notes.example.com/mobile/4-2"},
        "Usage limits for API keys": {"Version": "API 1.7", "Launch date": days_from_today(9), "Launch size": "Minor"},
        "Updated privacy notice in the app": {"Version": "Mobile 4.1.2", "Launch date": days_from_today(9), "Launch size": "Patch", "Release notes": "https://notes.example.com/mobile/4-1-2"},
        "Card updates in team chat channels": {"Version": "Chat 1.0", "Launch date": days_from_today(6), "Launch size": "Minor", "Release notes": "https://notes.example.com/chat/1-0"},
        "Shortcut help in every menu": {"Version": "Web 5.1.3", "Launch date": days_from_today(2), "Launch size": "Patch", "Release notes": "https://notes.example.com/web/5-1-3"},
        "Rate limit headers on every response": {"Version": "API 1.6", "Launch date": days_from_today(1), "Launch size": "Minor", "Release notes": "https://notes.example.com/api/1-6"},
        "Quiet hours for push notifications": {"Version": "Mobile 4.1.1", "Launch date": days_from_today(5), "Launch size": "Patch", "Release notes": "https://notes.example.com/mobile/4-1-1"},
        "File attachments on cards": {"Version": "Web 5.1", "Launch date": days_from_today(-1), "Launch size": "Major", "Release notes": "https://notes.example.com/web/5-1"},
        "Signed webhook requests": {"Version": "Webhooks 1.2", "Launch date": days_from_today(-2), "Launch size": "Minor", "Release notes": "https://notes.example.com/webhooks/1-2"},
        "Swipe between boards": {"Version": "Mobile 4.1", "Launch date": days_from_today(-1), "Launch size": "Minor", "Release notes": "https://notes.example.com/mobile/4-1"},
        "Search by custom field in the API": {"Version": "API 1.5", "Launch date": days_from_today(-2), "Launch size": "Minor", "Release notes": "https://notes.example.com/api/1-5"},
    },
    "swimlane_fields": [
        ("Release manager", "text", [], True, False, "Who calls the launch."),
        ("Release rhythm", "text", [], True, False, "How often this product ships."),
    ],
    "swimlane_field_values": {
        "Web app": {"Release manager": "Ingrid Solheim", "Release rhythm": "Every two weeks"},
        "Mobile app": {"Release manager": "Mateo Rios", "Release rhythm": "Every month"},
        "Public API": {"Release manager": "Aisha Karim", "Release rhythm": "Every month"},
        "Integrations": {"Release manager": "Pavel Dvorak", "Release rhythm": "When ready"},
    },
    "checklists": {
        "Retire the v0 API": [("List who still calls v0", True), ("Email every caller", True), ("Turn v0 off on staging", False)],
        "Dark theme for the web app": [("Check contrast on every screen", True), ("Take new screenshots", False)],
        "Share a board by link": [("Release notes drafted", True), ("Help page updated", False), ("Support briefed", False)],
        "Usage limits for API keys": [("Error reference updated", False), ("Default limit agreed", True)],
        "Rate limit headers on every response": [("Announce the launch window", True), ("Watch error rates after launch", False)],
        "File attachments on cards": [("Announce it to customers", True), ("Watch storage for a day", True)],
    },
    "relations": [
        ("Usage limits for API keys", "blocks", "Bulk card endpoint"),
        ("Live boards for 500 people", "relates_to", "Share a board by link"),
    ],
    "external_refs": {},
    "blocks": [
        ("Card photos from the phone camera", "jordan", "Waiting for the app store to approve the camera permission.", None, "external"),
    ],
}
