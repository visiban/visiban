import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #2696 — at 1280px the filter bar's chip row stays on one line however many filters are active; the
// chips that do not fit collapse into "+N more", which opens the Filters panel on the Active section.
const LABELS = Array.from({ length: 9 }, (_, i) => ({ id: 100 + i, uid: `label00010${i}f`, name: `Release blocker ${i + 1}`, color: '#2563eb' }))
const BOARD = { ...BOARD_FULL, labels: LABELS }

test.describe('filter bar one line (#2696)', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, BOARD)
  })

  test('9 active filters stay on one line with +N more, which opens the panel on Active', async ({ page }) => {
    await page.goto(`/boards/${BOARD.id}?f_labels=${LABELS.map((l) => l.id).join(',')}`)
    // No card carries these labels, so the board is filtered empty: wait on the Filters button, not a card.
    await expect(page.getByRole('button', { name: /^Filters/ })).toBeVisible({ timeout: 10_000 })
    const row = page.getByTestId('filter-chip-row')
    // Show the bar unless it already is (a filtered URL may open it), so the key never hides it.
    if ((await row.count()) === 0) await page.keyboard.press('f')
    await expect(row).toBeVisible()
    const fits = await row.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)
    expect(fits).toBe(true)

    const more = row.locator('[data-chip-more]')
    await expect(more).toBeVisible()
    const hiddenBefore = Number((await more.textContent())!.match(/\+(\d+) more/)![1])
    expect(hiddenBefore).toBeGreaterThan(0)
    const shownBefore = await row.locator('[data-chip-item]').count()

    await more.click()
    const panel = page.getByRole('dialog', { name: 'Filters' })
    await expect(panel).toBeVisible()
    // The hidden chips are reachable: Active lists the label row with every chosen value.
    await expect(panel.getByRole('button', { name: /^Label/ })).toContainText(/Release blocker|9/)
    expect(shownBefore + hiddenBefore).toBeGreaterThanOrEqual(9)
  })

  test('a chip edits in a popover anchored to it; Escape returns focus to the chip (#2741)', async ({ page }) => {
    await page.goto(`/boards/${BOARD.id}?f_labels=${LABELS[0].id},${LABELS[1].id}`)
    await expect(page.getByRole('button', { name: /^Filters/ })).toBeVisible({ timeout: 10_000 })
    const row = page.getByTestId('filter-chip-row')
    if ((await row.count()) === 0) await page.keyboard.press('f')
    const chip = row.getByRole('button', { name: /^Label: Release blocker 1\. Enter to edit/ })
    await chip.focus()
    await page.keyboard.press('Enter')
    const editor = page.getByRole('dialog', { name: 'Edit Label filter' })
    await expect(editor).toBeVisible()
    await expect(page.getByRole('dialog', { name: 'Filters' })).toHaveCount(0)
    const [chipBox, editorBox] = [await chip.boundingBox(), await editor.boundingBox()]
    expect(editorBox!.y).toBeGreaterThanOrEqual(chipBox!.y + chipBox!.height - 1)
    await editor.getByRole('checkbox', { name: 'Release blocker 3' }).check()
    await expect(row.getByRole('button', { name: /^Label: Release blocker 3\./ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)
    await expect(chip).toBeFocused()
  })

  test('the chip editor stays open while filtering a scrolled board (#2741)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 })
    // 40 cards, 4 of which also carry the second label: adding it to the filter shrinks the scrolled board.
    const cards = Array.from({ length: 40 }, (_, i) => ({
      ...CARD, id: 500 + i, uid: `scrollcard${String(i).padStart(2, '0')}`, title: `Scroll card ${i + 1}`, position: i,
      labels: i < 4 ? [LABELS[0], LABELS[1]] : [LABELS[0]],
    }))
    await routeBoard(page, { ...BOARD, cards })
    await page.goto(`/boards/${BOARD.id}?f_labels=${LABELS[0].id}`)
    await expect(page.getByText('Scroll card 1', { exact: true })).toBeVisible({ timeout: 10_000 })
    const row = page.getByTestId('filter-chip-row')
    if ((await row.count()) === 0) await page.keyboard.press('f')
    // Let the bar finish sliding in before anything scrolls or anchors to it.
    await expect(row).toBeVisible()
    await page.waitForTimeout(300)
    const board = page.locator('[data-board-scroll]')
    const before = await board.evaluate((el) => { el.scrollTop = el.scrollHeight; return el.scrollTop })
    expect(before).toBeGreaterThan(0)
    await row.getByRole('button', { name: /^Label: Release blocker 1\./ }).click()
    const editor = page.getByRole('dialog', { name: /^Edit Label filter/ })
    await expect(editor).toBeVisible()
    await editor.getByRole('checkbox', { name: 'Release blocker 2', exact: true }).check()
    // The browser clamped the board's scroll position, which is the event that used to close the editor.
    await expect.poll(() => board.evaluate((el) => el.scrollTop)).toBeLessThan(before)
    await page.waitForTimeout(200)
    await expect(editor).toBeVisible()
  })

  test('the bar hides over an animation, then leaves the page; saved presets stay on one line (#2744)', async ({ page }) => {
    const saved = Array.from({ length: 14 }, (_, i) => ({ id: i + 1, name: `Saved view ${i + 1}`, state_json: { priorities: ['high'] }, state_version: 1, created_at: '' }))
    await page.route(/\/api\/v1\/boards\/\d+\/saved-filters\//, (route) => route.fulfill({ json: saved }))
    await page.goto(`/boards/${BOARD.id}`)
    await expect(page.getByRole('button', { name: /^Filters/ })).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('f')
    const presets = page.getByRole('group', { name: 'Saved filter presets' })
    const more = presets.getByRole('button', { name: /more saved filters?\. Open the filter panel\./ })
    await expect(more).toBeVisible()
    expect((await presets.boundingBox())!.height).toBeLessThan(48)
    // The controls row is one line: every control shares one vertical center.
    const controls = page.getByTestId('filter-controls-row')
    expect((await controls.boundingBox())!.height).toBeLessThan(48)
    await more.click()
    const panel = page.getByRole('dialog', { name: 'Filters' })
    await expect(panel.locator('[data-saved-id]:focus')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Hide filter bar' }).click()
    await expect(page.getByTestId('filter-bar-reveal')).toHaveCount(0)
  })
})
