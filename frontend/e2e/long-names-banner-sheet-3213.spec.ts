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

// The sheet animates into place as it opens, and boxes read one after another during it disagree by a few pixels
// (a slow machine shows it as a false overlap or right-edge gap). Reduced motion places it at once.
test.beforeEach(async ({ page }) => { await page.emulateMedia({ reducedMotion: 'reduce' }) })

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
    // Close stays on the back link's row at the sheet's right edge (#3213): the long name wraps, the controls do not.
    const sheetBox = (await sheet.boundingBox())!
    const close = (await sheet.getByRole('button', { name: 'Close' }).boundingBox())!
    const backBox = (await back.boundingBox())!
    expect(sheetBox.x + sheetBox.width - (close.x + close.width), 'Close right edge').toBeLessThanOrEqual(24)
    expect(close.y + close.height / 2, 'Close on the back link row').toBeGreaterThanOrEqual(backBox.y - 1)
    expect(close.y + close.height / 2, 'Close on the back link row').toBeLessThanOrEqual(backBox.y + backBox.height + 1)
    // The back link keeps vertical room around a title that wraps to many lines (no text against the box edge).
    // #3219: the title takes two lines at rest, however long it is, and all of its lines while the link has keyboard focus.
    const line = await back.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight))
    expect(backBox.height, 'back link height at rest').toBeLessThanOrEqual(Math.max(44, 2 * line + 8) + 1)
    await page.keyboard.press('Shift+Tab')
    await back.focus()
    expect((await back.boundingBox())!.height, 'back link height with keyboard focus').toBeGreaterThan(backBox.height + line)
    await expectContained(back, sheet, 'focused back link')
    const pad = await back.evaluate((el) => parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom))
    expect(pad).toBeGreaterThanOrEqual(8)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  })
}

// #3219: on touch there is no focus to reveal the clipped back link, so the full parent title must be on the sheet itself.
test('the Parent row shows the whole parent title when the back link clips it at 390px (#3219)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await routeAuth(page)
  // A child board: only a card that is not itself on a parent board has a Parent row.
  await routeBoard(page, { ...BOARD, cards_can_have_children: false, cards: [{ ...CHILD, children_rollup: undefined }] } as unknown as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await page.goto(`/boards/${BOARD_FULL.id}?card=${CHILD.id}&from_parent=${PARENT.id}`)
  const sheet = page.getByRole('dialog').first()
  const back = page.getByTestId('back-to-parent')
  await expect(back).toBeVisible({ timeout: 10_000 })
  const clipped = await back.locator('span').last().evaluate((el) => el.scrollHeight - el.clientHeight)
  expect(clipped, 'the back link clips this title').toBeGreaterThan(1)
  const full = sheet.getByRole('tabpanel').getByRole('link', { name: PARENT.title })
  await expect(full).toBeVisible()
  expect(await full.evaluate((el) => el.scrollHeight - el.clientHeight), 'the Parent row does not clip').toBeLessThanOrEqual(1)
})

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
    // The 44px back link sits above the title on the sheet; its touch target must not overlap the title input.
    const backBox = (await back.boundingBox())!
    const input = (await page.getByTestId('card-detail-title-block').locator('input, textarea').first().boundingBox())!
    expect(input.y, 'title input below the back link touch target').toBeGreaterThanOrEqual(backBox.y + backBox.height - 1)
  })

  // #3219: the header's own controls get the same 44px coarse-pointer target at tablet width, outside the full-screen
  // sheet: Block..., Previous, Next, Dock and Close, and the Move button. Fine-pointer sizes are unchanged (the
  // unit pins in src/test/truncatedNames2747.test.ts). Targets must not overlap each other, and Close stays on the
  // first row beside a long parent title.
  test('Block..., Previous, Next, Dock, Close and Move are at least 44px and do not overlap (#3219)', async ({ page }) => {
    const other = { ...CHILD, id: 11, uid: 'card000011c', title: 'Sibling', position: 2, parent: null }
    await routeAuth(page)
    await routeBoard(page, { ...BOARD, cards: [CHILD, other] } as unknown as typeof BOARD_FULL)
    await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
    await page.goto(`/boards/${BOARD_FULL.id}?card=${CHILD.id}&from_parent=${PARENT.id}`)
    const sheet = page.getByRole('dialog').first()
    await expect(page.getByTestId('back-to-parent')).toBeVisible({ timeout: 10_000 })
    expect(await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches)).toBe(true)
    const header = page.getByTestId('card-detail-header-actions')
    const targets: [string, Locator][] = [
      ['Block...', header.getByRole('button', { name: 'Block…' })],
      ['Previous', page.getByTestId('card-sheet-previous')],
      ['Next', page.getByTestId('card-sheet-next')],
      ['Dock', page.getByTestId('card-sheet-dock-toggle')],
      ['Close', sheet.getByRole('button', { name: 'Close' })],
      ['Move', page.getByTestId('card-move-button')],
    ]
    const boxes: [string, { x: number; y: number; width: number; height: number }][] = []
    for (const [name, loc] of targets) {
      await expect(loc, name).toBeVisible()
      const b = (await loc.boundingBox())!
      expect.soft(b.height, `${name} height`).toBeGreaterThanOrEqual(43.5)
      expect.soft(b.width, `${name} width`).toBeGreaterThanOrEqual(43.5)
      boxes.push([name, b])
    }
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [an, a] = boxes[i]; const [bn, b] = boxes[j]
      const overlap = a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5
      expect.soft(overlap, `${an} overlaps ${bn}`).toBe(false)
    }
    // The cluster still sits on the first row, at the sheet's right edge.
    const sheetBox = (await sheet.boundingBox())!
    const close = boxes.find(([n]) => n === 'Close')![1]
    expect(sheetBox.x + sheetBox.width - (close.x + close.width), 'Close right edge').toBeLessThanOrEqual(24)
    expect(close.y - sheetBox.y, 'Close on the first row').toBeLessThanOrEqual(60)
  })
})

