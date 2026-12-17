import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// #3127 — the one-time "Moved here" notes. Geometry (attached under the trigger, right-aligned on a phone) needs a
// real browser. Screenshots for the MR's side-by-side go to the wave scratchpad, light and dark.
const SHOTS = '/private/tmp/claude-501/s/121394074372/scratchpad/wave/3127-shots'
const KEY = 'user:prefs:board-chrome-moved'

test.use({ showMovedHere: true })

async function open(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript((t) => { localStorage.setItem('user:prefs:theme', t) }, theme)
  await routeAuth(page)
  await routeBoard(page)
  await page.goto(`/boards/${BOARD_FULL.id}`)
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} desktop 1440`, () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('Board actions note first, attached under the trigger; View after it', async ({ page }) => {
      await open(page, theme)
      const note = page.getByTestId('moved-here-board-actions')
      await expect(note).toBeVisible({ timeout: 10_000 })
      await expect(page.getByTestId('moved-here-view')).toHaveCount(0)
      const t = (await page.getByRole('button', { name: /Board actions|More/ }).first().boundingBox())!
      const n = (await note.boundingBox())!
      expect(Math.round(n.width)).toBe(280)
      expect(n.y - (t.y + t.height)).toBeGreaterThanOrEqual(7)
      expect(n.y - (t.y + t.height)).toBeLessThanOrEqual(9)
      expect(Math.abs(n.x - t.x)).toBeLessThanOrEqual(2)
      await page.screenshot({ path: `${SHOTS}/board-actions-${theme}-1440.png` })
      await page.keyboard.press('Escape')
      await expect(note).toHaveCount(0)
      const view = page.getByTestId('moved-here-view')
      await expect(view).toBeVisible()
      await page.screenshot({ path: `${SHOTS}/view-${theme}-1440.png` })
      await view.getByRole('button', { name: 'Got it' }).click()
      await expect(view).toHaveCount(0)
      expect(JSON.parse((await page.evaluate((k) => localStorage.getItem(k), KEY))!)).toEqual(['board-actions', 'view'])
    })
  })

  test.describe(`${theme} phone 390`, () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

    test('the note is right-aligned under the ⋮ trigger and inside the viewport', async ({ page }) => {
      await open(page, theme)
      const note = page.getByTestId('moved-here-board-actions')
      await expect(note).toBeVisible({ timeout: 10_000 })
      const trigger = (await page.getByRole('button', { name: /Board actions|More/ }).first().boundingBox())!
      const n = (await note.boundingBox())!
      const parent = (await note.locator('xpath=..').boundingBox())!
      expect(Math.abs(n.x + n.width - (parent.x + parent.width))).toBeLessThanOrEqual(2)
      expect(n.x).toBeGreaterThanOrEqual(0)
      expect(n.x + n.width).toBeLessThanOrEqual(390)
      expect(n.y).toBeGreaterThan(parent.y + parent.height)
      expect(Math.abs(n.x + n.width - (trigger.x + trigger.width))).toBeLessThanOrEqual(2)
      await page.screenshot({ path: `${SHOTS}/board-actions-${theme}-390.png` })
    })
  })
}
