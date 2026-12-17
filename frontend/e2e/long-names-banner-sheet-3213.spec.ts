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

// Tablet touch (#3213 item 2): a coarse pointer gets a 44px back link, parent chip and breadcrumb buttons at 768px,
// not only on the phone sheet. Short names and the default singular keep each control on one line (about 24-28px
// without the coarse class), so only the coarse-pointer class can make them 44px: a long name would pass by wrapping.
test.describe('coarse pointer at tablet width', () => {
  test.use({ hasTouch: true, viewport: { width: 768, height: 900 } })
  test('back link, parent chip and breadcrumb buttons are at least 44px tall (#3213)', async ({ page }) => {
    const parent = { ...PARENT, title: 'Epic', column_name: COLUMN_TODO.name, swimlane_id: SWIMLANE.id, swimlane_name: SWIMLANE.name }
    const child = { ...CHILD, parent }
    await routeAuth(page)
    await routeBoard(page, { ...BOARD, parent_name_singular: undefined, columns: [COLUMN_TODO], swimlanes: [SWIMLANE], cards: [child] } as unknown as typeof BOARD_FULL)
    await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
    await page.goto(`/boards/${BOARD_FULL.id}?card=${CHILD.id}&from_parent=${PARENT.id}`)
    const back = page.getByTestId('back-to-parent')
    await expect(back).toBeVisible({ timeout: 10_000 })
    const coarse = await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches)
    expect(coarse).toBe(true)
    await expect(back).toContainText('Epic')
    expect.soft((await back.boundingBox())!.height, 'back link').toBeGreaterThanOrEqual(43.5)
    expect.soft((await page.getByTestId('card-detail-parent-chip').boundingBox())!.height, 'parent chip').toBeGreaterThanOrEqual(43.5)
    const crumbs = page.getByTestId('card-detail-title-block').locator('button[title]')
    await expect(crumbs).toHaveCount(2)
    for (let i = 0; i < 2; i++) expect.soft((await crumbs.nth(i).boundingBox())!.height, `breadcrumb ${i}`).toBeGreaterThanOrEqual(43.5)
  })
})

// The desktop sheet (540px at 768px) keeps Block... and Close on the title's row beside a back link, with a
// 40-character parent title, and the title block keeps its width floor (9.5rem, #3213).
for (const blocked of [false, true]) {
  test(`Close stays at the sheet's right edge on the title row beside a 40-character parent title${blocked ? ' (blocked card, no Block...)' : ''} at 768px (#3213)`, async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 })
    const parent = { ...PARENT, title: 'A parent title that is forty characters!' }
    const child = { ...CHILD, parent, children_rollup: null, ...(blocked ? { blocked: true, blocked_at: '2026-01-01T00:00:00Z', blocked_reason: 'waiting' } : {}) }
    await routeAuth(page)
    await routeBoard(page, { ...BOARD, cards: [child] } as unknown as typeof BOARD_FULL)
    await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
    await page.goto(`/boards/${BOARD_FULL.id}?card=${CHILD.id}&from_parent=${PARENT.id}`)
    await expect(page.getByTestId('back-to-parent')).toBeVisible({ timeout: 10_000 })
    const sheet = page.getByRole('dialog').first()
    const sheetBox = (await sheet.boundingBox())!
    const titleBox = (await page.getByTestId('card-detail-title-block').boundingBox())!
    const close = (await sheet.getByRole('button', { name: 'Close' }).boundingBox())!
    expect(sheetBox.x + sheetBox.width - (close.x + close.width), 'Close right edge').toBeLessThanOrEqual(24)
    expect(Math.abs(close.y - titleBox.y), 'Close top vs title block top').toBeLessThanOrEqual(8)
    expect(titleBox.width, 'title block width floor').toBeGreaterThanOrEqual(151)
    if (!blocked) expect(await sheet.getByRole('button', { name: 'Block…' }).count()).toBe(1)
  })
}

// An unbroken column name beside a sub-column name must wrap inside the 320px sheet (#3209).
test('breadcrumb with an unbroken column name and a sub-column fits at 320px (#3209)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  const column = { ...COLUMN, name: LONG, sub_columns: [{ id: 901, uid: 'sub000000001', position: 0, name: 'Doing-with-a-fairly-long-unbroken-sub-name' }, { id: 902, uid: 'sub000000002', position: 1, name: 'Review' }] }
  await routeAuth(page)
  await routeBoard(page, { ...BOARD, columns: [column], cards: [{ ...CHILD, parent: null }] } as unknown as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await page.goto(`/boards/${BOARD_FULL.id}?card=${CHILD.id}`)
  const crumbs = page.getByTestId('card-detail-title-block').locator('button[title]')
  await expect(crumbs).toHaveCount(2, { timeout: 10_000 })
  const sheet = page.getByRole('dialog').first()
  for (let i = 0; i < 2; i++) await expectContained(crumbs.nth(i), sheet, `breadcrumb ${i}`)
  await expect(crumbs.nth(1)).toContainText('Doing-with')
})
