---
title: Preview as a member
---

# Preview as a member

!!! info "New in 1.3"

Board admins can check what a member sees on the board, without signing in as them and without changing anything.

## Who can use it

Board admins, the board owner, and site admins with all-content access. Other members don't see the button.

## Starting a preview

Open **Board settings › Rules & limits** and choose **Preview as a member…** at the top of the tab, or choose **Preview as a member…** from the board menu.

The list starts with **A member with default settings**, then the board's members, viewers and collaborators. Admins, the owner, site admins and deactivated accounts aren't listed and can't be previewed. Site admins also don't see all-content users in the list; for other board admins, an all-content user on the member list appears and is previewed by the role listed there.

## What the preview shows

The board is shown read-only: no move, edit, assign, archive or other change is offered, from the card menu, card details, keyboard shortcuts or the command palette, and nothing you change on the board is saved. The controls in the board header are off as well: health status opens read-only, the star can't be toggled and the board can't be renamed. Your own saved filters still load, but you can't save a new one or delete one until you exit.

Your own view settings are the one thing that is still saved, because they belong to you and not to the board: collapsed or hidden columns and lanes, column widths, card density, view presets and whether Advanced filters is open.

The banner reports one of their own settings, because it changes what they see here: whether column rules show for them. A board-wide lock wins; otherwise their own **Show column rules** switch decides; otherwise the site default applies (hidden). The banner names the deciding layer, for example:

> Previewing as Sam Kim. Column rules: shown, from Sam's own switch. Their own filters, links to other boards, stars and notifications are not shown. Nothing you change on this board is saved; your own view settings still are.

In 1.3 the preview reports this setting but does not yet apply it: the board keeps your own column-rules and Filters layout. Applying their column rules and their Filters state to the preview follows in a later release.

The cards and columns you see are your own view of the board. Their saved filters, stars, notifications and links to other boards are not read.

The preview is read-only: nothing you change on the board is saved. Choose **Exit preview** to return.

## Preview history

Each preview is recorded for the board's admins: who previewed whom, and when. Repeated previews of the same person by the same admin within 15 minutes share one entry. The previewed person is not notified.

Operators bound the history with `python manage.py prune_board_preview_logs` (default: keep 90 days; `--days`, `--dry-run`). It is an opt-in [scheduled job](../administration/scheduled-jobs.md): set `SCHEDULE_PRUNE_BOARD_PREVIEW_LOGS` (Compose scheduler) or `scheduledJobs.pruneBoardPreviewLogs.enabled` (Helm). Until it is scheduled, every entry is kept.

The history is a narrow operational log: it has no configurable retention, export or SIEM feed, which belong to the enterprise audit log.

!!! note "Experimental in 1.3"
    `POST /api/v1/boards/{id}/preview/` and `GET /api/v1/boards/{id}/preview-history/` are experimental in 1.3 and may change in a minor release. See [Boards API](../api/board-export.md#post-apiv1boardsidpreview).
