import ts from 'typescript'

/**
 * Finds the JSX renders that look like a name a person can type, and why their box could refuse to shrink (#2883).
 *
 * `body` sets `overflow-wrap: break-word`, so a long name wraps wherever its box has a width. Four things stop
 * that, because `break-word` does not lower an element's min-content width: `white-space: nowrap`; the name as a
 * bare string in a flex box; an item of a flex row or a grid with no floor (`min-w-*`), or one that may not shrink;
 * and a box sized by its own content (an inline-flex chip, a button, a legend, a child of an `items-start` column, a
 * table cell) with no cap. A floor is not a cap: `min-w-0` on a content-sized box does nothing. This walks from the
 * name to the component's root and reports the first one.
 *
 * It reads classes, by words, one file at a time, and never computes a width. It cannot see: a box in a parent
 * component (a root box is taken for a child of a plain block, and so is the child of a component with no class,
 * unless it carries `flex-1` or `grow`); which arm of a class condition applies (both are read at once, and a site
 * gets one verdict); a breakpoint, beyond `sm:flex-row sm:items-*` and a `max-sm:` cap paired with an `sm:` one; a track or box wider than its container; a name
 * under a word it does not know (`{noun}`, `{reason}`); a `text` or `value` from another file that is not a bare
 * string in a flex box; JSX returned by a helper function; or a class that comes from a function.
 */
export interface NameSite { file: string; line: number; expression: string; verdict: Verdict; at: string }
export type Verdict = 'wraps' | 'clips' | 'scrolls' | 'hidden' | 'native' | 'nowrap' | 'bare' | 'flex-item' | 'shrink-to-fit' | 'table-cell'

/** The verdicts that push a long name out of its box. */
export const UNSAFE: ReadonlySet<Verdict> = new Set(['nowrap', 'bare', 'flex-item', 'shrink-to-fit', 'table-cell'])

const NAME_PROPERTY = /(^|_)(name|title|label|username|filename)$|(Name|Title|Label)$|^(message|children|owner|subtitle|heading|content|stateText|displayText)$/
const NAME_CALL = /(Name|Names|NameOf|nameOf|namesOf|NamesOf|Label|Title|RequirementLine|NeedsLine|ColumnLine)$|^(hl|joinNames)$/
/** Labels the app writes itself: buttons, counts, dates, levels. None can hold a name. */
const APP_COPY = /^(submit|save|cancel|busy|action|primary|button|apply|sort|pending|step|fold|section|override|level|fieldType|days|date|dateTime|lastRun|choiceColor|healthComputed|forecastChip|forecastFull|laneBlocked|laneTotal|phoneHidden|parents|moreParents|compactRow|rowDone)Label$/

/** Names for any text (`status.text`, `value`): they carry a name when what they were built from does. */
const ANY_TEXT = /^(text|value)$|(Text|Value|User)$/

/** What each variable and object key of the file was built from: `const user = card.created_by.name`, `{ text: `${d.name}: ...` }`. */
export type Origins = Map<string, ts.Expression[]>
function originsOf(source: ts.SourceFile): Origins {
  const origins: Origins = new Map()
  const add = (name: string, e: ts.Expression) => origins.set(name, [...(origins.get(name) ?? []), e])
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) add(node.name.text, node.initializer)
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) add(`.${node.name.text}`, node.initializer)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return origins
}

