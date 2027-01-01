# ADR 0015: Charting approach for the flow-metrics dashboard

| | |
|---|---|
| **Status** | Accepted (2026-11-02, #2028). Follows the #448 architect review of 2026-11-01. Consumers: #448 (flow-metrics dashboard) and #1774 (a `series` panel type for `extension_panels`). A later change of mind is recorded as a dated note below the record, never as a silent rewrite. |
| **Date** | 2026-11-02 |
| **Issues** | #2028, #448, #1774 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**Decision:** charts are **hand-rolled SVG React components built on one shared chart primitive**, with no chart library. The frontend has none today (`frontend/package.json` lists no charting dependency, and the analytics heatmap is a table). #448 needs four charts: a cycle-time scatter with p50/p85/p95 lines, a weekly throughput run chart, a cumulative flow diagram and an aging-WIP chart. They are axes, marks, lines and areas over data the server has already computed, which is small enough to own. The primitive supplies the scales, axes, direct labels, hit targets and the data-table fallback once, so each chart supplies only its marks.

**Why it matters:** the charts must follow the color tokens in `frontend/CLAUDE.md` in light and dark themes and read without color alone. Owning the SVG makes those two requirements ordinary code in our own components. With a library they are overrides of its styling and its accessibility output.

**Rejected:** a small charting dependency, which would be faster to build. It adds a runtime dependency and its bundle weight as a new charting dependency, needs the `dependency` review (license, CVEs, transitive packages and bundle size), and would have to be themed from CSS custom properties to match the slate tokens in both themes. No `dependency` review was run, because no dependency is added. *What would change this:* a chart type the primitive cannot reasonably draw, for example zoom or brushing, or interactive behavior that costs more to own than a dependency costs to carry. That is a new record, with the `dependency` review attached.

## Requirements on the shared primitive

These bind #448 and #1774 alike. They are requirements, not a component design: layout and interaction belong to #448's `ux-design` pass.

- **Color is never the only carrier of meaning.** Each series or band is also identified by a direct label at the line or area, not only a legend. Adjacent bands, as in the cumulative flow diagram's one-hue alpha steps, are told apart by 1px separators plus those direct labels, and that counts as the non-color carrier for bands. Where series overlap and cannot be told apart that way (lines, points), add a second encoding: line dash, a fill pattern or a mark shape. The CFD bottleneck column keeps the hatched fill in #448's design. A reader who cannot tell the colors apart can still tell the series apart.
- **Every chart has a text alternative.** The `<svg>` is `role="img"` with an `aria-label` that states the headline reading, and the same data is available as a table (`<table>` with real headers) that the user can toggle into view, so sighted keyboard users get it too, not only screen reader users. Interactive drill-down marks (a card, a day's cards) are real buttons or links with an accessible name and are not nested inside a `role="img"` element, because `img` has presentational children and assistive technology may not reach them. How they are laid out alongside the image is left to #448's `ux-design`.
- **Theming uses the existing tokens.** Strokes, fills, axes and text come from the `frontend/CLAUDE.md` tokens (`text-fg*`, `border-line*`, `bg-surface`, `bg-canvas`, `primary-emphasis`, the status tokens) through `currentColor` or the CSS custom properties. Those properties hold bare color triples, so they are used as `rgb(var(--…))`, as existing code does (for example `ActivityTabPanel.tsx`). No hex values and no `gray`. Both themes are checked against the contrast notes in `frontend/CLAUDE.md`, including its warning that `fg-muted` and `fg-faint` fall below AA as text, so axis ticks and labels use a token that passes. Lines, points and separators need at least 3:1 against `bg-surface` in both themes. Alpha band fills are exempt from that figure, and their exact values are left to #448's `ux-design`.
- **Motion respects the reduced-motion rule.** Any transition on a chart carries `motion-reduce:` fallbacks, as the other decorative animation does.
- **Percentiles come from the server.** In percentile responses the primitive draws what the API returns and never recomputes a percentile. A `null` percentile is drawn as an absent line with a visible note that there are too few cards, not as zero, and the note names no number. `sample_size` is shown on the chart where the response has one. This applies to the percentile responses defined in [Percentiles and sample size](0014-flow-metric-definitions.md#percentiles-and-sample-size); the other charts' data handling is left to #448. This section changes no text of that record.
- **Cycle time is a scatter with p50/p85/p95 lines.** One point is one completed card. A bucket histogram hides the tail that p85 and p95 exist to show. A histogram can be added later over the same endpoint without a new decision.

## The #1774 series panel

**In scope.** The shared primitive is built so that #1774's `series` panel type renders through it, next to the existing `stats` and `table` types in `frontend/src/components/Board/parseExtensionPanels.ts` and `ExtensionPanels.tsx`. #1774 adds the panel type and its parser validation. This record fixes only that the renderer is the shared primitive, so an extension's chart gets the same labels, text alternative, tokens and theme behavior as the dashboard. Payloads stay data-only, as `ExtensionPanels.tsx` already requires (no class, color, style or link comes from the payload), so the OSS renderer owns patterns, labels and drill-down. #1774 decides the panel's payload shape. Extension payloads are untrusted input, so that parser validates them the way it does for `table`.

## Not decided here

- **Edition of the flow charts (resolved).** The owner ruled on 2026-11-02 (#1750) that the cumulative flow diagram, the CFD bottleneck highlight and the other #448 charts are OSS; see [Analytics (split)](../architecture/open-core-boundary.md#analytics-split). Extension panels still render in the Summary tab (see `docs/api/board-analytics.md`), not in #448's Analytics grid. This record does not change the open-core boundary.
- **The chart components' layout and interaction.** That is #448's `ux-design` pass, bound by the requirements above.

> **Note (2026-12-13, #3145):** a `series` panel whose chart frame is narrower than 360px drops direct labels; the legend, dash pattern and mark shape identify each series.
