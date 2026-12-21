# Marketing screenshots

Deterministic product screenshots for the marketing site, docs, and pitch deck (#1039).
This is opt-in tooling: `playwright.config.ts` ignores `e2e/marketing/`, so these specs
never run in the regular E2E suite or in CI.

Every API call is answered from `fixtures.ts` (no backend or dev database needed), the
clock is pinned, animations are disabled, and the viewport is 1440x900 at 2x, so the
content is the same on any machine on any day. The app uses system fonts, so pixels differ
across operating systems; byte-identical PNGs are guaranteed only on the same OS and
browser build.

## Run it

```bash
cd frontend
npm run dev                  # terminal 1: serves http://localhost:5173
npm run shots:marketing      # terminal 2
```

Eleven PNGs are written to `~/Downloads`:

| File | Surface |
|---|---|
| `visiban-01-dashboard.png` | Dashboard: groups, favorite boards, my boards |
| `visiban-02-board.png` | Board: customer swimlanes across pipeline columns, each card linked to its opportunity |
| `visiban-03-card-detail.png` | Card drawer, Comments and history tab (all event types) |
| `visiban-04-group-settings.png` | Group settings |
| `visiban-05-share-board.png` | Public read-only share page |
| `visiban-06-admin.png` | Site admin, Users tab (currently fails on main too; see #3326) |
| `visiban-07-account-pipeline.png` | Account Pipeline board: one lane per account, opportunities as cards with their execution progress |
| `visiban-08-opportunity-execution.png` | Account Pipeline in Children mode: each opportunity's execution cards on the onboarding board |
| `visiban-09-analytics-overview.png` | Analytics Overview on the onboarding board: bottleneck, cycle time, throughput, WIP, blocked time |
| `visiban-10-analytics-flow.png` | Analytics, "Where is work stuck?": how work flows between columns and where the time goes |
| `visiban-11-analytics-aging-blocked.png` | Analytics: cumulative flow, WIP age, block reasons, and the cards that need attention |

### Environment overrides

| Variable | Default | Purpose |
|---|---|---|
| `MARKETING_BASE_URL` | `http://localhost:5173` | Dev server origin. Under `scripts/wt`, use `http://localhost:$WT_E2E_PORT` and start the server with `npm run dev -- --port $WT_E2E_PORT`. |
| `MARKETING_SHOTS_DIR` | `~/Downloads` | Output directory. |
| `MARKETING_DEBUG` | unset | Set to `1` to log API requests that no fixture answered. |

## Add a shot

1. Add any new fixture data to `fixtures.ts`, typed with the interfaces from `src/types`
   so `npx tsc -p tsconfig.e2e.json --noEmit` flags drift. Derive dates from `CLOCK`; never
   use `new Date()`.
2. If the page calls an endpoint `mockApi()` in `marketing-shots.spec.ts` does not answer,
   add a branch for it (run with `MARKETING_DEBUG=1` to find it).
3. Add a `test('NN — Name', ...)` that navigates, waits for a visible landmark, and calls
   `shoot(page, 'NN-name')`.
4. Update the table above.

Keep the story consistent: one agency, many customer accounts, one shared pipeline. No
lorem ipsum. The account → opportunity → execution hierarchy is two boards: the Account
Pipeline (one lane per account, one card per opportunity) is the parent of the Customer
Onboarding Pipeline, whose cards are each opportunity's execution work. A card's `parent`,
an opportunity's `children_rollup` and the Children mode payload are all derived from
`OPPORTUNITY_SPECS` in `fixtures.ts`, so they cannot disagree. The Analytics numbers are
derived from the finished-project samples there too; the Analytics shots never show
forecasting.
