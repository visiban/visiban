---
title: Preview as a member
---

# Preview as a member

!!! info "New in 1.3"

Board admins can check what a member sees on the board, without signing in as them and without changing anything.

## Who can use it

Board admins, the board owner, and site admins with all-content access. Other members don't see the button.

## Starting a preview

Open **Board settings › Rules & limits** and choose **Preview as a member…** beside **Always show column rules**, or choose **Preview as a member…** from the board menu.

The list starts with **A member with default settings**, then the board's members, viewers and collaborators. Admins, the owner, site admins, all-content users and deactivated accounts aren't listed and can't be previewed.

## What the preview shows

The board renders at the lower of your role and theirs, so a viewer's preview has no move, edit or assign actions. Two of their own settings are applied because they change what they see here:

- **Column rules.** Whether each column's rules show. The board's **Always show column rules** lock wins; otherwise their own **Show column rules** switch decides; otherwise the site default applies (hidden).
- **Advanced filters.** Whether they keep the advanced filters open.

The banner names the deciding layer, for example:

> Previewing as Sam Kim. Column rules: shown, from Sam's own switch. Their own filters, links to other boards, stars and notifications are not shown. Nothing you do here is saved.

The cards and columns you see are your own view of the board. Their saved filters, stars, notifications and links to other boards are not read. The preview is read-only: nothing you do in it is saved. Choose **Exit preview** to return.

## Preview history

Each preview is recorded for the board's admins: who previewed whom, and when. Repeated previews of the same person by the same admin within 15 minutes share one entry. The previewed person is not notified.

Operators bound the history with `python manage.py prune_board_preview_logs` (default: keep 90 days; `--days`, `--dry-run`). It is an opt-in [scheduled job](../administration/scheduled-jobs.md): set `SCHEDULE_PRUNE_BOARD_PREVIEW_LOGS` (Compose scheduler) or `scheduledJobs.pruneBoardPreviewLogs.enabled` (Helm). Until it is scheduled, every entry is kept. The history is a narrow operational log: it has no configurable retention, export or SIEM feed, which belong to the enterprise audit log.

!!! note "Experimental in 1.3"
    `POST /api/v1/boards/{id}/preview/` and `GET /api/v1/boards/{id}/preview-history/` are experimental in 1.3 and may change in a minor release. See [Boards API](../api/boards.md).
