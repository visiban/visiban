# ADR 0038: My view is its own small record, not a preset

| | |
|---|---|
| **Status** | Accepted 2026-12-26 (owner ruling, #2705) |
| **Date** | 2026-12-26 |
| **Issues** | #2705 (related: #2047, #2698) |

**The question:** #2705 stores a personal swimlane order per user and board. #2047 plans personal and board presets for 1.4, and a lane order could be one more element of a preset. Which store holds it? Building both separately would leave two places for one choice. The issue asked for this ruling before the model was designed.

## What the code does today

Read from the code:

- **Presets are code-defined** (`Board.default_preset`, #1146). No table holds a personal preset, and the design of #2047 is not settled.
- **A sort lives in the board URL** (`frontend/src/utils/laneSort.ts`, #2698). It is not on the server.
- **`SavedFilter`** is a private per-user, per-board row, but a user can have many, by name.

## Options

- **A. Its own record.** One `BoardLaneView` row per user and board. Ships in 1.3 with no dependency on #2047.
- **B. An element of a personal preset.** One store, but it waits for #2047, and a lane order names one board's swimlanes while a preset can apply to many boards.
- **C. A row in `SavedFilter`.** No new table, but a filter list would hold an entry that is not a filter, and "at most one" would need a rule of its own.

## Decision

Option A. `boards/models.py` `BoardLaneView`, with the logic in `boards/services/lane_view.py` and the API in [Your own swimlane order](../api/board-lane-view.md).

- **Both orders are kept.** `sort` and `lane_ids` are separate and `kind` says which applies, so picking a sort does not destroy an order made by hand.
- **On or off is stored.** `is_active` is false when the user goes back to the board order, so a reload never changes what is on screen. Reset deletes the row.
- **It is private.** It is not broadcast, not recorded as a board event and never written to `Swimlane.position`. Admins get a count, never names.
- **Fields are named by id,** with the name saved beside it so a deleted field can still be named. The name of an admin-only field is not stored.
- **The board order last seen is stored,** because `BoardEvent` rows are pruned and cannot prove that nothing changed while the user was away.

**Yes, but:** when #2047 is built, a preset must not store a second lane order. It can point at My view or leave lane order out.

## If the owner prefers another option

For B, the 1.x contract keeps the `lane-view/` routes, so they would read and write the preset instead, and a data migration would move each row. The web app would not change.
