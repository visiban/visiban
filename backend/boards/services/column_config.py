"""All-or-nothing column configuration save (#3116), audited (#3117).

``PUT /boards/{id}/columns/{id}/configuration/`` saves a column's fields, its
stage (sub-columns, tracks, lane exceptions) and any new or renamed track
fields together or not at all. Before it, Column settings sent a column PATCH,
then field creates and renames, then a stage PUT, so a failure part way left
some of them saved. The per-field endpoints keep working unchanged.

One ``transaction.atomic()`` per attempt, inside the stage save's retry loop
(a card that commits into the column while the save waits retries it). Lock
order is the stage save's, ``stages.lock_stage_rows``: **board, then the
column's cards, then the column**, then the track fields' definition rows in
pk order (``stages.lock_track_fields``). The column PATCH takes board, then
column: the same order without the cards, so the two cannot deadlock.

Validation runs once, under the locks, before anything is written, and
reports every section's errors together: ``{"column": {field: [...]},
"stage": {field: [...]}, "tracks_fields": {...}}``, lists throughout. A check
that can only run while writing (a track field the board does not have, a
lane exception for a lane it does not have) raises the same shape and rolls
the whole save back.

One broadcast set, on commit: one ``column.updated`` carrying ``remapped``,
one ``swimlane.updated`` per changed lane, and the existing
``custom_field.created`` / ``custom_field.updated`` events for track fields
created or renamed here (other clients need the definitions to render the
tracks). No new event type.
"""

from django.db import transaction
from django.db.models import Max
from rest_framework.exceptions import ValidationError as DRFValidationError

from visiban.request_shape import id_in_db_range

from .. import broadcast as _broadcast
from ..models import Column, CustomFieldDefinition, StageTrack, SubColumn
from . import stages as _stages
from .errors import VersionConflict

# The dropdown a new track starts as; the same values Stage settings used when
# it created the field from the browser (frontend utils/stageSettings.ts).
NEW_TRACK_CHOICES = ("Done", "Not applicable")
NEW_TRACK_RESOLUTIONS = {"Done": "satisfied", "Not applicable": "not_applicable"}

TOP_LEVEL_KEYS = frozenset({"column", "stage", "tracks_fields", "base"})
STAGE_KEYS = frozenset({"sub_columns", "tracks", "not_applicable"})
TRACKS_FIELDS_MAX = 10
REF_MAX = 64

CONFLICT_DETAIL = "Nothing was saved: someone else changed the same setting."


class ConfigurationInvalid(Exception):
    """A 400, keyed by section, every message in a list."""

    def __init__(self, errors):
        self.errors = as_lists(errors)
        super().__init__(self.errors)


class ConfigurationConflict(Exception):
    """A 409: a ``base`` value no longer matches the column."""

    status = 409

    def __init__(self, conflicts):
        self.conflicts = conflicts
        super().__init__(conflicts)

    def body(self):
        return {"code": "configuration_conflict", "detail": CONFLICT_DETAIL, "conflicts": self.conflicts}


def as_lists(errors):
    """Every leaf message as a list, so a client reads one shape everywhere."""
    if isinstance(errors, dict):
        return {str(k): as_lists(v) for k, v in errors.items()}
    if isinstance(errors, (list, tuple)):
        if all(not isinstance(e, (dict, list, tuple)) for e in errors):
            return [str(e) for e in errors]
        return [as_lists(e) for e in errors]
    return [str(errors)]


