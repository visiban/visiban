# scripts/upgrade-drill-probe.py — in-container probe for the upgrade drills (#2463).
#
# gate-selftest-exempt: not a gate — it is piped into a live backend container
# by the upgrade drills, and its known-bad case is the drill going red.
#
# Piped on stdin into `python - <mode>` inside a running backend container, by
# scripts/compose-upgrade-drill.sh (docker compose exec) and
# scripts/helm-upgrade-drill.sh (kubectl exec). It runs against BOTH the last
# release's image and HEAD's, so it may only use APIs that exist in both: the
# Django ORM via apps.get_model, and plain urllib against the backend's own
# port. Never import Visiban modules here — a module renamed at HEAD would
# turn an upgrade drill red for a reason that is not an upgrade defect.
#
# The drill prepends `DRILL_HOST = "<host>"` and `DRILL_PASSWORD = "<pw>"` to
# this file's text on stdin (see probe() in each drill script), so
# the drill user's password never appears in argv (readable from the
# container's process list) or in the pod/container environment.
#
# Modes:
#   create-user  create the `upgrade-drill` user with that password
#   counts       print `COUNTS boards=N cards=N movements=N users=N`
#   health       GET /api/health/readiness/ must report status ok
#   login        POST /api/v1/auth/login/ as the drill user must return 200
#   seed-attachment  attach a fixed file to the first card (backup drill, #2626)
#   attachments  print `ATTACHMENTS count=N sha256=<digest>`: every attachment
#                row's file READ BACK through Django's storage, so a restored
#                row whose file did not come back fails, not just a count
#   seed-links   link cards across two boards, one planned child (needed-at
#                column set), one released child, and a default child board
#                (backup drill, #3514); the demo seed has none of them
#   links        print `LINKS links=N planned=N default_child_boards=N sha256=<digest>`:
#                parent, child, needed-at column and release time of every
#                link, and each board's default child board. HEAD only: older
#                releases lack these tables, so the upgrade drills never call it
import json
import os
import sys
import urllib.error
import urllib.request

DRILL_USER = "upgrade-drill"
BASE = "http://127.0.0.1:8000"


def _django():
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "visiban.settings")
    sys.path.insert(0, os.getcwd())
    import django

    django.setup()


