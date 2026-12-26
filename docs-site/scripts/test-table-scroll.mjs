#!/usr/bin/env node
// Tests for src/scripts/table-scroll.js (#3428), against a minimal fake DOM.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../src/scripts/table-scroll.js', import.meta.url), 'utf8')

function element(tagName, textContent = '') {
  const attrs = {}
  const el = {
    tagName, textContent, dataset: {}, attrs, scrollWidth: 0, clientWidth: 0,
    setAttribute: (k, v) => { attrs[k] = v },
    removeAttribute: (k) => { delete attrs[k] },
    replaceWith: (box) => { el.box = box },
    append: (child) => { child.parent = el },
    closest: () => (tagName === 'TABLE' ? el.parent : el),
  }
  return el
}

const nodes = [element('H2', 'Limits'), element('TABLE'), element('TABLE')]
let observed
let notify
runInNewContext(source, {
  document: { querySelector: () => ({ querySelectorAll: () => nodes }), createElement: () => element('DIV') },
  ResizeObserver: class {
    constructor(callback) { notify = callback; observed = [] }
    observe(target) { observed.push(target) }
  },
})
const [, wide, narrow] = nodes
// The box keeps its size when only the table inside it grows, so both are watched.
assert.deepEqual(observed, [wide.box, wide, narrow.box, narrow])
Object.assign(wide.box, { scrollWidth: 900, clientWidth: 300 })
Object.assign(narrow.box, { scrollWidth: 300, clientWidth: 300 })
notify(observed.map((target) => ({ target })))
assert.deepEqual(wide.box.attrs, { role: 'region', tabindex: '0', 'aria-label': 'Table: Limits' })
assert.deepEqual(narrow.box.attrs, {})
assert.equal(narrow.box.dataset.name, 'Table: Limits (2)')
console.log('ok - only an overflowing table is a named, focusable region')

wide.box.scrollWidth = 300
notify([{ target: wide }])
assert.deepEqual(wide.box.attrs, {})
console.log('ok - the region goes away when the table fits again')
