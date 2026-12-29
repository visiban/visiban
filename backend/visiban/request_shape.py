"""Request-shape guards shared by views that read ``request.data`` directly.

DRF only validates body shape when a serializer is involved. A view that calls
``request.data.get(...)`` or feeds a body/URL value straight into an ORM
lookup turns a well-formed-but-wrong-shaped request (a JSON array or scalar
body, ``"abc"`` where an id belongs) into an unhandled 500 (#1136, #1669).
These helpers keep the rejection in one place and always a 400.
"""
from drf_spectacular.utils import OpenApiParameter
from rest_framework import serializers
from rest_framework.exceptions import ParseError, ValidationError

from visiban.exceptions import INVALID_QUERY_PARAM, CodedValidationError


# Largest value a 64-bit signed integer column can hold; anything bigger makes
# the ORM raise OverflowError (SQLite) or DataError (PostgreSQL) -> a 500.
MAX_DB_INT = 2**63 - 1


# Offsets are added to a page size before slicing (``qs[o:o + n]``), so they get
# headroom below MAX_DB_INT; 2**62 is far beyond any real row count.
MAX_OFFSET = 2**62


def id_in_db_range(value):
    """True if ``value`` is a non-negative int a database id column can hold."""
    return 0 <= value <= MAX_DB_INT


def is_json_id(value):
    """True if ``value`` is a JSON integer that a database id column can hold.

    For ids read from a JSON body. ``int()`` would turn ``1.5`` and ``true``
    into id 1, accept ``"12"``, and raise OverflowError (a 500) on ``1e999``,
    which JSON parses to infinity (#2863). ``bool`` is an ``int`` subclass, so
    the check is on the exact type.
    """
    return type(value) is int and id_in_db_range(value)


def require_json_object(request):
    """Return ``request.data`` if it is a JSON object, else raise a 400.

    Valid JSON that is not an object (array, number, string, null, bool) makes
    ``request.data.get`` raise AttributeError. ``ParseError`` renders as the
    ``{"detail": ...}`` 400 shape the neighboring endpoints already use.
    """
    data = request.data
    if not isinstance(data, dict):
        raise ParseError("Request body must be a JSON object.")
    return data


def optional_text(body, field):
    """Return ``body[field]`` stripped, ``""`` when absent/blank, else raise a 400.

    For optional free-text fields read straight off ``request.data`` (outside
    a serializer). A truthy non-string would raise AttributeError on
    ``.strip()``; it is a field-keyed 400 instead. Falsy values keep their
    long-standing meaning of "not supplied".
    """
    value = body.get(field) or ""
    if not isinstance(value, str):
        raise ValidationError({field: "Must be a string."})
    return value.strip()


def optional_bool(body, field):
    """Return ``body[field]`` as a bool, ``None`` when absent or null, else raise a 400.

    Parses as DRF's BooleanField does, so ``true``, ``"true"`` and ``1`` are
    true and ``false``, ``"false"`` and ``0`` are false. Plain truthiness would
    read ``"false"`` as true (#3421). An empty string is false, as multipart
    forms send it and clients have always meant it that way.
    """
    value = body.get(field)
    if value is None:
        return None
    if value == "":
        return False
    try:
        return serializers.BooleanField().to_internal_value(value)
    except ValidationError as exc:
        raise ValidationError({field: exc.detail}) from exc


def coerce_int_id(value, field="id"):
    """Return ``value`` as an int, or raise a 400 naming ``field``.

    Accepts ints and digit strings (the forms clients already send) within the 64-bit
    range; rejects out-of-range values,
    bools, floats, lists, dicts and non-numeric strings so they never reach an
    ORM ``pk=`` lookup, where they would raise ValueError/TypeError (a 500).
    """
    if isinstance(value, bool):
        raise ValidationError({field: "A valid integer is required."})
    if isinstance(value, int):
        parsed = value
    elif isinstance(value, str) and value.isascii() and value.isdigit():
        try:
            parsed = int(value)
        except ValueError:
            # Past Python's int-from-string digit limit: a 500 if unguarded (#2863).
            parsed = None
    else:
        parsed = None
    if parsed is not None and id_in_db_range(parsed):
        return parsed
    raise ValidationError({field: "A valid integer is required."})


def coerce_int_id_listed(value, field="id"):
    """``coerce_int_id`` with its message in a list, the serializer error shape.

    For endpoints and keys that have not shipped in a GA release. Wrapped here
    rather than changed there: other endpoints share ``coerce_int_id``, and some
    of them shipped its string form.
    """
    try:
        return coerce_int_id(value, field)
    except ValidationError as exc:
        raise ValidationError({field: [exc.detail[field]]}) from exc


def parse_offset(request, param="offset"):
    """Return the ``offset`` query param as a non-negative int, or raise a 400.

    Long-standing leniency is kept for compatibility: an absent, blank, or
    non-numeric value is 0 and a negative value clamps to 0 (a negative slice
    bound is an AssertionError -> 500 on a queryset). A value past ``MAX_OFFSET``
    cannot be a real row position and overflows in the database driver
    (#1696), so it is rejected with a 400.

    That 400 is ``{detail, code: "invalid_query_param"}``, the API's shape for a
    bad query parameter (#1832). It is not field-keyed even on endpoints that
    shipped in 1.1: there, a value this large was a 500. The field-keyed body
    (#1696) appeared only in 1.2 pre-releases, never in a GA, so changing it
    before 1.2 GA breaks no released contract.
    """
    raw = request.query_params.get(param, 0)
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return 0
    if value < 0:
        return 0
    if value > MAX_OFFSET:
        raise CodedValidationError(INVALID_QUERY_PARAM, f"{param} must not exceed {MAX_OFFSET}.")
    return value


def query_text(request, param):
    """Return the free-text query param ``param`` (``""`` when absent), or raise a 400.

    PostgreSQL cannot store or compare a NUL (0x00) in a text value: a lookup
    such as ``title__icontains="a\\x00"`` raises ``DataError``, an unhandled
    500. Body fields already refuse NUL (#1184); a free-text query parameter
    that reaches an ORM lookup is refused here with the bad-query-param 400
    (``{detail, code: "invalid_query_param"}``, #1832). Found when #1887/#1975
    published ``search`` and ``exclude_type``, which put them in front of
    ``backend-schema-fuzz``. The value is returned unstripped, so each caller
    keeps its own whitespace handling.
    """
    value = request.query_params.get(param, "")
    if "\x00" in value:
        raise CodedValidationError(INVALID_QUERY_PARAM, f"{param} must not contain NUL (0x00) characters.")
    return value


# The OpenAPI declaration of an ``offset`` read by parse_offset() (#1975), for
# views that page by hand and so get no parameter from a DRF paginator. Kept
# beside parse_offset() so the documented leniency and bound match the parse.
OFFSET_QUERY_PARAMETER = OpenApiParameter(
    name="offset",
    type={"type": "integer", "minimum": 0, "maximum": MAX_OFFSET},
    location=OpenApiParameter.QUERY,
    required=False,
    description=(
        "Zero-based row offset (default 0). A negative or non-integer value is "
        "treated as 0. A value above 2^62 is a 400 with "
        '`{"detail": ..., "code": "invalid_query_param"}`.'
    ),
)
