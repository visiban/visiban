/**
 * The Analytics Overview's cap on each per-card list (#2429): scatter dots,
 * attention items, each throughput period's drill-down cards, and each
 * swimlane's stalled cards, and the heatmap's swimlane rows (#2548). Every count
 * and percentile is still computed from the whole set; only the lists shrink: on
 * a 12k-card board metrics/overview drops from about 7.8 MB to about 0.6 MB (raw
 * JSON), and on a 1,000-swimlane board the heatmap keeps 300 rows. The server also cuts the
 * Overview's wip_age samples to 170 when an integer limit is sent (#2848), and cuts each section's
 * card list to a byte budget so the whole Overview stays under 1 MiB (#2854), except on a board
 * whose columns alone fill it (#3023, an accepted limit). The charts
 * and the heatmap say when they show a sample. scripts/nightly_load_test.py mirrors this value (its self-test
 * fails on drift).
 *
 * Its own module so the many tests that mock `api/flowMetrics` need not stub it.
 */
export const OVERVIEW_LIST_LIMIT = 300;