/** Whether an expression carries a name: a name-like property, variable or helper, anywhere it feeds the text. */
function carriesName(e: ts.Expression, origins: Origins, seen: ReadonlySet<string> = new Set()): boolean {
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return carriesName(e.expression, origins, seen)
  if (ts.isPropertyAccessExpression(e) || ts.isIdentifier(e)) {
    const word = ts.isIdentifier(e) ? e.text : e.name.text
    if (APP_COPY.test(word)) return false
    if (NAME_PROPERTY.test(word)) return true
    const key = ts.isIdentifier(e) ? word : `.${word}`
    if (!ANY_TEXT.test(word) || seen.has(key)) return false
    return (origins.get(key) ?? []).some((o) => textLeaves(o).some((l) => carriesName(l, origins, new Set([...seen, key]))))
  }
  if (ts.isTemplateExpression(e)) return e.templateSpans.some((s) => textLeaves(s.expression).some((l) => carriesName(l, origins, seen)))
  if (ts.isCallExpression(e)) {
    const callee = ts.isPropertyAccessExpression(e.expression) ? e.expression.name.text : e.expression.getText()
    if (NAME_CALL.test(callee)) return !APP_COPY.test(callee)
    // `names.join(", ")`, `a.name.trim()`, `fields.map((f) => f.name).join(", ")`
    if (!ts.isPropertyAccessExpression(e.expression)) return false
    return /\b\w*[nN]ames?\b|\.(label|title)\b/.test(e.expression.expression.getText()) && /^(join|trim|slice)$/.test(callee)
  }
  return false
}

/** `status.text` or a `text` prop whose origin is another file: it may be a name, so it only has to stand in a box of its own. */
function mayCarryName(e: ts.Expression, origins: Origins): boolean {
  const word = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : ''
  return ANY_TEXT.test(word) && !origins.has(ts.isIdentifier(e) ? word : `.${word}`)
}

/** The expressions that can become the text of `e`: both arms of a condition, the right of `&&`, and so on. */
function textLeaves(e: ts.Expression): ts.Expression[] {
  if (ts.isParenthesizedExpression(e)) return textLeaves(e.expression)
  if (ts.isConditionalExpression(e)) return [...textLeaves(e.whenTrue), ...textLeaves(e.whenFalse)]
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return textLeaves(e.right)
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.PlusToken) {
      return [...textLeaves(e.left), ...textLeaves(e.right)]
    }
  }
  return [e]
}

/** Whether the text comes from a list written in the source: `TABS.map((t) => t.label)`, `([["a", "Any"]] as const).map(...)`. */
function isAppCopy(leaf: ts.Expression): boolean {
  let root: ts.Expression = leaf
  while (ts.isPropertyAccessExpression(root)) root = root.expression
  if (!ts.isIdentifier(root)) return false
  const name = root.text
  for (let n: ts.Node = leaf; n.parent; n = n.parent) {
    if (!ts.isArrowFunction(n) || !n.parameters.some((p) => p.name.getText().split(/\W+/).includes(name))) continue
    return ts.isCallExpression(n.parent) && ts.isPropertyAccessExpression(n.parent.expression)
      && /^(\(*\[|\(?[A-Z][A-Z0-9]*_?[A-Z0-9_]+\b)/.test(n.parent.expression.expression.getText())
  }
  return false
}

interface Box { tag: string; cls: string }

/** Variables that hold elements (`const title = <button>...`), and each place the file renders them: `{title}`. */
function elementConstants(source: ts.SourceFile): Map<string, ts.Node[]> {
  const names = new Map<string, ts.Node[]>()
  const holdsElement = (e: ts.Expression): boolean => textLeaves(e).some((l) => ts.isJsxElement(l) || ts.isJsxFragment(l) || ts.isJsxSelfClosingElement(l))
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && holdsElement(node.initializer)) names.set(node.name.text, [])
    ts.forEachChild(node, visit)
  }
  visit(source)
  const uses = (node: ts.Node) => {
    if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      for (const leaf of textLeaves(node.expression)) names.get(leaf.getText())?.push(node)
    }
    ts.forEachChild(node, uses)
  }
  uses(source)
  return names
}

/** Class constants of the file (`const rowClass = "..."`), so `className={rowClass}` reads as its classes. */
function classConstants(source: ts.SourceFile): Map<string, string> {
  const constants = new Map<string, string>()
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
      && (ts.isStringLiteralLike(node.initializer) || ts.isTemplateExpression(node.initializer) || ts.isConditionalExpression(node.initializer))) {
      constants.set(node.name.text, node.initializer.getText())
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return constants
}

