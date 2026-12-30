/**
 * An input or textarea that shows a placeholder sets its color (#3585). The browser
 * default is under 4.5:1 on the light theme. The scan follows the identifiers in
 * `className` to their declarations (same file or a relative import).
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const SRC = resolve(__dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "test" ? [] : sources(p);
    return p.endsWith(".tsx") && !p.endsWith(".test.tsx") ? [p] : [];
  });
}

const parsed = new Map<string, ts.SourceFile>();
function parse(path: string): ts.SourceFile {
  let file = parsed.get(path);
  if (!file) {
    file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    parsed.set(path, file);
  }
  return file;
}

/** The text of `node` plus the text of every declaration it names, recursively. */
function expand(node: ts.Node, path: string, seen: Set<string>): string {
  let text = node.getText();
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n)) text += " " + declarationText(n.text, path, seen);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return text;
}

function declarationText(name: string, path: string, seen: Set<string>): string {
  const key = `${path}:${name}`;
  if (seen.has(key)) return "";
  seen.add(key);
  let out = "";
  const visit = (n: ts.Node) => {
    if ((ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name?.getText() === name) {
      const body = ts.isVariableDeclaration(n) ? n.initializer : n.body;
      if (body) out += expand(body, path, seen);
    } else if (ts.isImportSpecifier(n) && n.name.text === name) {
      const from = (n.parent.parent.parent.moduleSpecifier as ts.StringLiteral).text;
      const target = [".ts", ".tsx"].map((x) => resolve(dirname(path), from + x)).find((p) => existsSync(p));
      if (from.startsWith(".") && target) out += declarationText((n.propertyName ?? n.name).text, target, seen);
    }
    ts.forEachChild(n, visit);
  };
  visit(parse(path));
  return out;
}

const uncolored: string[] = [];
let checked = 0;
for (const path of sources(SRC)) {
  const visit = (n: ts.Node) => {
    if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && ["input", "textarea"].includes(n.tagName.getText())) {
      const attrs = n.attributes.properties.filter((a): a is ts.JsxAttribute => ts.isJsxAttribute(a));
      const attr = (name: string) => attrs.find((a) => a.name.getText() === name);
      if (attr("placeholder")) {
        checked += 1;
        const cls = attr("className")?.initializer;
        if (!cls || !/placeholder[-:]/.test(expand(cls, path, new Set()))) {
          const line = n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;
          uncolored.push(`${relative(SRC, path)}:${line}`);
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(parse(path));
}

describe("placeholder color (#3585)", () => {
  it("finds the inputs it is meant to check", () => {
    expect(checked).toBeGreaterThan(50);
  });

  it("every input and textarea with a placeholder sets its color", () => {
    expect(uncolored).toEqual([]);
  });
});
