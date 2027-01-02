"""Who a ``person`` custom field may name on a board (#1392, ADR 0037)."""

from ..custom_field_types import parse_person_id


class PersonPool:
    """The people a write may put in a person field on *board*.

    Active accounts in the board's member list: the owner, explicit members and
    group-inherited members, viewers included (naming someone is not assigning
    them work). Instance-wide access alone does not count, so this is exactly
    the set of ``/full/`` member rows every board reader receives, and the rows
    only a site admin sees are refused like any stranger.

    Loaded on first use and kept for the one request that built it: a write
    that names no person, or only sends stored ones back, costs no query.
    """

    def __init__(self, board):
        self._board = board
        self._ids = None

    def accepts(self, value):
        """Whether *value* (a stored-form string) is the id of someone in the pool."""
        user_id = parse_person_id(value)
        if user_id is None:
            return False
        if self._ids is None:
            from accounts.models import User
            from ..utils import _get_effective_member_ids

            self._ids = set(User.objects.filter(
                pk__in=_get_effective_member_ids(self._board, site_admin_ids=()), is_active=True,
            ).values_list("pk", flat=True))
        return user_id in self._ids
