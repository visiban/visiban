import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// The commitment point on the phone board (#2952): the column chip's name, glyph and bar, the
// "Clock starts here" line when that column is current, and its bottom sheet. jsdom has no layout,
// so the 44px target, the no-added-height claim and the absence of sideways scroll are measured here.

const DISCOVERY = { ...COLUMN_TODO, id: 3, uid: 'col0000003g', name: 'Discovery', position: 1, color: '#10B981', sub_columns: [], tracks: [] }
const DEMO = { ...COLUMN_TODO, id: 4, uid: 'col0000004m', name: 'Demo', position: 2, color: '#F59E0B', sub_columns: [], tracks: [] }
const cards = Array.from({ length: 10 }, (_, i) => ({ ...CARD, id: 100 + i, uid: `card00010${i}a`, title: `Disc ${i}`, column: 3, position: i }))

function board(commitmentUid: string | null) {
  return {
    ...BOARD_FULL,
    columns: [{ ...COLUMN_TODO, sub_columns: [], tracks: [] }, DISCOVERY, DEMO, { ...COLUMN_DONE, position: 3, sub_columns: [], tracks: [] }],
    swimlanes: [SWIMLANE],
    cards,
    commitment_column_uid: commitmentUid,
  }
}

test.describe('commitment point on the phone (#2952)', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  async function open(page: import('@playwright/test').Page, uid: string | null) {
    const b = board(uid)
    await routeAuth(page)
    await routeBoard(page, b)
    await page.goto(`/boards/${b.id}`)
    await expect(page.getByTestId('phone-column-switcher')).toBeVisible({ timeout: 10_000 })
  }

  test('the chip is named, marked once, and the bar adds no layout', async ({ page }) => {
    await open(page, 'col0000003g')
    const chip = page.getByRole('tab', { name: 'Discovery, 10 cards, commitment point' })
    await expect(chip).toBeVisible()
    await expect(page.getByTestId('phone-commitment-bar')).toHaveCount(1)
    const chipBox = (await chip.boundingBox())!
    expect(chipBox.height).toBeGreaterThanOrEqual(44)
    const barBox = (await page.getByTestId('phone-commitment-bar').boundingBox())!
    expect(barBox.width).toBeCloseTo(2, 0)
    // In the 8px gap before the chip, outside its border box.
    expect(barBox.x + barBox.width).toBeLessThanOrEqual(chipBox.x)
    expect(chipBox.x - (barBox.x + barBox.width)).toBeLessThanOrEqual(6)
    // The limit line is absent while another column is current.
    await expect(page.getByRole('button', { name: 'Clock starts here' })).toHaveCount(0)
  })

  test('"Clock starts here" opens the sheet; Close and Escape return focus; target is 44px', async ({ page }) => {
    await open(page, 'col0000003g')
    await page.getByRole('tab', { name: /Discovery/ }).click()
    const btn = page.getByRole('button', { name: 'Clock starts here' })
    await expect(btn).toBeVisible()
    const box = (await btn.boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    // Negative margins: the line is no taller than its 12px text row plus the chip-free gap.
    const lineBox = (await page.getByTestId('phone-column-limit').boundingBox())!
    expect(lineBox.height).toBeLessThan(box.height)
    await btn.click()
    const sheet = page.getByRole('dialog', { name: /Commitment point/ })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText('10 cards are in progress past it.')).toBeVisible()
    const sb = (await sheet.boundingBox())!
    expect(sb.y + sb.height).toBeLessThanOrEqual(844)
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(btn).toBeFocused()
    await btn.click()
    await page.getByRole('dialog', { name: /Commitment point/ }).getByRole('button', { name: 'Close' }).first().click()
    await expect(btn).toBeFocused()
  })

  test('no sideways scroll, and an unset point draws nothing', async ({ page }) => {
    await open(page, 'col0000003g')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await open(page, null)
    await expect(page.getByTestId('phone-commitment-bar')).toHaveCount(0)
    await page.getByRole('tab', { name: /Discovery/ }).click()
    await expect(page.getByRole('button', { name: 'Clock starts here' })).toHaveCount(0)
  })
})
