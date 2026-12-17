# Seed a demo board in one command

Run `python manage.py seed_demo_data` to populate a board with realistic fake data for local development, staging demos, and CI.

**Why it matters:** never point it at a database with real data. See the guard below.

**The big picture:** the command has three levels.

- **Default:** one "Visiban Demo Board" ([Overview](#overview)).
- **`--demo-site`:** [public demo content](#hosted-demo-instance).
- **Helm:** a [supported public deployment](demo-mode.md).

> **Warning: development and staging only.** The command is guarded against running when `DEBUG=False` without `--force`, but `--force` must never be used on a live database. Demo boards, demo users, and dummy cards are indistinguishable from real data at the database level — there is no `is_demo` flag and no automated cleanup. See [Cleaning up accidental seeding](#cleaning-up-accidental-seeding) if this happens.

## Overview

> **Changed in 1.2** — the board also belongs to a demo Group, and carries a custom field value, a file attachment, a `SavedFilter`, a group invite link (default seed only; `--demo-site` seeds none), and a group label.

It creates a "Visiban Demo Board":

- five columns, ten swimlanes, 122 cards, movement history, checklists, and comments
- a demo Group: `demo1` is its admin, and the non-owner demo users `demo2` to `demo5` are `MEMBER`s
- at least one row of every board- and group-scoped resource family
- one card authored by `demo2`, with its own attachment, comment, checklist item, and relation (used by the schema-fuzz CI job)

Card due dates count from the day the command runs (UTC), so a reseeded board does not drift into overdue. `--seed` keeps titles, layout and day offsets identical; only the calendar day moves.

## Running the command

```bash
# Create the demo board (skip if it already exists). Requires DEBUG=True or --force.
python manage.py seed_demo_data

# Wipe and recreate from scratch. Requires DEBUG=True or --force.
python manage.py seed_demo_data --wipe

# Run on a staging/CI environment where DEBUG=False
python manage.py seed_demo_data --force
python manage.py seed_demo_data --wipe --force

# Use a specific random seed instead of the command's built-in default
python manage.py seed_demo_data --wipe --force --seed 42
```

| Flag | Default | Effect |
|---|---|---|
| `--wipe` | off | Deletes the demo board and recreates it |
| `--force` | off | Overrides the `DEBUG=False` guard |
| `--seed N` | `42` | Sets the random seed |
| `--demo-site` | off | Adds the [hosted demo content](#hosted-demo-instance) |
| `--reset-database` | off | [Empties every table](#resetting-the-whole-database), then seeds |
| `--scale N` | `1` | Seeds a load-test board instead |
| `--extra-boards M` | `0` | Adds M small boards owned by `demo3` |
| `--with-notifications` | off | Adds unread notifications for `demo2` |
| `--aged-generations N` | `0` | Adds a separate board with N archived generations |
| `--linked-boards` | off | Adds the card-parent-link fixture |
| `--computed-values-board` | off | Adds the computed-values fixture: a 5,000-card board with the maximum 8 computed-value definitions (#2858) |
| `--share-link-board` | off | Adds the public share-link fixture: a 500-card board with movement history for every card (#3054) |
| `--move-preview-group` | off | Adds the group move-preview fixture: a group and subgroup with 4 boards of 2,500 cards, half assigned to members who lose access when the group moves (#3148) |
| `--export` | | Retired: the command refuses to run |

**Yes, but:**

- **`--reset-database`** needs both `--demo-site` and `--force`.
- **`--extra-boards`, `--aged-generations`, `--linked-boards`, `--computed-values-board`, `--share-link-board` and `--move-preview-group`** require `--scale` above 1.
- **`--export`:** the sample files come from `backend/boards/seed_data/generate_seed_data.py`.

!!! info "Large fixture for load testing"
    `--scale N` replicates the swimlane layout N times into a separate **"Visiban Load Test Board"**. `--extra-boards M` lets `demo3` access M+1 boards. This is CI-only: see [Nightly load test](../development/nightly-load-test.md).

## Production guard

Both the plain run and the `--wipe` flag raise an error if `DEBUG` is `False` and `--force` is not passed.

```
CommandError: Refusing to seed: DEBUG is False.
Pass --force to override (only safe on dedicated demo environments).
```

Use `--force` only on dedicated demo or staging environments — never against a live database:

```bash
# Allowed on staging where DEBUG=False
python manage.py seed_demo_data --force
python manage.py seed_demo_data --wipe --force
```

**Watch out:** do not expose `manage.py` on production servers in ways that allow arbitrary command execution, and keep `seed_demo_data` out of every production provisioning step.

## Demo user accounts

The seed command creates five user accounts with unusable passwords (they cannot log in via password auth):

| Username | Email |
|---|---|
| `demo1` | `demo1@visiban.example` |
| `demo2` | `demo2@visiban.example` |
| `demo3` | `demo3@visiban.example` |
| `demo4` | `demo4@visiban.example` |
| `demo5` | `demo5@visiban.example` |

**Yes, but:** the `@visiban.example` domain is deliberately not a real domain. To use demo accounts for OAuth testing, adjust these emails to match your OAuth provider's allowed domains.

## Hosted demo instance

<span class="vb-version" title="Added in 1.2">1.2+</span>

`seed_demo_data --demo-site` additionally seeds the content a public demo (such as try.visiban.com) needs. Without the flag the command behaves as described above.

```bash
python manage.py seed_demo_data --force --wipe --demo-site
```

`--wipe` deletes the showcase boards before recreating them, including the Marketing Campaigns and Hiring Pipeline boards that older releases seeded. A board is deleted only if its name matches one of these and the demo `admin` account owns it, so another user's board with the same name (for example, Team Board) is kept, and the demo board is seeded alongside it. Any board with one of these names that `admin` owns is deleted, whoever created its content. The command also wipes the main demo board by name, as it does without `--demo-site`. Each deleted board gets a `board.deleted` entry in the [change feed](../api/events.md), as an API delete does.

The flag also seeds an "Acme Co" group tree (four subgroups that hold the showcase boards; see [Group tree](../maintainers/demo-site-content.md#group-tree)). `--wipe` deletes that tree too, but only the one the demo `admin` owns; another user's group of the same name is kept.

### Boards

| Board | Swimlane is a… |
|---|---|
| **Software Team** | service area |
| **Property Management** | property |
| **Construction** | project |
| **Sales Territory** | account |
| **Sales Territory (Overlay)** | account, from the [Sales Overlay sample](../getting-started/sample-boards.md) |
| **Content Moderation** | content queue |
| **Logistics Exceptions** | shipment |
| **Product Roadmap (Trello import)** | one lane, via the [Trello importer](../features/trello-import.md) |
| **Simple Kanban** | one lane (Team), four columns |
| **Customer Implementation** | child board of Sales Territory (Overlay) |
| **Platform Program** | parent board of Software Team |
| **Rollout Waves** | rollout wave (batches of customer sites cut over together) |
| **Software Development** | squad; also the gallery's [Software Development sample](../getting-started/sample-boards.md) |
| **Legal & Compliance** | practice area; also the gallery's Legal & Compliance sample |
| **Team Board** | team or workstream; also the gallery's Simple Kanban sample (not the one-lane Simple Kanban above) |
| **Sales Pipeline** | region; also the gallery's Sales Pipeline sample |
| **Customer Support** | customer account; also the gallery's Customer Support sample |
| **Customer Success** | segment; also the gallery's Customer Success sample |
| **Project Delivery** | project; also the gallery's Project Delivery sample |
| **Content Production** | channel; also the gallery's Content Production sample |
| **Hiring & Recruiting** | department; also the gallery's Hiring & Recruiting sample |
| **Infrastructure & DevOps** | system; also the gallery's Infrastructure & DevOps sample |
| **Product Roadmap** | product area; also the gallery's Product Roadmap sample |

- **Stable URLs:** the reset restarts the id sequences and creates boards in a fixed order, so Sales Territory (Overlay) stays at `/boards/6`. Customer Implementation is id 11, Platform Program id 12, Rollout Waves id 13, Software Development id 14, Legal & Compliance id 15, Team Board id 16, then Sales Pipeline 17, Customer Support 18, Customer Success 19, Project Delivery 20, Content Production 21, Hiring & Recruiting 22, Infrastructure & DevOps 23 and Product Roadmap 24. Boards that are also gallery samples are appended after Rollout Waves, so no earlier id moves.
- **List order:** Sales Territory (Overlay) is listed first.
- **Content:** [What `--demo-site` seeds](../maintainers/demo-site-content.md) lists what each board shows, and the visitor's saved filters and notifications.
- **Fictional data:** every name, company and account is invented, and every link points at a `*.example.com` address that integrates with nothing.
- **Not seeded:** an MCP connection (the demo mints no tokens) and an Issue Board Lens board (it needs `GIT_LENS_ENABLED` and a live public repository).

### Gallery sample exporter

The [import gallery's samples](../getting-started/sample-boards.md) are moving from `boards/seed_data/generate_seed_data.py` to the demo boards (#2774). A demo board definition that carries a `gallery` entry (`id`, `order`, `title`, `summary`, `swimlane_theme`, `highlights`) is seeded on its own, dated from the fixed anchor `2026-03-15`, exported through the real board exporter and written as a sample (JSON, CSV, manifest entry and the generated docs tables).

- **Exported from a demo board:** `software_development`, `legal_compliance`, `simple_kanban`, `sales_pipeline`, `product_roadmap`, `customer_support`, `customer_success`, `project_delivery`, `content_production`, `hiring_recruiting` and `infra_devops`, defined in `boards/management/commands/_demo_site_gallery.py`. The first two are seeded on the demo site under those names; `simple_kanban` is seeded as **Team Board** and exported under its gallery title, Simple Kanban. Their archived Analytics history comes from the demo seed's history path, like every other demo board.
- **Still generated:** `sales_overlay` only. The generator still builds the exported ones (so the random stream the later templates draw from does not change) but no longer writes their files or manifest entries; the list is `PORTED` in `generate_seed_data.py`.

```bash
cd backend
python manage.py export_sample_boards           # rewrite the sample files
python manage.py export_sample_boards --check   # fail if a committed file differs
python manage.py export_sample_boards --force   # where DEBUG=False (CI, staging)
```

- **Development and CI only.** Like `seed_demo_data`, the command (`--check` included) refuses to run when `DEBUG` is `False` unless `--force` is passed. The export seeds the demo boards and accounts into the database it runs against, and the seeder re-applies the passwords of any existing `admin`, `maya`, `jordan` and `visitor` accounts before the rollback undoes it, so never point it at a live database.
- An exported sample ships placeholder users from `demo1` to `demo5`; the demo accounts are renamed in every user field and `@mention`, and no real email address is written.
- No database id reaches a sample: the CSV `Card ID` column numbers the cards 1 to N in export order, so the files are the same whatever the database already holds.
- The export runs in a transaction that is rolled back, so it leaves nothing in the database it runs against.
- `SampleBoardDriftTests` runs `--check` (marked `slow`, so it runs in `backend-test-slow`, which fires on MRs that change the exporter, the demo board definitions, the committed samples under `backend/boards/sample_boards/` and `sample-boards/` (its `README.md` included) or the gallery page `docs/getting-started/sample-boards.md`). It catches a change to a demo board that carries a `gallery` entry, to the exporter or to the seed history helpers that is committed without re-exporting.
- **Remaining work** (#2774):
    - The exporter still borrows `render_docs_table`, `render_readme_table` and `splice_table` from `generate_seed_data.py`. They must move into the exporter (or a shared module) before `boards/seed_data/` is deleted.
    - Ports still to come (1): `sales_overlay` (today the Sales Territory (Overlay) board is imported from its generated sample). It is converted into a `_demo_site_gallery.py` spec, added to `PORTED`, and re-exported.
    - The spec seeder writes open and closed blocks, limit overrides, next actions, checklist item assignees and due dates, dimension plans and custom-field-change activity rows (the optional `blocks`, `overrides`, `next_actions`, `checklist_plans`, `dimension_plans` and `custom_field_changes` keys).
    - `customer_success` is ported. Its sample was trimmed by 3 cards (Cascade Consulting, Frontier Retail and Horizon Aerospace; 129 to 126) so that `test_it_is_the_largest_board_on_the_site` still passes. That test counts every card including archived history (Sales Territory (Overlay) 287, Customer Success 286). Exempting gallery boards from the test instead is an open owner decision on #2774.
    - After the last port, `boards/seed_data/` is deleted. Until then the generator still writes `sales_overlay.json`.

### Accounts

- The **published visitor** (`DEMO_LOGIN_USERNAME`, default `visitor`; `DEMO_LOGIN_PASSWORD`): a plain MEMBER on every seeded board, never a site admin, board admin or moderator.
- A site **admin** (`admin`; `DEMO_ADMIN_PASSWORD`, **never published**) that owns the seeded boards.
- Two members, `maya` and `jordan` (`DEMO_MEMBER_PASSWORD`).

While `DEMO_MODE` is on, the visitor may also edit cards other people created (the admin owns every seeded card), and the server permits archiving them. The exception is read from the setting at request time, so it ends when `DEMO_MODE` is turned off.

The command also turns file uploads off and sets registration to **closed**.

Passwords come only from the environment and are re-applied on every run. A re-seed also revokes an existing account's personal access tokens and DRF auth token.

**The command refuses to run when:**

- `DEMO_MODE=true` is not set, or `DEMO_LOGIN_PASSWORD`, `DEMO_ADMIN_PASSWORD` or `DEMO_MEMBER_PASSWORD` is missing
- the admin password equals the published one
- `DEMO_LOGIN_USERNAME` names another seeded account
- it is combined with `--scale`

**Onboarding tour:** every run marks it **completed** for the published visitor, because the fence refuses the save that finishing it makes. The unpublished accounts get it again on their first login after each reset.

### Resetting the whole database

```bash
python manage.py seed_demo_data --force --wipe --demo-site --reset-database
```

!!! danger "This empties every table"
    `--reset-database` runs Django's `flush`, then seeds. It is valid only with
    `--demo-site`, which refuses to run unless `DEMO_MODE=true`, so it cannot empty the
    database of a normal install.

The Helm chart's seed hook and hourly reset CronJob run exactly this command. A per-board `--wipe` is not enough for a public demo: it leaves sessions (visitors stay signed in), rows that deleting a board does not reach (`BoardEvent.board_id` is deliberately not a foreign key), and anything a visitor created elsewhere. After the flush the command re-applies the Sites domain from `SITE_DOMAIN`.

See [Demo mode](configuration.md#demo-mode) for the settings.

### Threat model

A public demo publishes a working login: whatever that account can do, anyone can do to every other visitor. Role is no protection, since any authenticated caller can create a board and be its ADMIN. [Why the demo is a deployment mode](../architecture/decisions.md#public-demo-mode).

- **The write fence:** with `DEMO_MODE=true`, `DemoModeMiddleware` refuses every request that is not `GET`, `HEAD` or `OPTIONS` (`TRACE` and unknown verbs too) unless it is on a short, pinned allowlist.
- **Who it applies to:** **every caller**, site admins and anonymous clients included.
- **What it covers:** `/api/v1/`, `/accounts/`, `/admin/`, and `/mcp` (every MCP write tool).
- **No lockout for the visitor:** `DEMO_LOGIN_USERNAME`, by username or email, skips the [account lockout](../architecture/deployment.md#rate-limiting) (5 failed passwords, 5 minutes). The per-IP throttle still applies, and other accounts keep the lockout.

A refusal is `403` with a stable body:

```json
{"code": "demo_read_only", "detail": "This is a shared demo — this change can't be saved here. ..."}
```

**What a visitor can do** (within normal board permissions):

- sign in and out, and watch live updates
- create, edit (custom-field values included), move and restore cards (restore from the **Archived** tab of the Activity drawer)
- add, tick and remove checklist items

Each move is recorded in the card's History.

**What a visitor cannot do:**

- create, rename or delete boards, columns, swimlanes, labels or custom fields
- delete cards, comments or attachments; comment; upload attachments
- add or remove card relations; star or unstar a board or group; mark a notification read
- change their profile, password or preferences; mint personal access tokens
- register, request a password reset (so the demo cannot be used as an email relay), or create, join, leave, star or change groups (group pages are read-only)
- connect a lens; import; or reach anything under the admin API

**Archive is hidden only in the UI.** The bulk toolbar, context menu, command palette and card panel do not offer Archive or Delete, but the server still permits archive.

The web app disables or hides refused controls up front with the reason ("This is a shared demo — …"). `DemoWriteBlockedToast` is the safety net for anything without that treatment: a warning in the [notification stack](../features/cards.md#notifications) that stays up 8 seconds.

**The reset is containment, not a control.** On `DEMO_RESET_SCHEDULE` (hourly by default) the reset wipes the **whole database** and reseeds it, ending every session. Visitors are told on the login page and in the demo bar, warned five minutes before, and returned to the login page with a "demo was reset" notice.

<a id="values"></a>
<a id="what-the-chart-guarantees-and-what-it-does-not"></a>
<a id="preconditions-outside-the-chart"></a>

## Public demo mode (Helm)

The Helm chart is the supported way to run a public demo. Install command, values, render refusals, guarantees, and preconditions are in [Public demo mode](demo-mode.md). It **empties every table**, so never point it at real data.

## Ask your own agent about the demo data

The hosted demo exposes no MCP and mints no tokens. On a local instance, follow [Ask Your Own Agent About the Demo Data](../features/mcp-demo-walkthrough.md) (read-only `mcp:read` token, generic demo board).

## Demo data and real data

Demo records carry no special marker: same fields, UID format and `archived_at` behavior as real ones. So:

- Archived demo cards show up beside real ones in any query on `archived_at`
- Seeded movement history sits in `CardMovement` beside real records
- Deleting a demo board cascades to its cards, movements, comments, swimlanes and labels (deleting one card keeps its movements); `demo1`–`demo5` persist
- The default seed's demo Group survives (`Board.group` is `on_delete=SET_NULL`): delete it too, or "Visiban Demo Workspace" is orphaned. (`--demo-site --wipe` does delete its own Acme Co tree.)

## Cleaning up accidental seeding

If `seed_demo_data` is run against a production database by mistake:

```python
# In a Django shell (python manage.py shell)
from boards.models import Board
from groups.models import Group
Board.objects.filter(name="Visiban Demo Board").delete()
Group.objects.filter(name="Visiban Demo Workspace").delete()
```

The board delete cascades to everything on the board; the Group delete removes its invite links and group labels. Neither removes the demo users:

```python
from accounts.models import User
User.objects.filter(username__in=["demo1", "demo2", "demo3", "demo4", "demo5"]).delete()
```

Run both steps inside a transaction if you want to roll back on failure:

```python
from django.db import transaction
with transaction.atomic():
    from boards.models import Board
    from accounts.models import User
    Board.objects.filter(name="Visiban Demo Board").delete()
    User.objects.filter(username__startswith="demo", email__endswith="@visiban.example").delete()
```

<a id="gitlab-ci-setup-for-automated-demo-refresh"></a><a id="required-gitlab-cicd-variables"></a><a id="optional-custom-random-seed"></a>

Setting up the `seed-demo-data` CI job is maintainer work: see [GitLab CI setup for automated demo refresh](../maintainers/demo-site-content.md#gitlab-ci-setup-for-automated-demo-refresh).

## Import files and test data

To simulate an import (automation testing, template validation), post a JSON or CSV file in the board export's format to `POST /api/v1/boards/import/`:

- **All objects receive fresh UIDs:** any `uid` in the file is ignored
- **Imported records are not tagged as test data:** no provenance marker
- **Column, swimlane, and label names drive the import:** duplicates merge, and a card's `column` and `swimlane` must match a name in the `columns`/`swimlanes` arrays

**Watch out:** clean up test data yourself by deleting the board; there is no bulk delete by source file.

### Identifying test boards in development

Use a name prefix such as `TEST: My Board`, sent in the import request's `name` field, which is used exactly as given. A prefix only in the file's `name` lands behind the default `Imported: ` prefix (`Imported: TEST: My Board`), and this filter misses it:

```python
Board.objects.filter(name__startswith="TEST:").delete()
```

**Yes, but:** nothing enforces the prefix.
