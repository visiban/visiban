/**
 * #2533: the unmocked-request guard lives in `e2e/fixtures/test.ts`, so a spec that takes `test`
 * straight from '@playwright/test' silently runs without it.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const E2E = resolve(__dirname, '../../e2e')

describe('every e2e spec runs under the API guard (#2533)', () => {
  it('imports test from ./fixtures/test', () => {
    const specs = readdirSync(E2E).filter((name) => name.endsWith('.spec.ts'))
    expect(specs.length).toBeGreaterThan(50)
    const offenders = specs.filter((name) => {
      const src = readFileSync(join(E2E, name), 'utf8')
      return !/^import \{ test\b[^}]*\} from '\.\/fixtures\/test'/m.test(src)
    })
    expect(offenders).toEqual([])
  })
})
