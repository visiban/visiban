// Geometry probes for the one-line card faces, run in the page with `locator.evaluate`.
// Moved here from card-dense-overprint-3314.spec.ts so the Dense (#3314) and Compact (#3317) specs share them.

// Reads the face's geometry in the page. An item is "shown" when it sits on the row's first line; one wrapped onto
// the clipped second line was dropped whole. For each shown item the text-node Range rects must lie inside the
// item's own box (text overflowing a shrunk box is the overprint: border boxes alone never show it).
export function measure(rowEl: Element, minTitle: number) {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
  const cardEl = rowEl.closest('[data-card-id]') as HTMLElement
  const clip = rowEl.querySelector('[data-testid="card-metadata-row"]') as HTMLElement
  const cr = cardEl.getBoundingClientRect()
  const clipRect = clip.getBoundingClientRect()
  const rowRect = rowEl.getBoundingClientRect()
  const IDS = /^(card-status-line|card-blocked-indicator|card-stale-callout|card-secondary-|card-dense-field|card-weight|card-needs-reassignment)/
  const items: { id: string; el: HTMLElement; r: DOMRect }[] = []
  rowEl.querySelectorAll('[data-testid]').forEach((el) => {
    const id = el.getAttribute('data-testid')!
    if (!IDS.test(id) || id.endsWith('-sr')) return
    const r = el.getBoundingClientRect()
    if (r.width < 1) return
    if (getComputedStyle(el).visibility === 'hidden') return // #2924: a dropped `+1` is hidden, not drawn
    if (el.closest('[data-testid="card-metadata-row"]') && r.top >= clipRect.bottom - 0.5) return // dropped whole
    items.push({ id, el: el as HTMLElement, r })
  })
  const issues: string[] = []
  const textRects: { id: string; r: DOMRect }[] = []
  const droppedText = new Set<string>()
  const title = rowEl.querySelector('p') as HTMLElement
  const all = [...items, { id: 'title', el: title, r: title.getBoundingClientRect() }]
  for (const it of all) {
    const walker = document.createTreeWalker(it.el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const parent = (n as Text).parentElement!
      if (parent.closest('.sr-only') || !n.textContent!.trim()) continue
      if (parent.closest('[data-drop-word]') && getComputedStyle(parent).position === 'absolute') { droppedText.add(it.id); continue } // #2924: the lead's word, sr-only
      const range = document.createRange(); range.selectNodeContents(n)
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 1) continue
        if (it.id !== 'title' && r.top >= it.r.bottom - 0.5) { droppedText.add(it.id); continue } // word wrapped onto the item's clipped second line: dropped whole, glyph and name stay
        if (it.id !== 'title') {
          if (r.left < it.r.left - 0.5 || r.right > it.r.right + 0.5) issues.push(`${it.id}: text overflows its box`)
          if (r.bottom > clipRect.bottom + 0.5 || r.top < rowRect.top - 0.5 - 4) issues.push(`${it.id}: text outside the row`)
        }
        textRects.push({ id: it.id, r })
      }
    }
    if (it.id !== 'title' && it.el.scrollWidth > it.el.clientWidth + 1 && !droppedText.has(it.id) && !/card-dense-field/.test(it.id)) issues.push(`${it.id}: scrollWidth > clientWidth`)
    if (it.id !== 'title' && it.r.right > clipRect.right + 0.5 && it.el.closest('[data-testid="card-metadata-row"]')) issues.push(`${it.id}: cut by the row edge`)
    if (it.id !== 'title' && it.r.top < rowRect.top - 0.5 || it.r.bottom > rowRect.bottom + 0.5) issues.push(`${it.id}: box outside the row (${Math.round(it.r.top - rowRect.top)}..${Math.round(it.r.bottom - rowRect.top)} of ${Math.round(rowRect.height)})`)
    if (it.id !== 'title' && it.r.height > (it.id === 'card-dense-field' ? 2.75 : 1.5) * rem) issues.push(`${it.id}: wrapped (height ${it.r.height})`)
  }
  for (let i = 0; i < textRects.length; i++) for (let j = i + 1; j < textRects.length; j++) {
    const a = textRects[i], b = textRects[j]
    if (a.id !== b.id && a.r.left < b.r.right - 0.5 && b.r.left < a.r.right - 0.5 && a.r.top < b.r.bottom - 0.5 && b.r.top < a.r.bottom - 0.5) issues.push(`${a.id}/${b.id}: text overlaps`)
  }
  const avatar = clip.parentElement!.lastElementChild as HTMLElement | null
  const ar = avatar?.getBoundingClientRect()
  if (!ar || ar.left < cr.left || ar.right > cr.right || ar.top < cr.top || ar.bottom > cr.bottom) issues.push(`owner outside the card: ${JSON.stringify(ar)} card ${JSON.stringify(cr)} el ${(clip.parentElement!.lastElementChild as HTMLElement).outerHTML.slice(0, 120)}`)
  if (title.getBoundingClientRect().width < minTitle) issues.push(`title narrower than ${minTitle} (${title.getBoundingClientRect().width})`)
  // #3314 owner decision: the Reassign chip never drops at Dense; it is whole, inside the card and on the row.
  const chip = rowEl.querySelector('[data-testid="card-needs-reassignment"]')
  if (chip) {
    const c = chip.getBoundingClientRect()
    if (c.width < 8 || c.left < cr.left || c.right > cr.right || c.top < rowRect.top - 0.5 || c.bottom > rowRect.bottom + 0.5) issues.push(`Reassign chip not shown whole: ${JSON.stringify(c)}`)
    if (chip.scrollWidth > chip.clientWidth + 1) issues.push('Reassign chip text cut')
  }
  // The lead sits on the title's center line (a row taller than its drawn content would leave it at the top).
  const lead = rowEl.querySelector('[data-testid="card-status-line"], [data-testid="card-blocked-indicator"]')
  const center = (r: DOMRect) => r.top + r.height / 2
  if (lead && Math.abs(center(lead.getBoundingClientRect()) - center(title.getBoundingClientRect())) > 2) issues.push(`lead off the title center: ${center(lead.getBoundingClientRect())} vs ${center(title.getBoundingClientRect())}`)
  return { issues, rowHeight: rowRect.height, metaHeight: clipRect.height, shown: items.map((i) => i.id) }
}


