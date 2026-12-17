---
title: Get a fully populated board in seconds
description: Import a sample board to see Visiban with real columns, custom fields, history, and analytics already filled in.
sidebar:
  label: Sample boards
---

In the app, open **Import** on the Dashboard and pick a board under **Start from a sample** (see [How to import](#how-to-import)). You'll have a fully populated board in a few seconds.

**Why it matters:** An empty board teaches you nothing about analytics or history. Each sample has real columns, swimlanes, labels, and cards, plus typed custom fields, a full audit trail, and enough movement history to fill the analytics charts.

**The big picture:** The samples are a set of templates. The in-app gallery needs no download. The sections below are for importing the files yourself.

## Available samples

[//]: # "BEGIN sample-table: maintained by hand; mirrors the table in docs/getting-started/sample-boards.md, which export_sample_boards generates. MDX-safe marker, see SPIKE-FINDINGS.md"

| File | Board | Swimlane = | Cards | Highlights |
|------|-------|-----------|------:|-----------|
| `software_development.json` | Software Development | Squad | 79 | Story points, issue type, release, environments, merge request links, on-call per squad |
| `sales_overlay.json` | Sales Overlay | Account | 42 | Enterprise overlay coverage: AD, AE, SA, overlay AE/SA pods and services lead per account. Uses every custom field type and all 15 swimlane fields. One account is partly covered and one has no overlay coverage |
| `simple_kanban.json` | Simple Kanban | Team | 113 | Story points, sprint, GitLab merge request links |
| `sales_pipeline.json` | Sales Pipeline | Region | 114 | Deal value, forecast category, win probability, competitors |
| `product_roadmap.json` | Product Roadmap | Product area | 119 | RICE score, target quarter, platforms, GitHub issue links |
| `customer_support.json` | Customer Support | Customer account | 109 | Severity, SLA due, affected components, support plan per account |
| `customer_success.json` | Customer Success | Segment | 129 | Health score, ARR at stake, risk driver, products adopted |
| `project_delivery.json` | Project Delivery | Project | 119 | RAG status, percent complete, budget, sponsor per project |
| `content_production.json` | Content Production | Channel | 119 | Content type, publish date, word count, channels |
| `hiring_recruiting.json` | Hiring & Recruiting | Department | 118 | Level, source, interview loop, admin-only comp budget |
| `infra_devops.json` | Infrastructure & DevOps | System | 117 | Severity, environments, SLO and tier per system, merge request links |
| `legal_compliance.json` | Legal & Compliance | Practice area | 108 | Risk, deadline, jurisdictions, admin-only privilege note |

[//]: # "END sample-table"

## How to import

### From the app

<span class="vb-version" title="Added in 1.2">1.2+</span>

The sample gallery in the Import Board dialog:

1. Log in to your Visiban instance.
2. From the **Dashboard** (or a group page), click **Import**.
3. Under **Start from a sample**, click **Use this sample** on a card. **Show all** lists the rest.
4. Choose what to include (cards, labels, comments, checklists, history) and click **Import**. Use **Change** to go back and pick a different sample.

**How it works:**

- **It works offline.** The sample comes from your own Visiban server, so it matches your installed version and needs no internet access.
- **Dates move to today,** so the board doesn't open mostly overdue (see [Dates on import](#dates-on-import)).
- **The board is named "Imported: \<sample title\>".** A second import of the same sample gets a number.
- **Press Esc** while a sample is loading to cancel. If samples can't be loaded, the dialog says so, and you can retry or upload a file instead.

### From a file

1. Log in to your Visiban instance.
2. From the **Dashboard**, click **Import**.
3. Choose a `.json` file from `backend/boards/sample_boards/`.
4. Optionally untick what you don't want (cards, labels, comments, checklists, history). The board's columns, swimlanes, and custom field definitions are always imported.
5. The board is created with everything in the file, dated around today (see [Dates on import](#dates-on-import)).

**By the numbers:** Imports are limited to 10 per user per hour.

## Where to get the files

**The big picture:** The sample boards are `.json` files in [`backend/boards/sample_boards/`](https://gitlab.com/visiban/visiban/-/tree/main/backend/boards/sample_boards) in the Visiban repository. Each has a matching `.csv` file in [`sample-boards/`](https://gitlab.com/visiban/visiban/-/tree/main/sample-boards). A `manifest.json` next to the JSON files lists every sample.

**Installed with Docker Compose or Helm?** Download the files from [GitLab](https://gitlab.com/visiban/visiban/-/tree/main/backend/boards/sample_boards) or the [GitHub mirror](https://github.com/visiban/visiban/tree/main/backend/boards/sample_boards):

```bash
# One board
curl -LO https://gitlab.com/visiban/visiban/-/raw/main/backend/boards/sample_boards/sales_overlay.json

# All of them (sparse checkout of just the samples directory)
git clone --depth 1 --filter=blob:none --sparse https://gitlab.com/visiban/visiban.git
cd visiban && git sparse-checkout set backend/boards/sample_boards
```

**Match your version:** replace `main` with your release tag (for example `v1.2.0`). Every sample imports into the release it was published with, or into a later one.

**Working from a clone?** The JSON files are already on disk at `backend/boards/sample_boards/`, and the CSV files are at `sample-boards/`.

## Dates on import

Visiban moves a sample's dates so the board looks current. The CSV files are the exception.

:::note[Changed in 1.2]
Before #1949, only the in-app gallery moved a sample's dates. A sample file chosen from disk or downloaded with `curl` kept the dates it was generated with (around March 2026).
:::

**How it works:** The samples are generated around a fixed day, and each sample file records that day as its `date_anchor`. On import, Visiban moves every date in the board forward by the number of days between that anchor and today, keeping their spacing. That covers due dates, date custom fields, card creation, comments, moves, and history. It happens however the JSON reaches Visiban: the gallery, **Import** with a downloaded file, or an API upload.

**Yes, but:**

- **A board you exported yourself has no `date_anchor`,** so its dates always import as written.
- **The sample `.csv` files are not shifted.** A CSV import always keeps its dates as written, so a sample imported from CSV keeps the March 2026 dates it was generated with.

**In the Import Board dialog,** the **Dates** section appears when the file carries an anchor:

- **Move dates to today** is on by default. Untick it to import the dates exactly as written.
- **Adjust dates** opens a date field set to today. Pick an earlier day to date the board around it instead, for example to match a demo you ran last week. A day after today is refused, so imported history never lands after the import. The dialog sends the day only when you change it; otherwise the server uses today (UTC).

**From the API,** the same choices are the `shift_dates` and `shift_dates_to` import options; see [Date shifting](https://docs.visiban.com/latest/api/boards/#date-shifting).

:::tip[Who did what]
The samples name the users `demo1` through `demo3` as assignees and as the people behind each move and history entry.

- **Assignees** link to an account with one of those usernames only if it's visible to you. That means you, people who share a board or group with you, or members of the group you import into. Site administrators and users with all-content access see all active accounts. Inactive accounts are never linked. Otherwise cards are imported unassigned.
- **Moves and history entries** are always recorded under you, the importing user, with the sample's name kept beside yours ("imported, originally demo1"). See [Imported history](https://docs.visiban.com/latest/features/card-history/#imported-history).
- **Comments** are always imported as written by you, with the sample's name kept beside yours the same way.
:::

### The CSV files

Each template's `.csv` file uses the same layout as **Export → CSV**. Use it to look at the data in a spreadsheet, or to try the CSV importer.

**What CSV import restores:** each card's title, description, column, swimlane, priority, labels, due date, and weight. It also reads the `Custom:` and `Swimlane Custom:` columns, restoring card and swimlane custom field values as **text** fields. A CSV carries no field type, so import the JSON file to keep field types and choices.

**Yes, but:** CSV import doesn't restore movement history, comments, checklists, or block history.

## What each template includes

- **Typed custom fields on cards.** Six to eleven per template. Together the templates use every field type: number (with `$`, `%`, or unit formatting), dropdown and multi-select (with choice colors), date, URL, checkbox, and text. Sales Overlay uses all of them on one board. Two per template are pinned to the card face.
- **Swimlane fields.** Owner, budget, tier, and similar facts about each row, pinned to the row header. Some are admin-only and hidden from non-admin members.
- **Column limits.** WIP and weight limits on the busy columns. On each template one column is deliberately just over its limit, so you can see how that's flagged.
- **A full audit trail on every card.** Creation, assignments and reassignments, labels added and removed, priority escalations, due-date changes, renames, description edits, checklist items added, checked, unchecked, and deleted, and comments. Each entry has the user and time it happened, written in the same form the app writes it. So every label, assignee, and checked item on a card traces back to the entry that set it.
- **Block history on Simple Kanban.** Blocked and unblocked entries in the activity trail, two cards with a closed block, and one card that is still blocked.
- **Movement history.** Cards move through the workflow, sometimes skipping a stage or going back one. Backward moves carry a note explaining why. A card that ends in a lost outcome (Lost, Rejected, Denied) never passes through a winning one first. The heatmap and dwell-time charts are populated as soon as you import.
- **Archived cards.** Some finished cards are archived, the way a team clears its Done column.
- **Merge request and issue links.** The engineering boards link cards to fictional GitLab and GitHub URLs.
- **Done columns marked with `is_done`,** so analytics treat finished work correctly.

All people, companies, and links in the samples are fictional.

## Regenerating the samples (contributors)

**Watch out:** the samples are exported, not hand-written. Don't edit the JSON or CSV by hand: `SampleBoardDriftTests` in the backend suite re-exports them and fails if the committed files differ.

Every sample is also a board on the hosted demo (#2774). The demo board definitions are the one source: each sample is seeded from its definition, given its finished-card history, and exported through the same board exporter a user's export goes through.

| File | Contains |
|------|----------|
| `backend/boards/management/commands/_demo_site_gallery.py` | Every sample's board definition: its `gallery` entry (id, order, title, summary, highlights), columns, lanes, cards, fields, checklists and links. Sales Overlay is `SALES_OVERLAY` |
| `backend/boards/management/commands/_analytics_plan.py` | The finished-card history planner (#2759): lane profiles, finish dates, blocks and gate passes. `_analytics_history.py` writes its plans on every demo board, so the samples and the demo share one history path |
| `backend/boards/management/commands/_sample_export.py` | Seeds each sample's board, exports it, and builds the JSON, CSV, manifest and sample tables |

```bash
# From backend/, against a migrated database (the seeded boards are rolled back; nothing is kept)
python manage.py export_sample_boards          # write the samples, manifest and the tables above
python manage.py export_sample_boards --check  # fail if the committed files differ (what the tests run)
```

**What it writes:** the JSON files and `manifest.json` to `backend/boards/sample_boards/`, and the CSV files to `sample-boards/`. It also rewrites the sample table on this page and in `sample-boards/README.md`. It is the only writer of these files; the dates come from a fixed anchor (2026-03-15), so the output does not depend on the day you run it.
