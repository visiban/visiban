# Annotate the OpenAPI schema

How to make drf-spectacular describe an endpoint correctly. This page is for contributors; it moved out of the API reference.

**Go deeper:** [OpenAPI spec](../api/openapi.md) for the contract itself, [Schema validation and fuzzing in CI](schema-validation-ci.md) for the checks that run on it.

## Adding annotations

For most ViewSet actions, drf-spectacular infers the schema automatically. For custom actions with non-standard request/response shapes, use `@extend_schema` — see `CardViewSet.move`, `.comments`, and `.checklist` in `backend/boards/views/cards.py`, `ColumnViewSet.reorder` / `SwimlaneViewSet.reorder`, and `BoardViewSet.share` / `.members` for worked examples covering inline request/response serializers, per-HTTP-method overrides on a single multi-method action, and documented error responses:

```python
from drf_spectacular.utils import extend_schema, inline_serializer
from rest_framework import serializers

@extend_schema(
    summary="Move a card to a different column or swimlane",
    request=inline_serializer(
        name="CardMove",  # spectacular appends "Request" -> CardMoveRequest
        fields={"column_id": serializers.IntegerField(), ...},
    ),
    responses={200: inline_serializer(name="CardMoveResponse", fields={...})},
)
@action(detail=True, methods=["post"])
def move(self, request, ...):
    ...
```

When a `@action` accepts more than one HTTP method with different shapes per method (e.g. `GET` returns a list, `POST` returns a single created object), stack multiple `@extend_schema` calls with `methods=[...]` rather than trying to describe both in one block:

```python
@extend_schema(methods=["GET"], responses=CardCommentSerializer(many=True))
@extend_schema(methods=["POST"], request=CardCommentSerializer, responses={201: CardCommentSerializer})
@action(detail=True, methods=["get", "post"])
def comments(self, request, ...):
    ...
```

A `SerializerMethodField` that can return `None`, or a manually-declared nested serializer field on a nullable FK (e.g. `BoardUserSerializer(read_only=True)` on a `null=True` relation), must say so explicitly — add a `-> SomeType | None` return type hint to the `get_*` method, or pass `allow_null=True` to the nested field — otherwise drf-spectacular documents it as always-present and a generated client will reject the very responses the API actually sends (see `CardSerializer.get_last_moved_at`, `.assignee`, and `CardMovementSerializer.moved_by` in `backend/boards/serializers.py`).

A `@action` that returns a bare list (`responses=SomeSerializer(many=True)`) on a viewset that paginates by default must pass `pagination_class=None` to `@action`. Without it, drf-spectacular treats any `many=True` response as a list view and wraps it in the viewset's paginated envelope.

**Watch out:** This happens on every HTTP method, POST included. The result is a `Paginated<Name>List` component (`{count, offset, page_size, results}`) plus `offset`/`page_size` query params that the action never honors.

In `backend-schema-fuzz` this shows up as a `response_schema_conformance` failure with signature `x-bundled/schema1/type` and the message `[] is not of type "object"` at `/components/schemas/Paginated…List`. The cause is the envelope, not a serializer field.

Do **not** set it on an action that really paginates through `self.paginate_queryset()` / `self.get_paginated_response()` (e.g. `export_history` in `backend/boards/views/import_export.py`). This has recurred three times: reorder actions, the `GroupViewSet` list actions, and saved filters and invite links (`BoardViewSet.saved_filters`, `GroupViewSet.invite_links`).

To sweep for it, generate the schema (`python manage.py spectacular --format openapi-json --file /tmp/schema.json`). List every operation whose response is `$ref: …/Paginated*List`. Any of those backed by a custom `@action` that never calls `paginate_queryset()` is the bug:

```python
@extend_schema(methods=["GET"], responses=SavedFilterSerializer(many=True))
@action(detail=True, methods=["get", "post"], url_path="saved-filters", pagination_class=None)
def saved_filters(self, request, pk=None):
    ...
```

A viewset that reads `self.kwargs`, `self.request.user`, or a URL parameter such as `board_pk` in `get_serializer_class()`, `get_serializer_context()`, `get_queryset()`, or a serializer's `__init__` must guard that code with `if getattr(self, "swagger_fake_view", False):` and return a safe default. drf-spectacular builds these views with no request and no URL kwargs, and an unguarded lookup makes it drop the serializer and silently emit an operation with no request body (`SwimlaneViewSet`; `VisibanPasswordChangeSerializer`).

The failure prints `exception raised while getting serializer` to stderr and does not fail the build.

The same guard in `get_queryset()` is what lets drf-spectacular publish a view's django-filter parameters.

Its django-filter extension needs the view's model, takes it from `queryset` or else from `get_queryset()`, and publishes no filter at all when that raises. The only trace is a `Failed to obtain model through view's queryset` warning on stderr. An unguarded lookup drops every filter, for example on `CardViewSet`'s `GET /boards/{id}/cards/` and `CardQueryViewSet`'s `GET /cards/`.

Give each filter a `help_text`, which becomes the parameter's description. The project's `CodedDjangoFilterExtension` (`backend/visiban/filters.py`) publishes FilterSet parameters only on a viewset's `list` action, because that is the only action that runs `filter_queryset()`, and publishes every `BoundedIdFilter` as a 64-bit integer.

A query parameter the view reads itself (`request.query_params.get(...)`) never reaches the schema on its own: no filter backend or paginator knows about it.

Declare it with `OpenApiParameter` in the view's `@extend_schema`. For an `offset` read by `parse_offset()`, use `OFFSET_QUERY_PARAMETER` from `visiban/request_shape.py`. Read a free-text value that reaches an ORM lookup through `query_text()` from the same module.

PostgreSQL refuses a NUL (0x00) in a text comparison, and `backend-schema-fuzz` sends one to every declared string parameter, so a raw `request.query_params.get()` feeding `icontains` or `__in` becomes a 500 as soon as the parameter is declared. This matters most for an `APIView` or `@action` that pages by hand, because an undeclared `offset` leaves a generated client stuck on page one. `boards/tests/test_query_param_schema_1887.py` fails on any `GET` that returns a page envelope (`results`) but declares no `offset`, `cursor` or `after`.

See the [drf-spectacular docs](https://drf-spectacular.readthedocs.io/en/latest/customization.html) for full customization options.
