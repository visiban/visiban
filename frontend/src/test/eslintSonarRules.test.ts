// #2527: negative controls for the ESLint rules that mirror Sonar findings
// (S9383, S1082, S7727). Each rule must fire on the Sonar-shaped example and
// report nothing on the fixed shape, so a config edit can't silently disarm it.
// The type-aware rule is checked against eslint.typeaware.config.js (the
// frontend-lint-typeaware job); the two syntactic rules against
// eslint.config.js (`npm run lint`, the frontend-lint job).
import { describe, expect, it } from 'vitest'
import { ESLint } from 'eslint'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
// The scratch path is not a real file, so the type-aware run lints it through
// the default project rather than tsconfig.app.json.
const FILE = path.resolve(__dirname, 'scratchSonarMirror.tsx')

const mainLint = new ESLint({ cwd: ROOT })
const typeAwareLint = new ESLint({
  cwd: ROOT,
  overrideConfigFile: path.join(ROOT, 'eslint.typeaware.config.js'),
  overrideConfig: {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: { projectService: { allowDefaultProject: ['src/test/scratchSonarMirror.tsx'] } },
    },
  },
})

// A message with no ruleId is a parse failure ('parse-error') or an unused
// disable directive ('unused-directive'), so a fixed-shape snippet that fails
// to parse fails toEqual([]) instead of passing it vacuously.
//
// #2679: every call goes through one queue, as defensive serialization. All
// lints share the one virtual FILE (and the type-aware instance one
// projectService), so overlapping calls could in principle swap each other's
// snippet. That cross-talk was hypothesized in #2679 and not reproduced: in 12
// forced-timeout runs (limits 20 ms-1 s, retry: 1; in 5 of them the timed-out
// attempt's second lint ran after the retry had started) every retry got the
// right result, as did 200 overlapping unserialized lints of alternating
// snippets. The real fix there was widening the timeouts for loaded runners.
// Vitest does not cancel a timed-out body, so a straggler can still overlap its
// CI retry; the queue guarantees only that no two lintText calls ever run at
// the same time (a straggler's later lint waits behind the retry's).
let lintQueue: Promise<unknown> = Promise.resolve()
function rulesFired(eslint: Pick<ESLint, 'lintText'>, code: string): Promise<string[]> {
  const run = async () => {
    const [result] = await eslint.lintText(code, { filePath: FILE })
    return result.messages.map((m) => m.ruleId ?? (m.fatal ? 'parse-error' : 'unused-directive'))
  }
  const next = lintQueue.then(run, run)
  lintQueue = next.catch(() => undefined)
  return next
}

const PRELUDE = `export const load = async (): Promise<number> => 1\n`

describe('Sonar-mirroring ESLint rules', () => {
  it('S9383 (type-aware config): flags a floating promise, accepts an awaited or void one', async () => {
    const bad = PRELUDE + `export async function a() { load() }\n`
    const good = PRELUDE + `export async function a() { await load(); void load() }\n`
    expect(await rulesFired(typeAwareLint, bad)).toContain('@typescript-eslint/no-floating-promises')
    expect(await rulesFired(typeAwareLint, good)).toEqual([])
    // #2679: 16-35s on a healthy runner, but it timed out at 60s (and its retry with it) on a loaded one.
    // The first lint builds the whole TypeScript program; 180s leaves >5x headroom over the slowest pass.
  }, 180_000)

  it('rulesFired runs overlapping lints one at a time, each caller getting its own result (#2679)', async () => {
    // A stub whose lintText is slow and records how many calls are in flight. Without the queue
    // all five start together (max concurrency 5); with it they run strictly one after another.
    let inFlight = 0
    let maxInFlight = 0
    const stub = {
      lintText: async (code: string) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 15))
        inFlight -= 1
        return [{ messages: [{ ruleId: `rule-for-${code}` }] }]
      },
    } as unknown as Pick<ESLint, 'lintText'>

    const codes = ['a', 'b', 'c', 'd', 'e']
    const results = await Promise.all(codes.map((code) => rulesFired(stub, code)))

    expect(maxInFlight).toBe(1)
    expect(results).toEqual(codes.map((code) => [`rule-for-${code}`]))
  })

  it('S9383 stays out of the main config, and its disable comments are not reported unused there', async () => {
    const bad = PRELUDE + `export async function a() { load() }\n`
    const disabled =
      PRELUDE +
      `export async function a() {\n  // eslint-disable-next-line @typescript-eslint/no-floating-promises -- test\n  load()\n}\n`
    expect(await rulesFired(mainLint, bad)).toEqual([])
    expect(await rulesFired(mainLint, disabled)).toEqual([])
  }, 60_000)

  it('main config still reports an unused disable comment for any other rule', async () => {
    const code = `// eslint-disable-next-line no-control-regex -- test\nexport const x = 1\n`
    expect(await rulesFired(mainLint, code)).toEqual(['unused-directive'])
  }, 60_000)

  it('S1082 (main config): flags click without key handler, accepts a paired one', async () => {
    const bad = `export const A = () => <div onClick={() => undefined}>x</div>\n`
    const good = `export const A = () => <div onClick={() => undefined} onKeyDown={() => undefined}>x</div>\n`
    expect(await rulesFired(mainLint, bad)).toContain('jsx-a11y/click-events-have-key-events')
    expect(await rulesFired(mainLint, good)).toEqual([])
  }, 60_000)

  it('S7727 (main config): flags a function reference in an array callback, accepts an arrow', async () => {
    const bad = `const f = (n: number) => n > 1\nexport const r = [1, 2].map(f)\n`
    const good = `const f = (n: number) => n > 1\nexport const r = [1, 2].map((n) => f(n))\n`
    expect(await rulesFired(mainLint, bad)).toContain('unicorn/no-array-callback-reference')
    expect(await rulesFired(mainLint, good)).toEqual([])
  }, 60_000)
})
