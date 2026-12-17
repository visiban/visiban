import { test, expect, type Locator } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// #3213 (and #3209) — a very long lane, column and parent name must stay inside their container at 320, 390
// and 768px: the focus banner, the card sheet's breadcrumb, its back-to-parent link and its parent chip.
// This spec MEASURES (bounding boxes against the container, scrollWidth against clientWidth); the class
// strings that make it wrap are pinned in src/test/truncatedNames2747.test.ts.
const LONG = 'Extraordinarily-long-unbroken-name-that-has-no-spaces-to-wrap-at-all-anywhere'
const LONG_WORDS = 'An extraordinarily long name made of many ordinary words that must wrap onto several lines'
const LANE = { ...SWIMLANE, name: LONG }
const LANE2 = { ...SWIMLANE, id: 2, uid: 'swimlane02x', name: `${LONG} two`, position: 1 }
const COLUMN = { ...COLUMN_TODO, name: LONG_WORDS }
const PARENT = {
  hidden: false, id: 99, title: `${LONG} ${LONG_WORDS}`, board_id: BOARD_FULL.id, board_name: BOARD_FULL.name, column_id: COLUMN.id, column_name: COLUMN.name,
  swimlane_id: LANE.id, swimlane_name: LANE.name, archived: false, board_parent_name_singular: '',
}
const CHILD = {
  ...CARD, id: 10, uid: 'card000010c', title: 'Child', position: 1, parent: PARENT,
  children_rollup: { visible: true, total: 3, done: 1, doing: 1, todo: 1, blocked: 0, last_moved_at: null },
}
const BOARD = { ...BOARD_FULL, cards_can_have_children: true, parent_name_singular: LONG, columns: [COLUMN], swimlanes: [LANE, LANE2], cards: [CHILD] }

/** Inside `container` horizontally, and no element under `el` (itself included) is clipped on the x axis. */
async function expectContained(el: Locator, container: Locator, label: string) {
  const outer = (await container.boundingBox())!
  const box = (await el.boundingBox())!
  expect(box.x, `${label} left edge`).toBeGreaterThanOrEqual(outer.x - 1)
  expect(box.x + box.width, `${label} right edge`).toBeLessThanOrEqual(outer.x + outer.width + 1)
  const clipped = await el.evaluate((n) => [n, ...Array.from(n.querySelectorAll('*'))]
    // Inline elements report clientWidth 0 and `sr-only` text is a 1px box by design: neither is measured.
    .filter((e) => e.clientWidth > 0 && !e.classList.contains('sr-only') && e.scrollWidth - e.clientWidth > 1)
    .map((e) => `${e.tagName}.${(e as HTMLElement).className} ${e.clientWidth}/${e.scrollWidth}`))
  expect(clipped, `${label} clips text`).toEqual([])
}

for (const width of [320, 390, 768]) {
  test(`focus banner with a very long lane name stays inside the page at ${width}px (#3213)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await routeAuth(page)
    await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}?focus=${LANE.id}`)
    const label = page.getByText('Focused on:')
    await expect(label).toBeVisible({ timeout: 10_000 })
    const banner = label.locator('..')
    await expectContained(banner, page.locator('body'), 'focus banner')
    const name = banner.getByText(LONG, { exact: true })
    await expectContained(name, banner, 'lane name')
    // Exit focus stays reachable inside the banner, however many lines the name takes.
    await expectContained(banner.getByRole('button', { name: 'Exit focus' }), banner, 'Exit focus')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  })

  test(`card sheet breadcrumb, back link and parent chip with very long names stay inside the sheet at ${width}px (#3213, #3209)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await routeAuth(page)
    await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
    await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
    await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/timeline\//, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, results: [] }) }))
    await page.goto(`/boards/${BOARD_FULL.id}?card=${CHILD.id}&from_parent=${PARENT.id}`)
    const back = page.getByTestId('back-to-parent')
    await expect(back).toBeVisible({ timeout: 10_000 })
    const sheet = page.getByRole('dialog').first()
    await expectContained(back, sheet, 'back link')
    const crumbs = page.getByTestId('card-detail-title-block').locator('button[title]')
    await expect(crumbs).toHaveCount(2)
    for (let i = 0; i < 2; i++) await expectContained(crumbs.nth(i), sheet, `breadcrumb ${i}`)
    const chip = page.getByTestId('card-detail-parent-chip')
    await expect(chip).toBeVisible()
    await expectContained(chip, sheet, 'parent chip')
    // The back link keeps vertical room around a title that wraps to many lines (no text against the box edge).
    const pad = await back.evaluate((el) => parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom))
    expect(pad).toBeGreaterThanOrEqual(8)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  })
}

// Tablet touch (#3213 item 2): a coarse pointer gets a 44px back link and parent chip at 768px, not only on the phone sheet.
test.describe('coarse pointer at tablet width', () => {
  test.use({ hasTouch: true, viewport: { width: 768, height: 900 } })
  test('back link and parent chip are at least 44px tall (#3213)', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
    await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
    await page.goto(`/boards/${BOARD_FULL.id}?card=${CHILD.id}&from_parent=${PARENT.id}`)
    const back = page.getByTestId('back-to-parent')
    await expect(back).toBeVisible({ timeout: 10_000 })
    const coarse = await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches)
    test.skip(!coarse, 'this browser project does not emulate a coarse pointer')
    expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
    expect((await page.getByTestId('card-detail-parent-chip').boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  })
})
