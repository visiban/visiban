# ADR 0014: Flow metric definitions

| | |
|---|---|
| **Status** | Accepted (2026-11-01, #1532). A later change of mind is recorded as a dated note below the record, as [ADR 0009](../adr/0009-django-allauth-headless.md) does, and never as a silent rewrite. Consumers: #448 (metrics dashboard), #458 (per-swimlane cycle time), #459 (bottleneck overlay), #1100 (forecasting), #1151 (MCP flow tools). |
| **Date** | 2026-11-01 |
| **Issues** | #1532, #448, #458, #459, #1100, #1151 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; that migration changed only the links.

**Decision:** every flow metric is computed from `CardMovement` by one service module (`boards/services/flow_metrics.py`, built by #448), using the [flow metric definitions](../development/flow-metric-definitions.md). REST, MCP and the Summary and Analytics views call that service. There is one exception: #459's live overlay (see [Bottleneck overlay](../development/flow-metric-definitions.md#bottleneck-overlay-459)) computes its medians in the browser, from a value the server derives by these rules. A card's time in its current column is not its lead time, and without one written definition the charts would disagree with each other.

**Why it matters:** the same card must give the same number on every chart, in every API response, and in every agent answer. The definitions also say what each number leaves out, so nobody has to reverse-engineer it from a chart.

**Not decided here:** whether these metrics, or the charts built on them, are OSS or Enterprise. That was ruled separately on 2026-11-02 (#1750): the #448 charts are OSS, as recorded in [Analytics (split)](../architecture/open-core-boundary.md#analytics-split). This record only fixes what the numbers mean, wherever they ship.

## Choices this record fixes

- **Lead time** runs from the card's creation to its first entry into a done column. **Cycle time** starts at the first move out of the creation column, not at the first movement, which is creation and would measure lead time under another name.
- **The first completion is the anchor.** Reopening a card does not rewrite a past period's throughput or percentiles.
- **Blocked time is inside the elapsed durations** and is also reported as its own metric. A block never counts while the card is in a done column (amended, #2775).
- **Percentiles** are p50, p85 and p95 by the nearest-rank method, and are withheld when the sample is too small. The live bottleneck overlay has no sample floor.
- **Time is elapsed calendar time in UTC.** Business days and viewer-local buckets were rejected.
- **No exclusion is silent.** Duration responses report the sample size and how many cards were left out for incomplete history.

## Consequences

- A rule that changes here changes the service, the definition strings in API responses and the user docs together.
- Cards without complete history (for example from a CSV or Trello import) are left out of some metrics, and the responses say how many.

## Where the rules are

The full specification is [Flow metric definitions](../development/flow-metric-definitions.md). The section headings this record used to carry:

- <a id="terms"></a>[Terms](../development/flow-metric-definitions.md#terms)
- <a id="the-metrics"></a>[The metrics](../development/flow-metric-definitions.md#the-metrics)
- <a id="reopened-cards"></a>[Reopened cards](../development/flow-metric-definitions.md#reopened-cards)
- <a id="edge-cases"></a>[Edge cases](../development/flow-metric-definitions.md#edge-cases)
- <a id="missing-history"></a>[Missing history](../development/flow-metric-definitions.md#missing-history)
- <a id="blocked-time"></a>[Blocked time](../development/flow-metric-definitions.md#blocked-time)
- <a id="percentiles-and-sample-size"></a>[Percentiles and sample size](../development/flow-metric-definitions.md#percentiles-and-sample-size)
- <a id="bottleneck-overlay-459"></a>[Bottleneck overlay (#459)](../development/flow-metric-definitions.md#bottleneck-overlay-459)
- <a id="time-zones-windows-and-business-days"></a>[Time zones, windows and business days](../development/flow-metric-definitions.md#time-zones-windows-and-business-days)
- <a id="cumulative-flow"></a>[Cumulative flow](../development/flow-metric-definitions.md#cumulative-flow)
- <a id="response-shapes-for-448-458-1100-and-1151"></a>[Response shapes (for #448, #458, #1100 and #1151)](../development/flow-metric-definitions.md#response-shapes-for-448-458-1100-and-1151)
- <a id="column-flow-starts-blocked-range-and-needs-attention-2260"></a>[Column flow, starts, blocked range and needs attention (#2260)](../development/flow-metric-definitions.md#column-flow-starts-blocked-range-and-needs-attention-2260)
- <a id="swimlane-comparison-2266"></a>[Swimlane comparison (#2266)](../development/flow-metric-definitions.md#swimlane-comparison-2266)
- <a id="where-current-code-disagrees"></a>[Where current code disagrees](../development/flow-metric-definitions.md#where-current-code-disagrees)
- <a id="changes-handed-to-448"></a>[Changes handed to #448](../development/flow-metric-definitions.md#changes-handed-to-448)

Note (2026-12-26, #3405): the specification moved to [Flow metric definitions](../development/flow-metric-definitions.md); this record is now a summary. Later options: #2050 (opt-in commitment point), #2051 (board time zone).
