// Wide tables must scroll from the keyboard (#3428). Safari does not put a
// scrolling element in the tab order on its own, so each table gets a wrapper
// that scrolls, and becomes a focusable, named region only while the table is
// wider than it: a table that fits adds no tab stop. The table itself stays a
// real table, which `display: block` would take from Safari's screen reader.
;(() => {
  const root = document.querySelector('.sl-markdown-content')
  if (!root) return
  const used = new Map()
  let heading = ''
  const update = (box) => {
    if (box.scrollWidth > box.clientWidth) {
      box.setAttribute('role', 'region')
      box.setAttribute('tabindex', '0')
      box.setAttribute('aria-label', box.dataset.name)
    } else {
      for (const name of ['role', 'tabindex', 'aria-label']) box.removeAttribute(name)
    }
  }
  // Fires on first layout, on resize, and when a hidden tab panel is shown.
  const observer = new ResizeObserver((entries) => {
    for (const { target } of entries) update(target.closest('.table-scroll'))
  })
  for (const node of root.querySelectorAll('h1, h2, h3, h4, h5, h6, table')) {
    if (node.tagName !== 'TABLE') {
      heading = node.textContent.trim()
      continue
    }
    const name = heading ? `Table: ${heading}` : 'Table'
    used.set(name, (used.get(name) ?? 0) + 1)
    const box = document.createElement('div')
    box.className = 'table-scroll'
    // Two regions with one name cannot be told apart in a landmark list.
    box.dataset.name = used.get(name) > 1 ? `${name} (${used.get(name)})` : name
    node.replaceWith(box)
    box.append(node)
    observer.observe(box)
    observer.observe(node)
  }
})()