/** The boxes from `node` to the component's root, once per place it renders: JSX held in a variable goes on where `{title}` stands. */
function boxesAbove(node: ts.Node, constants: Map<string, string>, elements: Map<string, ts.Node[]>, seen: ReadonlySet<string> = new Set()): Box[][] {
  const boxes: Box[] = []
  const expand = (cls: string) => cls.replace(/\$\{(\w+)\}|^\{(\w+)\}$/g, (all, a, b) => constants.get(a ?? b) ?? all)
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && !seen.has(n.name.text) && elements.get(n.name.text)?.length) {
      const name = n.name.text
      return elements.get(name)!.flatMap((use) => boxesAbove(use, constants, elements, new Set([...seen, name]))).map((outer) => [...boxes, ...outer])
    }
    if (!ts.isJsxElement(n)) continue
    const open = n.openingElement
    const attribute = (name: string) => open.attributes.properties
      .find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name)?.initializer?.getText() ?? ''
    const cls = expand(expand(attribute('className')))
    // An inline width bounds the box as a `w-*` class does.
    boxes.push({ tag: open.tagName.getText(), cls: /\b(maxW|w)idth\b/.test(attribute('style')) ? `${cls} w-[style]` : cls })
  }
  return [boxes]
}

/** The class names in `cls`, without their variants: `max-sm:min-w-0` reads as `min-w-0`. */
const classNames = (cls: string) => cls.split(/[\s"'`{}]+/).map((c) => c.replace(/^(?:[\w-]*(?:\[[^\]]*\])?:)+/, ''))
const has = (cls: string, name: RegExp) => classNames(cls).some((c) => name.test(c))
const isFlex = (b: Box) => has(b.cls, /^(inline-)?flex$/)
const isRow = (b: Box) => isFlex(b) && !has(b.cls, /^flex-col(-reverse)?$/)
const isGrid = (b: Box) => has(b.cls, /^(inline-)?grid$/) && !/minmax\(0/.test(b.cls) && !has(b.cls, /^grid-cols-\d+$/)
const CAPPED = /^(max-w-(?!full|none|max|fit|min)|w-(?!fit|max|auto|full|min)|inset-x-|inset-0$)/
/** A `w-*` or `max-w-*` wider than a 320px phone with its margins holds nothing there. A `calc(100vw...)`, `min(...)` or `%` follows the screen. */
const PHONE = 288
const NAMED_WIDTH: Record<string, number> = { xs: 320, sm: 384, md: 448, lg: 512, xl: 576, prose: 520, '2xl': 672, '3xl': 768, '4xl': 896, '5xl': 1024, '6xl': 1152, '7xl': 1280 }
function widerThanPhone(c: string): boolean {
  const size = /^(?:max-)?w-(?:\[([\d.]+)(px|rem|ch)\]|([\d.]+)|(\w+))$/.exec(c)
  if (!size) return false
  const [, custom, unit, step, word] = size
  if (custom) return Number(custom) * (unit === 'rem' ? 16 : unit === 'ch' ? 8 : 1) > PHONE
  return (step ? Number(step) * 4 : NAMED_WIDTH[word] ?? 0) > PHONE
}
/** As `has`, but a class that starts at a breakpoint (`sm:max-w-xs`) does not count: it leaves a phone uncovered. */
const holds = (b: Box, name: RegExp) => b.cls.split(/[\s"'`{}]+/).some((c) => name.test(c) && !widerThanPhone(c))
/** A floor for an item of a flex row or a grid: a width of its own, or leave to go below min-content. */
const bounded = (b: Box) => holds(b, /^(min-w-(?!max|fit|min)|max-w-|w-(?!fit|max|auto)|size-|inset-x-|inset-0$|overflow-)/)
/**
 * A cap for a box sized by its own content. `min-w-0` and `overflow-hidden` are not one: they lower the automatic
 * minimum of a flex item, and a content-sized box has none. It is as wide as its longest word until a maximum stops it.
 */
const CAP = /^(max-w-(?!none|max|fit|min)|w-(?!fit|max|auto|min)|size-|inset-x-|inset-0$)/
/** A cap that holds below `sm` and another from `sm` up cover every width between them. */
const cappedAt = (b: Box, variant: string) => b.cls.split(/[\s"'`{}]+/).some((c) => c.startsWith(variant) && CAP.test(c.slice(variant.length)))
const capped = (b: Box) => holds(b, CAP)
  || (has(b.cls, /^left-(\d|\[)/) && has(b.cls, /^right-(\d|\[)/))
  || (cappedAt(b, 'max-sm:') && cappedAt(b, 'sm:'))
const isColumn = (b: Box) => isFlex(b) && !isRow(b)
/**
 * Whether a flex column carries `items-start` or the like, which stops it stretching its children. One that starts at
 * a breakpoint where the box turns into a row (`flex-col sm:flex-row sm:items-center`) aligns the row, not the column.
 */
function alignsColumn(parent: Box): boolean {
  const tokens = parent.cls.split(/[\s"'`{}]+/)
  return tokens.some((c) => {
    const align = /^((?:[\w-]*(?:\[[^\]]*\])?:)*)items-(start|center|end|baseline)$/.exec(c)
    return align !== null && !tokens.includes(`${align[1]}flex-row`)
  })
}
/**
 * Whether the box takes its width from its content and not from its parent: out of flow, an inline box, a button, a
 * legend, or a child of a flex column that does not stretch it. An item of a flex row or a grid is sized by that
 * row instead, so it needs the floor and not the cap. A parent in another file (or a component with no class) is
 * taken for a block, unless the box says it is a flex item itself (`flex-1`, `grow`).
 */
function contentSized(box: Box, parent: Box | undefined): boolean {
  if (has(box.cls, /^(absolute|fixed)$/) || box.tag === 'legend') return true
  if (parent && (isRow(parent) || isGrid(parent))) return false
  const ownWidth = has(box.cls, /^(w-fit|self-(start|center|end|baseline)|justify-self-(start|center|end))$/)
  if (parent && isColumn(parent)) {
    if (has(box.cls, /^self-stretch$/)) return false
    return ownWidth || has(box.cls, /^m[xlr]-auto$/) || alignsColumn(parent)
  }
  const known = parent && (!/^[A-Z]/.test(parent.tag) || parent.cls !== '')
  if (!known && has(box.cls, /^(flex-1|flex-auto|grow)$/)) return false
  // Auto margins stop a flex column from stretching its child, and the column may be in another file (`<main>`).
  const page = !parent && has(box.cls, /^m[xlr]-auto$/) && classNames(box.cls).some((c) => /^max-w-/.test(c))
  return page || ownWidth || box.tag === 'button' || has(box.cls, /^(inline-flex|inline-block|inline-grid)$/)
}

/** Why a name inside `boxes` (innermost first) could not wrap, or how it does. */
export function verdictFor(all: Box[]): [Verdict, string] {
  const boxes = all.filter((b) => !has(b.cls, /^contents$/))
  const label = (b: Box) => `<${b.tag} ${b.cls.replace(/\s+/g, ' ').slice(0, 90)}>`
  if (boxes.some((b) => has(b.cls, /^sr-only$/))) return ['hidden', '']
  if (boxes.some((b) => /^(option|title|text|tspan)$/.test(b.tag))) return ['native', '']
  const spacing = boxes.find((b) => has(b.cls, /^(truncate$|line-clamp-|whitespace-)/))
  // Inside a strip that scrolls sideways on purpose, the whole name is there to scroll to, unless it first leaves
  // a card drawn inside the strip.
  const strip = boxes.findIndex((b) => has(b.cls, /^overflow-x-auto$/))
  const inCard = (i: number) => boxes.slice(i + 1, strip).some((b) => has(b.cls, /^border$/))
  const unsafe = (verdict: Verdict, i: number): [Verdict, string] => strip >= i && (verdict === 'nowrap' || !inCard(i)) ? ['scrolls', label(boxes[strip])] : [verdict, label(boxes[i])]
  // A clip needs a width from outside as much as a wrap does: `<button><span className="truncate">` is as wide as the
  // whole name. So the walk goes on from the clipping box, which counts as an item with a floor (`overflow: hidden`).
  if (spacing && has(spacing.cls, /^(truncate$|line-clamp-)/)) {
    const outside = walk(boxes.indexOf(spacing), true)
    return outside && UNSAFE.has(outside[0]) ? outside : ['clips', label(spacing)]
  }
  if (spacing && has(spacing.cls, /^whitespace-nowrap$/)) return unsafe('nowrap', boxes.indexOf(spacing))
  const breaking = boxes.find((b) => /break-words|break-all|overflow-wrap:anywhere|break-normal/.test(b.cls))
  if (breaking && /break-all|overflow-wrap:anywhere/.test(breaking.cls)) return ['wraps', label(breaking)]
  if (boxes[0] && (isRow(boxes[0]) || isGrid(boxes[0]))) return unsafe('bare', 0)
  return walk(0, false) ?? ['wraps', '']

  /** The first box from `from` outward that the name's width escapes through, or the box that caps it. */
  function walk(from: number, clipped: boolean): [Verdict, string] | undefined {
  for (let i = from; i < boxes.length; i++) {
    const box = boxes[i], parent = boxes[i + 1]
    if (/^(td|th)$/.test(box.tag)) {
      if (bounded(box) || boxes.slice(i).some((b) => b.tag === 'table' && has(b.cls, /^table-fixed$/))) continue
      return unsafe('table-cell', i)
    }
    if (/^[A-Z]/.test(box.tag) && !/^(Link|NavLink)$/.test(box.tag) && !box.cls) continue
    // A definite width or maximum caps the min-content width of every box around it too.
    if (holds(box, CAPPED)) return ['wraps', label(box)]
    // Asked before the floor: a floor does not cap a box that is as wide as its content.
    if (contentSized(box, parent) && !capped(box)) return unsafe('shrink-to-fit', i)
    const item = parent && (isRow(parent) || isGrid(parent))
    // An item that may not shrink keeps its content's width whatever its floor.
    if (item && has(box.cls, /^(shrink-0|flex-shrink-0|flex-none)$/) && !capped(box)) return unsafe('flex-item', i)
    if (bounded(box) || (clipped && i === from)) continue
    if (item) return unsafe('flex-item', i)
  }
  return undefined
  }
}

export function nameSites(file: string, text: string): NameSite[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const constants = classConstants(source)
  const elements = elementConstants(source)
  const origins = originsOf(source)
  const sites: NameSite[] = []
  const visit = (node: ts.Node) => {
    if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      for (const leaf of textLeaves(node.expression).filter((e) => !isAppCopy(e) && !elements.has(e.getText()))) {
        const named = carriesName(leaf, origins)
        if (!named && !mayCarryName(leaf, origins)) continue
        // Rendered in more than one place, the worst one counts.
        const verdicts = boxesAbove(node, constants, elements).map((boxes) => verdictFor(boxes))
        const [verdict, at] = verdicts.find(([v]) => UNSAFE.has(v)) ?? verdicts[0]
        if (!named && verdict !== 'bare') continue
        sites.push({ file, line: source.getLineAndCharacterOfPosition(leaf.getStart()).line + 1, expression: leaf.getText().replace(/\s+/g, ' '), verdict, at })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return sites
}
