import { describe, it, expect } from 'vitest'
import ts from 'typescript'

const sources = import.meta.glob(['../components/**/*.tsx', '../pages/**/*.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

const CLIPS = /\btruncate\b|line-clamp-|text-ellipsis/

/** Whether a descendant clips and has no `title` of its own (one with its own is counted itself). */
function clipsBelow(parent: ts.Node): boolean {
  const visit = (node: ts.Node): boolean => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attrs = node.attributes.properties.filter((p): p is ts.JsxAttribute => ts.isJsxAttribute(p))
      const cls = attrs.find((a) => a.name.getText() === 'className')?.getText() ?? ''
      if (CLIPS.test(cls) && !attrs.some((a) => a.name.getText() === 'title')) return true
    }
    return ts.forEachChild(node, visit) ?? false
  }
  return ts.forEachChild(parent, visit) ?? false
}

/** Elements that both clip their text and offer the rest through `title`, per file. */
function clippedWithTitle(): Record<string, number> {
  const found: Record<string, number> = {}
  for (const [path, text] of Object.entries(sources)) {
    // Both shapes need a `title` attribute, so a file that never says it is not worth parsing.
    if (!text.includes('title')) continue
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const attrs = node.attributes.properties.filter((p): p is ts.JsxAttribute => ts.isJsxAttribute(p))
        const cls = attrs.find((a) => a.name.getText() === 'className')?.getText() ?? ''
        const titled = attrs.some((a) => a.name.getText() === 'title')
        // The second shape (#2747): `title` on a DOM element (or a router link), the clip on a child.
        const below = titled && !CLIPS.test(cls) && /^([a-z]|Link$|NavLink$)/.test(node.tagName.getText())
          && ts.isJsxOpeningElement(node) && clipsBelow(node.parent)
        if ((titled && CLIPS.test(cls)) || below) {
          const key = path.replace('../', '')
          found[key] = (found[key] ?? 0) + 1
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  return found
}

// The sites that may keep clipping. Each count is exact: a new clipped element with a `title` fails
// here until it wraps, reveals on focus (#2646), or gets an entry that says where else it is read.
const ALLOWED: Record<string, number> = {
  'components/Board/AddColumnModal.tsx': 1, // Position select; opening it lists every option in full
  // Another control or surface gives the full text, on activation or elsewhere on screen.
  'components/Admin/EmailSettingsSection.tsx': 1, // saved SMTP values, also in the form fields
  'components/Admin/UsersBulkBar.tsx': 1, // result/refusal slot clamps to two lines by the bulk-operations rule (cards.md); the Users table row and the run summary carry the detail
  'components/Board/AttentionPanel.tsx': 2, // opens the card
  'components/Board/AttentionStrip.tsx': 2, // an item opens the card, and "All N" lists it with every reason on its own line; the state line's longest message is cut only near 600px, and Analytics shows it in full
  'components/Board/BoardSettingsFieldsTab.tsx': 1, // field set chip; Field sets lists the name in full
  'components/Board/BoardSettingsModal.tsx': 1, // share URL, copy button
  'components/Board/BoardView.tsx': 1, // column drag ghost
  'components/Board/ColumnPolicyPopover.tsx': 1, // column header opens in full on focus
  'components/Board/FilterBar.tsx': 3, // two read-only summaries (field and dimension) and the field-name label; the Filter panel lists each in full
  'components/Board/Lens/LensFocusBanner.tsx': 1, // the focused lane row wraps its label
  'components/Board/flowMetrics/AnalyticsSwimlanes.tsx': 1, // opens the lane
  'components/Board/flowMetrics/AttentionSection.tsx': 2, // opens the card
  'components/Board/flowMetrics/FlowChartPanels.tsx': 1, // opens the card
  'components/Board/webhooks/WebhookDetail.tsx': 1, // heading; the address row below wraps
  'components/Board/webhooks/WebhookList.tsx': 2, // opens the detail, which wraps both
  'components/Card/CardItem.tsx': 5, // card face: one-row titles, and pinned-field NAMES, which give way so the value stays whole (#2910); labels and values are never cut (#2906)
  'components/Card/CardCompactRow.tsx': 1, // Compact title (#3317): full title in `title`, the accessible name and the peek
  'components/Card/CardPeekPopover.tsx': 3, // preview; opening the card shows it, and the detail banner shows a waiting reason in full (#1842)
  'components/Card/CardSummary.tsx': 1, // label chip; the full card shows it
  'components/Card/CardRelationsSection.tsx': 2, // opens the related card
  'components/Card/ChildBoardPreview.tsx': 2, // the child board is one link away
  'components/Card/CustomFieldValueDisplay.tsx': 1, // card chip: the card's Custom fields name it in full; the lane band's one-line pair swaps `title` for `BandFieldReveal` (focus, hover and tap tooltip) once clipped or its name is hidden (#2943), and only an unclipped pair keeps the title
  'components/Card/ChoiceValue.tsx': 1, // `wrap` is the full form
  'components/Card/FieldSetBlocks.tsx': 1, // card title above its own dialog
  'components/Card/MultiSelectChips.tsx': 1, // `fullText` is the full form
  'components/Common/CheckboxDropdown.tsx': 1, // opening lists the picked options
  'components/Common/HealthStatusControl.tsx': 1, // opens the popover, which wraps
  'components/Common/HealthStatusPopover.tsx': 1, // inherited source note clamps to three lines; its "Show more" toggle reaches the full text on touch (#3053)
  'components/Group/InviteLinkPanel.tsx': 2, // link URL, copy button
  'pages/AdminPage.tsx': 1, // link URL, copy button
  'pages/Dashboard.tsx': 1, // board row description (#3024): one line for a fine pointer, unclamped while the row has keyboard focus; touch wraps
  'components/Layout/UserMenu.tsx': 2, // the viewer's own name and email, also in Profile
  // Clips only in one state.
  'components/Board/ColumnHeader.tsx': 1, // sub-column cells (sr sentence); the name has the tooltip only, no native title beside it (#2939)
  'components/Board/ShowChips.tsx': 1, // toolbar count text (#2926), app copy
  'components/Board/ColumnStaleCountButton.tsx': 1, // touch line (#3659): app copy and a number, whole in the button's `aria-label`
  'components/Board/LaneOrderControl.tsx': 1, // toolbar Lanes label (#2926); the popover names the order in full
  'components/Board/SwimlaneRow.tsx': 2, // one-line sticky band (#2926): the name; focusing it shows the full name in a tooltip (as the column header does)
  // The title does not offer the clipped text.
  'components/Common/SelectDropdown.tsx': 1, // title is the disabled reason, not the selected label
  // Not user-authored names.
  'components/Board/BoardCell.tsx': 4, // aria-hidden drag and empty-cell hints (2); the drop-forecast chips (2, #3174), whose full wording is the context menu's sr-only line, Card detail's reason and the refusal note a refused move shows
  'components/Board/ColumnFilterChip.tsx': 1, // the column quick-filter chip (#3174, #3652); the full column name is in the Clear button's accessible name and on the column header
  'components/Board/Lens/LensProvenanceBanner.tsx': 1,
  'components/Board/SampleGallery.tsx': 1, // built-in sample titles
  'components/Board/flowMetrics/FlowRow.tsx': 1,
  'components/Common/ToastRegion.tsx': 1,
  'components/Layout/Navbar.tsx': 1, // search placeholder, app copy that the button's aria-label carries
  'components/Board/YourViewIndicator.tsx': 1, // reasons line (#2711); the Filters panel and the Lanes menu list each reason in full
}

// Names that were clipped with no `title`, so the scan above cannot see them come back. Each entry is
// the JSX expression that renders the name; its element must exist and must not clip.
const WRAPPED: Record<string, string[]> = {
  'components/Admin/UserActionsSheet.tsx': ['{name}', '{user.username}'],
  'components/Board/SaveBoardOrderDialog.tsx': ['{r.lane.name}'],
  'components/Board/BoardSettingsModal.tsx': [
    '{r.label}', '{userDisplayName(m.user)}', '{userDisplayName(u)}', '{u.email}', '{userDisplayName(s.user)}',
    '{entry.actor ? userDisplayName(entry.actor) : "(deactivated user)"}', '{col.name}', '{lane.name}',
  ],
  'components/Board/flowMetrics/FlowDrillDrawer.tsx': [
    '{oldestCard?.title ?? oldest.uid}', '{cards.get(uid)?.title ?? uid}', '{ownerName(cards.get(uid))}',
  ],
  'components/Board/flowMetrics/FlowRow.tsx': ['{column.name}'],
  'components/Card/ChildCardPicker.tsx': ['{c.title}', '{c.column_name}'],
  // The opened card's Pinned strip (#2905): a pinned item's name and source wrap inside the chip.
  'components/Card/CardPinnedStrip.tsx': ['{itemTitle(item)}', '{metaSource(item)}'],
  // A child row's label chips (#2747): they were cut at 12 characters with the full name only in `title`.
  'components/Card/CardChildrenTab.tsx': ['{l.name}', '{child.title}'],
  'components/Card/ParentCardPicker.tsx': ['{c.title}', '{c.column_name}'],
  'components/Board/PhoneBoard.tsx': ['{sub.name}'],
  'pages/GroupDetail.tsx': ['{b.name}', '{sg.name}', '{memberName(m)}', '{b.description}'],
  // Untitled clips found by the #2883 audit: names that now wrap in lists, menus and cards.
  'components/Layout/BoardSwitcher.tsx': ['{o.name}'],
  'components/Layout/NavDrawer.tsx': ['{b.name}', '{d.name}', '{node.group.name}', '{userDisplayName(user) || user.username}'],
  // Sixth pass (#2747): the phone drawer's signed-in name, and the preview-as member list.
  'components/Board/PreviewAsDialog.tsx': ['{previewName(m.user)}'],
  'pages/Dashboard.tsx': ['{b.name}', '{group.name}', '{a.name}', '{group}'],
  'components/Board/FilterPanel.tsx': ['{hl(h.name, nameNeedle)}', '{t.value}'],
  'components/Board/DimensionMatrixView.tsx': ['{def.name}', '{entry}', '{row.title}'],
  'components/Board/MovementHistoryView.tsx': ['{movement.card_title}'],
  'components/Common/CommandPalette.tsx': ['{label}', '{sublabel}'],
  'pages/SettingsPage.tsx': ['{token.name}', '{account.email}', '{label}', '{user.display_name || fullName || user.username}'],
  // Second #2883 pass: the remaining untitled clips on user-entered names outside the files above.
  'components/Board/BoardActivityDrawer.tsx': ['{primary}'],
  'components/Board/ImportBoardModal.tsx': ['{file.name}'],
  'components/Board/LaneOrderControl.tsx': ['{l.name}', '{label}'],
  'components/Board/LaneTeamAssignee.tsx': ['{name}'],
  'components/Board/SwimlaneDefaultTeamSection.tsx': ['{name}'],
  'components/Board/flowMetrics/AnalyticsFilterBar.tsx': ['{o.label}'],
  'components/Board/flowMetrics/FlowEmptyStates.tsx': ['{chip.text}', '{term}'],
  'components/Card/CustomFieldQuickEditPopover.tsx': ['{row.label}'],
  'components/Card/MentionTextarea.tsx': ['{userDisplayName(u)}'],
  'components/Card/RelationCardPicker.tsx': ['{columnName(c.column)}'],
  'components/Group/InviteLinkPanel.tsx': ['{link.name || "Default"}'],
  // Fourth #2883 pass: the focus banner's lane name and the card sheet's parent label and back link.
  'components/Board/BoardView.tsx': ['{focusedSwimlane?.name}'],
  'components/Card/CardDetail.tsx': ['{parentSingular(board.parent_name_singular)}', '{swimlane?.name}', '{column?.name}'],
  // Fifth #2883 pass (#3209): the card sheet breadcrumb wraps, the phone group drill-down names wrap, the lane Details panel no longer clamps.
  'components/Group/Browser/GroupsPhoneDrillDown.tsx': ['{level?.name ?? "Groups"}', '{level ? level.name : "Groups"}', '{`+ New subgroup in ${level.name}`}'],
}

/** Elements that clip their text and carry no `title` of their own, per file (#2883). */
function clippedWithoutTitle(): Record<string, number> {
  const found: Record<string, number> = {}
  for (const [path, text] of Object.entries(sources)) {
    if (!CLIPS.test(text)) continue
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const attrs = node.attributes.properties.filter((p): p is ts.JsxAttribute => ts.isJsxAttribute(p))
        const cls = attrs.find((a) => a.name.getText() === 'className')?.getText() ?? ''
        if (CLIPS.test(cls) && !attrs.some((a) => a.name.getText() === 'title')) {
          const key = path.replace('../', '')
          found[key] = (found[key] ?? 0) + 1
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  return found
}

// Untitled clips that stay (#2883). Each count is exact. Reasons: app copy or a number; the accessible name
// (`aria-label`) carries the full text; another control or the surface it opens lists it in full; transient
// drag text; a monospace token the user copies with its own button or `select-all`; a one-line preview of text
// shown in full next to it.
const UNTITLED_ALLOWED: Record<string, number> = {
  'components/Board/AttentionStrip.tsx': 3, // the item's title and reason, both in full in the button's own `title` and in the list; the phone button is app copy (#1358)
  'components/Board/BoardCell.tsx': 1, // aria-hidden hint
  'components/Board/BoardView.tsx': 1, // drag overlay text, transient
  'components/Board/ChildrenModeView.tsx': 1, // drag overlay, transient
  'components/Board/ColumnHeader.tsx': 5, // per-pointer header clips with the focus tooltip, and app copy
  'components/Board/ColumnStaleCountButton.tsx': 2, // touch line (#3659): app copy and a number, whole in the button's `title` and `aria-label`
  'components/Board/StalenessPill.tsx': 1, // touch line (#3659): app copy; the popover it opens says it in full
  'components/Board/ColumnSettingsDialog.tsx': 2, // setting option labels and values, app copy
  'components/Board/ColumnFilterChip.tsx': 1, // the column header shows the full column name
  'components/Board/FilterChip.tsx': 1, // chip; the Filter panel lists each filter in full
  'components/Board/FilterResultCount.tsx': 1, // result-count preset name; the panel lists it
  'components/Board/LaneOrderControl.tsx': 2, // toolbar trigger summary; the popover lists each lane
  'components/Board/LanesMenu.tsx': 1, // toolbar trigger label, app copy
  'components/Board/Lens/LensIssueCard.tsx': 1, // external issue title, not a name to act on by its tail
  'components/Board/Lens/LensProvenanceBanner.tsx': 1, // provider identity, app copy
  'components/Card/CardChildrenRollup.tsx': 4, // aria-hidden under a labeled group
  'components/Card/CardContextMenu.tsx': 1, // menu entries, app copy
  'components/Card/CardDetail.tsx': 6, // the title input in landscape (#3561: an input, so it scrolls to the rest and is whole when focused), back-to-parent title (#3219: two lines, whole on keyboard focus; the Card tab's Parent row wraps it in full), move trigger (aria-label carries the column; its popover lists columns) and the latest-comment preview (the Activity tab shows it in full)
  'components/Card/CardItem.tsx': 4, // card face (#2906, #2910)
  'components/Card/CardKeyFacts.tsx': 1, // key-fact chip text, app copy
  'components/Card/CardPeekPopover.tsx': 2, // preview; opening the card shows it
  'components/Card/CardSummary.tsx': 1, // label chip; the full card shows it
  'components/Card/ChildCardPicker.tsx': 2, // heading is app copy; link button (aria-label carries the card title, the picked row is highlighted in the list)
  'components/Card/CustomFieldLink.tsx': 2, // host text; the link opens the URL
  'components/Card/CustomFieldValueDisplay.tsx': 2, // card chip; Custom fields names it in full
  'components/Card/ParentCardPicker.tsx': 2, // same as ChildCardPicker
  'components/Card/TrackChips.tsx': 1, // pinned check chip; the card's To finish section names it in full
  'components/Common/DemoModeBar.tsx': 1, // demo banner, app copy
  'components/Common/HealthStatusPill.tsx': 1, // status label from a fixed set
  'components/Common/MultiSelectDropdown.tsx': 1, // trigger; opening lists the picked options
  'components/Common/SelectDropdown.tsx': 1, // enabled trigger; opening lists the options (a disabled one wraps)
  'components/Dashboard/StageBar.tsx': 2, // aria-hidden end labels; the stage list names them
  'components/Group/InviteLinkPanel.tsx': 1, // monospace link tokens with their copy buttons
  'components/Layout/BoardSwitcher.tsx': 1, // fixed 36px trigger; ClippedName reveals it on focus, and the panel lists it
  // Fixed-height headers (owner ruling 2026-12-26): the name stays on one line and `ClippedName` reveals it in full
  // on focus, tap or hover. `keeps every header name behind ClippedName` below pins the wrapper.
  'components/Layout/Navbar.tsx': 3, // breadcrumb link and page name; and the search shell, app copy
  'components/Board/InlineBoardName.tsx': 2,
  'components/Board/ShareBoardHeader.tsx': 1,
  'components/Layout/UserMenu.tsx': 4, // menu entries, app copy
  'pages/JoinPage.tsx': 1, // "Joining…" status, app copy
  'components/Board/RelationsMap.tsx': 3, // the "Doesn't match filters" chip, app copy; fixed-size node: title and column, both in full in its Tooltip while clipped; on touch a tap opens the card (#1387)
  'components/Board/YourViewIndicator.tsx': 2, // saved filter name (Tooltip) and stale column; the line's title has both in full
}

/** The class text of every DOM element that renders `expression` as a direct child. */
function classesRendering(path: string, expression: string): string[] {
  const file = ts.createSourceFile(path, sources[`../${path}`], ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && /^[a-z]/.test(node.openingElement.tagName.getText())) {
      const renders = node.children.some((c) => ts.isJsxExpression(c) && c.getText() === expression)
      const cls = node.openingElement.attributes.properties.find(
        (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === 'className',
      )
      if (renders) found.push(cls?.getText() ?? '')
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

describe('truncated names are not title-only (#2747)', () => {
  it.each(Object.entries(WRAPPED))('%s wraps the names that were clipped with no title', (path, expressions) => {
    for (const expression of expressions) {
      const classes = classesRendering(path, expression)
      expect(classes, expression).not.toEqual([])
      expect(classes.filter((c) => CLIPS.test(c)), expression).toEqual([])
    }
  }, 60_000)

  // Without a gap and a fixed trailing item, a wrapped name runs into the date or checkbox beside it.
  it('keeps a wrapped name clear of what sits beside it in Board Settings', () => {
    const path = 'components/Board/BoardSettingsModal.tsx'
    const source = sources[`../${path}`]
    // The checkbox row of each hidden-column and hidden-lane toggle.
    for (const name of ['{col.name}', '{lane.name}']) {
      const row = source.slice(source.lastIndexOf('<label', source.indexOf(`  ${name}\n`)))
      expect(row.slice(0, row.indexOf('>', row.indexOf('className'))), name).toContain('justify-between gap-3')
    }
    expect(source).toContain('justify-between gap-3 text-sm text-fg')
    expect(classesRendering(path, '{new Date(entry.created_at).toLocaleString()}').join()).toContain('shrink-0')
  })

  // The scan above cannot see a clip with no `title`, so a name that wraps today and is clipped again later
  // would pass it. This one counts every untitled clip per file: a new one fails until it wraps or is listed
  // here with the reason its text is reachable another way (#2883).
  it('clips with no title only where the text is app copy or another control gives it', () => {
    expect(clippedWithoutTitle()).toEqual(UNTITLED_ALLOWED)
  }, 120_000)

  it('keeps every header name behind ClippedName, with no title of its own', () => {
    const headers: Record<string, number> = { 'Layout/Navbar.tsx': 2, 'Board/InlineBoardName.tsx': 2, 'Board/ShareBoardHeader.tsx': 1, 'Layout/BoardSwitcher.tsx': 1 }
    for (const [path, n] of Object.entries(headers)) {
      const wrapped = (sources[`../components/${path}`].match(/<ClippedName [\s\S]*?<\/ClippedName>/g) ?? []).filter((w) => /\btruncate\b/.test(w))
      expect(wrapped, path).toHaveLength(n)
      expect(wrapped.filter((w) => /\btitle=/.test(w)), path).toEqual([])
    }
  })

  it('clips with a title only where the full text is reachable another way', () => {
    expect(clippedWithTitle()).toEqual(ALLOWED)
  // Parses most of the component tree, which outruns the default timeout on a loaded CI runner.
  }, 120_000)
})

// Each wrapped element in the #2883 audit that the table above cannot reach by its exact expression:
// the fragment must appear in exactly `n` DOM elements' direct children, each with the class it needs
// (a width floor beside a content-sized sibling, #2747), and none of them clips.
const PINNED: Array<[path: string, fragment: string, n: number, needs: string]> = [
  // Confirmations, the quick-edit heading and the read-only policy lists.
  ['components/Card/CardDeleteConfirm.tsx', 'cards[0]?.title', 1, 'break-words'],
  ['components/Card/CustomFieldQuickEditPopover.tsx', '{editor.definition.name}', 1, 'break-words'],
  ['components/Board/PolicyConfirmModal.tsx', '{targetColumnName}', 2, 'break-words'],
  ['components/Board/PolicyConfirmModal.tsx', '{sourceColumnName}', 1, 'break-words'],
  ['components/Board/BoardSettingsPoliciesSection.tsx', '{col.name}', 2, 'break-words'],
  ['components/Board/BoardSettingsPoliciesSection.tsx', '{targetName}', 1, 'break-words'],
  ['components/Board/BoardSettingsEntryRequirementsSection.tsx', '{col.name}', 2, 'break-words'],
  // Owner-only notes and the deactivate-with-boards prompt.
  ['pages/GroupDetail.tsx', 'group.owner.display_name', 1, 'break-words'],
  ['components/Board/BoardSettingsModal.tsx', 'board.owner?.display_name', 1, 'break-words'],
  // The two entry requirements `{col.name}` sites above are its other two: the stage strip's `whitespace-nowrap`
  // name carries no `break-words` and is not counted, because that row scrolls sideways on purpose.
  ['components/Board/FilterPanel.tsx', 'row.label', 1, 'min-w-[8ch] break-words'],
  ['components/Board/FilterPanel.tsx', 'chipText(row)', 1, 'min-w-[8ch]'],
  ['components/Board/FilterPanel.tsx', 'h.fieldName', 1, 'min-w-[8ch] break-words'],
  ['components/Board/FilterPanel.tsx', 'hl(h.name, nameNeedle)', 1, 'min-w-[8ch] break-words'],
  ['components/Board/FilterPanel.tsx', 'cur ?? "Any"', 1, 'min-w-[8ch]'],
  // #3199: the collapsed Advanced summary is user-authored text (labels, parent, field values); it wraps, with no title.
  ['components/Board/FilterPanel.tsx', '{advSummary}', 1, 'break-words'],
  ['components/Board/FilterPanel.tsx', '{t.field}', 1, 'min-w-0 break-words'],
  ['components/Board/PreviewAsDialog.tsx', '{previewName(m.user)}', 1, 'min-w-[8ch] break-words'],
  ['components/Board/FilterPanel.tsx', '{t.value}', 1, 'min-w-[8ch] break-words'],
  ['components/Board/FilterPanel.tsx', 'result.titleQuery', 1, 'min-w-[8ch] break-words'],
  ['components/Board/MovementHistoryView.tsx', '{movement.card_title}', 1, 'min-w-[8ch]'],
  ['components/Board/DimensionMatrixView.tsx', 'cellStateName(cell)', 2, 'break-words'],
  // In a flex-wrap row a long name takes its own line, so `min-w-0` cannot stack it one character per line.
  ['components/Board/DimensionMatrixView.tsx', 'columnName(row.column)', 1, 'min-w-0 break-words'],
  ['pages/Dashboard.tsx', 'entry.groupAncestors?.[0]', 1, 'break-words'],
  ['pages/SettingsPage.tsx', '{user.username}', 1, 'break-words'],
  ['components/Layout/BoardSwitcher.tsx', 'o.meta', 1, 'max-w-[10rem]'],
  ['components/Layout/NavDrawer.tsx', '{home}', 2, 'min-w-[6ch]'],
  ['components/Layout/NavDrawer.tsx', '{d.name}', 1, 'min-w-[8ch]'],
  ['components/Common/CommandPalette.tsx', '{label}', 3, 'break-words'],
  ['components/Common/CommandPalette.tsx', '{sublabel}', 1, 'max-w-[140px]'],
  // Fourth pass: names beside content-sized siblings keep a floor so they wrap rather than stack by character.
  ['components/Board/BoardView.tsx', '{focusedSwimlane?.name}', 1, 'min-w-[8ch] max-w-[24rem] break-words'],
  ['components/Card/CardDetail.tsx', '{parentSingular(board.parent_name_singular)}', 1, 'min-w-[8ch] break-words'],
  // Third audit (the lane preview's `{f.name}` shares its count with the field list row): the stale popover, counted columns, entry dialog, pin swap, lane preview and entry editor heading.
  ['components/Board/StalenessPill.tsx', 'staleClockPopoverNote(columnName)', 1, 'break-words'],
  ['components/Board/StalenessPill.tsx', 'is stale now.', 1, 'break-words'],
  ['components/Board/StalenessPill.tsx', '{columnName}', 4, 'break-words'],
  ['components/Board/EditSwimlaneModal.tsx', '{col.name}', 1, 'min-w-0 break-words'],
  ['components/Board/EntryResolveDialog.tsx', '{field.name}', 1, 'break-words'],
  ['components/Board/BoardSettingsFieldsTab.tsx', '{p.name}', 1, 'min-w-[8ch] break-words'],
  ['components/Board/BoardSettingsSwimlaneFieldsTab.tsx', 'lane?.name ?? "Lane"', 1, 'min-w-0 break-words'],
  ['components/Board/BoardSettingsSwimlaneFieldsTab.tsx', '{f.name}', 2, 'break-words'],
]

// The second #2883 pass wrapped these where the text is mixed with other children, so no one
// expression names it. The class string must be in the source, and the clip it replaced must not.
const WRAPPED_CLASSES: Array<[path: string, wrapped: string, clipped: string]> = [
  // Eighth #2883 pass: the Groups tree, the group page's board rows and the parent picker wrap what sits beside the name.
  ['components/Group/Browser/GroupTree.tsx', 'flex-1 min-w-0 flex flex-wrap items-center gap-x-1', 'className={`min-w-0 break-words'],
  ['components/Group/Browser/GroupTree.tsx', 'className={`min-w-[8ch] break-words', 'className={`min-w-0 break-words'],
  ['components/Group/Browser/GroupTree.tsx', '${COL.boards} text-fg-secondary max-md:hidden lg:max-xl:hidden', '${COL.boards} text-fg-secondary max-md:hidden`'],
  ['components/Group/Browser/GroupTree.tsx', '${COL.members} text-fg-secondary max-md:hidden lg:max-xl:hidden', '${COL.members} text-fg-secondary max-md:hidden`'],
  ['pages/GroupDetail.tsx', 'flex flex-1 min-w-0 flex-wrap items-center gap-x-3', 'className="flex-1 min-w-0 text-left rounded px-1 py-1'],
  ['pages/GroupDetail.tsx', 'className="flex-1 min-w-[8ch] text-left rounded px-1 py-1', 'className="flex-1 min-w-0 text-left rounded px-1 py-1'],
  ['pages/GroupDetail.tsx', 'flex flex-wrap items-center gap-x-2 min-w-0">\n                          {boardIcon}', 'flex items-center gap-2 min-w-0">\n                        {boardIcon}\n                        <span className="font-medium flex-1'],
  ['components/Group/GroupParentPicker.tsx', 'flex-1 min-w-0 flex flex-wrap items-center gap-x-1', 'min-w-0 flex-1 break-words'],
  ['components/Group/GroupParentPicker.tsx', 'min-w-[8ch] flex-1 break-words', 'min-w-0 flex-1 break-words'],
  // Third #2883 pass: the History page's group name heading, and the Filter panel row's left cluster at 320px.
  // Since #3229 every group view, History included, names the group in the one shared header: the name sits
  // in PageHeading's wrapping h2, and the old clipped History row must not come back.
  ['pages/GroupDetail.tsx', 'title={<span className="inline-flex max-w-full items-center gap-2 min-w-0">{groupIcon}{nameNode}</span>}', 'mb-3 truncate text-xl'],
  ['components/Page/parts.tsx', 'className="min-w-0 text-2xl font-semibold text-fg break-words focus:outline-none">{title}</Tag>', 'text-2xl font-semibold text-fg truncate'],
  ['components/Board/FilterPanel.tsx', 'flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">\n                    <ScopeTag scope={h.scope} />', 'flex items-center gap-1.5 min-w-0">\n                    <ScopeTag scope={h.scope} />'],
  ['components/Board/FilterPanel.tsx', 'flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">\n                    <ActiveMark active={!!cur}', 'flex items-center gap-1.5 min-w-0">\n                    <ActiveMark active={!!cur}'],
  ['components/Board/FilterPanel.tsx', 'flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0', 'flex items-center gap-1.5 min-w-0">\n          <ActiveMark'],
  // Fourth #2883 pass: the focus banner wraps and keeps Exit focus right-aligned; the card sheet's back link grows with its wrapped title.
  ['components/Board/FilterPanel.tsx', 'text-fg-secondary break-words">{activeRows.length} active:', 'text-fg-secondary truncate">{activeRows.length} active:'],
  ['components/Board/BoardView.tsx', 'bg-primary/15 border-b border-primary-emphasis/40 px-4 py-2 flex flex-wrap items-center', 'bg-primary/15 border-b border-primary-emphasis/40 px-4 py-2 flex items-center'],
  ['components/Board/BoardView.tsx', '<button onClick={exitFocus} className="ml-auto ', '<button onClick={exitFocus} className="text-fg-secondary hover:text-fg hover:bg-surface-hover px-2 py-1 max-sm:min-h-11'],
  ['components/Card/CardDetail.tsx', 'stackedHeader ? "min-h-11 -my-2 -ml-2 py-1 max-w-[14rem] min-w-0"', 'fullscreen ? "h-11 -my-2 -ml-2"'],
  ['components/Card/CardDetail.tsx', 'inline-flex max-w-full items-center text-left gap-1.5', 'inline-flex max-w-full items-center gap-1.5'],
  // Fifth pass (#3209, #3213): the breadcrumb wraps its row; the back link and parent chip get a 44px coarse-pointer target.
  ['components/Card/CardDetail.tsx', 'flex flex-wrap items-center gap-x-0.5 mt-1 px-1 min-w-0', 'flex items-center gap-0.5 mt-1 px-1 min-w-0'],
  ['components/Card/CardDetail.tsx', '"min-h-6 py-1 -ml-1 [@media(pointer:coarse)]:min-h-11', '"min-h-6 -ml-1"'],
  ['components/Card/CardDetail.tsx', 'transition max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11', 'transition max-sm:min-h-11 focus'],
  // #3213 fix: the header's controls are one shrink-0 cluster and the back link stacks above the title in a flex-1
  // column, so no width depends on font metrics (the 6rem cap plus 9.5rem floor wrapped Close with Linux fonts).
  ['components/Card/CardDetail.tsx', 'className="ml-auto flex shrink-0 self-start phone-land:self-center items-center gap-3 [@media(pointer:coarse)]:gap-0.5" data-testid="card-detail-header-actions"', '${fullscreen || backParent ? "ml-auto" : ""}'],
  ['components/Card/CardDetail.tsx', 'className="flex-1 min-w-0 flex flex-col gap-0.5 phone-land:flex-row phone-land:items-center phone-land:gap-1" data-testid="card-detail-heading"', '"max-w-[6rem]"'],
  // #3219: a long parent title in the back link is clamped at rest and whole on keyboard focus, never clipped for good.
  ['components/Card/CardDetail.tsx', 'break-words ${phoneLandscape ? "line-clamp-1" : "line-clamp-2"} group-focus-visible/back:line-clamp-none`}>{backParent.title}', 'min-w-[8ch] break-words">{backParent.title}'],
  // #3219: the header's Block..., Previous, Next, Close and Dock take a 44px coarse-pointer target outside full-screen.
  ['components/Card/CardDetail.tsx', '"w-7 h-7 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:-my-2"', '"w-7 h-7"'],
  ['components/Card/CardDetail.tsx', 'max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-3 py-1.5 -my-1', 'max-sm:min-h-11 px-3 py-1.5 -my-1'],
  ['components/Card/CardSheetDockToggle.tsx', 'w-7 h-7 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11', 'relative w-7 h-7 flex'],
  ['components/Board/LaneFieldGrid.tsx', 'min-w-0 flex-1 text-sm font-medium text-fg break-words`', 'break-words ${def.field_type === "multi_select"'],
  ['components/Board/ImportBoardModal.tsx', 'min-w-[8ch] text-sm text-fg-secondary break-words', 'text-sm text-fg-secondary truncate'],
  ['components/Board/ImportBoardModal.tsx', 'text-fg font-medium break-all', 'text-fg font-medium truncate'],
  ['components/Card/ActivityTabPanel.tsx', 'min-w-0 text-sm text-fg-secondary break-words', 'text-sm text-fg-secondary truncate'],
  ['components/Card/CardParentSection.tsx', 'text-xs text-fg-muted break-words', 'text-xs text-fg-muted truncate'],
  ['components/Card/MentionTextarea.tsx', 'font-medium text-fg break-all', 'font-medium text-fg truncate'],
  ['components/Group/InviteLinkPanel.tsx', 'text-xs font-medium text-fg min-w-[8ch] break-words flex-1', 'text-xs font-medium text-fg truncate flex-1'],
  ['components/Board/DimensionMatrixPeek.tsx', 'min-w-0 text-sm text-fg-secondary break-words">{description}', 'text-sm text-fg-secondary truncate">{description}'],
  // Seventh pass (#2747): pinned here by exact class, whether the old clip sat in a variable (`className={cls}`, CardParentSection) or in a plain `className`.
  ['components/Card/CardParentSection.tsx', 'block text-sm text-info hover:underline break-words rounded', 'block text-sm text-info hover:underline truncate rounded'],
  ['components/Board/ColumnHeader.tsx', '<span className="min-w-0 break-words">{column.name}</span>', '<span className="truncate">{column.name}</span>'],
  ['components/Admin/UsersBulkDialog.tsx', 'text-fg min-w-[8ch] break-words', 'text-fg truncate'],
  ['components/Admin/UsersBulkDialog.tsx', 'text-xs text-fg-muted shrink-0 max-w-[50%] break-all', 'text-xs text-fg-muted truncate'],
  ['components/Common/Chart.tsx', 'max-w-[14rem] [overflow-wrap:anywhere]', 'max-w-[14rem] truncate'],
  // Phone width turns the subgroup link into a flex box, so the name has its own shrinkable box.
  ['components/Group/Access/GroupAccessTab.tsx', '<span className="min-w-0 break-words">{sg.name}</span></Link>', 'max-sm:items-center">{sg.name}</Link>'],
  ['pages/GroupDetail.tsx', '<span className="min-w-0 break-words">{group.name}</span>', ') : group.name;'],
  // Last #2883 pass: rows where a wrapping name sat beside content-sized siblings and collapsed on a phone.
  // The "clipped" value is the old unfloored or unwrapped class.
  ['components/Card/CardDetail.tsx', 'flex flex-wrap items-center gap-x-2 gap-y-1 mb-1', 'flex items-center gap-2 mb-1'],
  ['components/Card/CardSummary.tsx', 'grow basis-[10ch] min-w-0 text-right break-words', 'text-right min-w-0 break-words ${'],
  ['components/Card/CardSummary.tsx', 'className="min-w-0 break-words text-fg-secondary">{definition.name}', 'className="text-fg-secondary">{definition.name}'],
  ['components/Board/BoardSettingsFieldsTab.tsx', 'flex-1 min-w-[8ch] break-words text-sm text-fg" title={f.name}', 'flex-1 min-w-0 break-words text-sm text-fg" title={f.name}'],
  ['components/Board/BoardSettingsFieldsTab.tsx', 'flex-1 min-w-[8ch] break-words text-sm text-fg" title={def.name}', 'flex-1 min-w-0 break-words text-sm text-fg" title={def.name}'],
  ['components/Board/BoardSettingsSwimlaneFieldsTab.tsx', 'flex-1 min-w-[8ch] break-words text-sm text-fg" title={f.name}', 'flex-1 min-w-0 break-words text-sm text-fg" title={f.name}'],
  ['components/Board/BoardSettingsSwimlaneFieldsTab.tsx', 'flex-1 min-w-[8ch] break-words text-sm text-fg" title={def.name}', 'flex-1 min-w-0 break-words text-sm text-fg" title={def.name}'],
  ['components/Board/FieldSetFieldList.tsx', 'flex-1 min-w-[8ch] break-words', 'flex-1 min-w-0 break-words'],
  ['components/Board/FilterPanel.tsx', 'w-full flex flex-wrap items-center gap-x-1.5 px-2 py-2', 'applyRecent(filters, e))}\n                      className={`w-full flex items-center gap-1.5'],
  // The rows those names sit in: without `flex-wrap` the name keeps its floor and the controls leave the row instead.
  ['components/Board/BoardSettingsFieldsTab.tsx', 'flex flex-wrap items-center gap-3 py-2.5', 'flex items-center gap-3 py-2.5'],
  ['components/Board/BoardSettingsSwimlaneFieldsTab.tsx', 'flex flex-wrap items-center gap-3 py-2.5', 'flex items-center gap-3 py-2.5'],
  ['components/Board/FieldSetFieldList.tsx', 'name={d.name} className="flex flex-wrap items-center gap-2 text-sm"', 'name={d.name} className="flex items-center gap-2 text-sm"'],
  // The rows the second audit of #2883 found: the name's own class, then the row or column that wraps around it.
  ['components/Common/CommandPalette.tsx', 'flex flex-col min-w-[8ch] flex-1', 'flex flex-col min-w-0 flex-1'],
  ['components/Common/CommandPalette.tsx', 'flex flex-1 min-w-0 flex-wrap items-center gap-x-2', '<HealthListingPill fields={group} className="shrink-0" />'],
  ['components/Common/HealthStatusPill.tsx', 'inline-flex flex-wrap items-center gap-x-1.5 min-w-0 max-w-full', 'inline-flex items-center gap-1.5 min-w-0 max-w-full'],
  ['components/Board/MoveBoardModal.tsx', 'flex-1 min-w-0 flex flex-wrap items-center gap-x-2', 'className="shrink-0 text-xs text-fg-tertiary"'],
  ['components/Board/MoveBoardModal.tsx', 'flex-1 min-w-[8ch] break-words font-medium', 'flex-1 min-w-0 break-words font-medium'],
  ['components/Board/MoveBoardModal.tsx', 'ml-[22px] max-sm:ml-2.5', 'ml-[22px]"'],
  ['components/Board/MoveBoardModal.tsx', 'pl-3 max-sm:pl-1', 'pl-3"'],
  ['components/Board/LaneJumpPicker.tsx', 'flex flex-wrap items-center gap-x-2 py-1.5', 'flex items-center gap-2 py-1.5'],
  ['components/Board/LaneJumpPicker.tsx', 'flex-1 min-w-[8ch] break-words">{entry.name}', 'flex-1 min-w-0 break-words">{entry.name}'],
  ['components/Board/BoardSettingsModal.tsx', 'flex flex-wrap items-center justify-between gap-x-3 gap-y-1', 'flex items-center gap-2.5 min-w-0">\n                        <Avatar user={m.user}'],
  ['components/Board/BoardSettingsModal.tsx', 'flex flex-1 min-w-[calc(8ch+2.25rem)] items-center gap-2.5', 'flex items-center gap-2.5 min-w-0">\n                        <Avatar user={m.user}'],
  ['pages/Dashboard.tsx', 'group/name flex-1 min-w-[8ch] sm:min-w-[12rem]', 'group/name flex-1 min-w-0'],
  ['pages/Dashboard.tsx', 'flex flex-1 min-w-0 flex-wrap items-center gap-x-2">\n            <button', 'group/name flex-1 min-w-0'],
  ['components/Board/Lens/LensSwimlaneRow.tsx', 'flex-1 min-w-0 flex flex-wrap items-center gap-x-1.5 gap-y-0.5', 'flex-1 min-w-0 text-sm text-fg-secondary break-words'],
  ['components/Board/Lens/LensSwimlaneRow.tsx', 'flex-1 min-w-[min(8ch,100%)] text-sm', 'flex-1 min-w-0 text-sm text-fg-secondary break-words'],
  ['pages/GroupDetail.tsx', 'flex flex-wrap items-center gap-x-2 mb-1', 'flex items-center gap-2 mb-1'],
  ['pages/GroupDetail.tsx', 'flex-1 min-w-[8ch] text-fg font-medium break-words">{sg.name}', 'min-w-0 break-words">{sg.name}'],
  ['components/Board/BoardView.tsx', 'text-fg-tertiary text-sm mb-1 break-words', 'text-sm text-fg-secondary truncate">{confirmDeleteColumn'],
  ['components/Board/BoardSettingsFieldsTab.tsx', 'block text-xs text-fg-muted mb-1 break-words', 'truncate">{deleteTarget.name}'],
  ['components/Board/BoardSettingsSwimlaneFieldsTab.tsx', 'block text-xs text-fg-muted mb-1 break-words', 'truncate">{deleteTarget.name}'],
  ['components/Board/BoardSettingsModal.tsx', 'text-sm text-fg-tertiary mb-3 break-words', 'truncate">{board.name}</span> and all'],
  ['components/Board/BoardDeleteImpact.tsx', 'text-xs text-fg-secondary break-words', 'text-xs text-fg-secondary truncate'],
  ['components/Board/EditSwimlaneModal.tsx', 'text-fg-tertiary text-sm mb-1 break-words', 'truncate">{swimlane.name}'],
  ['components/Page/parts.tsx', 'text-sm text-fg break-words">{message}', 'text-sm text-fg">{message}'],
  ['pages/Dashboard.tsx', 'text-fg-tertiary text-sm mb-1 break-words', 'truncate">{board?.name}'],
  ['pages/GroupDetail.tsx', 'text-fg-tertiary text-sm mb-1 break-words', 'truncate">{boardToDelete?.name}'],
  ['pages/GroupDetail.tsx', 'text-sm text-fg break-words">\n                  Transfer ownership', 'text-sm text-fg">\n                  Transfer ownership'],
  ['components/Board/DimensionMatrixPeek.tsx', 'grid-cols-[auto_minmax(0,1fr)]', 'grid-cols-[auto_1fr]'],
  ['components/Board/SwimlaneValues.tsx', 'panel || phone ? "break-words min-w-0 max-w-full"', 'panel ? "break-words min-w-0"'],
  // The share panel is a column that does not stretch its children: without the maximum a 24-character label left it.
  ['components/Board/SwimlaneValues.tsx', 'panel || phone ? "break-words min-w-0 max-w-full"', 'panel || phone ? "break-words min-w-0"'],
  ['pages/ShareBoardPage.tsx', 'min-w-0 max-w-full text-sm text-fg-secondary break-words', '"min-w-0 text-sm text-fg-secondary break-words"'],
  ['components/Group/Access/GroupAccessTab.tsx', 'max-w-full sm:inline-block', 'underline rounded sm:whitespace-nowrap'],
  // Third audit: sites whose name sits inside a sentence or beside a sibling element.
  ['components/Board/BoardSettingsEntryRequirementsSection.tsx', 'min-w-0 break-words text-sm font-medium text-fg">Entering {selected.name}', 'className="text-sm font-medium text-fg">Entering {selected.name}'],
  ['components/Board/BoardSettingsFieldsTab.tsx', 'text-fg-muted mb-2 break-words">Pin <span', 'text-fg-muted mb-2">Pin <span'],
  ['components/Board/EditSwimlaneModal.tsx', '<fieldset className="mt-3 min-w-0"', '<fieldset className="mt-3" aria-describedby'],
  ['components/Board/StalenessPill.tsx', '${actionClass} break-words`} onClick={run(onChangeColumn)}', 'className={actionClass} onClick={run(onChangeColumn)}'],
]


function classesContaining(path: string, fragment: string): string[] {
  const file = ts.createSourceFile(path, sources[`../${path}`], ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const found: string[] = []
  const visit = (node: ts.Node) => {
    // Only the innermost element: an ancestor whose child expression merely contains a nested one is not it.
    if (ts.isJsxElement(node) && /^[a-z]/.test(node.openingElement.tagName.getText())
      && node.children.some((c) => ts.isJsxExpression(c) && c.getText().includes(fragment) && !/<[a-z]/.test(c.getText()))) {
      const cls = node.openingElement.attributes.properties.find(
        (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === 'className',
      )
      found.push(cls?.getText() ?? '')
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

describe('wrapped names from the #2883 audit', () => {
  // The convention text must not keep listing a fixed site as "still clipped" (#2883).
  it('does not list the group drill-down or the lane field grid as still clipped', () => {
    const doc = Object.entries(import.meta.glob('../../ui-conventions/board-grid.md', { query: '?raw', import: 'default', eager: true }))[0][1] as string
    expect(doc).not.toContain('Still clipped, tracked on #2883')
    expect(doc).not.toMatch(/text values clamp to two lines/)
  })

  it.each(PINNED)('%s: %s', (path, fragment, n, needs) => {
    const classes = classesContaining(path, fragment)
    expect(classes).toHaveLength(n)
    // One of the matches may be a screen-reader-only copy; the visible one carries the class.
    expect(classes.some((c) => c.includes(needs))).toBe(true)
    for (const c of classes) expect(CLIPS.test(c)).toBe(false)
  }, 60_000)

  it('wraps the command palette target summary and the history note', () => {
    expect(sources['../components/Common/CommandPalette.tsx']).toMatch(/<span className="min-w-0 break-words">\s+Acting on/)
    expect(sources['../components/Board/MovementHistoryView.tsx']).toContain('align-top break-words max-w-[7rem]')
    expect(sources['../components/Board/MovementHistoryView.tsx']).toContain('className="block break-all text-fg-muted"')
  })

  // The matrix's row meta line and cell line were one clipped row; they now wrap their parts.
  it('wraps the dimension matrix meta line and cell line', () => {
    const source = sources['../components/Board/DimensionMatrixView.tsx']
    expect(source).toContain('<p className="text-xs text-fg-secondary flex items-center gap-2 flex-wrap">')
    expect(source).toContain('<p className={`flex items-center gap-1.5 text-sm flex-wrap ${')
  })

  // A floor replaces `min-w-0`; with both, whichever Tailwind emits last wins and the rule is a coin toss.
  it('never gives one element both min-w-0 and a width floor', () => {
    for (const [path, text] of Object.entries(sources)) {
      for (const m of text.matchAll(/className=(\{`[^`]*`\}|"[^"]*")/g)) {
        // Unprefixed only: `min-w-[240px] sm:min-w-0` sets each at a different width, on purpose.
        expect(/(^|[\s"`])min-w-0\b/.test(m[1]) && /(^|[\s"`])min-w-\[/.test(m[1]), `${path}: ${m[1]}`).toBe(false)
      }
    }
  })
})

describe('truncated names with mixed text stay wrapped (#2883)', () => {
  it.each(WRAPPED_CLASSES)('%s keeps `%s`', (path, wrapped, clipped) => {
    const source = sources[`../${path}`]
    expect(source).toContain(wrapped)
    expect(source).not.toContain(clipped)
  })
})

/**
 * A clip class outside a `className=` attribute: in a variable, a prop (`labelClassName`) or any other string,
 * in a file that offers a `title`. The scans above read only `className=`, so `className={cls}` was invisible
 * to them (#2747). Counted per file with the name it sits under (variable, property or attribute).
 */
function clipLiteralsOutsideClassName(): Record<string, string[]> {
  const found: Record<string, string[]> = {}
  for (const [path, text] of Object.entries(sources)) {
    if (!CLIPS.test(text) || !text.includes('title')) continue
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      const isText = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
        || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
      if (isText && CLIPS.test(node.text)) {
        let owner: ts.Node | undefined = node.parent
        let name = ''
        let inClassName = false
        while (owner && !ts.isSourceFile(owner)) {
          if (ts.isJsxAttribute(owner)) {
            name = owner.name.getText()
            inClassName = name === 'className'
            break
          }
          if (ts.isVariableDeclaration(owner) || ts.isPropertyAssignment(owner) || ts.isParameter(owner)) {
            name = owner.name.getText()
            break
          }
          owner = owner.parent
        }
        if (!inClassName) {
          const key = path.replace('../', '')
          ;(found[key] ??= []).push(name || '(expression)')
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  return found
}

// Clip classes held outside `className=` that may stay, each with the name they sit under and the reason.
const CLIP_LITERALS_ALLOWED: Record<string, string[]> = {
  'components/Board/LaneFilterPopover.tsx': ['labelClassName', 'labelClassName', 'labelClassName'], // single-select trigger label; opening the menu lists the full options
  'components/Board/flowMetrics/AnalyticsFilterBar.tsx': ['labelClassName'], // same, analytics filter trigger
  'components/Board/BoardView.tsx': ['labelClassName'], // same, board filter trigger
  'components/Card/CustomFieldValueDisplay.tsx': ['clip'], // card chip clip; `wrapFull` swaps it for break-words and Custom fields names it in full
}

describe('clip classes held outside className (#2747)', () => {
  it('a clip class in a variable or prop sits only where the text is reachable another way', () => {
    expect(clipLiteralsOutsideClassName()).toEqual(CLIP_LITERALS_ALLOWED)
  }, 120_000)
})

/**
 * The bare expressions a box's child puts in it as its own items: through `?:`, `&&`, `||`, fragments and `.map`
 * callbacks. An element wraps its own text, so the walk stops there (the scan visits it in turn).
 */
function bareLeaves(node: ts.Node): ts.Expression[] {
  if (ts.isJsxExpression(node)) return node.expression ? bareLeaves(node.expression) : []
  if (ts.isJsxFragment(node)) return node.children.flatMap((c) => bareLeaves(c))
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxText(node)) return []
  const expr = node as ts.Expression
  if (ts.isParenthesizedExpression(expr)) return bareLeaves(expr.expression)
  if (!/<[A-Za-z>]/.test(expr.getText())) return [expr]
  if (ts.isConditionalExpression(expr)) return [...bareLeaves(expr.whenTrue), ...bareLeaves(expr.whenFalse)]
  if (ts.isBinaryExpression(expr)) {
    const right = bareLeaves(expr.right)
    return expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? right : [...bareLeaves(expr.left), ...right]
  }
  if (ts.isCallExpression(expr)) {
    return expr.arguments.flatMap((a) => (ts.isArrowFunction(a) && !ts.isBlock(a.body) ? bareLeaves(a.body) : []))
  }
  return []
}

/**
 * `break-words` does nothing for a bare string inside a flex or grid box: the string is an anonymous item as wide
 * as its longest word, and it runs off screen (#2883). The text needs its own `min-w-0 break-words` element.
 */
function bareTextInWrappingFlex(): string[] {
  const found: string[] = []
  for (const [path, text] of Object.entries(sources)) {
    if (!text.includes('break-words')) continue
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node)) {
        const cls = node.openingElement.attributes.properties.find(
          (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === 'className',
        )?.getText() ?? ''
        // `flex-col` items stretch to the box, so their text wraps.
        if (/break-words/.test(cls) && /(^|[\s"`:])(inline-)?(flex|grid)(?![-\w])/.test(cls) && !/flex-col/.test(cls)) {
          for (const leaf of node.children.flatMap((c) => bareLeaves(c))) {
            found.push(`${path.replace('../', '')} {${leaf.getText()}}`)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  return found
}

// The short card status ("41d", "Overdue") is a day count. The long one names the column, so it has its own element.
const BARE_STATUS_TEXT = ['components/Card/CardItem.tsx {status.shortText}']

describe('a wrapping flex box holds no bare text (#2883)', () => {
  it('gives each name in a flex box its own element', () => {
    expect(bareTextInWrappingFlex()).toEqual(BARE_STATUS_TEXT)
  }, 120_000)
})

/** What a user-entered name looks like in an expression: `x.name`, `label`, `displayName(u)`, `columnName(c)`. */
const NAME_LIKE = /\b(name|label|title|username|email)\b|[a-z](Name|Label|Title)\b|_name\b/

/**
 * A name that is a bare string in a horizontal flex or grid box, whatever the box's classes (#2883): with no
 * `break-words` on the box the scan above cannot see it, and an unbroken name ran past its panel on a phone.
 */
function bareNamesInFlex(): Record<string, string[]> {
  const found: Record<string, string[]> = {}
  for (const [path, text] of Object.entries(sources)) {
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node) && /^[a-z]|Link$/.test(node.openingElement.tagName.getText())) {
        const cls = node.openingElement.attributes.properties.find(
          (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === 'className',
        )?.getText() ?? ''
        // A column that turns into a row at some width is a row there.
        const column = /(^|[\s"`])flex-col/.test(cls) && !/:flex-row/.test(cls)
        if (/(^|[\s"`:])(inline-)?(flex|grid)(?![-\w])/.test(cls) && !column) {
          for (const leaf of node.children.flatMap((c) => bareLeaves(c))) {
            const text = `{${leaf.getText()}}`
            // Quoted app copy inside the expression is not a name.
            if (NAME_LIKE.test(text.replace(/"[^"]*"/g, ''))) (found[path.replace('../', '')] ??= []).push(text.replace(/\s+/g, ' '))
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  return found
}

// Each hit is exact, so a new bare name fails until it gets its own `min-w-0 break-words` element or a reason here.
const BARE_NAMES_ALLOWED: Record<string, string[]> = {
  'components/Admin/UsersBulkBar.tsx': ['{a.label}'], // bulk action, app copy
  'components/Board/BoardActivityDrawer.tsx': ['{t.label}', '{w.label}'], // move type and period, app copy
  'components/Board/BoardSettingsFieldsTab.tsx': ['{opt.label}'], // field type, app copy
  'components/Board/BoardSettingsModal.tsx': ['{sectionLabel(t)}'], // settings section names and counts, app copy
  'components/Board/BoardSettingsSwimlaneFieldsTab.tsx': ['{opt.label}'], // field type, app copy
  'components/Board/BoardView.tsx': ['{label}'], // Children view switches, app copy
  // View menu options and densities, app copy
  'components/Board/BoardViewMenu.tsx': ['{label}', '{DENSITIES.map((d, i) => segment(d.label, density === d.value, () => onDensityChange(d.value), i === 0))}'],
  'components/Board/CardSectionsSettings.tsx': ['{s.name}'], // card section names, app copy
  // `title` is the parent row's own button element, which wraps its text; the hidden count is app copy
  'components/Board/ChildrenModeView.tsx': ['{title}', '{title}', '{phoneHiddenLabel(lane.hidden)}'],
  'components/Board/ColumnStaleCountButton.tsx': ['{label}'], // stale card count, app copy
  'components/Board/ComputedValueForm.tsx': ['{m.label}'], // calculation names, app copy
  // Each call returns a date input; the name is its accessible name
  'components/Board/CustomFieldOperatorEditor.tsx': [
    '{input(def.name, value.equals, (equals) => onChange({ kind: "date", equals }))}',
    '{input(`${def.name} before`, max, (v) => onChange({ kind: "date", equals: "", op, max: v }))}',
    '{input(`${def.name} after`, min, (v) => onChange({ kind: "date", equals: "", op, min: v }))}',
    '{input(`${def.name} from`, min, (v) => onChange({ kind: "date", equals: "", op, min: v, max }))}',
    '{input(`${def.name} to`, max, (v) => onChange({ kind: "date", equals: "", op, min, max: v }))}',
  ],
  'components/Board/FilterRowEditor.tsx': ['{label}', '{label}'], // entry and planned choices, app copy
  'components/Board/HistoryView.tsx': ['{label}'], // Moves / All activity, app copy
  'components/Board/LaneOrderControl.tsx': ['{label}'], // where lanes with no value go, app copy
  'components/Board/StageSettingsPanel.tsx': ['{label}'], // last sub-column choices, app copy
  'components/Board/ThresholdFields.tsx': ['{d.label}'], // threshold directions, app copy
  'components/Board/webhooks/WebhookStatusPill.tsx': ['{style.label}'], // status words, app copy
  'components/Card/CardChildrenTab.tsx': ['{c.name}'], // phone column buttons in a row that scrolls sideways
  // The bare label is the Compact chip (Expanded gives the name its own element). It fits its face at 768 and 1280px
  // with two columns (measured in e2e/bare-names-2883.spec.ts). In a narrower column a label too wide for its row is
  // dropped whole onto the row's clipped second line, so nothing runs past the card (#3317; checked by hand at 1280px
  // with eight columns). The due label is a date
  'components/Card/CardItem.tsx': ['{label.name}', '{dueInfo!.label}'],
  'components/Card/CardSummary.tsx': ['{stage(strip.previous?.name, "previous")}', '{stage(strip.current?.name, "current")}', '{stage(strip.next?.name, "next")}'], // returns its own element
  // Toast action buttons, app copy
  'components/Common/ToastRegion.tsx': ['{leadAction.label}', '{pending ? action.pendingLabel ?? `${action.label}…` : action.label}'],
  // The branch without `wrap`: every such caller passes access words and counts; a group name always passes `wrap`
  'components/Group/Browser/AccessBadge.tsx': ['{label}'],
  'components/Group/Browser/GroupTree.tsx': ['{rollup.label}'], // health rollup words, app copy
  'components/Group/GroupPageTabs.tsx': ['{t.label}'], // tab names, app copy
  'components/Group/MoveGroupDialog.tsx': ['{title}'], // the two assignment choices, app copy
  'components/Page/parts.tsx': ['{label ?? STATUS_TONE_LABEL[tone]}', '{label ?? STATUS_TONE_LABEL[tone]}'], // status words, app copy
}

describe('a user-entered name is never a bare string in a flex box (#2883)', () => {
  it('gives each name its own element, or lists why the text is not a name', () => {
    expect(bareNamesInFlex()).toEqual(BARE_NAMES_ALLOWED)
  }, 120_000)
})
