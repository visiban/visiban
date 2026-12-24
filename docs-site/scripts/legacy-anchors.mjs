// Anchors that a published link still names but no heading produces any more,
// added to the converted /next/ page (#3427). The v1.2.0 tag's README links
// these two; the sections moved off the board page, whose "Find the rest of the
// board docs" table now points to them.
export const legacyAnchors = {
  'features/board.md': { before: '## Find the rest of the board docs', ids: ['export--import', 'filters-and-search'] },
}

/** Add a page's legacy anchors before its heading, or at its end if that moved. */
export function addLegacyAnchors(rel, text) {
  const entry = legacyAnchors[rel]
  if (!entry) return text
  const shims = entry.ids.map((id) => `<a id="${id}"></a>`).join('\n')
  const at = text.indexOf(`\n${entry.before}\n`)
  return at < 0 ? `${text}\n${shims}\n` : `${text.slice(0, at)}\n${shims}\n${text.slice(at)}`
}
