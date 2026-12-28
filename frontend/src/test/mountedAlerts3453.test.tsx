// @vitest-environment node
// #3453: a live region that arrives already filled is not reliably announced. This fails on a `role="alert"`
// element that is itself the branch of `&&` or `?:`, or that sits inside one whose condition names an error.
// An element under an early-returning `if` counts the same way.
// Keep the element mounted and fill it (frontend/ui-conventions/status-and-feedback.md, "Errors are announced").
// Limit: it reads one function's JSX. A component that is itself mounted only once the message exists (the
// caller holds the condition), or a form that opens with the message already set, is not found.
import { describe, it, expect } from "vitest";
import ts from "typescript";
import fs from "node:fs";
import path from "node:path";

const SRC = path.resolve(__dirname, "..");

/** Each entry: how many such alerts the file holds, and why they stay. Lower the count as they are fixed. */
const LOAD = "a load-failure view that replaces the content it failed to load; needs a live region lifted above that branch (#3453 remainder)";
const ALLOWED: Record<string, { count: number; reason: string }> = {
  "components/Admin/BoardInvitesTab.tsx": { count: 1, reason: LOAD },
  "components/Admin/EmailSettingsSection.tsx": { count: 1, reason: LOAD },
  "components/Admin/LegacyTokensTab.tsx": { count: 1, reason: LOAD },
  "components/Board/BoardSettingsWebhooksTab.tsx": { count: 2, reason: "one load-failure view (#3453 remainder); one keyed by the refusal count on purpose, so each refusal mounts and is announced again" },
  "components/Board/BoardTimelineView.tsx": { count: 1, reason: LOAD },
  "components/Board/ChildrenModeView.tsx": { count: 1, reason: LOAD },
  "components/Board/ColumnSettingsDialog.tsx": { count: 1, reason: "a standing explanation that the dialog opens with, since the board did not load it (#3453 remainder)" },
  "components/Board/ComputedValueListSection.tsx": { count: 1, reason: LOAD },
  "components/Board/MovementHistoryView.tsx": { count: 2, reason: "one slot mounts with the Export button (board capability), then fills; the other is a load-failure view (#3453 remainder)" },
  "components/Board/RelationsView.tsx": { count: 1, reason: LOAD },
  "components/Board/SummaryView.tsx": { count: 1, reason: LOAD },
  "components/Board/flowMetrics/AnalyticsOverview.tsx": { count: 1, reason: "unmounted while retrying so a repeat failure is announced (#2786); needs separate work (#3453 remainder)" },
  "components/Board/flowMetrics/AnalyticsSwimlanes.tsx": { count: 1, reason: LOAD },
  "components/Board/flowMetrics/FlowDrillDrawer.tsx": { count: 2, reason: LOAD },
  "components/Board/flowMetrics/FlowSection.tsx": { count: 1, reason: "false positive: the slot is mounted while the analytics load, then filled" },
  "components/Card/ActivityTabPanel.tsx": { count: 1, reason: LOAD },
  "components/Card/AddChildDialog.tsx": { count: 4, reason: "one load-failure view and three standing explanations that arrive with the form; whether those should be alerts is separate work (#3453 remainder)" },
  "components/Card/CardChildrenTab.tsx": { count: 1, reason: LOAD },
  "components/Card/ImageViewer.tsx": { count: 1, reason: LOAD },
  "components/Card/NextActionPanel.tsx": { count: 1, reason: LOAD },
  "components/Group/InviteLinkPanel.tsx": { count: 2, reason: LOAD },
  "components/Group/MoveGroupDialog.tsx": { count: 2, reason: LOAD },
  "components/SectionErrorBoundary.tsx": { count: 1, reason: "replaces a section that crashed while rendering (#3453 remainder)" },
  "pages/GroupDetail.tsx": { count: 1, reason: LOAD },
  "pages/NeedsReassignmentPage.tsx": { count: 2, reason: LOAD },
};

const hasAlertRole = (n: ts.JsxOpeningElement | ts.JsxSelfClosingElement) =>
  n.attributes.properties.some(
    (a) => ts.isJsxAttribute(a) && a.name.getText() === "role" && !!a.initializer && ts.isStringLiteral(a.initializer) && a.initializer.text === "alert",
  );

function mountsWithMessage(element: ts.Node): boolean {
  let node = element;
  let direct = true;
  while (node.parent && !ts.isFunctionLike(node.parent)) {
    const parent = node.parent;
    let condition: string | null = null;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && parent.right === node) condition = parent.left.getText();
    // The other branch of an outer error condition is where the healthy content lives, so only a direct branch counts there.
    if (ts.isConditionalExpression(parent) && parent.condition !== node && (direct || parent.whenTrue === node)) condition = parent.condition.getText();
    // An early `if (…) return <… role="alert">` mounts with its message too.
    if (ts.isIfStatement(parent) && parent.expression !== node) condition = parent.expression.getText();
    if (condition !== null && (direct || /err|fail|broken/i.test(condition.replace(/![\w.?]+/g, "")))) return true;
    if (ts.isJsxElement(parent) || ts.isJsxFragment(parent)) direct = false;
    node = parent;
  }
  return false;
}

export function findMounted(source: string, name = "x.tsx"): number[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  const visit = (n: ts.Node) => {
    if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && hasAlertRole(n)) {
      if (mountsWithMessage(ts.isJsxOpeningElement(n) ? n.parent : n)) lines.push(file.getLineAndCharacterOfPosition(n.getStart()).line + 1);
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return lines;
}

const tsxFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name === "test" ? [] : tsxFiles(path.join(dir, e.name));
    return e.name.endsWith(".tsx") ? [path.join(dir, e.name)] : [];
  });

describe("role=alert elements stay mounted (#3453)", () => {
  it.each([
    ['<div>{error && <p role="alert">{error}</p>}</div>', 1],
    ['<div>{error ? <p role="alert">{error}</p> : <p>hint</p>}</div>', 1],
    ['<div>{failed && (<div><p role="alert">Failed.</p></div>)}</div>', 1],
    ['<div>{open && (<div><p role="alert">{error}</p></div>)}</div>', 0],
    ['<p role="alert">{error}</p>', 0],
  ])("reads %s", (jsx, count) => {
    expect(findMounted(`const A = () => (${jsx});`)).toHaveLength(count);
  });

  it.each([
    ['if (failed) return <p role="alert">Failed.</p>;', 1],
    ['if (status === "error") { return <div><p role="alert">Failed.</p></div>; }', 1],
    ['if (!open) return <div><p role="alert">{error}</p></div>;', 0],
  ])("reads an early return: %s", (body, count) => {
    expect(findMounted(`function A() { ${body} return null; }`)).toHaveLength(count);
  });

  it("finds no unlisted one", () => {
    const found: Record<string, number> = {};
    const where: string[] = [];
    for (const f of tsxFiles(SRC)) {
      const rel = path.relative(SRC, f);
      const lines = findMounted(fs.readFileSync(f, "utf8"), rel);
      if (lines.length) {
        found[rel] = lines.length;
        where.push(`${rel}:${lines.join(",")}`);
      }
    }
    const expected = Object.fromEntries(Object.entries(ALLOWED).map(([k, v]) => [k, v.count]));
    expect(found, where.join("\n")).toEqual(expected);
  }, 60_000);
});
