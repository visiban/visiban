import { test, expect } from './fixtures/test'
import { BOARD_LIST_ITEM } from './fixtures/board'
import { routeAuth } from './helpers'

// #3024: Home's create actions, ⌘K to their dialogs, and the empty live regions.

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'

test.beforeEach(async ({ page }) => {
  await routeAuth(page)
})

test('the empty load and action error regions add no band under the greeting', async ({ page }) => {
  await page.goto('/')
  const heading = page.getByRole('heading', { name: 'All boards' })
  await expect(heading).toBeVisible()
  const gaps = await page.getByTestId('dashboard-action-error').evaluate((actionError) => {
    const column = actionError.parentElement as HTMLElement
    // Skip zero-height children too: an empty region left in the flow is itself first and flush with
    // the top, and only the content after it shows the gap it adds.
    const inFlow = Array.from(column.children).filter(
      (el) => getComputedStyle(el).position !== 'absolute' && el.getBoundingClientRect().height > 0,
    )
    return {
      first: inFlow[0].getBoundingClientRect().top - column.getBoundingClientRect().top,
      padding: parseFloat(getComputedStyle(column).paddingTop),
      regions: [actionError, actionError.previousElementSibling as Element].map((el) => getComputedStyle(el).position),
    }
  })
  // The first visible in-flow child starts the column: no gap from an empty region sits above it.
  expect(Math.abs(gaps.first - gaps.padding)).toBeLessThanOrEqual(1)
  expect(gaps.regions).toEqual(['absolute', 'absolute'])
})

for (const [command, dialog] of [['New board', 'New Board'], ['Import board', 'Import Board'], ['New group', 'New group']] as const) {
  test(`⌘K ${command} opens its dialog with focus inside it`, async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'All boards' })).toBeVisible()
    await page.keyboard.press(`${modifier}+k`)
    const input = page.getByRole('combobox', { name: 'Command palette search' })
    await input.fill(command)
    await expect(page.getByRole('option', { name: command, exact: true })).toBeVisible()
    await page.keyboard.press('Enter')
    const opened = page.getByRole('dialog', { name: dialog })
    await expect(opened).toBeVisible()
    await expect(input).toHaveCount(0)
    await expect.poll(() => opened.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  })
}

for (const [width, height] of [[320, 640], [390, 844], [768, 1024]] as const) {
  test(`at ${width}px New group sits above the board list, not under it`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto('/')
    const boards = page.getByRole('heading', { name: 'All boards' })
    await expect(boards).toBeVisible()
    const button = page.getByRole('button', { name: 'New group', exact: true })
    const box = (await button.boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual((await boards.boundingBox())!.y)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    if (width < 640) expect(box.height).toBeGreaterThanOrEqual(44)
    await button.click()
    await expect(page.getByRole('dialog', { name: 'New group' })).toBeVisible()
  })
}

test('the header controls fit a 320px phone with Import still there', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/')
  const banner = page.getByRole('banner')
  await expect(banner.getByRole('button', { name: 'Import' })).toBeVisible()
  await expect(banner.getByRole('button', { name: 'New board' })).toBeHidden()
  // The header does not clip, so a page scrollWidth check cannot see this: measure each control.
  const outside = await banner.evaluate((header) => Array.from(header.querySelectorAll('button, a'))
    .map((el) => ({ name: el.getAttribute('aria-label') ?? el.textContent ?? '', box: el.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && (box.left < -0.5 || box.right > window.innerWidth + 0.5))
    .map(({ name }) => name))
  expect(outside).toEqual([])
})

for (const [overlay, open, name] of [['shortcuts overlay', 'Shift+?', 'Keyboard shortcuts'], ['navigation drawer', '[', 'Main navigation']] as const) {
  test(`⌘K over the ${overlay} does not stack a dialog on it`, async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'All boards' })).toBeVisible()
    await page.keyboard.press(open)
    await expect(page.getByRole('dialog', { name })).toBeVisible()
    await page.keyboard.press(`${modifier}+k`)
    const input = page.getByRole('combobox', { name: 'Command palette search' })
    await input.fill('New board')
    const option = page.getByRole('option', { name: /New board/ })
    await expect(option).toHaveAttribute('aria-disabled', 'true')
    await expect(option).toHaveAccessibleDescription('Close the open dialog first')
    await page.keyboard.press('Enter')
    await expect(input).toBeVisible()
    await expect(page.getByRole('dialog', { name: 'New Board' })).toHaveCount(0)
  })
}

