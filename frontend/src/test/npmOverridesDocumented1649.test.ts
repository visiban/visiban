import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// #1649: `package.json` holds no comments, so each npm `overrides` entry is recorded on a docs page.
const root = resolve(__dirname, '../../..')
const SECTION = '## npm `overrides` pins in `frontend/package.json`'

/** The override names with no `### \`name\`` heading inside the section. */
function undocumented(names: string[], page: string): string[] {
  const start = page.indexOf(SECTION)
  if (start === -1) return names
  const section = page.slice(start + SECTION.length).split('\n## ')[0]
  return names.filter((name) => !section.includes(`\n### \`${name}\` `))
}

describe('npm overrides are documented (#1649)', () => {
  const overrides = JSON.parse(readFileSync(resolve(root, 'frontend/package.json'), 'utf8')).overrides ?? {}
  const page = readFileSync(resolve(root, 'docs/maintainers/security-scanners.md'), 'utf8')

  it('has an entry for every override', () => {
    expect(undocumented(Object.keys(overrides), page)).toEqual([])
  })

  it('reports an override without an entry, and every override when the section is gone', () => {
    expect(undocumented(['not-recorded'], page)).toEqual(['not-recorded'])
    expect(undocumented(['axios'], '# Another page')).toEqual(['axios'])
  })
})
