import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_USER, CARD_BUSY, COLUMN_TODO } from './fixtures/board'

// #3317: about 1,000 Dense Compact cards on a 32-inch 4K board (3840 × 2160, six columns, one lane), resized to
// 3008. The check counts work, never time (#3563): a wall-clock limit failed on slow or busy CI hosts with no code
// change. Counts are the same at any CPU speed. The milliseconds are logged for information only; the large-board
// time budget belongs to the nightly run (#3330).
//
// Baseline for the resize (2026-12-27): 182 component renders, 4 layouts.
/** One extra render of every card is over 1,000, so this fails well before "all cards re-render". */
const MAX_RESIZE_RENDERS = 600
/** A forced reflow per card is about 1,000 layouts. */
const MAX_RESIZE_LAYOUTS = 20

/**
 * Counts the React components that render, through the hook React DevTools uses. It is installed by the test, so the
 * production bundle carries nothing for it. A subtree React did not clone did not render and is skipped.
 */
function installRenderCounter() {
  type Fiber = { tag: number; flags: number; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null }
  const w = window as unknown as { __renders: number; __commits: number; __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown }
  w.__renders = 0
  w.__commits = 0
  const COMPONENT_TAGS = [0, 1, 11, 14, 15] // function, class, forwardRef, memo, simple memo
  const PERFORMED_WORK = 1
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    checkDCE: () => {},
    onScheduleFiberRoot: () => {},
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
    onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
      w.__commits++
      const stack: Fiber[] = [root.current]
      for (let f = stack.pop(); f; f = stack.pop()) {
        if (COMPONENT_TAGS.includes(f.tag) && (!f.alternate || f.flags & PERFORMED_WORK)) w.__renders++
        if (f.alternate && f.child === f.alternate.child) continue
        for (let c = f.child; c; c = c.sibling) stack.push(c)
      }
    },
  }
}

test('1,000 Dense Compact cards resize without re-rendering or re-laying out every card', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 3840, height: 2160 })
  await page.addInitScript(() => localStorage.setItem('user:prefs:card-layout', 'compact'))
  await page.addInitScript(installRenderCounter)
  // The card faces re-read the clock every quarter hour; a fixed time keeps that render out of the count.
  await page.clock.setFixedTime(new Date('2026-06-15T12:07:00Z'))
  await routeAuth(page)
  const extra = Array.from({ length: Math.max(0, 6 - BOARD_FULL.columns.length) }, (_, i) => ({ ...COLUMN_TODO, id: 20 + i, uid: `colperf${i}x`, name: `Extra ${i + 1}`, position: 5 + i }))
  const columns = [...BOARD_FULL.columns, ...extra].slice(0, 6)
  const cards = Array.from({ length: 1000 }, (_, i) => ({
    ...CARD_BUSY, id: 10_000 + i, uid: `perf${String(i).padStart(8, '0')}`, title: `Deal ${i} logistics renewal`, column: columns[i % 6].id,
    position: Math.floor(i / 6), assignee: i % 3 ? BOARD_USER : null, due_date: i % 7 === 0 ? '2020-01-01' : null, labels: [],
    custom_field_values: [], blocker_count: 0, is_blocked: false,
  }))
  await routeBoard(page, { ...BOARD_FULL, card_density: 'dense', columns, cards } as unknown as typeof BOARD_FULL)
  const t0 = Date.now()
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByTestId('card-compact-row')).toHaveCount(1000, { timeout: 60_000 })

  // Waits for 30 frames in a row with no React commit: the board has finished reacting, however slow the host is.
  const settle = () => page.evaluate(() => new Promise<void>((resolve) => {
    const w = window as unknown as { __commits: number }
    let seen = w.__commits
    let quiet = 0
    const frame = () => {
      quiet = w.__commits === seen ? quiet + 1 : 0
      seen = w.__commits
      if (quiet >= 30) resolve()
      else requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }))
  await settle()
  const settledMs = Date.now() - t0

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const layouts = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'LayoutCount')!.value
  const renders = () => page.evaluate(() => (window as unknown as { __renders: number }).__renders)
  await page.evaluate(() => {
    const w = window as unknown as { __longest3317: number }
    w.__longest3317 = 0
    new PerformanceObserver((list) => { for (const e of list.getEntries()) w.__longest3317 = Math.max(w.__longest3317, e.duration) }).observe({ type: 'longtask' })
  })
  const mountRenders = await renders()
  // Proves the counter is attached: without it every count would be zero and the limits would pass.
  expect(mountRenders).toBeGreaterThan(1000)
  const layoutsBefore = await layouts()

  await page.setViewportSize({ width: 3008, height: 1692 })
  await settle()

  const resizeRenders = (await renders()) - mountRenders
  const resizeLayouts = (await layouts()) - layoutsBefore
  const longest = await page.evaluate(() => (window as unknown as { __longest3317: number }).__longest3317)
  const report = `resize renders=${resizeRenders} layouts=${resizeLayouts}; info only: settled=${settledMs}ms longest_longtask=${Math.round(longest)}ms`
  test.info().annotations.push({ type: 'perf', description: report })
  console.log(`PERF3317 ${report}`)
  expect(resizeRenders, 'component renders during the resize').toBeLessThan(MAX_RESIZE_RENDERS)
  expect(resizeLayouts, 'layouts during the resize').toBeLessThan(MAX_RESIZE_LAYOUTS)
})