// The floors are the name column's width on main with the same board (#3024).
for (const [width, floor] of [[640, 60], [1024, 100]] as const) {
  test(`at ${width} the board name column is no narrower than before`, async ({ page }) => {
    const board = {
      ...BOARD_LIST_ITEM, id: 1, name: 'Sales Pipeline Roadmap', description: 'A long description of this board. '.repeat(8),
      updated_at: '2025-09-28T12:00:00Z', stage_counts: [{ uid: 'a', name: 'To do', color: '#3b82f6', card_count: 3 }],
    }
    await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (route) => route.fulfill({ json: { count: 1, results: [board] } }))
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/')
    const row = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: /^More actions for / }) })
    await expect(row.getByTestId('stage-bar')).toBeVisible()
    const nameWidth = await row.getByRole('button', { name: /^Sales Pipeline Roadmap/ }).evaluate((el) => el.getBoundingClientRect().width)
    expect(Math.round(nameWidth)).toBeGreaterThanOrEqual(floor)
  })
}

test('All boards columns line up between rows, with or without a stage bar', async ({ page }) => {
  const boards = [
    {
      ...BOARD_LIST_ITEM, id: 1, name: 'Short', updated_at: new Date().toISOString(),
      stage_counts: [{ uid: 'a', name: 'To do', color: '#3b82f6', card_count: 3 }],
    },
    {
      ...BOARD_LIST_ITEM, id: 2, name: 'A much longer board name', description: 'A long description. '.repeat(20),
      updated_at: '2025-09-28T12:00:00Z', stage_counts: [],
    },
  ]
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: boards.length, results: boards }) }),
  )
  // Live counts for both rows (#3186): a board the counts do not cover shows no signals text.
  await page.route(/\/api\/v1\/boards\/attention-counts\/\?/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      computed_at: new Date().toISOString(),
      results: [{ board: 1, stale: 12, blocked: 3 }, { board: 2, stale: 0, blocked: 0 }],
    }) }),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const rows = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: /^More actions for / }) })
  await expect(rows).toHaveCount(2)
  const columns = await rows.evaluateAll((items) => items.map((row) => {
    const updated = Array.from(row.querySelectorAll('span')).find((el) => el.textContent?.startsWith('Updated '))!
    const signals = Array.from(row.querySelectorAll('span')).find((el) => /stale/i.test(el.textContent ?? ''))!
    return {
      signalsRight: signals.getBoundingClientRect().right,
      statusRight: updated.parentElement!.getBoundingClientRect().right,
      statusLeft: updated.parentElement!.getBoundingClientRect().left,
      // One line of text-xs, and it stays inside its column.
      updatedHeight: updated.getBoundingClientRect().height,
      overflow: updated.getBoundingClientRect().width - updated.parentElement!.getBoundingClientRect().width,
    }
  }))
  expect(columns[1].signalsRight).toBeCloseTo(columns[0].signalsRight, 0)
  expect(columns[1].statusLeft).toBeCloseTo(columns[0].statusLeft, 0)
  expect(columns[1].statusRight).toBeCloseTo(columns[0].statusRight, 0)
  for (const c of columns) {
    expect(c.updatedHeight).toBeLessThan(20)
    expect(c.overflow).toBeLessThanOrEqual(0)
  }
})
