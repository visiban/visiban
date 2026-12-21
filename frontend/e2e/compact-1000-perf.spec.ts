import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_USER, CARD_BUSY, COLUMN_TODO } from './fixtures/board'

// #3317: about 1,000 Dense Compact cards on a 32-inch 4K board (3840 × 2160, six columns, one lane). Records the time
// to a settled layout and the longest long task during a 3840 → 3008 resize; fails only above 500 ms.
test('1,000 Dense Compact cards settle and resize without a long task over 500 ms', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 3840, height: 2160 })
  await page.addInitScript(() => localStorage.setItem('user:prefs:card-layout', 'compact'))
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
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  const settledMs = Date.now() - t0
  await page.evaluate(() => {
    const w = window as unknown as { __longest3317: number }
    w.__longest3317 = 0
    new PerformanceObserver((list) => { for (const e of list.getEntries()) w.__longest3317 = Math.max(w.__longest3317, e.duration) }).observe({ type: 'longtask' })
  })
  await page.setViewportSize({ width: 3008, height: 1692 })
  await page.evaluate(() => new Promise<void>((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => r())), 500)))
  const longest = await page.evaluate(() => (window as unknown as { __longest3317: number }).__longest3317)
  test.info().annotations.push({ type: 'perf', description: `settled ${settledMs} ms; longest long task in resize ${Math.round(longest)} ms` })
  console.log(`PERF3317 settled=${settledMs}ms longest_longtask=${Math.round(longest)}ms`)
  expect(longest).toBeLessThan(500)
})