def save_configuration(*, actor, board, column_id, data, context):
    """Save a column's configuration atomically; return ``(column, remapped)``.

    ``data``: ``{"column": {...}, "stage"?: {...}, "tracks_fields"?: [...],
    "base"?: {...}}``. ``column`` takes the column PATCH's fields (partial).
    ``stage`` takes the stage PUT's keys; a ``tracks`` entry or a
    ``not_applicable`` ``field_id`` may be a string naming a ``tracks_fields``
    ``ref``. ``tracks_fields`` lists ``{"ref", "name"}`` dimension dropdowns to
    create and ``{"id", "name"}`` track fields to rename. ``base`` holds the
    values the client last saw, ``{"column": {field: value}, "stage":
    {"sub_columns": [{"id", "name"}], "tracks": [ids], "not_applicable":
    [{"swimlane_id", "field_id"}]}}``, every key optional (``not_applicable``
    in any order); one that no longer matches is a 409 and nothing is written.

    Authorization is the caller's (board admin only). ``context`` is the
    view's serializer context (``board`` for the column name checks).
    """
    _check_shape(data)
    for _attempt in range(_stages._ATTEMPTS):
        try:
            return _attempt_save(actor=actor, board=board, column_id=column_id, data=data, context=context)
        except _stages._CellGainedCard:
            continue
    raise VersionConflict(None, detail=(
        "Cards kept moving into this column while its settings were being saved. "
        "Nothing was changed. Please try again."
    ))


def _check_shape(data):
    """Top-level shape, no query: unknown keys and wrong types are a 400."""
    errors = {}
    for key in sorted(set(data) - TOP_LEVEL_KEYS):
        errors[key] = ["Unknown key."]
    if "column" not in data:
        errors["column"] = ["This field is required."]
    elif not isinstance(data["column"], dict):
        errors["column"] = ["Must be an object."]
    stage = data.get("stage")
    if stage is not None:
        if not isinstance(stage, dict):
            errors["stage"] = ["Must be an object."]
        elif set(stage) - STAGE_KEYS:
            errors["stage"] = {k: ["Unknown key."] for k in sorted(set(stage) - STAGE_KEYS)}
    tracks_fields = data.get("tracks_fields")
    if tracks_fields is not None:
        problem = _tracks_fields_shape(tracks_fields)
        if problem:
            errors["tracks_fields"] = problem
    base = data.get("base")
    if base is not None and (
        not isinstance(base, dict) or set(base) - {"column", "stage"}
        or not isinstance(base.get("column", {}), dict) or not isinstance(base.get("stage", {}), dict)
    ):
        errors["base"] = ["Must be an object with optional column and stage objects."]
    if errors:
        raise ConfigurationInvalid(errors)


def _tracks_fields_shape(raw):
    if not isinstance(raw, list):
        return ["Must be a list."]
    if len(raw) > TRACKS_FIELDS_MAX:
        return [f"At most {TRACKS_FIELDS_MAX} new or renamed checks per save."]
    refs, ids = set(), set()
    for entry in raw:
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str):
            return ["Each entry is an object with a name and either a ref or an id."]
        ref, fid = entry.get("ref"), entry.get("id")
        if (ref is None) == (fid is None):
            return ["Each entry has either a ref (a new field) or an id (a rename)."]
        if ref is not None:
            if not isinstance(ref, str) or not ref or len(ref) > REF_MAX or ref in refs:
                return [f"Each ref is a unique string of 1 to {REF_MAX} characters."]
            refs.add(ref)
        elif isinstance(fid, bool) or not isinstance(fid, int) or not id_in_db_range(fid) or fid in ids:
            return ["Each id is a field id, once."]
        else:
            ids.add(fid)
    return None


def _refs_of(data):
    return {e["ref"] for e in data.get("tracks_fields") or [] if e.get("ref") is not None}


def _check_stage_refs(stage, refs):
    """A string in ``tracks`` or a ``field_id`` must name a ``tracks_fields`` ref."""
    errors = {}
    tracks = stage.get("tracks")
    if isinstance(tracks, list) and any(isinstance(t, str) and t not in refs for t in tracks):
        errors["tracks"] = ["A check names a ref that is not in tracks_fields."]
    pairs = stage.get("not_applicable")
    if isinstance(pairs, list) and any(
        isinstance(p, dict) and isinstance(p.get("field_id"), str) and p["field_id"] not in refs for p in pairs
    ):
        errors["not_applicable"] = ["An exception names a ref that is not in tracks_fields."]
    return errors


