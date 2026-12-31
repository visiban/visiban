/** The part of the analytics response the CSV export reads. */
interface AnalyticsCsvData {
  days: number;
  columns: string[];
  done_columns?: string[];
  swimlanes: {
    name: string;
    avg_days_per_column: Record<string, number | null>;
    age_avg_days_per_column?: Record<string, number | null>;
    throughput_avg_days_per_column?: Record<string, number | null>;
    deal_velocity_days: number | null;
    stalled_cards: unknown[];
  }[];
}

/**
 * One CSV field. Swimlane and column names are free text, so a name that
 * starts with a spreadsheet formula character gets an apostrophe in front, and a
 * field with a comma, quote, CR or LF is quoted per RFC 4180. Numbers are written
 * as they are, so a negative value is not altered.
 */
export function csvField(value: string | number): string {
  if (typeof value === "number") return String(value);
  const clean = /^'*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(clean) ? `"${clean.replace(/"/g, '""')}"` : clean;
}

/** The heatmap table as CSV text: one row per swimlane, done columns left out. */
export function buildAnalyticsCsv(data: AnalyticsCsvData, mode: "age" | "throughput"): string {
  const doneCols = new Set(data.done_columns ?? []);
  const cols = data.columns.filter(c => !doneCols.has(c));
  const modeLabel = mode === "age" ? "Current age" : `Throughput last ${data.days}d`;
  const header = ["Swimlane", ...cols.map(c => `${modeLabel} (${c}, days)`), "Velocity (days)", "Stalled cards"];
  const rows = data.swimlanes.map(sw => {
    const avgMap = mode === "age"
      ? (sw.age_avg_days_per_column ?? sw.avg_days_per_column)
      : (sw.throughput_avg_days_per_column ?? sw.avg_days_per_column);
    return [
      sw.name,
      ...cols.map(c => avgMap[c] ?? ""),
      sw.deal_velocity_days ?? "",
      sw.stalled_cards.length,
    ];
  });
  return [header, ...rows].map(r => r.map(field => csvField(field)).join(",")).join("\n");
}
