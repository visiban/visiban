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
  // Another control or surface gives the full text, on activation or elsewhere on screen.
  'components/Admin/EmailSettingsSection.tsx': 1, // saved SMTP values, also in the form fields
  'components/Board/BoardSettingsFieldsTab.tsx': 1, // field set chip; Field sets lists the name in full
  'components/Board/BoardSettingsModal.tsx': 1, // share URL, copy button
  'components/Board/BoardView.tsx': 1, // column drag ghost
  'components/Board/ColumnPolicyPopover.tsx': 1, // column header opens in full on focus
  'components/Board/FilterBar.tsx': 1, // read-only summary; the Filter panel lists it
  'components/Board/Lens/LensFocusBanner.tsx': 1, // the focused lane row wraps its label
  'components/Board/flowMetrics/AnalyticsSwimlanes.tsx': 1, // opens the lane
  'components/Board/flowMetrics/AttentionSection.tsx': 2, // opens the card
  'components/Board/flowMetrics/FlowChartPanels.tsx': 1, // opens the card
  'components/Board/webhooks/WebhookDetail.tsx': 1, // heading; the address row below wraps
  'components/Board/webhooks/WebhookList.tsx': 2, // opens the detail, which wraps both
  'components/Card/CardDetail.tsx': 2, // breadcrumbs return to the board at that place
  'components/Card/CardItem.tsx': 5, // card face (names, custom field chips); opening the card shows it
  'components/Card/CardPeekPopover.tsx': 2, // preview; opening the card shows it
  'components/Card/CardPeekSheet.tsx': 1, // label chip; the full card shows it
  'components/Card/CardRelationsSection.tsx': 2, // opens the related card
  'components/Card/ChildBoardPreview.tsx': 2, // the child board is one link away
  'components/Card/CustomFieldValueDisplay.tsx': 1, // chip; the card's Custom fields name it in full
  'components/Card/TrackChips.tsx': 1, // card face dimension chip; the card's Custom fields name it
  'components/Card/ChoiceValue.tsx': 1, // `wrap` is the full form
  'components/Card/FieldSetBlocks.tsx': 1, // card title above its own dialog
  'components/Card/MultiSelectChips.tsx': 1, // `fullText` is the full form
  'components/Common/CheckboxDropdown.tsx': 1, // opening lists the picked options
  'components/Common/HealthStatusControl.tsx': 1, // opens the popover, which wraps
  'components/Group/InviteLinkPanel.tsx': 2, // link URL, copy button
  'pages/AdminPage.tsx': 1, // link URL, copy button
  'components/Layout/UserMenu.tsx': 2, // the viewer's own name and email, also in Profile
  // Clips only in one state.
  'components/Board/ColumnHeader.tsx': 2, // wraps on focus (#2646)
  'components/Board/SwimlaneRow.tsx': 3, // wraps once the lane toggle opens, or with no toggle
  // The title does not offer the clipped text.
  'components/Common/SelectDropdown.tsx': 1, // title is the disabled reason, not the selected label
  // Not user-authored names.
  'components/Board/BoardCell.tsx': 2, // aria-hidden drag and empty-cell hints
  'components/Board/Lens/LensProvenanceBanner.tsx': 1,
  'components/Board/SampleGallery.tsx': 1, // built-in sample titles
  'components/Board/flowMetrics/FlowRow.tsx': 1,
  'components/Board/BulkActionToolbar.tsx': 1, // bulk error message
  'components/Common/ToastRegion.tsx': 1,
  // Still title-only: fixed-height headers where the name gives way by rule (#2333). Open on #2747.
  // This scan sees only clips paired with a `title`; text clipped with none is also open on #2747.
  // Navbar's third site is the search placeholder, app copy that the button's aria-label carries.
  'components/Board/InlineBoardName.tsx': 2,
  'components/Board/ShareBoardHeader.tsx': 1,
  'components/Group/BoardGroupPath.tsx': 1,
  'components/Layout/Navbar.tsx': 3,
}

describe('truncated names are not title-only (#2747)', () => {
  it('clips with a title only where the full text is reachable another way', () => {
    expect(clippedWithTitle()).toEqual(ALLOWED)
  // Parses most of the component tree, which outruns the default timeout on a loaded CI runner.
  }, 120_000)
})