def _current_stage(column):
    tracks = list(
        StageTrack.objects.filter(column=column).order_by("position", "id")
        .values_list("field_definition_id", flat=True)
    )
    return {
        "sub_columns": [
            {"id": pk, "name": name}
            for pk, name in SubColumn.objects.filter(column=column).order_by("position", "id").values_list("id", "name")
        ],
        "tracks": tracks,
        # The lane exceptions of this stage's tracks: a save sends them all and
        # replaces them all, so without them in ``base`` it would silently undo
        # another admin's exception edit.
        "not_applicable": [
            {"swimlane_id": lane, "field_id": field} for lane, field in _stages.stage_lane_exceptions(tracks)
        ],
    }


def _seen_exceptions(seen):
    """``base.stage.not_applicable`` sorted as :func:`_current_stage` reads it; order is not meaningful."""
    if not isinstance(seen, list) or not all(
        isinstance(p, dict) and set(p) == {"swimlane_id", "field_id"}
        and all(isinstance(v, int) and not isinstance(v, bool) for v in p.values())
        for p in seen
    ):
        raise ConfigurationInvalid({"base": {"stage": {"not_applicable": [
            "A list of {swimlane_id, field_id} objects with integer ids.",
        ]}}})
    return sorted(seen, key=lambda p: (p["swimlane_id"], p["field_id"]))


def _check_base(column, base, serializer_cls):
    """409 when a value the client last saw is no longer the column's.

    Compared with the serialized value, so the client sends back exactly what
    it read (a policy object, ``null`` for an unset limit).
    """
    if not base:
        return
    conflicts, unknown = {}, []
    # A separate prefetched read, so the comparison costs a fixed number of
    # queries and leaves no prefetch cache on the instance the save writes.
    current = serializer_cls(fresh_column(column.pk)).data
    for field, seen in base.get("column", {}).items():
        if field not in current:
            unknown.append(field)
        elif current[field] != seen:
            conflicts.setdefault("column", {})[field] = {"current": current[field], "base": seen}
    if unknown:
        raise ConfigurationInvalid({"base": {"column": {f: ["Unknown field."] for f in unknown}}})
    stage_seen = base.get("stage", {})
    if stage_seen:
        now = _current_stage(column)
        for key, seen in stage_seen.items():
            if key not in now:
                raise ConfigurationInvalid({"base": {"stage": {key: ["Unknown key."]}}})
            if key == "not_applicable":
                seen = _seen_exceptions(seen)
            if now[key] != seen:
                conflicts.setdefault("stage", {})[key] = {"current": now[key], "base": seen}
    if conflicts:
        raise ConfigurationConflict(conflicts)


def _attempt_save(*, actor, board, column_id, data, context):
    from ..serializers import ColumnSerializer, CustomFieldDefinitionSerializer
    from .setting_changes import column_stage_state, record_column_stage_change

    with transaction.atomic():
        column, cards = _stages.lock_stage_rows(board=board, column_id=column_id)
        _check_base(column, data.get("base"), ColumnSerializer)

        # One validation pass, every section, before any write.
        errors = {}
        serializer = ColumnSerializer(column, data=data["column"], partial=True, context=context)
        if not serializer.is_valid():
            errors["column"] = serializer.errors
        stage = data.get("stage")
        if stage is not None:
            stage_errors = _check_stage_refs(stage, _refs_of(data))
            if "sub_columns" in stage and "sub_columns" not in stage_errors:
                old_subs = list(SubColumn.objects.filter(column=column).order_by("position", "id"))
                try:
                    _stages._clean_sub_columns(column, stage["sub_columns"], old_subs)
                except _stages.StageValidationError as exc:
                    stage_errors.update(exc.errors)
            if stage_errors:
                errors["stage"] = stage_errors
        if errors:
            raise ConfigurationInvalid(errors)

        stage_before = column_stage_state(column)
        refs, field_events = _write_track_fields(
            board=board, column=column, stage=stage or {}, entries=data.get("tracks_fields") or [],
            context=context, serializer_cls=CustomFieldDefinitionSerializer,
        )
        remapped, changed_lanes = [], set()
        if stage is not None:
            try:
                remapped, changed_lanes = _stages.apply_stage(
                    actor=actor, board=board, column=column, cards=cards, data=_resolve_refs(stage, refs),
                )
            except _stages.StageValidationError as exc:
                raise ConfigurationInvalid({"stage": exc.errors}) from None
            record_column_stage_change(column=column, actor=actor, before=stage_before)
        if serializer.validated_data:
            column = update_column_fields(actor=actor, board=board, serializer=serializer)

        _record_track_field_events(board=board, actor=actor, created=field_events[0], renamed=field_events[1])
        _stages._broadcast_stage(board, column, remapped, changed_lanes, actor)
    return column, remapped