def _request(method, path, body=None):
    # ALLOWED_HOSTS does not carry localhost in production (#1230); send the
    # configured host, as the chart's probes do.
    headers = {"Host": globals().get("DRILL_HOST", "localhost")}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, resp.read().decode(errors="replace")
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode(errors="replace")


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    password = globals().get("DRILL_PASSWORD", "")
    if mode in ("create-user", "login") and not password:
        print("DRILL_PASSWORD was not prepended to the probe", file=sys.stderr)
        sys.exit(2)
    if mode == "create-user":
        _django()
        from django.contrib.auth import get_user_model

        user_model = get_user_model()
        if not user_model.objects.filter(username=DRILL_USER).exists():
            user_model.objects.create_user(
                username=DRILL_USER, email="upgrade-drill@drill.invalid", password=password
            )
        print("USER ok")
    elif mode == "counts":
        _django()
        from django.apps import apps
        from django.contrib.auth import get_user_model

        counts = {
            "boards": apps.get_model("boards", "Board").objects.count(),
            "cards": apps.get_model("boards", "Card").objects.count(),
            "movements": apps.get_model("boards", "CardMovement").objects.count(),
            "users": get_user_model().objects.count(),
        }
        print("COUNTS " + " ".join(f"{k}={v}" for k, v in counts.items()))
    elif mode == "seed-attachment":
        _django()
        from django.apps import apps
        from django.core.files.base import ContentFile

        card = apps.get_model("boards", "Card").objects.order_by("pk").first()
        if card is None:
            print("no card to attach to; seed first", file=sys.stderr)
            sys.exit(1)
        payload = b"Visiban backup drill attachment (#2626)\n"
        attachment = apps.get_model("boards", "CardAttachment")(
            card=card, filename="backup-drill.txt", size=len(payload)
        )
        attachment.file.save("backup-drill.txt", ContentFile(payload), save=True)
        print(f"ATTACHMENT ok {attachment.file.name}")
    elif mode == "attachments":
        _django()
        import hashlib

        from django.apps import apps

        digest = hashlib.sha256()
        rows = apps.get_model("boards", "CardAttachment").objects.order_by("pk")
        count = 0
        for row in rows:
            with row.file.open("rb") as handle:
                digest.update(row.file.name.encode() + b"\0" + hashlib.sha256(handle.read()).digest())
            count += 1
        print(f"ATTACHMENTS count={count} sha256={digest.hexdigest()}")
    elif mode == "seed-links":
        _django()
        from django.apps import apps
        from django.utils import timezone

        board_model = apps.get_model("boards", "Board")
        card_model = apps.get_model("boards", "Card")
        link_model = apps.get_model("boards", "CardParentLink")
        # Start from a card, not from the first board: the drill's user journey
        # has already created a board with no cards, and it sorts first.
        parent = card_model.objects.order_by("pk").first()
        parent_board = parent.board if parent else None
        needed_column = parent_board.columns.order_by("pk").first() if parent_board else None
        if parent is None or needed_column is None:
            print("the seed lacks a card or a column to link; seed first", file=sys.stderr)
            sys.exit(1)
        # The demo seed has one board and links cross boards, so the children
        # live on a board of their own, made here.
        child_board = board_model.objects.create(
            name="Backup drill child board", description="", owner=parent_board.owner
        )
        child_column = apps.get_model("boards", "Column").objects.create(
            board=child_board, name="To do"
        )
        swimlane = apps.get_model("boards", "Swimlane").objects.create(
            board=child_board, name="Default"
        )
        children = [
            card_model.objects.create(
                board=child_board, column=child_column, swimlane=swimlane,
                title=f"Backup drill child {n}", description="",
            )
            for n in (1, 2)
        ]
        parents = [parent]
        link_model.objects.create(
            parent=parents[0], child=children[0], needed_at_column=needed_column
        )
        link_model.objects.create(
            parent=parents[0],
            child=children[1],
            needed_at_column=needed_column,
            planned_released_at=timezone.now(),
        )
        board_model.objects.filter(pk=parent_board.pk).update(default_child_board=child_board)
        print("LINKS seeded")
    elif mode == "links":
        _django()
        import hashlib

        from django.apps import apps

        digest = hashlib.sha256()
        rows = list(
            apps.get_model("boards", "CardParentLink")
            .objects.order_by("parent_id", "child_id")
            .values_list("parent_id", "child_id", "needed_at_column_id", "planned_released_at")
        )
        planned = 0
        for parent_id, child_id, column_id, released_at in rows:
            planned += column_id is not None
            digest.update(f"link|{parent_id}|{child_id}|{column_id}|{released_at.isoformat() if released_at else ''}\n".encode())
        defaults = list(
            apps.get_model("boards", "Board")
            .objects.filter(default_child_board__isnull=False)
            .order_by("pk")
            .values_list("pk", "default_child_board_id")
        )
        for board_id, target_id in defaults:
            digest.update(f"default|{board_id}|{target_id}\n".encode())
        print(
            f"LINKS links={len(rows)} planned={planned} "
            f"default_child_boards={len(defaults)} sha256={digest.hexdigest()}"
        )
    elif mode == "health":
        status, body = _request("GET", "/api/health/readiness/")
        ok = status == 200 and json.loads(body or "{}").get("status") == "ok"
        print(f"HEALTH {status} {body[:200]}")
        sys.exit(0 if ok else 1)
    elif mode == "login":
        status, body = _request(
            "POST", "/api/v1/auth/login/", {"username": DRILL_USER, "password": password}
        )
        # A wrong password is a 400, so 200 alone proves the hash survived.
        ok = status == 200
        print(f"LOGIN {status}" + ("" if ok else f" {body[:200]}"))
        sys.exit(0 if ok else 1)
    else:
        print(f"unknown mode: {mode!r}", file=sys.stderr)
        sys.exit(2)


main()