// The desktop sheet (540px at 768px) keeps Block..., Previous/Next, Dock and Close on the first row with a back link
// and a 40-character parent title, and the title block keeps room for the parent chip (#3213). CI's Linux fonts are
// wider than macOS's and once pushed Close to a second row; the wide-font variant injects a wider face and letter
// spacing so the same regression fails on any machine.
const WIDE_FONT = '*, *::before, *::after { font-family: "DejaVu Sans", Verdana, "Liberation Sans", sans-serif !important; letter-spacing: 0.12em !important }'
for (const [blocked, wide] of [[false, false], [true, false], [false, true]] as const) {
  test(`Close stays at the sheet's right edge on the title row beside a 40-character parent title${blocked ? ' (blocked card, no Block...)' : ''}${wide ? ' with wide fonts' : ''} at 768px (#3213)`, async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 })
    const parent = { ...PARENT, title: 'A parent title that is forty characters!' }
    const child = { ...CHILD, parent, children_rollup: null, ...(blocked ? { blocked: true, blocked_at: '2026-01-01T00:00:00Z', blocked_reason: 'waiting' } : {}) }
    await routeAuth(page)
    await routeBoard(page, { ...BOARD, cards: [child] } as unknown as typeof BOARD_FULL)
    await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
    await page.goto(`/boards/${BOARD_FULL.id}?card=${CHILD.id}&from_parent=${PARENT.id}`)
    const back = page.getByTestId('back-to-parent')
    await expect(back).toBeVisible({ timeout: 10_000 })
    if (wide) await page.addStyleTag({ content: WIDE_FONT })
    const sheet = page.getByRole('dialog').first()
    const sheetBox = (await sheet.boundingBox())!
    const titleBox = (await page.getByTestId('card-detail-title-block').boundingBox())!
    const backBox = (await back.boundingBox())!
    const close = (await sheet.getByRole('button', { name: 'Close' }).boundingBox())!
    expect(sheetBox.x + sheetBox.width - (close.x + close.width), 'Close right edge').toBeLessThanOrEqual(24)
    // The back link is the first line of the title column; Close shares its row.
    expect(Math.abs(close.y - backBox.y), 'Close top vs back link top').toBeLessThanOrEqual(8)
    expect(titleBox.y, 'title below the back link').toBeGreaterThanOrEqual(backBox.y + backBox.height - 1)
    expect(titleBox.width, 'title block width floor').toBeGreaterThanOrEqual(151)
    // Every control shares Close's row.
    const controls: Array<[string, Locator]> = [
      ...(blocked ? [] : [['Block…', sheet.getByRole('button', { name: 'Block…' })] as [string, Locator]]),
      ['Previous', sheet.getByTestId('card-sheet-previous')], ['Next', sheet.getByTestId('card-sheet-next')],
      ['Dock', sheet.getByRole('button', { name: /dock/i })],
    ]
    for (const [name, loc] of controls) {
      await expect(loc, name).toHaveCount(1)
      const b = (await loc.boundingBox())!
      expect(Math.abs(b.y + b.height / 2 - (close.y + close.height / 2)), `${name} on Close's row`).toBeLessThanOrEqual(4)
      expect(b.x + b.width, `${name} left of Close`).toBeLessThanOrEqual(close.x + 1)
    }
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