def _write_track_fields(*, board, column, stage, entries, context, serializer_cls):
    """Create and rename track fields inside the save; return ``(refs, events)``.

    ``refs`` maps each new field's ref to its id; ``events`` is the
    ``(created, renamed)`` payload lists. The renamed fields' rows, the
    column's current tracks and every id the stage names are locked first, in
    one pk-ordered pass (``lock_track_fields``, #2835), so a rename never takes
    a lower pk after a higher one.
    """
    from ..serializers import assert_definition_caps

    refs, created, renamed, errors = {}, [], [], {}
    if not entries:
        return refs, (created, renamed)
    rename_ids = [e["id"] for e in entries if e.get("id") is not None]
    # Only well-formed ids are locked here; anything else is refused by
    # apply_stage's own checks (a non-list ``tracks``, an out-of-range id that
    # would overflow the query parameter) with a 400, after this.
    raw_tracks = stage.get("tracks")
    stage_ids = [
        t for t in (raw_tracks if isinstance(raw_tracks, list) else [])
        if isinstance(t, int) and not isinstance(t, bool) and id_in_db_range(t)
    ]
    _stages.lock_track_fields([board.pk], [
        *StageTrack.objects.filter(column=column).values_list("field_definition_id", flat=True),
        *stage_ids, *rename_ids,
    ])
    for index, entry in enumerate(entries):
        key = str(index)
        if entry.get("id") is not None:
            definition = CustomFieldDefinition.objects.filter(
                board=board, pk=entry["id"], is_dimension=True,
            ).first()
            if definition is None:
                errors[key] = {"id": ["Not a check on this board."]}
                continue
            ser = serializer_cls(definition, data={"name": entry["name"]}, partial=True, context=context)
            if not ser.is_valid():
                errors[key] = ser.errors
                continue
            if ser.validated_data.get("name") == definition.name:
                continue
            definition = ser.save()
            renamed.append(serializer_cls(definition).data)
            continue
        ser = serializer_cls(data={
            "name": entry["name"], "field_type": "dropdown", "choices": list(NEW_TRACK_CHOICES),
            "is_dimension": True, "choice_resolutions": dict(NEW_TRACK_RESOLUTIONS),
        }, context=context)
        if not ser.is_valid():
            errors[key] = ser.errors
            continue
        try:
            assert_definition_caps(board, show_on_card=False, is_dimension=True)
        except DRFValidationError as exc:
            errors[key] = exc.detail
            continue
        top = board.custom_field_definitions.aggregate(m=Max("position"))["m"]
        definition = ser.save(board=board, position=0 if top is None else top + 1)
        refs[entry["ref"]] = definition.pk
        created.append(serializer_cls(definition).data)
    if errors:
        raise ConfigurationInvalid({"tracks_fields": errors})
    return refs, (created, renamed)


