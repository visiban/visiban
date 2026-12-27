# Work on Visiban

Set up the code, make a change, run the checks that match it, and open a merge request.

**Why it matters:** the development pages are detailed references, and this page says which one to open.

**Go deeper:** new here? Start with [Make your first contribution](first-contribution.md).

## Get running

| Page | Use it to |
|---|---|
| [Run from source](run-from-source.md) | Run the backend and frontend without Docker |
| [Local configuration](local-configuration.md) | Set local environment variables |
| [Testing](testing.md) | Pick and run the right test layer |

## Before you change something

| If you touch | Read |
|---|---|
| A database model | [Database migrations](database-migrations.md) |
| Sign-in, access or tokens | [Security invariants](security-invariants.md), [authorization entry points](authorization-entry-points.md) |
| Live updates | [WebSocket event contract](websocket-event-contract.md) |
| The card detail panel | [Card-detail extensions](card-detail-extensions.md) |
| Buttons, focus rings, menus, badges or empty states | [Style guide](style-guide.md) |

## CI

| Page | Covers |
|---|---|
| [CI/CD pipeline](ci-pipeline.md) | Jobs, and which security jobs block a merge |
| [Schema validation and fuzzing](schema-validation-ci.md) | API schema checks |
| [Accessibility scans](a11y-axe.md) | axe-core findings |
| [Upgrade drills](upgrade-drills.md) | Upgrade and PostgreSQL version tests |
| [Nightly load test](nightly-load-test.md) | Latency budgets |

How the system fits together: [architecture diagram](../architecture/diagram.md) and [system overview](../architecture/overview.md).
