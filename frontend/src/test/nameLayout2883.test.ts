import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { nameSites, UNSAFE, type NameSite, type Verdict } from './nameLayoutScan'

// #2883: every render the scan can recognize as a name wraps, clips with another way to read it, or scrolls on
// purpose. What it cannot recognize is listed in nameLayoutScan.ts; the *-2883 e2e specs measure real pages.
// `truncatedNames2747.test.ts` owns the names that clip; this owns the ones that could run out of their box.
const sources = import.meta.glob(['../**/*.tsx', '!../test/**', '!../styleguide/**'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const css = readFileSync('src/index.css', 'utf8') // from disk: Vitest stubs CSS imports

/** What to do about each verdict; the failure message prints it. */
const FIX: Partial<Record<Verdict, string>> = {
  nowrap: 'drop `whitespace-nowrap`',
  bare: 'a bare string in a flex box cannot shrink: put it in a `<span className="min-w-0">`',
  'flex-item': 'add `min-w-0` (`min-w-[8ch]` beside a sibling that keeps its own width)',
  'shrink-to-fit': 'add `max-w-full`: this box is as wide as its longest word',
  'table-cell': 'wrap the name in a `<div className="min-w-[9rem] [overflow-wrap:anywhere]">`, or in a `max-w-*` block',
}

// Sites that look like a name to the scan and are safe as they are. Each count is exact.
const ALLOWED: Record<string, [count: number, reason: string]> = {
  // Elements, not text: the scan reads the name where it is written.
  'App.tsx': [1, 'page content'],
  'components/Board/FilterBar.tsx': [1, 'the control beside a field label'],
  'components/Board/SortableChoiceList.tsx': [1, 'the choice row'],
  'components/Card/CardCompactRow.tsx': [1, 'the owner avatar'],
  'components/Layout/OverflowMenu.tsx': [1, 'the menu heading; ColumnHeader wraps its name'],
  // A name that does not wrap, on purpose.
  'components/Board/SwimlaneValues.tsx': [1, 'the desktop band keeps each value on one line and wraps between values; a label holds 24 characters at most (`LABEL_MAX_LENGTH`). On a phone and in the shared board lane panel the value wraps inside itself (the same site: the class is a condition)'],
  'components/Card/CardItem.tsx': [7, 'a choice on the card face (2): ChoiceBadge cuts it with the field in full in Card detail; a number; a due date; day counts (2); the lead line, on one line only in Dense, which clips it'],
  'components/Common/SingleSelectDropdown.tsx': [1, 'a caller that passes `labelClassName` truncates; opening lists the options'],
  'components/Auth/ProviderButtons.tsx': [2, 'the sign-in provider name, set in the server configuration'],
  'pages/SettingsPage.tsx': [1, 'a sign-in provider name; the prompt is capped from `sm` up and fills the column below it'],
  // App copy, numbers and dates.
  'components/Admin/UserActionsSheet.tsx': [1, 'action'],
  'components/Board/BoardSettingsModal.tsx': [1, 'share link setting'],
  'components/Board/BoardSettingsStalenessSection.tsx': [1, 'state tag'],
  'components/Board/BoardView.tsx': [2, 'view tab; a built-in preset name'],
  'components/Board/SampleGallery.tsx': [1, 'use-sample button'],
  'components/Card/RichTextEditor.tsx': [1, 'toolbar button icon'],
  'components/Board/BoardViewMenu.tsx': [1, 'segment'],
  'components/Board/ColumnSettingsDialog.tsx': [1, 'setting'],
  'components/Board/ColumnStaleCountButton.tsx': [2, 'stale count'],
  'components/Board/ComputedValueForm.tsx': [1, 'filter mode'],
  'components/Board/GridOverlay/GridOverlayLegend.tsx': [1, 'legend state'],
  'components/Board/HistoryView.tsx': [1, 'tab'],
  'components/Board/ImportBoardModal.tsx': [1, 'what to import'],
  'components/Board/DimensionMatrixView.tsx': [1, 'needs-attention count'],
  'components/Board/LaneFilterPopover.tsx': [1, 'All or Any switch'],
  'components/Board/LaneOrderControl.tsx': [2, 'notice action; direction switch'],
  'components/Board/Lens/LensView.tsx': [1, 'error heading'],
  'components/Board/RowSeparator.tsx': [1, 'drop position'],
  'components/Board/ThresholdFields.tsx': [1, 'threshold direction'],
  'components/Board/YourViewIndicator.tsx': [2, '"Your view"; the Clear button ("Clear sort and filters", from `boardViewDiff`)'],
  'components/Board/flowMetrics/FlowDrillDrawer.tsx': [1, 'fact label'],
  'components/Board/flowMetrics/HeadlineTiles.tsx': [1, 'tile label'],
  'components/Board/webhooks/WebhookEventTypePicker.tsx': [2, 'event choice; the legend of a group of events, which the app names'],
  'components/Board/webhooks/WebhookStatusPill.tsx': [1, 'status'],
  'components/Card/ActivityTabPanel.tsx': [1, 'filter'],
  'components/Card/CardChildrenRollup.tsx': [1, 'idle day count'],
  'components/Card/CardChildrenTab.tsx': [1, 'due date'],
  'components/Card/LinksAndFiles.tsx': [1, 'add button'],
  'components/Common/Chart.tsx': [2, 'chart title; Chart or Table switch'],
  'components/Common/HealthStatusPopover.tsx': [1, 'health status'],
  'components/Common/HelpLink.tsx': [1, 'help link text'],
  'components/Common/ToastRegion.tsx': [3, 'toast actions'],
  'components/Dashboard/MyCardsSection.tsx': [1, 'due date'],
  'components/Group/Browser/AccessBadge.tsx': [2, 'access level; a badge with a group name passes `wrap`'],
  'components/Group/Browser/GroupTree.tsx': [1, 'rollup count'],
  'components/Page/layouts.tsx': [1, 'settings section'],
  'components/Page/parts.tsx': [4, 'status pills (2), row content, divider'],
}

// Every file is parsed. A word test in front of the parse (`/name|title|.../`) once skipped the files whose only name
// was in camel case (`columnName`).
const all = Object.entries(sources)
  .flatMap(([path, text]) => nameSites(path.replace('../', ''), text))
const unsafe = all.filter((s) => UNSAFE.has(s.verdict))
const describeSite = (s: NameSite) => `${s.file}:${s.line} {${s.expression}}: ${FIX[s.verdict]}. At ${s.at}`

const verdictOf = (jsx: string, before = '') => nameSites('x.tsx', `function X() { ${before} return ${jsx} }`)[0]?.verdict

describe('a user-entered name stays inside its box (#2883)', () => {
  it('has no name that its box cannot wrap', () => {
    const byFile = new Map<string, NameSite[]>()
    for (const s of unsafe) byFile.set(s.file, [...(byFile.get(s.file) ?? []), s])
    const over = [...byFile].filter(([file, sites]) => sites.length > (ALLOWED[file]?.[0] ?? 0)).flatMap(([, sites]) => sites.map((s) => describeSite(s)))
    expect(over, 'A name can run out of its box. Fix it as the line says; only app copy goes in ALLOWED, with a reason').toEqual([])
  })

  it('has no allowance left over', () => {
    const counts = Object.fromEntries(Object.keys(ALLOWED).map((file) => [file, unsafe.filter((s) => s.file === file).length]))
    expect(counts).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([file, [n]]) => [file, n])))
  })

  it('still reads the whole tree', () => {
    expect(all.length).toBeGreaterThan(800)
  })

  it('keeps the two inherited rules every verdict rests on', () => {
    expect(css).toMatch(/\nbody \{[^}]*overflow-wrap: break-word;/)
    expect(css).toMatch(/\nfieldset \{\s*min-width: 0;/)
  })

  it.each<[string, Verdict, string]>([
    ['a block', 'wraps', '<p>{board.name}</p>'],
    ['a sentence built from a name', 'wraps', '<p>{`Delete ${board.name}?`}</p>'],
    ['a bare string in a flex box', 'bare', '<label className="flex gap-2"><input />{field.name}</label>'],
    ['a flex item with no floor', 'flex-item', '<div className="flex"><span className="flex-1">{field.name}</span></div>'],
    ['the same item with one', 'wraps', '<div className="flex"><span className="flex-1 min-w-0">{field.name}</span></div>'],
    ['an item bounded only from a breakpoint up', 'flex-item', '<div className="flex"><span className="sm:min-w-0">{field.name}</span></div>'],
    ['an outer item with no floor', 'flex-item', '<div className="flex"><div><p>{field.name}</p></div></div>'],
    ['a column flex item', 'wraps', '<div className="flex flex-col"><span>{field.name}</span></div>'],
    ['a centered column flex item', 'shrink-to-fit', '<div className="flex flex-col items-center"><h1>{group.name}</h1></div>'],
    ['a button on its own', 'shrink-to-fit', '<p><button>{group.name}</button></p>'],
    ['the same button with a maximum', 'wraps', '<p><button className="max-w-full">{group.name}</button></p>'],
    ['a chip that may break anywhere', 'wraps', '<span className="inline-flex [overflow-wrap:anywhere]">{label.name}</span>'],
    ['a table cell', 'table-cell', '<table><tr><td>{user.username}</td></tr></table>'],
    ['a table cell with a capped block', 'wraps', '<table><tr><td><div className="max-w-[14rem]">{user.username}</div></td></tr></table>'],
    ['a name kept on one line', 'nowrap', '<p className="whitespace-nowrap">{column.name}</p>'],
    ['the same name in a sideways strip', 'scrolls', '<div className="overflow-x-auto"><p className="whitespace-nowrap">{column.name}</p></div>'],
    ['a clipped name', 'clips', '<p className="truncate">{column.name}</p>'],
    ['a screen-reader name', 'hidden', '<span className="sr-only">{column.name}</span>'],
    ['an option', 'native', '<option>{column.name}</option>'],
    ['a fixed panel with an inline width', 'wraps', '<div className="fixed" style={{ width: 280 }}>{column.name}</div>'],
  ])('reads %s as %s', (_, verdict, jsx) => {
    expect(verdictOf(jsx)).toBe(verdict)
  })

  // The three shapes that got past the first version of the scan.
  it('follows a name into a variable or an object under another word', () => {
    const inFlex = '<span className="inline-flex">'
    expect(verdictOf(`${inFlex}{m.text}</span>`, 'const m = { text: `${d.name}: over` };')).toBe('bare')
    expect(verdictOf('<div className="flex"><span>{`by @${lastUser}`}</span></div>', 'const lastUser = card.created_by?.display_name ?? null;')).toBe('flex-item')
    // From another file, the word alone is only trusted for a bare string.
    expect(verdictOf(`${inFlex}<Icon />{status.text}</span>`)).toBe('bare')
    expect(verdictOf(`${inFlex}<Icon /><span className="min-w-0">{status.text}</span></span>`)).toBeUndefined()
    // Built from a count in this file: not a name.
    expect(verdictOf(`${inFlex}{m.text}</span>`, 'const m = { text: `${n} days` };')).toBeUndefined()
  })

  it('goes on from JSX held in a variable to each place that renders it', () => {
    const held = 'const meta = <span className="flex flex-wrap"><b className="min-w-0">{row.column_name}</b></span>;'
    expect(verdictOf('<div className="flex">{meta}</div>', held)).toBe('flex-item')
    expect(verdictOf('<div>{ok ? <p>{meta}</p> : <div className="flex">{meta}</div>}</div>', held)).toBe('flex-item')
    expect(verdictOf('<div className="flex">{meta}</div>', held.replace('"flex flex-wrap"', '"min-w-0 flex"'))).toBe('wraps')
  })

  it('does not take a width wider than a phone as a cap', () => {
    const item = (cls: string) => `<div className="flex"><p className="${cls}">{b.name}</p></div>`
    for (const cls of ['max-w-xl', 'max-w-xs', 'w-96', 'max-w-[420px]', 'max-w-[40rem]']) expect(verdictOf(item(cls)), cls).toBe('flex-item')
    for (const cls of ['max-w-[14rem]', 'w-48', 'max-w-[calc(100vw-2rem)]', 'max-w-[80%]', 'max-w-full', 'max-w-xl min-w-0']) expect(verdictOf(item(cls)), cls).toBe('wraps')
    // Centered by auto margins, a page block is as wide as its longest word when its parent is a flex column.
    expect(verdictOf('<div className="mx-auto max-w-xl"><h2>{name}</h2></div>')).toBe('shrink-to-fit')
    expect(verdictOf('<div className="mx-auto w-full max-w-xl"><h2>{name}</h2></div>')).toBe('wraps')
  })

  it('excuses a sideways strip only for a name that stays in its own card', () => {
    const strip = (cls: string) => `<div className="overflow-x-auto"><div className="${cls}"><div className="flex"><b>{c.name}</b></div></div></div>`
    expect(verdictOf(strip('p-2'))).toBe('scrolls')
    expect(verdictOf(strip('border p-2'))).toBe('flex-item')
  })

  // Three holes a later pass found. Each of these read as "wraps" (or was never read) while its page overflowed.
  it('does not take a floor (`min-w-0`, `overflow-hidden`) as a cap on a box sized by its own content', () => {
    const chip = (cls: string) => `<dd><span className="inline-flex ${cls}"><b className="min-w-0">{v.name}</b></span></dd>`
    for (const cls of ['min-w-0', 'overflow-hidden', 'min-w-0 items-baseline gap-1']) expect(verdictOf(chip(cls)), cls).toBe('shrink-to-fit')
    for (const cls of ['max-w-full', 'min-w-0 max-w-full', 'w-full']) expect(verdictOf(chip(cls)), cls).toBe('wraps')
    const stacked = (cls: string, column = 'flex flex-col items-start') => `<div className="${column}"><span className="${cls}">{v.label}</span></div>`
    expect(verdictOf(stacked('min-w-0 break-words'))).toBe('shrink-to-fit')
    expect(verdictOf(stacked('min-w-0 max-w-full'))).toBe('wraps')
    expect(verdictOf(stacked('min-w-0 self-start', 'flex flex-col'))).toBe('shrink-to-fit')
    expect(verdictOf('<p><button className="min-w-0">{v.name}</button></p>')).toBe('shrink-to-fit')
    expect(verdictOf('<div className="relative"><div className="absolute min-w-0"><p>{v.name}</p></div></div>')).toBe('shrink-to-fit')
    // The same chip as an item of a flex row is sized by the row: the floor is what it needs there.
    expect(verdictOf('<div className="flex"><span className="inline-flex min-w-0"><b className="min-w-0">{v.name}</b></span></div>')).toBe('wraps')
    expect(verdictOf('<div className="flex"><span className="inline-flex"><b className="min-w-0">{v.name}</b></span></div>')).toBe('flex-item')
    // ...unless it may not shrink.
    expect(verdictOf('<div className="flex"><span className="shrink-0 min-w-0">{v.name}</span></div>')).toBe('flex-item')
  })

  it('asks a clipped name for a width from outside too', () => {
    // `truncate` cuts the text at its box's edge, and a box sized by its content has its edge where the name ends.
    const trigger = (cls: string) => `<div className="relative inline-block max-w-full"><button className="${cls}"><span className="truncate flex-1">{o.label}</span></button></div>`
    expect(verdictOf(trigger('flex items-center'))).toBe('shrink-to-fit')
    expect(verdictOf(trigger('flex items-center max-w-full'))).toBe('clips')
    expect(verdictOf('<div className="flex"><span className="truncate">{o.name}</span></div>')).toBe('clips')
    expect(verdictOf('<div className="flex"><span className="shrink-0 truncate">{o.name}</span></div>')).toBe('flex-item')
    expect(verdictOf('<div className="flex"><div><span className="line-clamp-2">{o.name}</span></div></div>')).toBe('flex-item')
  })

  it('takes a cap below `sm` with another from `sm` up as a cap at every width', () => {
    const bar = (cls: string) => `<div className="fixed ${cls}"><p>{message}</p></div>`
    expect(verdictOf(bar('max-sm:inset-x-0 sm:max-w-[calc(100%-2rem)]'))).toBe('wraps')
    expect(verdictOf(bar('sm:max-w-[calc(100%-2rem)]'))).toBe('shrink-to-fit')
    expect(verdictOf(bar('max-sm:inset-x-0'))).toBe('shrink-to-fit')
  })

  it('reads a legend as sized by its own content', () => {
    expect(verdictOf('<fieldset className="min-w-0"><legend className="break-words">{sub.name}</legend></fieldset>')).toBe('shrink-to-fit')
    expect(verdictOf('<fieldset><legend>Counts for {`("${lastSubName}")`}</legend></fieldset>')).toBe('shrink-to-fit')
    expect(verdictOf('<fieldset><legend className="max-w-full">{sub.name}</legend></fieldset>')).toBe('wraps')
  })

  it('reads a file whose only name is in camel case (`columnName`)', () => {
    // No file is skipped by a word test: the old one was case-sensitive and never opened this file.
    expect(all.filter((s) => s.file === 'components/Board/flowMetrics/MeasuredFrom.tsx').map((s) => s.expression)).toEqual(['columnName'])
    expect(verdictOf('<p className="flex"><i />Measured from {columnName}.</p>')).toBe('bare')
  })

  it('reads classes from a constant, and skips app copy and elements', () => {
    expect(verdictOf('<button className={cls}>{b.name}</button>', 'const cls = "max-w-full";')).toBe('wraps')
    expect(verdictOf('<div className="flex">{TABS.map((t) => <i>{t.label}</i>)}</div>')).toBeUndefined()
    expect(verdictOf('<div className="flex">{title}</div>', 'const title = <b />;')).toBeUndefined()
    expect(verdictOf('<div className="flex">{levelLabel(1)}</div>')).toBeUndefined()
  })
})