def _record_track_field_events(*, board, actor, created, renamed):
    """One ``custom_field.created`` / ``custom_field.updated`` per track field.

    The existing per-definition events, which every client already applies;
    there is no list-valued field event, and a save touches at most
    ``TRACKS_FIELDS_MAX`` fields. ``record_board_event`` defers each to
    ``on_commit`` and persists a ``BoardEvent`` for replay (#1134).
    """
    for payload in created:
        _broadcast.record_board_event(board.id, _broadcast.EVT_CUSTOM_FIELD_CREATED, payload, actor_id=actor.id)
    for payload in renamed:
        _broadcast.record_board_event(board.id, _broadcast.EVT_CUSTOM_FIELD_UPDATED, payload, actor_id=actor.id)


def _resolve_refs(stage, refs):
    """The stage body with every ``tracks_fields`` ref replaced by its new id."""
    out = dict(stage)
    if isinstance(stage.get("tracks"), list):
        out["tracks"] = [refs.get(t, t) if isinstance(t, str) else t for t in stage["tracks"]]
    if isinstance(stage.get("not_applicable"), list):
        out["not_applicable"] = [
            {**p, "field_id": refs.get(p["field_id"], p["field_id"])}
            if isinstance(p, dict) and isinstance(p.get("field_id"), str) else p
            for p in stage["not_applicable"]
        ]
    return out


def update_column_fields(*, actor, board, serializer):
    """Save a validated ``ColumnSerializer`` and run a column write's side effects.

    Shared by the column PATCH and the configuration save, so the two cannot
    drift: staleness audit and health recompute (#2913), ``is_done`` and policy
    audit with the #2968 commitment case (#3117), the rollup ping (#2500), the
    Children-mode ping (#2654) and the parent-rename ping (#2416). The caller
    holds the board and column locks, has reloaded ``serializer.instance``
    under them, and broadcasts ``column.updated`` itself.
    """
    from .card_links import (
        CHILD_COLUMN_SHOWN_FIELDS, announce_child_board_shown_changed, announce_column_rollup_changed,
        announce_parent_container_renamed, column_rollup_state,
    )
    from .setting_changes import (
        column_staleness_value, record_column_setting_changes, record_column_staleness_change,
        snapshot_column_settings,
    )

    instance = serializer.instance
    old_name = instance.name
    # is_done buckets a child in its parent's rollup (#2500), so snapshot only
    # when the body writes it; a rename or color edit costs nothing extra.
    rollup_before = column_rollup_state(board) if "is_done" in serializer.validated_data else None
    shown_before = {f: getattr(instance, f) for f in CHILD_COLUMN_SHOWN_FIELDS}
    # Read from the locked, reloaded row (#2913 AC-6), not the body.
    old_staleness = column_staleness_value(instance)
    settings_before = snapshot_column_settings(instance)
    serializer.recheck_class_limits_under_lock()
    column = serializer.save()
    # On an auto-health board the stored health answered to the old threshold,
    # so recompute it (AC-4 k), as apply_auto_health_change does for the board.
    if record_column_staleness_change(column=column, actor=actor, old_value=old_staleness) is not None:
        from .health_compute import recompute_after_column_staleness_change

        recompute_after_column_staleness_change(board)
    record_column_setting_changes(column=column, actor=actor, before=settings_before)
    pinged = announce_column_rollup_changed(board, rollup_before, actor_id=actor.id)
    # Name, color and WIP limit show in each parent board's Children mode
    # (#2654): only when one changed, never a board the rollup ping reached.
    if any(getattr(column, f) != v for f, v in shown_before.items()):
        announce_child_board_shown_changed(board, actor_id=actor.id, already_pinged=pinged)
    # A parent's column name shows on each child (#2416).
    if column.name != old_name:
        announce_parent_container_renamed(board, column_id=column.pk, actor_id=actor.id)
    return column


def fresh_column(column_id):
    """The column with everything ``ColumnSerializer`` reads, prefetched."""
    from ..serializers import entry_requirements_prefetch

    return Column.objects.select_related("board").prefetch_related(
        "sub_columns", "stage_tracks__field_definition", entry_requirements_prefetch(),
    ).get(pk=column_id)
