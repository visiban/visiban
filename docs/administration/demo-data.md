# Seed a demo board in one command

Run `python manage.py seed_demo_data` to populate a board with realistic fake data for local development, staging demos, and CI.

**Why it matters:** never point it at a database with real data. See the guard below.

**The big picture:** the command has three levels.

- **Default:** one "Visiban Demo Board" ([Overview](#overview)).
- **`--demo-site`:** [public demo content](#hosted-demo-instance).
- **Helm:** a [supported public deployment](#public-demo-mode-helm).

> **Warning: development and staging only.** The command is guarded against running when `DEBUG=False` without `--force`, but `--force` must never be used on a live database. Demo boards, demo users, and dummy cards are indistinguishable from real data at the database level — there is no `is_demo` flag and no automated cleanup. See [Cleaning up accidental seeding](#cleaning-up-accidental-seeding) if this happens.

## Overview

> **Changed in 1.2** — the board also belongs to a demo Group, and carries a custom field value, a file attachment, a `SavedFilter`, a group invite link, and a group label.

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
| `--export` | | Retired: the command refuses to run |

**Yes, but:**

- **`--reset-database`** needs both `--demo-site` and `--force`.
- **`--extra-boards`, `--aged-generations` and `--linked-boards`** require `--scale` above 1.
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

`--wipe` deletes the showcase boards before recreating them, including the Marketing Campaigns and Hiring Pipeline boards that older releases seeded. Each deleted board gets a `board.deleted` entry in the [change feed](../api/events.md), as an API delete does.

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

- **Stable URLs:** the reset restarts the id sequences and creates boards in a fixed order, so Sales Territory (Overlay) stays at `/boards/6`. Customer Implementation is id 11 and Platform Program id 12.
- **List order:** Sales Territory (Overlay) is listed first.
- **Content:** [What `--demo-site` seeds](../maintainers/demo-site-content.md) lists what each board shows, and the visitor's saved filters and notifications.
- **Fictional data:** every name, company and account is invented, and every link points at a `*.example.com` address that integrates with nothing.
- **Not seeded:** an MCP connection (the demo mints no tokens) and an Issue Board Lens board (it needs `GIT_LENS_ENABLED` and a live public repository).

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
- add or remove card relations; star or unstar a board; mark a notification read
- change their profile, password or preferences; mint personal access tokens
- register, request a password reset (so the demo cannot be used as an email relay), or use invites and groups
- connect a lens; import; or reach anything under the admin API

**Archive is hidden only in the UI.** The bulk toolbar, context menu, command palette and card panel do not offer Archive or Delete, but the server still permits archive.

The web app disables or hides refused controls up front with the reason ("This is a shared demo — …"). `DemoWriteBlockedToast` is the safety net for anything without that treatment: a warning in the [notification stack](../features/board.md#notifications) that stays up 8 seconds.

**The reset is containment, not a control.** On `DEMO_RESET_SCHEDULE` (hourly by default) the reset wipes the **whole database** and reseeds it, ending every session. Visitors are told on the login page and in the demo bar, warned five minutes before, and returned to the login page with a "demo was reset" notice.

## Public demo mode (Helm)

<span class="vb-version" title="Added in 1.2">1.2+</span>

The Helm chart is the supported way to run a public demo. Enable the `demo:` block, starting from `helm/visiban/values-demo.yaml`. It is **off by default**, and with it off `helm upgrade` changes nothing.

```bash
helm upgrade --install visiban-demo ./helm/visiban \
  --namespace visiban-demo --create-namespace \
  -f helm/visiban/values-demo.yaml \
  -f demo-secrets.yaml          # never committed: see the SECRETS block in values-demo.yaml
helm test visiban-demo -n visiban-demo --logs
```

!!! danger "Never on an instance with real data"
    The seed hook and the reset **empty every table** on every install, every upgrade and every scheduled run.

### Values

| Key | Default | Description |
|---|---|---|
| `demo.enabled` | `false` | Turns the demo on |
| `demo.loginHint.username` / `.password` | *(empty)* | The **published** visitor credential |
| `demo.adminPassword` | *(empty)* | The site admin's password, **never published** |
| `demo.memberPassword` | *(empty)* | The two member accounts' password |
| `demo.reset.enabled` | `true` | Renders the reset CronJob |
| `demo.reset.schedule` | `0 * * * *` | When to reset, always in UTC |
| `demo.reset.*` | | `startingDeadlineSeconds`, `activeDeadlineSeconds`, `backoffLimit`, `successfulJobsHistoryLimit`, `failedJobsHistoryLimit` |
| `demo.seed.*` | | `activeDeadlineSeconds` and `backoffLimit` of the seed hook |
| `demo.throttle.userRate` | *(empty)* | `DEMO_THROTTLE_USER_RATE` |
| `demo.resourceQuota.*` | off | A ResourceQuota and a LimitRange for the namespace |
| `backend.settings.numProxies` | *required, ≥ 1* | `NUM_PROXIES`, [the client-IP depth](configuration.md#reverse-proxies-and-the-client-ip) |

**Yes, but:**

- **`demo.enabled`:** renders `DEMO_MODE=true` on every backend container, plus the seed hook, reset CronJob, demo Secret, egress NetworkPolicy and demo `helm test`.
- **`demo.loginHint`:** both halves are required when the demo is on and refused when off. Username: letters, digits and `. _ @ + -`, not `admin`, `maya` or `jordan`. Password: 8 to 128 characters of letters, digits and `. _ @ + ~ ! * = : , ; ? -`.
- **`demo.adminPassword` and `demo.memberPassword`:** both are required and must differ from the published password.
- **`demo.reset.enabled=false`:** `DEMO_RESET_SCHEDULE` is rendered empty and the login page promises no reset.
- **`demo.reset.schedule`:** minute and hour fields only; the other three must be `*`. It also drives the visitor countdown.
- **`failedJobsHistoryLimit`:** at least 1, so a failed run stays visible.
- **`demo.throttle.userRate`:** every visitor shares the `user` throttle. `values-demo.yaml` sets `60000/hour` to protect the node, not to limit a visitor. `DEMO_USER_THROTTLE_RATE` is a deprecated alias.
- **`demo.resourceQuota`:** use it only in a namespace dedicated to the demo.
- **`numProxies`:** `values-demo.yaml` sets `2` for a Cloudflare Tunnel.

The chart **refuses to render** when:

- `loginHint` is set while the demo is off, or a `loginHint` half is missing or outside its character set
- SSO/OAuth or real SMTP is configured
- the media PVC is enabled
- `backend.settings.debug` is anything django-environ treats as true: `true`, `on`, `ok`, `y`, `yes`, or a nonzero integer string such as `1` or `-1`
- `networkPolicy.enabled` is off
- the bundled PostgreSQL or Valkey is replaced by an external one
- `backend.settings.numProxies` is unset or below `1`
- `backend.settings.allowUnsafeHosts` is `true` (a demo needs no catch-all or loopback `ALLOWED_HOSTS` entry)
- the schedule is one the backend cannot evaluate
- `demo.throttle.userRate` is malformed

### What the chart guarantees, and what it does not

- **The fence is the control.** `DEMO_MODE` reaches every container that imports Django settings, including init containers, seed and reset pods, and scheduled jobs.
- **`helm test` proves it after every deploy.** Through the frontend Service it signs in with the published credential (`200`), creates a board (`403` with `demo_read_only`), moves a seeded card (`200`), and checks that `site-config` publishes `demo_next_reset_at` only if the reset runs. It does not check anything in front of the frontend.
- **The reset is containment, not a control.** The seed hook (post-install and post-upgrade) and the CronJob (`concurrencyPolicy: Forbid`) run `migrate_with_lock`, then `seed_demo_data --force --wipe --demo-site --reset-database`.
- **A failed run** keeps its Job for `kubectl logs` and leaves the previous data up. It never fails readiness.
- **One attachment answers `404`.** Demo mode has no shared media volume, so the serving pod lacks the file the seed pod wrote.
- **Egress is denied at the pod.** A NetworkPolicy limits the backend, seed, reset and scheduled-job pods to DNS and the release's own PostgreSQL and Valkey. It is real only if your CNI enforces NetworkPolicy; [check it](../maintainers/demo-deploy.md#2-networkpolicy-is-enforced-on-the-node).

### Preconditions outside the chart

No values setting or CI job can verify these:

- **Expose only the frontend Service**, for example through a Cloudflare Tunnel public hostname. `values-demo.yaml` renders no Ingress.
- **Count your proxies.** Set `backend.settings.numProxies` to the real number of hops that append to `X-Forwarded-For`, including the chart's frontend nginx. The chart refuses a value below `1` but cannot know your depth.
- **Rate-limit per visitor in front of the host** (for example a Cloudflare IP rule): visitors share one account, so the `user` throttle cannot tell them apart.
- **The host must not run CI jobs.**
- **Kubernetes 1.27 or later**, for the CronJob `timeZone` field.

The runbook for try.visiban.com is [Hosted Demo](../maintainers/demo-deploy.md).

## Ask your own agent about the demo data

The hosted demo exposes no MCP and mints no tokens. On a local instance, follow [Ask Your Own Agent About the Demo Data](../features/mcp-demo-walkthrough.md) (read-only `mcp:read` token, generic demo board).

## Demo data and real data

Demo records carry no special marker: same fields, UID format and `archived_at` behavior as real ones. So:

- Archived demo cards show up beside real ones in any query on `archived_at`
- Seeded movement history sits in `CardMovement` beside real records
- Deleting a demo board cascades to its cards, movements, comments, swimlanes and labels (deleting one card keeps its movements); `demo1`–`demo5` persist
- The demo Group survives (`Board.group` is `on_delete=SET_NULL`): delete it too, or "Visiban Demo Workspace" is orphaned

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

## GitLab CI setup for automated demo refresh

The `seed-demo-data` GitLab CI job refreshes the demo board. It is manual-only, runs from `main` pipelines, and has no schedule. You need it only for a separate Compose-based demo environment; try.visiban.com uses [the Helm demo mode](../maintainers/demo-deploy.md). It needs three GitLab CI/CD variables.

### Required GitLab CI/CD variables

In your GitLab project, go to **Settings → CI/CD → Variables** and add the following. All three must be **Protected** and **Masked**, scoped to the `demo` environment.

| Variable | Description |
|---|---|
| `DEMO_SECRET_KEY` | Django secret key for the demo environment. Generate with: `python -c "import secrets; print(secrets.token_hex(50))"` |
| `DEMO_DATABASE_URL` | PostgreSQL connection string for the demo environment's database, e.g. `postgres://user:pass@host:5432/dbname` |
| `DEMO_REDIS_URL` | Valkey (or Redis-compatible) connection string for the demo environment, e.g. `redis://host:6379/0` |

!!! warning
    If any of these variables is missing or empty, the job fails immediately with `ImproperlyConfigured: DJANGO_SECRET_KEY must be set`. If you see this after clicking **Run** on the manual job in a `main` pipeline, check that all three are set and scoped to the `demo` environment in **Settings → CI/CD → Variables**.

### Optional: custom random seed

The job seeds randomness with today's date (`YYYYMMDD`), so each refresh varies but is reproducible within a day. To override it, set `SEED_VALUE` to any integer when triggering the job from the GitLab pipeline UI:

| Variable | Example value | Effect |
|---|---|---|
| `SEED_VALUE` | `42` | Uses seed 42 — same board layout every time |
| *(unset)* | — | Uses today's date — varies per run |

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
