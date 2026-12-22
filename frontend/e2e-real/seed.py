"""Per-journey data for the real-backend Playwright suite (#1422).

Run through ``manage.py shell`` by ``journeys.ts``. Every call creates its own
users and board under a random suffix, so journeys share no rows.
"""
import json
import secrets

from django.contrib.auth import get_user_model

from boards.models import Board, BoardMembership, Card, Column, Swimlane

User = get_user_model()
suffix = secrets.token_hex(4)
password = secrets.token_urlsafe(16)


def make_user(who):
    name = f"{who}-{suffix}"
    user = User.objects.create_user(username=name, email=f"{name}@example.com", password=password)
    user.display_name = f"{who.title()} {suffix}"
    # A new user gets the onboarding tour, whose backdrop takes every click.
    user.has_completed_tour = True
    user.save()
    return user


users = {who: make_user(who) for who in ("admin", "member", "collaborator", "viewer")}
board = Board.objects.create(name=f"Journey {suffix}", owner=users["admin"])
for who, user in users.items():
    BoardMembership.objects.update_or_create(board=board, user=user, defaults={"role": who})

columns = [
    Column.objects.create(board=board, name=name, position=i, allow_card_creation=i == 0)
    for i, name in enumerate(["To do", "Doing", "Done"])
]
lane = Swimlane.objects.create(board=board, name="Lane one", position=0)
card = Card.objects.create(
    board=board, column=columns[0], swimlane=lane, title=f"Seeded card {suffix}",
    position=0, created_by=users["admin"],
)

print("SEED=" + json.dumps({
    "password": password,
    "users": {w: {"username": u.username, "display_name": u.display_name} for w, u in users.items()},
    "boardId": board.id,
    "columns": {c.name: c.id for c in columns},
    "lane": {"id": lane.id, "name": lane.name},
    "card": {"id": card.id, "title": card.title},
}))