// #3317: the Compact row (card-compact-row). An item is shown when it sits on the row's first line; one moved after
// the line break onto the clipped second line was dropped whole. Runs in the page (`evaluate`), so it is self-contained.
export function measureCompact(rowEl: Element, minTitle: number) {
  const cardEl = rowEl.closest('[data-card-id]') as HTMLElement
  const cr = cardEl.getBoundingClientRect()
  const rowRect = rowEl.getBoundingClientRect()
  const issues: string[] = []
  const items: { id: string; el: HTMLElement; r: DOMRect }[] = []
  for (const el of Array.from(rowEl.children) as HTMLElement[]) {
    const id = el.dataset.testid
    if (!id || el.classList.contains('sr-only')) continue
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.top >= rowRect.bottom - 0.5) continue // dropped whole (or the line break)
    items.push({ id, el, r })
  }
  const textRects: { id: string; r: DOMRect }[] = []
  for (const it of items) {
    if (it.r.left < cr.left - 0.5 || it.r.right > cr.right + 0.5) issues.push(`${it.id}: outside the card's border box`)
    if (it.r.top < rowRect.top - 0.5 || it.r.bottom > rowRect.bottom + 0.5) issues.push(`${it.id}: box outside the row`)
    if (it.id !== 'card-compact-title' && it.el.scrollWidth > it.el.clientWidth + 1) issues.push(`${it.id}: cut`)
    const walker = document.createTreeWalker(it.el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if ((n as Text).parentElement!.closest('.sr-only') || !n.textContent!.trim()) continue
      const range = document.createRange(); range.selectNodeContents(n)
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 1) continue
        if (it.id !== 'card-compact-title' && r.top >= it.r.bottom - 0.5) issues.push(`${it.id}: text wrapped`)
        // The title truncates with an ellipsis: its text box may run past the box, so it is clipped to it.
        const box = it.id === 'card-compact-title' ? new DOMRect(r.left, r.top, Math.min(r.right, it.r.right) - r.left, r.height) : r
        textRects.push({ id: it.id, r: box })
      }
    }
  }
  for (let i = 0; i < textRects.length; i++) for (let j = i + 1; j < textRects.length; j++) {
    const a = textRects[i], b = textRects[j]
    if (a.id !== b.id && a.r.left < b.r.right - 0.5 && b.r.left < a.r.right - 0.5 && a.r.top < b.r.bottom - 0.5 && b.r.top < a.r.bottom - 0.5) issues.push(`${a.id}/${b.id}: text overlaps`)
  }
  const shown = items.map((i) => i.id)
  const owner = items.find((i) => i.id === 'card-owner' || i.id === 'card-unassigned')
  if (!owner) issues.push('owner not on the line')
  else if (owner !== items[items.length - 1]) issues.push('owner not last')
  const title = items.find((i) => i.id === 'card-compact-title')
  if (!title) issues.push('title not on the line')
  else if (title.r.width < minTitle - 0.5) issues.push(`title narrower than ${minTitle} (${title.r.width})`)
  // `+N` whenever a value is hidden on a card of 170 px or more (the issue's acceptance; see rowDrop3317 for the floor).
  const hasValue = (id: string) => !!rowEl.querySelector(`[data-testid="${id}"]`)
  const hiddenValue = (['card-compact-v1', 'card-compact-v2'] as const).some((id) => hasValue(id) && !shown.includes(id))
  const glyph = items.find((i) => i.id === 'card-compact-signal-glyph')
  return { issues, shown, hiddenValue, more: shown.includes('card-compact-more'), rowHeight: rowRect.height, cardHeight: cr.height, cardWidth: cr.width, glyphX: glyph ? glyph.r.left - cr.left : null }
}
