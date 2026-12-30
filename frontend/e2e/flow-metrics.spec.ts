import { test, expect, type Page } from './fixtures/test'
import { BOARD_FULL, CARD } from './fixtures/board'
import {
  BREAKDOWN_GROUPS, answerMetric, attention, cards, comparison, cumulativeFlow, cycleTime, dwell, forecast, groupKeysOf, openAnalytics, owner, throughput, wipAge,
} from './fixtures/analytics'

// The Analytics Overview against mocked `metrics/*` and `analytics/` responses (#448, #2261, #2426). jsdom cannot
// lay out SVG or resolve the color tokens, so this is what checks that the
// charts actually draw, that the marks stay clickable through the stacked
// layers, and that the drawer opens over the page.

/** The page's own failure line: the throughput forecast (#1100) keeps alert regions of its own mounted. */
const pageAlert = (page: Page) => page.getByTestId('flow-metrics').locator('[role="alert"]:not([data-testid="throughput-forecast"] *)').filter({ hasText: /\S/ })

test.describe('flow metrics dashboard', () => {
  test('names the bottleneck, states the headline numbers, and one filter refetches every panel in one request', async ({ page }) => {
    await openAnalytics(page)
    const bottleneck = page.getByTestId('analytics-bottleneck')
    await expect(bottleneck.getByRole('heading', { name: 'Doing' })).toBeVisible()
    await expect(bottleneck).toContainText('Cards spend 2.1 days here, about half of the whole cycle.')
    await expect(page.getByTestId('analytics-tiles')).toContainText('14.5days')
    await expect(page.getByTestId('analytics-attention')).toContainText(cards[5].title)
    await expect(page.getByTestId('analytics-blocked')).toContainText('Waiting on security review')

    const requested: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.searchParams.get('days') === '30') requested.push(url.pathname.split('/').slice(-2, -1)[0])
    })
    await page.getByRole('button', { name: /, Date range$/ }).click()
    await page.getByRole('menuitem', { name: 'Last 30 days' }).click()
    // Every chart comes from one `metrics/overview` request (#2426), not one request per chart, and the
    // heatmap's `analytics/` waits for its Table view (#2778).
    await expect.poll(() => [...requested].sort()).toEqual(['overview'])
    await expect(page.getByTestId('flow-wip-age')).toBeVisible()
    expect(requested).toEqual(['overview'])
  })

  test('keeps Period in the URL (replace) and restores it on reload and from a copied link (#2318)', async ({ page }) => {
    await openAnalytics(page)
    await page.getByRole('button', { name: /, Date range$/ }).click()
    await page.getByRole('menuitem', { name: 'Last 30 days' }).click()
    await expect(page).toHaveURL(/view=analytics/)
    await expect(page).toHaveURL(/a_days=30/)
    await page.reload()
    await expect(page.getByRole('button', { name: /, Date range$/ })).toContainText('30')
    await page.getByRole('button', { name: /, Date range$/ }).click()
    await page.getByRole('menuitem', { name: 'Last 90 days' }).click()
    await expect(page).not.toHaveURL(/a_days/)
    // Replace, not push: the filter changes added no history entries, so Back leaves Analytics.
    await page.goBack()
    await expect(page).not.toHaveURL(/view=analytics/)
  })

  test('groups the Overview under the four questions (#2457)', async ({ page }) => {
    await openAnalytics(page)
    for (const name of ['What is happening?', 'How fast does work move?', 'Where is work stuck?', 'Why is it stuck?']) {
      await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible()
    }
  })

  test('a filter that matches nothing shows the no-match state, and Clear all filters restores the page (#2264)', async ({ page }) => {
    await openAnalytics(page)
    // Registered last, so it answers first: only a swimlane-filtered request is empty.
    const none = { none: { p50: null, p85: null, p95: null } }.none
    const emptyBodies: Record<string, unknown> = {
      'cycle-time': { ...cycleTime, sample_size: 0, percentiles: none, samples: [], cards: [] },
      throughput: { ...throughput, total: 0, median: null, samples: [], cards: [] },
      'cumulative-flow': { ...cumulativeFlow, days: [], bottleneck_column_uid: null },
      'wip-age': { ...wipAge, sample_size: 0, cycle_time_percentiles: none, samples: [], cards: [] },
    }
    for (const [name, body] of Object.entries(emptyBodies)) {
      answerMetric(page, name, (url) => (url.searchParams.has('swimlane_id') ? body : undefined))
    }
    await page.getByRole('button', { name: /, Swimlane$/ }).click()
    await page.getByRole('menuitem').first().click()
    const state = page.getByTestId('flow-no-match')
    await expect(state.getByRole('heading', { name: 'No cards match these filters' })).toBeVisible()
    await expect(state.getByRole('list', { name: 'Active filters' }).getByRole('button')).toHaveCount(1)
    await state.getByRole('button', { name: 'Clear all filters' }).click()
    await expect(state).toBeHidden()
    await expect(page.getByTestId('flow-wip-age')).toBeVisible()
  })

  test('has no sideways page scroll at 390px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openAnalytics(page)
    await expect(page.getByTestId('analytics-bottleneck').getByRole('heading', { name: 'Doing' })).toBeVisible()
    const fits = await page.getByTestId('analytics-page').evaluate((el) => el.scrollWidth <= el.clientWidth)
    expect(fits).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  })

  test('the flow row uses wip_count and completed_in_range, not the sample counts (#2287, #2288)', async ({ page }) => {
    await openAnalytics(page)
    await expect(page.getByTestId('flow-column-box').filter({ hasText: 'Doing' })).toContainText('11 now')
    await expect(page.getByTestId('flow-done-box')).toContainText('31')
    await expect(page.getByTestId('flow-done-box')).not.toContainText('24')
    const finished = page.getByTestId('flow-connector').filter({ hasText: 'finished' })
    await expect(finished).toContainText('1.6 avg / wk')
    await expect(finished).not.toContainText('1.7')
  })

  test('opens the column drawer from a column box and returns focus on close (#2262)', async ({ page }) => {
    await openAnalytics(page)
    const box = page.getByTestId('flow-column-box').filter({ hasText: 'Doing' })
    await expect(box).toBeVisible()
    await box.click()
    const drawer = page.getByRole('dialog', { name: 'Doing' })
    await expect(drawer).toBeVisible()
    await expect(drawer.getByText('Median time')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect(box).toBeFocused()
  })

  test('the flow row scrolls inside its panel at 390px and still opens the drawer (#2262)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openAnalytics(page)
    const row = page.getByTestId('flow-row')
    await expect(row).toBeVisible()
    expect(await row.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    const box = page.getByTestId('flow-column-box').filter({ hasText: 'Doing' })
    await box.click()
    await expect(page.getByRole('dialog', { name: 'Doing' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Doing' })).toBeHidden()
    await expect(box).toBeFocused()
  })

  test('the column drawer header keeps its title and buttons inside the drawer at 320px (#2847)', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await openAnalytics(page)
    await page.getByTestId('flow-column-box').filter({ hasText: 'Doing' }).click()
    const drawer = page.getByRole('dialog', { name: 'Doing' })
    await expect(drawer).toBeVisible()
    // Make the status text appear whatever the clipboard allows: it is the longest thing the header can hold.
    await drawer.getByRole('button', { name: 'Copy link' }).click()
    await expect(drawer.getByRole('status')).not.toBeEmpty()
    const geometry = await drawer.evaluate((el) => {
      const header = el.firstElementChild as HTMLElement
      const bounds = el.getBoundingClientRect()
      return {
        scrolls: header.scrollWidth > header.clientWidth,
        outside: Array.from(header.querySelectorAll('h2, button, [role="status"]')).filter((child) => {
          const box = child.getBoundingClientRect()
          return box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5
        }).length,
        titleWidth: header.querySelector('h2')!.getBoundingClientRect().width,
      }
    })
    expect(geometry.scrolls).toBe(false)
    expect(geometry.outside).toBe(0)
    // The title is never squeezed to a sliver beside the buttons: it wraps onto its own line first.
    expect(geometry.titleWidth).toBeGreaterThanOrEqual(64)
  })

  for (const width of [320, 390, 768]) {
    test(`the Needs attention Sort and Group controls fit the panel at ${width}px (#3109)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      // The controls show from two cards. The mock bodies are serialized per request, so widening the shared
      // fixture before the page loads is enough; it is put back for the next test.
      const original = { items: attention.items, cards: attention.cards }
      const second = { ...attention.items[0], card_uid: cards[4].uid, swimlane_id: BOARD_FULL.swimlanes[1]?.id ?? attention.items[0].swimlane_id, age_days: 20 }
      attention.items = [...original.items, second]
      attention.cards = [...original.cards, cards[4]]
      try {
        await checkControls(page, width)
      } finally {
        Object.assign(attention, original)
      }
    })
  }

  async function checkControls(page: Page, width: number) {
      await openAnalytics(page)
      const panel = page.getByTestId('analytics-attention')
      const sort = panel.getByRole('button', { name: /^Sort: Default order/ })
      const group = panel.getByRole('button', { name: /^Group by: None/ })
      await expect(sort).toBeVisible()
      await expect(group).toBeVisible()
      // Measured on the panel, not the page: the app shell hides page-level overflow.
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      const box = (await panel.boundingBox())!
      for (const trigger of [sort, group]) {
        const b = (await trigger.boundingBox())!
        expect(b.x).toBeGreaterThanOrEqual(box.x)
        expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5)
        // A phone-width trigger is a 44px touch target.
        if (width < 640) expect(b.height).toBeGreaterThanOrEqual(44)
      }
      // The menu opens inside the viewport, and a pick re-labels the trigger.
      await group.click()
      const option = page.getByRole('menuitemradio', { name: 'Swimlane' })
      const o = (await option.boundingBox())!
      expect(o.x).toBeGreaterThanOrEqual(0)
      expect(o.x + o.width).toBeLessThanOrEqual(width + 0.5)
      await option.click()
      await expect(panel.getByRole('button', { name: /^Group by: Swimlane/ })).toBeVisible()
      await expect(panel.getByTestId('attention-group').first()).toBeVisible()
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }

  test('a long owner name leaves a card row its title at 320px (#2847)', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    // The owner's name is the one thing in a row a user types. The mock bodies are serialized per request, so
    // renaming the shared fixture owner before the page loads is enough; it is put back for the next test.
    const longName = 'Bartholomew Featherstonehaugh-Cholmondeley the Third'
    const original = owner.display_name
    owner.display_name = longName
    try {
      await openAnalytics(page)
      await page.getByTestId('flow-throughput').getByRole('button', { name: /^Week of .*: [23] cards/ }).first().click()
      const drawer = page.getByRole('dialog')
      await expect(drawer).toBeVisible()
      const rows = drawer.locator('li > button').filter({ hasText: longName.slice(0, 10) })
      await expect(rows.first()).toBeVisible()
      const geometry = await rows.evaluateAll((buttons) => buttons.map((button) => {
        const [title, owner] = Array.from(button.children) as HTMLElement[]
        return { titleWidth: title.getBoundingClientRect().width, ownerFits: owner.getBoundingClientRect().right <= button.getBoundingClientRect().right + 0.5 }
      }))
      for (const row of geometry) {
        // The title keeps room beside the owner and the owner stays inside the row.
        expect(row.titleWidth).toBeGreaterThanOrEqual(64)
        expect(row.ownerFits).toBe(true)
      }
    } finally {
      owner.display_name = original
    }
  })

  test('draws all four charts with direct labels and percentile lines', async ({ page }) => {
    await openAnalytics(page)
    const cycle = page.getByTestId('flow-cycle-time')
    await expect(cycle.getByRole('img')).toContainText('85th · 8.1d')
    await expect(page.getByTestId('flow-throughput').getByRole('img')).toContainText('Median · 2')
    const cumulative = page.getByTestId('flow-cumulative')
    await expect(cumulative.getByRole('img')).toContainText('Doing')
    // The hatch must resolve: a broken url(#id) renders the band unfilled.
    const hatch = cumulative.locator('[data-band="col-doing"] polygon')
    const patternId = (await hatch.getAttribute('fill'))?.match(/url\(#(.+)\)/)?.[1]
    expect(patternId).toBeTruthy()
    await expect(cumulative.locator(`pattern[id="${patternId}"]`)).toHaveCount(1)
    await expect(page.getByTestId('flow-wip-age').getByRole('img')).toContainText('95th · 12.6d')
    const box = await cycle.getByRole('img').boundingBox()
    expect(box?.width).toBeGreaterThan(200)
  })

  test('a click reaches a mark through the image layer and opens the drawer', async ({ page }) => {
    await openAnalytics(page)
    await page.getByTestId('flow-wip-age').getByRole('button', { name: /Flow card 1,/ }).click()
    const drawer = page.getByRole('dialog', { name: 'Flow card 1' })
    await expect(drawer).toBeVisible()
    await expect(drawer.getByText('Pat Lee', { exact: true })).toBeVisible()
    await expect(drawer.getByText('Created in Backlog')).toBeVisible()
    expect((await drawer.boundingBox())?.width).toBe(540)
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
  })

  test('the aging dots are one tab stop, the arrow keys move between them, and Enter opens the drawer (#2787)', async ({ page }) => {
    await openAnalytics(page)
    const panel = page.getByTestId('flow-wip-age')
    const stop = panel.locator('[role="button"][tabindex="0"]')
    await expect(stop).toHaveCount(1)
    await stop.focus()
    const first = await stop.getAttribute('data-mark')
    await page.keyboard.press('ArrowRight')
    const next = panel.locator('[data-mark]:focus')
    await expect(next).toHaveCount(1)
    expect(await next.getAttribute('data-mark')).not.toBe(first)
    // The stop moved with focus, and Tab leaves the chart instead of visiting the next dot.
    await expect(next).toHaveAttribute('tabindex', '0')
    await page.keyboard.press('Tab')
    await expect(panel.locator('[data-mark]:focus')).toHaveCount(0)
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  test('the table is reachable with the keyboard and goes one column wide on a narrow screen', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 })
    await openAnalytics(page)
    // Throughput and Cycle time share a row from lg ("How fast does work move?"); below it they stack.
    const [first, second] = await Promise.all(
      [page.getByTestId('flow-throughput'), page.getByTestId('flow-cycle-time')].map((panel) => panel.boundingBox()),
    )
    expect(second?.y).toBeGreaterThan((first?.y ?? 0) + (first?.height ?? 0) - 1)
    const panels = [page.getByTestId('flow-cycle-time')]
    await panels[0].getByRole('button', { name: 'table' }).click()
    const region = panels[0].getByRole('region', { name: 'Cycle time per card' })
    await region.focus()
    await expect(region).toBeFocused()
    await expect(region.getByRole('button', { name: CARD.title })).toBeVisible()
  })
})

test.describe('dwell heatmap at 390px (#3304)', () => {
  test('the panel does not overflow, Edit column thresholds shows, and a tier cell keeps its days and word on one line', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const COLS = ['Discovery', 'Qualification', 'Proposal', 'Negotiation', 'Legal review', 'Commit']
    await openAnalytics(page)
    // Registered after openAnalytics, so it wins: 123.4 days against the 7-day threshold is a Stale cell.
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/analytics/**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          // Six columns of wide values, so the cells have to compete for width at 390px; the changes and
          // per-column map put the info card and the clock headings on screen.
          days: 90, columns: COLS, done_columns: [], board_medians: {},
          swimlanes: [{
            id: BOARD_FULL.swimlanes[0].id, name: 'Lane', avg_days_per_column: Object.fromEntries(COLS.map((c) => [c, 123.4])), is_outlier: {},
            age_avg_days_per_column: Object.fromEntries(COLS.map((c) => [c, 123.4])), deal_velocity_days: 5, stalled_cards: [],
          }],
          stalled_threshold_days: 7, staleness_threshold_days: 7, stale_warning_pct: 50,
          column_stale_threshold_days: Object.fromEntries(COLS.map((c) => [c, 7])),
          threshold_changes: [
            { column_name: 'Discovery', changed_at: '2026-06-03T12:00:00Z', old_value: '', new_value: '14' },
            { column_name: null, changed_at: '2026-05-20T12:00:00Z', old_value: '10', new_value: '7' },
          ],
          threshold_changes_total: 2,
        }),
      }),
    )
    const panel = page.getByTestId('analytics-flow')
    await panel.getByRole('button', { name: 'table' }).click()
    const scroller = page.getByTestId('dwell-scroller')
    await expect(scroller).toBeVisible()
    // At the right of the panel header, beside Chart | Table, and still on screen at 390px.
    const edit = page.getByRole('button', { name: 'Edit column thresholds' })
    await expect(edit).toBeVisible()
    const header = panel.getByRole('heading', { name: 'How work flows' }).locator('xpath=ancestor::div[contains(@class,"justify-between")][1]')
    const [headerBox, editBox, titleBox] = [await header.boundingBox(), await edit.boundingBox(), await panel.getByRole('heading', { name: 'How work flows' }).boundingBox()]
    expect(editBox!.x).toBeGreaterThan(titleBox!.x)
    expect(editBox!.x + editBox!.width).toBeLessThanOrEqual(headerBox!.x + headerBox!.width + 1)
    // The footnote card renders and fits inside the panel's own box.
    const card = page.getByTestId('dwell-threshold-changes')
    await expect(card).toBeVisible()
    const [cardBox, panelBox] = [await card.boundingBox(), await panel.boundingBox()]
    expect(cardBox!.x).toBeGreaterThanOrEqual(panelBox!.x - 1)
    expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width + 1)
    // The panel's own box, not the page: the app shell is overflow-hidden, so a page-level check cannot fail.
    const fits = await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
    expect(fits).toBe(true)
    const cell = scroller.locator('td').filter({ hasText: 'Stale' }).first()
    await expect(cell).toBeVisible()
    await expect(cell).toContainText(/123\.4d/)
    // Every visible fragment (glyph, days, word; the sr-only suffix is out of flow) shares one line.
    const tops = await cell.evaluate((el) => {
      const range = document.createRange()
      const set = new Set<number>()
      for (const n of Array.from(el.childNodes)) {
        if (n instanceof HTMLElement && n.classList.contains('sr-only')) continue
        range.selectNodeContents(n)
        for (const r of Array.from(range.getClientRects())) if (r.width > 0) set.add(Math.round(r.top / 4))
      }
      return set.size
    })
    expect(tops).toBe(1)
  })
})

test.describe('analytics swimlanes view (#2267)', () => {

  async function openSwimlanes(page: Page) {
    await openAnalytics(page)
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/metrics/swimlanes/**`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(comparison) }),
    )
    await page.getByRole('navigation', { name: 'Analytics views' }).getByRole('link', { name: 'Swimlanes' }).click()
    await expect(page.getByTestId('swimlanes-finding')).toBeVisible()
  }

  test('shows the rows, and a swimlane name opens the filtered Overview', async ({ page }) => {
    await openSwimlanes(page)
    await expect(page.getByTestId('swimlane-row')).toHaveCount(3)
    await expect(page.getByTestId('swimlane-row').first()).toContainText('Slower than the board')
    await expect(page.getByTestId('swimlane-row').nth(2)).toContainText('No median yet: only 4 cards finished.')
    await page.getByTestId('swimlane-row').first().getByRole('button').click()
    await expect(page.getByTestId('flow-wip-age')).toBeVisible()
    await expect(page.getByRole('button', { name: /, Swimlane$/ })).toBeVisible()
  })

  test('has no sideways page scroll at 390px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openSwimlanes(page)
    const first = page.getByTestId('swimlane-row').first()
    await expect(first.getByRole('button')).toBeVisible()
    for (const text of ['Cycle time', 'Trend in period', 'Blocked time', 'in progress']) {
      await expect(first.getByText(text).first()).toBeVisible()
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    expect(await page.getByTestId('analytics-page').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
})

test.describe('flow metrics breakdown (#2268)', () => {
  test('breaking down by swimlane colors the charts, and the legend isolates one group', async ({ page }) => {
    await openAnalytics(page)
    const grouped = (name: string, build: (url: URL) => unknown) =>
      answerMetric(page, name, (url) => (url.searchParams.get('group_by') === 'swimlane' ? build(url) : undefined))
    const grouping = (extra: (g: (typeof BREAKDOWN_GROUPS)[number]) => object) => ({
      by: 'swimlane', field_id: null, excluded: 0, groups: BREAKDOWN_GROUPS.map((g) => ({ ...g, ...extra(g) })),
    })
    await grouped('cycle-time', () => ({
      ...cycleTime,
      samples: cycleTime.samples.map((s, n) => ({ ...s, group_keys: groupKeysOf(n) })),
      grouping: grouping(() => ({ sample_size: 12, percentiles: cycleTime.percentiles })),
    }))
    await grouped('throughput', () => ({
      ...throughput,
      samples: throughput.samples.map((s) => ({
        ...s,
        by_group: BREAKDOWN_GROUPS.map((g, i) => ({ key: g.key, count: i === 0 ? s.count : 0, card_uids: [] })),
      })),
      grouping: grouping(() => ({ total: 12, median: 1 })),
    }))
    await grouped('wip-age', () => ({
      ...wipAge,
      samples: wipAge.samples.map((s, n) => ({ ...s, group_keys: groupKeysOf(n) })),
      grouping: grouping(() => ({ sample_size: 6 })),
    }))
    await grouped('dwell', () => ({
      ...dwell,
      grouping: grouping((g) => ({ sample_size: 12, columns: dwell.columns.map((c, i) => ({ ...c, percentiles: { ...c.percentiles, p50: 1 + i + Number(g.key) } })) })),
    }))

    await page.getByRole('button', { name: 'Break down by swimlane' }).click()
    const legend = page.getByTestId('group-legend')
    await expect(legend).toBeVisible()
    await expect(page.getByTestId('time-bar-group')).toHaveCount(2)
    await expect(page.getByTestId('flow-throughput')).toContainText('stacked by swimlane')

    const marks = page.getByTestId('flow-cycle-time').locator('circle[data-group-color]')
    await expect(marks.first()).not.toHaveAttribute('opacity')
    await legend.getByRole('button', { name: 'Platform' }).click()
    await expect(legend.getByRole('button', { name: 'Platform' })).toHaveAttribute('aria-pressed', 'true')
    // Odd-numbered samples belong to Growth and drop to 20%.
    await expect(marks.nth(1)).toHaveAttribute('opacity', '0.2')
    await expect(marks.nth(0)).toHaveAttribute('opacity', '1')
    await legend.getByRole('button', { name: 'Platform' }).click()
    await expect(marks.nth(1)).not.toHaveAttribute('opacity')
  })

  test('at 390px a breakdown adds no sideways scroll and keeps the legend and filter segments visible', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openAnalytics(page)
    answerMetric(page, 'cycle-time', (url) => {
      if (url.searchParams.get('group_by') !== 'swimlane') return undefined
      const grouping = { by: 'swimlane', field_id: null, excluded: 0, groups: BREAKDOWN_GROUPS.map((g) => ({ ...g, sample_size: 12, percentiles: cycleTime.percentiles })) }
      return { ...cycleTime, samples: cycleTime.samples.map((s, n) => ({ ...s, group_keys: groupKeysOf(n) })), grouping }
    })
    await page.getByRole('button', { name: 'Break down by swimlane' }).scrollIntoViewIfNeeded()
    await expect(page.getByRole('button', { name: 'Break down by swimlane' })).toBeVisible()
    await page.getByRole('button', { name: 'Break down by swimlane' }).click()
    const chip = page.getByTestId('group-chip').first()
    await expect(chip).toBeVisible()
    await expect(page.getByRole('button', { name: 'Break down by none' })).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
})

// The server's analytics limits (#2428, #2645), as the browser receives them on a filter change.
test.describe('analytics refusals (#2787)', () => {
  async function refuse(page: Page, status: number, code: string) {
    await openAnalytics(page)
    const seen = { requests: 0 }
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/metrics/overview/**`, (route) => {
      seen.requests += 1
      return route.fulfill({ status, headers: { 'Retry-After': '1' }, contentType: 'application/json', body: JSON.stringify({ code }) })
    })
    await page.getByRole('button', { name: /, Date range$/ }).click()
    await page.getByRole('menuitem', { name: 'Last 30 days' }).click()
    return seen
  }
  // The page keeps the last load under the failure line (#2786).
  const expectKept = async (page: Page) => {
    await expect(pageAlert(page)).toContainText('The numbers below are from the last load.')
    await expect(page.getByTestId('flow-wip-age').locator('[data-mark]').first()).toBeVisible()
  }

  test('busy: retries once on its own, then offers Retry', async ({ page }) => {
    const seen = await refuse(page, 503, 'analytics_busy')
    // The mocked API is cross-origin, so Retry-After is not readable and the 10 s default applies.
    await expect(pageAlert(page)).toContainText('Analytics is busy right now.', { timeout: 20_000 })
    await expectKept(page)
    expect(seen.requests).toBe(2)
    await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  })

  for (const [name, status, code, copy] of [
    ['too large', 422, 'analytics_too_large', 'This board has more history than this server is set up to analyze.'],
    ['timed out', 503, 'analytics_timeout', 'This took longer than the server allows.'],
  ] as const) {
    test(`${name}: says what to do, is not retried and offers no Retry`, async ({ page }) => {
      const seen = await refuse(page, status, code)
      await expect(pageAlert(page)).toContainText(copy)
      await expectKept(page)
      expect(seen.requests).toBe(1)
      await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0)
    })
  }
})

test.describe('analytics URL state (#2787)', () => {
  const lane = BOARD_FULL.swimlanes[0]
  const label = BOARD_FULL.labels[0]

  test('Swimlane, Label and Break down by are restored from the URL, survive a reload and leave it when cleared', async ({ page }) => {
    const sent: URLSearchParams[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname.endsWith('/metrics/overview/')) sent.push(url.searchParams)
    })
    await openAnalytics(page, { query: `&a_swimlane=${lane.id}&a_label=${label.id}&a_by=swimlane` })
    for (const reload of [false, true]) {
      if (reload) await page.reload()
      await expect(page.getByRole('button', { name: /, Swimlane$/ })).toContainText(lane.name)
      await expect(page.getByRole('button', { name: /, Label$/ })).toContainText(label.name)
      await expect(page.getByRole('button', { name: 'Break down by swimlane' })).toHaveAttribute('aria-pressed', 'true')
      expect(sent.at(-1)?.get('swimlane_id')).toBe(String(lane.id))
      expect(sent.at(-1)?.get('label_id')).toBe(String(label.id))
      expect(sent.at(-1)?.get('group_by')).toBe('swimlane')
    }
    await page.getByRole('button', { name: 'Break down by none' }).click()
    await expect(page).not.toHaveURL(/a_by=/)
    await expect(page).toHaveURL(new RegExp(`a_swimlane=${lane.id}`))
  })

  test('the view, Group lanes by and Sort round-trip, and the view links carry real addresses', async ({ page }) => {
    const board = {
      ...BOARD_FULL,
      swimlane_custom_field_definitions: [{ id: 5, name: 'Region', field_type: 'dropdown', options: ['North'], position: 0 }],
    } as unknown as typeof BOARD_FULL
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/metrics/swimlanes/**`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(comparison) }))
    await openAnalytics(page, { board })
    const views = page.getByRole('navigation', { name: 'Analytics views' })
    const link = views.getByRole('link', { name: 'Swimlanes' })
    // What a modifier-click or "Copy link" would open (#2787).
    const href = await link.getAttribute('href')
    expect(href).toBe('?view=analytics&a_tab=swimlanes')
    await link.click()
    await expect(page).toHaveURL(/a_tab=swimlanes/)
    await page.getByRole('button', { name: 'Group lanes by' }).click()
    await page.getByRole('menuitem', { name: 'Region' }).click()
    await page.getByRole('button', { name: 'Sort' }).click()
    await page.getByRole('menuitem', { name: 'Fastest first' }).click()
    await expect(page).toHaveURL(/a_group=5/)
    await expect(page).toHaveURL(/a_sort=fastest/)
    await page.reload()
    await expect(page.getByRole('button', { name: 'Group lanes by' })).toContainText('Region')
    await expect(page.getByRole('button', { name: 'Sort' })).toContainText('Fastest first')
    // The link's address, opened cold, lands on the view it names.
    await page.goto(`/boards/${BOARD_FULL.id}${href}`)
    await expect(page.getByTestId('swimlanes-finding')).toBeVisible()
  })
})

// #1100: the forecast asks only on submit, and its answer goes when the page's filters do.
test.describe('throughput forecast', () => {
  const asked = (page: Page) => {
    const sent: URLSearchParams[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname.endsWith('/metrics/forecast/')) sent.push(url.searchParams)
    })
    return sent
  }

  test('sends nothing before submit, then one request, and answers both questions', async ({ page }) => {
    const sent = asked(page)
    await openAnalytics(page)
    const panel = page.getByTestId('throughput-forecast')
    await expect(panel.getByRole('heading', { name: 'Throughput forecast', level: 2 })).toBeVisible()
    await expect(page.getByTestId('analytics-q-fast').getByTestId('throughput-forecast')).toBeVisible()
    await panel.getByLabel('Number of cards').fill('12')
    expect(sent).toHaveLength(0)

    await panel.getByLabel('Number of cards').press('Enter')
    await expect(panel.getByTestId('forecast-headline')).toContainText('In most runs, the next 12 cards to finish were done by')
    await expect(panel.getByRole('list', { name: 'Results by share of runs' }).getByRole('listitem')).toHaveCount(3)
    await expect(panel.getByText(/^As of .* Based on 41 cards finished on 27 different days/)).toBeVisible()
    await expect(panel.getByRole('img', { name: /^Spread of runs/ })).toBeVisible()
    expect(sent.map((params) => params.toString())).toEqual(['days=90&cards=12'])

    await panel.getByText('How many by a date?').click()
    await expect(panel.getByTestId('forecast-result')).toContainText('The question changed. Select Show card counts for a new forecast.')
    await panel.getByRole('button', { name: 'Show card counts' }).click()
    await expect(panel.getByTestId('forecast-headline')).toContainText('In most runs, at least 9 cards were finished by')
    await expect(panel.getByRole('list', { name: 'Results by share of runs' }).getByRole('listitem')).toHaveCount(3)
    expect(sent).toHaveLength(2)
    expect([sent[1].has('by_date'), sent[1].has('cards')]).toEqual([true, false])

    // The table is the chart's keyboard path, and its scroll region takes focus.
    await panel.getByRole('button', { name: 'table', exact: true }).click()
    const table = panel.getByRole('region', { name: 'Runs per result' })
    await expect(table.getByRole('columnheader', { name: 'Cards finished' })).toBeVisible()
    await table.focus()
    await expect(table).toBeFocused()
  })

  test('a filter change removes the answer, says so, and does not ask again', async ({ page }) => {
    const sent = asked(page)
    await openAnalytics(page)
    const panel = page.getByTestId('throughput-forecast')
    await panel.getByRole('button', { name: 'Show dates' }).click()
    await expect(panel.getByTestId('forecast-headline')).toBeVisible()
    // Scrolled there first: a scroll that is still arriving would dismiss the menu the click opens.
    const period = page.getByRole('button', { name: /, Date range$/ })
    await period.scrollIntoViewIfNeeded()
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    await period.click()
    await page.getByRole('menuitem', { name: 'Last 30 days' }).click()
    await expect(panel.getByTestId('forecast-headline')).toHaveCount(0)
    await expect(panel.getByTestId('forecast-result')).toContainText("The page's filters or numbers changed. Select Show dates for a new forecast.")
    await expect(panel).toContainText('Uses cards finished in the last 30 days: the whole board.')
    expect(sent).toHaveLength(1)
  })

  test('too little history shows what is missing, with no rows and no chart', async ({ page }) => {
    await openAnalytics(page)
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/metrics/forecast/**`, (route) => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify(forecast(new URL(route.request().url()), {
        history: 'insufficient', finish_dates: null, histogram: [], runs: 0,
        sample: { first_day: '2026-01-01', last_day: '2026-01-08', days: 8, finished: 3, finish_days: 3 },
      })),
    }))
    const panel = page.getByTestId('throughput-forecast')
    await panel.getByRole('button', { name: 'Show dates' }).click()
    await expect(panel.getByTestId('forecast-result')).toContainText('Not enough history to forecast yet')
    await expect(panel.getByRole('list')).toHaveCount(0)
    await expect(panel.getByRole('img')).toHaveCount(0)
  })

  for (const width of [320, 390, 768]) {
    test.describe(`at ${width}px with touch`, () => {
      test.use({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true })

      test('fits the panel, with 44px targets and percentile labels apart', async ({ page }) => {
        await openAnalytics(page)
        const panel = page.getByTestId('throughput-forecast')
        // Retried: a chart draws at its default width until its ResizeObserver reports the real one, so a read
        // right after the answer appears can catch that first draw. An overflow that stays still fails.
        const fits = () => expect(async () => {
          for (const id of ['analytics-page', 'throughput-forecast']) {
            expect(await page.getByTestId(id).evaluate((el) => el.scrollWidth <= el.clientWidth), id).toBe(true)
          }
        }).toPass({ timeout: 5_000 })
        const tall = async (targets: ReturnType<Page['locator']>[]) => {
          for (const target of targets) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        }
        const labelsApart = async () => {
          const boxes = await panel.locator('[data-testid^="forecast-line-"] text').evaluateAll((els) => els.map((el) => {
            const { left, right } = el.getBoundingClientRect()
            return { left, right }
          }))
          expect(boxes).toHaveLength(3)
          const frame = (await panel.boundingBox())!
          boxes.sort((a, b) => a.left - b.left).forEach((box, i) => {
            if (i > 0) expect(box.left).toBeGreaterThanOrEqual(boxes[i - 1].right)
            expect(box.left).toBeGreaterThanOrEqual(frame.x)
            expect(box.right).toBeLessThanOrEqual(frame.x + frame.width)
          })
        }
        const chips = panel.locator('fieldset label')
        await tall([chips.nth(0), chips.nth(1), panel.getByLabel('Number of cards'), panel.getByRole('button', { name: 'Show dates' })])
        await panel.getByLabel('Number of cards').press('Enter')
        await expect(panel.getByTestId('forecast-headline')).toBeVisible()
        // Focus left the field, so a phone's keyboard closes over the answer.
        await expect(panel.getByRole('button', { name: 'Show dates' })).toBeFocused()
        await fits()
        await labelsApart()

        await chips.nth(1).click()
        await tall([panel.getByLabel('Finished by'), panel.getByRole('button', { name: 'Show card counts' })])
        await panel.getByRole('button', { name: 'Show card counts' }).click()
        await expect(panel.getByTestId('forecast-headline')).toContainText('at least 9 cards')
        await fits()
        await labelsApart()
      })
    })
  }
})

test.describe('cycle time by a card field (#1103)', () => {
  const CHOICE = 'Expedite because the regulator set a filing date that cannot move at all'
  const UNBROKEN = 'Expedite-or-else-the-whole-quarterly-filing-is-late-again'
  const board = {
    ...BOARD_FULL,
    custom_field_definitions: [{ id: 3, name: 'Class', field_type: 'dropdown', choices: [CHOICE, UNBROKEN], position: 0 }],
  } as typeof BOARD_FULL

  for (const width of [390, 768, 1280]) {
    test(`long choice names fit the panel at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await openAnalytics(page, { board })
      answerMetric(page, 'cycle-time', (url) => {
        if (url.searchParams.get('group_by') !== 'custom_field') return undefined
        const groups = [CHOICE, UNBROKEN].map((name, i) => ({ key: name, name, member_keys: [name], archived: false, sample_size: i === 0 ? 12 : 3, percentiles: cycleTime.percentiles }))
        return { ...cycleTime, grouping: { by: 'custom_field', field_id: 3, excluded: 7, excluded_percentiles: cycleTime.percentiles, groups } }
      })
      await page.getByRole('button', { name: 'Break down by Class' }).click()
      const panel = page.getByTestId('parent-breakdown')
      await expect(panel.getByRole('heading', { name: 'Cycle time by Class' })).toBeVisible()
      await expect(panel.getByTestId('parent-breakdown-row')).toHaveCount(3)
      await expect(panel.getByRole('button')).toHaveCount(0)
      // The app shell hides page overflow, so measure the panel and each row's parts instead.
      const spill = await panel.evaluate((el) => {
        const right = el.getBoundingClientRect().right
        return [el, ...Array.from(el.querySelectorAll('*'))].filter((n) => n.getBoundingClientRect().right > right + 0.5 || n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0).length
      })
      expect(spill).toBe(0)
      await panel.screenshot({ path: `test-results/class-cycle-time-1103-${width}.png` })
    })
  }
})
